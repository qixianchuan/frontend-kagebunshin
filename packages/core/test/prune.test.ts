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
    expect(prunePaintless([])).toEqual({ kept: [], prunedCount: 0 });
  });

  it("全部有内容时一个不剪", () => {
    const nodes = [node({ id: "n0", text: "x" }), node({ id: "n1", src: "y.png" })];
    expect(prunePaintless(nodes).prunedCount).toBe(0);
  });
});
