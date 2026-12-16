import type { KageNode } from "../ir/schema";
import { realBorder } from "../util/border";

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
  /** items.length × 2（省下的 left + top 两条声明，gross，不含容器新增成本） */
  savedDecls: number;
  /**
   * 交叉轴对齐，默认 `"start"`。
   *
   * T03 只产 `start`（= 当前的 R6 判据）；`center` / `end` 是 P2 的事（§6c）。
   * 字段现在就占位，免得 P2 放开三对齐时改类型签名波及 T03 的测试与调用点。
   * `start` 渲染时**不发** `align-items`（子项尺寸显式，normal≡stretch≡flex-start）。
   */
  align?: "start" | "center" | "end";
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
  /** gross：省下的 left + top 条数 = Σ items×2。不含容器自己新增的声明 */
  leftTopSaved: number;
  /**
   * 真实净声明变化：Σ(容器新增 cost − items×2)。负数 = 真的省了。
   *
   * 为什么必须和 leftTopSaved 并列：gross 只算省下的，没算容器自己要多写
   * `display:flex` / `flex-direction` / `gap` / `padding-left` / `padding-top`。
   * `column` + 2 item 的容器 cost 5 > 省 4，是**净亏**的，gross 口径会把它们
   * 算成「省了 4 条」。实测三站 gross 458/336/220 对应的 net 是 −197/−44/−43。
   */
  netDeclDelta: number;
  /** 净亏容器数（cost > items×2），排查用；这些容器按声明数算不划算但结构收拢有独立价值 */
  lossyContainers: number;
  rejected: Record<string, number>;
}

/**
 * flow 容器计划（docs/23 §3.3 方案 D）。
 *
 * 与 FlexPlan 的区别：flex 是「把兄弟节点收拢成一行/列」；
 * flow 是「把这个容器内部交还给浏览器文档流」——容器自身仍是绝对定位的盒子，
 * 但里面的文字与行内子元素按原 DOM 顺序内联输出，断行由浏览器算。
 */
export interface FlowPlan {
  parentIdx: number;
  /** 该容器里 k:'t' 文本段的字数合计（用于 stats 与净增核算） */
  chars: number;
}

export interface FlowReject {
  parentIdx: number;
  reason: string;
  detail: string;
}

export interface FlowStats {
  flowContainers: number;
  flowRuns: number;
  flowChars: number;
  rejected: Record<string, number>;
}

export interface LayoutPlan {
  flex: Map<number, FlexPlan>;
  rejects: FlexReject[];
  stats: LayoutStats;
  /** flow 容器计划（R20 T2）。默认空 Map，未启用时不影响既有行为 */
  flow: Map<number, FlowPlan>;
  flowRejects: FlowReject[];
  flowStats: FlowStats;
}

export interface LayoutOptions {
  /** 覆盖默认容差，单测与试验用 */
  tol?: number;
  /**
   * **P2 预留，本迭代不实现，传 true 也不会生效。**
   *
   * 设计意图（§6）：伪元素在 IR 里没有独立 rect（transpile 复用父 rect），
   * 只有 `position` 参与流且宽高为显式 px 时才可能在已知尺寸的前提下进流，
   * 排成 `items = [before, ...sorted, after]`。
   *
   * 本迭代刻意不实现：进流伪元素的 gap 贡献无法从 rect 推出来，只能猜，
   * 违反「宁可放弃转换也不猜错」。字段先占位，P2 实现时不必改类型签名、不波及 T03 测试。
   * 当前行为：无论传什么，带流内伪元素的容器一律被 R11 拒绝（fail-safe）。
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
 * 本迭代是否支持「伪元素进流」。恒为 false —— P2 才放开，见 LayoutOptions.allowFlowPseudo。
 * 单独常量而不是散在代码里，是为了 P2 打开时只有一个开关要翻。
 */
const flexPseudoSupported = false;

/**
 * 只认显式 px 值：`auto`、`100%`、`normal` 一律当 0。
 *
 * 不能直接用 parseFloat —— `parseFloat("auto")` 是 NaN，NaN 参与比较全是 false，
 * 会让「溢出检查」静默失效（fail-open），这是最危险的错法。
 */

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

/** 显式 px 尺寸才算「可复现」：`auto` / `100%` 都无法定位 */
const hasPxSize = (style: Record<string, string>): boolean =>
  !!style["width"]?.endsWith("px") && !!style["height"]?.endsWith("px");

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

  // 父内容盒：border box 内缩**真实存在**的边框。padding 边界才是子项可以贴合的最近边。
  //
  // 必须用 realBorder 而不是直接读 width：采集侧漏了 border-left/right-style，
  // 这种节点浏览器按 0 画（规范：style:none 时 width 计算值为 0）。这里若照扣 1px，
  // 派生的 padMain 会比真实小 1px，子项整体左移（QA 实测 vue 191/1003 个节点中招）。
  const bl = realBorder(p, "left");
  const bt = realBorder(p, "top");
  const br = realBorder(p, "right");
  const bb = realBorder(p, "bottom");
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
 * 转换成一个 flex 容器要多写几条声明（与 T03 的实际发码严格对应）。
 *
 * row：display:flex + gap + padding-left + padding-top = 4
 *   —— 不发 `flex-direction:row`（默认值）、不发 `align-items:flex-start`
 *      （子项尺寸显式时 normal≡stretch≡flex-start）、不发 `flex-wrap:nowrap`（默认值）、
 *      不发 `flex:0 0 auto`（R9/R10 已保证不溢出，shrink 不会触发）。
 * column：多一条 `flex-direction:column` = 5。
 *
 * 这个数字直接决定 netDeclDelta 的正负，写错一条就会把净亏看成净赚。
 */
export function containerDeclCost(dir: FlexDir): number {
  return dir === "row" ? 4 : 5;
}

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
    // 折叠面板初始隐藏，临时展开只为补采内容；不参与 flex 收拢，
    // 避免面板内的子项被重排（其位置由相对面板的绝对定位保持）。
    if (p.toggleHidden) continue;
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

