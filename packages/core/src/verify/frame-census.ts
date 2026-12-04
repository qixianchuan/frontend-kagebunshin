import { PNG } from "pngjs";

/**
 * 帧普查（frame census）—— 断言「这张图里真有东西」。
 *
 * ## 依据（外部方法论 verification-gates §1.3 + readable-source §4.4）
 *
 * 两道门的原话：
 * - `verification-gates §1.3`：**"byte-equal 不证明测的是想测的画面"**
 * - `readable-source §4.4` 把它列为**这一阶段特有的假绿**：
 *   > **拆分把页面拆挂了，而差异报 0.00** —— 两侧都白屏时「一致」成立。
 *   > ⛔ **非空帧前置条件** —— 实测唯一抓住那次失败的东西。
 *
 * ## 本仓的盲区（R71，已实测确认）
 *
 * `verify.ts` 直接调 `pixelmatch`，**没有任何「这张图有没有东西」的检查**。
 * 实测证明：两张 1440×900 全白图 → 差异像素 **0** → 还原度 **100 分（满分）**。
 *
 * 也就是说：**只要产物白屏、且原图也是空白页，本仓会给出满分。**
 * 这不是理论风险 —— 产物白屏是真实会发生的故障（CSS 路径错、资源 404、渲染崩溃）。
 *
 * ## 判据为什么不能用「主色占比」
 *
 * 实测真实产物：
 * - 复杂页：4805 ~ 691451 种颜色，主色占比 39.9% ~ 63.2%
 * - 极简页（白底黑字）：**73 种颜色，主色占比 97.3%**
 *
 * 「97.3% 是一个颜色」听起来像空白页，但它是**正常的白底** —— 文字抗锯齿会产生大量中间色。
 * 所以判据用**颜色种类**：纯色图只有 1 种，真实极简页有 73 种。差距 70 倍，阈值放 8 很安全。
 */

export interface FrameCensus {
  width: number;
  height: number;
  /** 不同 RGB 三元组的数量（忽略 alpha） */
  distinctColors: number;
  /** 占比最高的那个颜色的像素占比（0~1） */
  dominantRatio: number;
  /** 是否判定为「空帧」（几乎没有内容） */
  blank: boolean;
}

/** 判定空白帧的颜色种类阈值。
 *
 * 取 8 的理由：真实最简页面实测 73 种（白底 + 文字抗锯齿），纯色图 1 种。
 * 8 位于两者之间，留足安全余量；同时能挡住「纯色/双色/三色渐变」这类无内容画面。
 */
export const BLANK_COLOR_THRESHOLD = 8;

/** 对一张已解码的 PNG 做普查 */
export function censusPng(png: PNG): FrameCensus {
  const total = png.width * png.height;
  if (total === 0) {
    return { width: png.width, height: png.height, distinctColors: 0, dominantRatio: 0, blank: true };
  }
  const counts = new Map<number, number>();
  let max = 0;
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    // 只取 RGB，忽略 alpha（透明背景在截图里已合成为白/底色）
    const key = (png.data[p]! << 16) | (png.data[p + 1]! << 8) | png.data[p + 2]!;
    const c = (counts.get(key) ?? 0) + 1;
    counts.set(key, c);
    if (c > max) max = c;
  }
  const distinctColors = counts.size;
  return {
    width: png.width,
    height: png.height,
    distinctColors,
    dominantRatio: max / total,
    blank: distinctColors < BLANK_COLOR_THRESHOLD,
  };
}

export interface BlankFrameVerdict {
  /** 是否构成「空帧」问题（任一侧空白） */
  hasBlank: boolean;
  /** 原图空白 */
  originalBlank: boolean;
  /** 产物空白 */
  renderedBlank: boolean;
  /** 一句话结论 */
  reason: string;
  /** 建议（分别针对原图空 / 产物空 / 两侧都空） */
  advice: string;
  original: FrameCensus;
  rendered: FrameCensus;
}

/**
 * 组合判定：两侧各做一次普查，给出「这个 0 差异能不能信」的结论。
 *
 * 三种情况对应三种完全不同的处置：
 * | 情况 | 含义 | 处置 |
 * |---|---|---|
 * | 产物空、原图不空 | **产物渲染失败**（真 bug）| 修产物，不要看分数 |
 * | 原图空、产物不空 | 采集就失败了（原图本身没内容）| 修采集 |
 * | 两侧都空 | **0 差异是假绿** | 不能给分 |
 */
export function judgeBlankFrames(original: FrameCensus, rendered: FrameCensus): BlankFrameVerdict {
  const oBlank = original.blank;
  const rBlank = rendered.blank;
  const hasBlank = oBlank || rBlank;

  let reason: string;
  let advice: string;
  if (rBlank && !oBlank) {
    reason = `产物渲染图几乎是空的（只有 ${rendered.distinctColors} 种颜色），而原图有 ${original.distinctColors} 种 —— 产物白屏/渲染失败`;
    advice = "这是产物侧的故障（CSS 路径、资源 404、渲染崩溃）。此时任何相似度分数都不可信，先定位产物为什么没渲染出内容";
  } else if (oBlank && !rBlank) {
    reason = `原图几乎是空的（只有 ${original.distinctColors} 种颜色），而产物有 ${rendered.distinctColors} 种 —— 采集侧没拿到内容`;
    advice = "原图本身就没内容（可能采集时页面未加载完，或目标是空白页）。重采并核对截图";
  } else if (oBlank && rBlank) {
    reason = `两侧都是空帧（原图 ${original.distinctColors} 种 / 产物 ${rendered.distinctColors} 种颜色）—— 0 差异是假绿，不能作为通过依据`;
    advice = "两侧都没渲染出内容时，「差异 0」在数学上成立但毫无意义。必须人工核对截图";
  } else {
    reason = `两侧都有内容（原图 ${original.distinctColors} 种颜色 / 产物 ${rendered.distinctColors} 种）`;
    advice = "";
  }

  return { hasBlank, originalBlank: oBlank, renderedBlank: rBlank, reason, advice, original, rendered };
}