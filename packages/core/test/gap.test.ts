import { describe, expect, it } from "vitest";
import { charCoverage, dim, computeCompleteness } from "../src/verify/gap";

/**
 * 内化差距对比器的判定逻辑。
 *
 * 这里钉住的核心是「口径」——同一份数据，判定规则不同会得出天差地别的结论，
 * 而「内化差距」这个报告一旦判定错，就会把工程师引向错误的方向。
 */
describe("dim 判定", () => {
  it("重建保留 89% → missing（不足 90%）", () => {
    const d = dim("文字", 4752, 4209);
    expect(d.verdict).toBe("missing");
    expect(d.ratio).toBeCloseTo(0.886, 2);
  });

  it("重建 > 基准 2 倍 → inflated（碎化警告，不是越多越好）", () => {
    const d = dim("矢量SVG", 16, 61);
    expect(d.verdict).toBe("inflated");
    expect(d.note).toContain("3.8");
  });

  it("重建与基准接近 → ok（90%~2倍之间）", () => {
    expect(dim("交互", 129, 121).verdict).toBe("ok");
    expect(dim("交互", 100, 95).verdict).toBe("ok");
    expect(dim("交互", 100, 150).verdict).toBe("ok");
  });

  it("两侧都是 0 → na（不适用，不能算满分）", () => {
    const d = dim("iframe", 0, 0);
    expect(d.verdict).toBe("na");
  });

  it("基准 0、重建 >0 → inflated（凭空多出东西）", () => {
    const d = dim("iframe", 0, 3);
    expect(d.verdict).toBe("inflated");
  });

  it("重建为 0 → missing（全丢）", () => {
    const d = dim("文字", 4752, 0);
    expect(d.verdict).toBe("missing");
    expect(d.ratio).toBe(0);
  });

  it("inflatedTol 可调（默认 2，图文放宽到 3）", () => {
    // 25/28 = 0.89 < 0.9 → 属于 missing（下限判定与 inflatedTol 无关）
    expect(dim("图文", 28, 25, { inflatedTol: 3 }).verdict).toBe("missing");
    // 2.5 倍：默认 tol=2 → inflated；tol=3 → ok（偏多容忍度可调）
    expect(dim("x", 10, 25).verdict).toBe("inflated");
    expect(dim("x", 10, 25, { inflatedTol: 3 }).verdict).toBe("ok");
  });
});

describe("charCoverage", () => {
  it("完全相同 → 1", () => {
    expect(charCoverage("快速上手 Vue", "快速上手 Vue")).toBe(1);
  });
  it("丢一半不同的字 → 0.5 左右", () => {
    // 基准 4 个不同字，重建有 2 个
    const c = charCoverage("甲乙丙丁", "甲乙");
    expect(c).toBeCloseTo(0.5, 5);
  });
  it("空白不影响", () => {
    expect(charCoverage("a b c", "abc")).toBe(1);
  });
  it("基准空 → 1（不适用）", () => {
    expect(charCoverage("", "任意")).toBe(1);
  });
});

describe("computeCompleteness（内化完成度计分）", () => {
  const mk = (name: string, ratio: number, verdict: any) => ({ name, base: 100, rebuilt: Math.round(100 * ratio), ratio, verdict, note: "" });

  it("全对齐 = 100", () => {
    const dims = [mk("文字", 1, "ok"), mk("交互", 1, "ok"), mk("图文", 1, "ok")];
    expect(computeCompleteness(dims)).toBe(100);
  });

  it("文字丢失按 ratio 扣分，且文字权重最高（丢一半 → 明显低于 100）", () => {
    const full = [mk("文字", 1, "ok"), mk("交互", 1, "ok"), mk("图文", 1, "ok")];
    const half = [mk("文字", 0.5, "missing"), mk("交互", 1, "ok"), mk("图文", 1, "ok")];
    expect(computeCompleteness(half)).toBeLessThan(computeCompleteness(full));
    // 文字权重 4，交互+图文各 1 → 总权重 6；文字 0.5 → (0.5*4 + 1 + 1)/6 = 4/6 = 66.7
    expect(computeCompleteness(half)).toBeCloseTo(66.7, 0);
  });

  it("inflated 判 0.9 不是满分（碎化必须轻扣，不能被掩盖）", () => {
    const inflated = [mk("矢量SVG", 3.8, "inflated")];
    // 单维度 inflated → 0.9 → 90，不是 100
    expect(computeCompleteness(inflated)).toBe(90);
  });

  it("na / info 维度不参与（不撑大也不拉低分母）", () => {
    const dims = [mk("文字", 1, "ok"), mk("图文", 0.1, "info"), mk("矢量SVG", 0.1, "na")];
    // 只有文字参与 → 100
    expect(computeCompleteness(dims)).toBe(100);
  });

  it("空 dims → 0", () => {
    expect(computeCompleteness([])).toBe(0);
  });
});
