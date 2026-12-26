import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { strictRelPath, checkCaptureUrl, ARCHIVE_META_FILE, diffArchives, RESOURCE_TYPES, type ResourceType } from "@kage/core";
import { createJob, isTerminal, type JobMode, type JobState } from "./job-state.js";
import type { Job } from "./job-runner.js";
import { decodePathComponent, readBody, safeResolve, sendJson, serveFile } from "./http-io.js";

/**
 * Web 工作台 HTTP 路由处理（第 114 轮从 server.ts 抽出）。
 *
 * ## 边界
 *
 * 只做「请求 → 响应」的路由匹配与分发：新建/列表/详情/SSE 事件流/产物文件/zip 下载/第126轮任务对比/静态前端。
 * 任务表、恢复、事件缓冲写入（emit/snapshot/writeSse）、任务 id 生成、运行器启动都由
 * `HttpRouteDeps` 注入（server 持有唯一的内存表与订阅者集合），避免路由模块自己持有全局状态。
 *
 * 所有安全规则保持在原位置：/files/:id/* 用 safeResolve 收紧到 taskDir；download 用
 * strictRelPath 读 archive.meta.htmlRel；静态入口只对非 API/非文件路径做 SPA 兜底。
 */
export interface HttpRouteDeps {
  jobs: Map<string, Job>;
  subscribers: Map<string, Set<ServerResponse>>;
  jobsRoot: string;
  outDirName: string;
  emit: (job: Job) => void;
  snapshot: (job: Job) => JobState;
  makeJobId: (url: string) => string;
  resolveJobDir: (id: string) => string | null;
  evictOldJobs: () => void;
  startPipeline: (job: Job) => void;
  /** 第 121 轮：取消任务（排队中立即终止；运行中触发协作取消），返回是否受理 */
  cancelJob?: (job: Job) => { ok: boolean; error?: string };
  /** 第 121 轮：队列状态（可选，列表接口附带） */
  queueStats?: () => { maxConcurrent: number; active: number; queued: number };
  writeSse: (res: ServerResponse, seq: number, payload: unknown) => void;
}

/**
 * 第 137 轮：解析任务级预算字段（字节）。
 *
 * 口径与 CLI 对齐：只接受整数，范围 0~MAX_SAFE_INTEGER；`0`/缺省/null 都表示
 * 「不覆盖服务端配置」（而不是把预算设成 0 —— 那会让整次归档什么都不写）。
 * 传 `"1024"` 这样的数字字符串也接受，方便调用方从表单/查询串直接透传。
 */
function parseBudgetField(
  raw: unknown,
  name: string,
): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true };
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) {
    return { ok: false, error: `${name} 必须是 0 或正整数（字节）` };
  }
  return { ok: true, ...(n > 0 ? { value: n } : {}) };
}

/**
 * 第 139 轮：解析任务级采集上限（最多页数 / 资源上限）。
 *
 * 口径与 `parseBudgetField` 一致：接受整数或数字字符串；`0`/缺省/null 都表示
 * 「不覆盖服务端配置」；其余必须是 `1..max` 的整数（与 CLI `--pages` 1~50、
 * Web 环境变量 `KAGE_ARCHIVE_ASSET_LIMIT` 1~5000 的上界一致），非法值在建任务之前 400。
 */
function parseLimitField(
  raw: unknown,
  name: string,
  max: number,
): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true };
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > max) {
    return { ok: false, error: `${name} 必须是 0（用服务端配置）或 1~${max} 的整数` };
  }
  return { ok: true, ...(n > 0 ? { value: n } : {}) };
}

/**
 * 第 142 轮：解析任务级按类型资源配额（`maxAssetsByType`）。
 *
 * 口径：JSON 对象，键必须是 core 的 6 个资源类型（image/font/style/script/media/other），
 * 值必须是 `1~5000` 的整数（接受数字字符串，方便调用方从表单透传）。`null`/缺省/`{}` 都表示
 * 「不启用按类型配额」——与 core `normalizeMaxAssetsByType` 把空对象折成 undefined 保持一致。
 * 未知类型（含 `__proto__` 这类非白名单键）、数组/字符串/数字、0/负数/小数/超界/布尔/空串
 * 一律在建任务之前 400；返回的新对象只含白名单键，不会把请求体里的原型链带进任务状态。
 */
