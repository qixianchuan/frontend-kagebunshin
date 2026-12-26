/**
 * 镜像归档产物的持久化契约（第 109 轮）。
 *
 * ## 为什么单独成层
 *
 * `archive.meta.json` 与 `mirror/mirror-report.json` 是 core 写、Web 恢复读、
 * CLI/前端展示的三方契约。第 108 轮加逐页校验时，writer（archive.ts /
 * mirror-verify.ts）、Web 恢复解析（server.ts）、界面摘要（job-state.ts）三处
 * 各写了一遍字段，靠人工同步——下一次加字段还会漏。
 *
 * 这里只定义纯类型：不依赖 fs、不依赖 Web。core 的写入/读取与 Web 的状态模型
 * 都从这里取类型，字段漂移会让 typecheck 直接报错，而不是运行时静默丢字段。
 */

/** 内容完整性门禁摘要（镜像来自资源/引用统计 + 画面校验；重建来自 report.contentGate） */
export interface IntegrityGate {
  pass: boolean;
  failures: string[];
}

/** 第 120 轮：镜像内容一致性摘要（文字/DOM 统计，原站快照 vs 本地镜像） */
export interface MirrorContentStats {
  elements: number;
  images: number;
  links: number;
  shadowRoots: number;
}

export interface MirrorContentReport {
  verified: boolean;
  /** 0~100：归一化可见文字的字符二元组 Dice 相似度 */
  textSimilarity: number;
  threshold: number;
  originalTextLength: number;
  mirrorTextLength: number;
  original: MirrorContentStats;
  mirror: MirrorContentStats;
  /** 原站有、镜像缺失的文字片段（最多 5 条，供排障） */
  missingSamples: string[];
}

/** 第 120 轮：离线依赖审计（归档后仍保留远程 URL 的未本地化引用） */
export interface MirrorRemoteDepsReport {
  count: number;
  urls: string[];
}

