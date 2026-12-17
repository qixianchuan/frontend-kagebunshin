import { statSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { isInsideDir, strictRelPath } from "../util/pathsafe";
import { summarizeArchive } from "./summary";
import type {
  ArchiveMetaFile,
  ArchiveRewriteSummary,
  MirrorPageReport,
  MirrorVerifyReport,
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

function dimension(v: unknown): { width: number; height: number } {
  if (!isRecord(v)) return { width: 0, height: 0 };
  return { width: num(v.width), height: num(v.height) };
}

function nullableString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function parseMirrorPage(p: Record<string, unknown>, fallbackHtmlRel: string): MirrorPageReport {
  return {
    htmlRel: typeof p.htmlRel === "string" ? p.htmlRel : fallbackHtmlRel,
    ...(typeof p.sourceUrl === "string" ? { sourceUrl: p.sourceUrl } : {}),
    pass: p.pass === true,
    verified: p.verified === true,
    original: dimension(p.original),
    mirror: dimension(p.mirror),
    diffPixels: num(p.diffPixels),
    totalPixels: num(p.totalPixels),
    pixelSimilarity: typeof p.pixelSimilarity === "number" && Number.isFinite(p.pixelSimilarity) ? p.pixelSimilarity : 0,
    images: num(p.images),
    brokenImages: num(p.brokenImages),
    fontErrors: num(p.fontErrors),
    localFailedRequests: num(p.localFailedRequests),
    localFailedUrls: strArray(p.localFailedUrls),
    failures: strArray(p.failures),
    mirrorShotRel: nullableString(p.mirrorShotRel),
    diffRel: nullableString(p.diffRel),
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
    pixelSimilarity: typeof raw.pixelSimilarity === "number" && Number.isFinite(raw.pixelSimilarity) ? raw.pixelSimilarity : 0,
    threshold: typeof raw.threshold === "number" && Number.isFinite(raw.threshold) ? raw.threshold : 90,
    images: num(raw.images),
    brokenImages: num(raw.brokenImages),
    fontErrors: num(raw.fontErrors),
    localFailedRequests: num(raw.localFailedRequests),
    localFailedUrls: strArray(raw.localFailedUrls),
    failures: strArray(raw.failures),
    mirrorShotRel: nullableString(raw.mirrorShotRel),
    diffRel: nullableString(raw.diffRel),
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
    if (!isInsideDir(actualJob, htmlFile) || !statSync(htmlFile).isFile()) return null;

    const rawAssets = Array.isArray(raw.assets) ? raw.assets : [];
    const assets = rawAssets.map((a) => {
      const rec = isRecord(a) ? a : {};
      return { status: typeof rec.status === "string" ? rec.status : "fail" };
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
    const mirror = await readMirrorReport(jobDir, htmlRel);
    const summary = summarizeArchive(
      {
        htmlRel,
        pageCount,
        assets,
        rewrite,
        warnings,
      },
      mirror,
    );
    return {
      sourceUrl: raw.sourceUrl,
      htmlRel,
      pageCount,
      ...(typeof raw.capturedAt === "string" ? { capturedAt: raw.capturedAt } : {}),
      updatedAt: new Date(statSync(metaPath).mtimeMs).toISOString(),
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