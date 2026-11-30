import type { KageNode } from "../ir/schema";

export type FlexDir = "row" | "column";
export type Rect = [number, number, number, number];

export type RejectReason =
  | "too-few-items"
  | "parent-display"
  | "parent-transform"
  | "child-out-of-flow"
  | "child-z-index"
  | "cross-not-aligned"
  | "gap-not-uniform"
  | "needs-negative-padding"
  | "overflow-content"
  | "no-axis"
  | "flow-pseudo-no-size";

/** 通过全部检查、可以真的写成 display:flex 的容器 */
export interface FlexPlan {
  parentIdx: number;
  dir: FlexDir;
  /** 主轴间距 px，原值直出（round 会让 n 个子项累计偏移 0.05×n px） */
  gap: number;
  /** row → padding-left，column → padding-top */
  padMain: number;
  /** row → padding-top，column → padding-left */
  padCross: number;
  /** 子项下标，按主轴升序 = 渲染顺序（可能 ≠ 文档顺序） */
  items: number[];
  /** items.length × 2（省下的 left + top 两条声明） */
  savedDecls: number;
}

export interface FlexReject {
  parentIdx: number;
  reason: RejectReason;
  /** 具体数值，排查用；不含该数值就无法判断是「判据太松」还是「站点真长这样」 */
  detail: string;
}

export interface LayoutStats {
  containersConverted: number;
  itemsInFlow: number;
  leftTopSaved: number;
  rejected: Record<string, number>;
}

export interface LayoutPlan {
  flex: Map<number, FlexPlan>;
  rejects: FlexReject[];
  stats: LayoutStats;
}

export interface LayoutOptions {
  /** 覆盖默认容差，单测与试验用 */
  tol?: number;
  /**
   * 允许「参与流」的伪元素进流（P2 开关），默认 false。
   *
   * 伪元素在 IR 里没有独立 rect（transpile 复用父 rect），进流就必须靠 computed 尺寸
   * 猜主轴位置。默认关闭 = 宁可放弃转换也不猜错；打开后仍受 A/B 像素闸门约束。
   */
  allowFlowPseudo?: boolean;
}

/**
 * 容差 0.6px。
 *
 * rect 采集时保留 1 位小数，两个节点的坐标各自最多带 0.05px 舍入误差，
 * 相减后 ≤ 0.1px；实测 flex+gap 复现的最大偏差 0.2px。留 3 倍余量。
 */
const TOL = 0.6;

/**
 * 只认显式 px 值：`auto`、`100%`、`normal` 一律当 0。
 *
 * 不能直接用 parseFloat —— `parseFloat("auto")` 是 NaN，NaN 参与比较全是 false，
 * 会让「溢出检查」静默失效（fail-open），这是最危险的错法。
 */
const px = (v?: string): number => (v && v.endsWith("px") ? parseFloat(v) : 0);

/**
 * 节点下标 → 直子节点下标（文档顺序）。`node.parent` 就是数组下标。
 *
 * 根节点（parent = null）不进任何 children 列表：它们的参照系是 #kage-root，
 * 顶层不做 flex 收拢，保持与 D3 基线逐字节一致。
 */
export function buildChildIndex(nodes: KageNode[]): number[][] {
  const kids: number[][] = Array.from({ length: nodes.length }, () => []);
  for (let i = 0; i < nodes.length; i++) {
    const p = (nodes[i] as KageNode).parent;
    if (p === null || p < 0 || p >= nodes.length) continue;
    (kids[p] as number[]).push(i);
  }
  return kids;
}

/** 伪元素是否「参与流」：position 为 static / relative / 缺失都算 */
function isFlowPseudo(pse: { style: Record<string, string> } | undefined): boolean {
  if (!pse) return false;
  const pos = pse.style["position"];
  return pos !== "absolute" && pos !== "fixed";
}

interface Attempt {
  plan: FlexPlan;
}

/**
 * 单个父节点在指定方向上的可转换性判定（§1 的 R1~R10）。
 * 通过返回 plan，不通过返回拒因。
 */
