import { createReadStream, existsSync, statSync, readdirSync } from "node:fs";
import { contentTypeFor } from "../../core/src/util/mime";
import path from "node:path";
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { readFile, mkdir, realpath } from "node:fs/promises";
import { strictRelPath, isInsideDir } from "../../core/src/util/pathsafe";
import { makeJobId as coreJobId, shortHash } from "../../core/src/util/hash";
import { runCapture, runBuild, runArchive } from "../../core/src/pipeline";
import type { ArchiveResult } from "../../core/src/capture/archive";
import { preflight } from "../../core/src/capture/preflight";
import { verifyJob } from "../../core/src/verify/verify";
import { verifyMirror, type MirrorVerifyReport, type MirrorPageReport } from "../../core/src/verify/mirror-verify";
import type { VerifyReport } from "../../core/src/verify/report";
import { gradeOf } from "../../core/src/verify/score";
import {
  createJob,
  failureFor,
  transition,
  STATUS_LABEL,
  isTerminal,
  type JobState,
  type JobMode,
  type ArchiveSummary,
  type StepRecord,
} from "./job-state.js";

/**
 * D10 + D11 + D12 的服务器：单进程、内存任务表、SSE 推进度、文件系统存产物。
 *
 * ## 刻意的最小架构（对齐 docs/04 §3.1）
 *
 * 没有数据库、没有队列、没有对象存储。运行态存 Map；启动时从磁盘恢复完整的已评分产物。
 * 中断任务不自动续跑，恢复记录不伪造磁盘未保存的步骤耗时或整页像素分。
 *
 * ## 为什么裸 http 而不引 Express/Fastify
 *
 * 路由只有 6 条（见 ROUTES），依赖越少越不容易在评审时被第三方漏洞牵连。
 * 静态文件服务也就 40 行，没必要为此拉一个框架。
 */

const PORT = Number(process.env.KAGE_WEB_PORT ?? 5173);
const HOST = process.env.KAGE_WEB_HOST ?? "127.0.0.1";
/** 产物根目录。默认 ./jobs，与 CLI 一致 */
const JOBS_ROOT = path.resolve(process.env.KAGE_JOBS_ROOT ?? "jobs");
/** 每个 job 的产物根（jobs/<id>/out） */
const OUT_DIR_NAME = "out";
/** 显式试用模式只放行环回地址；默认路径继续执行完整 SSRF 拦截 */
const ALLOW_LOOPBACK = process.env.KAGE_TRIAL_ALLOW_LOOPBACK === "1";

/** 第 103 轮：Web 镜像模式默认最多抓 6 个同域页面、最多 800 个资源（可用环境变量覆盖，1~50 / 1~5000） */
function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}
const ARCHIVE_MAX_PAGES = envInt("KAGE_ARCHIVE_MAX_PAGES", 6, 1, 50);
const ARCHIVE_ASSET_LIMIT = envInt("KAGE_ARCHIVE_ASSET_LIMIT", 800, 1, 5000);

// ---------------- 内存任务表 ----------------

interface Job extends JobState {
  /** SSE 事件缓冲，供断线重连补发（seq 之后的） */
  events: Array<{ seq: number; payload: unknown }>;
  /** 内部：当前 pipeline 是否正在跑，防止重复触发 */
  running: boolean;
  /** 磁盘恢复的任务不再具有原 SSE 事件序列，首次连接需发恢复快照。 */
  recovered?: boolean;
  /** 该 job 的磁盘目录（jobs/<id>），采集完成后确定 */
  jobDir?: string;
}

const jobs = new Map<string, Job>();

/**
 * 内存任务表上限（R59）。
 *
 * 原来 `jobs` 只增不删：每次 `POST /api/jobs` 都塞一份任务对象，里面带
 * 最多 500 条 SSE 事件缓冲（每次 emit 都是一份新快照）。实测每个任务约 100KB，
 * 长期运行的本地服务会一直涨。
 *
 * 保留最近 MAX_JOBS 个；淘汰时**只淘汰终态任务**（正在跑的不能删，否则 SSE 与
 * 状态机会指向不存在的对象）。终态数不足时宁可暂时超限，也不误杀运行中的任务。
 */
const MAX_JOBS = 100;

function evictOldJobs(): void {
  if (jobs.size <= MAX_JOBS) return;
  // 按创建时间升序，淘汰最旧的终态任务
  const candidates = [...jobs.values()]
    .filter((j) => isTerminal(j.status))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const j of candidates) {
    if (jobs.size <= MAX_JOBS) break;
    jobs.delete(j.id);
    subscribers.delete(j.id);
  }
}

/** 真实 job id 的形状：14 位数字 + '-' + 8 位十六进制（含 makeJobId 的产出） */
const JOB_ID_RE = /^\d{14}-[0-9a-f]{8}$/;

/**
 * 镜像归档的门禁与界面摘要（第 102 轮）。
 *
 * 镜像模式不跑像素评分：它原样保存原站 DOM/样式/脚本/资源，文字与结构不存在
 * 「重建丢字」问题。它的硬门是**资源是否完整落盘**：
 * - 页面/CSS/JS 里本想本地化的引用下载失败（会变破图/模块缺失）→ 未通过
 * - 超过 assetLimit 被跳过的资源 → 未通过（副本不完整，必须如实说）
 */
