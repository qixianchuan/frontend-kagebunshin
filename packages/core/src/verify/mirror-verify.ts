import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { launchBrowser } from "../capture/launch";
import { NO_ANIM_CSS } from "../capture/no-anim-css";
import { serve } from "../capture/serve";
import { autoScrollFully } from "../util/scroll";
import { waitForSettle } from "../util/settle";
import { isInsideDir, strictRelPath } from "../util/pathsafe";

/**
 * 镜像影分身的「原站 vs 本地副本」视觉/内容校验（第 107 轮）。
 *
 * 镜像路线的资源门禁只能证明「文件都下载了」，不能证明「打开后画面和原站一致」：
 * CSS 嵌套 @import 漏资源、字体 404、内联背景图没本地化、脚本因 MIME 被拦，
 * 都会表现为「资源统计看着全，但样式/内容破了」。这里用与重建路线同源的浏览器
 * 渲染口径，把本地 site/ 通过 HTTP 服务打开，与原站截图做像素比对，并统计
 * 破图 / 字体失败 / 本地请求失败，全部通过才算镜像校验通过。
 */
export interface MirrorVerifyOptions {
  channel?: string;
  /** 像素相似度阈值（0~100，默认 90） */
  threshold?: number;
  allowLoopback?: boolean;
}

export interface MirrorVerifyReport {
  version: 1;
  verified: boolean;
  pass: boolean;
  checkedAt: string;
  htmlRel: string;
  sourceUrl?: string;
  width: number;
  height: number;
  original: { width: number; height: number };
  mirror: { width: number; height: number };
  diffPixels: number;
  totalPixels: number;
  /** 0~100：min 区域像素相似度 × 宽高比惩罚 */
  pixelSimilarity: number;
  threshold: number;
  images: number;
  brokenImages: number;
  fontErrors: number;
  localFailedRequests: number;
  localFailedUrls: string[];
  failures: string[];
  mirrorShotRel: string | null;
  diffRel: string | null;
}

function cropPng(src: PNG, w: number, h: number): PNG {
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    src.data.copy(out.data, y * w * 4, y * src.width * 4, y * src.width * 4 + w * 4);
  }
  return out;
}

function baseReport(htmlRel: string, threshold: number): MirrorVerifyReport {
  return {
    version: 1,
    verified: false,
    pass: false,
    checkedAt: new Date().toISOString(),
    htmlRel,
    width: 0,
    height: 0,
    original: { width: 0, height: 0 },
    mirror: { width: 0, height: 0 },
    diffPixels: 0,
    totalPixels: 0,
    pixelSimilarity: 0,
    threshold,
    images: 0,
    brokenImages: 0,
    fontErrors: 0,
    localFailedRequests: 0,
    localFailedUrls: [],
    failures: [],
    mirrorShotRel: null,
    diffRel: null,
  };
}

