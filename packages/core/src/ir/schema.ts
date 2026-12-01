import { z } from "zod";

/** IR 版本。改动结构必须升版本，并在 migrate 里补迁移。 */
export const KAGE_IR_VERSION = "0.1" as const;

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

export const MetaSchema = z.object({
  url: z.string(),
  finalUrl: z.string(),
  title: z.string(),
  /** 主文档 HTTP 状态码；>=400 说明这是个错误页，分身出来是废的 */
  httpStatus: z.number().int().optional(),
  /** document.characterSet，用于记录源站编码（GBK 站常见） */
  charset: z.string(),
  ua: z.string(),
  dpr: z.number(),
  viewport: z.object({ width: z.number(), height: z.number() }),
  scrollHeight: z.number(),
  scrollWidth: z.number(),
  fontsReady: z.boolean(),
  capturedAt: z.string(),
  /** 采集耗时（毫秒），由 cli 侧回填 */
  timings: z.record(z.number()).default({}),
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
  irVersion: z.literal(KAGE_IR_VERSION),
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
