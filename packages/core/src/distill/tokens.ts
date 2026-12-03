import {
  deltaE,
  generateScale,
  isNeutral,
  parseColor,
  rgbToOklch,
  toHex,
  type Oklch,
  type Rgb,
} from "./color";
import type { KageNode } from "../ir/schema";

/**
 * 令牌提取：从采集快照反推设计系统。
 *
 * 核心原则（每一条都是被数据逼出来的）：
 *
 * 1. **不要硬套栅格**。实测 4px 栅格的严格命中率只有 28.8%（apple）~ 77.3%
 *    （element-plus）。强行吸附会把 11px 变成 12px、7px 变成 8px，
 *    产物就与原站不一样了。所以命中率低的站点必须**降级为频次 Top N**。
 *
 * 2. **颜色用 OKLCH + ΔE 聚类**，不用 RGB 距离。RGB 距离与感知不符，
 *    会把「黑与深灰」判为不同色、把「亮黄与亮绿」判为同色。
 *
 * 3. **中性色与品牌色分族**。色度 c < 0.04 归为中性灰阶，其余按色相分族。
 *    混在一起会让「色板」变成 30 个孤立色点，人看不出体系。
 *
 * 4. **每个令牌必须带 usage（引用次数）与 confidence**。
 *    只用了 1 次的颜色很可能是一次性装饰，不该进设计系统；
 *    但也不能直接丢——下游要能据此判断「这个令牌可信吗」。
 */

/** 一个提取出的令牌 */
export interface Token {
  /** 语义名，如 primary-500 / body / space-4 / radius-md / shadow-sm */
  name: string;
  /** 原始值（CSS 可用形式）。颜色为 hex，尺寸为数字 px */
  value: string;
  /** 被引用的次数，用于排序与置信度 */
  usage: number;
  /** 0~1。1 = 高置信（多次使用且聚类紧），低值表示「可能是噪音」 */
  confidence: number;
  /** 同族的原始值（去重前），便于回溯「这个令牌是怎么聚出来的」 */
  rawValues?: string[];
}

export interface ColorToken extends Token {
  oklch: [number, number, number];
  /** 色阶（仅品牌色有；中性色按灰阶排列） */
  scale?: Array<{ step: number; hex: string }>;
}

export interface TypographyToken extends Token {
  family: string;
  size: number;
  weight: number;
  lineHeight: number;
  letterSpacing: number;
  /** 语义档位：display / h1~h6 / body / caption */
  role: string;
}

export interface SpacingToken extends Token {
  px: number;
}

export interface RadiusToken extends Token {
  px: number;
}

export interface ShadowToken extends Token {
  layers: number;
}

export interface DesignSystem {
  /** 数据来源与提取时的判断依据，便于人工复核 */
  meta: {
    source: string;
    extractedAt: string;
    nodeCount: number;
    /** 各维度的提取策略与实际覆盖率，是「这套令牌可不可信」的直接证据 */
    strategy: {
      spacing: {
        mode: "grid" | "frequency";
        base: number;
        /** 全量命中率，仅作参考；判据用的是 top5Coverage */
        coverage: number;
        /** 用量最大的 5 个值的栅格命中率，这才是判据 */
        top5Coverage: number;
      };
      color: { clusterThreshold: number; neutralCount: number; brandFamilies: number };
    };
  };
  colors: ColorToken[];
  typography: TypographyToken[];
  spacing: SpacingToken[];
  radius: RadiusToken[];
  shadows: ShadowToken[];
  /** 无法归类但高频出现的值，供人工判断是否漏了维度 */
  leftovers: { colors: string[]; spacing: string[] };
}

