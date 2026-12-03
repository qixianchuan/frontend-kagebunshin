import type { CaptureResult, KageNode } from "../ir/schema";
import type { DesignSystem } from "../distill/tokens";

/**
 * 改造蓝图（`kage plan`）：把「一堆等宽 div」变成「AI 能读的组件清单」。
 *
 * ## 为什么需要它
 *
 * 像素级克隆的产物是这样的：每个节点一个 `.box-N` 类，样式全在 `css/style.css`。
 * 它**能看、能改单个值**，但人（和 AI）看不出「这 12 个 div 其实是同一张卡片」——
 * 于是「把它变成可维护的组件代码」这件事只能靠人肉眼归类，成本极高。
 *
 * 而 `capture.json` 里其实存着**原站类名**（`node.cls`，实测 element-plus 252 个节点
 * 有 92 个带），`el-card` 出现 3 次就是「这是一类组件」的直接证据。
 * 本模块就是把这份证据整理成 AI 可消费的清单。
 *
 * ## 与 dify 那类「脚手架 + AI 规划」的区别
 *
 * 不引入任何外部服务：输入是本地产物与快照，输出是一份 Markdown。
 * 判断全是**显式规则 + 可单测的纯函数**，不做「AI 猜」。
 * 真正的改造决策仍交给人（或人指挥的 AI），本模块只负责把事实摆清楚。
 *
 * ## 明确不做什么
 *
 * 不生成 React/Vue 代码。原因：从「绝对定位的盒子」推到「组件 + props + 布局约束」
 * 需要判断「哪些尺寸是设计意图、哪些是内容撑开的」，这属于设计决策，机器只能给候选。
 * 硬生成的组件代码看着像模像样，实际改不动 —— 比不给更糟。
 */

/** 一个「疑似重复组件」的分组 */
export interface ComponentGroup {
  /** 建议的组件名（kebab-case，取自原站类名词根） */
  name: string;
  /** 出现次数 */
  count: number;
  /** 涉及的节点 id（最多记 12 个，够人核对） */
  nodeIds: string[];
  /** 尺寸分布描述，如「约 320×180」或「320×180 / 320×240」 */
  sizeHint: string;
  /** 原站类名样例 */
  sourceClasses: string[];
  /**
   * 置信度 0~1。
   * - 1.0：类名词根 + 尺寸档完全一致（几乎确定是同一组件）
   * - 0.6：类名词根一致但尺寸不同（同组件不同内容量）
   * - 0.4：无原站类名，只靠 tag + 尺寸推断（弱证据）
   */
  confidence: number;
  /** 判定依据（给 AI/人复核用） */
  reason: string;
}

/** 页面骨架的一个区块 */
export interface SkeletonBlock {
  /** 区块名：优先用原站语义类名/tag，退化时用「区块 N」 */
  label: string;
  tag: string;
  /** 相对页面顶部的纵向位置与高度 */
  top: number;
  height: number;
  /** 该区块下可见文字的首句（截断 40 字），帮助 AI 判断这是「导航」还是「页脚」 */
  textSample: string;
  /** 子节点数（含全部后代） */
  descendantCount: number;
}

export interface RebuildPlan {
  sourceUrl: string;
  title: string;
  nodeCount: number;
  /** 页面尺寸 */
  page: { width: number; height: number };
  /** 骨架区块（按 top 升序，只取顶层可见区块） */
  skeleton: SkeletonBlock[];
  /** 疑似重复组件，按 count 降序 */
  components: ComponentGroup[];
  /** 设计令牌摘要（若有） */
  tokens: {
    spacing: string[];
    colors: string[];
    typography: string[];
    radius: string[];
    shadows: string[];
  } | null;
  /** 无法还原 / 需人工处理的项（**必须如实列出，不粉饰**） */
  limitations: string[];
  /** 统计：有多少节点带原站类名（证据强度） */
  evidence: { withClass: number; total: number };
}

// ---------------------------------------------------------------- 类名词根

