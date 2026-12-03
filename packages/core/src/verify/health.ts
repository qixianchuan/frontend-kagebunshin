import { capture } from "../capture/capture";
// ⚠ 门不许 import 生产者（外部方法论 verification-gates §2.1.2 的硬纪律）。
// 原先这里 `import { transpile }` 直接调生产函数，等于「用生产者的实现去验证生产者的产物」，
// 一旦实现有系统性偏差，门跟着一起偏，失去独立性。改走编排层的 runBuild ——
// 它是对外 API（pipeline/index.ts），与 CLI/Web 用的是同一条路径，门只消费结果。
import { runBuild } from "../pipeline";
import { serve } from "../capture/serve";
import { computeFidelity, type ContentStats } from "./fidelity";
import { assessFeasibility, type FeasibilityVerdict } from "./feasibility";
import { chromium, type Browser } from "playwright-core";
import path from "node:path";

/**
 * 全站健康体检（kage health）：现场打开原站 vs 本地产物，算保真度。
 *
 * ## 与 fidelity.ts 脚本的区别
 *
 * `scripts/fidelity.ts` 是早期脚本，内部 `transpile(cap.dir, {})` 走库层默认值。
 * 本模块是「库层实现」，供 CLI `kage health` 调用，可复跑、可对比。
 *
 * ## ⚠️ 这个口径的历史坑（务必知悉）
 *
 * fidelity 数字一度全是错的，根因有 3 个（docs/34）：
 * 1. `CONTENT_STATS_JS` 的 `replace(/\s+/g,"")` 在模板字符串里退化成 `replace(/s+/g,"")`
 *    —— 空白没去掉，数字虚高 902 字
 * 2. `transpile(cap.dir, {})` 库层没兜底 flow 默认值 → 跑的是无 flow 旧逻辑
 * 3. path/img 用全量计数，把隐藏元素算进分母
 * 全部修复后，这个数字才可信。
 *
 * ## 统计口径（必须与 fidelity.ts 一致，都用「真可见」）
 *
 * - 文字：去空白字符数 + 4000 字符集合覆盖
 * - img / svg：自身及祖先都可见、尺寸 ≥ 8px
 * - path：真可见（同 svg）
 * - 交互：可见 + 祖先 opacity 累乘 > 0.01
 */

/** 页面内容统计（注入浏览器执行，必须是自包含字符串 + 正则双反斜杠） */
const HEALTH_STATS_JS = `(function(){
  function visible(e){
    var n=e;
    while(n && n!==document.documentElement){
      var cs=getComputedStyle(n);
      if(cs.display==='none'||cs.visibility==='hidden')return false;
      n=n.parentElement;
    }
    return true;
  }
  function effCount(sel,min){
    var els=document.querySelectorAll(sel),n=0;
    for(var i=0;i<els.length;i++){
      var x=els[i]; if(!visible(x))continue;
      var r=x.getBoundingClientRect();
      if(r.width<min||r.height<min)continue;
      n++;
    }
    return n;
  }
  function effInt(sel){
    var els=document.querySelectorAll(sel),n=0;
    for(var i=0;i<els.length;i++){
      var x=els[i]; if(!visible(x))continue;
      var r=x.getBoundingClientRect();
      if(r.width<1||r.height<1)continue;
      var op=parseFloat(getComputedStyle(x).opacity),p=x;
      while(p&&p!==document.body&&op>0.01){p=p.parentElement;if(p)op*=parseFloat(getComputedStyle(p).opacity);}
      if(op<=0.01)continue;
      n++;
    }
    return n;
  }
  var txt=document.body?document.body.innerText:"";
  return {
    textChars: txt.replace(/\\s+/g,"").length,
    textSample: txt.slice(0,4000),
    tags: {
      img: effCount('img',8),
      svg: effCount('svg',8),
      path: effCount('path',1),
      a: effInt('a'),
      button: effInt('button'),
      input: effInt('input'),
      iframe: document.querySelectorAll('iframe').length
    },
    docHeight: document.documentElement.scrollHeight
  };
})()`;

