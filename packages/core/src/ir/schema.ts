import { z } from "zod";

/**
 * IR 版本。改动结构必须升版本，并在 loadCapture 的迁移里补处理。
 *
 * 0.1 → 0.2：新增 `flow` 字段（混排文字的行内流式结构，见 docs/23）。
 * 全部 optional —— 0.1 的旧快照没有 flow 字段，语义上等价于「不是 flow 容器」，
 * 所以迁移是**纯透传**（不需要改写数据，只需让读侧接受 0.1 的版本号）。
 *
 * 0.2 → 0.3：新增 `meta.fonts`（@font-face 字族元数据，见 docs/87）。
 * 同样是 optional 纯透传 —— 旧快照没有字体元数据，语义等价于「这个站没声明 @font-face」，
 * 产物就不输出 @font-face，行为与之前完全一致。
 */
export const KAGE_IR_VERSION = "0.3" as const;
/** 读侧兼容的旧版本集合（只读，不再产出） */
export const KAGE_IR_READABLE_VERSIONS = ["0.1", "0.2", "0.3"] as const;

/**
 * 样式表：只存浏览器算出来的真值（computed），不存意图。
 * 键是 CSS 属性名（kebab-case），值是 computed style 的字符串。
 */
export const StyleMapSchema = z.record(z.string());
export type StyleMap = z.infer<typeof StyleMapSchema>;

export const PseudoSchema = z.object({
  content: z.string(),
  style: StyleMapSchema,
});

/** 不可还原项的类型 */
export const RiskKindSchema = z.enum([
  "canvas",
  "iframe",
  "video",
  "webgl",
  "svg-inline",
  "http-error",
]);
export type RiskKind = z.infer<typeof RiskKindSchema>;

/**
 * 节点：扁平数组 + parent 指针，顺序即文档顺序。
 * 之所以不用嵌套 children，是为了 3000+ 节点时 JSON 体积与遍历成本都可控。
 */
/**
 * flow 的 inline 序列项。
 * - k:'t' 文本段（保留原始空白——尾随空格决定与后随行内元素的间距，trim 会改断行）
 * - k:'n' 行内子元素引用（指向 nodes 数组里的 id，复用其 computedStyle，零冗余）
 */
export const FlowRunSchema = z.union([
  z.object({ k: z.literal("t"), s: z.string().max(600) }),
  // k:'n' 行内子元素引用。t 是它的完整文字（含嵌套 span 的文字），
  // 供渲染端内联输出时使用 —— 因为内联渲染不递归，光有 id 拿不到嵌套层的文字。
  z.object({ k: z.literal("n"), id: z.string(), t: z.string().max(800).optional() }),
]);
export type FlowRun = z.infer<typeof FlowRunSchema>;

/** 行盒：[x, y, w, h]，文档坐标，保留 1 位小数 */
export const LineBoxSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export type LineBox = z.infer<typeof LineBoxSchema>;

