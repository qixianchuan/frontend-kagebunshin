import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { capture } from "../packages/core/src/capture/capture";
import { transpile } from "../packages/core/src/codegen/transpile";
import { computeFidelity, type ContentStats } from "../packages/core/src/verify/fidelity";

/**
 * 内容保真度 E2E：把「原站」和「产物」放到同一把尺子上量。
 *
 * ## 与 scripts/e2e.ts 的分工
 *
 * `e2e.ts` 查的是**像素分与产物健康**（能不能打开、有没有破图、命名对不对）。
 * 它有一个结构性的盲区：像素分对「文字整段丢失」几乎不敏感——
 * 文字所在区域在原图上是留白，字丢不丢颜色都对。
 *
 * 本脚本查的是**内容搬没搬过来**：文字字符数、SVG/图片/交互元素数量。
 * 两者互补：像素分回答「像不像」，保真度回答「全不全」。
 *
 * ## 测量方法
 *
 * 同一浏览器、同一视口，分别打开：
 *   - 原站 `https://…`（现场打开，不依赖快照）
 *   - 产物 `file://…/out/<file>.html`
 * 用**同一段字符串形式的 evaluate**（避开 tsx 的 __name 坑）统计内容。
 *
 * 用法：
 *   npx tsx scripts/fidelity.ts                # 全量 6 站
 *   npx tsx scripts/fidelity.ts apple          # 只跑一个
 */

interface Site {
  id: string;
  url: string;
}

/** ⚠️ 必须用字符串形式：tsx 的 keepNames 会给具名函数注入 __name，
 *  序列化进浏览器后报 ReferenceError。详见 docs/17 §4。 */
/**
 * 统计页面内容。
 *
 * ⚠️ img / svg 必须只数「有效可见」的：
 * 实测 people 原站 137 个 img 里 **48 个是零尺寸懒加载占位**、10 个是微小图标，
 * 真正要显示的是 79 个，而产物完整保留了 79 个。
 * 若分母用 querySelectorAll 总数（137），保真度算出 65%，造成「图片丢了三分之一」的假象。
 * 这与之前 svg 的 `0/0` 假阳性是同一类错误：**分母口径不对**。
 */
const CONTENT_STATS_JS = `(function(){
  function effCount(sel, minSize){
    var els = document.querySelectorAll(sel), n = 0;
    for (var i = 0; i < els.length; i++){
      var e = els[i];
      var cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      var r = e.getBoundingClientRect();
      if (r.width < minSize || r.height < minSize) continue;
      n++;
    }
    return n;
  }
  // 交互元素同样只数「**可见**」的。
  //
  // 实测（第三次踩同一个坑）：原站里大量交互元素是视觉不可见的：
  //   people      a 654 个，其中 214 个隐藏（下拉菜单/汉堡菜单里未展开的）
  //   vuejs-inner button 38 个，其中 28 个隐藏；input 12 个全部是 opacity:0 的自定义 radio
  //   element-plus input 1 个，opacity:0
  // 这些隐藏元素不需要「交互可用」（用户看不到也点不到），却把分母撑大，
  // 让交互保真度虚低到 67%/85%。改成只数可见的之后：people 440/440=100%、
  // element-plus 28/28=100%。
  function effInteractive(sel){
    var els = document.querySelectorAll(sel), n = 0;
    for (var i = 0; i < els.length; i++){
      var e = els[i];
      var cs = getComputedStyle(e), r = e.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (r.width < 1 || r.height < 1) continue;
      // 累乘祖先 opacity：祖先 opacity:0 会让子树整体不可见
      var op = parseFloat(cs.opacity), p = e;
      while (p && p !== document.body && op > 0.01){
        p = p.parentElement;
        if (p) op *= parseFloat(getComputedStyle(p).opacity);
      }
      if (op <= 0.01) continue;
      n++;
    }
    return n;
  }
  var tags = {
    img: effCount('img', 8),
    svg: effCount('svg', 8),
    path: document.querySelectorAll('path').length,
    a: effInteractive('a'),
    button: effInteractive('button'),
    input: effInteractive('input'),
    iframe: document.querySelectorAll('iframe').length
  };
  var txt = document.body ? (document.body.innerText || "") : "";
  return {
    textChars: txt.replace(/\\s+/g, "").length,
    textSample: txt.slice(0, 4000),
    tags: tags,
    docHeight: document.documentElement.scrollHeight
  };
})()`;