/**
 * 不作为「组件候选」的 tag。
 *
 * 实测教训（R60）：第一版把 `path` / `rect` / `circle` 也当组件，结果
 * element-plus 的 Top 组件是「**path-group × 83**」——那是 SVG 图形基元
 * （图标内部的路径），不是可复用组件。把它们列进蓝图只会淹没真正的信号。
 *
 * 同理排除表格原生单元格、文本内联元素：它们由父组件组合，不该独立成组件。
 */
const NON_COMPONENT_TAGS = new Set([
  "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "g", "defs", "use", "symbol",
  "tr", "td", "th", "thead", "tbody", "li", "br", "hr",
  "span", "b", "i", "em", "strong", "small", "code", "label",
]);

/** 纯工具类（不含语义），不参与组件命名 */
const UTILITY_RE =
  /^(is-|has-|js-|flex$|grid$|block$|inline|hidden$|relative$|absolute$|fixed$|sticky$|w-|h-|px-|py-|pt-|pb-|pl-|pr-|mx-|my-|mt-|mb-|ml-|mr-|p-|m-|gap-|text-|bg-|border-|rounded-|shadow-|z-|opacity-|overflow-|transition|duration-|ease-|hover:|focus:|active:|md:|lg:|sm:|xl:|dark:)/i;

/**
 * 从原站类名里提取「语义词根」。
 *
 * 规则（显式，逐条可单测）：
 * 1. 按空白拆词
 * 2. 丢掉纯工具类（Tailwind 式 `px-4` / `is-active` / `md:flex` …）
 * 3. BEM：`el-card__body` → 词根 `el-card`（部件与组件同族，不该算两个组件）
 * 4. 取第一个剩余的；都没有 → 返回空串（由调用方退化到 tag）
 */
export function semanticStem(cls: string | undefined): string {
  if (!cls) return "";
  for (const raw of cls.trim().split(/\s+/)) {
    if (!raw) continue;
    if (UTILITY_RE.test(raw)) continue;
    // 只剥 BEM 分隔符，**绝不切单个连字符**（kebab-case 的词内分隔要保留）：
    //   `el-card--active` → `el-card`   （`--` 是 BEM 状态修饰）
    //   `el-card__body`   → `el-card`   （`__` 是 BEM 部件）
    //   `btn_primary`     → `btn`       （单个 `_` 通常是下划线状态）
    //   `el-card`         → `el-card`   ← 若误用 split("-") 会变成 `el`（实测踩到）
    const w = raw.split("--")[0]!.split("__")[0]!.split("_")[0]!;
    if (!w || UTILITY_RE.test(w)) continue;
    return w.toLowerCase();
  }
  return "";
}

/** 尺寸档：10px 一档，用于「同组件」的强匹配 */
const sizeBucket = (n: number): number => Math.round(n / 10) * 10;

/** 尺寸描述：取众数档，避免「3 个卡片高度不同」被拆成 3 个组件 */
function describeSizes(sizes: Array<{ w: number; h: number }>): string {
  const counter = new Map<string, number>();
  for (const s of sizes) {
    const k = `${sizeBucket(s.w)}×${sizeBucket(s.h)}`;
    counter.set(k, (counter.get(k) ?? 0) + 1);
  }
  const sorted = [...counter.entries()].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 2).map(([k]) => k);
  return top.join(" / ") + (sorted.length > 2 ? ` 等 ${sorted.length} 档` : "");
}

/**
 * 识别「疑似重复组件」。
 *
 * 两级分组（对应两档置信度）：
 * - **强**：词根 + tag + 尺寸档 全同 → confidence 1.0
 * - **弱**：词根 + tag 同、尺寸不同 → confidence 0.6（同组件不同内容量）
 *
 * 只收 ≥3 个的组：2 个可能是巧合（如「左栏 + 右栏」），3 个以上才像「一类组件」。
 */
