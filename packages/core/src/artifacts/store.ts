import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { buildMirrorPlan } from "../verify/mirror-plan";
import path from "node:path";
import { isInsideDir, strictRelPath } from "../util/pathsafe";
import { summarizeArchive } from "./summary";
import type {
  ArchiveByteBudgetSummary,
  ArchiveMetaFile,
  ArchiveRewriteSummary,
  MirrorContentReport,
  MirrorContentStats,
  MirrorPageReport,
  MirrorRemoteDepsReport,
  MirrorVerifyReport,
  MirrorViewportReport,
  RestoredArchiveArtifact,
} from "./types";

/**
 * 镜像归档产物的磁盘契约与恢复读取（第 109 轮）。
 *
 * 写入：archive.ts / mirror-verify.ts 通过本模块写 `archive.meta.json` 与
 * `mirror/mirror-report.json`，文件名与结构只有这一处定义。
 * 读取：Web 恢复任务（server.ts）调用 `readArchiveArtifact`，不再自己手写
 * 一套字段默认值与越界校验——第 108 轮加 `pages` 时就是靠人工在两处同步的。
 */

export const ARCHIVE_META_FILE = "archive.meta.json";
export const MIRROR_REPORT_REL = "mirror/mirror-report.json";

/** 写 archive.meta.json（保留既有 2 空格缩进，便于人工排查） */
export async function writeArchiveMeta(jobDir: string, meta: ArchiveMetaFile): Promise<void> {
  await writeFile(path.join(jobDir, ARCHIVE_META_FILE), JSON.stringify(meta, null, 2), "utf8");
}

/** 写 mirror/mirror-report.json；报告写失败不影响校验结果返回（与旧行为一致） */
export async function writeMirrorReport(jobDir: string, report: MirrorVerifyReport): Promise<void> {
  await mkdir(path.join(jobDir, "mirror"), { recursive: true }).catch(() => {});
  await writeFile(path.join(jobDir, MIRROR_REPORT_REL), JSON.stringify(report, null, 2), "utf8").catch(() => {});
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
}

/** 第 135 轮：校验 archive.meta.json 里的 byteBudget（旧任务无字段保留 undefined，损坏形状丢弃） */
export function parseArchiveByteBudget(v: unknown): ArchiveByteBudgetSummary | undefined {
  if (!isRecord(v)) return undefined;
  const limit = v.limit;
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 1) return undefined;
  const fields = ["usedBytes", "skippedShots", "skippedPages", "skippedResources"] as const;
  const out: Partial<Record<(typeof fields)[number], number>> = {};
  for (const f of fields) {
    const n = v[f];
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return undefined;
    out[f] = n;
  }
  return {
    limit,
    usedBytes: out.usedBytes!,
    skippedShots: out.skippedShots!,
    skippedPages: out.skippedPages!,
    skippedResources: out.skippedResources!,
  };
}

function dimension(v: unknown): { width: number; height: number } {
  if (!isRecord(v)) return { width: 0, height: 0 };
  return { width: num(v.width), height: num(v.height) };
}

function nullableString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function finiteNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function contentStats(v: unknown): MirrorContentStats {
  if (!isRecord(v)) return { elements: 0, images: 0, links: 0, shadowRoots: 0 };
  return {
    elements: num(v.elements),
    images: num(v.images),
    links: num(v.links),
    shadowRoots: num(v.shadowRoots),
  };
}

function parseMirrorContent(v: unknown): MirrorContentReport | undefined {
  if (!isRecord(v)) return undefined;
  return {
    verified: v.verified === true,
    textSimilarity: finiteNum(v.textSimilarity),
    threshold: finiteNum(v.threshold, 95),
    originalTextLength: num(v.originalTextLength),
    mirrorTextLength: num(v.mirrorTextLength),
    original: contentStats(v.original),
    mirror: contentStats(v.mirror),
    missingSamples: strArray(v.missingSamples),
  };
}

function parseRemoteDepsReport(v: unknown): MirrorRemoteDepsReport | undefined {
  if (!isRecord(v)) return undefined;
  const urls = strArray(v.urls);
  return { count: Math.max(num(v.count), urls.length), urls };
}

function parseViewport(v: Record<string, unknown>): MirrorViewportReport {
  return {
    width: num(v.width),
    pass: v.pass === true,
    verified: v.verified === true,
    original: dimension(v.original),
    mirror: dimension(v.mirror),
    diffPixels: num(v.diffPixels),
    totalPixels: num(v.totalPixels),
    pixelSimilarity: finiteNum(v.pixelSimilarity),
    images: num(v.images),
    brokenImages: num(v.brokenImages),
    fontErrors: num(v.fontErrors),
    localFailedRequests: num(v.localFailedRequests),
    localFailedUrls: strArray(v.localFailedUrls),
    failures: strArray(v.failures),
    mirrorShotRel: nullableString(v.mirrorShotRel),
    diffRel: nullableString(v.diffRel),
  };
}

