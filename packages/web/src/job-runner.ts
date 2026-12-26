import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  runCapture,
  runBuild,
  runArchive,
  preflight,
  verifyJob,
  verifyMirror,
  summarizeArchive,
  ARCHIVE_META_FILE,
  RESOURCE_TYPES,
  isAbortError,
  throwIfAborted,
  type ResourceType,
  type VerifyReport,
} from "@kage/core";
import { failureFor, isTerminal, transition, type JobState, type StepRecord } from "./job-state.js";

/**
 * Web 工作台的任务运行器（第 112 轮从 server.ts 抽出）。
 *
 * ## 边界
 *
 * 输入是一个内存任务对象 + 运行配置 + `emit` 回调（由 server 提供 SSE/事件缓冲实现），
 * 输出是对任务状态机的推进（S1→S2→S3→S4 / FAILED）与磁盘产物。
 *
 * 不碰 HTTP：路由、SSE 连接管理、静态文件/zip 下载、任务表和磁盘恢复都留在 server.ts。
 * 运行器只通过 `JobRunnerConfig` 接收根目录/镜像上限/环回开关，测试可注入临时目录，
 * 不再依赖 server 模块加载时的环境变量。
 */

/** 运行器需要的最小任务形状：状态机字段 + 运行标记 + 产物目录 */
export interface RunnableJob extends JobState {
  /** 内部：当前 pipeline 是否正在跑，防止重复触发 */
  running: boolean;
  /** 该 job 的磁盘目录（jobs/<id>），采集完成后确定 */
  jobDir?: string;
  /** 第 121 轮：取消标记（内部，不进入对外快照） */
  cancelRequested?: boolean;
  /** 第 121 轮：当前运行的取消控制器（内部，不进入对外快照） */
  abort?: AbortController;
}

/**
 * Web 内存任务表的完整任务形状（第 114 轮归到任务运行器模块，server / http-routes 共用）。
 * 在 RunnableJob 之上增加 SSE 事件缓冲与恢复标记。
 */
export interface Job extends RunnableJob {
  /** SSE 事件缓冲，供断线重连补发（seq 之后的） */
  events: Array<{ seq: number; payload: unknown }>;
  /** 磁盘恢复的任务不再具有原 SSE 事件序列，首次连接需发恢复快照。 */
  recovered?: boolean;
}

export interface JobRunnerConfig {
  /** 产物根目录（jobs/） */
  jobsRoot: string;
  /** 每个 job 的产物根目录名（out） */
  outDirName: string;
  /** 显式试用模式只放行环回地址 */
  allowLoopback: boolean;
  /** Web 镜像模式默认最多抓的同域页面数 */
  archiveMaxPages: number;
  /** Web 镜像模式资源上限 */
  archiveAssetLimit: number;
  /** 第 124 轮：Web 镜像模式资源总字节预算（可选；不传 = 不限） */
  archiveMaxTotalBytes?: number;
  /** 第 136 轮：Web 镜像模式整站（页面 HTML/截图/内容快照/资源）总字节预算（可选；不传 = 不限） */
  archiveMaxArchiveBytes?: number;
}

/**
 * 产物 HTML 相对 job 目录的路径（给前端预览/下载用）。
 *
 * 不能用 `${outDirName}/${path.basename(htmlPath)}`：路由可能带子目录
 * （实测 element-plus 的 `zh-CN/index.html` 会被拼成不存在的 `out/index.html`）。
 * Windows 的 path.relative 返回反斜杠，URL/前端需要统一成 `/`。
 */
export function artifactRel(jobDir: string, filePath: string): string {
  return path.relative(jobDir, filePath).replace(/\\/g, "/");
}

/**
 * 第 137 轮：预算优先级 = 任务级参数 > 服务端配置 > 不限。
 *
 * 任务级只存正整数（0 在路由层就折成「未设置」），所以这里用 `??` 而不是 `||`：
 * 后者会把「配置里明确写了 0」和「没写」混为一谈。
 */
export function resolveArchiveBudgets(
  job: Pick<RunnableJob, "maxArchiveBytes" | "maxTotalBytes">,
  cfg: Pick<JobRunnerConfig, "archiveMaxArchiveBytes" | "archiveMaxTotalBytes">,
): { maxArchiveBytes?: number; maxTotalBytes?: number } {
  const maxArchiveBytes = job.maxArchiveBytes ?? cfg.archiveMaxArchiveBytes;
  const maxTotalBytes = job.maxTotalBytes ?? cfg.archiveMaxTotalBytes;
  return {
    ...(maxArchiveBytes === undefined ? {} : { maxArchiveBytes }),
    ...(maxTotalBytes === undefined ? {} : { maxTotalBytes }),
  };
}

