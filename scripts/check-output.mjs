import { readdirSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

/**
 * 产物健康检查：把每个 job 的产物在真实浏览器里打开，
 * 统计 console 错误、失败请求、破图。
 *
 * 用法：node scripts/check-output.mjs
 * 退出码：有失败请求时为 1（可接 CI）
 */
const browser = await chromium.launch({
  headless: true,
  args: ["--hide-scrollbars", "--font-render-hinting=none", "--disable-lcd-text", "--force-device-scale-factor=1"],
  channel: "chrome",
});

const jobs = readdirSync("jobs")
  .filter((d) => existsSync(path.join("jobs", d, "out")))
  .sort();

let bad = 0;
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
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 90));
  });
  page.on("pageerror", (e) => errors.push("PAGEERROR " + String(e).slice(0, 90)));
  page.on("requestfailed", (r) => failed.push(r.url().slice(-60)));
  await page.goto("file:///" + path.resolve(outDir, entry).replace(/\\/g, "/"), { waitUntil: "load", timeout: 20000 });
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
process.exit(bad > 0 ? 1 : 0);