export function summarizeArchive(
  res: Pick<ArchiveResult, "htmlRel" | "assets" | "rewrite" | "warnings"> & { pages?: readonly unknown[]; pageCount?: number },
  mirror?: Pick<MirrorVerifyReport, "verified" | "pass" | "pixelSimilarity" | "images" | "brokenImages" | "fontErrors" | "localFailedRequests" | "localFailedUrls" | "failures" | "mirrorShotRel" | "diffRel" | "pages"> | null,
): { gate: { pass: boolean; failures: string[] }; archive: ArchiveSummary } {
  const assetsOk = res.assets.filter((a) => a.status === "ok").length;
  const assetsFail = res.assets.filter((a) => a.status === "fail").length;
  const assetsSkipped = res.assets.filter((a) => a.status === "skipped").length;
  const failures: string[] = [];
  if (assetsFail > 0 || res.rewrite.failedDownload > 0) {
    failures.push(`资源下载失败：${Math.max(assetsFail, res.rewrite.failedDownload)} 个（页面引用失败 ${res.rewrite.failedDownload} 个）`);
  }
  if (assetsSkipped > 0) failures.push(`超过资源上限被跳过：${assetsSkipped} 个，副本不完整`);
  if (mirror && !mirror.pass) {
    for (const f of mirror.failures.slice(0, 5)) failures.push(`画面校验未通过：${f}`);
    if (mirror.failures.length === 0) failures.push("画面校验未通过（原因未记录）");
  }
  const mirrorPages = Array.isArray(mirror?.pages) ? mirror.pages : [];
  return {
    gate: { pass: failures.length === 0, failures },
    archive: {
      htmlRel: res.htmlRel,
      pages: res.pageCount ?? (Array.isArray(res.pages) && res.pages.length > 0 ? res.pages.length : 1),
      assetsOk,
      assetsFail,
      assetsSkipped,
      totalRefs: res.rewrite.totalRefs,
      failedDownload: res.rewrite.failedDownload,
      anchors: res.rewrite.anchors,
      anchorsLocalized: res.rewrite.anchorsLocalized,
      anchorsToOrigin: res.rewrite.anchorsToOrigin,
      ...(mirror
        ? {
            mirror: {
              verified: mirror.verified,
              pass: mirror.pass,
              pixelSimilarity: mirror.pixelSimilarity,
              images: mirror.images,
              brokenImages: mirror.brokenImages,
              fontErrors: mirror.fontErrors,
              localFailedRequests: mirror.localFailedRequests,
              localFailedUrls: mirror.localFailedUrls.slice(0, 5),
              failures: mirror.failures.slice(0, 5),
              mirrorShotRel: mirror.mirrorShotRel,
              diffRel: mirror.diffRel,
              ...(mirrorPages.length > 0
                ? {
                    pagesChecked: mirrorPages.length,
                    pagesPassed: mirrorPages.filter((p) => p.pass && p.verified).length,
                  }
                : {}),
            },
          }
        : {}),
      warnings: res.warnings.slice(0, 20),
    },
  };
}

