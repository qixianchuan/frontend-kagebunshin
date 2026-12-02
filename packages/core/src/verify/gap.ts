import { chromium, type Browser } from "playwright-core";
import { serve, type ServeHandle } from "../capture/serve";

/**
 * 内化差距对比（kage diff）：把「扒源码基准」和「重建产物」放在同一把尺子上量。
 *
 * ## 为什么不能直接用 verify/fidelity
 *
 * `fidelity` 是为「**原站 vs 产物**」设计的，它的维度口径对「基准 vs 重建」不适用：
 *
 * 实测（vuejs 内页）：
 *   - SVG：基准 16 个 ≥8px，重建 61 个（全是 11×11 的微小图标）→ fidelity 用
 *     Math.min(keep,source) 算成 100%，把「重建把每个小图标都拆成独立 SVG」这个
 *     结构差异完全掩盖。
 *   - 图片：基准 2 个 <img>（1 个广告 + 1 个空占位），重建 0 个 <img> 但有 24 个
 *     background-image → 只数 <img> 会判「图片 0%」，但重建其实是用背景图实现，合法。
 *
 * 所以需要一个「内化视角」的对比器：**同一元素用不同实现要能对上**，
 * 并且**产物更碎/更肥要能被看见**（而不是被 min() 吞掉）。
 *
 * ## 六个维度（都从「内化会损失什么」出发）
 *
 * 1. 文字    —— 可读内容少了多少字（最关键）
 * 2. 图文    —— <img> + background-image 合并计数（跨实现口径统一）
 * 3. 矢量    —— SVG 有效数量 + path 数量
 * 4. 交互    —— a/button/input 可见数
 * 5. 结构    —— DOM 节点总数 + 最大嵌套深度（碎化/拍平都看得出来）
 * 6. 内联样式量 —— 产物 CSS 声明条数（重建的"肥瘦"，内化后好不好改）
 */

export interface PageProfile {
  url: string;
  text: { chars: number; sample: string };
  /** <img> 有效可见数 */
  imgTags: number;
  /** 带 background-image 的元素数 */
  bgImages: number;
  /** 图文合计（跨实现口径） */
  mediaTotal: number;
  svg: number;
  path: number;
  interactive: { a: number; button: number; input: number; total: number };
  /** DOM 节点总数 */
  domNodes: number;
  /** 最大嵌套深度 */
  maxDepth: number;
  /** 页面上所有元素的内联/规则样式声明总数（估算产物"肥瘦"） */
  styleDecls: number;
  docHeight: number;
}

export interface DimDiff {
  name: string;
  base: number;
  rebuilt: number;
  /** 重建 / 基准；>1 表示重建更多（可能是碎化），<1 表示丢失 */
  ratio: number;
  /** 判定：ok / 丢失 / 偏多 */
  verdict: "ok" | "missing" | "inflated" | "na" | "info";
  note: string;
}

/** 各维度在「内化完成度」里的权重。文字权重最高（内化的核心是留住可读内容）。 */
export const COMPLETENESS_WEIGHTS: Record<string, number> = {
  文字: 4,
  图文: 1,
  矢量SVG: 1,
  矢量path: 0.5,
  交互: 1,
  DOM节点: 0, // 参考值，不参与
};

/**
 * 从各维度差异算「内化完成度」（0~100，保留 1 位）。
 *
 * 计分规则（每条都对应踩过的坑）：
 * - ok：按 ratio（≤1）
 * - missing：按 ratio（真丢了，如实扣分）
 * - inflated：**0.9**（轻扣，不是满分）—— dim 分不清「内容更丰富」和「结构碎化」，
 *   一律给满分会让碎化掩盖问题（R22 实测：SVG 碎化 3.8 倍被算满分 → 完成度虚高 95.8%）
 * - na / info：跳过（不参与分母）
 *
 * 抽成纯函数是为了可单测（原先是 diff() 内部闭包，无法测）。
 */
export function computeCompleteness(dims: DimDiff[]): number {
  let wsum = 0;
  let wtotal = 0;
  for (const d of dims) {
    const w = COMPLETENESS_WEIGHTS[d.name] ?? 0;
    if (w === 0 || d.verdict === "na" || d.verdict === "info") continue;
    const score = d.verdict === "inflated" ? 0.9 : Math.min(1, d.ratio);
    wsum += score * w;
    wtotal += w;
  }
  return Math.round((wtotal > 0 ? wsum / wtotal : 0) * 1000) / 10;
}

export interface DiffResult {
  url: string;
  base: PageProfile;
  rebuilt: PageProfile;
  dims: DimDiff[];
  /** 文字字符覆盖率（基准的字有多少出现在重建里） */
  textCharCoverage: number;
  /** 0~100：内化完成度（越低说明内化丢得越多） */
  completeness: number;
  /** 人话总结 */
  summary: string[];
}

