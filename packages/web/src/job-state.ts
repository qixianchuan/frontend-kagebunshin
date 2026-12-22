/**
 * Web 工作台的任务状态机（S0~S4）。
 *
 * ## 为什么单独抽成纯模块
 *
 * 状态机是「进度展示」与「失败态」的唯一真相来源。如果状态转换散在
 * SSE handler / 路由 / 前端里，会出现「后端说 S3、前端显示 S2」这种撕裂。
 * 所以这里只做纯函数：给定当前状态 + 事件，返回新状态。路由与 SSE 都读它。
 *
 * ## 状态定义（对应 docs/04 §2 的 5 屏）
 *
 * S0 排队 → S1 采集中 → S2 采完（出采集报告）→ S3 生成中 → S4 完成
 * 任何阶段可进 FAILED。单屏站点自动跳过 S2 的「藏品报告页」，但状态仍经过 S2
 * （前端按 `singlePage` 标记决定是否展示那一屏）。
 */

import type { ArchiveSummary, IntegrityGate, ResourceType } from "@kage/core";

/** 第 109 轮：归档摘要/门禁类型归 core 的 artifacts 契约层，这里复用并保持旧导入路径可用 */
export type { ArchiveSummary, IntegrityGate };

export type JobStatus = "S0" | "S1" | "S2" | "S3" | "S4" | "FAILED";

/**
 * 生成方式：
 * - archive：镜像影分身（第 102 轮起的默认主路线）——原样存档原站 DOM/资源/脚本
 * - rebuild：可编辑重建（旧主路线）——反推静态 HTML+CSS，可改性高但会丢字丢图
 */
export type JobMode = "archive" | "rebuild";


/** 每一步的耗时与产物，供前端展示「我们干了什么」 */
export interface StepRecord {
  step: "capture" | "build" | "verify";
  startedAt: string;
  finishedAt?: string;
  ms?: number;
  ok?: boolean;
  detail?: string;
}

export interface JobState {
  id: string;
  url: string;
  /** 缺省视为 rebuild（兼容旧任务与旧调用方）；第 102 轮起 Web 新建默认 archive */
  mode?: JobMode;
  /**
   * 第 137 轮：任务级整站总字节预算（字节，缺省 = 用服务端配置；对应 core `archive.maxArchiveBytes`）。
   * 只接受正整数：0 与缺省等价，都表示「不覆盖服务端配置」。
   */
  maxArchiveBytes?: number;
  /** 第 137 轮：任务级资源总字节预算（字节，缺省 = 用服务端配置；对应 core `archive.maxTotalBytes`） */
  maxTotalBytes?: number;
  /**
   * 第 139 轮：任务级最多抓取同域页数（1~50，缺省 = 用服务端配置 `KAGE_ARCHIVE_MAX_PAGES`）。
   * 0 与缺省等价（路由层折成「不覆盖」），校验通过后只存正整数。
   */
  maxPages?: number;
  /** 第 139 轮：任务级资源上限（1~5000，缺省 = 用服务端配置 `KAGE_ARCHIVE_ASSET_LIMIT`） */
  assetLimit?: number;
  /**
   * 第 142 轮：任务级按类型资源配额（缺省 = 不启用；对应 core `ArchiveOptions.maxAssetsByType`）。
   * 键为 `image` / `font` / `style` / `script` / `media` / `other` 之一，值为 1~5000 的整数；
   * 路由层校验通过后只保留白名单键，空对象折成「未设置」。没有服务端默认值。
   */
  maxAssetsByType?: Partial<Record<ResourceType, number>>;
  status: JobStatus;
  /** 单调递增，SSE 用它做断线重连后的增量拉取（Last-Event-ID） */
  seq: number;
  createdAt: string;
  updatedAt: string;
  /** 给用户看的一句话（不是错误码） */
  message: string;
  steps: StepRecord[];
  /** 采集完成后可判：是否单屏站点（前端据此跳过「藏品报告」屏） */
  singlePage?: boolean;
  /** 失败时的可行动信息：两个出路 */
  failure?: {
    code: string;
    /** 人话描述 */
    reason: string;
    /** 出路 1：改配置/换 URL 后重试 */
    actionRetry: string;
    /** 出路 2：降级/跳过某步 */
    actionFallback: string;
  };
  /** 内容完整性门禁（S4 后填充；旧任务/旧恢复可能没有） */
  gate?: IntegrityGate;
  /** 镜像模式的归档统计（仅 mode=archive） */
  archive?: ArchiveSummary;
  /** 产物相对路径（相对该 job 目录），完成后填充 */
  artifacts?: {
    html?: string;
    css?: string;
    report?: string;
    diffPng?: string;
    shots?: string[];
    /** archive.meta.json */
    meta?: string;
  };
  /** 评分摘要（S4 后填充；磁盘恢复的任务没有原始整页像素分，故 pixel 可为 null；镜像模式没有像素评分） */
  score?: {
    total: number;
    grade: string;
    pixel: number | null;
    visual: number;
    structure: number | null;
    fidelity: number | null;
  };
}