/** 从磁盘恢复一个镜像归档任务（只登记证据完整的：meta + 入口 HTML 都在且不越界） */
async function restoreArchiveJob(root: string, id: string, jobDir: string): Promise<Job | null> {
  try {
    const metaPath = path.join(jobDir, "archive.meta.json");
    const meta = JSON.parse(await readFile(metaPath, "utf8")) as {
      sourceUrl?: unknown;
      capturedAt?: unknown;
      htmlRel?: unknown;
      pageCount?: unknown;
      pages?: unknown;
      assets?: Array<{ status?: unknown }>;
      rewrite?: Record<string, unknown>;
      warnings?: unknown;
    };
    if (typeof meta.sourceUrl !== "string" || typeof meta.htmlRel !== "string") return null;
    const u = new URL(meta.sourceUrl);
    if (!["http:", "https:"].includes(u.protocol)) return null;
    const htmlRel = strictRelPath(meta.htmlRel, "index.html", "htmlRel");
    const actualRoot = await realpath(root);
    const actualJob = await realpath(jobDir);
    if (!isInsideDir(actualRoot, actualJob)) return null;
    const htmlFile = await realpath(path.join(jobDir, "site", htmlRel));
    if (!isInsideDir(actualJob, htmlFile) || !statSync(htmlFile).isFile()) return null;
    const rawAssets = Array.isArray(meta.assets) ? meta.assets : [];
    const assets = rawAssets.map((a) => ({ status: typeof a?.status === "string" ? a.status : "fail" }));
    const rw = meta.rewrite ?? {};
    const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
    const warnings = Array.isArray(meta.warnings) ? meta.warnings.filter((w): w is string => typeof w === "string") : [];
    // 第 107 轮：恢复时需带上镜像画面校验结果（旧任务没有这份报告 → 不阻塞，但也不会显示通过）
    let restoredMirror: MirrorVerifyReport | null = null;
    try {
      const rawMirror = JSON.parse(await readFile(path.join(jobDir, "mirror", "mirror-report.json"), "utf8")) as Partial<MirrorVerifyReport>;
      if (rawMirror && rawMirror.version === 1 && typeof rawMirror.pass === "boolean") {
        const restoredPages: MirrorPageReport[] | undefined = Array.isArray(rawMirror.pages)
          ? rawMirror.pages
              .filter((p): p is MirrorPageReport => !!p && typeof p === "object")
              .map((p) => ({
                htmlRel: typeof p.htmlRel === "string" ? p.htmlRel : htmlRel,
                ...(typeof p.sourceUrl === "string" ? { sourceUrl: p.sourceUrl } : {}),
                pass: p.pass === true,
                verified: p.verified === true,
                original: p.original ?? { width: 0, height: 0 },
                mirror: p.mirror ?? { width: 0, height: 0 },
                diffPixels: num(p.diffPixels),
                totalPixels: num(p.totalPixels),
                pixelSimilarity: typeof p.pixelSimilarity === "number" ? p.pixelSimilarity : 0,
                images: num(p.images),
                brokenImages: num(p.brokenImages),
                fontErrors: num(p.fontErrors),
                localFailedRequests: num(p.localFailedRequests),
                localFailedUrls: Array.isArray(p.localFailedUrls)
                  ? p.localFailedUrls.filter((u): u is string => typeof u === "string")
                  : [],
                failures: Array.isArray(p.failures) ? p.failures.filter((f): f is string => typeof f === "string") : [],
                mirrorShotRel: typeof p.mirrorShotRel === "string" ? p.mirrorShotRel : null,
                diffRel: typeof p.diffRel === "string" ? p.diffRel : null,
              }))
          : undefined;
        restoredMirror = {
          version: 1,
          verified: rawMirror.verified === true,
          pass: rawMirror.pass,
          checkedAt: typeof rawMirror.checkedAt === "string" ? rawMirror.checkedAt : new Date().toISOString(),
          htmlRel,
          ...(typeof rawMirror.sourceUrl === "string" ? { sourceUrl: rawMirror.sourceUrl } : {}),
          width: typeof rawMirror.width === "number" ? rawMirror.width : 0,
          height: typeof rawMirror.height === "number" ? rawMirror.height : 0,
          original: rawMirror.original ?? { width: 0, height: 0 },
          mirror: rawMirror.mirror ?? { width: 0, height: 0 },
          diffPixels: typeof rawMirror.diffPixels === "number" ? rawMirror.diffPixels : 0,
          totalPixels: typeof rawMirror.totalPixels === "number" ? rawMirror.totalPixels : 0,
          pixelSimilarity: typeof rawMirror.pixelSimilarity === "number" ? rawMirror.pixelSimilarity : 0,
          threshold: typeof rawMirror.threshold === "number" ? rawMirror.threshold : 90,
          images: typeof rawMirror.images === "number" ? rawMirror.images : 0,
          brokenImages: typeof rawMirror.brokenImages === "number" ? rawMirror.brokenImages : 0,
          fontErrors: typeof rawMirror.fontErrors === "number" ? rawMirror.fontErrors : 0,
          localFailedRequests: typeof rawMirror.localFailedRequests === "number" ? rawMirror.localFailedRequests : 0,
          localFailedUrls: Array.isArray(rawMirror.localFailedUrls) ? rawMirror.localFailedUrls.filter((u): u is string => typeof u === "string") : [],
          failures: Array.isArray(rawMirror.failures) ? rawMirror.failures.filter((f): f is string => typeof f === "string") : [],
          mirrorShotRel: typeof rawMirror.mirrorShotRel === "string" ? rawMirror.mirrorShotRel : null,
          diffRel: typeof rawMirror.diffRel === "string" ? rawMirror.diffRel : null,
          ...(restoredPages ? { pages: restoredPages } : {}),
        };
      }
    } catch {
      /* 旧任务没有 mirror-report.json */
    }
    const summary = summarizeArchive({
      htmlRel,
      pageCount: num(meta.pageCount) || (Array.isArray(meta.pages) ? meta.pages.length : 1),
      assets: assets as ArchiveResult["assets"],
      rewrite: {
        htmlRewritten: 0,
        htmlKeptRemote: 0,
        cssFilesRewritten: num(rw.cssFilesRewritten),
        totalRefs: num(rw.totalRefs),
        failedDownload: num(rw.failedDownload),
        anchors: num(rw.anchors),
        anchorsLocalized: num(rw.anchorsLocalized),
        anchorsToOrigin: num(rw.anchorsToOrigin),
      },
      warnings,
    }, restoredMirror);
    const createdAtRaw = typeof meta.capturedAt === "string" ? meta.capturedAt : null;
    const stamp = id.slice(0, 14);
    const idDate = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}Z`;
    const createdAt = new Date(createdAtRaw && !Number.isNaN(Date.parse(createdAtRaw)) ? createdAtRaw : idDate).toISOString();
    const updatedAt = new Date(statSync(metaPath).mtimeMs).toISOString();
    return {
      id,
      url: meta.sourceUrl,
      mode: "archive",
      status: "S4",
      seq: 1,
      createdAt,
      updatedAt,
      message: "已从磁盘恢复已完成任务",
      steps: [],
      singlePage: true,
      gate: summary.gate,
      archive: summary.archive,
      artifacts: { html: `site/${htmlRel}`, meta: "archive.meta.json" },
      events: [],
      running: false,
      recovered: true,
      jobDir,
    };
  } catch {
    return null;
  }
}

/**
 * 从磁盘恢复能够证实已完成的任务。
 * 仅当 capture、manifest、报告、HTML、渲染/差异图和源截图均存在且结构有效时恢复；
 * 中断中的任务和半成品不猜状态，也不自动重跑。
 */
export async function restoreCompletedJobsFromDisk(root = JOBS_ROOT): Promise<number> {
  const restoredIds = new Set<string>();
  let entries: string[];
  try {
    entries = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && JOB_ID_RE.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return 0;
  }

  for (const id of entries) {
    if (jobs.has(id)) continue;
    const jobDir = path.join(root, id);
    // 第 102 轮：镜像归档任务（有 archive.meta.json、无 capture.json）也能恢复
    if (!existsSync(path.join(jobDir, "capture.json")) && existsSync(path.join(jobDir, "archive.meta.json"))) {
      const restoredArchive = await restoreArchiveJob(root, id, jobDir);
      if (restoredArchive) {
        jobs.set(id, restoredArchive);
        evictOldJobs();
        restoredIds.add(id);
      }
      continue;
    }
    try {
      const actualRoot = await realpath(root);
      const actualJob = await realpath(jobDir);
      if (!isInsideDir(actualRoot, actualJob)) continue;
      for (const rel of ["capture.json", "out/report.json", "out/kage.manifest.json"]) {
        if (!isInsideDir(actualJob, await realpath(path.join(jobDir, rel)))) throw new Error("恢复元数据越界");
      }
      const capture = JSON.parse(await readFile(path.join(jobDir, "capture.json"), "utf8")) as {
        meta?: { url?: unknown; capturedAt?: unknown; viewport?: { width?: unknown; height?: unknown }; scrollHeight?: unknown };
      };
      const report = JSON.parse(await readFile(path.join(jobDir, OUT_DIR_NAME, "report.json"), "utf8")) as {
        score?: unknown;
        total?: unknown;
        grade?: unknown;
        breakdown?: { visual?: unknown; structure?: unknown };
      };
      const manifest = JSON.parse(await readFile(path.join(jobDir, OUT_DIR_NAME, "kage.manifest.json"), "utf8")) as {
        file?: unknown;
        css?: unknown;
      };
      const rawUrl = capture.meta?.url;
      if (typeof rawUrl !== "string") continue;
      const sourceUrl = new URL(rawUrl);
      if (!['http:', 'https:'].includes(sourceUrl.protocol)) continue;
      const total = report.total === undefined ? report.score : report.total;
      const visual = report.breakdown?.visual;
      const structure = report.breakdown?.structure;
      if (
        typeof total !== "number" || !Number.isFinite(total) || total < 0 || total > 100 ||
        typeof report.grade !== "string" || report.grade.length === 0 ||
        typeof visual !== "number" || !Number.isFinite(visual) || visual < 0 || visual > 1 ||
        (structure !== null && (typeof structure !== "number" || !Number.isFinite(structure) || structure < 0 || structure > 1)) ||
        typeof manifest.file !== "string"
      ) continue;
      if (report.grade !== gradeOf(total)) continue;

      const htmlRel = strictRelPath(manifest.file, "index.html", "manifest.file");
      const cssRel = typeof manifest.css === "string"
        ? strictRelPath(manifest.css, "css/style.css", "manifest.css")
        : undefined;
      const width = capture.meta?.viewport?.width;
      if (typeof width !== "number" || !Number.isInteger(width) || width <= 0) continue;
      const required = [
        path.join(jobDir, OUT_DIR_NAME, htmlRel),
        path.join(jobDir, OUT_DIR_NAME, "render.png"),
        path.join(jobDir, OUT_DIR_NAME, "diff.png"),
        path.join(jobDir, "shots", `${width}.png`),
        ...(cssRel ? [path.join(jobDir, OUT_DIR_NAME, cssRel)] : []),
      ];
      const actualJobDir = await realpath(jobDir);
      if (!isInsideDir(await realpath(root), actualJobDir)) continue;
      const actualFiles = await Promise.all(required.map((file) => realpath(file)));
      if (!actualFiles.every((file) => isInsideDir(actualJobDir, file) && statSync(file).isFile())) continue;

      const reportAt = typeof capture.meta?.capturedAt === "string" ? capture.meta.capturedAt : null;
      const stamp = id.slice(0, 14);
      const idDate = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}Z`;
      const rawCreatedAt = reportAt ?? idDate;
      if (Number.isNaN(Date.parse(rawCreatedAt))) continue;
      const createdAt = new Date(rawCreatedAt).toISOString();
      const scoredAt = new Date(statSync(path.join(jobDir, "out", "report.json")).mtimeMs).toISOString();
      const viewportHeight = capture.meta?.viewport?.height;
      const scrollHeight = capture.meta?.scrollHeight;
      const job: Job = {
        id,
        url: rawUrl,
        status: "S4",
        seq: 1,
        createdAt,
        updatedAt: scoredAt,
        message: "已从磁盘恢复已完成任务",
        steps: [], // 磁盘没有各步骤耗时，不伪造运行记录。
        singlePage: typeof viewportHeight === "number" && typeof scrollHeight === "number"
          ? scrollHeight <= viewportHeight * 1.2
          : undefined,
        artifacts: {
          html: `${OUT_DIR_NAME}/${htmlRel}`,
          css: cssRel ? `${OUT_DIR_NAME}/${cssRel}` : undefined,
          report: `${OUT_DIR_NAME}/report.json`,
          diffPng: `${OUT_DIR_NAME}/diff.png`,
          shots: [`shots/${capture.meta?.viewport?.width ?? 1440}.png`],
        },
        score: {
          total,
          grade: report.grade,
          pixel: null,
          visual,
          structure: typeof structure === "number" ? structure : null,
          fidelity: null,
        },
        events: [],
        running: false,
        recovered: true,
        jobDir,
      };
      jobs.set(id, job);
      evictOldJobs(); // 扫描历史目录时也维持内存上限，避免先加载全部再淘汰。
      restoredIds.add(id);
    } catch {
      // 忽略不完整或损坏的旧目录；启动恢复不得阻断工作台。
    }
  }
  evictOldJobs();
  return [...restoredIds].filter((id) => jobs.has(id)).length;
}