export const NodeSchema = z.object({
  id: z.string(),
  parent: z.number().int().nullable(),
  depth: z.number().int().min(0),
  tag: z.string(),
  cls: z.string().optional(),
  role: z.string().optional(),
  /** 原始 DOM id 属性（只作命名提示，不作样式来源） */
  domId: z.string().optional(),
  /** [x, y, width, height]，文档坐标（含滚动偏移），保留 1 位小数 */
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  style: StyleMapSchema,
  text: z.string().optional(),
  href: z.string().optional(),
  src: z.string().optional(),
  /** iframe 的内联 HTML（仅 srcdoc 且不超过 4000 字符时保留）。src 与 srcdoc 二选一 */
  srcdoc: z.string().optional(),
  srcset: z.string().optional(),
  alt: z.string().optional(),
  pse: z
    .object({
      before: PseudoSchema.optional(),
      after: PseudoSchema.optional(),
    })
    .optional(),
  /** 背景图 URL 列表（已解析 url()，绝对地址） */
  bg: z.array(z.string()).optional(),
  /**
   * SVG 的 `d` 路径数据（仅 <path> 节点）。
   *
   * 为什么必须有：此前只采 computed style，`d` 从未记录 —— 而 `d` 是矢量形状的
   * 唯一来源，没有它 SVG 永远无法还原。实测 vuejs 内页 103 个 path 全部丢失，
   * 产物里 69 个 SVG / 121 个 path 变成 **0**，logo 与全部图标消失。
   */
  d: z.string().optional(),
  /** SVG 容器的 viewBox（仅 <svg> 节点），用于让 path 坐标系可复原 */
  viewBox: z.string().optional(),
  /**
   * SVG path 的填充与描边（仅 <path> 节点）。
   *
   * 为什么必须单独采：原站 SVG 有 6 种 fill/stroke 组合，实测分布：
   *   fill:none + stroke:none（纯装饰路径）51 个
   *   fill:rgb(33,53,71) + stroke:none（实心 logo）18 个
   *   fill:none + stroke:rgba(60,60,60,.7)（描边图标，如搜索放大镜）1 个
   *   ...
   * 之前统一写死 `fill="currentColor"`，把描边图标（fill:none）填成了实心块
   * —— 实测搜索放大镜变成了一个灰色圆点。
   */
  svgFill: z.string().optional(),
  svgStroke: z.string().optional(),
  svgStrokeWidth: z.string().optional(),
  /**
   * SVG 元素的白名单属性（第 106 轮新增）。
   *
   * 只靠 computed style 无法还原 rect 的 x/y/width/height、circle 的 r、
   * polygon 的 points、use 的 href，以及 defs/clipPath/gradient/stop 的定义属性；
   * 这些几何与引用属性没有对应的 CSS 属性，必须从 DOM attribute 采集。
   * 采侧按标签白名单截断后写入；读侧渲染前再次校验键名与值。
   */
  svgAttrs: z.record(z.string(), z.string()).optional(),
  /**
   * 混排文字的行内流式结构（0.2 新增，见 docs/23 §3.4）。
   *
   * 只有「流式容器」才有这个字段：这类节点的文字与行内子元素（a/code/span）交错，
   * 用绝对定位矩形还原不了（三种方案实测均失败，见 docs/19 §6.1）。
   * 现在改为「容器本身仍绝对定位，但内部回归文档流」——浏览器自己排版。
   *
   * - runs：有序 inline 序列（文档顺序），文本段与子元素引用交替
   * - lines：参考行盒数据，**只作 T4 对账，不驱动渲染**（矩形是证据不是指令）
   */
  flow: z
    .object({
      runs: z.array(FlowRunSchema),
      lines: z.array(z.array(LineBoxSchema)).optional(),
    })
    .optional(),
  /**
   * 自身 computed visibility 为 hidden（下拉菜单/折叠面板的初始态）。
   * 渲染时据此输出 visibility:hidden，避免「原站看不到的内容出现在产物里」。
   */
  visHidden: z.boolean().optional(),
  /** 采集时该节点 display:none 但被显式折叠按钮控制（临时展开采到），初始仍应隐藏 */
  toggleHidden: z.boolean().optional(),
  /** 折叠组件标记（原样保留，仅用于生成切换脚本；不做猜测推断） */
  ariaControls: z.string().max(120).optional(),
  ariaExpanded: z.enum(["true", "false"]).optional(),
  risk: RiskKindSchema.optional(),
});
export type KageNode = z.infer<typeof NodeSchema>;

export const AssetKindSchema = z.enum(["image", "background", "font", "video", "other"]);
export type AssetKind = z.infer<typeof AssetKindSchema>;

export const AssetSchema = z.object({
  id: z.string(),
  url: z.string(),
  kind: AssetKindSchema,
  status: z.enum(["ok", "fail", "skipped"]),
  localPath: z.string().optional(),
  bytes: z.number().optional(),
  contentType: z.string().optional(),
  error: z.string().optional(),
});
export type CaptureAsset = z.infer<typeof AssetSchema>;

/**
 * 一条 @font-face（0.3 新增，见 docs/87）。
 *
 * 为什么要采：产物此前**从不输出 @font-face**，字体文件即使下载成功也不会被用上，
 * 页面回退到系统默认字体（Arial 等），字宽比原站宽 → 定宽盒里的文字溢出/被裁。
 * 实测 python.org 导航 "Documentation" 用 Arial 约 122px + 45px padding = 167px，
 * 而盒子只有 165px，「Success Stories」直接被裁成 "Success"。
 *
 * 只存描述符，不存 CSS 文本：生成端据此重建 @font-face，把 src 指向本地素材。
 */