    // 注：曾经想加「子项 display:inline 就拒绝」的闸门（§9 的 R-inline 预案），
    // A/B 实测否决了它 —— 粗口径（有 inline 就拒）丢掉 vue 8 个、people 16 个容器，
    // 细口径（≥2 inline 兄弟才拒）丢 8/1/15 个，两者对 diffPixels 的影响都在噪声内
    // （vue 反而差 24px / 0.009%，people 细口径差 378px、粗口径差 925px，而 abs 自身
    // 连跑两次就差 ~500px）。真正让像素退化的不是 inline，是 margin 双重计算
    // （见 transpile.ts renderNode 里 dropMargin 的注释）。所以这条判据不加。

    // R11 流内伪元素没有独立 rect（transpile 复用父 rect），进流就得靠 computed 尺寸猜位置。
    // §6：只有「参与流 + 有显式 px 宽高」才可能在 allowFlowPseudo 下进流；
    // 尺寸为 auto/百分比时无解 → 放弃整个容器转换，伪元素回落为绝对装饰。
    // 实测三站候选容器内的流内伪元素 100% 无显式尺寸（0/2/123）。
    //
    // 本迭代 allowFlowPseudo 不实现（见 LayoutOptions 注释）：进流伪元素的 gap 贡献
    // 无法从 rect 推出，只能猜。宁可如实拒绝，也不要「转换了但 items 里少了伪元素」
    // 那种静默错产物 —— 后者会在流里留下无法解释的间距。
    if (!allowFlowPseudo || !flexPseudoSupported) {
      const flowWhich = (["before", "after"] as const).find((w) => {
        const pse = p.pse?.[w];
        return isFlowPseudo(pse) && !hasPxSize(pse?.style ?? {});
      });
      const flowSized = (["before", "after"] as const).find((w) => {
        const pse = p.pse?.[w];
        return isFlowPseudo(pse) && hasPxSize(pse?.style ?? {});
      });
      const blocked = flowWhich ?? flowSized;
      if (blocked) {
        const pseStyle = p.pse?.[blocked]?.style ?? {};
        rejects.push({
          parentIdx,
          reason: "flow-pseudo-no-size",
          detail:
            `::${blocked} 参与流（position=${pseStyle["position"] ?? "static"}）` +
            `宽高 ${pseStyle["width"] ?? "auto"}×${pseStyle["height"] ?? "auto"}` +
            (flowWhich ? "" : "（有尺寸但本迭代不支持伪元素进流）"),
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
  let netDeclDelta = 0;
  let lossyContainers = 0;
  for (const plan of flex.values()) {
    itemsInFlow += plan.items.length;
    leftTopSaved += plan.savedDecls;
    const cost = containerDeclCost(plan.dir);
    if (cost > plan.savedDecls) lossyContainers++;
    netDeclDelta += cost - plan.savedDecls;
  }

  // ---- flow 计划（R20 T2）----
  // 互斥规则（docs/23 §3.5 T2）：
  //  - 已被 flex 选中的容器不再做 flow（避免两套排版模型打架）
  //  - flow 容器的子节点不进 flex items 判定（flow 是叶子形态，内部交给浏览器）
  const flow = new Map<number, FlowPlan>();
  const flowRejects: FlowReject[] = [];
  for (let idx = 0; idx < nodes.length; idx++) {
    if (!kept.has(idx)) continue;
    const node = nodes[idx] as KageNode;
    if (!node.flow) continue; // 采集端没标 flow 的，不猜
    // 折叠面板（toggleHidden）允许走 flow：面板内「直接文字 + 子元素」混排只有 flow 能还原
    // （普通分支 no.text 为空 → 直接文字丢失）。初始隐藏由类规则 display:none 与切换脚本保证。
    if (flex.has(idx)) {
      flowRejects.push({ parentIdx: idx, reason: "flex-wins", detail: "该容器已被 flex 收拢" });
      continue;
    }
    // 采集端已判定过白名单（display/overflow/子孙 inline 等），这里只做互斥与核算。
    // 判定逻辑的权威在采集端（同一套规则的字符串版），生成端不重复判定——
    // 若重复实现两份判定，必然漂移（docs/23 §3.5 T2 明说）。
    const tRuns = node.flow.runs.filter((r) => r.k === "t");
    const chars = tRuns.reduce((a, r) => a + (r.k === "t" ? r.s.length : 0), 0);
    flow.set(idx, { parentIdx: idx, chars });
  }
  const flowRejectedCount: Record<string, number> = {};
  for (const r of flowRejects) flowRejectedCount[r.reason] = (flowRejectedCount[r.reason] ?? 0) + 1;
  let flowRuns = 0;
  let flowChars = 0;
  for (const plan of flow.values()) {
    const node = nodes[plan.parentIdx] as KageNode;
    flowRuns += node.flow?.runs.length ?? 0;
    flowChars += plan.chars;
  }

  return {
    flex,
    rejects,
    stats: {
      containersConverted: flex.size,
      itemsInFlow,
      leftTopSaved,
      netDeclDelta,
      lossyContainers,
      rejected,
    },
    flow,
    flowRejects,
    flowStats: {
      flowContainers: flow.size,
      flowRuns,
      flowChars,
      rejected: flowRejectedCount,
    },
  };
}