/**
 * 解析任务目录：**先查内存表，查不到回退到磁盘**（R59）。
 *
 * 为什么必须回退：`jobs` 是纯内存表，**服务一重启就空了**，而磁盘上的
 * `jobs/<id>/` 与产物还在。原来重启后 `/files/:id/*` 与 `/api/jobs/:id/download`
 * 一律 404，用户之前生成的东西全部打不开 —— 这是使用体验上的硬伤。
 *
 * 安全：id 必须先过 `JOB_ID_RE`（严格形状），否则 `../../etc` 之类的 id
 * 会拼出任意路径；再过「目录存在且是目录」的检查。
 */
function resolveJobDir(id: string): string | null {
  const fromMem = jobs.get(id)?.jobDir;
  if (fromMem) return fromMem;
  if (!JOB_ID_RE.test(id)) return null;
  const dir = path.join(JOBS_ROOT, id);
  try {
    return statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

/**
 * 任务 id = 磁盘目录名，必须与 CLI 用同一套规则。
 *
 * 历史（`docs/86` 模拟试用 P1）：这里曾自己生成「本地时间 + randomBytes」，
 * 而 CLI 的 `makeJobId(url)` 是「UTC 时间 + url 短哈希」。两个后果：
 * 1. 界面上显示/复制的 id 拿去 CLI 会报「任务目录不存在」（磁盘名不一样）；
 * 2. 两种命名混在同一个根里，按目录名排序的 `kage build latest` 会挑错任务
 *    （实测构建进了别人的 job）。
 *
 * 碰撞处理：同 URL 同一秒重复提交时，换一个稳定后缀（仍满足 JOB_ID_RE）。
 */
function makeJobId(url: string): string {
  const base = coreJobId(url);
  const stamp = base.slice(0, 14);
  for (let i = 0; i < 50; i++) {
    const id = i === 0 ? base : `${stamp}-${shortHash(`${url}#${i}`, 8)}`;
    if (!jobs.has(id) && !existsSync(path.join(JOBS_ROOT, id))) return id;
  }
  throw new Error("任务 id 冲突：同一地址在同一秒内提交过多，请稍后重试");
}

/** 把状态变更推给所有 SSE 订阅者，并记进事件缓冲 */
function emit(job: Job): void {
  const payload = snapshot(job);
  job.events.push({ seq: job.seq, payload });
  // 缓冲上限：500 条足够覆盖一次完整任务的所有状态变更
  if (job.events.length > 500) job.events.shift();
  for (const res of subscribers.get(job.id) ?? []) {
    writeSse(res, job.seq, payload);
  }
}

/**
 * 对外的任务快照（去掉内部字段）。
 *
 * `jobDir` 也曾泄漏过（R47 实测）：它是服务器上的**绝对路径**，既不属于 `JobState`
 * 契约，也把磁盘布局暴露给了任何能访问页面的进程/页面。这里显式剔除，
 * 保留 `events`/`running` 原有的剔除逻辑。
 */
function snapshot(job: Job): JobState {
  const { events: _e, running: _r, jobDir: _d, recovered: _h, ...rest } = job;
  void _e;
  void _r;
  void _d;
  void _h;
  return rest as JobState;
}

// ---------------- SSE 订阅 ----------------

const subscribers = new Map<string, Set<ServerResponse>>();

function writeSse(res: ServerResponse, seq: number, payload: unknown): void {
  res.write(`id: ${seq}\n`);
  res.write(`event: job\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// ---------------- pipeline 执行 ----------------

/**
 * 跑一条完整流水线：采集 → 直译 → 比对。
 *
 * 每一步都：记 StepRecord → 转状态 → emit。任何一步抛错都转 FAILED，
 * 并带 `failureFor()` 给出的两个出路。
 */
async function runPipeline(job: Job): Promise<void> {
  if (job.running) return;
  job.running = true;

  const push = (to: JobState["status"], patch: Partial<JobState>): void => {
    const r = transition(job, to, patch);
    if (r.ok) Object.assign(job, r.state);
    else job.message = `[内部] ${r.error}`;
    emit(job);
  };

  const stepStart = (step: StepRecord["step"]): void => {
    job.steps.push({ step, startedAt: new Date().toISOString() });
  };
  const stepEnd = (ok: boolean, detail?: string): void => {
    const s = job.steps[job.steps.length - 1]!;
    s.finishedAt = new Date().toISOString();
    s.ms = Date.parse(s.finishedAt) - Date.parse(s.startedAt);
    s.ok = ok;
    if (detail) s.detail = detail;
  };

  try {
    // ---- S1 采集 ----
    const archiveMode = job.mode === "archive";
    push("S1", { message: archiveMode ? "正在镜像抓取原站页面、脚本与资源…" : "正在打开页面、采集结构与素材…" });
    stepStart("capture");
    // 采集前预检（与 CLI 的 `kage all` 同一条守卫）。
    // 起因：`docs/86` 模拟试用里，Web 路径把一个 HTTP 404 页面采了下来，
    // 还给了「97.4 综合评分（优秀）」—— 用户会拿 404 当成果交付。
    // CLI 早在 R70 就有这道守卫，Web 这条流水线绕过了它，于是同一个库里两条路径的
    // 判定不一致。这里复用之，错误页在启动浏览器之前就被拦下。
    const pre = await preflight(job.url, 15_000, { allowLoopback: ALLOW_LOOPBACK });
    if (!pre.ok) {
      stepEnd(false, pre.reason);
      throw new Error(`${pre.reason}。${pre.advice}`);
    }

    // ---- 第 102 轮：镜像影分身主路线（archive）；第 103 轮起默认抓同域多页 ----
    // 原样存档原站渲染后的 DOM + CSS/JS/资源，不重建、不蒸馏；适合「一个 URL 拿下来就能用」。
    if (archiveMode) {
      let lastProgress = "";
      const arc = await runArchive({
        url: job.url,
        outRoot: JOBS_ROOT,
        jobId: job.id,
        channel: process.env.KAGE_CHANNEL || "chrome",
        allowLoopback: ALLOW_LOOPBACK,
        maxPages: ARCHIVE_MAX_PAGES,
        assetLimit: ARCHIVE_ASSET_LIMIT,
        onProgress: (msg) => {
          const clean = msg.replace(/\s+/g, " ").trim().slice(0, 120);
          if (clean && clean !== lastProgress) {
            lastProgress = clean;
            push("S1", { message: clean });
          }
        },
      });
      job.jobDir = arc.dir;
      const archivedOk = arc.assets.filter((a) => a.status === "ok").length;
      stepEnd(true, `${archivedOk} 个资源`);
      push("S2", { message: `镜像抓取完成：${arc.pages.length} 页、${archivedOk} 个资源、${arc.rewrite.totalRefs} 处引用`, singlePage: true });
      await new Promise((r) => setTimeout(r, 50));

      push("S3", { message: "正在校验资源完整性与原站画面一致性…" });
      stepStart("verify");
      const mirror = await verifyMirror(arc.dir, { channel: process.env.KAGE_CHANNEL || "chrome" });
      const summary = summarizeArchive(arc, mirror);
      stepEnd(summary.gate.pass, summary.gate.pass ? "资源与画面均完整" : summary.gate.failures.join("；").slice(0, 140));

      const artifacts = {
        html: artifactRel(arc.dir, arc.htmlPath),
        meta: "archive.meta.json",
        ...(mirror.diffRel ? { diffPng: mirror.diffRel } : {}),
        shots: [] as string[],
      };
      push("S4", {
        message: summary.gate.pass ? "完成（镜像影分身）" : "完成，但完整性未通过",
        artifacts,
        gate: summary.gate,
        archive: summary.archive,
      });
      return;
    }

    const cap = await runCapture({
      url: job.url,
      outRoot: JOBS_ROOT,
      jobId: job.id,
      channel: process.env.KAGE_CHANNEL || "chrome",
      allowLoopback: ALLOW_LOOPBACK,
    });
    stepEnd(true, `${cap.result.nodes.length} 个节点`);

    // 采集完成 → S2。顺带判「是否单屏」：scrollHeight ≤ 1.2 个视口视为单屏。
    const vh = cap.result.meta.viewport?.height ?? 900;
    const singlePage = cap.result.meta.scrollHeight <= vh * 1.2;
    push("S2", {
      message: `采集完成：${cap.result.nodes.length} 个节点，${cap.result.assets?.length ?? 0} 个素材`,
      singlePage,
    });
    // 停一下让前端有机会展示采集报告屏（单屏站会跳过这屏的展示，但状态仍经过）
    await new Promise((r) => setTimeout(r, singlePage ? 50 : 400));

    // ---- S3 直译 ----
    push("S3", { message: "正在生成分身 HTML 与样式…" });
    stepStart("build");
    // Web 与 CLI 从 R23 起都默认启用 flow（混排文字方案 D）。
    // KAGE_FLOW=0 仅用于排查/做 A/B 对照，不是产品默认值。
    const flowOn = process.env.KAGE_FLOW !== "0";
    const built = await runBuild({ jobDir: cap.dir, flow: flowOn });
    stepEnd(true, `${built.renderedCount} 个元素`);
    push("S3", { message: `生成完成：${built.renderedCount} 个元素，正在比对还原度…` });

    // ---- 比对（仍在 S3，比对完进 S4）----
    stepStart("verify");
    const verify = await verifyJob(cap.dir, { channel: process.env.KAGE_CHANNEL || "chrome" });
    stepEnd(true, `还原度 ${verify.score}`);

    const report: VerifyReport = verify.report;
    const fidelity = await readFidelity(cap.dir);

    // 产物相对路径（供前端 ⑤ 下载/预览屏使用）
    const artifacts = {
      html: artifactRel(cap.dir, built.htmlPath),
      css: built.cssPath ? artifactRel(cap.dir, built.cssPath) : undefined,
      report: `${OUT_DIR_NAME}/report.json`,
      diffPng: `${OUT_DIR_NAME}/diff.png`,
      shots: [`shots/${cap.result.meta.viewport?.width ?? 1440}.png`],
    };

    push("S4", {
      message: report.contentGate && !report.contentGate.pass ? "完成，但完整性未通过" : "完成",
      artifacts,
      score: {
        total: report.total,
        grade: report.grade,
        pixel: verify.score,
        visual: report.breakdown.visual,
        structure: report.breakdown.structure,
        fidelity,
      },
      ...(report.contentGate
        ? { gate: { pass: report.contentGate.pass, failures: report.contentGate.failures } }
        : {}),
    });
    // 记录 jobDir，下载/预览要用
    job.jobDir = cap.dir;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // 判断失败阶段：看最后一个 step
    const last = job.steps[job.steps.length - 1]?.step ?? "capture";
    const stage = last === "build" ? "build" : last === "verify" ? "verify" : "capture";
    if (job.steps.length) stepEnd(false, msg.slice(0, 160));
    const r = transition(job, "FAILED", {
      message: `失败：${msg.split("\n")[0]!.slice(0, 120)}`,
      failure: failureFor(stage, `${stage.toUpperCase()}_FAILED`, msg.split("\n")[0]!.slice(0, 200)),
    });
    if (r.ok) Object.assign(job, r.state);
    emit(job);
  } finally {
    job.running = false;
  }
}

/**
 * 产物 HTML 相对 job 目录的路径（给前端预览/下载用）。
 *
 * 不能用 `${OUT_DIR_NAME}/${path.basename(htmlPath)}`：路由可能带子目录
 * （实测 element-plus 的 `zh-CN/index.html` 会被拼成不存在的 `out/index.html`）。
 * Windows 的 path.relative 返回反斜杠，URL/前端需要统一成 `/`。
 */
export function artifactRel(jobDir: string, filePath: string): string {
  return path.relative(jobDir, filePath).replace(/\\/g, "/");
}

/** 从 report.json 里读保真度（d5 之后才有，可能不存在） */
async function readFidelity(jobDir: string): Promise<number | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(jobDir, OUT_DIR_NAME, "report.json"), "utf8")) as {
      fidelity?: { total?: number };
    };
    return typeof raw.fidelity?.total === "number" ? raw.fidelity.total : null;
  } catch {
    return null;
  }
}

// ---------------- 路由 ----------------

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

/** 请求体上限：本地工具也不该被无限缓冲（恶意页面可向 127.0.0.1 POST 大对象） */
const MAX_BODY_BYTES = 1024 * 1024;

class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += b.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, `请求体超过 ${MAX_BODY_BYTES} 字节上限`);
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** 安全检查：只允许访问 jobs 根目录下的文件，防目录穿越 */
/**
 * 把 `/files/:id/<rel>` 的 rel 解析成绝对路径，**必须落在该任务的目录内**。
 *
 * 原实现以 `JOBS_ROOT` 为根：`/files/A/%2e%2e%2fB/capture.json` 解码后是 `../B/capture.json`，
 * 解析到 `JOBS_ROOT/B/capture.json`，通过了「在 JOBS_ROOT 内」的检查 —— 用任意任务 id 就能读
 * 别的任务文件。路由语义是「该任务的产物」，根必须收紧到 jobDir。
 */
export function safeResolve(jobDir: string, rel: string): string | null {
  const root = path.resolve(jobDir);
  const p = path.resolve(root, rel);
  if (p !== root && !p.startsWith(root + path.sep)) return null;
  return p;
}

/**
 * 解码 URL 路径段；非法百分号编码（`/%`、`/%E0%A4%A`）返回 null。
 *
 * `decodeURIComponent` 对非法编码会抛 `URIError`。不捕获的话会冒到顶层 catch → 500，
 * 把「客户端发了坏请求」记成「服务器出错」（与 serve.ts 同款问题，R28 修过一次）。
 */
export function decodePathComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function serveFile(res: ServerResponse, filePath: string): Promise<void> {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
    return;
  }
    res.writeHead(200, {
    "content-type": contentTypeFor(filePath),
    "cache-control": "no-store",
  });
  createReadStream(filePath).pipe(res);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let p: string;
  try {
    p = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`).pathname;
  } catch {
    return sendJson(res, 400, { error: "请求行不合法" });
  }

  // ---- POST /api/jobs 新建任务并启动 ----
  if (req.method === "POST" && p === "/api/jobs") {
    const rawBody = await readBody(req);
    let body: { url?: string; mode?: string };
    try {
      body = JSON.parse(rawBody || "{}") as { url?: string; mode?: string };
    } catch {
      return sendJson(res, 400, { error: "请求体不是合法 JSON" });
    }
    // 第 102 轮：默认走镜像影分身（archive）；可显式选 rebuild（可编辑重建）
    if (body.mode !== undefined && body.mode !== "archive" && body.mode !== "rebuild") {
      return sendJson(res, 400, { error: "mode 只接受 archive 或 rebuild" });
    }
    const mode: JobMode = body.mode === "rebuild" ? "rebuild" : "archive";
    const url = (body.url ?? "").trim();
    if (!url) return sendJson(res, 400, { error: "缺少 url" });
    // 复用 core 的准入校验（拦 file:// 等）
    const { checkCaptureUrl } = await import("../../core/src/util/url.js");
    const checked = checkCaptureUrl(url);
    if (!checked.ok) return sendJson(res, 400, { error: checked.reason ?? "URL 不可用" });

    const id = makeJobId(checked.href);
    const job: Job = { ...createJob(id, checked.href), mode, events: [], running: false };
    job.jobDir = path.join(JOBS_ROOT, id);
    jobs.set(id, job);
    evictOldJobs();
    emit(job);
    // 异步启动，不阻塞响应
    void runPipeline(job);
    return sendJson(res, 201, { id, status: job.status, mode });
  }

  // ---- GET /api/jobs 列表 ----
  if (req.method === "GET" && p === "/api/jobs") {
    return sendJson(res, 200, { jobs: [...jobs.values()].map(snapshot) });
  }

  // ---- GET /api/jobs/:id ----
  const mJob = /^\/api\/jobs\/([^/]+)$/.exec(p);
  if (req.method === "GET" && mJob) {
    const job = jobs.get(mJob[1]!);
    if (!job) return sendJson(res, 404, { error: "任务不存在" });
    return sendJson(res, 200, snapshot(job));
  }

  // ---- GET /api/jobs/:id/events SSE ----
  const mEv = /^\/api\/jobs\/([^/]+)\/events$/.exec(p);
  if (req.method === "GET" && mEv) {
    const job = jobs.get(mEv[1]!);
    if (!job) return sendJson(res, 404, { error: "任务不存在" });
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    // 断线重连：客户端带 Last-Event-ID 时补发之后的增量。
    // 若 lastId 已经是当前 seq（或更大），说明客户端已是最新，不重复推。
    // 实测问题：无脑再推一次当前快照会导致同一个 seq 出现两遍。
    const lastId = Number(req.headers["last-event-id"] ?? "-1");
    let sentLatest = false;
    for (const ev of job.events) {
      if (ev.seq > lastId) {
        writeSse(res, ev.seq, ev.payload);
        if (ev.seq === job.seq) sentLatest = true;
      }
    }
    // 只有「补发里没包含当前最新状态」且客户端确实落后时才补推一次。
    // `lastId >= seq` 说明客户端已是最新（或更新），再推一遍会产生同一个 seq 的重复事件
    // —— 注释早就写了这条，但原条件漏了 lastId 判断，实测 Last-Event-ID=3 仍会收到 seq=3。
    if (!sentLatest && (job.recovered || lastId < job.seq)) writeSse(res, job.seq, snapshot(job));

    let set = subscribers.get(job.id);
    if (!set) {
      set = new Set();
      subscribers.set(job.id, set);
    }
    set.add(res);
    if (isTerminal(job.status)) {
      // 终态后 1 秒关闭连接，避免客户端挂着不释放
      setTimeout(() => res.end(), 1000);
    }
    req.on("close", () => {
      set!.delete(res);
    });
    return;
  }

  // ---- GET /files/:id/* 产物文件（预览 + 素材） ----
  const mFile = /^\/files\/([^/]+)\/(.+)$/.exec(p);
  if (mFile) {
    const jobDir = resolveJobDir(mFile[1]!);
    if (!jobDir) return sendJson(res, 404, { error: "任务不存在" });
    const rel = decodePathComponent(mFile[2]!);
    if (rel === null) return sendJson(res, 400, { error: "路径编码不合法" });
    const filePath = safeResolve(jobDir, rel);
    if (!filePath) return sendJson(res, 403, { error: "路径不允许" });
    return serveFile(res, filePath);
  }

  // ---- GET /api/jobs/:id/download 下载 zip ----
  const mDl = /^\/api\/jobs\/([^/]+)\/download$/.exec(p);
  if (req.method === "GET" && mDl) {
    const jobDir = resolveJobDir(mDl[1]!);
    if (!jobDir) return sendJson(res, 404, { error: "任务不存在" });
    const { zipDir } = await import("./zip.js");
    // 镜像归档产物在 site/ 下（没有 out/）；打包说明也不同（需本地 HTTP 服务）
    const archiveMetaPath = path.join(jobDir, "archive.meta.json");
    if (existsSync(archiveMetaPath)) {
      const siteDir = path.join(jobDir, "site");
      if (!existsSync(siteDir)) return sendJson(res, 409, { error: "镜像产物尚未生成" });
      let htmlRel = "index.html";
      try {
        const meta = JSON.parse(await readFile(archiveMetaPath, "utf8")) as { htmlRel?: unknown };
        if (typeof meta.htmlRel === "string") htmlRel = strictRelPath(meta.htmlRel, "index.html", "htmlRel");
      } catch {
        /* 用默认入口名 */
      }
      const buf = await zipDir(siteDir, { archive: true, entryHtml: htmlRel });
      res.writeHead(200, {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="kage-${mDl[1]}.zip"`,
        "content-length": String(buf.length),
      });
      res.end(buf);
      return;
    }
    const outDir = path.join(jobDir, OUT_DIR_NAME);
    if (!existsSync(outDir)) return sendJson(res, 409, { error: "产物尚未生成" });
    const buf = await zipDir(outDir);
    res.writeHead(200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="kage-${mDl[1]}.zip"`,
      "content-length": String(buf.length),
    });
    res.end(buf);
    return;
  }

  // ---- 静态前端 ----
  if (req.method === "GET") {
    const webRoot = path.resolve(import.meta.dirname ?? ".", "../public");
    const rel = p === "/" ? "/index.html" : p;
    const filePath = path.join(webRoot, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
    if (existsSync(filePath) && statSync(filePath).isFile()) {
      return serveFile(res, filePath);
    }
    // SPA 兜底要克制：只对「不像静态资源、也不像 API/文件」的路径兜底到 index.html。
    //
    // 实测问题：无差别兜底会把 `/files/../../package.json`（被 URL 规范化成
    // `/package.json`）、`/api/不存在` 全返回 index.html 200，
    // **吞掉 404 语义**——调用方与排障都分不清「没这个资源」和「页面正常」。
    const looksLikeAsset = /\.[a-z0-9]+$/i.test(p);
    const isApiOrFiles = p.startsWith("/api/") || p.startsWith("/files/");
    if (!looksLikeAsset && !isApiOrFiles) {
      const idx = path.join(webRoot, "index.html");
      if (existsSync(idx)) return serveFile(res, idx);
    }
  }

  sendJson(res, 404, { error: "未找到" });
}

/** 供测试与 CLI 复用：创建 server 但不 listen */
export function createWebServer() {
  return createServer((req, res) => {
    handle(req, res).catch((err) => {
      // 客户端错误（如请求体过大）保持 4xx；只有真正的内部故障才是 500
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });
}

/** 供测试读取任务表 */
export function __getSubscribers(): Map<string, Set<unknown>> {
  return subscribers as unknown as Map<string, Set<unknown>>;
}

export function __evictForTest(): void {
  evictOldJobs();
}

export function __getJobs(): Map<string, Job> {
  return jobs;
}

export async function listenWebServer(port = PORT, host = HOST): Promise<Server> {
  await mkdir(JOBS_ROOT, { recursive: true });
  const restored = await restoreCompletedJobsFromDisk();
  const server = createWebServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = address && typeof address === "object" ? address.port : port;
  console.log(`kage 工作台已启动：http://${host}:${actualPort}`);
  console.log(`产物根目录：${JOBS_ROOT}`);
  if (restored > 0) console.log(`已从磁盘恢复 ${restored} 个已完成任务`);
  if (ALLOW_LOOPBACK) console.log("授权试用模式：仅额外放行环回地址");
  return server;
}

// 直接运行时 listen
const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith("server.ts");
if (isMain) await listenWebServer();

export { STATUS_LABEL };
