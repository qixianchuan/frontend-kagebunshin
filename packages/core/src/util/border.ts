import type { KageNode } from "../ir/schema";

/**
 * 「这条边的边框是否真的占空间、真的会画出来」。
 *
 * 为什么需要它（P1 根因链，QA 实测发现）：
 *
 * 1. CSS 规范：`border-*-style` 为 `none` / `hidden` 时，`border-*-width` 的
 *    **计算值是 0**，浏览器既不画线也不占位。
 * 2. 采集侧（`capture/script.ts` 的 PROPS）历史上只有 `borderTopStyle` /
 *    `borderBottomStyle`，**漏了 `borderLeftStyle` / `borderRightStyle`**。
 *    三站实测：`border-left-style` 存在 0 个，而带 `border-left-width` 的
 *    有 vue 21 / apple 15 / people 4 个。
 * 3. 于是 IR 里只剩 width 没有 style。产物发出去的 `border-left-width:1px`
 *    没有对应 style → 浏览器按 0 处理 → 实际不占位。
 * 4. 但 `transpile.ts` 的 `innerOrigin` 与 `layout.ts` 的内容盒都**无条件**扣
 *    `border-left-width` → 扣掉了不存在的 1px → 整棵子树左移 1px。
 *
 * 修复：只有 style 真实存在且非 none/hidden 时才认这个 width。
 * 旧快照缺 style 字段 → 返回 0 → 与浏览器实际渲染一致，不会突变。
 *
 * @param node 目标节点
 * @param side 哪条边
 * @returns 该边真实占用的宽度（px），不可见时为 0
 */
export function realBorder(node: KageNode, side: "top" | "right" | "bottom" | "left"): number {
  const style = node.style[`border-${side}-style`];
  // 缺字段（旧快照）与 none/hidden 等价：不画、不占位
  if (!style || style === "none" || style === "hidden") return 0;
  const width = node.style[`border-${side}-width`];
  // 只认显式 px：`thin` / `medium` / `thick` 的理论像素值依赖 UA，
  // 采不到就不猜（与 layout.ts 的 px() 同一原则：绝不 fail-open）。
  if (!width || !width.endsWith("px")) return 0;
  const n = parseFloat(width);
  return Number.isFinite(n) ? n : 0;
}

/** 该边是否存在可见边框（宽度 > 0 且有 style）。发声明前的判断用。 */
export function hasVisibleBorder(node: KageNode, side: "top" | "right" | "bottom" | "left"): boolean {
  return realBorder(node, side) > 0;
}