function parseTypeQuotaField(
  raw: unknown,
): { ok: true; value?: Partial<Record<ResourceType, number>> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: `maxAssetsByType 必须是「资源类型 → 正整数」对象（可选类型：${RESOURCE_TYPES.join("/")}）` };
  }
  const record = raw as Record<string, unknown>;
  const out: Partial<Record<ResourceType, number>> = {};
  let count = 0;
  for (const key of Object.keys(record)) {
    if (!(RESOURCE_TYPES as readonly string[]).includes(key)) {
      return { ok: false, error: `maxAssetsByType 含未知资源类型：${key}（可选：${RESOURCE_TYPES.join("/")}）` };
    }
    const v = record[key];
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 5000) {
      return { ok: false, error: `maxAssetsByType.${key} 必须是 1~5000 的整数` };
    }
    out[key as ResourceType] = n;
    count++;
  }
  return count > 0 ? { ok: true, value: out } : { ok: true };
}

export async function handleRequest(req: IncomingMessage, res: ServerResponse, deps: HttpRouteDeps): Promise<void> {
  const { jobs, subscribers, jobsRoot, outDirName, emit, snapshot, makeJobId, resolveJobDir, evictOldJobs, startPipeline, writeSse } = deps;

  let p: string;
  let urlObj: URL;
  try {
    urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    p = urlObj.pathname;
  } catch {
    return sendJson(res, 400, { error: "请求行不合法" });
  }

  // ---- POST /api/jobs 新建任务并启动 ----
  if (req.method === "POST" && p === "/api/jobs") {
    const rawBody = await readBody(req);
    let body: {
      url?: string;
      mode?: string;
      maxArchiveBytes?: unknown;
      maxTotalBytes?: unknown;
      maxPages?: unknown;
      assetLimit?: unknown;
      maxAssetsByType?: unknown;
    };
    try {
      body = JSON.parse(rawBody || "{}") as typeof body;
    } catch {
      return sendJson(res, 400, { error: "请求体不是合法 JSON" });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return sendJson(res, 400, { error: "请求体必须是 JSON 对象" });
    }
    if (body.url != null && typeof body.url !== "string") {
      return sendJson(res, 400, { error: "url 必须是字符串" });
    }
    // 第 102 轮：默认走镜像影分身（archive）；可显式选 rebuild（可编辑重建）
    if (body.mode !== undefined && body.mode !== "archive" && body.mode !== "rebuild") {
      return sendJson(res, 400, { error: "mode 只接受 archive 或 rebuild" });
    }
    // 第 137 轮：任务级预算（0/缺省 = 用服务端配置），非法值必须在建任务之前挡下
    const budgetArchive = parseBudgetField(body.maxArchiveBytes, "maxArchiveBytes");
    if (!budgetArchive.ok) return sendJson(res, 400, { error: budgetArchive.error });
    const budgetTotal = parseBudgetField(body.maxTotalBytes, "maxTotalBytes");
    if (!budgetTotal.ok) return sendJson(res, 400, { error: budgetTotal.error });
    // 第 139 轮：任务级采集上限（最多页数 1~50 / 资源上限 1~5000），同样先校验后建任务
    const limitPages = parseLimitField(body.maxPages, "maxPages", 50);
    if (!limitPages.ok) return sendJson(res, 400, { error: limitPages.error });
    const limitAssets = parseLimitField(body.assetLimit, "assetLimit", 5000);
    if (!limitAssets.ok) return sendJson(res, 400, { error: limitAssets.error });
    // 第 142 轮：任务级按类型资源配额（对象形式，6 类各 1~5000 或省略），同样先校验后建任务
    const typeQuota = parseTypeQuotaField(body.maxAssetsByType);
    if (!typeQuota.ok) return sendJson(res, 400, { error: typeQuota.error });
    const mode: JobMode = body.mode === "rebuild" ? "rebuild" : "archive";
    const url = (body.url ?? "").trim();
    if (!url) return sendJson(res, 400, { error: "缺少 url" });
    // 复用 core 的准入校验（拦 file:// 等）
    const checked = checkCaptureUrl(url);
    if (!checked.ok) return sendJson(res, 400, { error: checked.reason ?? "URL 不可用" });

    const id = makeJobId(checked.href);
    const job: Job = {
      ...createJob(id, checked.href),
      mode,
      events: [],
      running: false,
      ...(budgetArchive.value === undefined ? {} : { maxArchiveBytes: budgetArchive.value }),
      ...(budgetTotal.value === undefined ? {} : { maxTotalBytes: budgetTotal.value }),
      ...(limitPages.value === undefined ? {} : { maxPages: limitPages.value }),
      ...(limitAssets.value === undefined ? {} : { assetLimit: limitAssets.value }),
      ...(typeQuota.value === undefined ? {} : { maxAssetsByType: typeQuota.value }),
    };
    job.jobDir = path.join(jobsRoot, id);
    jobs.set(id, job);
    evictOldJobs();
    emit(job);
    // 异步启动，不阻塞响应
    startPipeline(job);
    return sendJson(res, 201, {
      id,
      status: job.status,
      mode,
      ...(job.maxArchiveBytes === undefined ? {} : { maxArchiveBytes: job.maxArchiveBytes }),
      ...(job.maxTotalBytes === undefined ? {} : { maxTotalBytes: job.maxTotalBytes }),
      ...(job.maxPages === undefined ? {} : { maxPages: job.maxPages }),
      ...(job.assetLimit === undefined ? {} : { assetLimit: job.assetLimit }),
      ...(job.maxAssetsByType === undefined ? {} : { maxAssetsByType: job.maxAssetsByType }),
    });
  }

  // ---- GET /api/jobs 列表 ----
  if (req.method === "GET" && p === "/api/jobs") {
    return sendJson(res, 200, {
      jobs: [...jobs.values()].map(snapshot),
      ...(deps.queueStats ? { queue: deps.queueStats() } : {}),
    });
  }

  // ---- GET /api/compare?a=<jobA>&b=<jobB>[&ignore=<regex>...] 两次镜像归档对比（第 126/127 轮） ----
  if (req.method === "GET" && p === "/api/compare") {
    const a = (urlObj.searchParams.get("a") ?? "").trim();
    const b = (urlObj.searchParams.get("b") ?? "").trim();
    if (!a || !b) return sendJson(res, 400, { error: "缺少 a/b 任务 id" });
    // 第 127 轮：可重复 ignore 参数传资源忽略正则（每条独立正则，不区分大小写；也可在单条内用 | 组合）
    const ignores = urlObj.searchParams
      .getAll("ignore")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (ignores.length > 20) return sendJson(res, 400, { error: "ignore 规则最多 20 条" });
    if (ignores.some((s) => s.length > 500)) return sendJson(res, 400, { error: "单条 ignore 规则不能超过 500 字符" });
    for (const pattern of ignores) {
      try {
        new RegExp(pattern, "i");
      } catch (err) {
        return sendJson(res, 400, { error: `ignore 正则非法：${err instanceof Error ? err.message : "未知错误"}` });
      }
    }
    const dirA = resolveJobDir(a);
    const dirB = resolveJobDir(b);
    if (!dirA || !dirB) return sendJson(res, 404, { error: "任务不存在" });
    if (!existsSync(path.join(dirA, ARCHIVE_META_FILE)) || !existsSync(path.join(dirB, ARCHIVE_META_FILE))) {
      return sendJson(res, 409, { error: "任务缺少镜像归档，无法对比" });
    }
    try {
      const report = await diffArchives(dirA, dirB, ignores.length > 0 ? { ignoreAssetPatterns: ignores } : {});
      return sendJson(res, 200, report);
    } catch (err) {
      return sendJson(res, 422, { error: err instanceof Error ? err.message : "归档对比失败" });
    }
  }

  // ---- GET /api/jobs/:id ----
  const mJob = /^\/api\/jobs\/([^/]+)$/.exec(p);
  if (req.method === "GET" && mJob) {
    const job = jobs.get(mJob[1]!);
    if (!job) return sendJson(res, 404, { error: "任务不存在" });
    return sendJson(res, 200, snapshot(job));
  }

  // ---- POST /api/jobs/:id/cancel 取消任务（第 121 轮） ----
  const mCancel = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(p);
  if (req.method === "POST" && mCancel) {
    const job = jobs.get(mCancel[1]!);
    if (!job) return sendJson(res, 404, { error: "任务不存在" });
    if (isTerminal(job.status)) return sendJson(res, 409, { error: "任务已结束，无法取消" });
    if (!deps.cancelJob) return sendJson(res, 501, { error: "当前服务未启用取消能力" });
    const r = deps.cancelJob(job);
    if (!r.ok) return sendJson(res, 409, { error: r.error ?? "当前无法取消" });
    return sendJson(res, 200, { id: job.id, status: job.status, message: job.message });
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
    const archiveMetaPath = path.join(jobDir, ARCHIVE_META_FILE);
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
    const outDir = path.join(jobDir, outDirName);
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