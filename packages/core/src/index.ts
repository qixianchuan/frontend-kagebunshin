export { capture, type CaptureOptions, type CaptureOutput } from "./capture/capture";
export { downloadAssets } from "./capture/assets";
export { EXTRACT_SCRIPT } from "./capture/script";
export { transpile, type TranspileOptions, type TranspileResult } from "./codegen/transpile";
export { prunePaintless, isPaintless, type PruneOptions, type PruneResult } from "./codegen/prune";
export {
  planLayout,
  buildChildIndex,
  containerDeclCost,
  type FlexDir,
  type Rect,
  type RejectReason,
  type FlexPlan,
  type FlexReject,
  type LayoutStats,
  type LayoutPlan,
  type LayoutOptions,
} from "./codegen/layout";
export { verifyJob, type VerifyResult } from "./verify/verify";
export * from "./ir/schema";
export { makeJobId, shortHash, sha1 } from "./util/hash";

export { extractDesignSystem, type DesignSystem, type ExtractOptions } from "./distill/tokens";
export { parseColor, rgbToOklch, deltaE, generateScale } from "./distill/color";

export {
  runBuild,
  runCapture,
  runArchive,
  runAll,
  toTranspileOptions,
  mobileBuildRequest,
  type BuildRequest,
  type CaptureRequest,
  type ArchiveRequest,
  type FullRunResult,
} from "./pipeline";
export { archive, type ArchiveOptions, type ArchiveResult } from "./capture/archive";
export { verifyMirror } from "./verify/mirror-verify";
export { diffArchives, htmlChangePreview } from "./verify/archive-diff";
export type {
  ArchiveDiffReport,
  ArchiveDiffPage,
  ArchiveDiffOptions,
  ArchiveVisualDiff,
  ArchiveEntryVisualDiff,
  ArchiveExtraViewportVisual,
  ArchiveHtmlChangePreview,
} from "./verify/archive-diff";
export { preflight, detectChallenge, type PreflightResult, type PreflightBlock } from "./capture/preflight";
export { discoverSitemapUrls, parseSitemapXml, looksLikeHtmlPageUrl } from "./capture/sitemap";
export { abortError, throwIfAborted, isAbortError } from "./util/abort";
export {
  normalizeQuerySearch,
  canonicalUrlWithNormalizedQuery,
  normalizeQueryParamPatterns,
  isIgnoredQueryParam,
  pageIdentityKey,
} from "./util/query";
export {
  RESOURCE_TYPES,
  classifyResourceType,
  normalizeMaxAssetsByType,
  type ResourceType,
} from "./util/resource-type";
export { summarizeArchive } from "./artifacts/summary";
export {
  ARCHIVE_META_FILE,
  MIRROR_REPORT_REL,
  parseMirrorReport,
  readArchiveArtifact,
  writeArchiveMeta,
  writeMirrorReport,
} from "./artifacts/store";
export * from "./artifacts/types";
export { checkAssetUrl } from "./util/urlguard";
export { checkCaptureUrl, type UrlCheckResult } from "./util/url";
export { strictRelPath, isInsideDir } from "./util/pathsafe";
export { contentTypeFor } from "./util/mime";
export { isSafeCssDecl, sanitizeDecls } from "./util/cssguard";

export { planRegions, nodesInRegion, REGION_WEIGHTS, type Region, type RegionKind } from "./verify/regions";
export { computeScore, gradeOf, weightedVisualSimilarity, SCORE_WEIGHTS, type ScoreBreakdown, type ScoreGrade } from "./verify/score";
export { compareToIR, organizationScore, statsFromNodes, statsFromTags, type StructureStats, type StructureBreakdown } from "./verify/structure";
export { findHotspots, countUnrecoverable, type VerifyReport, type RegionReport, type Hotspot, type IssueCounts } from "./verify/report";
