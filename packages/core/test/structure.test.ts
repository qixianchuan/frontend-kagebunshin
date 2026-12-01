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

  it("产物全平铺但源站本来就浅 → 不扣组织分（相对组织度记 1）", () => {
    // 注意：这条的期望在本轮改过。旧实现用「绝对组织度」会让源站本就 2 层的页面
    // 产品被拍平后总分只剩 0.5 —— 那是**系统偏差**（用户看到扁平页被判死）。
    // 新实现用「相对组织度」，源站扁平（可达 0.0 < 0.3）时不对产物作要求。
    const expected = statsFromNodes([n("a", "div", 0), n("b", "div", 1)]);
    const actual: any = { count: 2, tagCounts: { div: 2 }, depthCounts: { "0": 2 } };
    const r = compareToIR(expected, actual);
    expect(r.retention).toBe(1);
    expect(r.organization).toBe(0); // 绝对组织度确实是 0
    expect(r.relativeOrganization).toBe(1); // 但源站扁平，相对值记满
    expect(r.total).toBe(1);
  });

  it("源站深、产物全平铺 → 仍然扣分（新逻辑没有变成一律放水）", () => {
    // 关键对照：同样是「产物全平铺」，源站深时就该扣
    const expected = statsFromNodes([
      ...Array.from({ length: 100 }, (_, i) => n(`x${i}`, "div", 5)),
    ]);
    const actual: any = { count: 100, tagCounts: { div: 100 }, depthCounts: { "0": 100 } };
    const r = compareToIR(expected, actual);
    expect(r.retention).toBe(1);
    expect(r.relativeOrganization).toBe(0);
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
    // 这棵树最深只到 depth 2，org=0；且源站同样扁平 → 相对组织度记 1
    expect(r.organization).toBe(0);
    expect(r.relativeOrganization).toBe(1);
    expect(r.total).toBe(1); // total 只由 retention + relativeOrganization 决定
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

describe("compareToIR · 相对组织度（修小页面系统偏差）", () => {
  /** 造一个 depth 分布 */
  const stats = (counts: Record<string, number>, count: number) => ({
    count,
    tagCounts: { div: count },
    depthCounts: counts,
  });

  it("源站本就扁平（可达组织度<0.3）→ 相对组织度记 1，不扣分", () => {
    // 实测 example.com：IR 13 节点、只有 2 个 depth≥3 → 可达 0.154
    const expected = stats({ "0": 1, "1": 10, "2": 0, "3": 2 }, 13);
    // 产物被拍平成 1 层（正确结果）
    const actual = stats({ "0": 1, "1": 12 }, 13);
    const r = compareToIR(expected, actual);
    expect(r.irOrganization).toBeLessThan(0.3);
    expect(r.organization).toBe(0); // 绝对组织度确实是 0
    expect(r.relativeOrganization).toBe(1); // 但相对值记满，不扣分
    expect(r.total).toBe(1); // 保留率也是 1，所以总分满分
  });

  it("源站深但产物平铺 → 相对组织度低，该扣就扣（people 场景）", () => {
    // 实测 people：IR 可达 0.977，产物组织度 0.202 → 相对 0.207
    const expected = stats({ "0": 1, "1": 24, "2": 0, "3": 1000 }, 1025);
    const actual = stats({ "0": 1, "1": 795, "2": 242, "3": 263 }, 1301);
    const r = compareToIR(expected, actual);
    expect(r.irOrganization).toBeGreaterThan(0.9);
    expect(r.relativeOrganization).toBeLessThan(0.3);
    expect(r.total).toBeLessThan(0.65);
  });

  it("源站深且产物也深 → 相对组织度高（vuejs 场景）", () => {
    const expected = stats({ "0": 1, "1": 4, "2": 1, "3": 994 }, 1000);
    const actual = stats({ "0": 1, "1": 39, "2": 67, "3": 1037 }, 1144);
    const r = compareToIR(expected, actual);
    expect(r.relativeOrganization).toBeGreaterThan(0.85);
  });

  it("相对组织度不超过 1（产物比源站更「深」时封顶）", () => {
    // 关键：源站可达组织度必须 ≥0.3（否则走扁平保护，测不到封顶逻辑）。
    // 构造源站可达 ≈0.4，产物组织度 ≈0.9 → 若不封顶 relative=2.25，会虚抬总分。
    const expected = stats({ "0": 1, "1": 5, "2": 4, "3": 0, "4": 0 }, 10);
    // 手算可达：depth>=3 的 0 个 → 0，不行。改用 depthCounts 直接给 ≥3 的节点
    const expected2 = stats({ "0": 1, "1": 3, "2": 2, "3": 4 }, 10); // 可达 0.4
    const actual = stats({ "0": 1, "1": 1, "2": 0, "3": 9 }, 11); // 组织度 ≈0.82
    const r = compareToIR(expected2, actual);
    expect(r.irOrganization).toBeCloseTo(0.4, 3);
    expect(r.relativeOrganization).toBe(1); // 封顶为 1，不是 0.82/0.4=2.05
    expect(r.relativeOrganization).toBeLessThanOrEqual(1);
  });

  it("irOrganization 与 organization 使用同一算法（同分布时应相等）", () => {
    const same = stats({ "0": 1, "1": 3, "2": 3, "3": 3 }, 10);
    const r = compareToIR(same, same);
    expect(r.irOrganization).toBeCloseTo(r.organization, 6);
    expect(r.relativeOrganization).toBe(1);
  });
});
