import { describe, expect, it } from "vitest";
import { isPaintless, prunePaintless } from "../src/codegen/prune";
import type { KageNode } from "../src/ir/schema";

function node(patch: Partial<KageNode> & Pick<KageNode, "id">): KageNode {
  return {
    parent: null,
    depth: 0,
    tag: "div",
    rect: [0, 0, 100, 100],
    style: {},
    ...patch,
  } as KageNode;
}

describe("isPaintless", () => {
  it("无文本、无背景、无边框 → 是空壳", () => {
    expect(isPaintless(node({ id: "n0" }))).toBe(true);
  });

  it("有文本 → 保留", () => {
    expect(isPaintless(node({ id: "n0", text: "标题" }))).toBe(false);
  });

  it("纯空白文本不算内容", () => {
    expect(isPaintless(node({ id: "n0", text: "   " }))).toBe(true);
  });

  it("有图片 → 保留", () => {
    expect(isPaintless(node({ id: "n0", tag: "img", src: "a.png" }))).toBe(false);
  });

  it("有伪元素 → 保留（伪元素会拍平成兄弟节点，本身要带坐标）", () => {
    expect(
      isPaintless(node({ id: "n0", pse: { before: { content: '"★"', style: {} } } })),
    ).toBe(false);
  });

  it("有背景色 → 保留", () => {
    expect(isPaintless(node({ id: "n0", style: { "background-color": "rgb(0, 0, 0)" } }))).toBe(false);
  });

  it("透明背景视为未绘制", () => {
    expect(isPaintless(node({ id: "n0", style: { "background-color": "rgba(0, 0, 0, 0)" } }))).toBe(true);
    expect(isPaintless(node({ id: "n0", style: { "background-color": "transparent" } }))).toBe(true);
  });

  it("有边框宽度 → 保留（边框会画线）", () => {
    expect(isPaintless(node({ id: "n0", style: { "border-top-width": "1px" } }))).toBe(false);
  });

  it("0px 边框、none 阴影视为未绘制", () => {
    expect(
      isPaintless(
        node({ id: "n0", style: { "border-top-width": "0px", "box-shadow": "none", "text-shadow": "none" } }),
      ),
    ).toBe(true);
  });

  it("有 box-shadow → 保留（阴影会画出像素）", () => {
    expect(isPaintless(node({ id: "n0", style: { "box-shadow": "rgb(0, 0, 0) 0px 1px 2px" } }))).toBe(false);
  });

  it("有不可还原风险标记的节点即使不画东西也保留（下游要靠它提示）", () => {
    expect(isPaintless(node({ id: "n0", tag: "iframe", risk: "iframe" }))).toBe(false);
  });

  it("outline-style 为 none 时，残留的 outline-width 不算绘制（实测 499/589 节点踩到）", () => {
    expect(isPaintless(node({ id: "n0", style: { "outline-width": "3px" } }))).toBe(true);
  });

  it("outline-style 非 none 且有宽度 → 保留", () => {
    expect(
      isPaintless(node({ id: "n0", style: { "outline-style": "solid", "outline-width": "2px" } })),
    ).toBe(false);
  });
});

describe("prunePaintless", () => {
  it("保持文档顺序，只剪空壳", () => {
    const nodes = [
      node({ id: "n0" }),
      node({ id: "n1", text: "A" }),
      node({ id: "n2", style: { "background-color": "rgb(1, 2, 3)" } }),
      node({ id: "n3" }),
    ];
    const { kept, prunedCount } = prunePaintless(nodes);
    expect(kept.map((n) => n.id)).toEqual(["n1", "n2"]);
    expect(prunedCount).toBe(2);
  });

  it("空数组不炸", () => {
    expect(prunePaintless([])).toEqual({ kept: [], keptIndex: [], prunedCount: 0 });
  });

  it("全部有内容时一个不剪", () => {
    const nodes = [node({ id: "n0", text: "x" }), node({ id: "n1", src: "y.png" })];
    expect(prunePaintless(nodes).prunedCount).toBe(0);
  });
});