/**
 * 第 139 轮：采集上限优先级 = 任务级参数 > 服务端配置（`KAGE_ARCHIVE_MAX_PAGES` / `KAGE_ARCHIVE_ASSET_LIMIT`）。
 *
 * 任务级只存 1~50 / 1~5000 的整数（0 在路由层折成「未设置」），所以这里用 `??`；
 * 两侧都一定有值（服务端配置本身带默认 6 / 800），返回的不是可选项。
 */
export function resolveArchiveLimits(
  job: Pick<RunnableJob, "maxPages" | "assetLimit">,
  cfg: Pick<JobRunnerConfig, "archiveMaxPages" | "archiveAssetLimit">,
): { maxPages: number; assetLimit: number } {
  return {
    maxPages: job.maxPages ?? cfg.archiveMaxPages,
    assetLimit: job.assetLimit ?? cfg.archiveAssetLimit,
  };
}

/**
 * 第 142 轮：任务级按类型资源配额（`maxAssetsByType`）。
 *
 * 没有服务端默认值：只在任务显式设置时下发，未设置/空对象都返回 `{}`（不给 runArchive 传该字段）。
 * 路由层已白名单校验并只保留 1~5000 的整数；这里按 `RESOURCE_TYPES` 固定顺序重建新对象
 * （不把任务对象引用直接交给 core，也顺带剔除显式 undefined 值），core 的 `runArchive` 入口还会再校验一次。
 */
export function resolveArchiveTypeQuotas(
  job: Pick<RunnableJob, "maxAssetsByType">,
): { maxAssetsByType?: Partial<Record<ResourceType, number>> } {
  const raw = job.maxAssetsByType;
  if (!raw) return {};
  const out: Partial<Record<ResourceType, number>> = {};
  let count = 0;
  for (const t of RESOURCE_TYPES) {
    const v = raw[t];
    if (typeof v === "number") {
      out[t] = v;
      count++;
    }
  }
  return count > 0 ? { maxAssetsByType: out } : {};
}

/** 从 report.json 里读保真度（d5 之后才有，可能不存在） */
async function readFidelity(jobDir: string, outDirName: string): Promise<number | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(jobDir, outDirName, "report.json"), "utf8")) as {
      fidelity?: { total?: number };
    };
    return typeof raw.fidelity?.total === "number" ? raw.fidelity.total : null;
  } catch {
    return null;
  }
}

/**
 * 跑一条完整流水线：采集 → 直译 → 比对。
 *
 * 每一步都：记 StepRecord → 转状态 → emit。任何一步抛错都转 FAILED，
 * 并带 `failureFor()` 给出的两个出路。
 */