export async function verifyMirror(
  jobDir: string,
  options: MirrorVerifyOptions = {},
): Promise<MirrorVerifyReport> {
  const dir = path.resolve(jobDir);
  const threshold = Math.max(0, Math.min(100, options.threshold ?? 90));
  let htmlRel = "index.html";
  const mirrorDir = path.join(dir, "mirror");
  await mkdir(mirrorDir, { recursive: true }).catch(() => {});
  const reportPath = path.join(mirrorDir, "mirror-report.json");
  const save = async (r: MirrorVerifyReport): Promise<MirrorVerifyReport> => {
    await writeFile(reportPath, JSON.stringify(r, null, 2), "utf8").catch(() => {});
    return r;
  };

  let meta: {
    sourceUrl?: unknown;
    htmlRel?: unknown;
    entryShot?: unknown;
  };
  try {
    meta = JSON.parse(await readFile(path.join(dir, "archive.meta.json"), "utf8")) as typeof meta;
  } catch (e) {
    const r = baseReport(htmlRel, threshold);
    r.failures.push(`读取 archive.meta.json 失败：${e instanceof Error ? e.message.slice(0, 100) : "未知错误"}`);
    return save(r);
  }

  const report = baseReport(typeof meta.htmlRel === "string" ? meta.htmlRel : htmlRel, threshold);
  if (typeof meta.sourceUrl === "string") report.sourceUrl = meta.sourceUrl;
  try {
    htmlRel = strictRelPath(typeof meta.htmlRel === "string" ? meta.htmlRel : "index.html", "index.html", "htmlRel");
    report.htmlRel = htmlRel;
  } catch {
    report.failures.push("archive.meta.json 的 htmlRel 非法");
    return save(report);
  }
  const siteDir = path.join(dir, "site");
  const htmlPath = path.join(siteDir, htmlRel);
  if (!isInsideDir(siteDir, htmlPath) || !(await stat(htmlPath).catch(() => null))) {
    report.failures.push(`找不到镜像入口 HTML：${htmlRel}`);
    return save(report);
  }

  // 原站截图路径：优先 archive.meta.json 的 entryShot，旧任务回退 shots/1440.png
  let shotRel = "shots/1440.png";
  if (typeof meta.entryShot === "string" && meta.entryShot.trim() !== "") {
    try {
      shotRel = strictRelPath(meta.entryShot, "shots/1440.png", "entryShot");
    } catch {
      report.failures.push("archive.meta.json 的 entryShot 非法");
      return save(report);
    }
  }
  const shotPath = path.join(dir, shotRel);
  if (!isInsideDir(dir, shotPath) || !(await stat(shotPath).catch(() => null))) {
    report.failures.push(`缺少原站对照截图：${shotRel}`);
    return save(report);
  }

  let server: Awaited<ReturnType<typeof serve>> | undefined;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    const originalPng = PNG.sync.read(await readFile(shotPath));
    report.width = originalPng.width;
    report.height = originalPng.height;
    report.original = { width: originalPng.width, height: originalPng.height };

    server = await serve(siteDir, { entry: htmlRel, host: "127.0.0.1" });
    const localBase = server.url;
    browser = await launchBrowser(options.channel);
    const context = await browser.newContext({
      viewport: { width: originalPng.width, height: 900 },
      deviceScaleFactor: 1,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      colorScheme: "light",
    });
    const page = await context.newPage();

    const failedLocal: string[] = [];
    const isLocal = (u: string): boolean => u.startsWith(localBase);
    page.on("requestfailed", (req) => {
      const u = req.url();
      if (!isLocal(u) || /\/favicon\.ico(\?|$)/i.test(u)) return;
      failedLocal.push(`请求失败 ${u.replace(localBase, "/")}`);
    });
    page.on("response", (res) => {
      const u = res.url();
      if (!isLocal(u) || /\/favicon\.ico(\?|$)/i.test(u)) return;
      if (res.status() >= 400) failedLocal.push(`HTTP ${res.status()} ${u.replace(localBase, "/")}`);
    });

    try {
      await page.goto(localBase, { waitUntil: "domcontentloaded", timeout: 30_000 });
    } catch (e) {
      report.failures.push(`本地镜像打开超时：${e instanceof Error ? e.message.split("\n")[0]!.slice(0, 100) : "未知错误"}`);
    }
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await page.addStyleTag({ content: NO_ANIM_CSS }).catch(() => {});
    await autoScrollFully(page).catch(() => {});
    await waitForSettle(page, { floorMs: 400, capMs: 12_000 }).catch(() => {});
    await page
      .evaluate(() => Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => {}))))
      .catch(() => {});

    const mirrorShotPath = path.join(mirrorDir, "render.png");
    await page.screenshot({ path: mirrorShotPath, fullPage: true, timeout: 60_000 });

    const diag = (await page.evaluate(`(() => {
      const imgs = Array.from(document.images);
      let broken = 0;
      for (const img of imgs) {
        const src = img.currentSrc || img.src || "";
        if (!src || src.startsWith("data:")) continue;
        if (!img.complete || img.naturalWidth === 0) broken++;
      }
      let fontErrors = 0;
      try {
        if (document.fonts) {
          for (const f of document.fonts) if (f.status === "error") fontErrors++;
        }
      } catch (e) {}
      return { images: imgs.length, brokenImages: broken, fontErrors: fontErrors };
    })()`)) as { images: number; brokenImages: number; fontErrors: number };

    report.images = diag.images;
    report.brokenImages = diag.brokenImages;
    report.fontErrors = diag.fontErrors;
    report.localFailedUrls = [...new Set(failedLocal)].slice(0, 20);
    report.localFailedRequests = new Set(failedLocal).size;
    report.mirrorShotRel = "mirror/render.png";

    const mirrorPng = PNG.sync.read(await readFile(mirrorShotPath));
    report.mirror = { width: mirrorPng.width, height: mirrorPng.height };
    const w = Math.min(originalPng.width, mirrorPng.width);
    const h = Math.min(originalPng.height, mirrorPng.height);
    const totalPixels = Math.max(1, w * h);
    const a = cropPng(originalPng, w, h);
    const b = cropPng(mirrorPng, w, h);
    const diff = new PNG({ width: w, height: h });
    const diffPixels = pixelmatch(a.data, b.data, diff.data, w, h, { threshold: 0.1, includeAA: false });
    await writeFile(path.join(mirrorDir, "diff.png"), PNG.sync.write(diff));
    report.diffRel = "mirror/diff.png";
    report.diffPixels = diffPixels;
    report.totalPixels = totalPixels;
    const hPenalty = h / Math.max(originalPng.height, mirrorPng.height, 1);
    const wPenalty = w / Math.max(originalPng.width, mirrorPng.width, 1);
    const sim = (1 - diffPixels / totalPixels) * hPenalty * wPenalty * 100;
    report.pixelSimilarity = Math.round(Math.max(0, Math.min(100, sim)) * 10) / 10;

    if (report.brokenImages > 0) {
      report.failures.push(`镜像页有 ${report.brokenImages}/${report.images} 张图片未加载`);
    }
    if (report.fontErrors > 0) report.failures.push(`字体加载失败 ${report.fontErrors} 个`);
    if (report.localFailedRequests > 0) {
      report.failures.push(`本地资源请求失败 ${report.localFailedRequests} 个：${report.localFailedUrls.slice(0, 3).join("；")}`);
    }
    if (report.pixelSimilarity < threshold) {
      report.failures.push(
        `视觉相似度 ${report.pixelSimilarity} 低于阈值 ${threshold}（原站 ${originalPng.width}×${originalPng.height} / 镜像 ${mirrorPng.width}×${mirrorPng.height}）`,
      );
    }
    report.verified = true;
    report.pass = report.failures.length === 0;
    return await save(report);
  } catch (e) {
    report.failures.push(`镜像校验异常：${e instanceof Error ? e.message.split("\n")[0]!.slice(0, 120) : "未知错误"}`);
    report.pass = false;
    return await save(report);
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}