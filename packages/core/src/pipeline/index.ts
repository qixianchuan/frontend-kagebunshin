import path from "node:path";
import { capture, type CaptureOutput } from "../capture/capture";
import { archive, type ArchiveResult } from "../capture/archive";
import { transpile, type TranspileOptions, type TranspileResult } from "../codegen/transpile";
import { verifyJob, type VerifyResult } from "../verify/verify";
import type { Alert } from "../util/alerts";
import type { ResourceType } from "../util/resource-type";

/**
 * 流水线编排层。
 *
 * ## 为什么需要它
 *
 * 抽这层之前，`cli.ts` 里 `capture({...})` 的参数块复制了 2 份、
 * `transpile({...})` 复制了 3 份。这不只是「代码不好看」：
 *
 * 1. **改一处分项就会漏改另一处**。实测已经发生过——`tokens` 开关加进
 *    `transpile` 时，三处调用点里只有两处同步了，`build-mobile` 那条被漏掉，
 *    于是「移动端产物不能令牌化」成了隐性限制。
 * 2. **接 Web/API 时要重写编排**。CLI 是第一个消费者，不是最后一个；
 *    把「采集→直译→比对」的步骤顺序和参数归一化钉在 CLI 里，
 *    下一个消费者就得抄一遍再各自漂移。
 *
 * ## 这层做什么 / 不做什么
 *
 * **做**：参数归一化（CLI flags → 强类型选项）、步骤串联、结果聚合。
 * **不做**：日志输出、进度展示、错误文案。那些属于展示层，
 * 库层决定输出到哪会让 Web 与 CLI 互相牵制（`alerts` 通道就是这个原则的产物）。
 */

/** 一次构建（直译）的输入。与 CLI flags 的区别：这里全是强类型、无 undefined 歧义 */
export interface BuildRequest {
  /** 任务目录，如 `jobs/<id>` */
  jobDir: string;
  /** 样式形态，默认 file */
  css?: "inline" | "file";
  cssDir?: string;
  fileName?: string;
  /** 布局模式，默认 flex */
  layout?: "flex" | "absolute";
  /** 是否令牌化，默认 false */
  tokens?: boolean;
  /**
   * 是否启用 flow 流式渲染（混排文字方案 D），**默认 true**（R23 起）。
   *
   * 翻默认的依据（全 6 站 flow 开 vs 关实测）：零降分、vuejs 内页 +1.0 分且文字 +61.9%、
   * 其余站点持平但有文字增益。判据已收敛到「只处理真正会丢字的多段长文本容器」，
   * 排除了按钮组/导航短文本/渐变特效文字等风险场景。
   */
  flow?: boolean;
  /** 读哪个快照，默认 capture.json */
  snapshot?: string;
  /** 产物目录后缀 */
  outSuffix?: string;
  /*
   * 以下字段原先只存在于 `TranspileOptions`，本层不转发 —— 于是 `runBuild` 的调用方
   * （Web / 将来的 API）**即便传了也会被静默丢弃**（R48 实测确认）。
   * 不是当前缺陷（CLI 不用它们），但属「契约缺字段 → 静默丢参数」的隐患，补齐。
   */
  /** 是否把素材复制进产物（默认 true） */
  selfContained?: boolean;
  /** 路由 → 文件名覆盖规则 */
  rules?: Record<string, string>;
  /** 令牌替换的域（默认仅 spacing） */
  tokenDomains?: Array<"spacing" | "fontSize" | "radius" | "shadow">;
}

/** 一次采集的输入 */
export interface CaptureRequest {
  url: string;
  outRoot?: string;
  jobId?: string;
  channel?: string;
  viewport?: { width: number; height: number };
  mobileViewport?: { width: number; height: number };
  settleMs?: number;
  navTimeoutMs?: number;
  /** 仅授权本地试用允许环回入口与素材 */
  allowLoopback?: boolean;
  /** 第 143 轮：协作取消信号（重建路线采集；关键边界检查，单次 goto / 截图内部不会瞬间中断） */
  signal?: AbortSignal;
}

/**
 * 把构建请求归一化成 `transpile` 的选项。
 *
 * 单独抽出来的价值：三处调用点（build / build-mobile / all）的差异**全部**
 * 收敛到这个函数里的 2 个字段（snapshot / outSuffix），
 * 其余参数只有一份默认值来源。
 */