function tryDir(
  nodes: KageNode[],
  children: number[],
  parentIdx: number,
  dir: FlexDir,
  tol: number,
): Attempt | FlexReject {
  const p = nodes[parentIdx] as KageNode;
  const [x0, y0, w, h] = p.rect;

  const M = (r: Rect): number => (dir === "row" ? r[0] : r[1]); // 主轴起点
  const N = (r: Rect): number => (dir === "row" ? r[1] : r[0]); // 交叉轴起点
  const MS = (r: Rect): number => (dir === "row" ? r[2] : r[3]); // 主轴尺寸
  const NS = (r: Rect): number => (dir === "row" ? r[3] : r[2]); // 交叉轴尺寸

  // 父内容盒：border box 内缩边框。padding 边界才是子项可以贴合的最近边。
  const bl = px(p.style["border-left-width"]);
  const bt = px(p.style["border-top-width"]);
  const br = px(p.style["border-right-width"]);
  const bb = px(p.style["border-bottom-width"]);
  const cx = x0 + bl;
  const cy = y0 + bt;
  const ex = x0 + w - br;
  const ey = y0 + h - bb;

  const oM = dir === "row" ? cx : cy;
  const oN = dir === "row" ? cy : cx;
  const eM = dir === "row" ? ex : ey;
  const eN = dir === "row" ? ey : ex;

  // 主轴升序 = 渲染顺序。文档顺序与视觉顺序不一致时（如 flex-direction:row-reverse、
  // 负 margin 把后者拉到前面）这一步就是唯一的校正点。Array.sort 稳定，等距时保文档序。
  const sorted = [...children].sort((a, b) => M((nodes[a] as KageNode).rect) - M((nodes[b] as KageNode).rect));

  // R6 交叉轴起点齐平：单一 align-items + padding 只能表达「都贴同一条线」
  const n0 = N((nodes[sorted[0] as number] as KageNode).rect);
  for (const i of sorted) {
    const d = N((nodes[i] as KageNode).rect) - n0;
    if (Math.abs(d) > tol) {
      return {
        parentIdx,
        reason: "cross-not-aligned",
        detail: `dir=${dir} 交叉轴起点 ${n0} vs ${n0 + d}（差 ${d.toFixed(2)} > ${tol}）`,
      };
    }
  }

  // R7 主轴间距统一：CSS gap 只能一个值
  let gap: number | null = null;
  for (let k = 1; k < sorted.length; k++) {
    const a = (nodes[sorted[k - 1] as number] as KageNode).rect;
    const b = (nodes[sorted[k] as number] as KageNode).rect;
    const g = M(b) - (M(a) + MS(a));
    if (gap === null) {
      gap = g;
      continue;
    }
    if (Math.abs(g - gap) > tol) {
      return {
        parentIdx,
        reason: "gap-not-uniform",
        detail: `dir=${dir} 间距 ${gap.toFixed(2)} vs ${g.toFixed(2)}（差 ${Math.abs(g - gap).toFixed(2)} > ${tol}）`,
      };
    }
  }
  // gap < 0 无法用 CSS gap 表达（gap 不接受负值）；重叠布局只能绝对定位还原
  if (gap === null || gap < -tol) {
    return {
      parentIdx,
      reason: "gap-not-uniform",
      detail: `dir=${dir} gap=${gap === null ? "n/a" : gap.toFixed(2)}（负值无法用 CSS gap 表达）`,
    };
  }

  // R8 padding 不能为负：起点在内容盒外，说明前面有被剪掉/绝对定位的占位兄弟
  const padMain = M((nodes[sorted[0] as number] as KageNode).rect) - oM;
  const padCross = n0 - oN;
  if (padMain < -tol || padCross < -tol) {
    return {
      parentIdx,
      reason: "needs-negative-padding",
      detail: `dir=${dir} padMain=${padMain.toFixed(2)} padCross=${padCross.toFixed(2)}`,
    };
  }

  // R9/R10 子项不得溢出内容盒：溢出必须靠 overflow:hidden 裁切，与 §7「移除容器 overflow」冲突
  const last = (nodes[sorted[sorted.length - 1] as number] as KageNode).rect;
  const mainEnd = M(last) + MS(last);
  if (mainEnd > eM + tol) {
    return {
      parentIdx,
      reason: "overflow-content",
      detail: `dir=${dir} 主轴末端 ${mainEnd.toFixed(2)} > 内容盒 ${eM.toFixed(2)}`,
    };
  }
  for (const i of sorted) {
    const r = (nodes[i] as KageNode).rect;
    const crossEnd = N(r) + NS(r);
    if (crossEnd > eN + tol) {
      return {
        parentIdx,
        reason: "overflow-content",
        detail: `dir=${dir} 子项 ${i} 交叉轴末端 ${crossEnd.toFixed(2)} > 内容盒 ${eN.toFixed(2)}`,
      };
    }
  }

  return {
    plan: {
      parentIdx,
      dir,
      gap,
      padMain,
      padCross,
      items: sorted,
      savedDecls: sorted.length * 2,
    },
  };
}

const isPlan = (v: Attempt | FlexReject): v is Attempt => "plan" in v;

