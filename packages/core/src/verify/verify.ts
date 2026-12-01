import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { chromium, type Browser } from "playwright-core";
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

const VERIFY_ARGS = [
  "--hide-scrollbars",
  "--font-render-hinting=none",
  "--disable-lcd-text",
  "--force-device-scale-factor=1",
];

/**
 * 启动用于渲染分身的浏览器。
 * 顺序与采集侧一致：显式 channel → 本机 chrome → msedge → Playwright 自带内核。
 * 内置内核未安装时会给出安装提示，而不是把「环境缺失」误报成「还原度失败」。
 */
async function launchForVerify(channel?: string): Promise<Browser> {
  const candidates = channel ? [channel] : ["chrome", "msedge", ""];
  const errors: string[] = [];
  for (const c of candidates) {
    try {
      return await chromium.launch({
        headless: true,
        args: VERIFY_ARGS,
        ...(c ? { channel: c } : {}),
      });
    } catch (err) {
      errors.push(`${c || "bundled"}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
  }
  throw new Error(
    `无法启动用于比对的浏览器：\n  ${errors.join("\n  ")}\n提示：装一个 Chrome，或用 --channel 指定，或执行 npx playwright install chromium`,
  );
}

/** 裁到两张图共同的尺寸（高度常差几像素，直接比会全员错位） */function cropTo(png: PNG, width: number, height: number): PNG {
  if (png.width === width && png.height === height) return png;
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const srcStart = (y * png.width + 0) * 4;
    const dstStart = (y * width + 0) * 4;
    png.data.copy(out.data, dstStart, srcStart, srcStart + width * 4);
  }
  return out;
}

export interface VerifyOptions {
  /** 浏览器通道；不传则按 chrome → msedge → 内置 顺序回退 */
  channel?: string;
  /** 产物目录名，默认 out；移动端比对用 out-mobile */
  outDirName?: string;
  /** 原站截图文件名，默认 1440.png */
  shotName?: string;
}

/**
 * 渲染分身后与原站截图做像素比对。
 *
 * 注意：这里只做「首屏整页」比对，不做分区域加权——MVP 阶段先看一个总账。
 */
export async function verifyJob(
  jobDir: string,
  channelOrOptions?: string | VerifyOptions,
): Promise<VerifyResult> {
  const options: VerifyOptions =
    typeof channelOrOptions === "string" ? { channel: channelOrOptions } : (channelOrOptions ?? {});
  const channel = options.channel;
  const outName = options.outDirName ?? "out";
  const shotName = options.shotName ?? "1440.png";

  const raw = JSON.parse(await readFile(path.join(jobDir, "capture.json"), "utf8")) as CaptureResult;
  // 产物文件名可配置，优先读清单
  const outDir = path.join(jobDir, outName);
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
  const originalPath = path.join(jobDir, "shots", shotName);
  const renderPath = path.join(outDir, "render.png");
  const diffPath = path.join(outDir, "diff.png");

  // 渲染宽度必须以**原站截图的实际宽度**为准，不能直接用 meta.viewport.width。
  // 有站点会强制 min-width 把 375 视口撑到 1320px（people.com.cn 就是这样），
  // 这时按 375 渲染再跟 1320 宽的图比，等于拿两个不同布局页面互相对账，分数没意义。
  const originalPng = PNG.sync.read(await readFile(originalPath));
  const width = originalPng.width;

  // 与采集侧同一套回退顺序：优先本机 chrome / msedge，最后才试 Playwright 自带内核。
  // 之前只传 channel 时，CLI 不带 --channel 就直接去启动自带内核，
  // 机器上没装 chromium 的会整条评分链路失败——而采集明明跑通了，很容易误判成采集问题。
  const browser = await launchForVerify(channel);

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

  const original = originalPng;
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
