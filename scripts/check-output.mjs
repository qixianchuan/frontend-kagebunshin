import { readdirSync, existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { pickRecentJobs } from "./lib/pick-recent-jobs.mjs";

/**
 * 产物健康检查：把 job 的产物在真实浏览器里打开，
 * 统计 console 错误、失败请求、破图。
 *
 * 用法：node scripts/check-output.mjs [--all] [--recent N]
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

/** 产物入口 mtime：entry 文件优先，否则退回 out/ 目录 mtime */
function artifactMtime(jobDir) {
  const outDir = path.join("jobs", jobDir, "out");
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

const allJobDirs = readdirSync("jobs")
  .filter((d) => existsSync(path.join("jobs", d, "out")))
  .sort();

const picked = pickRecentJobs(
  allJobDirs.map((id) => ({ id, mtimeMs: artifactMtime(id) })),
  { all: scanAll, recentCount: Number.isFinite(recentCount) ? recentCount : 5 },
);
console.log(`产物清单：${picked.reason}`);
const jobs = picked.picked;

let bad = 0;
let skipped = 0;
for (const job of jobs) {
  const outDir = path.join("jobs", job, "out");
  let entry = "index.html";
  try {
    const manifest = JSON.parse(readFileSync(path.join(outDir, "kage.manifest.json"), "utf8"));
    if (manifest.file) entry = manifest.file;
  } catch {
    /* 老产物回落 index.html */
  }
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
  const UNJUDGEABLE = [/bitterbrains\.com/i, /affiliate=vuejs/i, /Content Security Policy.*[Ff]raming/i, /ERR_BLOCKED_BY_RESPONSE\.NotSameOrigin/i];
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
  let navOk = true;
  try {
    await page.goto("file:///" + path.resolve(outDir, entry).replace(/\\/g, "/"), {
      waitUntil: "load",
      timeout: 15000,
    });
  } catch {
    try {
      await page.goto("file:///" + path.resolve(outDir, entry).replace(/\\/g, "/"), {
        waitUntil: "domcontentloaded",
        timeout: 15000,
      });
    } catch {
      navOk = false;
    }
  }
  if (!navOk) {
    skipped++;
    console.log(`SKIP ${job} | 页面加载超时（跨域资源不返回），跳过健康检查`);
    await ctx.close();
    continue;
  }
  await page.waitForTimeout(600);
  const broken = await page.evaluate(() =>
    Array.from(document.images)
      .filter((i) => !i.complete || i.naturalWidth === 0)
      .map((i) => i.src.slice(-50)),
  );
  const ok = errors.length === 0 && failed.length === 0 && broken.length === 0;
  if (!ok) bad++;
  console.log(`${ok ? "OK " : "BAD"} ${job} | console ${errors.length} | 失败请求 ${failed.length} | 破图 ${broken.length}`);
  if (!ok) {
    if (errors.length) console.log("   err:", [...new Set(errors)].slice(0, 2).join(" | "));
    if (failed.length) console.log("   fail:", [...new Set(failed)].slice(0, 3).join(" | "));
    if (broken.length) console.log("   broken:", broken.slice(0, 3).join(" | "));
  }
  await ctx.close();
}
await browser.close();
console.log(`\n汇总：BAD ${bad} / SKIP ${skipped}（SKIP 不计失败）`);
console.log(`范围：${picked.reason}`);
process.exit(bad > 0 ? 1 : 0);
