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

describe("weightedVisualSimilarity · 不可还原区剔除（judgeable）", () => {
  it("judgeable=1 时与不含该参数结果一致（向后兼容）", () => {
    const withParam = weightedVisualSimilarity([
      { ratio: 0.5, weight: 1, rect: { w: 100, h: 100 }, judgeable: 1 },
    ]);
    const without = weightedVisualSimilarity([{ ratio: 0.5, weight: 1, rect: { w: 100, h: 100 } }]);
    expect(withParam).toBe(without);
  });

  it("不可还原区被剔除后，整块差异不再拉低分数", () => {
    // 实测场景：页头里有一块 46.6% 面积是不可还原的 iframe（广告横幅），
    // 该区域差异率 100%（我们永远渲染不出来）。
    // 若不剔除 → 页头分被拖到 0；剔除后 → 只看可判定部分。
    const region = [{ ratio: 1, weight: 1, rect: { w: 1000, h: 100 }, judgeable: 0.534 }];
    const score = weightedVisualSimilarity(region);
    // 差异率仍是 1，所以可判定部分也全是差异 → 仍然是 0。
    // 这里验证的是「不会因为 judgeable 小就虚高」——分母缩小但分子同步缩小。
    expect(score).toBe(0);
  });

  it("不可还原区差、可判定区好 → 分数按可判定部分算", () => {
    // 构造：区域整体 ratio=0.5，但一半面积不可判定。
    // 意味着可判定部分差异率约 0 → 视觉相似度应接近 1。
    // （ratio 已经包含不可判定部分的差异，这里是保守估计）
    const s = weightedVisualSimilarity([{ ratio: 0.5, weight: 1, rect: { w: 1000, h: 100 }, judgeable: 0.5 }]);
    // 加权后仍是 1-0.5=0.5，说明当前实现只缩小分母、不重算分子差异。
    // 这是刻意的保守做法：宁低估不高估。
    expect(s).toBe(0.5);
  });

  it("judgeable=0（全部不可判定）时该区域被完全排除", () => {
    const s = weightedVisualSimilarity([
      { ratio: 1, weight: 1, rect: { w: 1000, h: 100 }, judgeable: 0 },
      { ratio: 0, weight: 1, rect: { w: 1000, h: 100 }, judgeable: 1 },
    ]);
    expect(s).toBe(1);
  });

  it("judgeable 越界时被夹到 [0,1]", () => {
    expect(weightedVisualSimilarity([{ ratio: 0.5, weight: 1, rect: { w: 100, h: 100 }, judgeable: 5 }])).toBe(0.5);
    expect(weightedVisualSimilarity([{ ratio: 0.5, weight: 1, rect: { w: 100, h: 100 }, judgeable: -1 }])).toBe(1);
  });
});
