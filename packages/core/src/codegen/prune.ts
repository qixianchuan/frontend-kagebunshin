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
 * 判断节点是否「自己不产生任何像素」。
 *
 * 语义在 D4 里保持不变：只看自身（文本/图片/伪元素/不可还原风险/绘制类样式），
 * **不看子节点**。是否剪掉由 prunePaintless 决定，此处不掺和结构信息。
 */
export function isPaintless(node: KageNode): boolean {
  if (node.text && node.text.trim()) return false;
  if (node.src) return false;
  // SVG 路径：`d` 是矢量形状的唯一来源，它自己就画像素。
  // 漏这一条会导致**全部 path 被剪掉**（实测 103 个全丢、产物 0 个 path）。
  // 这是「新增了数据类型但忘了同步剪枝判据」的典型遗漏。
  if (node.d) return false;
  // SVG 图形/定义元素：几何或引用属性本身就是绘制来源（rect/circle/polygon/use/stop…）。
  // 漏这条会按「style 里没有背景/边框」把它们全剪掉，use/clipPath/gradient 引用断链。
  if (node.svgAttrs && Object.keys(node.svgAttrs).length > 0) return false;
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

/**
 * 每个节点的直子节点数量索引（按 `node.parent` 数组下标统计，不依赖 depth）。
 *
 * 只用来回答「这个空壳是不是还有孩子」，因此不保留顺序、不建完整邻接表——
 * 少一次分配，3000 节点量级下可以忽略不计。
 */
function countChildren(nodes: KageNode[]): number[] {
  const counts = new Array<number>(nodes.length).fill(0);
  for (const node of nodes) {
    const p = node.parent;
    if (p === null || p < 0 || p >= nodes.length) continue;
    counts[p] = (counts[p] ?? 0) + 1;
  }
  return counts;
}

export interface PruneOptions {
  /**
   * 保留「无绘制但有子节点」的结构容器，默认 true。
   *
   * D3 只输出绝对定位平铺产物，父子关系在产物里不存在，空壳容器剪掉对像素零影响，
   * 于是全剪（1118→592）。D4 要把「对齐 + 均匀间距」的兄弟还原成 flex，
   * 布局信息全在父子关系里，剪掉结构容器等于扔掉被推断的对象。
   *
   * 实测（vuejs 首页）：保留结构容器 592→1003 节点，还原度同为 96.8，
   * 差异像素 349432 逐位相同 —— 证明保留是像素零代价的，剪掉只让数字好看。
   *
   * `false` = D3 旧行为，供 A/B 对比与回退使用。
   */
  keepContainers?: boolean;
}

export interface PruneResult {
  /** 保留的节点，保持文档顺序 */
  kept: KageNode[];
  /** 保留节点的原数组下标，同样是文档顺序；下游按原下标建 tree / 推断布局 */
  keptIndex: number[];
  prunedCount: number;
}

/**
 * 纯函数：返回剪枝后的节点序列（保持文档顺序）。
 *
 * 判据（D4 起）：`isPaintless(n) && 无子节点`。即「自己没画东西，也没有任何孩子」
 * 才是纯噪音；自己没画但养着孩子的节点是布局骨架，必须留着。
 *
 * 硬约束：不修改 `parent` 索引、不重排数组。下游（布局推断、渲染）全都按
 * capture.json 的原下标工作，一旦重映射就必须同步维护映射表，反而更容易错。
 */
export function prunePaintless(nodes: KageNode[], options: PruneOptions = {}): PruneResult {
  const keepContainers = options.keepContainers ?? true;
  const childCounts = keepContainers ? countChildren(nodes) : null;

  const kept: KageNode[] = [];
  const keptIndex: number[] = [];
  let prunedCount = 0;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i] as KageNode;
    const paintless = isPaintless(node);
    // 旧行为：见空壳就剪。新行为再加一道「没有孩子」的闸门。
    const prunable = paintless && (childCounts === null || childCounts[i] === 0);
    if (prunable) {
      prunedCount++;
      continue;
    }
    kept.push(node);
    keptIndex.push(i);
  }

  return { kept, keptIndex, prunedCount };
}