export interface HealthRow {
  id: string;
  url: string;
  text: number;
  charCoverage: number;
  svg: number | null;
  img: number | null;
  interactive: number | null;
  fidelity: number;
  deficits: string[];
  /** 采集失败 / 跳过原因 */
  error?: string;
  /** 可做性预判（采集成功后才有）：good / caution / poor */
  feasibility?: FeasibilityVerdict;
}

export interface HealthSummary {
  /** 成功样本的平均保真；**没有成功样本时为 null**（不是 0 分） */
  avgFidelity: number | null;
  belowThreshold: number;
  tested: number;
  failed: number;
}

export interface HealthReport extends HealthSummary {
  rows: HealthRow[];
  warnings: string[];
}

/**
 * 汇总体检结果（纯函数）。
 *
 * 关键区分：**「没有测到」≠「测出来 0 分」**。
 * 旧实现 `ok.length ? avg : 0` 在全部站点不可达时输出「平均保真 0%」，
 * 让人误以为所有站点都测了且都是 0；实际是 0 个成功样本。
 */
export function summarizeHealthRows(rows: HealthRow[], threshold: number): HealthSummary {
  const ok = rows.filter((r) => !r.error);
  const failed = rows.length - ok.length;
  const avgFidelity = ok.length
    ? Math.round((ok.reduce((a, r) => a + r.fidelity, 0) / ok.length) * 10) / 10
    : null;
  const belowThreshold = ok.filter((r) => r.fidelity / 100 < threshold).length;
  return { avgFidelity, belowThreshold, tested: ok.length, failed };
}

async function statsOf(browser: Browser, url: string, waitMs = 3500): Promise<ContentStats> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(waitMs);
  const s = (await page.evaluate(HEALTH_STATS_JS)) as ContentStats;
  await ctx.close();
  return s;
}

export interface HealthOptions {
  sites: Array<{ id: string; url: string }>;
  channel?: string;
  /** 低于这个保真度计入 belowThreshold */
  threshold?: number;
  onProgress?: (msg: string) => void;
}

export async function health(opts: HealthOptions): Promise<HealthReport> {
  const log = opts.onProgress ?? (() => {});
  const threshold = opts.threshold ?? 0.8;
  const rows: HealthRow[] = [];
  const warnings: string[] = [];

  const browser = await chromium.launch({ headless: true, channel: opts.channel || "chrome" });
  try {
    for (const site of opts.sites) {
      log(`${site.id} 采集…`);
      let cap;
      try {
        cap = await capture({ url: site.url, channel: opts.channel });
      } catch (e) {
        rows.push({ id: site.id, url: site.url, text: 0, charCoverage: 0, svg: null, img: null, interactive: null, fidelity: 0, deficits: [], error: `采集失败：${e instanceof Error ? e.message.slice(0, 50) : ""}` });
        continue;
      }
      const feasibility = assessFeasibility(cap.result);
      const built = await runBuild({ jobDir: cap.dir });
      if (!built.flow.enabled) warnings.push(`${site.id}: flow 未启用（默认值异常）`);

      const srcStats = await statsOf(browser, site.url);
      const h = await serve(path.join(cap.dir, "out"), { port: 0, entry: built.fileName });
      let tgtStats: ContentStats;
      try {
        tgtStats = await statsOf(browser, h.url + built.fileName);
      } finally {
        // statsOf 抛错时也必须关掉临时服务器，否则监听 socket 泄漏到进程结束
        await h.close();
      }

      const f = computeFidelity(srcStats, tgtStats);
      const pct = (d: { applicable: boolean; ratio: number }): number | null =>
        d.applicable ? Math.round(d.ratio * 100) : null;
      rows.push({
        id: site.id,
        url: site.url,
        // 注意：health 只做「内容保真度」，不跑像素分（像素要 verifyJob，慢）。
        // 要看像素分用 e2e / verifyJob。
        text: Math.round(f.text.ratio * 100),
        charCoverage: Math.round(f.text.charCoverage * 100),
        svg: pct(f.svg),
        img: pct(f.img),
        interactive: pct(f.interactive),
        fidelity: Math.round(f.total * 100),
        deficits: f.deficits,
        feasibility: feasibility.verdict,
      });
    }
  } finally {
    await browser.close().catch(() => {});
  }

  return { rows, ...summarizeHealthRows(rows, threshold), warnings };
}