export interface ExtractOptions {
  /** ΔE 聚类阈值。0.02 是「肉眼几乎无法区分」的经验边界 */
  colorThreshold?: number;
  /** 间距栅格基准；命中率低于 coverageGate 时自动降级为频次模式 */
  gridBase?: number;
  /** 栅格命中率门槛（0~1）。低于此值降级 */
  coverageGate?: number;
  /** 频次模式下取前 N 个值 */
  frequencyTopN?: number;
  /** usage 低于此值的令牌丢弃（一次性装饰不该进设计系统） */
  minUsage?: number;
  /**
   * grid 模式下是否补收「高频但不守栅格」的值。
   *
   * 默认 false：`kage tokens` 面向人工看色板，「18px 用了 82 次但不是 4 的倍数」
   * 展示出来会让人困惑——它确实不是设计系统的刻度。
   *
   * 但**产物令牌化必须开启**：产物里那个 18px 是真实存在的声明，若不收录，
   * 同一个元素的 padding 会出现「padding-right:var(--space-6) +
   * padding-top:18px」的不对称——实测 vuejs 内页有 22 处，一周后没人看得懂。
   * 宁可给它一个 `space-x18` 之名，也别留半令牌半字面值的割裂。
   */
  includeFrequent?: boolean;
  /** includeFrequent 开启时，非栅格值被收录的用量门槛 */
  frequentMinUsage?: number;
}

const DEFAULTS: Required<ExtractOptions> = {
  colorThreshold: 0.02,
  gridBase: 4,
  // 实测：apple 88.7% / element-plus 91.8% / people 79.2% / vuejs 73.8%
  // 取 0.80 —— 让 apple 与 element-plus 走栅格，vuejs 与 people 走频次。
  // 这个阈值不是拍的：低于 80% 说明该站点没有严格的栅格体系，
  // 硬套反而失真（已实测 4px 严格命中率仅 28.8%）。
  coverageGate: 0.8,
  frequencyTopN: 10,
  minUsage: 2,
  includeFrequent: false,
  frequentMinUsage: 4,
};

/** 从 style 里收集某类属性的所有取值与引用次数 */
function collectValues(
  nodes: KageNode[],
  keys: string[] | ((key: string) => boolean),
): Map<string, number> {
  const match = typeof keys === "function" ? keys : (k: string) => keys.includes(k);
  const map = new Map<string, number>();
  for (const node of nodes) {
    for (const [key, value] of Object.entries(node.style)) {
      if (!match(key)) continue;
      if (!value) continue;
      map.set(value, (map.get(value) ?? 0) + 1);
    }
  }
  return map;
}

