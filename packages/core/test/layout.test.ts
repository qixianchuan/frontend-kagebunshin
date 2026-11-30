import { describe, expect, it } from "vitest";
import { buildChildIndex, containerDeclCost, planLayout } from "../src/codegen/layout";
import type { FlexPlan } from "../src/codegen/layout";
import { allKept, mkNode, mkTree } from "./fixtures";

/** 从 plan 里取容器，断言用；不存在直接抛，避免 `?.` 掩盖真实失败 */
function planOf(nodes: Parameters<typeof planLayout>[0], kept: Set<number>, idx = 0): FlexPlan {
  const plan = planLayout(nodes, kept).flex.get(idx);
  if (!plan) throw new Error(`下标 ${idx} 未被识别为 flex 容器`);
  return plan;
}

function reasonOf(nodes: Parameters<typeof planLayout>[0], kept: Set<number>): string {
  const { rejects } = planLayout(nodes, kept);
  const first = rejects[0];
  if (!first) throw new Error("预期被拒绝，但产生了 flex 计划");
  return first.reason;
}

describe("planLayout · 正常转换", () => {
  it("row：三等宽子项同 y、间距均匀 → dir=row，gap/padMain/padCross 正确", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 300, 100],
      children: [
        { rect: [10, 20, 80, 40] },
        { rect: [100, 20, 80, 40] },
        { rect: [190, 20, 80, 40] },
      ],
    });
    const plan = planOf(nodes, kept);
    expect(plan.dir).toBe("row");
    expect(plan.gap).toBe(10);
    // row：padMain = padding-left，padCross = padding-top
    expect(plan.padMain).toBe(10);
    expect(plan.padCross).toBe(20);
    expect(plan.items).toEqual([1, 2, 3]);
    expect(plan.savedDecls).toBe(6);
  });

  it("column：三等宽子项同 x、纵向间距均匀 → dir=column，主轴换到 y", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 300, 300],
      children: [
        { rect: [10, 10, 80, 40] },
        { rect: [10, 60, 80, 40] },
        { rect: [10, 110, 80, 40] },
      ],
    });
    const plan = planOf(nodes, kept);
    expect(plan.dir).toBe("column");
    expect(plan.gap).toBe(10);
    // column：padMain = padding-top，padCross = padding-left
    expect(plan.padMain).toBe(10);
    expect(plan.padCross).toBe(10);
    expect(plan.items).toEqual([1, 2, 3]);
  });

  it("渲染顺序 ≠ 文档顺序：文档序 [右,左]，items 按主轴坐标升序", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 400, 100],
      children: [
        { rect: [200, 0, 100, 50] }, // 文档在前，视觉靠右
        { rect: [0, 0, 100, 50] }, // 文档在后，视觉靠左
      ],
    });
    const plan = planOf(nodes, kept);
    expect(plan.dir).toBe("row");
    expect(plan.items).toEqual([2, 1]);
    expect(plan.gap).toBe(100);
  });
});