/** 第 120 轮：单个页面的一个视口校验结果（extraViewports 的元素形状） */
export interface MirrorViewportReport {
  width: number;
  pass: boolean;
  verified: boolean;
  original: { width: number; height: number };
  mirror: { width: number; height: number };
  diffPixels: number;
  totalPixels: number;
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

/** 镜像模式给界面展示的画面校验摘要（第 107 轮起；旧任务可能没有） */
export interface ArchiveMirrorSummary {
  verified: boolean;
  pass: boolean;
  pixelSimilarity: number;
  images: number;
  brokenImages: number;
  fontErrors: number;
  localFailedRequests: number;
  localFailedUrls: string[];
  failures: string[];
  mirrorShotRel: string | null;
  diffRel: string | null;
  /** 第 108 轮：逐页画面校验通过数 / 校验页数（旧任务或单页旧报告可能没有） */
  pagesChecked?: number;
  pagesPassed?: number;
  /** 第 120 轮：入口页文字内容相似度 / 内容阈值 / 未本地化远程依赖数 / 逐视口校验数 */
  contentSimilarity?: number;
  contentThreshold?: number;
  remoteDeps?: number;
  viewportsChecked?: number;
  viewportsPassed?: number;
}

/** 镜像模式的归档统计（给界面展示用） */
export interface ArchiveSummary {
  htmlRel: string;
  /** 本次抓到的页面数（第 103 轮：同域多页） */
  pages: number;
  /** 已声明校验但证据缺失或未完成校验的页面。 */
  unverifiedPages?: string[];
  assetsOk: number;
  assetsFail: number;
  assetsSkipped: number;
  totalRefs: number;
  failedDownload: number;
  anchors: number;
  anchorsLocalized: number;
  anchorsToOrigin: number;
  /** 第 107 轮：原站 vs 本地镜像的像素/内容校验（旧任务可能没有） */
  mirror?: ArchiveMirrorSummary;
  /** 第 135 轮：设置整站总字节预算时的摘要（Web 工作台直接展示；旧任务/未设置时无此字段） */
  byteBudget?: ArchiveByteBudgetSummary;
  warnings: string[];
}

/** 门禁 + 摘要：Web 任务、CLI 与恢复共用同一份聚合结果 */
export interface ArchiveGateSummary {
  gate: IntegrityGate;
  archive: ArchiveSummary;
}

export type ArchiveAssetStatus = "ok" | "fail" | "skipped";

/** 写入 archive.meta.json 的资源条目（不含 bytes，控制元数据体积） */
export interface ArchiveMetaAsset {
  url: string;
  kind: string;
  status: ArchiveAssetStatus;
  localPath?: string;
  error?: string;
}

/** 引用路径重写统计（与 ArchiveResult["rewrite"] 同构） */
export interface ArchiveRewriteSummary {
  htmlRewritten: number;
  htmlKeptRemote: number;
  cssFilesRewritten: number;
  totalRefs: number;
  failedDownload: number;
  anchors: number;
  anchorsLocalized: number;
  anchorsToOrigin: number;
}

/** archive.meta.json 的页面条目 */
export interface ArchiveMetaPage {
  url: string;
  finalUrl: string;
  htmlRel: string;
  title: string;
  httpStatus?: number;
  /** 该页原站截图（相对 jobDir；第 108 轮起子页也有） */
  shot?: string;
  /** 第 120 轮：额外视口原站截图（响应式校验用，主视口仍在 shot） */
  extraShots?: Array<{ width: number; shot: string }>;
  /** 第 120 轮：原站可见文字/DOM 统计快照（相对 jobDir 的 content/*.json） */
  content?: string;
}

/** archive.meta.json 的完整磁盘结构（版本字段暂不加，保持向后兼容） */
export interface ArchiveMetaFile {
  sourceUrl: string;
  finalUrl: string;
  title: string;
  httpStatus?: number;
  capturedAt: string;
  htmlBytes: number;
  entryShot: string | null;
  pageCount: number;
  pages: ArchiveMetaPage[];
  cssLinks: string[];
  inlineStyleCount: number;
  htmlRel: string;
  siteRoot: "site";
  assets: ArchiveMetaAsset[];
  warnings: string[];
  rewrite: ArchiveRewriteSummary;
  /** 第 120 轮：重写后仍未本地化（保留远程 URL）的引用 URL（最多 50 条） */
  remoteDeps?: MirrorRemoteDepsReport;
  /** 第 121 轮：多页发现摘要（旧任务或单页归档可能没有） */
  crawl?: ArchiveCrawlSummary;
  /** 第 133 轮：设置 maxArchiveBytes 时的整站总字节预算摘要（不设置则无此字段） */
  byteBudget?: ArchiveByteBudgetSummary;
  note: string;
}

/** 第 133 轮：整站归档总字节预算摘要（覆盖 shots/ + content/ + site/，不含 archive.meta.json 等报告） */
export interface ArchiveByteBudgetSummary {
  /** 调用方设定的总预算（字节） */
  limit: number;
  /** 实际计入预算的字节数（截图 + 页面 HTML + 内容快照 + 资源；入口页必需字节可能使其超过 limit） */
  usedBytes: number;
  /** 因预算不足跳过的截图张数（主视口/额外视口） */
  skippedShots: number;
  /** 因预算不足停止抓取时未归档的站内子页数（与 crawl.remaining 中因预算停止的部分一致） */
  skippedPages: number;
  /** 因总字节预算被标记为 skipped 的资源数（含 --max-bytes 与整站预算导致的跳过） */
  skippedResources: number;
}

/** 第 121 轮：多页发现/过滤摘要（第 122 轮增 keepQuery） */
export interface ArchiveCrawlSummary {
  /** 最大深度限制；null 表示不限深度 */
  maxDepth: number | null;
  /** 从 sitemap 注入并通过过滤的候选数 */
  sitemapSeeds: number;
  /** 被 include/exclude 规则过滤掉的同源链接数 */
  filterSkipped: number;
  /** 因超过 maxDepth 跳过的链接数 */
  depthSkipped: number;
  /** 达到 maxPages / 整站总字节预算时未能归档的站内链接数（第 136 轮起含预算停止的部分） */
  remaining: number;
  /** 第 122 轮：多页去重/导航本地化是否区分 query 参数 */
  keepQuery?: boolean;
  /** 第 130 轮：keepQuery 下被忽略/排序前丢弃的参数模式（如 ["utm_*"]） */
  ignoredQueryParams?: string[];
}

/** 第 120 轮：单页主视口 + 额外视口校验明细；顶层字段仍描述入口页以兼容旧 UI */
export interface MirrorPageReport {
  /** 合并子视口之前的主视口结论；历史报告可能缺失。 */
  primaryPass?: boolean;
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
  /** 第 120 轮：文字内容一致性校验（旧任务无原站内容快照时省略） */
  content?: MirrorContentReport;
  /** 第 120 轮：额外视口的画面/资源校验（旧任务或未启用时省略） */
  extraViewports?: MirrorViewportReport[];
}

/** mirror/mirror-report.json 的完整结构（version 固定 1） */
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
  contentThreshold?: number;
  images: number;
  brokenImages: number;
  fontErrors: number;
  localFailedRequests: number;
  localFailedUrls: string[];
  failures: string[];
  mirrorShotRel: string | null;
  diffRel: string | null;
  /** 第 120 轮：入口页文字内容一致性（旧报告无此字段） */
  content?: MirrorContentReport;
  /** 第 120 轮：离线依赖审计（旧报告无此字段） */
  remoteDeps?: MirrorRemoteDepsReport;
  /** 第 108 轮：逐页校验明细（第 0 项为入口页；旧报告无此字段） */
  pages?: MirrorPageReport[];
}

/** 从磁盘恢复一个已完成的镜像归档任务时，core 层交出的归一化结果 */
export interface RestoredArchiveArtifact {
  sourceUrl: string;
  htmlRel: string;
  pageCount: number;
  /** meta.capturedAt 原值（缺失/非法时为 undefined，由调用方回退） */
  capturedAt?: string;
  /** archive.meta.json 的 mtime（ISO） */
  updatedAt: string;
  /** 归一化后的元信息（只含 summary 需要的字段；完整 meta 仍可从文件读取） */
  assets: Array<{ status: string; url?: string; error?: string }>;
  rewrite: ArchiveRewriteSummary;
  warnings: string[];
  mirror: MirrorVerifyReport | null;
  summary: ArchiveGateSummary;
}