export const FontFaceSchema = z.object({
  /** font-family 原文（可能带引号，按原样保留 —— 生成端照抄） */
  family: z.string(),
  /** font-weight 描述符，缺省即 400 */
  weight: z.string().optional(),
  /** font-style 描述符，缺省即 normal */
  style: z.string().optional(),
  /** font-display 描述符（有则保留：swap 会让首屏先用回退字体） */
  display: z.string().optional(),
  /**
   * src 里的字体地址，按原顺序（woff2 → woff → ttf）。
   * 逐个都会被加进 assets 下载队列；只有下载成功的才参与生成。
   */
  urls: z.array(z.string()),
});
export type CaptureFontFace = z.infer<typeof FontFaceSchema>;

export const MetaSchema = z.object({
  url: z.string(),
  finalUrl: z.string(),
  title: z.string(),
  /** 主文档 HTTP 状态码；>=400 说明这是个错误页，分身出来是废的 */
  httpStatus: z.number().int().optional(),
  /** document.characterSet，用于记录源站编码（GBK 站常见） */
  charset: z.string(),
  /**
   * `document.documentElement.lang`（源站声明的语言，如 zh-CN / en / ja）。
   * 可选：0.1 旧快照没有这个字段，读侧按缺省处理。
   * 为什么要采集：产物 `<html lang>` 若硬编码 zh-CN，日文/英文站点的字体选择、
   * 断行规则与屏幕阅读器读音都会错（CJK 汉字在 zh/ja 下字形不同）。
   */
  lang: z.string().optional(),
  ua: z.string(),
  dpr: z.number(),
  viewport: z.object({ width: z.number(), height: z.number() }),
  scrollHeight: z.number(),
  scrollWidth: z.number(),
  fontsReady: z.boolean(),
  capturedAt: z.string(),
  /** 采集耗时（毫秒），由 cli 侧回填 */
  timings: z.record(z.number()).default({}),
  /**
   * settle 的**可比性指纹**（R72，determinism.md §2.2 纪律 2）。
   * 「两侧指纹不同就报不可比、要求重采，而不是给红或绿」——差分器据此判断两次采集是否同一状态。
   * 可选：0.2 旧快照没有这个字段。
   */
  settleSignature: z.string().optional(),
  /**
   * settle 的**偏离登记**（R72，determinism.md §0.2.1：退回墙钟 settle 必须登记）。
   * 写明本次 settle 依赖了墙钟地板成分以及为什么。可选。
   */
  settleDeviation: z.string().optional(),
  /**
   * 页面声明的 @font-face 列表（0.3 新增，见 docs/87）。
   * 可选：0.1/0.2 旧快照没有，语义等价于「没有声明过 @font-face」。
   */
  fonts: z.array(FontFaceSchema).optional(),
});
export type CaptureMeta = z.infer<typeof MetaSchema>;

export const RiskSchema = z.object({
  kind: RiskKindSchema,
  nodeId: z.string().optional(),
  message: z.string(),
});
export type CaptureRisk = z.infer<typeof RiskSchema>;

/** capture 阶段的产物（= 蒸馏的唯一输入，可落盘、可重放） */
export const CaptureResultSchema = z.object({
  /** 读侧宽容：接受 0.1（旧快照，flow 全缺）与 0.2 */
  irVersion: z.enum(KAGE_IR_READABLE_VERSIONS),
  kind: z.literal("capture"),
  meta: MetaSchema,
  nodes: z.array(NodeSchema),
  assets: z.array(AssetSchema),
  /** 视口宽度 -> 截图相对路径 */
  shots: z.record(z.string()),
  risks: z.array(RiskSchema),
  stats: z.object({
    nodeCount: z.number().int(),
    hiddenCount: z.number().int(),
    inlineAssetCount: z.number().int(),
  }),
});
export type CaptureResult = z.infer<typeof CaptureResultSchema>;

