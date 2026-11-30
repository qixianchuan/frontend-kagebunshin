import { describe, expect, it } from "vitest";
import { hasVisibleBorder, realBorder } from "../src/util/border";
import type { KageNode } from "../src/ir/schema";

function n(style: Record<string, string>): KageNode {
  return { id: "x", parent: null, depth: 0, tag: "div", rect: [0, 0, 10, 10], style } as KageNode;
}

/**
 * P1 回归：`border-*-width` 只有在 `border-*-style` 真实存在且非 none/hidden 时
 * 才占用空间。
 *
 * 背景（QA 实测）：采集侧 PROPS 长期漏了 borderLeftStyle / borderRightStyle，
 * 三站 border-left-style 存在 0 个、而带 border-left-width 的有 21/15/4 个。
 * CSS 规范规定 style:none 时 width 计算值为 0，浏览器不画也不占位；
 * 但 D4 的 innerOrigin / 内容盒照扣 width → 整棵子树左移 1px
 * （vue 1003 个节点里 191 个中招，几何命中率 81%）。
 */
describe("realBorder · 只有 style 存在时 width 才占空间", () => {
  it("有 width 无 style → 0（旧快照缺字段，按无边框处理）", () => {
    expect(realBorder(n({ "border-left-width": "1px" }), "left")).toBe(0);
    expect(realBorder(n({ "border-top-width": "1px" }), "top")).toBe(0);
  });

  it("有 width 且 style:solid → 返回 width", () => {
    expect(realBorder(n({ "border-left-width": "1px", "border-left-style": "solid" }), "left")).toBe(1);
    expect(realBorder(n({ "border-top-width": "3px", "border-top-style": "dashed" }), "top")).toBe(3);
  });

  it("style:none / hidden → 0（规范：width 计算值为 0）", () => {
    expect(realBorder(n({ "border-left-width": "1px", "border-left-style": "none" }), "left")).toBe(0);
    expect(realBorder(n({ "border-left-width": "1px", "border-left-style": "hidden" }), "left")).toBe(0);
  });

  it("style 存在但 width 缺失 → 0", () => {
    expect(realBorder(n({ "border-left-style": "solid" }), "left")).toBe(0);
  });

  it("width 非 px（thin/medium/thick/百分比）→ 0，不猜 UA 像素值", () => {
    for (const w of ["thin", "medium", "thick", "50%", "auto", "0"]) {
      expect(realBorder(n({ "border-left-width": w, "border-left-style": "solid" }), "left"), w).toBe(0);
    }
  });

  it("width 畸形（非数字）→ 0，不产生 NaN", () => {
    const r = realBorder(n({ "border-left-width": "px", "border-left-style": "solid" }), "left");
    expect(Number.isNaN(r)).toBe(false);
    expect(r).toBe(0);
  });

  it("四条边互相独立，side 参数不能串", () => {
    const node = n({
      "border-left-width": "1px",
      "border-left-style": "solid",
      "border-top-width": "2px",
      "border-top-style": "solid",
      "border-right-width": "3px",
      "border-right-style": "solid",
      "border-bottom-width": "4px",
      "border-bottom-style": "solid",
    });
    expect([realBorder(node, "top"), realBorder(node, "right"), realBorder(node, "bottom"), realBorder(node, "left")]).toEqual([2, 3, 4, 1]);
  });

  it("0px 边框（即使是 solid）→ 0", () => {
    expect(realBorder(n({ "border-left-width": "0px", "border-left-style": "solid" }), "left")).toBe(0);
  });

  it("hasVisibleBorder 与 realBorder > 0 一致", () => {
    expect(hasVisibleBorder(n({ "border-left-width": "1px", "border-left-style": "solid" }), "left")).toBe(true);
    expect(hasVisibleBorder(n({ "border-left-width": "1px" }), "left")).toBe(false);
  });
});
