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
  runAll,
  toTranspileOptions,
  mobileBuildRequest,
  type BuildRequest,
  type CaptureRequest,
  type FullRunResult,
} from "./pipeline";
export { checkAssetUrl } from "./util/urlguard";
export { isSafeCssDecl, sanitizeDecls } from "./util/cssguard";

export { planRegions, nodesInRegion, REGION_WEIGHTS, type Region, type RegionKind } from "./verify/regions";
export { computeScore, gradeOf, weightedVisualSimilarity, SCORE_WEIGHTS, type ScoreBreakdown, type ScoreGrade } from "./verify/score";
export { compareToIR, organizationScore, statsFromNodes, statsFromTags, type StructureStats, type StructureBreakdown } from "./verify/structure";
export { findHotspots, countUnrecoverable, type VerifyReport, type RegionReport, type Hotspot, type IssueCounts } from "./verify/report";