export function toTranspileOptions(req: BuildRequest): TranspileOptions {
  return {
    css: req.css ?? "file",
    ...(req.cssDir === undefined ? {} : { cssDir: req.cssDir }),
    ...(req.fileName === undefined ? {} : { fileName: req.fileName }),
    ...(req.snapshot === undefined ? {} : { snapshot: req.snapshot }),
    ...(req.outSuffix === undefined ? {} : { outSuffix: req.outSuffix }),
    layout: req.layout ?? "flex",
    tokens: req.tokens ?? false,
    flow: req.flow ?? true,
    ...(req.selfContained === undefined ? {} : { selfContained: req.selfContained }),
    ...(req.rules === undefined ? {} : { rules: req.rules }),
    ...(req.tokenDomains === undefined ? {} : { tokenDomains: req.tokenDomains }),
  };
}

/** 执行一次直译。薄封装，保留类型与告警透传 */
export async function runBuild(req: BuildRequest): Promise<TranspileResult> {
  return transpile(req.jobDir, toTranspileOptions(req));
}

/** 执行一次采集 */
export async function runCapture(req: CaptureRequest): Promise<CaptureOutput> {
  return capture({
    url: req.url,
    ...(req.outRoot === undefined ? {} : { outRoot: req.outRoot }),
    ...(req.jobId === undefined ? {} : { jobId: req.jobId }),
    ...(req.channel === undefined ? {} : { channel: req.channel }),
    ...(req.viewport === undefined ? {} : { viewport: req.viewport }),
    ...(req.mobileViewport === undefined ? {} : { mobileViewport: req.mobileViewport }),
    ...(req.settleMs === undefined ? {} : { settleMs: req.settleMs }),
    ...(req.navTimeoutMs === undefined ? {} : { navTimeoutMs: req.navTimeoutMs }),
    ...(req.allowLoopback === undefined ? {} : { allowLoopback: req.allowLoopback }),
    ...(req.signal === undefined ? {} : { signal: req.signal }),
  });
}

/** 镜像归档（archive）的输入 */
export interface ArchiveRequest {
  url: string;
  outRoot?: string;
  /** 预分配的任务 id（Web 端需要与内存任务表一致） */
  jobId?: string;
  channel?: string;
  viewport?: { width: number; height: number };
  settleMs?: number;
  assetLimit?: number;
  /** 第 141 轮：按资源类型独立配额（如 `{ image: 20, font: 4 }`；未列出的类型不限） */
  maxAssetsByType?: Partial<Record<ResourceType, number>>;
  /** 第 124 轮：归档资源总字节预算（CSS+资源写盘总大小） */
  maxTotalBytes?: number;
  /** 第 133 轮：整站归档总字节预算（覆盖截图/内容快照/页面 HTML/资源） */
  maxArchiveBytes?: number;
  /** 同域多页抓取上限（默认 1 = 只抓入口页；第 103 轮） */
  maxPages?: number;
  /** 第 121 轮：include/exclude 路径正则、最大深度、sitemap 候选、取消信号 */
  includePaths?: string[];
  excludePaths?: string[];
  maxDepth?: number;
  useSitemap?: boolean;
  /** 第 122 轮：多页去重/导航本地化区分 query 参数 */
  keepQuery?: boolean;
  /** 第 130 轮：keepQuery 下忽略的 query 参数模式（精确名或末尾 `*` 通配） */
  ignoreQueryParams?: string[];
  signal?: AbortSignal;
  /** 仅授权本地试用允许环回入口与素材 */
  allowLoopback?: boolean;
  onProgress?: (msg: string) => void;
}

/**
 * 执行一次镜像归档（原站渲染后 DOM + 资源原样存档）。
 *
 * 与 runBuild 并列的「镜像影分身」主路线（第 102 轮）：
 * 不重建、不蒸馏，保留原站 HTML/CSS/JS 与资源目录结构，
 * 适合「一个 URL 拿下来就能用」的诉求；重建路线退为「可编辑」备选。
 */
