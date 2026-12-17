import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserContext } from "playwright-core";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { launchBrowser } from "../capture/launch";
import { NO_ANIM_CSS } from "../capture/no-anim-css";
import { serve } from "../capture/serve";
import { autoScrollFully } from "../util/scroll";
import { waitForSettle } from "../util/settle";
import { isInsideDir, strictRelPath } from "../util/pathsafe";

/**
 * 镜像影分身的「原站 vs 本地副本」视觉/内容校验（第 107 轮，第 108 轮起逐页校验）。
 *
 * 镜像路线的资源门禁只能证明「文件都下载了」，不能证明「打开后画面和原站一致」：
 * CSS 嵌套 @import 漏资源、字体 404、内联背景图没本地化、脚本因 MIME 被拦，
 * 都会表现为「资源统计看着全，但样式/内容破了」。这里用与重建路线同源的浏览器
 * 渲染口径，把本地 site/ 通过 HTTP 服务打开，与原站截图做像素比对，并统计
 * 破图 / 字体失败 / 本地请求失败，全部通过才算镜像校验通过。
 *
 * 第 108 轮：归档为每个页面保存原站截图（meta.pages[].shot），校验从入口页扩展到
 * 所有有截图的归档页；顶层字段仍描述入口页（兼容旧 UI/任务），`pages` 给出逐页明细。
 */
export interface MirrorVerifyOptions {
  channel?: string;
  /** 像素相似度阈值（0~100，默认 90） */
  threshold?: number;
  allowLoopback?: boolean;
}

export interface MirrorPageReport {
  htmlRel: string;
  sourceUrl?: string;
  pass: boolean;
  verified: boolean;
  original: { width: number; height: number };
  mirror: { width: number; height: number };
  diffPixels: number;
  totalPixels: number;
  /** 0~100：min 区域像素相似度 × 宽高比惩罚 */
  pixelSimilarity: number;
  images: number;
  brokenImages: number;
  fontErrors: number;
  localFailedRequests: number;
  localFailedUrls: string[];
  failures: string[];
  mirrorShotRel: string | null;
  diffRel: string | null;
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
  /** 第 108 轮：逐页校验明细（第 0 项为入口页；旧报告无此字段） */
  pages?: MirrorPageReport[];
}

function cropPng(src: PNG, w: number, h: number): PNG {
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    src.data.copy(out.data, y * w * 4, y * src.width * 4, y * src.width * 4 + w * 4);
  }
  return out;
}

function basePageReport(htmlRel: string): MirrorPageReport {
  return {
    htmlRel,
    pass: false,
    verified: false,
    original: { width: 0, height: 0 },
    mirror: { width: 0, height: 0 },
    diffPixels: 0,
    totalPixels: 0,
    pixelSimilarity: 0,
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
    pages: [],
  };
}

function localPageUrl(localBase: string, htmlRel: string): string {
  const encoded = htmlRel.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return new URL(encoded, localBase).href;
}

