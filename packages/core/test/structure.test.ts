import { describe, expect, it } from "vitest";
import {
  compareToIR,
  countSimilarity,
  depthSimilarity,
  organizationScore,
  statsFromNodes,
  statsFromTags,
  tagSimilarity,
} from "../src/verify/structure";
import type { KageNode } from "../src/ir/schema";

const n = (id: string, tag: string, depth: number): KageNode =>
  ({ id, parent: null, depth, tag, rect: [0, 0, 10, 10], style: {} }) as KageNode;

describe("countSimilarity", () => {
  it("相同数量为 1", () => {
    expect(countSimilarity(100, 100)).toBe(1);
  });
  it("一边为 0 另一边非 0 时为 0", () => {
    expect(countSimilarity(0, 100)).toBe(0);
  });
  it("两边都为 0 视为一致", () => {
    expect(countSimilarity(0, 0)).toBe(1);
  });
  it("取 min/max", () => {
    expect(countSimilarity(50, 100)).toBe(0.5);
    expect(countSimilarity(100, 50)).toBe(0.5);
  });
});

describe("tagSimilarity", () => {
  it("完全相同的多重集为 1", () => {
    expect(tagSimilarity({ div: 10, span: 5 }, { div: 10, span: 5 })).toBe(1);
  });
  it("按出现次数而非种类（3 个 div vs 30 个 div 应被抓到）", () => {
    expect(tagSimilarity({ div: 3 }, { div: 30 })).toBeCloseTo(0.1, 5);
  });
  it("完全无交集为 0", () => {
    expect(tagSimilarity({ div: 10 }, { span: 10 })).toBe(0);
  });
});

describe("depthSimilarity（仅用于同口径对比，不参与 compareToIR）", () => {
  it("相同分布为 1", () => {
    expect(depthSimilarity({ "0": 10, "1": 20 }, { "0": 10, "1": 20 })).toBe(1);
  });
  it("完全无重叠为 0", () => {
    expect(depthSimilarity({ "0": 10 }, { "5": 10 })).toBe(0);
  });
});

describe("organizationScore · 区分平铺与收拢（核心）", () => {
  it("平铺：全部在根层 → 0", () => {
    // 实测 absolute 模式产物就是这样：1064 个节点全在 depth 0
    expect(organizationScore({ "0": 1064 })).toBe(0);
  });

  it("收拢：绝大多数在深层 → 接近 1", () => {
    // 实测 flex 模式产物：depth 0 有 1 个，其余分散在 1~12 层
    const dist = { "0": 1, "1": 38, "2": 66, "3": 71, "4": 22, "5": 33, "6": 73, "7": 124, "8": 133, "9": 133, "10": 125, "11": 205, "12": 40 };
    const s = organizationScore(dist);
    // 深度 ≥3 的有 959 / 1064
    expect(s).toBeCloseTo(959 / 1064, 3);
    expect(s).toBeGreaterThan(0.85);
  });

  it("空分布返回 1（没有节点就没有结构损失）", () => {
    expect(organizationScore({})).toBe(1);
  });

  it("minDepth 可调", () => {
    const dist = { "0": 1, "1": 1, "2": 2 };
    expect(organizationScore(dist, 1)).toBeCloseTo(0.75, 3);
    expect(organizationScore(dist, 2)).toBeCloseTo(0.5, 3);
  });
});

describe("compareToIR · 只比保留率与组织度", () => {
  it("理想情况（节点数相同 + 组织良好）接近 1", () => {
    const expected = statsFromNodes([n("a", "div", 0), n("b", "div", 1), n("c", "div", 3)]);
    const actual: any = { count: 3, tagCounts: { div: 3 }, depthCounts: { "0": 1, "1": 1, "3": 1 } };
    const r = compareToIR(expected, actual);
    expect(r.retention).toBe(1);
    // depth ≥3 的只有 1 个（共 3 个），所以组织度是 1/3
    expect(r.organization).toBeCloseTo(1 / 3, 3);
  });

  it("产物全平铺时组织度为 0，总分只有保留率的一半", () => {
    const expected = statsFromNodes([n("a", "div", 0), n("b", "div", 1)]);
    const actual: any = { count: 2, tagCounts: { div: 2 }, depthCounts: { "0": 2 } };
    const r = compareToIR(expected, actual);
    expect(r.retention).toBe(1);
    expect(r.organization).toBe(0);
    expect(r.total).toBe(0.5);
  });

  it("节点大面积丢失时保留率下降（实测 element-plus 252→140）", () => {
    const expected = statsFromNodes(Array.from({ length: 252 }, (_, i) => n(`x${i}`, "div", 3)));
    const actual: any = { count: 140, tagCounts: { div: 140 }, depthCounts: { "0": 1, "1": 139 } };
    const r = compareToIR(expected, actual);
    expect(r.retention).toBeCloseTo(140 / 252, 3);
    expect(r.retention).toBeLessThan(0.6);
  });

  it("tagReference 只作参考，不影响 total", () => {
    const expected = statsFromNodes([n("a", "span", 0), n("b", "a", 1), n("c", "p", 2)]);
    const actual: any = { count: 3, tagCounts: { div: 3 }, depthCounts: { "0": 1, "1": 1, "2": 1 } };
    const r = compareToIR(expected, actual);
    // 全 div → tagReference 必然 0
    expect(r.tagReference).toBe(0);
    // organization 为 0（这棵树最深只到 depth 2，不满足 ≥3），
    // 所以 total = (retention 1 + organization 0) / 2 = 0.5
    expect(r.organization).toBe(0);
    expect(r.total).toBe(0.5);
  });
});

describe("statsFromNodes / statsFromTags", () => {
  it("统计节点数、tag 与 depth 分布", () => {
    const nodes = [n("a", "div", 0), n("b", "span", 1), n("c", "div", 1)];
    const s = statsFromNodes(nodes);
    expect(s.count).toBe(3);
    expect(s.tagCounts).toEqual({ div: 2, span: 1 });
    expect(s.depthCounts).toEqual({ "0": 1, "1": 2 });
  });

  it("statsFromTags 与 statsFromNodes 口径一致", () => {
    const a = statsFromNodes([n("a", "DIV", 0), n("b", "span", 2)]);
    const b = statsFromTags([
      { tag: "div", depth: 0 },
      { tag: "span", depth: 2 },
    ]);
    expect(a).toEqual(b);
  });
});
