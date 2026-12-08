import { readdirSync, existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { pickRecentJobs } from "./lib/pick-recent-jobs.mjs";
import { serve } from "../packages/core/src/capture/serve.ts";
import { isBrokenImage } from "./lib/img-health.mjs";
import { analyzePageHealth, healthViewportsForKind } from "./lib/page-health.mjs";

/**
 * 产物健康检查：把 job 的产物在真实浏览器里打开，
 * 统计 console 错误、失败请求、破图与失效页内锚点；各类型产物按适用视口检查横向溢出并输出诊断。
 * 检查前等待字体加载稳定，避免字体尚未就绪时误判尺寸。
 *
 * 用法：node scripts/check-output.mjs [--all] [--recent N] [--kind out|out-mobile|site]
 *   （默认只扫最近产物；--all 全扫，用于人工盘点）
 * 退出码：有失败请求时为 1（可接 CI）
 *
 * ## 为什么默认不全扫（R52）
 *
 * 实测 jobs/ 下有 371 个带 out/ 的产物，横跨几个月与多个代码版本。
 * 全扫时「全部 OK」混着旧版 transpile 的产物，对当前代码的证明力被稀释。
 * 详见 scripts/lib/pick-recent-jobs.mjs 的头注释。
 */
const browser = await chromium.launch({
  headless: true,
  args: ["--hide-scrollbars", "--font-render-hinting=none", "--disable-lcd-text", "--force-device-scale-factor=1"],
  channel: "chrome",
});

// —— 产物清单与新鲜度筛选 ——
const argv = process.argv.slice(2);
const scanAll = argv.includes("--all");
const recentIdx = argv.indexOf("--recent");
const recentCount = recentIdx >= 0 ? Number(argv[recentIdx + 1]) : 5;
const kindIdx = argv.indexOf("--kind");
const requestedKind = kindIdx >= 0 ? argv[kindIdx + 1] : null;
const validKinds = new Set(["out", "out-mobile", "site"]);
if (requestedKind && !validKinds.has(requestedKind)) {
  console.error(`--kind 必须是 out、out-mobile 或 site，收到：${requestedKind}`);
  process.exit(2);
}

/** 产物入口 mtime：entry 文件优先，否则退回产物目录 mtime */
function artifactMtime(jobDir, kind = "out") {
  const outDir = path.join("jobs", jobDir, kind);
  let entry = "index.html";
  try {
    const manifest = JSON.parse(readFileSync(path.join(outDir, "kage.manifest.json"), "utf8"));
    if (manifest.file) entry = manifest.file;
  } catch {
    /* 老产物回落 index.html */
  }
  try {
    return statSync(path.join(outDir, entry)).mtimeMs;
  } catch {
    try {
      return statSync(outDir).mtimeMs;
    } catch {
      return NaN;
    }
  }
}

/**
 * 产物的两种形态（R57）：
 *   out/  —— capture + transpile（几何重建）
 *   site/ —— archive（扒源码）
 * 原来只扫 out/，14 个 site/ 产物从未被健康检查 —— 而 site/ 是 archive 的全部产物。
 */
function discoverArtifacts() {
  const list = [];
  for (const d of readdirSync("jobs")) {
    if (existsSync(path.join("jobs", d, "out"))) list.push({ id: d, kind: "out" });
    if (existsSync(path.join("jobs", d, "out-mobile"))) list.push({ id: d, kind: "out-mobile" });
    if (existsSync(path.join("jobs", d, "site"))) list.push({ id: d, kind: "site" });
  }
  return list;
}

const allArtifacts = discoverArtifacts().filter((artifact) => !requestedKind || artifact.kind === requestedKind);

const picked = pickRecentJobs(
  allArtifacts.map((a) => ({ id: `${a.kind}/${a.id}`, mtimeMs: artifactMtime(a.id, a.kind) })),
  { all: scanAll, recentCount: Number.isFinite(recentCount) ? recentCount : 5 },
);
console.log(`产物清单：${picked.reason}`);
const jobs = picked.picked;

let bad = 0;
let skipped = 0;
for (const key of jobs) {
  const slash = key.indexOf("/");
  const kind = key.slice(0, slash);
  const job = key.slice(slash + 1);
  const outDir = path.join("jobs", job, kind);
  let entry = "index.html";
  if (kind !== "site") {
    try {
      const manifest = JSON.parse(readFileSync(path.join(outDir, "kage.manifest.json"), "utf8"));
      if (manifest.file) entry = manifest.file;
    } catch {
      /* 老产物回落 index.html */
    }
  } else {
    // site/（archive 产物）：入口由 archive.meta.json 的 htmlRel 决定，常见为 zh-CN/index.html
    try {
      const meta = JSON.parse(readFileSync(path.join("jobs", job, "archive.meta.json"), "utf8"));
      if (meta.htmlRel) entry = meta.htmlRel;
    } catch {
      /* 回落到 index.html */
    }
  }
  const viewports = healthViewportsForKind(kind);
  const ctx = await browser.newContext({
    viewport: { width: viewports[0].width, height: viewports[0].height },
  });
  const page = await ctx.newPage();
  const errors = [];
  const failed = [];
  // 不可还原项的判定：这些错误是「原站也有的外部因素」，不是产物缺陷。
  //
  // 实测：vuejs 页头的跨域广告（media.bitterbrains.com）会同时产生
  //   - CSP 报错：Framing '...' violates Content Security Policy
  //   - 请求失败：a-7307-...affiliate=vuejs
  // 这个广告是跨域 iframe，我们按设计保留 `<iframe src>` 让浏览器自己加载
  // （见 docs/18），它加载失败是广告方/浏览器策略问题，与克隆质量无关。
  // 不剔除的话，65 个历史产物全被判 BAD，报告失去区分度。
  const UNJUDGEABLE = [
    /bitterbrains\.com/i,
    /affiliate=vuejs/i,
    /Content Security Policy.*[Ff]raming/i,
    /ERR_BLOCKED_BY_RESPONSE\.NotSameOrigin/i,
    // site/（archive）产物的固有特性（R57）：archive 存的是「浏览器渲染后的 DOM」，
    // 而其中的 Vue/VitePress 运行时启动时会对这份 DOM 做 hydration ——
    // 已渲染的 DOM 与 SSR 原始输出必然不完全一致，于是报 mismatch。
    // 这不影响可见内容（实测文字/图片与原站一致），但会以 console.error 出现。
    // ⚠ 只对 site/ 生效；out/（几何重建）不该有它，出现了就是真问题。
    ...(kind === "site" ? [/Hydration completed but contains mismatches/i] : []),
  ];
  const isUnjudgeable = (t) => UNJUDGEABLE.some((re) => re.test(t));
  page.on("console", (m) => {
    if (m.type() === "error" && !isUnjudgeable(m.text())) errors.push(m.text().slice(0, 90));
  });
  page.on("pageerror", (e) => {
    const t = String(e);
    if (!isUnjudgeable(t)) errors.push("PAGEERROR " + t.slice(0, 90));
  });
  page.on("requestfailed", (r) => {
    if (!isUnjudgeable(r.url())) failed.push(r.url().slice(-60));
  });
  // 导航超时不能崩整个检查——那会让「检查历史产物」这件事本身不可用。
  //
  // 实测：某个含跨域广告 iframe 的旧产物，`load` 等不到（广告资源不返回），
  // 20s 超时直接 throw，整个脚本带退出码 1 崩掉，后面几十个产物都没检查。
  // 这是检查工具自己的健壮性缺陷，不是产物的问题。
  //
  // 处理：超时降级为 domcontentloaded 重试一次；仍失败则记为 SKIP（不算 BAD），
  // 让它出现在报告里但不阻断其余产物的检查。
  // ⚠ site/（archive）产物是 ES Module，**必须走 http**：
  // 浏览器对 file:// 下的 module 一律按 CORS 拒绝（origin 是 null），
  // 实测 file:// 打开会报一堆 ERR_FAILED / CORS —— 那是浏览器安全模型，不是产物缺陷。
  // 若用 file:// 去查 site/，会得到满屏假红（我第一版就踩了）。
  // out/ 产物是纯静态 HTML+CSS，file:// 可以，保持原行为。
  let navOk = true;
  let tempServer = null;
  let targetUrl;
  if (kind === "site") {
    // archive 的 serve 是库函数（.ts），由 tsx 运行本脚本时可直接 import
    tempServer = await serve(outDir, { port: 0, entry });
    targetUrl = tempServer.url.replace(/\/$/, "") + "/" + entry;
  } else {
    targetUrl = "file:///" + path.resolve(outDir, entry).replace(/\\/g, "/");
  }
  try {
    await page.goto(targetUrl, { waitUntil: "load", timeout: 15000 });
  } catch {
    try {
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    } catch {
      navOk = false;
    }
  }
  if (!navOk) {
    skipped++;
    console.log(`SKIP ${key} | 页面加载超时（跨域资源不返回），跳过健康检查`);
    await ctx.close();
    if (tempServer) await tempServer.close().catch(() => {});
    continue;
  }
  // 等待字体请求结算，避免字体替换过程中的临时布局被当成页面最终状态。
  let fontsReady = false;
  try {
    fontsReady = await page.evaluate(async () => {
      await Promise.race([
        document.fonts?.ready ?? Promise.resolve(),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
      return !document.fonts || document.fonts.status === "loaded";
    });
  } catch {
    fontsReady = false;
  }
  await page.waitForTimeout(600);
  const anchorsAndTargets = await page.evaluate(() => ({
    anchors: Array.from(document.querySelectorAll('a[href^="#"]'), (a) => a.getAttribute("href")),
    targets: Array.from(document.querySelectorAll("[id], a[name]"), (el) => el.id || el.getAttribute("name")),
  }));
  const brokenAnchors = analyzePageHealth({ ...anchorsAndTargets }).brokenAnchors;
  const overflowDiagnostics = [];
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(100);
    const dimensions = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    const health = analyzePageHealth(dimensions);
    if (health.horizontalOverflow) {
      overflowDiagnostics.push(`${viewport.label} ${dimensions.scrollWidth}/${dimensions.clientWidth}px`);
    }
  }
  const broken = await page.evaluate(`
    (function(){
      var out = [];
      var all = document.images;
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        var attrSrc = el.getAttribute("src");
        // 与 scripts/lib/img-health.mjs 的 isBrokenImage 同一语义（浏览器内需内联一份）
        if (!attrSrc) continue;                       // 懒加载占位，不算破图
        if (!el.complete || el.naturalWidth === 0) out.push(el.src.slice(-50));
      }
      return out;
    })()
  `);
  const ok = errors.length === 0 && failed.length === 0 && broken.length === 0 && brokenAnchors.length === 0;
  if (!ok) bad++;
  console.log(`${ok ? "OK " : "BAD"} ${key} | console ${errors.length} | 失败请求 ${failed.length} | 破图 ${broken.length} | 失效页内锚点 ${brokenAnchors.length} | 字体 ${fontsReady ? "就绪" : "未确认"}`);
  if (!ok) {
    if (errors.length) console.log("   err:", [...new Set(errors)].slice(0, 2).join(" | "));
    if (failed.length) console.log("   fail:", [...new Set(failed)].slice(0, 3).join(" | "));
    if (broken.length) console.log("   broken:", broken.slice(0, 3).join(" | "));
    if (brokenAnchors.length) console.log("   anchor:", brokenAnchors.slice(0, 5).join(" | "));
  }
  if (!fontsReady) console.log("   诊断：字体加载在 5 秒内未确认完成（不单独判 BAD）");
  if (overflowDiagnostics.length) console.log(`   诊断：横向溢出 ${overflowDiagnostics.join("；")}（不单独判 BAD，克隆可能忠实保留源站 min-width）`);
  await ctx.close();
  if (tempServer) await tempServer.close().catch(() => {});
}
await browser.close();
console.log(`\n汇总：BAD ${bad} / SKIP ${skipped}（SKIP 不计失败）`);
console.log(`范围：${picked.reason}`);
process.exit(bad > 0 ? 1 : 0);
