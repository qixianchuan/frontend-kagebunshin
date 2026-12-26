import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserContext } from "playwright-core";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { launchBrowser } from "../capture/launch";
import { freezePageForScreenshot, injectFreezeStyle } from "../capture/page-snapshot";
import { extractPageContent } from "../capture/page-content";
import { serve } from "../capture/serve";
import { autoScrollFully } from "../util/scroll";
import { waitForSettle } from "../util/settle";
import { isInsideDir, strictRelPath } from "../util/pathsafe";
import { compareContentSnapshots, parseContentSnapshot, type ContentSnapshot } from "../util/content";
import { abortError, isAbortError, throwIfAborted } from "../util/abort";
import type {
  MirrorContentReport,
  MirrorPageReport,
  MirrorRemoteDepsReport,
  MirrorVerifyReport,
  MirrorViewportReport,
} from "../artifacts/types";
import { writeMirrorReport } from "../artifacts/store";

export type { MirrorPageReport, MirrorVerifyReport } from "../artifacts/types";

/**
 * 镜像影分身的「原站 vs 本地副本」视觉/内容校验（第 107 轮，第 108 轮逐页校验，第 120 轮内容+多视口）。
 *
 * 镜像路线的资源门禁只能证明「文件都下载了」，不能证明「打开后画面和原站一致」：
 * CSS 嵌套 @import 漏资源、字体 404、内联背景图没本地化、脚本因 MIME 被拦，
 * 都会表现为「资源统计看着全，但样式/内容破了」。这里用与重建路线同源的浏览器
 * 渲染口径，把本地 site/ 通过 HTTP 服务打开，与原站截图做像素比对，并统计
 * 破图 / 字体失败 / 本地请求失败，全部通过才算镜像校验通过。
 *
 * 第 108 轮：归档为每个页面保存原站截图（meta.pages[].shot），校验从入口页扩展到
 * 所有有截图的归档页；顶层字段仍描述入口页（兼容旧 UI/任务），`pages` 给出逐页明细。
 *
 * 第 120 轮新增三道内容门（均向后兼容旧任务）：
 * - 文字内容一致性：归档写 content/page-N.json（原站可见文字+DOM 统计），校验时与
 *   本地镜像提取的可见文字做二元组 Dice 相似度，低于 contentThreshold（默认 95）失败；
 * - 离线依赖审计：归档把重写后仍保留远程 URL 的未本地化引用写入 meta.remoteDeps，
 *   校验时任何未本地化远程依赖都记为失败（离线副本不应偷偷联网补内容）；
 * - 多视口校验：归档默认额外抓 375px 移动视口原站截图（meta.pages[].extraShots），
 *   校验逐页逐视口比像素/破图/本地请求；旧任务无 extraShots 时只校验主视口。
 */
export interface MirrorVerifyOptions {
  channel?: string;
  /** 像素相似度阈值（0~100，默认 90） */
  threshold?: number;
  /** 文字内容相似度阈值（0~100，默认 95；原站无内容快照时跳过） */
  contentThreshold?: number;
  allowLoopback?: boolean;
  /** 第 121 轮：协作取消信号 */
  signal?: AbortSignal;
}

type PageMetrics = Omit<MirrorPageReport, "htmlRel" | "sourceUrl" | "extraViewports">;

function cropPng(src: PNG, w: number, h: number): PNG {
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    src.data.copy(out.data, y * w * 4, y * src.width * 4, y * src.width * 4 + w * 4);
  }
  return out;
}

function clampPercent(v: number | undefined, fallback: number): number {
  return Math.max(0, Math.min(100, typeof v === "number" && Number.isFinite(v) ? v : fallback));
}

