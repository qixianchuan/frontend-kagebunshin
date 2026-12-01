/**
 * 还原度评分。
 *
 * ## 与 `verify.ts` 里 `score` 字段的关系
 *
 * `VerifyResult.score = (1 - diffRatio) * 100` —— 这是**整页像素口径**，
 * 6 站基线、A/B 闸门、e2e 全都依赖它，语义不能动。
 *
 * 这里的 `computeScore` 是**新的分项加权口径**，产出 `breakdown.total`，
 * 与旧 score 并存。两者不一致是预期的：旧的是「整页有多少像素不对」，
 * 新的是「按权重算，这套分身值多少分」。报告里两个都给，便于对照。
 *
 * ## 权重为什么要重新归一化
 *
 * `docs/01 §7.7` 写的 40/30/20/10 是**四项都具备**时的权重。
 * MVP 只有视觉（+ 结构），若直接按 40% 算，满分只有 40 分，看起来像全线不及格。
 *
 * 所以：`total = Σ(w_i × s_i) / Σ(w_i)`，只对**有值**的分项求和。
 * 这样「只有视觉分」时 total = visual × 100，语义正确。
 *
 * ## 为什么 MVP 不做 SSIM
 *
 * `docs/01` 的公式写「1 - diffRatio，含 SSIM 修正」，但 `docs/04` line 171
 * 明确把 SSIM 排除在 MVP 外。我同意后者，理由是场景：
 * 我们的核心失败模式是**文字与字体**（实测差异散布在 68/77 个横带），
 * 而 SSIM 对「结构相同、文字变了」会给出虚高的相似度——恰好掩盖主要缺陷。
 * pixelmatch 的 diffRatio 在这个场景更诚实。SSIM 留到 M1。
 */

export interface ScoreBreakdown {
  /** 视觉相似度 0~1 */
  visual: number;
  /** 结构相似度 0~1；null 表示本轮未计算 */
  structure: number | null;
  /** 交互覆盖度 0~1；MVP 恒 null（未探测交互） */
  interaction: number | null;
  /** 代码质量 0~1；MVP 恒 null（未做静态检查） */
  codeQuality: number | null;
}

/** 各项权重。与 docs/01 §7.7 一致 */
export const SCORE_WEIGHTS = {
  visual: 0.4,
  structure: 0.3,
  interaction: 0.2,
  codeQuality: 0.1,
} as const;

export type ScoreGrade = "优秀" | "可用" | "需修" | "失败";

/**
 * 计算总分。只对有值的分项求和并归一化权重。
 *
 * 边界：全部分项为 null 或权重和为 0 时返回 0（而不是 NaN）。
 */
export function computeScore(b: ScoreBreakdown): number {
  const items: Array<[number, number | null]> = [
    [SCORE_WEIGHTS.visual, b.visual],
    [SCORE_WEIGHTS.structure, b.structure],
    [SCORE_WEIGHTS.interaction, b.interaction],
    [SCORE_WEIGHTS.codeQuality, b.codeQuality],
  ];

  let weighted = 0;
  let weightSum = 0;
  for (const [w, s] of items) {
    if (s === null) continue;
    // 分项值越界时夹到 [0,1]，避免上游算错导致总分超出 0~100
    const clamped = Math.min(1, Math.max(0, s));
    weighted += w * clamped;
    weightSum += w;
  }
  if (weightSum === 0) return 0;
  return Math.round((weighted / weightSum) * 1000) / 10;
}

/** 分级：≥90 优秀 / 80~89 可用 / 70~79 需修 / <70 失败（docs/01 §7.7） */
export function gradeOf(total: number): ScoreGrade {
  if (total >= 90) return "优秀";
  if (total >= 80) return "可用";
  if (total >= 70) return "需修";
  return "失败";
}

/**
 * 分区域加权后的视觉相似度。
 *
 * 公式：`1 - Σ(w_i × ratio_i × area_i) / Σ(w_i × area_i)`
 *
 * 注意 **面积加权**：只按 `w_i` 平均会让 100px 高的页头与 3000px 高的主体
 * 等价，页头差一点点就把整页分数拉下来。乘上区域高度才是「像素级权重」。
 *
 * 区域为空（总面积 0）时返回 1（没有可比像素，视为无差异，不惩罚）。
 */
/**
 * 分区域加权视觉相似度。
 *
 * ## `ratio` 与 `judgeable` 的关系（重要）
 *
 * `ratio` 是该区域的**原始差异率**（含不可还原部分）。
 * `judgeable` 是该区域里「可判定像素」占区域面积的比例（1 = 全部可判定）。
 *
 * 计算时用 `ratio × judgeable` 作为加权分子、`judgeable` 作为加权分母——
 * 等价于「只在可判定像素上算差异率」。
 *
 * ## 为什么必须这样做（实测证据）
 *
 * vuejs 页头有一条跨域广告横幅（iframe）。实测同一站点同一 URL 连续两次采集：
 * - 广告**未投放**时原图横幅区纯白（亮度 255）→ 页头差异 **2.01%**
 * - 广告**已投放**时原图横幅区深黑（亮度 32.3，88.3% 深色像素）→ 页头差异 **47.28%**
 *
 * 而那条 iframe 内部是 Mustache 模板（`{{#if display.sticky}}`），靠 JS 运行时
 * 渲染，在 file:// 或本地 http 下**永远空白**（实测 body 13KB 但 innerText 为空）。
 *
 * 也就是说：**这一块像素我们无论如何都还原不了，但它会把整页分从 98.4 拉到 94.4。**
 * 分数随广告投放状态随机跳变，这不是评分，是抛硬币。
 *
 * 所以把不可还原区域从分母里剔除，但**如实报告它占多少面积**——
 * 不隐藏，只是不让「注定做不到的事」污染「做到了多少」的度量。
 */
export function weightedVisualSimilarity(
  regions: Array<{ ratio: number; weight: number; rect: { w: number; h: number }; judgeable?: number }>,
): number {
  let weightedRatio = 0;
  let weightSum = 0;
  for (const r of regions) {
    const area = Math.max(0, r.rect.w * r.rect.h);
    // judgeable 缺省为 1（全部可判定），保持对既有调用方的兼容
    const judgeable = Math.min(1, Math.max(0, r.judgeable ?? 1));
    const w = r.weight * area * judgeable;
    if (w === 0) continue;
    weightedRatio += w * Math.min(1, Math.max(0, r.ratio));
    weightSum += w;
  }
  if (weightSum === 0) return 1;
  return Math.min(1, Math.max(0, 1 - weightedRatio / weightSum));
}
