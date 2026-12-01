import type { KageNode } from "../ir/schema";

/**
 * 结构相似度（几何结构版）。
 *
 * ## 为什么不做「组件树编辑距离」，也不比 tag
 *
 * `docs/01 §7.7` 写的是「组件树编辑距离归一化」。但实测产物后必须先纠正一个
 * 方法论错误：**当前的直译器把所有元素都渲染成 `div`**。
 *
 * 实测 vuejs 内页：IR 有 1118 个节点（span 374 / a 189 / div 129 / p 110 / path 103），
 * 而产物 DOM 有 1064 个节点，**全部是 div（100%）**，零 span / 零 a / 零 p。
 *
 * 这不是 bug——这就是「像素级克隆」的本质：直译器保证每个盒子的位置尺寸颜色，
 * 但不保留语义标签（`<a>` 的可点击语义、`<p>` 的段落语义都在直译时丢了）。
 *
 * 所以拿「tag 多重集」比结构相似度是**测错了东西**：它测的是「语义保真度」，
 * 而这个能力当前产品压根不提供。用它会得出「tag 相似度 0.06」这种
 * 看起来像严重缺陷、实际是设计使然的假警报。
 *
 * ## 只比几何结构
 *
 * | 维度 | 算法 | 抓的是什么 |
 * |---|---|---|
 * | 节点数比 | min/max | 有没有大面积丢失/多出 → 1000 个节点丢成 100 个 |
 * | 深度分布 | 1 - 总变差距离 | 扁平化/嵌套异常 → D4 收拢是否真的生效 |
 *
 * 两维等权。**故意不含 tag**：语义标签的丢失是已知的既定行为，
 * 不该在「结构有没有坏」这个指标里重复扣分。
 *
 * 语义保真度（`<a>` 是否还是 `<a>`）属于另一个维度，将来做「组件化」时
 * 单独建指标，不与几何结构混算。
 */

export interface StructureStats {
  /** 节点总数 */
  count: number;
  /** tag → 出现次数 */
  tagCounts: Record<string, number>;
  /** depth → 出现次数 */
  depthCounts: Record<string, number>;
}

/** 从 IR 节点算结构统计 */
export function statsFromNodes(nodes: KageNode[]): StructureStats {
  const tagCounts: Record<string, number> = {};
  const depthCounts: Record<string, number> = {};
  for (const n of nodes) {
    const tag = n.tag.toLowerCase();
    tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
    const d = String(n.depth);
    depthCounts[d] = (depthCounts[d] ?? 0) + 1;
  }
  return { count: nodes.length, tagCounts, depthCounts };
}

/** 从产物 DOM 采集来的扁平 tag 列表 + 深度，算结构统计 */
export function statsFromTags(entries: Array<{ tag: string; depth: number }>): StructureStats {
  const tagCounts: Record<string, number> = {};
  const depthCounts: Record<string, number> = {};
  for (const e of entries) {
    const tag = e.tag.toLowerCase();
    tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
    const d = String(e.depth);
    depthCounts[d] = (depthCounts[d] ?? 0) + 1;
  }
  return { count: entries.length, tagCounts, depthCounts };
}

/** 节点数相似度：min/max。两边都空时视为 1（都没东西，结构一致） */
export function countSimilarity(a: number, b: number): number {
  if (a === 0 && b === 0) return 1;
  const max = Math.max(a, b);
  if (max === 0) return 1;
  return Math.min(a, b) / max;
}

/**
 * tag 多重集的 Jaccard 相似度：`Σ min(a_i, b_i) / Σ max(a_i, b_i)`。
 *
 * 用多重集（按出现次数）而非集合（只按种类），因为「3 个 div 变成 30 个 div」
 * 也是结构问题，集合 Jaccard 会完全看不出来。
 */
export function tagSimilarity(a: Record<string, number>, b: Record<string, number>): number {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let minSum = 0;
  let maxSum = 0;
  for (const k of keys) {
    const x = a[k] ?? 0;
    const y = b[k] ?? 0;
    minSum += Math.min(x, y);
    maxSum += Math.max(x, y);
  }
  if (maxSum === 0) return 1;
  return minSum / maxSum;
}

/**
 * 深度分布相似度：先各自归一化成占比向量，再算 `1 - ½·Σ|p_i - q_i|`。
 *
 * ## ⚠️ 这个函数**不用于** compareToIR
 *
 * 原因（实测得出）：IR 的 depth 是**原始 DOM 深度**（vuejs 内页最深 16 层），
 * 而产物的 depth 是 **D4 收拢后**的深度（最深 12 层）。两者不同恰恰是 D4 的
 * 设计目标——把平铺的绝对定位收进 flex 容器。拿它们比会得出「depth 相似度 0.42」
 * 这种把成功判成失败的结果。
 *
 * 保留此函数供「同一口径的两棵树」对比（例如两个版本的产物互比），
 * 但不进入 `compareToIR` 的总分。
 */
export function depthSimilarity(a: Record<string, number>, b: Record<string, number>): number {
  const totalA = Object.values(a).reduce((s, n) => s + n, 0);
  const totalB = Object.values(b).reduce((s, n) => s + n, 0);
  if (totalA === 0 && totalB === 0) return 1;
  if (totalA === 0 || totalB === 0) return 0;

  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let l1 = 0;
  for (const k of keys) {
    const p = (a[k] ?? 0) / totalA;
    const q = (b[k] ?? 0) / totalB;
    l1 += Math.abs(p - q);
  }
  return Math.min(1, Math.max(0, 1 - l1 / 2));
}