function emptyMetrics(): PageMetrics {
  return {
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

function basePageReport(htmlRel: string): MirrorPageReport {
  return { htmlRel, ...emptyMetrics() };
}

function baseViewportReport(width: number): MirrorViewportReport {
  return { width, ...emptyMetrics() };
}

function baseReport(htmlRel: string, threshold: number, contentThreshold: number): MirrorVerifyReport {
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
    contentThreshold,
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

function parseRemoteDeps(metaRemote: unknown, metaRewrite: unknown): MirrorRemoteDepsReport | null {
  let count: number | null = null;
  let urls: string[] = [];
  if (metaRemote && typeof metaRemote === "object" && !Array.isArray(metaRemote)) {
    const rec = metaRemote as { count?: unknown; urls?: unknown };
    if (typeof rec.count === "number" && Number.isFinite(rec.count) && rec.count >= 0) count = Math.floor(rec.count);
    if (Array.isArray(rec.urls)) urls = rec.urls.filter((u): u is string => typeof u === "string").slice(0, 50);
  }
  let keptRemoteRefs = 0;
  if (metaRewrite && typeof metaRewrite === "object" && !Array.isArray(metaRewrite)) {
    const v = (metaRewrite as { htmlKeptRemote?: unknown }).htmlKeptRemote;
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) keptRemoteRefs = Math.floor(v);
  }
  if (count === null && keptRemoteRefs > 0) count = keptRemoteRefs;
  if ((count ?? 0) <= 0 && urls.length === 0) return null;
  return { count: Math.max(count ?? 0, urls.length), urls };
}

/** 读取归档写下的原站内容快照；无 content 字段返回 snapshot:null 且无错（旧任务兼容） */
async function loadContentSnapshot(
  jobDir: string,
  relRaw: unknown,
): Promise<{ snapshot: ContentSnapshot | null; error?: string }> {
  if (typeof relRaw !== "string" || relRaw.trim() === "") return { snapshot: null };
  let rel = "";
  try {
    rel = strictRelPath(relRaw, "", "pages[].content");
  } catch {
    return { snapshot: null, error: "原站内容快照路径非法" };
  }
  const abs = path.join(jobDir, rel);
  if (!isInsideDir(jobDir, abs) || !(await stat(abs).catch(() => null))) {
    return { snapshot: null, error: `缺少原站内容快照：${rel}` };
  }
  try {
    const raw = JSON.parse(await readFile(abs, "utf8")) as unknown;
    const snap = parseContentSnapshot(raw);
    if (!snap) return { snapshot: null, error: `原站内容快照格式非法：${rel}` };
    return { snapshot: snap };
  } catch (e) {
    return { snapshot: null, error: `读取原站内容快照失败：${e instanceof Error ? e.message.slice(0, 80) : "未知错误"}` };
  }
}

function failedContentReport(original: ContentSnapshot, threshold: number, mirrorText = ""): MirrorContentReport {
  return {
    verified: false,
    textSimilarity: 0,
    threshold,
    originalTextLength: Array.from(original.text).length,
    mirrorTextLength: Array.from(mirrorText).length,
    original: original.stats,
    mirror: { elements: 0, images: 0, links: 0, shadowRoots: 0 },
    missingSamples: [],
  };
}

async function verifyOneViewport(
  context: BrowserContext,
  targetUrl: string,
  originalPng: PNG,
  mirrorAbs: string,
  diffAbs: string,
  mirrorRel: string,
  diffRel: string,
  threshold: number,
  contentThreshold: number,
  localBase: string,
  opts: { viewportWidth: number; viewportHeight: number; originalContent?: ContentSnapshot | null; signal?: AbortSignal },
): Promise<PageMetrics> {
  throwIfAborted(opts.signal);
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
      await page.setViewportSize({ width: opts.viewportWidth, height: opts.viewportHeight });
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    } catch (e) {
      const msg = e instanceof Error ? e.message.split("\n")[0]!.slice(0, 100) : "未知错误";
      throw new Error(`本地镜像打开超时：${msg}`);
    }
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    // 第 111 轮：先冻动画再滚动/settle（保持镜像侧原节奏），画前再 decode 图片 + 两帧 rAF
    await injectFreezeStyle(page);
    await autoScrollFully(page).catch(() => {});
    throwIfAborted(opts.signal);
    await waitForSettle(page, { floorMs: 400, capMs: 12_000 }).catch(() => {});
    throwIfAborted(opts.signal);
    await freezePageForScreenshot(page, { injectStyle: false });

    // 第 120 轮：提取镜像页可见文字/DOM 统计（只对主视口做文字一致性校验）
    let mirrorContent: ContentSnapshot | null = null;
    if (opts.originalContent) {
      mirrorContent = await extractPageContent(page);
    }

    await mkdir(path.dirname(mirrorAbs), { recursive: true }).catch(() => {});
    await page.screenshot({ path: mirrorAbs, fullPage: true, timeout: 60_000 });
    throwIfAborted(opts.signal);

    const diag = (await page.evaluate(`(() => {
      // 第 120 轮：document.images 不含 open Shadow DOM，逐 root 统计（含声明式 shadow）
      const roots = [document];
      for (let i = 0; i < roots.length; i++) {
        let all = [];
        try { all = Array.from(roots[i].querySelectorAll("*")); } catch (e) { all = []; }
        for (const el of all) if (el && el.shadowRoot) roots.push(el.shadowRoot);
      }
      let images = 0;
      let broken = 0;
      for (const root of roots) {
        let imgs = [];
        try { imgs = Array.from(root.querySelectorAll("img")); } catch (e) { imgs = []; }
        images += imgs.length;
        for (const img of imgs) {
          const src = img.currentSrc || img.src || "";
          if (!src || src.startsWith("data:")) continue;
          if (!img.complete || img.naturalWidth === 0) broken++;
        }
      }
      let fontErrors = 0;
      try {
        if (document.fonts) {
          for (const f of document.fonts) if (f.status === "error") fontErrors++;
        }
      } catch (e) {}
      return { images: images, brokenImages: broken, fontErrors: fontErrors };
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

    const r = emptyMetrics();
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
    // 第 120 轮：文字内容一致性门（原站内容快照缺失的旧任务跳过）
    if (opts.originalContent) {
      if (!mirrorContent) {
        r.content = failedContentReport(opts.originalContent, contentThreshold);
        r.failures.push("无法提取镜像页文字内容，内容一致性校验未完成");
      } else {
        const c = compareContentSnapshots(opts.originalContent, mirrorContent, contentThreshold);
        r.content = c;
        if (c.textSimilarity < contentThreshold) {
          const sample = c.missingSamples.length > 0 ? `；缺失示例：${c.missingSamples.slice(0, 2).join(" / ")}` : "";
          r.failures.push(
            `文字内容相似度 ${c.textSimilarity}% 低于阈值 ${contentThreshold}（原站 ${c.originalTextLength} 字 / 镜像 ${c.mirrorTextLength} 字${sample}）`,
          );
        }
      }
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
  const threshold = clampPercent(options.threshold, 90);
  const contentThreshold = clampPercent(options.contentThreshold, 95);
  throwIfAborted(options.signal);
  let htmlRel = "index.html";
  const mirrorDir = path.join(dir, "mirror");
  await mkdir(mirrorDir, { recursive: true }).catch(() => {});
  const save = async (r: MirrorVerifyReport): Promise<MirrorVerifyReport> => {
    await writeMirrorReport(dir, r);
    return r;
  };

  let meta: {
    sourceUrl?: unknown;
    htmlRel?: unknown;
    entryShot?: unknown;
    pages?: unknown;
    rewrite?: unknown;
    remoteDeps?: unknown;
  };
  try {
    meta = JSON.parse(await readFile(path.join(dir, "archive.meta.json"), "utf8")) as typeof meta;
  } catch (e) {
    const r = baseReport(htmlRel, threshold, contentThreshold);
    r.failures.push(`读取 archive.meta.json 失败：${e instanceof Error ? e.message.slice(0, 100) : "未知错误"}`);
    return save(r);
  }

  const report = baseReport(typeof meta.htmlRel === "string" ? meta.htmlRel : htmlRel, threshold, contentThreshold);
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

  // 第 120 轮：离线依赖审计（meta.remoteDeps 新任务；旧任务回退 rewrite.htmlKeptRemote）
  const remoteDeps = parseRemoteDeps(meta.remoteDeps, meta.rewrite);
  if (remoteDeps) {
    report.remoteDeps = remoteDeps;
    const detail =
      remoteDeps.urls.length > 0
        ? `：${remoteDeps.urls.slice(0, 3).join("；")}${remoteDeps.count > remoteDeps.urls.length ? " …" : ""}`
        : "";
    report.failures.push(`离线依赖未本地化 ${remoteDeps.count} 个（仍保留远程 URL，离线打开将缺失）${detail}`);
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

  // 收集 meta.pages 里每页的额外视口截图与内容快照引用（按 htmlRel 建索引）
  type RawPageMeta = { htmlRel?: unknown; shot?: unknown; url?: unknown; finalUrl?: unknown; extraShots?: unknown; content?: unknown };
  const rawPageList: RawPageMeta[] = Array.isArray(meta.pages)
    ? meta.pages.filter((x): x is RawPageMeta => !!x && typeof x === "object" && !Array.isArray(x))
    : [];
  const pageMetaByRel = new Map<string, RawPageMeta>();
  for (const rec of rawPageList) {
    if (typeof rec.htmlRel === "string" && !pageMetaByRel.has(rec.htmlRel)) pageMetaByRel.set(rec.htmlRel, rec);
  }
  const parseExtraShots = (rec: RawPageMeta | undefined): Array<{ width: number; shotRel: string }> => {
    if (!rec || !Array.isArray(rec.extraShots)) return [];
    const out: Array<{ width: number; shotRel: string }> = [];
    const seen = new Set<number>();
    for (const raw of rec.extraShots) {
      if (!raw || typeof raw !== "object") continue;
      const x = raw as { width?: unknown; shot?: unknown };
      if (typeof x.width !== "number" || !Number.isFinite(x.width) || x.width < 240 || x.width > 3840) continue;
      if (typeof x.shot !== "string" || x.shot.trim() === "") continue;
      const width = Math.floor(x.width);
      if (seen.has(width)) continue;
      let shotRel = "";
      try {
        shotRel = strictRelPath(x.shot, "", "pages[].extraShots[].shot");
      } catch {
        continue;
      }
      const abs = path.join(dir, shotRel);
      // 声明过的截图必须进入校验；缺失与损坏统一由读取分支记录失败。
      if (!isInsideDir(dir, abs)) continue;
      seen.add(width);
      out.push({ width, shotRel });
    }
    return out.sort((a, b) => a.width - b.width);
  };

  // 第 108 轮：收集所有带原站截图的归档页（入口页固定排第 0；旧任务无 pages[].shot 时只校验入口）
  const entryRec = pageMetaByRel.get(htmlRel) ?? rawPageList[0];
  const checks: Array<{
    htmlRel: string;
    shotRel: string;
    sourceUrl?: string;
    extraShots: Array<{ width: number; shotRel: string }>;
    contentRel?: unknown;
  }> = [
    {
      htmlRel,
      shotRel: entryShotRel,
      ...(typeof meta.sourceUrl === "string" ? { sourceUrl: meta.sourceUrl } : {}),
      extraShots: parseExtraShots(entryRec),
      contentRel: entryRec?.content,
    },
  ];
  const seenRel = new Set<string>([htmlRel]);
  for (const rec of rawPageList) {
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
    checks.push({
      htmlRel: pageRel,
      shotRel,
      ...(srcUrl ? { sourceUrl: srcUrl } : {}),
      extraShots: parseExtraShots(rec),
      contentRel: rec.content,
    });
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
      throwIfAborted(options.signal);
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
      // 第 120 轮：加载该页原站内容快照（旧任务无 content 字段时 snapshot=null 跳过内容门）
      const loadedContent = await loadContentSnapshot(dir, c.contentRel);
      const originalContent = loadedContent.snapshot;
      const mirrorRel = isEntry ? "mirror/render.png" : `mirror/pages/page-${i + 1}/render.png`;
      const diffRel = isEntry ? "mirror/diff.png" : `mirror/pages/page-${i + 1}/diff.png`;
      const mirrorAbs = path.join(dir, mirrorRel);
      const diffAbs = path.join(dir, diffRel);
      const targetUrl = isEntry ? localBase : localPageUrl(localBase, c.htmlRel);
      try {
        const primary = await verifyOneViewport(
          context,
          targetUrl,
          originalPng,
          mirrorAbs,
          diffAbs,
          mirrorRel,
          diffRel,
          threshold,
          contentThreshold,
          localBase,
          { viewportWidth: originalPng.width, viewportHeight: 900, originalContent, signal: options.signal },
        );
        const pr = basePageReport(c.htmlRel);
        Object.assign(pr, primary);
        if (c.sourceUrl) pr.sourceUrl = c.sourceUrl;
        if (loadedContent.error) {
          pr.failures.push(loadedContent.error);
          pr.pass = false;
        }
        // 第 120 轮：额外视口逐页校验（旧任务没有 extraShots 时跳过）
        if (c.extraShots.length) pr.primaryPass = pr.pass;
        const extras: MirrorViewportReport[] = [];
        for (const ex of c.extraShots) {
          throwIfAborted(options.signal);
          const exShotAbs = path.join(dir, ex.shotRel);
          let exPng: PNG;
          try {
            exPng = PNG.sync.read(await readFile(exShotAbs));
          } catch (e) {
            const ev = baseViewportReport(ex.width);
            ev.failures.push(`读取原站截图失败：${e instanceof Error ? e.message.slice(0, 100) : "未知错误"}`);
            extras.push(ev);
            pr.failures.push(`子视口 ${ex.width}px：${ev.failures[0]}`);
            pr.pass = false;
            continue;
          }
          const exMirrorRel = `mirror/viewports/${ex.width}/page-${i + 1}/render.png`;
          const exDiffRel = `mirror/viewports/${ex.width}/page-${i + 1}/diff.png`;
          try {
            const m = await verifyOneViewport(
              context,
              targetUrl,
              exPng,
              path.join(dir, exMirrorRel),
              path.join(dir, exDiffRel),
              exMirrorRel,
              exDiffRel,
              threshold,
              contentThreshold,
              localBase,
              {
                viewportWidth: ex.width,
                viewportHeight: ex.width <= 480 ? 812 : 900,
                originalContent: null,
                signal: options.signal,
              },
            );
            const { content: _ignoredContent, ...rest } = m;
            const ev: MirrorViewportReport = { width: ex.width, ...rest };
            extras.push(ev);
            if (!ev.pass) {
              for (const f of ev.failures) pr.failures.push(`子视口 ${ex.width}px：${f}`);
              pr.pass = false;
            }
          } catch (e) {
            if (options.signal?.aborted || isAbortError(e)) throw abortError();
            const msg = e instanceof Error ? e.message.split("\n")[0]!.slice(0, 120) : "未知错误";
            const ev = baseViewportReport(ex.width);
            ev.failures.push(`校验异常：${msg}`);
            extras.push(ev);
            pr.failures.push(`子视口 ${ex.width}px：校验异常：${msg}`);
            pr.pass = false;
          }
        }
        if (extras.length > 0) pr.extraViewports = extras;
        pageReports.push(pr);
      } catch (e) {
        if (options.signal?.aborted || isAbortError(e)) throw abortError();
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
      if (entryPage.content) report.content = entryPage.content;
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
    if (options.signal?.aborted || isAbortError(e)) throw abortError();
    report.verified = false;
    report.failures.push(`镜像校验异常：${e instanceof Error ? e.message.split("\n")[0]!.slice(0, 120) : "未知错误"}`);
    report.pass = false;
    return await save(report);
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}