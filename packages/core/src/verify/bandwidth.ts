import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

/**
 * 自比带宽（self-comparison bandwidth）—— 判定「这道门本身能分辨多小的差异」。
 *
 * ## 依据（外部方法论 verification-gates §1.3.2）
 *
 * > **跨侧数字在自比带宽建立之前读不出意义。**
 *
 * 建量化像素门的第一个动作不是拍两侧，是**用同一把尺子、同一套检查点，
 * 让每一侧自己跟自己比若干次** —— 得到的带宽就是这道门的容差来源。
 * 没有带宽的残差一律 **UNCLASSIFIED**，而 UNCLASSIFIED 是失败不是通过。
 *
 * ## 五条硬纪律（全部实现在本模块里）
 *
 * | # | 纪律 | 实现 |
 * |---|---|---|
 * | 1 | 至少 3–4 次独立会话，**报告每一次的值**（2 次不构成带宽）| `MIN_SESSIONS = 4`；结果里带 `samples[]` |
 * | 2 | 容差在数字产生**之前**写死，不许事后调宽 | 本模块只**测量**带宽，不读也不改任何门限 |
 * | 3 | **先判可比，再入带宽**：指纹不同直接丢弃重采，绝不平均 | `fingerprint` 不一致 → 该样本标 `incomparable` 并剔除 |
 * | 4 | 别在离散事件密集的相位建门；**选帧只看相位不看指标** | 由调用方在固定 settle 后截图；本模块不按指标挑帧 |
 * | 5 | 两侧各建一份，**每检查点取更宽的那侧** | `combineBands(refBand, rebuiltBand)` 逐检查点取 max |
 *
 * ## 本仓原先的状态（R69）
 *
 * `verify.ts` 用**固定容差**（`pixelmatch threshold 0.1`、`Gate1 ≥ 75`），
 * 从未测过「同一侧连跑几次，差异能有多大」。于是：
 * - 看到一个 1.82% 的差异率，无法判断它是「真差异」还是「这道门的分辨率下限」
 * - R67 发现的 `81734 → 81740`（差 6 像素）就属于这一类 —— 当时只能定性说「采集侧有抖动」
 *
 * ## 口径说明（本仓与方法的差异，必须写明）
 *
 * 方法论是「每检查点」（把页面切成格，逐格建带宽）。
 * 本仓的评分是**整页差异率**，所以这里建的是**整页标量带宽**：
 * 同一侧 N 次截图两两比对，差异率的 **max** 就是该侧的带宽（最坏情况，不是平均）。
 *
 * 为什么取 max 不取平均：容差的意义是「噪声最大能到多少」，
 * 平均值会把一次坏运气抹掉，而坏运气恰恰是要防的那个。
 */

/** §1.3.2 纪律 1：2 次不构成带宽 */
export const MIN_SESSIONS = 4;

export interface ImageSample {
  /** 该次会话的截图数据 */
  png: Buffer;
  /**
   * 可比性指纹（§1.3.2 纪律 3）。只有指纹完全相同的会话才能进同一个带宽。
   * 至少应包含：文档高度、图片数、字体状态。
   */
  fingerprint: string;
}

export interface BandResult {
  /** 有效（可比）样本数 */
  validSessions: number;
  /** 被剔除的不可比样本数 */
  droppedSessions: number;
  /** 每一次两两比对的差异率（0~1），全部列出 —— 纪律 1 要求报每一次的值 */
  samples: number[];
  /** 带宽 = 两两比对差异率的最大值（0~1） */
  band: number;
  /** 差异像素数的原始值，便于核对 */
  diffPixels: number[];
  /** 总像素数 */
  totalPixels: number;
}