/**
 * 布局推断：逐父节点试 row → column，全部通过才产出 FlexPlan。
 *
 * 任何不确定都拒绝（拒因进 rejects，容器保持绝对定位平铺 = D3 基线）。
 * 纯函数、零 IO；不修改入参。
 *
 * @param nodes 完整树（**不是**剪枝后的子集）：交叉轴齐平、间距均匀都要看全量直子项
 * @param kept  哪些下标会被真正渲染（剪枝结果）。不在集合里的子项不参与推断
 */
export function planLayout(
  nodes: KageNode[],
  kept: ReadonlySet<number>,
  options: LayoutOptions = {},
): LayoutPlan {
  const tol = options.tol ?? TOL;
  const allowFlowPseudo = options.allowFlowPseudo ?? false;

  const flex = new Map<number, FlexPlan>();
  const rejects: FlexReject[] = [];
  const kids = buildChildIndex(nodes);

  for (let parentIdx = 0; parentIdx < nodes.length; parentIdx++) {
    // 只有会被渲染的父节点才值得推断；否则它的子项本来就没有父盒可贴
    if (!kept.has(parentIdx)) continue;

    const p = nodes[parentIdx] as KageNode;
    // R12：只看会被渲染的直子项 —— 留一个不渲染的子项会在流里留空洞
    const children = (kids[parentIdx] as number[]).filter((i) => kept.has(i));

    // R1
    if (children.length < 2) {
      rejects.push({
        parentIdx,
        reason: "too-few-items",
        detail: `保留直子项 ${children.length} 个`,
      });
      continue;
    }

    // R2 grid 与 flex 语义不同源；inline 会被 blockify；contents 的盒子本来就不存在
    const disp = p.style["display"];
    if (disp === "grid" || disp === "inline" || disp === "contents") {
      rejects.push({ parentIdx, reason: "parent-display", detail: `display=${disp}` });
      continue;
    }

    // R3 rect 已是变换后的视觉边界，再叠一次布局 = 偏两次
    const transform = p.style["transform"];
    if (transform && transform !== "none") {
      rejects.push({ parentIdx, reason: "parent-transform", detail: `transform=${transform}` });
      continue;
    }

    // R4/R5 子项必须在流内、且不靠 z-index 撑层叠顺序
    let childReject: FlexReject | null = null;
    for (const i of children) {
      const c = nodes[i] as KageNode;
      const pos = c.style["position"];
      if (pos === "absolute" || pos === "fixed") {
        // 不在流内的子项一旦进流就会占位，把整行其它子项挤位移
        childReject = { parentIdx, reason: "child-out-of-flow", detail: `子项 ${i} position=${pos}` };
        break;
      }
      const z = c.style["z-index"];
      if (z && z !== "auto" && z !== "0") {
        childReject = { parentIdx, reason: "child-z-index", detail: `子项 ${i} z-index=${z}` };
        break;
      }
    }
    if (childReject) {
      rejects.push(childReject);
      continue;
    }

    // R11 流内伪元素没有独立 rect（transpile 复用父 rect），进流就得靠 computed 尺寸猜位置。
    // 默认放弃整个容器转换，伪元素回落为绝对装饰。
    if (!allowFlowPseudo) {
      const flowWhich = (["before", "after"] as const).find((w) => isFlowPseudo(p.pse?.[w]));
      if (flowWhich) {
        rejects.push({
          parentIdx,
          reason: "flow-pseudo-no-size",
          detail: `::${flowWhich} 参与流但无独立 rect（position=${p.pse?.[flowWhich]?.style["position"] ?? "static"}）`,
        });
        continue;
      }
    }

    // row 优先、column 兜底。两个方向都要试：纵向堆叠的容器在 row 下必然
    // 交叉轴不齐（y 各不相同），直接 return 会让 column 永远不可达。
    // 两向皆败时以 row 的拒因为口径 —— row 是第一优先假设，它的失败最能说明
    // 「这块本来想横向排」而间距/对齐不满足，是收紧判据时最该先看的那一类。
    const rowTry = tryDir(nodes, children, parentIdx, "row", tol);
    if (isPlan(rowTry)) {
      flex.set(parentIdx, rowTry.plan);
      continue;
    }
    const colTry = tryDir(nodes, children, parentIdx, "column", tol);
    if (isPlan(colTry)) {
      flex.set(parentIdx, colTry.plan);
      continue;
    }
    rejects.push(rowTry);
  }

  const rejected: Record<string, number> = {};
  for (const r of rejects) rejected[r.reason] = (rejected[r.reason] ?? 0) + 1;

  let itemsInFlow = 0;
  let leftTopSaved = 0;
  for (const plan of flex.values()) {
    itemsInFlow += plan.items.length;
    leftTopSaved += plan.savedDecls;
  }

  return {
    flex,
    rejects,
    stats: {
      containersConverted: flex.size,
      itemsInFlow,
      leftTopSaved,
      rejected,
    },
  };
}