const px = (v: string): number | null => {
  if (!v.endsWith("px")) return null;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------- 颜色

interface ColorCluster {
  rgb: Rgb;
  oklch: Oklch;
  usage: number;
  raw: Set<string>;
}

/**
 * 颜色聚类：把所有出现过的颜色按 ΔE 归并，返回按使用量降序的簇。
 * 用「与已有簇逐一比较取最近」的贪心聚合——颜色种类只有几十个，
 * 不需要 k-means，贪心结果稳定且可复现（这点比聚类质量更重要）。
 */
function clusterColors(colors: Map<string, number>, threshold: number): ColorCluster[] {
  const clusters: ColorCluster[] = [];
  const sorted = [...colors.entries()].sort((a, b) => b[1] - a[1]);

  for (const [raw, usage] of sorted) {
    const rgb = parseColor(raw);
    if (!rgb) continue;
    // 完全透明的不算颜色（rgba(0,0,0,0) 是「没有背景」）
    if (rgb.a === 0) continue;
    const oklch = rgbToOklch(rgb);

    let best: ColorCluster | null = null;
    let bestDist = Infinity;
    for (const c of clusters) {
      const d = deltaE(oklch, c.oklch);
      if (d < threshold && d < bestDist) {
        best = c;
        bestDist = d;
      }
    }
    if (best) {
      // 簇的代表色取「用量最大的那个原始值」，不取平均——
      // 平均会造出一个站点里从未出现过的颜色，反而更难对上。
      best.usage += usage;
      best.raw.add(raw);
    } else {
      clusters.push({ rgb, oklch, usage, raw: new Set([raw]) });
    }
  }
  return clusters.sort((a, b) => b.usage - a.usage);
}

/** 按亮度排序生成中性色语义名（bg / surface / border / muted / text / heading） */
function neutralName(index: number, total: number, l: number): string {
  // 从亮到暗命名，因为设计系统里浅色底占多数，从 bg 往下延更符合阅读习惯
  const fromLight = total - 1 - index;
  const ratio = total <= 1 ? 0 : fromLight / (total - 1);
  if (l > 0.95) return "white";
  if (l < 0.12) return "black";
  if (ratio > 0.82) return "bg-subtle";
  if (ratio > 0.62) return "bg-muted";
  if (ratio > 0.42) return "border";
  if (ratio > 0.22) return "text-muted";
  return "text";
}

function extractColors(
  nodes: KageNode[],
  threshold: number,
  minUsage: number,
): { colors: ColorToken[]; neutralCount: number; brandFamilies: number; leftovers: string[] } {
  const raw = collectValues(nodes, (k) => {
    if (k === "color" || k === "background-color") return true;
    return k.startsWith("border-") && k.endsWith("-color");
  });
  const clusters = clusterColors(raw, threshold);

  const neutrals = clusters.filter((c) => isNeutral(c.oklch));
  const brands = clusters.filter((c) => !isNeutral(c.oklch));

  const colors: ColorToken[] = [];

  // 中性色：按亮度排序，命名成 bg / border / text 一类的语义档
  neutrals.sort((a, b) => b.oklch.l - a.oklch.l);
  neutrals.forEach((c, i) => {
    if (c.usage < minUsage) return;
    const name = neutralName(i, neutrals.length, c.oklch.l);
    // 同名时加序号避免覆盖（如两个 text 档）
    const dup = colors.filter((x) => x.name === name).length;
    colors.push({
      name: dup ? `${name}-${dup + 1}` : name,
      value: toHex(c.rgb),
      usage: c.usage,
      // 置信度：使用次数越多越可信；同时「簇内原始值越少」说明聚类越干净
      confidence: Math.min(1, Math.round((c.usage / 20) * (1 / Math.max(1, c.raw.size * 0.5)) * 100) / 100),
      oklch: [round(c.oklch.l), round(c.oklch.c), Math.round(c.oklch.h)],
      rawValues: [...c.raw],
    });
  });

  // 品牌色：按彩度×用量排序（彩度高的更可能是品牌主色），生成色阶
  brands.sort((a, b) => b.oklch.c * b.usage - a.oklch.c * a.usage);
  brands.forEach((c, i) => {
    if (c.usage < minUsage) return;
    const name = i === 0 ? "primary" : `accent-${i}`;
    const scale = generateScale(c.oklch);
    // 找出原始色在色阶里最接近哪一档
    let bestStep = 500;
    let bestDist = Infinity;
    for (const s of scale) {
      const d = deltaE(c.oklch, s.oklch);
      if (d < bestDist) {
        bestDist = d;
        bestStep = s.step;
      }
    }
    colors.push({
      name: `${name}-${bestStep}`,
      value: toHex(c.rgb),
      usage: c.usage,
      confidence: Math.min(1, Math.round((c.usage / 10) * 100) / 100),
      oklch: [round(c.oklch.l), round(c.oklch.c), Math.round(c.oklch.h)],
      scale: scale.map((s) => ({ step: s.step, hex: s.hex })),
      rawValues: [...c.raw],
    });
  });

  // 低频颜色留档，供人工判断是否漏了维度
  const leftovers = clusters
    .filter((c) => c.usage < minUsage)
    .slice(0, 10)
    .map((c) => toHex(c.rgb));

  return {
    colors: colors.sort((a, b) => b.usage - a.usage),
    neutralCount: neutrals.length,
    brandFamilies: brands.length,
    leftovers,
  };
}

const round = (n: number, digits = 3): number => Number(n.toFixed(digits));
/** 保留 2 位小数且去掉多余的 0（10.40 → 10.4） */
const round2 = (n: number): string => String(Math.round(n * 100) / 100);

/**
 * 非栅格值的令牌命名。
 *
 * 直接用数值命名会得到 `space-x1-95`（1.95px）这种读不出来的东西——
 * 看着像「1 到 95」。按用途分段命名，人一眼能猜到这里是干嘛的：
 *
 * - < 2px：亚像素微调（对齐修正、描边占位），叫 `hairline`
 * - 2~4px：小间距，叫 `space-xs`
 * - 其余：`space-off-<值>`，明确它不在刻度体系里
 */
function offGridName(px: number): string {
  // 只在「恰好等于典型值」时才用语义名，否则会撞名：
  // 1px 与 1.95px 都 < 2，若都叫 hairline，后一个会覆盖前一个的变量定义。
  if (px <= 1) return "space-hairline";
  if (px <= 2) return "space-2xs";
  if (px < 4) return `space-off-${round2(px).replace(".", "p")}`;
  return `space-off-${round2(px).replace(".", "p")}`;
}

// ---------------------------------------------------------------- 字体

/** 字号 → 语义档位。按字号降序映射，因为设计系统的字阶就是按大小命名的 */
function typeRole(rank: number, total: number): string {
  if (rank === 0) return "display";
  if (rank === total - 1) return "caption";
  // 中间档按 h1~h6 顺延，超出则用 body
  if (rank <= 6) return `h${rank}`;
  return "body";
}

function extractTypography(nodes: KageNode[], minUsage: number): TypographyToken[] {
  // 五元组聚类：字体、字号、字重、行高、字距。这五项共同决定一段文字的视觉
  const groups = new Map<string, { count: number; sample: KageNode }>();
  for (const node of nodes) {
    const s = node.style;
    const size = s["font-size"];
    if (!size) continue;
    // 没有文本的容器不算排版样本（它继承来的字号不代表设计意图）
    const hasText = !!node.text?.trim();
    const key = [
      s["font-family"] ?? "",
      size,
      s["font-weight"] ?? "400",
      s["line-height"] ?? "normal",
      s["letter-spacing"] ?? "0",
    ].join("|");
    const cur = groups.get(key);
    if (cur) {
      // 有文本的样本权重更高：它才是真正的排版使用场景
      cur.count += hasText ? 3 : 1;
    } else {
      groups.set(key, { count: hasText ? 3 : 1, sample: node });
    }
  }

  const entries = [...groups.entries()]
    .map(([key, v]) => {
      const [family, size, weight, lineHeight, letterSpacing] = key.split("|");
      return {
        family: (family ?? "").split(",")[0]?.replace(/["']/g, "").trim() ?? "",
        size: Number.parseFloat(size ?? "0"),
        weight: Number.parseInt(weight ?? "400", 10),
        lineHeightRaw: lineHeight ?? "normal",
        letterSpacing: Number.parseFloat(letterSpacing ?? "0") || 0,
        count: v.count,
      };
    })
    .filter((e) => e.size > 0)
    .sort((a, b) => b.size - a.size || b.count - a.count)
    .filter((e) => e.count >= minUsage);

  // 字号吸附：14.4px / 13.6px 这类来自 rem 换算的碎值，人设计时想的是 14 / 13。
  // 吸附到 0.5px 精度后再合并同值，否则字阶会出现「h6:14.4」这种不像人定的档位。
  const snap = (v: number) => Math.round(v * 2) / 2;
  const bySize = new Map<number, { count: number; entry: (typeof entries)[number] }>();
  for (const e of entries) {
    const key = snap(e.size);
    const cur = bySize.get(key);
    if (cur) cur.count += e.count;
    else bySize.set(key, { count: e.count, entry: { ...e, size: key } });
  }

  // 筛掉低频档：超过 8 档时按用量取前 8，但**最大字号必须留下**——
  // 否则 display 会被挤掉，字阶从「24/19/16...」开始，最大的 38px 消失，
  // 这正好抹掉了设计系统里最重要的那一档。
  let all = [...bySize.values()].sort((a, b) => b.entry.size - a.entry.size);
  if (all.length > 8) {
    const largest = all[0]!;
    const rest = all.slice(1).sort((a, b) => b.count - a.count).slice(0, 7);
    all = [largest, ...rest].sort((a, b) => b.entry.size - a.entry.size);
  }

  const sizes = all;
  // body 允许重复（正文字号本来就可能有两档，如 14 用于正文、12 用于表格），
  // 但重名会让下游无法引用，所以加序号。
  const roleCount = new Map<string, number>();
  return sizes.map((item, i) => {
    const e = item.entry;
    // 行高归一化为比值：`24px` / `16px` → 1.5。这是响应式的前提——
    // 固定 px 行高在字号变化时会崩，而设计系统一律用比值。
    const lhNum = Number.parseFloat(e.lineHeightRaw);
    const lineHeight =
      e.lineHeightRaw === "normal" || !Number.isFinite(lhNum)
        ? 1.5
        : e.lineHeightRaw.endsWith("px")
          ? round(lhNum / e.size, 2)
          : round(lhNum, 2);
    const baseRole = typeRole(i, sizes.length);
    const seen = (roleCount.get(baseRole) ?? 0) + 1;
    roleCount.set(baseRole, seen);
    const role = seen === 1 ? baseRole : `${baseRole}-${seen}`;
    return {
      name: role,
      value: `${e.size}px/${lineHeight}`,
      usage: item.count,
      confidence: Math.min(1, round(item.count / 30)),
      family: e.family,
      size: e.size,
      weight: e.weight,
      lineHeight,
      letterSpacing: e.letterSpacing,
      role,
    };
  });
}

// ---------------------------------------------------------------- 间距

/**
 * 间距提取：先试栅格，命中率不足则降级为频次 Top N。
 *
 * 两个判据都用过，最终选 top5 命中率而不是全量命中率：
 *
 * | 站点          | 全量   | top5   | 真实情况           |
 * |---------------|--------|--------|--------------------|
 * | element-plus  | 77.3%  | 100%   | 组件库，严格栅格   |
 * | vuejs-inner   | 57.0%  | 80.3%  | 有栅格             |
 * | people        | 38.9%  | 43.7%  | 无栅格（15/20/16） |
 * | apple         | 28.8%  | 20.6%  | 无栅格（11/7/9）   |
 *
 * 全量命中率被长尾噪音污染——apple 有大量 1~3px 的微调值，把主视觉的
 * 11px/7px 淹没了。top5 反映的是「用量最大的几个值是否守栅格」，
 * 这才是设计系统存在的直接证据。用 top5 判据后，两个真有栅格的站点
 * 都被正确识别，两个没有的都被正确降级。
 */
function extractSpacing(
  nodes: KageNode[],
  gridBase: number,
  coverageGate: number,
  topN: number,
  minUsage: number,
  includeFrequent: boolean,
  frequentMinUsage: number,
): {
  tokens: SpacingToken[];
  mode: "grid" | "frequency";
  coverage: number;
  top5Coverage: number;
  leftovers: string[];
} {
  const raw = collectValues(nodes, (k) => /^(margin|padding|gap)/.test(k));
  const counted: Array<{ px: number; raw: string; usage: number }> = [];
  for (const [value, usage] of raw) {
    const n = px(value);
    if (n === null || n <= 0) continue;
    counted.push({ px: n, raw: value, usage });
  }

  const total = counted.reduce((a, c) => a + c.usage, 0);
  // 栅格命中：值是基准的整数倍
  const onGrid = counted
    .filter((c) => c.px % gridBase === 0)
    .reduce((a, c) => a + c.usage, 0);
  const coverage = total === 0 ? 0 : onGrid / total;

  // 「主视觉」命中率：取累计用量覆盖到 50% 的那些值，判它们是否落在栅格上。
  //
  // 为什么不是固定的 topN：固定取 5 个会被「大量小值」挤占。实测构造过一个
  // 反例——16px(50次) 8px(40次) + 1/2/3px 各 30 次，top5 变成 50/40/30/30/30，
  // 命中率跌到 50%，把本来守栅格的站点误判成无栅格。固定 N 的问题在于它只看
  // 排名不看占比：30 次的小值可能只是噪音，却能与 50 次的主值平起平坐。
  //
  // 改成「累计覆盖 50% 用量的最小集合」后，判决依据变成「主导视觉的那几个值
  // 是否守栅格」，噪音再多也挤不进来。
  const sortedByUsage = [...counted].sort((a, b) => b.usage - a.usage);
  const need = total * 0.5;
  const dominant: typeof counted = [];
  let acc = 0;
  for (const c of sortedByUsage) {
    if (acc >= need) break;
    dominant.push(c);
    acc += c.usage;
  }
  const top5Total = dominant.reduce((a, c) => a + c.usage, 0);
  const top5OnGrid = dominant.filter((c) => c.px % gridBase === 0).reduce((a, c) => a + c.usage, 0);
  const top5Coverage = top5Total === 0 ? 0 : top5OnGrid / top5Total;

  if (top5Coverage >= coverageGate) {
    // 栅格模式：只保留基准倍数，按值升序生成 space-1 / space-2 …
    const byValue = new Map<number, number>();
    for (const c of counted) {
      if (c.px % gridBase !== 0) continue;
      byValue.set(c.px, (byValue.get(c.px) ?? 0) + c.usage);
    }
    // 栅格值：按基准倍数命名（space-1 / space-4…）
    //
    // 但倍数编号只在小值区间可读。`space-76`（304px，sidebar 留白）让人
    // 无从判断这是刻度还是特例——设计系统里 76 这个编号不存在。
    // 约定：倍数 ≤ 32（即 ≤128px）用编号，超出改用 `space-wide-<倍>`，
    // 明确它属于「大块留白」而非刻度的第 76 档。
    const gridTokens = [...byValue.entries()]
      .filter(([, usage]) => usage >= minUsage)
      .sort((a, b) => a[0] - b[0])
      .map(([value, usage]) => {
        const step = value / gridBase;
        const name = step <= 32 ? `space-${step}` : `space-wide-${step}`;
        return {
          name,
          value: `${value}px`,
          usage,
          confidence: Math.min(1, round(usage / 50)),
          px: value,
        };
      });

    // 非栅格但高频的值：产物令牌化时必须收录，否则同一元素的 padding
    // 会一半 var() 一半字面值（实测 vuejs 内页 22 处）。
    // 命名用 `space-x<值>` 与栅格刻度区分开——它不属于刻度体系，
    // 但确实是产物里的真实值，需要一个名字。
    let extraTokens: typeof gridTokens = [];
    if (includeFrequent) {
      const frequent = counted
        .filter((c) => c.px % gridBase !== 0 && c.usage >= frequentMinUsage)
        .sort((a, b) => b.usage - a.usage);
      const seen = new Set<number>();
      extraTokens = frequent
        .filter((c) => (seen.has(c.px) ? false : (seen.add(c.px), true)))
        .map((c) => ({
          name: offGridName(c.px),
          value: c.raw,
          usage: c.usage,
          confidence: Math.min(1, round(c.usage / 50)),
          px: c.px,
        }))
        .sort((a, b) => a.px - b.px);
    }

    const tokens = [...gridTokens, ...extraTokens].sort((a, b) => a.px - b.px);
    const kept = new Set([...byValue.keys()]);
    const leftovers = counted
      .filter((c) => !kept.has(c.px))
      .sort((a, b) => b.usage - a.usage)
      .slice(0, 10)
      .map((c) => c.raw);
    return { tokens, mode: "grid", coverage, top5Coverage, leftovers };
  }

  // 频次模式：不做任何吸附，取用最多的 N 个原值
  const tokens = counted
    .sort((a, b) => b.usage - a.usage)
    .slice(0, topN)
    .filter((c) => c.usage >= minUsage)
    .sort((a, b) => a.px - b.px)
    .map((c, i) => ({
      name: `space-${i + 1}`,
      value: c.raw,
      usage: c.usage,
      confidence: Math.min(1, round(c.usage / 100)),
      px: c.px,
    }));
  return { tokens, mode: "frequency", coverage, top5Coverage, leftovers: [] };
}

// ---------------------------------------------------------------- 圆角 / 阴影

function extractRadius(nodes: KageNode[], minUsage: number): RadiusToken[] {
  const raw = collectValues(nodes, ["border-radius"]);
  const map = new Map<number, number>();
  for (const [value, usage] of raw) {
    // `4px 4px 0px 0px` 这类四角不同值的，取最大角值作为代表
    const parts = value.split(/\s+/).map(px).filter((n): n is number => n !== null);
    if (parts.length === 0) continue;
    const rep = Math.max(...parts);
    if (rep <= 0) continue;
    map.set(rep, (map.get(rep) ?? 0) + usage);
  }
  const sorted = [...map.entries()].sort((a, b) => a[0] - b[0]);
  const kept = sorted.filter(([, usage]) => usage >= minUsage);

  // 命名按「值的大小排序」定 sm/md/lg/xl，但 pill（全圆）单独命名且不占序号。
  // 之前用 filter 前的下标命名，导致 980px（pill）被叫成 radius-md，
  // 而真正的中等圆角反被挤掉——命名必须只看圆角本身的语义，不看它在数组里的位置。
  // pill 阈值取 100：设计系统里超过 100px 的圆角都是「全圆」（胶囊按钮/头像），
  // 原站常写成 980px / 9999px / 50% 这类等效值。用 999 会把 980px 漏判成 md。
  const nonPill = kept.filter(([value]) => value < 100);
  const labels = ["sm", "md", "lg", "xl"];
  return kept.map(([value, usage]) => {
    const idx = nonPill.findIndex(([v]) => v === value);
    // ⚠️ 超出预设档位（>xl）不能钳到 xl —— 否则第 5 档与第 4 档同名，
    // 下游 buildTokenVars 用值做 key 时会静默覆盖一个真实存在的圆角
    // （实测 5 档 → 只剩 4 个变量）。改为用数值命名，保证唯一。
    const name =
      value >= 100
        ? "radius-pill"
        : idx < labels.length
          ? `radius-${labels[idx]}`
          : `radius-${round2(value).replace(".", "p")}`;
    return {
      name,
      value: `${value}px`,
      usage,
      confidence: Math.min(1, round(usage / 10)),
      px: value,
    };
  });
}

function extractShadows(nodes: KageNode[], minUsage: number): ShadowToken[] {
  const raw = collectValues(nodes, ["box-shadow"]);
  const tokens: ShadowToken[] = [];
  const seen = new Map<string, number>();
  for (const [value, usage] of raw) {
    if (value === "none") continue;
    seen.set(value, (seen.get(value) ?? 0) + usage);
  }
  const sorted = [...seen.entries()].sort((a, b) => b[1] - a[1]);
  let shadowSeq = 0;
  sorted.forEach(([value, usage]) => {
    if (usage < minUsage) return;
    // 阴影层数 = 逗号分隔的段数（多层阴影是常见做法）
    const layers = value.split(/,(?![^(]*\))/).length;
    // 与圆角同理：>4 档时不能都叫 xl（会重名覆盖）。用序号命名保证唯一。
    const labels = ["sm", "md", "lg", "xl"];
    const name = shadowSeq < labels.length ? `shadow-${labels[shadowSeq]}` : `shadow-${shadowSeq + 1}`;
    shadowSeq++;
    tokens.push({
      name,
      value,
      usage,
      confidence: Math.min(1, round(usage / 3)),
      layers,
    });
  });
  return tokens;
}

// ---------------------------------------------------------------- 入口

export function extractDesignSystem(
  nodes: KageNode[],
  meta: { source: string },
  options: ExtractOptions = {},
): DesignSystem {
  const opts = { ...DEFAULTS, ...options };

  const colorResult = extractColors(nodes, opts.colorThreshold, opts.minUsage);
  const typography = extractTypography(nodes, opts.minUsage);
  const spacingResult = extractSpacing(
    nodes,
    opts.gridBase,
    opts.coverageGate,
    opts.frequencyTopN,
    opts.minUsage,
    opts.includeFrequent,
    opts.frequentMinUsage,
  );
  const radius = extractRadius(nodes, opts.minUsage);
  const shadows = extractShadows(nodes, opts.minUsage);

  return {
    meta: {
      source: meta.source,
      extractedAt: new Date().toISOString(),
      nodeCount: nodes.length,
      strategy: {
        spacing: {
          mode: spacingResult.mode,
          base: opts.gridBase,
          coverage: round(spacingResult.coverage),
          top5Coverage: round(spacingResult.top5Coverage),
        },
        color: {
          clusterThreshold: opts.colorThreshold,
          neutralCount: colorResult.neutralCount,
          brandFamilies: colorResult.brandFamilies,
        },
      },
    },
    colors: colorResult.colors,
    typography,
    spacing: spacingResult.tokens,
    radius,
    shadows,
    leftovers: {
      colors: colorResult.leftovers,
      spacing: spacingResult.leftovers,
    },
  };
}
