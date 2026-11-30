import type { KageNode } from "../ir/schema";

/** 这些值等于「没画东西」 */
const INVISIBLE = new Set(["none", "0px", "transparent", "rgba(0, 0, 0, 0)", "normal"]);

/** 会真正产生像素的样式属性 */
const PAINT_PROPS = [
  "background-color",
  "background-image",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "box-shadow",
  "text-shadow",
] as const;

/**
 * 判断节点在「绝对定位直译」产物里是否纯属噪音。
 *
 * 前提（必须在 transpile 拍平之后才成立）：所有节点都是 #kage-root 的直接子元素，
 * 父子关系已被丢弃，父级不再提供任何继承或裁切。因此一个自己没画任何东西、
 * 也没有文本/图片/伪元素/内嵌内容的节点，剪掉它对像素零影响。
 *
 * 实测 vuejs 首页 604 节点里有 442 个（73%）属于这类空壳：
 * 它们唯一的贡献是一条 `position:absolute; left..top..width..height..` 的空 CSS 规则。
 */
export function isPaintless(node: KageNode): boolean {
  if (node.text && node.text.trim()) return false;
  if (node.src) return false;
  if (node.pse && (node.pse.before || node.pse.after)) return false;
  // iframe / canvas / video 不产生像素，但它们是「不可还原项」的信号，保留以便下游识别
  if (node.risk) return false;

  for (const prop of PAINT_PROPS) {
    const value = node.style[prop];
    if (value && !INVISIBLE.has(value)) return false;
  }

  // outline 只在 outline-style 非 none 时才画线。
  // 采集侧把 `outline-style: none` 当默认值丢了，只剩 computed 的 `outline-width: 3px`，
  // 直接按「宽度非 0 即有绘制」判断会让 499/589 个节点永远剪不掉（实测踩到）。
  const outlineStyle = node.style["outline-style"];
  const outlineWidth = node.style["outline-width"];
  if (outlineStyle && outlineStyle !== "none" && outlineWidth && !INVISIBLE.has(outlineWidth)) return false;

  return true;
}

export interface PruneResult {
  kept: KageNode[];
  prunedCount: number;
}

/** 纯函数：返回剪枝后的节点序列（保持文档顺序） */
export function prunePaintless(nodes: KageNode[]): PruneResult {
  const kept: KageNode[] = [];
  let prunedCount = 0;
  for (const node of nodes) {
    if (isPaintless(node)) {
      prunedCount++;
      continue;
    }
    kept.push(node);
  }
  return { kept, prunedCount };
}
