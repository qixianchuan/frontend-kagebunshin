import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { chromium } from "playwright-core";
import type { CaptureResult } from "../ir/schema";

export interface VerifyResult {
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  /** 差异像素占比 0~1 */
  ratio: number;
  /** 还原度 0~100 = (1 - ratio) * 100 */
  score: number;
  renderPath: string;
  diffPath: string;
  originalSize: { width: number; height: number };
  renderSize: { width: number; height: number };
}

/** 裁到两张图共同的尺寸（高度常差几像素，直接比会全员错位） */
function cropTo(png: PNG, width: number, height: number): PNG {
  if (png.width === width && png.height === height) return png;
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const srcStart = (y * png.width + 0) * 4;
    const dstStart = (y * width + 0) * 4;
    png.data.copy(out.data, dstStart, srcStart, srcStart + width * 4);
  }
  return out;
}

/**
 * 渲染分身后与原站截图做像素比对。
 *
 * 注意：这里只做「首屏整页」比对，不做分区域加权——MVP 阶段先看一个总账。
 */
export async function verifyJob(jobDir: string, channel?: string): Promise<VerifyResult> {
  const raw = JSON.parse(await readFile(path.join(jobDir, "capture.json"), "utf8")) as CaptureResult;
  // 产物文件名可配置，优先读清单
  const outDir = path.join(jobDir, "out");
  let htmlPath = path.join(outDir, "index.html");
  try {
    const manifest = JSON.parse(await readFile(path.join(outDir, "kage.manifest.json"), "utf8")) as {
      file?: string;
    };
    if (manifest.file) htmlPath = path.join(outDir, manifest.file);
  } catch {
    /* 老产物没有清单，回落到 index.html */
  }
  if (!(await stat(htmlPath).catch(() => null))) {
    throw new Error(`找不到产物 HTML：${htmlPath}，先跑 kage build`);
  }
  const originalPath = path.join(jobDir, "shots", "1440.png");
  const renderPath = path.join(jobDir, "out", "render.png");
  const diffPath = path.join(jobDir, "out", "diff.png");

  const width = raw.meta.viewport.width;

  const browser = await chromium.launch({
    headless: true,
    args: [
      "--hide-scrollbars",
      "--font-render-hinting=none",
      "--disable-lcd-text",
      "--force-device-scale-factor=1",
    ],
    ...(channel ? { channel } : {}),
  });

  try {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      deviceScaleFactor: 1,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      colorScheme: "light",
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load", timeout: 30_000 });
    // 等图片解码完，否则会截到半张图
    await page
      .evaluate(() => Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => {}))))
      .catch(() => {});
    await page.waitForTimeout(400);
    await page.screenshot({ path: renderPath, fullPage: true, timeout: 60_000 });
    await context.close();
  } finally {
    await browser.close().catch(() => {});
  }

  const original = PNG.sync.read(await readFile(originalPath));
  const rendered = PNG.sync.read(await readFile(renderPath));

  const w = Math.min(original.width, rendered.width);
  const h = Math.min(original.height, rendered.height);
  const a = cropTo(original, w, h);
  const b = cropTo(rendered, w, h);

  const diff = new PNG({ width: w, height: h });
  const diffPixels = pixelmatch(a.data, b.data, diff.data, w, h, { threshold: 0.1, includeAA: false });
  await writeFile(diffPath, PNG.sync.write(diff));

  const totalPixels = w * h;
  const ratio = totalPixels === 0 ? 0 : diffPixels / totalPixels;

  return {
    width: w,
    height: h,
    diffPixels,
    totalPixels,
    ratio,
    score: Math.round((1 - ratio) * 1000) / 10,
    renderPath,
    diffPath,
    originalSize: { width: original.width, height: original.height },
    renderSize: { width: rendered.width, height: rendered.height },
  };
}