export async function runPipeline<J extends RunnableJob>(
  job: J,
  cfg: JobRunnerConfig,
  emit: (job: J) => void,
): Promise<void> {
  if (job.running || job.cancelRequested || isTerminal(job.status)) return;
  job.running = true;
  const abort = job.abort ?? new AbortController();
  job.abort = abort;
  const signal = abort.signal;

  const push = (to: JobState["status"], patch: Partial<JobState>): void => {
    if (isTerminal(job.status)) return;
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
    const pre = await preflight(job.url, 15_000, { allowLoopback: cfg.allowLoopback, signal });
    throwIfAborted(signal);
    if (!pre.ok) {
      stepEnd(false, pre.reason);
      throw new Error(`${pre.reason}。${pre.advice}`);
    }

    // ---- 第 102 轮：镜像影分身主路线（archive）；第 103 轮起默认抓同域多页 ----
    // 原样存档原站渲染后的 DOM + CSS/JS/资源，不重建、不蒸馏；适合「一个 URL 拿下来就能用」。
    if (archiveMode) {
      let lastProgress = "";
      // 第 137 轮：预算优先级 = 任务级参数 > 服务端配置 > 不限（见 resolveArchiveBudgets）。
      // 第 139 轮：最多页数 / 资源上限同样支持任务级覆盖（见 resolveArchiveLimits）。
      // 第 142 轮：按类型资源配额（本轮新增，无服务端默认值，见 resolveArchiveTypeQuotas）。
      const budgets = resolveArchiveBudgets(job, cfg);
      const limits = resolveArchiveLimits(job, cfg);
      const typeQuotas = resolveArchiveTypeQuotas(job);
      const arc = await runArchive({
        url: job.url,
        outRoot: cfg.jobsRoot,
        jobId: job.id,
        channel: process.env.KAGE_CHANNEL || "chrome",
        allowLoopback: cfg.allowLoopback,
        maxPages: limits.maxPages,
        assetLimit: limits.assetLimit,
        ...(budgets.maxTotalBytes === undefined ? {} : { maxTotalBytes: budgets.maxTotalBytes }),
        ...(budgets.maxArchiveBytes === undefined ? {} : { maxArchiveBytes: budgets.maxArchiveBytes }),
        ...(typeQuotas.maxAssetsByType === undefined ? {} : { maxAssetsByType: typeQuotas.maxAssetsByType }),
        signal,
        onProgress: (msg) => {
          const clean = msg.replace(/\s+/g, " ").trim().slice(0, 120);
          if (clean && clean !== lastProgress) {
            lastProgress = clean;
            push("S1", { message: clean });
          }
        },
      });
      job.jobDir = arc.dir;
      throwIfAborted(signal);
      const archivedOk = arc.assets.filter((a) => a.status === "ok").length;
      stepEnd(true, `${archivedOk} 个资源`);
      push("S2", { message: `镜像抓取完成：${arc.pages.length} 页、${archivedOk} 个资源、${arc.rewrite.totalRefs} 处引用`, singlePage: true });
      await new Promise((r) => setTimeout(r, 50));

      push("S3", { message: "正在校验资源完整性与原站画面一致性…" });
      stepStart("verify");
      const mirror = await verifyMirror(arc.dir, { channel: process.env.KAGE_CHANNEL || "chrome", signal });
      throwIfAborted(signal);
      const summary = summarizeArchive(arc, mirror);
      stepEnd(summary.gate.pass, summary.gate.pass ? "资源与画面均完整" : summary.gate.failures.join("；").slice(0, 140));

      const artifacts = {
        html: artifactRel(arc.dir, arc.htmlPath),
        meta: ARCHIVE_META_FILE,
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
      outRoot: cfg.jobsRoot,
      jobId: job.id,
      channel: process.env.KAGE_CHANNEL || "chrome",
      allowLoopback: cfg.allowLoopback,
      // 第 143 轮：重建路线采集接入协作取消（capture 关键边界 + 素材下载在途 fetch 可被中止）
      signal,
    });
    throwIfAborted(signal);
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
    throwIfAborted(signal);
    const built = await runBuild({ jobDir: cap.dir, flow: flowOn });
    throwIfAborted(signal);
    stepEnd(true, `${built.renderedCount} 个元素`);
    push("S3", { message: `生成完成：${built.renderedCount} 个元素，正在比对还原度…` });

    // ---- 比对（仍在 S3，比对完进 S4）----
    stepStart("verify");
    throwIfAborted(signal);
    const verify = await verifyJob(cap.dir, { channel: process.env.KAGE_CHANNEL || "chrome" });
    throwIfAborted(signal);
    stepEnd(true, `还原度 ${verify.score}`);

    const report: VerifyReport = verify.report;
    const fidelity = await readFidelity(cap.dir, cfg.outDirName);
    // 读取报告期间仍可受理取消；提交终态前做最后一次检查。
    throwIfAborted(signal);

    // 产物相对路径（供前端 ⑤ 下载/预览屏使用）
    const artifacts = {
      html: artifactRel(cap.dir, built.htmlPath),
      css: built.cssPath ? artifactRel(cap.dir, built.cssPath) : undefined,
      report: `${cfg.outDirName}/report.json`,
      diffPng: `${cfg.outDirName}/diff.png`,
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
    const cancelled = isAbortError(err) || signal.aborted;
    const msg = cancelled ? "任务已取消" : err instanceof Error ? err.message : String(err);
    // 判断失败阶段：看最后一个 step
    const last = job.steps[job.steps.length - 1]?.step ?? "capture";
    const stage = last === "build" ? "build" : last === "verify" ? "verify" : "capture";
    if (job.steps.length) stepEnd(false, msg.slice(0, 160));
    if (!isTerminal(job.status)) {
      const r = transition(job, "FAILED", {
        message: cancelled ? "已取消" : `失败：${msg.split("\n")[0]!.slice(0, 120)}`,
        failure: cancelled
          ? failureFor(stage, "CANCELLED", "任务已取消")
          : failureFor(stage, `${stage.toUpperCase()}_FAILED`, msg.split("\n")[0]!.slice(0, 200)),
      });
      if (r.ok) Object.assign(job, r.state);
      emit(job);
    }
  } finally {
    job.running = false;
    delete job.abort;
  }
}