async function statsOf(page: Page): Promise<ContentStats> {
  return (await page.evaluate(CONTENT_STATS_JS)) as ContentStats;
}

async function openPage(browser: Browser, url: string): Promise<Page> {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    colorScheme: "light",
  });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "load", timeout: 60_000 }).catch(() => {});

  // 等 DOM 稳定：内容量连续两次采样不变才算"加载完"。
  //
  // ⚠️ 固定 sleep 2.5s 不可靠（实测踩到）：vuejs-doc / apple 这类 SPA 或懒加载页面，
  // 原站侧 2.5s 时正文只渲染了一部分，而产物是静态 HTML 一次到位 ——
  // 结果算出「文字 1026/697」「3411/1615」这种「产物比原站多」的荒谬数字。
  // 这会直接污染保真度结论（分母比分子小）。
  //
  // 改成「连续两次采样文字量相同且间隔 800ms」才停，最多等 15s。
  let prev = -1;
  for (let i = 0; i < 20; i++) {
    const now = (await page.evaluate(`(document.body?document.body.innerText:'').length`)) as number;
    if (now === prev && now > 0) break;
    prev = now;
    await page.waitForTimeout(800);
  }
  // 图片解码完再统计（不影响数量，但避免统计期间 DOM 还在变）
  await page.evaluate(`Promise.all(Array.from(document.images).map(function(i){return i.decode().catch(function(){})}))`).catch(() => {});
  return page;
}

/**
 * 找产物 HTML。
 *
 * **必须递归**：路由是 `/zh-CN/` 时，直译器会把产物写到 `out/zh-CN/index.html`。
 * 只扫 `out/` 顶层会找不到文件，退化成「测一个空页面」——实测 element-plus
 * 就是因此被误报成「文字保留 11%」，其实是审计脚本自己的 bug。
 */
function pickHtml(outDir: string, dir: string = outDir): string | null {
  if (!existsSync(dir)) return null;
  const entries = readdirSync(dir, { withFileTypes: true });
  // 同一层里优先取 html
  const htmls = entries.filter((e) => e.isFile() && e.name.endsWith(".html")).map((e) => path.join(dir, e.name));
  if (htmls.length > 0) return htmls.sort()[0]!;
  // 否则递归子目录
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const found = pickHtml(outDir, path.join(dir, e.name));
    if (found) return found;
  }
  return null;
}

interface Row {
  id: string;
  url: string;
  ok: boolean;
  note: string;
  textRatio: number | null;
  charCov: number | null;
  svgRatio: number | null;
  imgRatio: number | null;
  interactiveRatio: number | null;
  total: number | null;
  grade: string;
  deficits: string;
}

const pad = (s: string | number, n: number): string => String(s).padEnd(n);
const pct = (v: number | null): string => (v === null ? "-" : `${(v * 100).toFixed(0)}%`);

