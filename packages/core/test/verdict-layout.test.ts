import { describe, expect, it } from "vitest";
import { matchLayout, judgeRow, LAYOUT_MATCH_RATIO, type LayoutBaseline, type VerdictInput } from "../src/verify/verdict";

/**
 * 布局匹配与可比性（R74）。
 * 依据 verification-gates §1.3.2 纪律 3：「先判可比，再入带宽…指纹不同的会话直接丢弃重采，
 * 绝不平均进带宽 —— 那不是『稍微宽一点的噪声』，是**另一个布局**。」
 * 以及 §2.2 纪律 2：「报不可比、要求重采，而不是给出一个红或绿。」
 */

const L = (docHeight: number, baseline: number, tolerance = 1.5): LayoutBaseline => ({ docHeight, baseline, tolerance });

describe("matchLayout（R74）", () => {
  const layouts = [L(3073, 98.9), L(3145, 94.6)];

  it("完全相等 → 命中", () => {
    expect(matchLayout(3073, layouts)?.baseline).toBe(98.9);
  });

  it("微抖在同一布局内（3066 vs 3073，差 0.23%）→ 命中主布局", () => {
    expect(matchLayout(3066, layouts)?.docHeight).toBe(3073);
  });

  it("超出 1% → 不命中（9318 vs 9453 差 1.43%）", () => {
    expect(matchLayout(9318, [L(9453, 96.4)])).toBeNull();
  });

  it("多个布局时取更接近的那个", () => {
    // 3100 距 3073 是 0.88%、距 3145 是 1.43% → 3073 胜
    expect(matchLayout(3100, layouts)?.docHeight).toBe(3073);
  });

  it("两个布局都在阈值内时，必须取**更接近**的（M3 变异实测：取第一个命中会选错）", () => {
    // 3073 与 3090 相差 17px（0.55%），对 3085 而言两者都在 1% 内：
    //   距 3073 = 0.39%，距 3090 = 0.16% → 必须选 3090
    const close = [L(3073, 98.9), L(3090, 95.0)];
    expect(matchLayout(3085, close)?.docHeight).toBe(3090);
  });

  it("docHeight 缺失或 layouts 为空 → null（不做布局匹配，向后兼容）", () => {
    expect(matchLayout(undefined, layouts)).toBeNull();
    expect(matchLayout(3073, undefined)).toBeNull();
    expect(matchLayout(3073, [])).toBeNull();
  });

  it("阈值是 1%（写入导出常量，便于复核）", () => {
    expect(LAYOUT_MATCH_RATIO).toBe(0.01);
  });
});

describe("judgeRow 可比性短路（R74）", () => {
  const base: VerdictInput = {
    delta: -20,          // 看起来是大退化
    tolerance: 1.5,
    nameOk: true,
    missingCount: 0,
    score: 78,
    mobileStatus: "PASS",
    mobileDelta: null,
    mobileTolerance: 1.5,
  };

  it("⛔ comparable=false → SKIP（不给红也不给绿）", () => {
    const v = judgeRow({ ...base, comparable: false, incomparableReason: "文档高 3145px 不在已知布局内" });
    expect(v.status).toBe("SKIP");
    expect(v.note).toContain("不可比");
    expect(v.note).toContain("3145px");
    expect(v.note).toContain("应重采");
  });

  it("comparable=true → 正常判（该 FAIL 还是 FAIL）", () => {
    const v = judgeRow({ ...base, comparable: true });
    expect(v.status).toBe("FAIL");
  });

  it("comparable 缺省（旧调用方）→ 行为不变", () => {
    expect(judgeRow(base).status).toBe("FAIL");
  });

  it("不可比时即使分数低于 Gate1 也不判 FAIL（不可比优先）", () => {
    const v = judgeRow({ ...base, score: 10, comparable: false, incomparableReason: "x" });
    expect(v.status).toBe("SKIP");
  });
});
