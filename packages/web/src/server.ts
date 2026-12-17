import { existsSync, statSync, readdirSync } from "node:fs";
import path from "node:path";
import { createServer, type ServerResponse, type Server } from "node:http";
import { readFile, mkdir, realpath } from "node:fs/promises";
import {
  strictRelPath,
  isInsideDir,
  makeJobId as coreJobId,
  shortHash,
  gradeOf,
  summarizeArchive,
  readArchiveArtifact,
  ARCHIVE_META_FILE,
} from "@kage/core";
export { summarizeArchive };
import { runPipeline, type Job, type JobRunnerConfig } from "./job-runner.js";
export { artifactRel } from "./job-runner.js";
import { sendJson, HttpError } from "./http-io.js";
export { safeResolve, decodePathComponent } from "./http-io.js";
import { handleRequest, type HttpRouteDeps } from "./http-routes.js";
import { JobQueue } from "./job-queue.js";
import { STATUS_LABEL, isTerminal, transition, failureFor, type JobState } from "./job-state.js";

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
/** 第 124 轮：Web 镜像资源总字节预算（0 = 不限，默认不限；写入 KAGE_ARCHIVE_MAX_BYTES 字节数） */
const ARCHIVE_MAX_BYTES = envInt("KAGE_ARCHIVE_MAX_BYTES", 0, 0, Number.MAX_SAFE_INTEGER);
/** 第 121 轮：Web 任务并发上限（默认 1 = 串行队列，避免连点多个任务各起一个 Chromium） */
const MAX_CONCURRENCY = envInt("KAGE_WEB_MAX_CONCURRENCY", 1, 1, 8);

/** 第 112 轮：任务运行器配置（环境变量在 server 入口统一读取，运行器本身不读全局） */
const RUNNER_CONFIG: JobRunnerConfig = {
  jobsRoot: JOBS_ROOT,
  outDirName: OUT_DIR_NAME,
  allowLoopback: ALLOW_LOOPBACK,
  archiveMaxPages: ARCHIVE_MAX_PAGES,
  archiveAssetLimit: ARCHIVE_ASSET_LIMIT,
  ...(ARCHIVE_MAX_BYTES > 0 ? { archiveMaxTotalBytes: ARCHIVE_MAX_BYTES } : {}),
};

// ---------------- 内存任务表 ----------------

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


/** 从磁盘恢复一个镜像归档任务（只登记证据完整的：meta + 入口 HTML 都在且不越界） */
async function restoreArchiveJob(root: string, id: string, jobDir: string): Promise<Job | null> {
  const art = await readArchiveArtifact(root, jobDir);
  if (!art) return null;
  const stamp = id.slice(0, 14);
  const idDate = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}Z`;
  const createdAt = new Date(art.capturedAt && !Number.isNaN(Date.parse(art.capturedAt)) ? art.capturedAt : idDate).toISOString();
  return {
    id,
    url: art.sourceUrl,
    mode: "archive",
    status: "S4",
    seq: 1,
    createdAt,
    updatedAt: art.updatedAt,
    message: "已从磁盘恢复已完成任务",
    steps: [],
    singlePage: true,
    gate: art.summary.gate,
    archive: art.summary.archive,
    artifacts: { html: `site/${art.htmlRel}`, meta: ARCHIVE_META_FILE },
    events: [],
    running: false,
    recovered: true,
    jobDir,
  };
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
    if (!existsSync(path.join(jobDir, "capture.json")) && existsSync(path.join(jobDir, ARCHIVE_META_FILE))) {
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
  const { events: _e, running: _r, jobDir: _d, recovered: _h, cancelRequested: _c, abort: _a, ...rest } = job;
  void _e;
  void _r;
  void _d;
  void _h;
  void _c;
  void _a;
  return rest as JobState;
}

// ---------------- SSE 订阅 ----------------

const subscribers = new Map<string, Set<ServerResponse>>();

function writeSse(res: ServerResponse, seq: number, payload: unknown): void {
  res.write(`id: ${seq}\n`);
  res.write(`event: job\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// ---------------- pipeline 执行（第 112 轮迁到 job-runner.ts） ----------------

// ---------------- 路由处理（第 114 轮迁到 http-routes.ts） ----------------

// ---------------- 任务队列（第 121 轮：并发上限 + 排队 + 取消） ----------------

const jobQueue = new JobQueue<Job>({
  maxConcurrent: MAX_CONCURRENCY,
  start: (job) => runPipeline(job, RUNNER_CONFIG, emit),
  shouldStart: (job) => !job.cancelRequested && !isTerminal(job.status),
  onQueued: (job, position) => {
    if (isTerminal(job.status)) return;
    const ahead = jobQueue.stats().active + position - 1;
    const r = transition(job, "S0", {
      message: `排队中：前面还有 ${ahead} 个任务（并发上限 ${MAX_CONCURRENCY}）`,
    });
    if (r.ok) Object.assign(job, r.state);
    emit(job);
  },
});

/** 取消任务：排队中的立即移除并标记失败（CANCELLED）；运行中的置取消标记 + 触发协作取消 */
function cancelJob(job: Job): { ok: boolean; error?: string } {
  if (isTerminal(job.status)) return { ok: false, error: "任务已结束，无法取消" };
  if (job.cancelRequested) return { ok: true };
  job.cancelRequested = true;
  jobQueue.cancel(job.id);
  if (!job.running && job.status === "S0") {
    const r = transition(job, "FAILED", {
      message: "已取消",
      failure: failureFor("capture", "CANCELLED", "任务已取消"),
    });
    if (r.ok) Object.assign(job, r.state);
    emit(job);
    return { ok: true };
  }
  job.abort?.abort();
  const r = transition(job, job.status, { message: "正在取消…" });
  if (r.ok) Object.assign(job, r.state);
  emit(job);
  return { ok: true };
}

/** 路由处理依赖：server 持有内存任务表/订阅者集合与恢复逻辑，通过 deps 注入 http-routes */
const HTTP_ROUTE_DEPS: HttpRouteDeps = {
  jobs,
  subscribers,
  jobsRoot: JOBS_ROOT,
  outDirName: OUT_DIR_NAME,
  emit,
  snapshot,
  makeJobId,
  resolveJobDir,
  evictOldJobs,
  startPipeline: (job) => {
    jobQueue.enqueue(job);
  },
  cancelJob,
  queueStats: () => jobQueue.stats(),
  writeSse,
};

/** 供测试与 CLI 复用：创建 server 但不 listen */
export function createWebServer() {
  return createServer((req, res) => {
    handleRequest(req, res, HTTP_ROUTE_DEPS).catch((err) => {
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