export function findComponentGroups(nodes: KageNode[], minCount = 3): ComponentGroup[] {
  const keyed = new Map<string, Array<{ node: KageNode; stem: string }>>();
  for (const n of nodes) {
    if (n.visHidden) continue; // 隐藏节点不进组件候选
    if (NON_COMPONENT_TAGS.has(n.tag.toLowerCase())) continue; // SVG 基元/表格单元格等
    // 「靠 tag 归类」的弱证据只对**容器类** tag 有意义（div/section/article/card…），
    // 给每个 <p>/<a>/<img> 编个 xxx-group 纯属噪音。
    const stem0 = semanticStem(n.cls);
    const CONTAINER_TAGS = new Set(["div", "section", "article", "aside", "header", "footer", "nav", "main", "form", "ul", "ol", "figure", "table"]);
    if (!stem0 && !CONTAINER_TAGS.has(n.tag.toLowerCase())) continue;
    const stem = stem0;
    const family = stem || n.tag.toLowerCase();
    const k = `${family}|${n.tag.toLowerCase()}`;
    let arr = keyed.get(k);
    if (!arr) {
      arr = [];
      keyed.set(k, arr);
    }
    arr.push({ node: n, stem });
  }

  const out: ComponentGroup[] = [];
  for (const [, arr] of keyed) {
    if (arr.length < minCount) continue;
    const first = arr[0]!;
    const sizes = arr.map((a) => ({ w: a.node.rect[2], h: a.node.rect[3] }));
    const distinctSizeClasses = new Set(sizes.map((s) => `${sizeBucket(s.w)}×${sizeBucket(s.h)}`)).size;

    // 有原站类名 → 强/弱；没类名（靠 tag 归类）→ 只给 0.4，且要求更严：
    // 必须「样本更多」且「尺寸档 ≤2」—— 否则一堆尺寸各异的 div 被归成
    // 「div-group × 10」纯属噪音（实测 element-plus 就是这样，8 个尺寸档）。
    const hasClassEvidence = arr.every((a) => a.stem !== "");
    if (!hasClassEvidence && (arr.length < minCount + 2 || distinctSizeClasses > 2)) continue;

    const confidence = !hasClassEvidence ? 0.4 : distinctSizeClasses === 1 ? 1.0 : 0.6;
    const name = first.stem || `${first.node.tag.toLowerCase()}-group`;
    out.push({
      name,
      count: arr.length,
      nodeIds: arr.slice(0, 12).map((a) => a.node.id),
      sizeHint: describeSizes(sizes),
      sourceClasses: [...new Set(arr.map((a) => a.node.cls).filter((c): c is string => !!c))].slice(0, 3),
      confidence,
      reason: !hasClassEvidence
        ? `${arr.length} 个 <${first.node.tag}> 尺寸相近但**无原站类名**，只能靠几何推断`
        : distinctSizeClasses === 1
          ? `原站类名词根「${first.stem}」相同，且尺寸档一致`
          : `原站类名词根「${first.stem}」相同，尺寸有 ${distinctSizeClasses} 档（同组件不同内容量）`,
    });
  }
  return out.sort((a, b) => b.count - a.count || b.confidence - a.confidence);
}

// ---------------------------------------------------------------- 骨架

/**
 * 抽页面骨架：**穿透单一包裹链**，找到真正的分区层。
 *
 * ## 为什么不能按固定 depth 取（R60 实测教训）
 *
 * 第一版写 `depth <= 2`，结果 element-plus 只识别出**一个区块 `<body>`** —— 因为真实结构是：
 *
 * ```
 * body → div(1440×2168) → div.App(1440×2168) → [header.navbar(55) , main.page-content(2113)]
 *         d=0            d=1                 d=2        d=3  ← 真正的区块在这一层
 * ```
 *
 * 「body → 包裹 div → App 根」是纯容器链（每层只有 1 个可见子且尺寸≈父），
 * 任何固定 depth 阈值都会切在无意义的位置。
 *
 * ## 做法
 *
 * 从根往下，只要「只有 1 个可见子 且 子尺寸≈自己」，就继续下钻（纯包裹）；
 * 第一个**有多个可见子**的层，其子节点就是骨架区块。
 * 若某区块仍占页面 ≥45% 高，再展开一层（避免把整个 main 当一个黑盒）。
 */