/**
 * D4 判据升级：`isPaintless && 无子节点`。
 *
 * 背景：D3 把所有节点拍平成绝对定位，父子关系在产物里不存在，空壳容器剪掉零影响，
 * 于是全剪（1118→592）。D4 要反推 flex，布局信息全在父子关系里，
 * 把结构容器剪掉等于先把要推断的对象删了。实测保留结构容器是像素零代价的
 * （592 vs 1003 节点，还原度同为 96.8，差异像素 349432 逐位相同）。
 */
describe("prunePaintless · 保留结构容器（D4）", () => {
  it("无绘制但有子节点的空壳保留", () => {
    const nodes = [
      node({ id: "p", parent: null }),
      node({ id: "c", parent: 0, depth: 1, text: "有内容" }),
    ];
    const { kept, keptIndex, prunedCount } = prunePaintless(nodes);
    expect(kept.map((n) => n.id)).toEqual(["p", "c"]);
    // 下标必须是原数组下标，下游按它建树
    expect(keptIndex).toEqual([0, 1]);
    expect(prunedCount).toBe(0);
  });

  it("叶子空壳（无子节点）仍被剪", () => {
    const nodes = [
      node({ id: "p", parent: null }),
      node({ id: "leaf", parent: 0, depth: 1 }),
      node({ id: "txt", parent: 0, depth: 1, text: "内容" }),
    ];
    const { kept, keptIndex, prunedCount } = prunePaintless(nodes);
    expect(kept.map((n) => n.id)).toEqual(["p", "txt"]);
    expect(keptIndex).toEqual([0, 2]);
    expect(prunedCount).toBe(1);
  });

  it("keepContainers:false 与旧行为逐项相同（A/B 回退用）", () => {
    // 两个带子节点的空壳（a、d）+ 两条有内容的叶子（b、e）+ 一个叶子空壳（c），
    // 保证开关两侧都能覆盖到「有孩子 / 没孩子」的差异点。
    const nodes = [
      node({ id: "a", parent: null }),
      node({ id: "b", parent: 0, depth: 1, text: "x" }),
      node({ id: "c", parent: 0, depth: 1 }),
      node({ id: "d", parent: null }),
      node({ id: "e", parent: 3, depth: 1, text: "y" }),
    ];
    const legacy = nodes.filter((n) => !isPaintless(n));
    const r = prunePaintless(nodes, { keepContainers: false });
    expect(r.kept).toEqual(legacy);
    expect(r.keptIndex).toEqual([1, 4]);
    expect(r.prunedCount).toBe(3);
    // 默认（keepContainers:true）会多留 a、d 两个有孩子的空壳
    expect(prunePaintless(nodes).kept.map((n) => n.id)).toEqual(["a", "b", "d", "e"]);
  });
});

describe("isPaintless · SVG 路径（剪枝遗漏的典型）", () => {
  const base = (patch: Record<string, unknown>) =>
    ({ id: "x", parent: null, depth: 0, tag: "path", rect: [0, 0, 10, 10], style: {}, ...patch }) as never;

  it("带 d 的 path 不能被剪（实测 103 个 path 全丢的根因）", () => {
    // 关键：path 没有 background/text，若不认 d 就会被判为「不产生像素」
    expect(isPaintless(base({ d: "M0,0 L10,10 Z" }))).toBe(false);
  });

  it("没有 d 的 path 仍可剪（空 path 确实不画东西）", () => {
    expect(isPaintless(base({}))).toBe(true);
  });

  it("有 d 但也有 risk 时同样保留", () => {
    expect(isPaintless(base({ d: "M0,0 L1,1", risk: "svg-inline" }))).toBe(false);
  });
});

describe("isPaintless · 保守判据（不因混排方案回退而放松）", () => {
  it("无 text 且无 d 的空容器仍被剪（不因为要救混排文字就放宽）", () => {
    const n = { id: "x", parent: null, depth: 0, tag: "div", rect: [0, 0, 10, 10], style: {} } as never;
    expect(isPaintless(n)).toBe(true);
  });

  it("有 text 的节点保留", () => {
    const n = { id: "x", parent: null, depth: 0, tag: "span", rect: [0, 0, 10, 10], style: {}, text: "文档" } as never;
    expect(isPaintless(n)).toBe(false);
  });
});