/**
 * 读 capture.json 并做版本迁移（唯一读入口）。
 *
 * ## 为什么必须有这个函数，而不是各处裸 `JSON.parse(...) as CaptureResult`
 *
 * `irVersion` 是 schema 里的**字面量/枚举校验**。0.1 → 0.2 之后，jobs/ 下的历史
 * 快照与回归基线全是 0.1，裸 parse + as 会绕过校验（TypeScript 的 as 不做运行时检查），
 * 一旦某处代码读了 flow 字段就会在旧数据上 silently 拿到 undefined。
 *
 * 所以收敛到一个入口：
 * 1. 读文件 → JSON.parse
 * 2. 看 irVersion：
 *    - "0.2" → 直接按当前 schema 校验
 *    - "0.1" → 迁移（当前是纯透传：flow 全缺 = 不是 flow 容器，语义等价）→ 校验
 *    - 其他 → 明确报错（不猜）
 * 3. 用 zod 校验，出错时把第一个问题说清楚（而不是抛一堆路径）
 *
 * 迁移是纯函数式的「读侧宽容」：**不改写磁盘上的旧文件**，历史留痕不动。
 */
/**
 * 校验 `parent` 指针无环。
 *
 * 为什么必须查（实测）：`parent` 是「数组下标」的松约束，IR 又是可手改/可跨进程传的中间产物。
 * 一个自环（`node.parent === 自己的下标`）让 `transpile` 的真实递归爆栈：
 *   RangeError: Maximum call stack size exceeded
 * 报错完全看不出是「数据有环」，而真实采集永远产出树。所以在**读入口**一次性拦掉，
 * 错误信息直接指到具体节点。
 *
 * 用迭代而非递归，避免检查本身在大图上爆栈。
 */
function assertNoParentCycle(data: CaptureResult, sourceLabel: string): void {
  const nodes = data.nodes;
  const state = new Uint8Array(nodes.length); // 0=未访问 1=在栈上 2=已完成
  for (let i = 0; i < nodes.length; i++) {
    if (state[i] === 2) continue;
    const chain: number[] = [];
    let cur: number | null = i;
    while (cur !== null && cur >= 0 && cur < nodes.length && state[cur] === 0) {
      state[cur] = 1;
      chain.push(cur);
      cur = nodes[cur]!.parent;
    }
    // cur 落在「在栈上」的节点 → 形成环
    if (cur !== null && cur >= 0 && cur < nodes.length && state[cur] === 1) {
      const at = chain.indexOf(cur);
      const cycle = chain.slice(at >= 0 ? at : 0).concat(cur);
      throw new Error(
        `${sourceLabel} 的节点 parent 存在环：${cycle.join(" → ")}（parent 必须是数组下标且不能成环；` +
          `真实采集不会产生环，请检查是否手改了 capture.json）`,
      );
    }
    for (const k of chain) state[k] = 2;
  }
}

export function loadCapture(rawJson: string, sourceLabel = "capture.json"): CaptureResult {
  let data: unknown;
  try {
    data = JSON.parse(rawJson);
  } catch (e) {
    throw new Error(`${sourceLabel} 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
  }

  const ver = (data as { irVersion?: unknown })?.irVersion;
  if (typeof ver !== "string") {
    throw new Error(`${sourceLabel} 缺少 irVersion 字段，无法判断版本`);
  }
  if (!(KAGE_IR_READABLE_VERSIONS as readonly string[]).includes(ver)) {
    throw new Error(
      `${sourceLabel} 的 irVersion=${ver} 不在可读集合 [${KAGE_IR_READABLE_VERSIONS.join(", ")}] 内。` +
        `若这是更新版本产出的快照，请升级代码；若是更旧版本，请补迁移。`,
    );
  }

  // 0.1 → 0.2：flow 字段全缺，语义等价于「都不是 flow 容器」。无需改写任何数据。
  // 将来若 0.1 有需要转换的字段，在此处加。保留 if 分支是为了让迁移点显式可见。
  if (ver === "0.1") {
    // no-op（纯透传），仅作迁移锚点
  }

  // 0.2 → 0.3：meta.fonts 全缺，语义等价于「没有 @font-face」。同样是纯透传。
  if (ver === "0.2") {
    // no-op（纯透传），仅作迁移锚点
  }

  const parsed = CaptureResultSchema.safeParse(data);
  if (parsed.success) assertNoParentCycle(parsed.data, sourceLabel);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path?.join(".") ?? "?";
    throw new Error(`${sourceLabel} 不符合 IR ${ver} schema：${where} — ${first?.message ?? "未知问题"}`);
  }
  return parsed.data;
}
