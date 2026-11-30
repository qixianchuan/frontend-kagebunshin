import { readdirSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

/** 移动端产物比对：375 视口渲染 out-mobile/ 与原站 375 截图比对 */
const browser = await chromium.launch({
  headless: true,
  args: ["--hide-scrollbars", "--font-render-hinting=none", "--disable-lcd-text", "--force-device-scale-factor=1"],
  channel: "chrome",
});

const jobs = readdirSync("jobs").filter(
  (d) => existsSync(`jobs/${d}/out-mobile/index.html`) && existsSync(`jobs/${d}/shots/375.png`),
);

for (const job of jobs) {
  const dir = path.join("jobs", job);
  const ctx = await browser.newContext({
    viewport: { width: 375, height: 812 },
    deviceScaleFactor: 1,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  });
  const page = await ctx.newPage();
  await page.goto(pathToFileURL(path.resolve(dir, "out-mobile/index.html")).href, { waitUntil: "load", timeout: 30000 });
  await page.evaluate(() => Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => {})))).catch(() => {});
  await page.waitForTimeout(500);
  const renderPath = path.join(dir, "out-mobile", "render.png");
  await page.screenshot({ path: renderPath, fullPage: true, timeout: 60000 });
  await ctx.close();

  const a = PNG.sync.read(readFileSync(path.join(dir, "shots", "375.png")));
  const b = PNG.sync.read(readFileSync(renderPath));
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const crop = (png) => {
    if (png.width === w && png.height === h) return png;
    const out = new PNG({ width: w, height: h });
    for (let y = 0; y < h; y++) {
      png.data.copy(out.data, (y * w) * 4, (y * png.width) * 4, (y * png.width) * 4 + w * 4);
    }
    return out;
  };
  const ca = crop(a), cb = crop(b);
  const diff = new PNG({ width: w, height: h });
  const px = pixelmatch(ca.data, cb.data, diff.data, w, h, { threshold: 0.1, includeAA: false });
  const score = Math.round((1 - px / (w * h)) * 1000) / 10;
  console.log(`${job} | 移动端还原度 ${score} | 原图 ${a.width}x${a.height} 分身 ${b.width}x${b.height} | 差异 ${((px / (w * h)) * 100).toFixed(2)}%`);
}
await browser.close();