async function main(): Promise<void> {
  const only = process.argv[2];
  const fixture = JSON.parse(
    await readFile(path.join("fixtures", "regression.json"), "utf8"),
  ) as { sites: Array<{ id: string; url: string }> };
  const sites: Site[] = fixture.sites
    .map((s) => ({ id: s.id, url: s.url }))
    .filter((s) => !only || s.id === only);

  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  const rows: Row[] = [];

  try {
    for (const site of sites) {
      const row: Row = {
        id: site.id,
        url: site.url,
        ok: false,
        note: "",
        textRatio: null,
        charCov: null,
        svgRatio: null,
        imgRatio: null,
        interactiveRatio: null,
        total: null,
        grade: "-",
        deficits: "",
      };
      try {
        // 1) 采集 + 直译（复用真实链路，不造假数据）
        const cap = await capture({ url: site.url, channel: "chrome" });
        const built = await transpile(cap.dir, {});
        const outDir = path.join(cap.dir, "out");
        const htmlPath = pickHtml(outDir) ?? built.htmlPath;

        // 2) 原站统计
        const srcPage = await openPage(browser, site.url);
        const srcStats = await statsOf(srcPage);
        await srcPage.context().close();

        // 3) 产物统计
        const tgtPage = await openPage(browser, pathToFileURL(htmlPath).href);
        const tgtStats = await statsOf(tgtPage);
        await tgtPage.context().close();

        // 4) 对账
        const f = computeFidelity(srcStats, tgtStats);
        row.ok = true;
        row.textRatio = f.text.ratio;
        row.charCov = f.text.charCoverage;
        row.svgRatio = f.svg.ratio;
        row.imgRatio = f.img.ratio;
        row.interactiveRatio = f.interactive.ratio;
        row.total = f.total;
        row.grade = f.grade;
        row.deficits = [...f.deficits, ...(f.suspicious.length ? [`(可疑:${f.suspicious.join(",")})`] : [])].join(" ");
        row.note = `文字 ${tgtStats.textChars}/${srcStats.textChars} 字 · SVG ${tgtStats.tags.svg}/${srcStats.tags.svg} · img ${tgtStats.tags.img}/${srcStats.tags.img}`;

        // 5) 把保真度写进该 job 的 report.json，方便追溯
        const reportPath = path.join(outDir, "report.json");
        if (existsSync(reportPath)) {
          const rep = JSON.parse(await readFile(reportPath, "utf8")) as Record<string, unknown>;
          rep.fidelity = f;
          await writeFile(reportPath, JSON.stringify(rep, null, 2), "utf8");
        }
      } catch (err) {
        row.note = `ERROR ${err instanceof Error ? err.message.split("\n")[0]!.slice(0, 70) : String(err)}`;
      }
      rows.push(row);
      console.log(
        `${pad(row.id, 15)}${pad(pct(row.textRatio), 8)}${pad(pct(row.charCov), 8)}${pad(pct(row.svgRatio), 8)}${pad(pct(row.imgRatio), 8)}${pad(pct(row.interactiveRatio), 10)}${pad(row.total === null ? "-" : row.total.toFixed(3), 8)}${pad(row.grade, 5)}${row.deficits || row.note}`,
      );
    }
  } finally {
    await browser.close().catch(() => {});
  }

  console.log(`\n${"=".repeat(120)}`);
  const okRows = rows.filter((r) => r.ok && r.total !== null);
  const avg = okRows.length
    ? Math.round((okRows.reduce((a, r) => a + (r.total ?? 0), 0) / okRows.length) * 1000) / 1000
    : 0;
  console.log(
    `汇总：${rows.length} 站 · 成功 ${okRows.length} · 平均保真度 ${avg} · 低于 0.8 的 ${okRows.filter((r) => (r.total ?? 0) < 0.8).length} 站`,
  );

  await mkdir(path.join("fixtures", "results"), { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T.]/g, "").slice(0, 14);
  await writeFile(
    path.join("fixtures", "results", `${stamp}-fidelity.json`),
    JSON.stringify({ stamp, avg, rows }, null, 2),
    "utf8",
  );
}

console.log(
  `${pad("站点", 15)}${pad("文字", 8)}${pad("字符覆盖", 8)}${pad("SVG", 8)}${pad("图片", 8)}${pad("交互", 10)}${pad("保真度", 8)}${pad("评级", 5)}缺口`,
);
console.log("-".repeat(120));
await main();