/** 状态 → 人话标签（前端 tab 用） */
export const STATUS_LABEL: Record<JobStatus, string> = {
  S0: "排队中",
  S1: "采集中",
  S2: "采集完成",
  S3: "生成中",
  S4: "已完成",
  FAILED: "失败",
};

/** 状态是否终态（终态后不再接受新事件） */
export function isTerminal(s: JobStatus): boolean {
  return s === "S4" || s === "FAILED";
}

/**
 * 状态转移表。
 *
 * 刻意用**显式白名单**而不是「随便跳」：
 * 非法转移直接拒绝并返回原因，避免出现「S4 又跳回 S1」这种让前端状态撕裂的情况。
 */
const TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  S0: ["S1", "FAILED"],
  S1: ["S2", "FAILED"],
  S2: ["S3", "FAILED"],
  S3: ["S4", "FAILED"],
  S4: [],
  FAILED: [],
};

export interface TransitionResult {
  ok: boolean;
  /** 转移后的完整状态（ok=false 时原样返回） */
  state: JobState;
  /** ok=false 时的原因，进日志 */
  error?: string;
}

/**
 * 推进状态。纯函数：不修改入参，返回新对象。
 *
 * @param state 当前状态
 * @param to    目标状态
 * @param patch 同时要写入的字段（message / steps / score 等）
 */
export function transition(
  state: JobState,
  to: JobStatus,
  patch: Partial<Omit<JobState, "id" | "status" | "seq">> = {},
  now: string = new Date().toISOString(),
): TransitionResult {
  if (isTerminal(state.status)) {
    return { ok: false, state, error: `状态已是终态 ${state.status}，不能再转 ${to}` };
  }
  // 允许「同状态更新」：S3 内部从「生成中」刷成「比对中」只是消息变化，
  // 状态仍为 S3。实测没这条会导致「生成完成」那条消息被吞（报非法转移 S3→S3）。
  const sameState = to === state.status;
  if (!sameState && !TRANSITIONS[state.status].includes(to)) {
    return {
      ok: false,
      state,
      error: `非法转移 ${state.status} → ${to}（允许：${TRANSITIONS[state.status].join(",") || "无"}）`,
    };
  }
  // 运行时防护：Omit 只是编译期约束，patch 若从 JSON/网络来仍可能带 id/status/seq。
  // 显式剔除，保证「不可被 patch 覆盖」的字段真的受保护。
  const { id: _i, status: _s, seq: _q, createdAt: _c, ...safePatch } = patch as Partial<JobState>;
  void _i;
  void _s;
  void _q;
  void _c;
  return {
    ok: true,
    state: {
      ...state,
      ...safePatch,
      status: to,
      seq: state.seq + 1, // 同状态更新也让 seq 前进，SSE 才能推送新快照
      updatedAt: now,
    },
  };
}

/** 创建初始任务（S0） */
export function createJob(id: string, url: string, now: string = new Date().toISOString()): JobState {
  return {
    id,
    url,
    status: "S0",
    seq: 0,
    createdAt: now,
    updatedAt: now,
    message: "已加入队列，等待开始",
    steps: [],
  };
}

/**
 * 失败时的标准出路。
 *
 * `docs/03-交互规范` 要求「错误有 2 个出路」。这里按失败阶段给不同的出路，
 * 而不是笼统「请重试」——笼统的建议等于没建议。
 */
export function failureFor(stage: "capture" | "build" | "verify", code: string, reason: string): JobState["failure"] {
  if (code === "CANCELLED") {
    return {
      code,
      reason,
      actionRetry: "重新提交该地址即可再次排队",
      actionFallback: "无需处理；任务已停止，不会继续占用资源",
    };
  }
  const retry = "检查 URL 是否可公开访问，确认后重新提交";
  switch (stage) {
    case "capture":
      return {
        code,
        reason,
        actionRetry: retry,
        actionFallback: "换一个静态页面试试（当前版本不支持需登录/强交互的页面）",
      };
    case "build":
      return {
        code,
        reason,
        actionRetry: "重新跑一次（会重新采集）",
        actionFallback: "回到输入页，换一个页面重新开始",
      };
    case "verify":
      return {
        code,
        reason,
        actionRetry: "重新跑一次（会重新采集）",
        actionFallback: "回到输入页，换一个更简单的页面重新开始",
      };
  }
}