export async function runArchive(req: ArchiveRequest): Promise<ArchiveResult> {
  return archive({
    url: req.url,
    ...(req.outRoot === undefined ? {} : { outRoot: req.outRoot }),
    ...(req.jobId === undefined ? {} : { jobId: req.jobId }),
    ...(req.channel === undefined ? {} : { channel: req.channel }),
    ...(req.viewport === undefined ? {} : { viewport: req.viewport }),
    ...(req.settleMs === undefined ? {} : { settleMs: req.settleMs }),
    ...(req.assetLimit === undefined ? {} : { assetLimit: req.assetLimit }),
    ...(req.maxAssetsByType === undefined ? {} : { maxAssetsByType: req.maxAssetsByType }),
    ...(req.maxTotalBytes === undefined ? {} : { maxTotalBytes: req.maxTotalBytes }),
    ...(req.maxArchiveBytes === undefined ? {} : { maxArchiveBytes: req.maxArchiveBytes }),
    ...(req.maxPages === undefined ? {} : { maxPages: req.maxPages }),
    ...(req.includePaths === undefined ? {} : { includePaths: req.includePaths }),
    ...(req.excludePaths === undefined ? {} : { excludePaths: req.excludePaths }),
    ...(req.maxDepth === undefined ? {} : { maxDepth: req.maxDepth }),
    ...(req.useSitemap === undefined ? {} : { useSitemap: req.useSitemap }),
    ...(req.keepQuery === undefined ? {} : { keepQuery: req.keepQuery }),
    ...(req.ignoreQueryParams === undefined ? {} : { ignoreQueryParams: req.ignoreQueryParams }),
    ...(req.signal === undefined ? {} : { signal: req.signal }),
    ...(req.allowLoopback === undefined ? {} : { allowLoopback: req.allowLoopback }),
    ...(req.onProgress === undefined ? {} : { onProgress: req.onProgress }),
  });
}

export interface FullRunResult {
  captured: CaptureOutput;
  built: TranspileResult;
  verified: VerifyResult;
  /** 两步的告警合并，调用方只需看一份 */
  alerts: readonly Alert[];
}

/**
 * 一条龙：采集 → 直译 → 像素比对。
 *
 * 步骤顺序有硬约束：**必须先采集再直译**（直译读 capture.json），
 * **必须直译完再比对**（compare 读产物）。这三步在 CLI 里原本是散在
 * `all` 命令的分支里的，抽到这里后顺序只有一处定义。
 */
export async function runAll(
  req: CaptureRequest & Omit<BuildRequest, "jobDir">,
  compareOptions: { channel?: string; outDirName?: string } = {},
): Promise<FullRunResult> {
  const captured = await runCapture(req);
  const built = await runBuild({ ...req, jobDir: captured.dir });
  const verified = await verifyJob(captured.dir, {
    ...(compareOptions.channel === undefined ? {} : { channel: compareOptions.channel }),
    ...(compareOptions.outDirName === undefined ? {} : { outDirName: compareOptions.outDirName }),
    // ⛔ 默认开同侧确定性自检（determinism.md §0 的硬前提，R67）。
    // 理由：分数若不可复现，它就是一个带小数点的随机数。此前只有 scripts/e2e.ts
    // 与测试开了它，`kage all` 主路径没开 —— 于是用户拿到 98.8 分，无从知道它稳不稳。
    // 代价：多一次渲染（约 1-2s）。这是**必须付**的，不是可选项。
    determinismCheck: true,
  });
  return {
    captured,
    built,
    verified,
    alerts: [...captured.alerts, ...built.alerts],
  };
}

/** 解析任务目录并返回绝对路径，供需要直接读文件的命令（tokens）复用 */
export function jobCapturePath(jobDir: string, snapshot = "capture.json"): string {
  return path.join(jobDir, snapshot);
}

/**
 * 移动端的构建请求：与桌面只差 snapshot + outSuffix。
 *
 * 显式列出这两个差异（而不是让调用方各写一遍完整参数块），
 * 是为了让「移动端到底和桌面有什么不同」这个问题有唯一答案。
 */
export function mobileBuildRequest(jobDir: string, base: Omit<BuildRequest, "jobDir" | "snapshot" | "outSuffix"> = {}): BuildRequest {
  return { ...base, jobDir, snapshot: "capture-mobile.json", outSuffix: "-mobile" };
}