function parseMirrorPage(p: Record<string, unknown>, fallbackHtmlRel: string): MirrorPageReport {
  const content = parseMirrorContent(p.content);
  const extraViewports = Array.isArray(p.extraViewports)
    ? p.extraViewports.filter((x): x is Record<string, unknown> => isRecord(x)).map(parseViewport)
    : undefined;
  return {
    htmlRel: typeof p.htmlRel === "string" ? p.htmlRel : fallbackHtmlRel,
    ...(typeof p.sourceUrl === "string" ? { sourceUrl: p.sourceUrl } : {}),
    pass: p.pass === true,
    verified: p.verified === true,
    original: dimension(p.original),
    mirror: dimension(p.mirror),
    diffPixels: num(p.diffPixels),
    totalPixels: num(p.totalPixels),
    pixelSimilarity: finiteNum(p.pixelSimilarity),
    images: num(p.images),
    brokenImages: num(p.brokenImages),
    fontErrors: num(p.fontErrors),
    localFailedRequests: num(p.localFailedRequests),
    localFailedUrls: strArray(p.localFailedUrls),
    failures: strArray(p.failures),
    mirrorShotRel: nullableString(p.mirrorShotRel),
    diffRel: nullableString(p.diffRel),
    ...(content ? { content } : {}),
    ...(typeof p.primaryPass === "boolean" ? { primaryPass: p.primaryPass } : {}),
    ...(extraViewports && extraViewports.length > 0 ? { extraViewports } : {}),
  };
}

/**
 * 把磁盘上的 mirror-report.json 解析成当前版本结构。
 * 旧报告缺 `pages` 时保持 `pages` 不存在；版本/关键字段不合法返回 null（按无报告处理）。
 */
export function parseMirrorReport(
  raw: unknown,
  htmlRel: string,
  now: string = new Date().toISOString(),
): MirrorVerifyReport | null {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.pass !== "boolean") return null;
  const pages = Array.isArray(raw.pages)
    ? raw.pages.filter((p): p is Record<string, unknown> => isRecord(p)).map((p) => parseMirrorPage(p, htmlRel))
    : undefined;
  const content = parseMirrorContent(raw.content);
  const remoteDeps = parseRemoteDepsReport(raw.remoteDeps);
  return {
    version: 1,
    verified: raw.verified === true,
    pass: raw.pass,
    checkedAt: typeof raw.checkedAt === "string" ? raw.checkedAt : now,
    htmlRel,
    ...(typeof raw.sourceUrl === "string" ? { sourceUrl: raw.sourceUrl } : {}),
    width: num(raw.width),
    height: num(raw.height),
    original: dimension(raw.original),
    mirror: dimension(raw.mirror),
    diffPixels: num(raw.diffPixels),
    totalPixels: num(raw.totalPixels),
    pixelSimilarity: finiteNum(raw.pixelSimilarity),
    threshold: finiteNum(raw.threshold, 90),
    ...(typeof raw.contentThreshold === "number" && Number.isFinite(raw.contentThreshold)
      ? { contentThreshold: raw.contentThreshold }
      : {}),
    images: num(raw.images),
    brokenImages: num(raw.brokenImages),
    fontErrors: num(raw.fontErrors),
    localFailedRequests: num(raw.localFailedRequests),
    localFailedUrls: strArray(raw.localFailedUrls),
    failures: strArray(raw.failures),
    mirrorShotRel: nullableString(raw.mirrorShotRel),
    diffRel: nullableString(raw.diffRel),
    ...(content ? { content } : {}),
    ...(remoteDeps ? { remoteDeps } : {}),
    ...(pages ? { pages } : {}),
  };
}

/** 读 mirror-report.json；缺失或损坏返回 null（旧任务兼容） */
async function readMirrorReport(jobDir: string, htmlRel: string): Promise<MirrorVerifyReport | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(jobDir, MIRROR_REPORT_REL), "utf8")) as unknown;
    return parseMirrorReport(raw, htmlRel);
  } catch {
    return null;
  }
}

/** 只调整内存报告，不覆盖磁盘上的原始校验记录。 */
async function reconcileEvidence(
  plan: ReturnType<typeof buildMirrorPlan>, mirror: MirrorVerifyReport | null,
  actualJob: string, jobDir: string, htmlRel: string,
): Promise<string[]> {
  const siteDir = path.join(jobDir, "site");
  const reported = new Map(mirror?.pages?.map(p => [p.htmlRel, p]));
  const unavailablePages: string[] = [];
  const exists = async (file: string) => {
    const resolved = await realpath(file).catch(() => null);
    return !!resolved && isInsideDir(actualJob, resolved) && await stat(resolved).then(s => s.isFile(), () => false);
  };
  for (const page of plan.checks) {
    const record = reported.get(page.htmlRel);
    if (page.htmlRel !== htmlRel && (!record || !(await exists(path.join(siteDir, page.htmlRel))) ||
        !(await exists(path.join(jobDir, page.shotRel))))) unavailablePages.push(page.htmlRel);
    if (page.htmlRel === htmlRel && plan.entryShotDeclared && !(await exists(path.join(jobDir, page.shotRel)))) {
      unavailablePages.push(page.htmlRel);
    }
    if (!page.extraShots.length) continue;
    if (!record) {
      plan.failures.push(`${page.htmlRel}：缺少子视口校验报告`);
      continue;
    }
    // 仅修正本次读取的内存副本。按宽度匹配，不能用其他视口的通过记录补位。
    const previous = record.extraViewports ?? [];
    const byWidth = new Map(previous.map(v => [v.width, v]));
    if (byWidth.size !== previous.length) plan.failures.push(`${page.htmlRel}：报告视口重复`);
    const current: MirrorViewportReport[] = [];
    for (const { width, shotRel } of page.extraShots) {
      const view = byWidth.get(width);
      if (view?.verified && await exists(path.join(jobDir, shotRel))) {
        current.push(view);
        if (view.pass) continue;
      } else {
        current.push(parseViewport({ width, failures: ["截图或校验记录缺失"] }));
      }
      const failure = `${page.htmlRel}：子视口 ${width}px 未通过或校验证据缺失`;
      plan.failures.push(failure);
      record.primaryPass ??= record.pass;
      record.pass = false;
      record.failures.push(failure);
    }
    record.extraViewports = current;
  }
  return unavailablePages;
}