export interface StructureBreakdown {
  /**
   * 节点保留率：产物 DOM 节点数 / IR 节点数（>1 时取倒数）。
   * 抓「大面积丢节点」——实测 element-plus 252→140（0.556），
   * 说明小页面剪枝比例过高，这是真信号。
   */
  retention: number;
  /**
   * 结构组织度：产物里「深度 ≥3 的节点占比」。
   * 抓「到底有没有真的把节点组织起来」。
   *
   * ⚠️ 这个绝对值**不能直接当分**：源站本身很浅时（如 example.com，IR 最大深度仅 3），
   * 产物被拍平成 1 层是**正确结果**，但 org=0 会把它误判成「结构完全没组织」。
   * 打分请用 relativeOrganization。
   */
  organization: number;
  /**
   * 源站（IR）自身能达到的组织度 —— 分母。
   *
   * 由 IR 的 depth 分布算出：IR 里「深度≥3 的节点占比」。
   * 源站越扁平，这个值越小，产物的合理上限也越低。
   */
  irOrganization: number;
  /**
   * 相对组织度 = 产物组织度 / 源站可达组织度，用于打分。
   *
   * 实测对应关系：
   * | 站点 | IR可达 | 产物org | 相对 |
   * |---|---|---|---|
   * | example（源站仅 3 层） | 0.154 | 0.000 | 0.000（浅结构，不该扣） |
   * | vuejs-inner | 0.996 | 0.907 | 0.911 |
   * | apple | 0.989 | 0.788 | 0.797 |
   * | people | 0.977 | 0.202 | 0.207（真的没组织起来） |
   *
   * 保护规则：源站可达组织度 < 0.3 时视为「结构本就扁平」，相对值直接记 1.0，
   * 不对产物作要求。
   */
  relativeOrganization: number;
  /** 语义标签相似度，**仅参考不参与总分**（当前直译器全输出 div，必然≈0） */
  tagReference: number;
  /** retention 与 organization 等权平均 */
  total: number;
}

/**
 * 结构组织度：`深度 ≥ minDepth 的节点占比`。
 *
 * ## 为什么用这个而不是「与 IR 的 depth 分布比」
 *
 * 实测（同一站点、同一份 IR，只改布局模式）：
 *
 * | 布局 | 总节点 | 根层占比 | 深度≥3 占比 |
 * |---|---|---|---|
 * | absolute（平铺） | 1064 | **100%** | **0%** |
 * | flex（收拢） | 1064 | 3.7% | **90.1%** |
 *
 * 这个指标对「有没有真的组织起来」有完美区分度（0% vs 90%），
 * 而「与 IR 的原始 depth 分布比」不行——IR 的 depth 是原始 DOM 深度（16 层），
 * 产物的 depth 是 D4 收拢后的深度（12 层），两者不同恰恰是 D4 的目标。
 *
 * 归一化：直接取占比。因为平铺时占比为 0、完全组织时接近 1，区间天然合适。
 */
export function organizationScore(depthCounts: Record<string, number>, minDepth = 3): number {
  let total = 0;
  let deep = 0;
  for (const [d, n] of Object.entries(depthCounts)) {
    const depth = Number(d);
    total += n;
    if (depth >= minDepth) deep += n;
  }
  if (total === 0) return 1;
  return deep / total;
}

/**
 * 对比 IR 与产物 DOM 的结构。
 *
 * **只比两件事**：节点保留率、结构组织度。
 *
 * 不比 tag（全 div，语义丢失是既定设计）；
 * 不与 IR 的 depth 分布比（口径不同，D4 收拢会让 depth 变浅，那是优点不是缺点）。
 */
/**
 * 相对组织度的「源站本就扁平」阈值。
 *
 * 实测：example.com 的 IR 最大深度只有 3，深度≥3 的节点占 15.4%。
 * 这种页面在像素级克隆里本来就会被拍平成 1 层——不是缺陷，是唯一正确结果。
 * 阈值 0.3 的取法：低于它说明源站三层以上嵌套不超过三成，
 * 再要求产物「组织起来」等于要求凭空造层级。
 */
const FLAT_SOURCE_THRESHOLD = 0.3;

export function compareToIR(expected: StructureStats, actual: StructureStats): StructureBreakdown {
  const retention = countSimilarity(expected.count, actual.count);
  const organization = organizationScore(actual.depthCounts);
  const irOrganization = organizationScore(expected.depthCounts);
  const tagReference = tagSimilarity(expected.tagCounts, actual.tagCounts);

  // 相对组织度：源站扁平时不作要求（记 1），否则按比例
  const relativeOrganization =
    irOrganization < FLAT_SOURCE_THRESHOLD
      ? 1
      : Math.min(1, organization / irOrganization);

  // 打分用相对组织度，不用绝对组织度 —— 否则扁平页面必被判死
  const total = Math.round(((retention + relativeOrganization) / 2) * 1000) / 1000;
  return { retention, organization, irOrganization, relativeOrganization, tagReference, total };
}