/** 采集页面画像。用字符串脚本避开 tsx 的 __name 注入。 */
const PROFILE_JS = `(function(){
  function effCount(sel, minSize){
    // 「真可见」= 自身及所有祖先都不是 display:none / visibility:hidden，且尺寸够。
    // ⚠️ 必须查祖先 —— 实测踩过：只看自身会把「下拉菜单里 46 个隐藏图标」当成可见，
    // 于是基准 16 个可见 vs 重建 61 个（全是隐藏菜单泄漏），误报「碎化 3.8 倍」。
    var els=document.querySelectorAll(sel),n=0;
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var hidden=false; var node=e;
      while(node && node!==document.documentElement){
        var cs=getComputedStyle(node);
        if(cs.display==='none'||cs.visibility==='hidden'){hidden=true;break;}
        node=node.parentElement;
      }
      if(hidden)continue;
      var r=e.getBoundingClientRect(); if(r.width<minSize||r.height<minSize)continue; n++;
    }
    return n;
  }
  function effInteractive(sel){
    var els=document.querySelectorAll(sel),n=0;
    for(var i=0;i<els.length;i++){var e=els[i],cs=getComputedStyle(e),r=e.getBoundingClientRect();
      if(cs.display==='none'||cs.visibility==='hidden')continue;
      if(r.width<1||r.height<1)continue;
      var op=parseFloat(cs.opacity),p=e; while(p&&p!==document.body&&op>0.01){p=p.parentElement;if(p)op*=parseFloat(getComputedStyle(p).opacity);}
      if(op<=0.01)continue; n++; }
    return n;
  }
  var txt = document.body ? (document.body.innerText || "") : "";
  // DOM 节点总数 + 最大深度
  var all = document.body ? document.body.querySelectorAll("*") : [];
  var domNodes = all.length;
  var maxDepth = 0;
  for (var i=0;i<all.length;i++){
    var d=0,p=all[i]; while(p&&p!==document.body){d++;p=p.parentElement;}
    if(d>maxDepth)maxDepth=d;
  }
  // 背景图元素数
  var bgImages = 0;
  for (var i=0;i<all.length;i++){
    var cs=getComputedStyle(all[i]);
    if(cs.backgroundImage && cs.backgroundImage!=='none' && cs.display!=='none' && cs.visibility!=='hidden') bgImages++;
  }
  // 内联样式声明数（"肥瘦"估算：所有元素 style 属性的分号数）
  var styleDecls = 0;
  for (var i=0;i<all.length;i++){
    var s=all[i].getAttribute('style');
    if(s) styleDecls += (s.match(/;/g)||[]).length + 1;
  }
  var imgTags = effCount('img', 8);
  return {
    text: { chars: txt.replace(/\\s+/g,"").length, sample: txt.slice(0, 4000) },
    imgTags: imgTags,
    bgImages: bgImages,
    mediaTotal: imgTags + bgImages,
    svg: effCount('svg', 8),
    // path 也必须走「真可见」口径（同 svg 的教训）：基准 121 个 path 里 96 个在
    // 隐藏容器（下拉菜单图标）里，全量计数会把「基准 121 vs 重建 103」误判成「缺 18」，
    // 实际真可见是 25 vs 25 = 100% 对齐。
    path: effCount('path', 1),
    interactive: { a: effInteractive('a'), button: effInteractive('button'), input: effInteractive('input') },
    domNodes: domNodes,
    maxDepth: maxDepth,
    styleDecls: styleDecls,
    docHeight: document.documentElement.scrollHeight
  };
})()`;

async function profile(browser: Browser, url: string, waitMs = 3500): Promise<PageProfile> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(waitMs);
  const raw = (await page.evaluate(PROFILE_JS)) as Omit<PageProfile, "url" | "interactive"> & {
    interactive: { a: number; button: number; input: number };
  };
  await ctx.close();
  return {
    url,
    ...raw,
    interactive: { ...raw.interactive, total: raw.interactive.a + raw.interactive.button + raw.interactive.input },
  };
}

function charSet(s: string): Set<string> {
  const out = new Set<string>();
  for (const ch of s) if (!/\s/.test(ch)) out.add(ch);
  return out;
}

export function charCoverage(src: string, tgt: string): number {
  const a = charSet(src);
  if (a.size === 0) return 1;
  const b = charSet(tgt);
  let hit = 0;
  for (const ch of a) if (b.has(ch)) hit++;
  return hit / a.size;
}