export function extractSkeleton(nodes: KageNode[], pageHeight: number, pageWidth: number): SkeletonBlock[] {
  const byIdx = nodes;
  const kids = new Map<number, number[]>();
  for (let i = 0; i < byIdx.length; i++) {
    const p = byIdx[i]!.parent;
    if (p === null) continue;
    let a = kids.get(p);
    if (!a) {
      a = [];
      kids.set(p, a);
    }
    a.push(i);
  }
  // 视觉隐藏（如 skip-link / visually-hidden）与过小的块不算骨架区块
  const visuallyHidden = (n: KageNode): boolean => /visually-hidden|sr-only|skip-link/i.test(n.cls ?? "");
  const visible = (n: KageNode): boolean =>
    !n.visHidden && !visuallyHidden(n) && n.rect[2] > 20 && n.rect[3] > 20;
  const nearlySame = (a: KageNode, b: KageNode): boolean =>
    Math.abs(a.rect[2] - b.rect[2]) <= Math.max(4, b.rect[2] * 0.05) &&
    Math.abs(a.rect[3] - b.rect[3]) <= Math.max(4, b.rect[3] * 0.05);

  // 找根（parent === null 的可见节点里最大的那个）
  let cur = byIdx.findIndex((n) => n.parent === null && visible(n));
  if (cur < 0) cur = byIdx.findIndex((n) => visible(n));

  // 穿透单一包裹链
  let guard = 0;
  while (guard++ < 20) {
    const cs = (kids.get(cur) ?? []).map((i) => byIdx[i]!).filter(visible);
    if (cs.length !== 1) break;
    const only = cs[0]!;
    const self = byIdx[cur]!;
    if (!nearlySame(only, self)) break; // 收缩了就不再当包裹
    cur = byIdx.indexOf(only);
  }

  const toBlock = (n: KageNode, i: number): SkeletonBlock => ({
    label:
      semanticStem(n.cls) ||
      n.role ||
      n.domId ||
      (n.tag === "header" || n.tag === "nav"
        ? "导航"
        : n.tag === "footer"
          ? "页脚"
          : n.tag === "main"
            ? "主内容"
            : `区块 ${i + 1}`),
    tag: n.tag.toLowerCase(),
    top: Math.round(n.rect[1]),
    height: Math.round(n.rect[3]),
    textSample: (n.text ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
    descendantCount: (kids.get(byIdx.indexOf(n)) ?? []).length,
  });

  const level1 = (kids.get(cur) ?? []).map((i) => byIdx[i]!).filter(visible);
  const blocks: SkeletonBlock[] = [];
  for (const n of level1) {
    // 大块（占页面 ≥45%）再展开一层，让「main 里的 hero / 页脚」也能看见
    const idx = byIdx.indexOf(n);
    const sub = (kids.get(idx) ?? []).map((i) => byIdx[i]!).filter(visible);
    if (n.rect[3] >= pageHeight * 0.45 && sub.length >= 2 && sub.length <= 8) {
      blocks.push(toBlock(n, blocks.length));
      for (const sn of sub) blocks.push(toBlock(sn, blocks.length));
    } else {
      blocks.push(toBlock(n, blocks.length));
    }
  }
  void pageWidth;
  return blocks.sort((a, b) => a.top - b.top).slice(0, 24);
}

// ---------------------------------------------------------------- 局限

/** 如实登记「做不到 / 需人工」的项。不粉饰是这份蓝图的基本要求。 */
export function collectLimitations(capture: CaptureResult): string[] {
  const out: string[] = [];
  const nodes = capture.nodes as KageNode[];

  // ⚠ 两个来源都要看（R60 实测踩到）：
  //   1. 节点上的 `risk` 字段
  //   2. `capture.risks` 数组（采集侧的事件记录）
  // 只读第一个会导致「有风险记录但节点没标」时漏报 —— 而这正是最该报的情况。
  const riskCount = new Map<string, number>();
  const seenNode = new Set<string>();
  for (const n of nodes) {
    if (!n.risk) continue;
    if (seenNode.has(n.id)) continue;
    seenNode.add(n.id);
    riskCount.set(n.risk, (riskCount.get(n.risk) ?? 0) + 1);
  }
  // risks 数组是采集侧的**事件记录**，可能比节点上的 risk 更全（一个节点可能没标但记了事件）。
  // 取两者 max，避免「节点已标 1 个 + 数组记 2 个」时低估成 1。
  const fromRisks = new Map<string, number>();
  for (const r of capture.risks ?? []) {
    const kind = r.kind as string;
    if (kind === "http-error") continue; // 错误页由 page-status 单独告警
    fromRisks.set(kind, (fromRisks.get(kind) ?? 0) + 1);
  }
  for (const [kind, n] of fromRisks) {
    riskCount.set(kind, Math.max(riskCount.get(kind) ?? 0, n));
  }

  const canvas = riskCount.get("canvas") ?? 0;
  const iframe = riskCount.get("iframe") ?? 0;
  const video = riskCount.get("video") ?? 0;
  if (canvas) out.push(`**${canvas} 个 canvas**：内部绘制内容未采集（产物里是空白块），需要重写实现`);
  if (iframe) out.push(`**${iframe} 个 iframe**：跨域内容未采集（产物里是空白框）`);
  if (video) out.push(`**${video} 个 video**：只保留了封面占位，播放逻辑需重写`);

  // 交互 / 动画：这两条是这个产品的固有边界，必须每次都写
  out.push(
    "**交互状态零覆盖**：只克隆了页面 settle 后的**单一静态状态**；下拉菜单、标签切换、悬浮/聚焦态、弹窗均未采集，需按原站重新实现",
  );
  out.push(
    "**动画与过渡未还原**：采集时用 `animation:none / transition:none` 冻结了两侧，产物里没有动画；需要回原站重新取",
  );
  out.push(
    "**表单提交 / 登录 / 购物车等业务逻辑**：未克隆（本产品只还原可观察的视觉，不还原业务）",
  );
  return out;
}

// ---------------------------------------------------------------- 主入口

export function analyzeRebuildPlan(capture: CaptureResult, ds?: DesignSystem | null): RebuildPlan {
  const nodes = capture.nodes as KageNode[];
  const page = { width: capture.meta.scrollWidth, height: capture.meta.scrollHeight };
  const withClass = nodes.filter((n) => semanticStem(n.cls) !== "").length;

  const tokens = ds
    ? {
        spacing: ds.spacing.slice(0, 12).map((t) => `${t.name}: ${t.value}（${t.usage} 次）`),
        colors: ds.colors.slice(0, 12).map((t) => `${t.name}: ${t.value}（${t.usage} 次）`),
        typography: ds.typography.slice(0, 8).map((t) => `${t.name}: ${t.value}`),
        radius: ds.radius.map((t) => `${t.name}: ${t.value}`),
        shadows: ds.shadows.slice(0, 6).map((t) => `${t.name}: ${t.value.slice(0, 50)}`),
      }
    : null;

  return {
    sourceUrl: capture.meta.finalUrl || capture.meta.url,
    title: capture.meta.title,
    nodeCount: nodes.length,
    page,
    skeleton: extractSkeleton(nodes, page.height, page.width),
    components: findComponentGroups(nodes),
    tokens,
    limitations: collectLimitations(capture),
    evidence: { withClass, total: nodes.length },
  };
}

// ---------------------------------------------------------------- 渲染

const pct = (n: number): string => `${Math.round(n * 100)}%`;

export function renderRebuildMarkdown(plan: RebuildPlan, tokensEnabled: boolean): string {
  const L: string[] = [];
  L.push(`# 改造蓝图：${plan.title || "(无标题)"}`);
  L.push("");
  L.push(`> 源站 ${plan.sourceUrl}`);
  L.push(`> 页面 ${plan.page.width}×${plan.page.height}，共 ${plan.nodeCount} 个节点；${plan.evidence.withClass} 个带原站类名（证据强度 ${pct(plan.evidence.withClass / Math.max(plan.evidence.total, 1))}）`);
  L.push("");
  L.push("这份文档是给**人 + AI** 读的改造依据，不是成品代码。");
  L.push("把它交给 AI，让它按「骨架 → 组件 → 令牌」的顺序把静态克隆重组成可维护的组件代码。");
  L.push("");

  L.push("## 一、页面骨架");
  L.push("");
  if (plan.skeleton.length === 0) {
    L.push("_未识别出明显的顶层区块（页面可能是单区块结构）。_");
  } else {
    L.push("| 区块 | 标签 | 纵向位置 | 高度 | 文字首句 | 直接子节点 |");
    L.push("|---|---|---|---|---|---|");
    for (const b of plan.skeleton) {
      L.push(`| ${b.label} | \`<${b.tag}>\` | ${b.top}px | ${b.height}px | ${b.textSample || "—"} | ${b.descendantCount} |`);
    }
  }
  L.push("");

  L.push("## 二、疑似重复组件");
  L.push("");
  if (plan.components.length === 0) {
    L.push("_未发现 3 个以上的重复模式 —— 这一页大概率是「一屏一版式」的落地页，改造成本主要在骨架本身。_");
  } else {
    L.push("> 置信度：**1.0** = 类名词根 + 尺寸档全同；**0.6** = 词根同但尺寸有差异（同组件不同内容）；**0.4** = 无原站类名，仅几何推断。");
    L.push("");
    L.push("| 组件名 | 数量 | 置信度 | 尺寸 | 原站类名 | 判定依据 |");
    L.push("|---|---|---|---|---|---|");
    for (const c of plan.components) {
      const cls = c.sourceClasses.map((x) => `\`${x.slice(0, 40)}\``).join(" ") || "—";
      L.push(`| \`${c.name}\` | ${c.count} | ${c.confidence.toFixed(1)} | ${c.sizeHint} | ${cls} | ${c.reason} |`);
    }
    L.push("");
    L.push("**建议改造顺序**：从置信度最高、数量最多的组件开始抽（它们最可能是真正的复用单元）。");
  }
  L.push("");

  L.push("## 三、设计令牌");
  L.push("");
  if (!plan.tokens) {
    L.push("_未提取设计系统。跑一次带 `--tokens` 的构建即可产出 CSS 变量：_");
    L.push("");
    L.push("```bash");
    L.push("kage build <jobDir> --tokens");
    L.push("```");
  } else if (!tokensEnabled) {
    L.push("> ⚠ 当前产物**未启用**令牌化。下面是从快照提取出的设计系统原始数据；");
    L.push("> 要让产物真的用上 `var(--*)`，请重跑：`kage build <jobDir> --tokens`");
    L.push("");
    L.push(`- 间距（${plan.tokens.spacing.length}）：${plan.tokens.spacing.join("；") || "—"}`);
    L.push(`- 颜色（${plan.tokens.colors.length}）：${plan.tokens.colors.join("；") || "—"}`);
    L.push(`- 字号：${plan.tokens.typography.join("；") || "—"}`);
    L.push(`- 圆角：${plan.tokens.radius.join("；") || "—"}`);
    L.push(`- 阴影：${plan.tokens.shadows.join("；") || "—"}`);
  } else {
    L.push("产物已启用令牌化，`css/style.css` 的 `:root` 里可以直接改这些变量（改一处全站生效）：");
    L.push("");
    L.push(`- 间距：${plan.tokens.spacing.join("；") || "—"}`);
    L.push(`- 颜色：${plan.tokens.colors.join("；") || "—"}`);
    L.push(`- 字号：${plan.tokens.typography.join("；") || "—"}`);
    L.push(`- 圆角：${plan.tokens.radius.join("；") || "—"}`);
    L.push(`- 阴影：${plan.tokens.shadows.join("；") || "—"}`);
  }
  L.push("");

  L.push("## 四、做不到的部分（必须人工介入）");
  L.push("");
  for (const l of plan.limitations) L.push(`- ${l}`);
  L.push("");
  L.push("> 这几条是产品边界，不是本次的 bug。**不要把这份产物当成「完整可运行的站点」对外承诺。**");
  L.push("");

  L.push("## 五、给 AI 的改造指令建议");
  L.push("");
  L.push("```text");
  L.push("1. 先按「页面骨架」把 index.html 拆成同级区块，每个区块一个组件文件；");
  L.push("2. 按「疑似重复组件」表，把标记的节点抽成可复用组件（props 至少含：内容文本、可选的尺寸覆盖）；");
  L.push("3. 用「设计令牌」替换所有字面值（间距/颜色/字号/圆角/阴影）；");
  L.push("4. 上面「做不到的部分」逐条列出需要重新实现的功能，不要假装已还原；");
  L.push("5. 每完成一个区块跑一次视觉回归（截图比对），确保重构不改变像素。");
  L.push("```");
  L.push("");
  return L.join("\n");
}