async function verifyOnePage(
  context: BrowserContext,
  targetUrl: string,
  originalPng: PNG,
  mirrorAbs: string,
  diffAbs: string,
  mirrorRel: string,
  diffRel: string,
  threshold: number,
  localBase: string,
): Promise<MirrorPageReport> {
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
    try {
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    } catch (e) {
      const msg = e instanceof Error ? e.message.split("\n")[0]!.slice(0, 100) : "未知错误";
      throw new Error(`本地镜像打开超时：${msg}`);
    }
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await page.addStyleTag({ content: NO_ANIM_CSS }).catch(() => {});
    await autoScrollFully(page).catch(() => {});
    await waitForSettle(page, { floorMs: 400, capMs: 12_000 }).catch(() => {});
    await page
      .evaluate(() => Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => {}))))
      .catch(() => {});

    await mkdir(path.dirname(mirrorAbs), { recursive: true }).catch(() => {});
    await page.screenshot({ path: mirrorAbs, fullPage: true, timeout: 60_000 });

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

    const mirrorPng = PNG.sync.read(await readFile(mirrorAbs));
    const w = Math.min(originalPng.width, mirrorPng.width);
    const h = Math.min(originalPng.height, mirrorPng.height);
    const totalPixels = Math.max(1, w * h);
    const a = cropPng(originalPng, w, h);
    const b = cropPng(mirrorPng, w, h);
    const diff = new PNG({ width: w, height: h });
    const diffPixels = pixelmatch(a.data, b.data, diff.data, w, h, { threshold: 0.1, includeAA: false });
    await mkdir(path.dirname(diffAbs), { recursive: true }).catch(() => {});
    await writeFile(diffAbs, PNG.sync.write(diff));
    const hPenalty = h / Math.max(originalPng.height, mirrorPng.height, 1);
    const wPenalty = w / Math.max(originalPng.width, mirrorPng.width, 1);
    const sim = (1 - diffPixels / totalPixels) * hPenalty * wPenalty * 100;

    const r = basePageReport("");
    r.original = { width: originalPng.width, height: originalPng.height };
    r.mirror = { width: mirrorPng.width, height: mirrorPng.height };
    r.mirrorShotRel = mirrorRel;
    r.diffRel = diffRel;
    r.diffPixels = diffPixels;
    r.totalPixels = totalPixels;
    r.pixelSimilarity = Math.round(Math.max(0, Math.min(100, sim)) * 10) / 10;
    r.images = diag.images;
    r.brokenImages = diag.brokenImages;
    r.fontErrors = diag.fontErrors;
    r.localFailedUrls = [...new Set(failedLocal)].slice(0, 20);
    r.localFailedRequests = new Set(failedLocal).size;

    if (r.brokenImages > 0) r.failures.push(`镜像页有 ${r.brokenImages}/${r.images} 张图片未加载`);
    if (r.fontErrors > 0) r.failures.push(`字体加载失败 ${r.fontErrors} 个`);
    if (r.localFailedRequests > 0) {
      r.failures.push(`本地资源请求失败 ${r.localFailedRequests} 个：${r.localFailedUrls.slice(0, 3).join("；")}`);
    }
    if (r.pixelSimilarity < threshold) {
      r.failures.push(
        `视觉相似度 ${r.pixelSimilarity} 低于阈值 ${threshold}（原站 ${originalPng.width}×${originalPng.height} / 镜像 ${mirrorPng.width}×${mirrorPng.height}）`,
      );
    }
    r.verified = true;
    r.pass = r.failures.length === 0;
    return r;
  } finally {
    await page.close().catch(() => {});
  }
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
    pages?: unknown;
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

  // 原站截图路径：入口页优先 archive.meta.json 的 entryShot，旧任务回退 shots/1440.png
  let entryShotRel = "shots/1440.png";
  if (typeof meta.entryShot === "string" && meta.entryShot.trim() !== "") {
    try {
      entryShotRel = strictRelPath(meta.entryShot, "shots/1440.png", "entryShot");
    } catch {
      report.failures.push("archive.meta.json 的 entryShot 非法");
      return save(report);
    }
  }
  const entryShotPath = path.join(dir, entryShotRel);
  if (!isInsideDir(dir, entryShotPath) || !(await stat(entryShotPath).catch(() => null))) {
    report.failures.push(`缺少原站对照截图：${entryShotRel}`);
    return save(report);
  }

  // 第 108 轮：收集所有带原站截图的归档页（入口页固定排第 0；旧任务无 pages[].shot 时只校验入口）
  const checks: Array<{ htmlRel: string; shotRel: string; sourceUrl?: string }> = [
    {
      htmlRel,
      shotRel: entryShotRel,
      ...(typeof meta.sourceUrl === "string" ? { sourceUrl: meta.sourceUrl } : {}),
    },
  ];
  const seenRel = new Set<string>([htmlRel]);
  if (Array.isArray(meta.pages)) {
    for (const raw of meta.pages) {
      if (!raw || typeof raw !== "object") continue;
      const rec = raw as { htmlRel?: unknown; shot?: unknown; url?: unknown; finalUrl?: unknown };
      if (typeof rec.htmlRel !== "string" || typeof rec.shot !== "string" || rec.shot.trim() === "") continue;
      let pageRel = "";
      let shotRel = "";
      try {
        pageRel = strictRelPath(rec.htmlRel, "", "pages[].htmlRel");
        shotRel = strictRelPath(rec.shot, "", "pages[].shot");
      } catch {
        continue;
      }
      if (seenRel.has(pageRel)) continue;
      if (!pageRel || !shotRel) continue;
      // 文件不存在时跳过该子页（旧/失败截图不阻塞入口；新任务正常都有截图）
      const pagePath = path.join(siteDir, pageRel);
      const shotPath = path.join(dir, shotRel);
      if (!isInsideDir(siteDir, pagePath) || !(await stat(pagePath).catch(() => null))) continue;
      if (!isInsideDir(dir, shotPath) || !(await stat(shotPath).catch(() => null))) continue;
      seenRel.add(pageRel);
      const srcUrl =
        typeof rec.finalUrl === "string" ? rec.finalUrl : typeof rec.url === "string" ? rec.url : undefined;
      checks.push({ htmlRel: pageRel, shotRel, ...(srcUrl ? { sourceUrl: srcUrl } : {}) });
    }
  }

  let server: Awaited<ReturnType<typeof serve>> | undefined;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    const entryOriginal = PNG.sync.read(await readFile(entryShotPath));
    report.width = entryOriginal.width;
    report.height = entryOriginal.height;
    report.original = { width: entryOriginal.width, height: entryOriginal.height };

    server = await serve(siteDir, { entry: htmlRel, host: "127.0.0.1" });
    const localBase = server.url;
    browser = await launchBrowser(options.channel);
    const context = await browser.newContext({
      viewport: { width: entryOriginal.width, height: 900 },
      deviceScaleFactor: 1,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      colorScheme: "light",
    });

    const pageReports: MirrorPageReport[] = [];
    for (let i = 0; i < checks.length; i++) {
      const c = checks[i]!;
      const isEntry = i === 0;
      let shotPath = entryShotPath;
      if (!isEntry) {
        shotPath = path.join(dir, c.shotRel);
      }
      let originalPng: PNG;
      try {
        originalPng = isEntry ? entryOriginal : PNG.sync.read(await readFile(shotPath));
      } catch (e) {
        const pr = basePageReport(c.htmlRel);
        pr.failures.push(`读取原站截图失败：${e instanceof Error ? e.message.slice(0, 100) : "未知错误"}`);
        if (c.sourceUrl) pr.sourceUrl = c.sourceUrl;
        pageReports.push(pr);
        continue;
      }
      const mirrorRel = isEntry ? "mirror/render.png" : `mirror/pages/page-${i + 1}/render.png`;
      const diffRel = isEntry ? "mirror/diff.png" : `mirror/pages/page-${i + 1}/diff.png`;
      const mirrorAbs = path.join(dir, mirrorRel);
      const diffAbs = path.join(dir, diffRel);
      const targetUrl = isEntry ? localBase : localPageUrl(localBase, c.htmlRel);
      try {
        const pr = await verifyOnePage(
          context,
          targetUrl,
          originalPng,
          mirrorAbs,
          diffAbs,
          mirrorRel,
          diffRel,
          threshold,
          localBase,
        );
        pr.htmlRel = c.htmlRel;
        if (c.sourceUrl) pr.sourceUrl = c.sourceUrl;
        pageReports.push(pr);
      } catch (e) {
        const msg = e instanceof Error ? e.message.split("\n")[0]!.slice(0, 120) : "未知错误";
        if (isEntry) throw e;
        const pr = basePageReport(c.htmlRel);
        pr.failures.push(`镜像校验异常：${msg}`);
        if (c.sourceUrl) pr.sourceUrl = c.sourceUrl;
        pageReports.push(pr);
      }
    }
    report.pages = pageReports;

    const entryPage = pageReports[0];
    if (entryPage) {
      report.width = entryPage.original.width || entryPage.mirror.width || report.width;
      report.height = entryPage.original.height || entryPage.mirror.height || report.height;
      report.original = entryPage.original;
      report.mirror = entryPage.mirror;
      report.diffPixels = entryPage.diffPixels;
      report.totalPixels = entryPage.totalPixels;
      report.pixelSimilarity = entryPage.pixelSimilarity;
      report.images = entryPage.images;
      report.brokenImages = entryPage.brokenImages;
      report.fontErrors = entryPage.fontErrors;
      report.localFailedRequests = entryPage.localFailedRequests;
      report.localFailedUrls = entryPage.localFailedUrls;
      report.mirrorShotRel = entryPage.mirrorShotRel;
      report.diffRel = entryPage.diffRel;
      report.failures.push(...entryPage.failures);
      for (const pr of pageReports.slice(1)) {
        for (const f of pr.failures) report.failures.push(`子页 ${pr.htmlRel}：${f}`);
      }
      report.verified = entryPage.verified;
      report.pass = pageReports.length > 0 && pageReports.every((p) => p.pass && p.verified) && report.failures.length === 0;
    } else {
      report.failures.push("镜像校验异常：没有可校验的页面");
      report.pass = false;
    }
    return await save(report);
  } catch (e) {
    report.verified = false;
    report.failures.push(`镜像校验异常：${e instanceof Error ? e.message.split("\n")[0]!.slice(0, 120) : "未知错误"}`);
    report.pass = false;
    return await save(report);
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}