export function dim(name: string, base: number, rebuilt: number, opts: { inflatedTol?: number } = {}): DimDiff {
  const inflatedTol = opts.inflatedTol ?? 2.0;
  if (base === 0 && rebuilt === 0) {
    return { name, base, rebuilt, ratio: 1, verdict: "na", note: "两侧都没有" };
  }
  if (base === 0) {
    return { name, base, rebuilt, ratio: Infinity, verdict: "inflated", note: `基准没有、重建多出 ${rebuilt}` };
  }
  const ratio = rebuilt / base;
  let verdict: DimDiff["verdict"] = "ok";
  let note = `${(ratio * 100).toFixed(0)}%`;
  if (ratio < 0.9) {
    verdict = "missing";
    note = `只保留 ${(ratio * 100).toFixed(0)}%（缺 ${base - rebuilt}）`;
  } else if (ratio > inflatedTol) {
    verdict = "inflated";
    note = `是基准的 ${ratio.toFixed(1)} 倍（可能碎化/重复）`;
  }
  return { name, base, rebuilt, ratio, verdict, note };
}

export interface DiffOptions {
  /** 基准（扒源码产物）站点根；若给 siteDir 则自动找 htmlRel */
  baseSiteDir: string;
  baseHtmlRel: string;
  /** 重建产物目录 + 入口文件名 */
  rebuiltDir: string;
  rebuiltEntry: string;
}

/** 主入口：起两个本地服务分别量，然后对比 */
export async function diff(opts: DiffOptions): Promise<DiffResult> {
  // 产物存在性守卫：入口不存在时直接报错，不要量出一堆 0% 让人以为"全丢了"
  const { existsSync } = await import("node:fs");
  const baseFile = `${opts.baseSiteDir}/${opts.baseHtmlRel}`.replace(/[\\/]+/g, "/");
  const rebuiltFile = `${opts.rebuiltDir}/${opts.rebuiltEntry}`.replace(/[\\/]+/g, "/");
  if (!existsSync(baseFile) && !existsSync(baseFile.replace(/\//g, "\\"))) {
    throw new Error(`基准入口不存在：${baseFile}（先跑 kage archive）`);
  }
  if (!existsSync(rebuiltFile) && !existsSync(rebuiltFile.replace(/\//g, "\\"))) {
    throw new Error(`重建入口不存在：${rebuiltFile}（先跑 kage build，或检查 --rebuilt-sub / --rebuilt-entry）`);
  }
  let hb: ServeHandle | undefined;
  let hr: ServeHandle | undefined;
  let browser: Browser | undefined;
  try {
    hb = await serve(opts.baseSiteDir, { port: 0 });
    hr = await serve(opts.rebuiltDir, { port: 0 });
    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const base = await profile(browser, hb.url + opts.baseHtmlRel);
    const rebuilt = await profile(browser, hr.url + opts.rebuiltEntry);

    const dims: DimDiff[] = [
      dim("文字", base.text.chars, rebuilt.text.chars),
      dim("图文", base.mediaTotal, rebuilt.mediaTotal, { inflatedTol: 3 }),
      dim("矢量SVG", base.svg, rebuilt.svg, { inflatedTol: 2 }),
      dim("矢量path", base.path, rebuilt.path, { inflatedTol: 2 }),
      dim("交互", base.interactive.total, rebuilt.interactive.total),
      // DOM 节点数：**参考值，不是保真维度**。
      // 剪枝（剪无绘制空壳）+ flow 收拢都会让它变少，而可见内容反而更全。
      // 实测：DOM 1569→957（-39%），但文字 97%、SVG/path/交互都对得上。
      // 标成「丢失」会误导工程师去追一个不存在的问题。改成 info，不进告警。
      { ...dim("DOM节点", base.domNodes, rebuilt.domNodes, { inflatedTol: 3 }), verdict: "info", note: `参考值（剪枝+收拢会减少；可见内容见其它维度）` },
    ];

    const cov = charCoverage(base.text.sample, rebuilt.text.sample);
    const completeness = computeCompleteness(dims);

    const summary: string[] = [];
    const missing = dims.filter((d) => d.verdict === "missing");
    const inflated = dims.filter((d) => d.verdict === "inflated");
    if (missing.length) summary.push(`内化丢失：${missing.map((d) => `${d.name} ${d.note}`).join("；")}`);
    if (inflated.length) summary.push(`重建偏多（可能碎化）：${inflated.map((d) => `${d.name} ${d.note}`).join("；")}`);
    if (!missing.length && !inflated.length) summary.push("各维度基本对齐");

    return { url: base.url, base, rebuilt, dims, textCharCoverage: cov, completeness, summary };
  } finally {
    await browser?.close().catch(() => {});
    await hr?.close().catch(() => {});
    await hb?.close().catch(() => {});
  }
}
