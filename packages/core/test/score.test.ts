import { describe, expect, it } from "vitest";
import {
  SCORE_WEIGHTS,
  computeScore,
  gradeOf,
  weightedVisualSimilarity,
} from "../src/verify/score";

describe("computeScore · 权重归一化", () => {
  it("只有视觉分时，总分 = 视觉 × 100（不能是 40）", () => {
    // 这是本轮最关键的一条：若直接按 40% 权重算，满分只有 40，全线不及格
    expect(computeScore({ visual: 0.95, structure: null, interaction: null, codeQuality: null })).toBe(95);
    expect(computeScore({ visual: 1, structure: null, interaction: null, codeQuality: null })).toBe(100);
  });

  it("视觉 + 结构时按 40:30 归一化成 57:43", () => {
    // 0.4×1 + 0.3×0 = 0.4，权重和 0.7，40/70 = 57.1
    expect(computeScore({ visual: 1, structure: 0, interaction: null, codeQuality: null })).toBe(57.1);
    // 0.4×0 + 0.3×1 = 0.3，30/70 = 42.9
    expect(computeScore({ visual: 0, structure: 1, interaction: null, codeQuality: null })).toBe(42.9);
  });

  it("四项齐全时退回 docs/01 的 40/30/20/10", () => {
    expect(computeScore({ visual: 1, structure: 1, interaction: 1, codeQuality: 1 })).toBe(100);
    expect(computeScore({ visual: 0, structure: 0, interaction: 0, codeQuality: 0 })).toBe(0);
    // 只有视觉满分：0.4/1.0 = 40
    expect(computeScore({ visual: 1, structure: 0, interaction: 0, codeQuality: 0 })).toBe(40);
  });

  it("全部为 null 返回 0 而不是 NaN", () => {
    const r = computeScore({ visual: 0, structure: null, interaction: null, codeQuality: null });
    expect(Number.isNaN(r)).toBe(false);
    const allNull = computeScore({
      visual: null as unknown as number,
      structure: null,
      interaction: null,
      codeQuality: null,
    });
    expect(allNull).toBe(0);
  });

  it("越界值被夹到 [0,1]，总分不超出 0~100", () => {
    expect(computeScore({ visual: 5, structure: null, interaction: null, codeQuality: null })).toBe(100);
    expect(computeScore({ visual: -1, structure: null, interaction: null, codeQuality: null })).toBe(0);
  });

  it("权重常量与 docs/01 §7.7 一致", () => {
    expect(SCORE_WEIGHTS).toEqual({ visual: 0.4, structure: 0.3, interaction: 0.2, codeQuality: 0.1 });
  });
});

describe("gradeOf", () => {
  it("按 docs/01 §7.7 的四档分级", () => {
    expect(gradeOf(95)).toBe("优秀");
    expect(gradeOf(90)).toBe("优秀");
    expect(gradeOf(89.9)).toBe("可用");
    expect(gradeOf(80)).toBe("可用");
    expect(gradeOf(79.9)).toBe("需修");
    expect(gradeOf(70)).toBe("需修");
    expect(gradeOf(69.9)).toBe("失败");
  });
});

describe("weightedVisualSimilarity · 面积加权", () => {
  it("全无差异时为 1", () => {
    const r = weightedVisualSimilarity([
      { ratio: 0, weight: 1, rect: { w: 100, h: 100 } },
      { ratio: 0, weight: 0.3, rect: { w: 100, h: 100 } },
    ]);
    expect(r).toBe(1);
  });

  it("面积大的区域主导结果（页头差 vs 主体差）", () => {
    // 页头 100px 高差 100%，主体 5000px 高差 0%，总差异应该很小
    const r = weightedVisualSimilarity([
      { ratio: 1, weight: 1, rect: { w: 1000, h: 100 } },
      { ratio: 0, weight: 1, rect: { w: 1000, h: 5000 } },
    ]);
    // 差异面积占比 100/5100 ≈ 1.96%
    expect(r).toBeCloseTo(1 - 100 / 5100, 3);
  });

  it("区域为空时返回 1（无可比像素不惩罚）", () => {
    expect(weightedVisualSimilarity([])).toBe(1);
    expect(weightedVisualSimilarity([{ ratio: 1, weight: 1, rect: { w: 0, h: 0 } }])).toBe(1);
  });

  it("权重确实生效：同样的差异率，权重高的区域影响更大", () => {
    const highWeightBad = weightedVisualSimilarity([
      { ratio: 1, weight: 1, rect: { w: 100, h: 100 } },
      { ratio: 0, weight: 0.3, rect: { w: 100, h: 100 } },
    ]);
    const highWeightGood = weightedVisualSimilarity([
      { ratio: 0, weight: 1, rect: { w: 100, h: 100 } },
      { ratio: 1, weight: 0.3, rect: { w: 100, h: 100 } },
    ]);
    expect(highWeightBad).toBeLessThan(highWeightGood);
  });
});