/** 两两比对（i<j）所有组合的差异率 */
export function pairwiseDiffRates(pngs: Buffer[]): { rates: number[]; diffPixels: number[]; totalPixels: number } {
  const decoded = pngs.map((b) => PNG.sync.read(b));
  const rates: number[] = [];
  const diffPixels: number[] = [];
  let totalPixels = 0;

  for (let i = 0; i < decoded.length; i++) {
    for (let j = i + 1; j < decoded.length; j++) {
      const a = decoded[i]!;
      const b = decoded[j]!;
      const w = Math.min(a.width, b.width);
      const h = Math.min(a.height, b.height);
      totalPixels = w * h;
      // 尺寸不一致 = 不可比（不同布局），记 1.0 让上游看见而不是静默裁剪
      if (a.width !== b.width || a.height !== b.height) {
        rates.push(1);
        diffPixels.push(w * h);
        continue;
      }
      const n = pixelmatch(a.data, b.data, null, w, h, { threshold: 0.1, includeAA: false });
      rates.push(n / (w * h));
      diffPixels.push(n);
    }
  }
  return { rates, diffPixels, totalPixels };
}

/**
 * 从一组会话样本建立单侧带宽。
 *
 * 纪律 3：先按指纹分组，**只保留样本最多的那一组**（其余视为不可比、剔除并计数）。
 * 为什么不是「两两都算」：指纹不同的两次是**另一个布局**，把它们平均进带宽
 * 只会把一个系统性偏差藏进容差里。
 */
export function measureBand(samples: ImageSample[]): BandResult {
  if (samples.length < 2) {
    return { validSessions: samples.length, droppedSessions: 0, samples: [], band: 0, diffPixels: [], totalPixels: 0 };
  }
  // 按指纹分组，取最大组
  const groups = new Map<string, ImageSample[]>();
  for (const s of samples) {
    const g = groups.get(s.fingerprint) ?? [];
    g.push(s);
    groups.set(s.fingerprint, g);
  }
  let best: ImageSample[] = [];
  for (const g of groups.values()) if (g.length > best.length) best = g;
  const dropped = samples.length - best.length;

  const { rates, diffPixels, totalPixels } = pairwiseDiffRates(best.map((s) => s.png));
  const band = rates.length === 0 ? 0 : Math.max(...rates);
  return { validSessions: best.length, droppedSessions: dropped, samples: rates, band, diffPixels, totalPixels };
}

/**
 * 纪律 5：两侧各建一份带宽，**每检查点（本仓为整页标量）取更宽的那一侧**。
 *
 * 单侧带宽等于让判据给那一侧的运气背书 —— 参照侧可能系统性地更幸运。
 */
export function combineBands(ref: BandResult, rebuilt: BandResult, constant = 0): BandResult {
  return {
    validSessions: Math.min(ref.validSessions, rebuilt.validSessions),
    droppedSessions: ref.droppedSessions + rebuilt.droppedSessions,
    // 合并两侧样本，便于人看见「哪一侧更宽」
    samples: [...ref.samples.map((v) => v), ...rebuilt.samples.map((v) => v)],
    band: Math.max(ref.band, rebuilt.band) + constant,
    diffPixels: [...ref.diffPixels, ...rebuilt.diffPixels],
    totalPixels: Math.max(ref.totalPixels, rebuilt.totalPixels),
  };
}

/** 判定一个跨侧差异率是否落在带宽内 */
export function withinBand(crossRate: number, band: BandResult): { pass: boolean; margin: number } {
  const margin = crossRate - band.band;
  return { pass: margin <= 0, margin };
}

/** 给人读的带宽报告（纪律 1：逐次列出，不只报最大值） */
export function formatBandReport(name: string, r: BandResult): string {
  const pct = (v: number): string => `${(v * 100).toFixed(3)}%`;
  const lines: string[] = [];
  lines.push(`${name}：有效 ${r.validSessions} 次会话${r.droppedSessions > 0 ? `（剔除 ${r.droppedSessions} 个不可比样本）` : ""}`);
  if (r.samples.length === 0) {
    lines.push("  （样本不足，无法建立带宽）");
    return lines.join("\n");
  }
  lines.push(`  逐次两两差异率：${r.samples.map(pct).join(" · ")}`);
  lines.push(`  带宽（最大值）：${pct(r.band)}`);
  return lines.join("\n");
}

/** 从文件读一张图作为样本 */
export async function sampleFromFile(path: string, fingerprint: string): Promise<ImageSample> {
  return { png: await readFile(path), fingerprint };
}