describe("planLayout · 拒绝条件", () => {
  it("主轴间距 4 与 8 不齐 → gap-not-uniform", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 400, 100],
      children: [
        { rect: [0, 0, 100, 50] },
        { rect: [104, 0, 100, 50] }, // 间距 4
        { rect: [212, 0, 100, 50] }, // 间距 8
      ],
    });
    expect(reasonOf(nodes, kept)).toBe("gap-not-uniform");
  });

  it("交叉轴起点不齐 → cross-not-aligned", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 400, 100],
      children: [
        { rect: [0, 0, 100, 50] },
        { rect: [104, 10, 100, 50] },
      ],
    });
    expect(reasonOf(nodes, kept)).toBe("cross-not-aligned");
  });

  it("子项溢出父内容盒 → overflow-content", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 200, 100],
      children: [
        { rect: [0, 0, 100, 50] },
        { rect: [150, 0, 100, 50] },
      ],
    });
    expect(reasonOf(nodes, kept)).toBe("overflow-content");
  });

  it("子项 position:absolute → child-out-of-flow（进流会占位，整行位移）", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 400, 100],
      children: [
        { rect: [0, 0, 100, 50] },
        { rect: [110, 0, 100, 50], style: { position: "absolute" } },
      ],
    });
    expect(reasonOf(nodes, kept)).toBe("child-out-of-flow");
  });

  it("流内伪元素无显式 px 宽高 → flow-pseudo-no-size（§6 R11）", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 400, 100],
      parentStyle: {
        "::before": "ignored", // 只为在类型上不影响；伪元素走 pse 字段
      },
      children: [
        { rect: [0, 0, 100, 50] },
        { rect: [110, 0, 100, 50] },
      ],
    });
    // 参与流（无 position）+ 宽高非 px → 拒绝整个容器转换
    nodes[0]!.pse = { before: { content: '"|"', style: { width: "auto", height: "20px" } } };
    expect(reasonOf(nodes, kept)).toBe("flow-pseudo-no-size");
  });

  it("绝对定位伪元素不触发 R11（回落为绝对装饰，不阻塞转换）", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 400, 100],
      children: [
        { rect: [0, 0, 100, 50] },
        { rect: [110, 0, 100, 50] },
      ],
    });
    nodes[0]!.pse = { before: { content: '"|"', style: { position: "absolute", width: "auto" } } };
    expect(planOf(nodes, kept).dir).toBe("row");
  });

  it("单个保留子项 → too-few-items", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 200, 100],
      children: [{ rect: [10, 10, 80, 40] }],
    });
    expect(reasonOf(nodes, kept)).toBe("too-few-items");
  });

  it("空数组不抛异常，返回空 plan", () => {
    const plan = planLayout([], new Set<number>());
    expect(plan.flex.size).toBe(0);
    expect(plan.rejects).toEqual([]);
    expect(plan.stats).toEqual({
      containersConverted: 0,
      itemsInFlow: 0,
      leftTopSaved: 0,
      netDeclDelta: 0,
      lossyContainers: 0,
      rejected: {},
    });
  });
});

describe("buildChildIndex", () => {
  it("按 parent 下标建索引，保持文档顺序，根节点不进任何列表", () => {
    const nodes = [
      mkNode({ id: "p0", parent: null }),
      mkNode({ id: "c0", parent: 0, depth: 1 }),
      mkNode({ id: "c1", parent: 0, depth: 1 }),
      mkNode({ id: "g0", parent: 1, depth: 2 }),
    ];
    const kids = buildChildIndex(nodes);
    expect(kids[0]).toEqual([1, 2]);
    expect(kids[1]).toEqual([3]);
    expect(kids[2]).toEqual([]);
    expect(kids[3]).toEqual([]);
  });

  it("剪枝掉的子项不参与推断：只有一个保留子项时退化为 too-few-items", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 300, 100],
      children: [
        { rect: [10, 20, 80, 40] },
        { rect: [100, 20, 80, 40], kept: false }, // 会被剪掉
      ],
    });
    expect(planLayout(nodes, kept).rejects[0]?.reason).toBe("too-few-items");
    expect(allKept(nodes).size).toBe(3);
  });
});

/**
 * 声明数经济性：gross（leftTopSaved）与 net（netDeclDelta）必须分开看。
 *
 * gross 只算省下的 left+top，会把「column + 2 item」这类容器算成省 4 条，
 * 而它实际要多写 5 条（display/flex-direction/gap/padL/padT），是净亏。
 * 三站实测 gross 458/336/220 → net −197/−44/−43，方向完全不同。
 */
describe("planLayout · 声明数经济性", () => {
  it("row + 3 item：cost 4 < 省 6 → net −2，不算净亏容器", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 300, 100],
      children: [
        { rect: [0, 0, 80, 40] },
        { rect: [90, 0, 80, 40] },
        { rect: [180, 0, 80, 40] },
      ],
    });
    const { stats } = planLayout(nodes, kept);
    expect(stats.leftTopSaved).toBe(6);
    expect(stats.netDeclDelta).toBe(4 - 6); // −2
    expect(stats.lossyContainers).toBe(0);
  });

  it("column + 2 item：cost 5 > 省 4 → net +1，记 1 个净亏容器", () => {
    const { nodes, kept } = mkTree({
      parentRect: [0, 0, 200, 300],
      children: [
        { rect: [0, 0, 80, 40] },
        { rect: [0, 50, 80, 40] },
      ],
    });
    const { stats } = planLayout(nodes, kept);
    expect(stats.leftTopSaved).toBe(4);
    expect(stats.netDeclDelta).toBe(5 - 4); // +1（净亏）
    expect(stats.lossyContainers).toBe(1);
  });

  it("containerDeclCost：row 4、column 5（column 多一条 flex-direction）", () => {
    expect(containerDeclCost("row")).toBe(4);
    expect(containerDeclCost("column")).toBe(5);
  });
});