/**
 * 读取并校验一个已完成镜像任务的磁盘产物。
 *
 * 只登记「证据完整」的产物：meta 与入口 HTML 均存在，且 realpath 后没有越界。
 * 返回的 summary 与运行中任务使用同一个 `summarizeArchive`，恢复后的门禁口径与刚跑完一致。
 */
export async function readArchiveArtifact(root: string, jobDir: string): Promise<RestoredArchiveArtifact | null> {
  try {
    const metaPath = path.join(jobDir, ARCHIVE_META_FILE);
    const raw = JSON.parse(await readFile(metaPath, "utf8")) as unknown;
    if (!isRecord(raw)) return null;
    if (typeof raw.sourceUrl !== "string" || typeof raw.htmlRel !== "string") return null;
    const u = new URL(raw.sourceUrl);
    if (!["http:", "https:"].includes(u.protocol)) return null;
    const htmlRel = strictRelPath(raw.htmlRel, "index.html", "htmlRel");
    const actualRoot = await realpath(root);
    const actualJob = await realpath(jobDir);
    if (!isInsideDir(actualRoot, actualJob)) return null;
    const htmlFile = await realpath(path.join(jobDir, "site", htmlRel));
    if (!isInsideDir(actualJob, htmlFile) || !(await stat(htmlFile)).isFile()) return null;

    const rawAssets = Array.isArray(raw.assets) ? raw.assets : [];
    const assets = rawAssets.map((a) => {
      const rec = isRecord(a) ? a : {};
      // 还原实时统计所需的分类字段，避免自动图标 404 或配额跳过在重启后改变口径。
      return {
        status: typeof rec.status === "string" ? rec.status : "fail",
        ...(typeof rec.url === "string" ? { url: rec.url } : {}),
        ...(typeof rec.error === "string" ? { error: rec.error } : {}),
      };
    });
    const rw = isRecord(raw.rewrite) ? raw.rewrite : {};
    const rewrite: ArchiveRewriteSummary = {
      htmlRewritten: 0,
      htmlKeptRemote: 0,
      cssFilesRewritten: num(rw.cssFilesRewritten),
      totalRefs: num(rw.totalRefs),
      failedDownload: num(rw.failedDownload),
      anchors: num(rw.anchors),
      anchorsLocalized: num(rw.anchorsLocalized),
      anchorsToOrigin: num(rw.anchorsToOrigin),
    };
    const warnings = strArray(raw.warnings);
    const pageCount = num(raw.pageCount) || (Array.isArray(raw.pages) ? raw.pages.length : 1);
    const byteBudget = parseArchiveByteBudget(raw.byteBudget);
    const mirror = await readMirrorReport(jobDir, htmlRel);
    // 恢复时不重新启动浏览器；按路径核对历史报告和当前子页文件，不能只比较数量。
    const siteDir = path.join(jobDir, "site");
    const plan = buildMirrorPlan({ pages: raw.pages, pageCount: raw.pageCount }, jobDir, siteDir, htmlRel,
      typeof raw.entryShot === "string" ? raw.entryShot : "shots/1440.png");
    const unavailablePages = await reconcileEvidence(plan, mirror, actualJob, jobDir, htmlRel);
    const summary = summarizeArchive(
      {
        htmlRel,
        unavailablePages,
        planFailures: plan.failures,
        pageCount,
        assets,
        rewrite,
        warnings,
        ...(byteBudget ? { byteBudget } : {}),
      },
      mirror,
    );
    if (mirror && (plan.failures.length || unavailablePages.length)) {
      mirror.pass = false;
      mirror.failures.push(...plan.failures, ...unavailablePages.map(rel => `未完成校验：${rel}`));
    }
    return {
      sourceUrl: raw.sourceUrl,
      htmlRel,
      pageCount,
      ...(typeof raw.capturedAt === "string" ? { capturedAt: raw.capturedAt } : {}),
      updatedAt: (await stat(metaPath)).mtime.toISOString(),
      assets,
      rewrite,
      warnings,
      mirror,
      summary,
    };
  } catch {
    return null;
  }
}