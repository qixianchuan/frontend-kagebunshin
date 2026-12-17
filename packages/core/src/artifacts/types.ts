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
}

/** 镜像模式的归档统计（给界面展示用） */
export interface ArchiveSummary {
  htmlRel: string;
  /** 本次抓到的页面数（第 103 轮：同域多页） */
  pages: number;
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
  note: string;
}

/** 镜像画面校验的单页明细（第 108 轮；顶层仍描述入口页以兼容旧 UI） */
export interface MirrorPageReport {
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
  images: number;
  brokenImages: number;
  fontErrors: number;
  localFailedRequests: number;
  localFailedUrls: string[];
  failures: string[];
  mirrorShotRel: string | null;
  diffRel: string | null;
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
  assets: Array<{ status: string }>;
  rewrite: ArchiveRewriteSummary;
  warnings: string[];
  mirror: MirrorVerifyReport | null;
  summary: ArchiveGateSummary;
}