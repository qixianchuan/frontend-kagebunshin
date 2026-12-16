import { copyFile, cp, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadCapture, type KageNode } from "../ir/schema";
import { depthOf, fileNameForRoute, routeOf } from "../util/route";
import { realBorder } from "../util/border";
import { classifyAll, readableName, TEMPLATE_CLASS_PREFIX, type TemplateMatch } from "./templates";
import { isSafeCssDecl } from "../util/cssguard";
import { buildTokenVars, pruneUnusedVars, replaceDecl, renderRootVars, type TokenVars } from "./tokenvars";
import { extractDesignSystem } from "../distill/tokens";
import { AlertCollector, type Alert } from "../util/alerts";
import { rewriteCssUrls } from "../util/cssurl";
import { buildChildIndex, planLayout, type LayoutStats, type LayoutPlan, type FlowStats } from "./layout";
import { prunePaintless } from "./prune";
import { mustNestForClip, mustNestForStacking, lineHeightBoxFix, inlineTextWidthFix } from "./clip-nesting";
import { safeRelPath, isInsideDir } from "../util/pathsafe";
import { isSafeLinkHref, isSafeResourceSrc } from "../util/urlattr";
import { toggleOf, renderToggleScript, type ToggleSpec } from "./toggle";

/** 第 106 轮：SVG 图形/定义标签的规范大小写映射（采集侧 tag 统一小写） */
const SVG_TAG_CANON: Record<string, string> = {
  defs: "defs",
  clippath: "clipPath",
  mask: "mask",
  symbol: "symbol",
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  stop: "stop",
  pattern: "pattern",
  filter: "filter",
  rect: "rect",
  circle: "circle",
  ellipse: "ellipse",
  line: "line",
  polyline: "polyline",
  polygon: "polygon",
  use: "use",
};
/** 会真正画出像素的 SVG 图形标签（需要补 fill/stroke） */
const SVG_SHAPE_TAGS = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "use"]);
/**
 * SVG 原生图形/定义标签不能走 HTML 盒模型 CSS：
 * `emitStyle` 会写 position:absolute + left/top + width/height，这些声明对 rect/circle
 * 的 CSS 几何属性（width/height）会覆盖 SVG 属性并破坏形状，所以这些标签只输出属性。
 */
const SVG_STYLELESS_TAGS = new Set([
  "rect", "circle", "ellipse", "line", "polyline", "polygon", "use",
  "defs", "clipPath", "mask", "symbol", "linearGradient", "radialGradient",
  "stop", "pattern", "filter",
]);
/** 允许从 IR 写进产物 SVG 的属性白名单（读侧二次防线） */
const SVG_ATTR_ALLOW = new Set([
  "id", "transform", "opacity", "fill-rule", "clip-rule", "stroke-linecap",
  "stroke-linejoin", "stroke-dasharray", "stroke-opacity", "fill-opacity",
  "clip-path", "mask", "filter", "color",
  "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r", "x1", "y1", "x2", "y2",
  "points", "href", "pathLength",
  "viewBox", "preserveAspectRatio",
  "gradientUnits", "gradientTransform", "fx", "fy", "fr", "spreadMethod",
  "offset", "stop-color", "stop-opacity",
  "clipPathUnits", "maskUnits", "maskContentUnits",
  "patternUnits", "patternContentUnits", "filterUnits",
]);

/** 这些样式在「直译」阶段必须丢掉，否则会把渲染再偏一次 */
const SKIP_STYLE = new Set([
  "position", "top", "right", "bottom", "left",
  "float", "clear", "display", "transform", "filter", "backdrop-filter",
  "transition", "animation", "visibility", "pointer-events",
]);

/**
 * 进流的子项必须丢掉的「流相关」声明。
 *
 * 它们描述的是原站那套布局（float / 自身是 flex item 时的对齐与顺序），
 * 而进流后位置完全由父容器的 flex + gap 决定。留着会与派生布局冲突：
 * 例如原站的 `align-self:center` 会让子项在交叉轴上偏离 padCross 的位置。
 */
const FLOW_PROPS = new Set([
  "align-self",
  "order",
  "flex",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "vertical-align",
]);

/**
 * 转换容器必须丢掉的原站 flex 容器声明。
 *
 * 这是实测踩到的真回归（A/B 闸门从 412727 反弹到 577789 的主因之一）：
 * vue 有 4 个、apple 有 5 个候选容器自己就是 `display:flex`，采集侧把
 * `justify-content:space-between` / `flex-wrap:wrap` / `align-items:center`
 * 一起存了下来。我们派生的是「单一 gap + 起点 padding」的模型，
 * 原站的 `justify-content:space-between` 会**重新分配剩余空间**，
 * 把 gap 顶掉；`flex-wrap:wrap` 会让子项换行；`align-items:center`
 * 会让交叉轴对齐偏离 padCross。三者都会让派生值失效 → 必须丢。
 *
 * `display` 本来就在 SKIP_STYLE 里（由我们决定发 flex 还是 absolute）。
 * 注意 `gap`/`row-gap`/`column-gap` 也要丢，否则原站的 gap 会覆盖派生 gap。
 */
const CONTAINER_FLOW_PROPS = new Set([
  "flex-direction",
  "flex-wrap",
  "flex-flow",
  "justify-content",
  "align-items",
  "align-content",
  "place-items",
  "place-content",
  "gap",
  "row-gap",
  "column-gap",
]);

/**
 * HTML 文本/属性转义。
 *
 * 除了五个结构性字符，还必须处理 C0 控制字符：
 * HTML 规范里 NUL 是解析错误，U+0001~U+0008 等也不允许出现在文档中，
 * 浏览器会自行替换成 U+FFFD，导致产物文本与原站不一致。
 * 原站若因编码嗅探失败带进裸控制字符，转义后至少产物仍是合法文档。
 */
const esc = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // eslint-disable-next-line no-control-regex -- 这里要处理的正是控制字符
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "\uFFFD");

/** 伪元素的 content 是带引号的字符串，去掉引号才是真正要渲染的文字 */
function pseudoText(content: string): string {
  const m = /^"(.*)"$/s.exec(content) ?? /^'(.*)'$/s.exec(content);
  return m && m[1] ? m[1] : "";
}

export interface TranspileOptions {
  /** inline：样式写在元素上；file：抽到 css/style.css（默认，接近仿站工具的产物形态） */
  css?: "inline" | "file";
  cssDir?: string;
  /** 产物目录名，默认 out */
  outDir?: string;
  /** 是否把素材复制进产物目录，让 out/ 能直接双击打开（默认 true） */
  selfContained?: boolean;
  /** 直接指定输出文件名，如 aboutus.html；不传则按路由推断 */
  fileName?: string;
  /** 路由 → 文件名 的覆盖规则，如 { "/about": "aboutus.html" } */
  rules?: Record<string, string>;
  /** 读哪个快照：capture.json / capture-mobile.json */
  snapshot?: string;
  /** 产物目录后缀，移动端用 out-mobile，避免覆盖桌面产物 */
  outSuffix?: string;
  /** 是否剪掉不产生任何像素的空壳节点（默认 true，靠像素比对兜底） */
  prune?: boolean;
  /**
   * 布局模式。`flex`（默认，推断失败自动回落 absolute）| `absolute`（D3 旧行为，回退开关）。
   *
   * `absolute` 的产物必须与 D4 之前的版本逐字节相同 —— A/B 像素闸门靠它做对照，
   * 一旦这里产生差异，闸门结论就不可信了。
   */
  layout?: "flex" | "absolute";
  /**
   * 非致命问题收集器。不传则内部新建一个（结果里回传），
   * 由 CLI/e2e 决定怎么展示——库层不打印。
   */
  alerts?: AlertCollector;
  /**
   * 是否把字面值替换成 CSS 变量（默认 **false**）。
   *
   * 默认关闭的理由：这是一个纯文本变换，虽然设计上像素零影响，但
   * A/B 像素闸门依赖 `layout:"absolute"` 产物与旧版逐字节相同。
   * 若默认开启，所有既有基线与对照都会失效。
   *
   * 开启后：`padding-top:16px` → `padding-top:var(--space-4)`，
   * 并在产物头部注入 `:root { --space-4: 16px; ... }`（只含实际用到的变量）。
   */
  tokens?: boolean;
  /**
   * 是否启用 flow 流式渲染（混排文字方案 D，docs/23 §3.3）。
   *
   * 默认 **false** —— 沿用 tokens 的上线纪律：先 A/B + e2e 双验证，再翻默认值。
   * 开启后：被采集端标为 flow 的容器，其内部文字与行内子元素回归文档流排布，
   * 断行交给浏览器（而非用固定矩形硬拼）。
   */
  flow?: boolean;
  /**
   * 替换哪些域。默认只换间距——这是 R4 第一阶段的范围。
   *
   * 字号/圆角/阴影暂默认不换的理由：
   * - 字号：`font-size` 常与继承链耦合，selector 优先级变化可能影响计算结果
   * - 圆角：多角值（`4px 4px 0 0`）与单值令牌不等价
   * - 阴影：整串匹配命中率低（实测多站为 0）
   * 这三类都能开，但需要逐站验证像素不变后再扩范围。
   */
  tokenDomains?: Array<"spacing" | "fontSize" | "radius" | "shadow">;
}

export interface TranspileResult {
  htmlPath: string;
  fileName: string;
  route: string;
  cssPath?: string;
  /**
   * 实际写进产物的元素数（逐个 `<div>`/`<svg>`/`<img>` 计数）。
   *
   * 历史：本字段一度是 `body.length`，即**顶层块数**。vuejs/python.org 这类页面
   * 会显示「2 个元素」，而上一屏刚说「462 个节点」——用户会以为只生成了 2 个东西
   * （`docs/86` 模拟试用 P1）。现在这里是真实元素数，顶层块数另见 `topLevelCount`。
   */
  renderedCount: number;
  /** 顶层块数（`renderedCount` 从前的语义，保留给布局排查用） */
  topLevelCount: number;
  /** 被剪掉的不产生像素的节点数 */
  prunedCount: number;
  localAssetRefs: number;
  remoteAssetRefs: number;
  /** 生成的 CSS 规则条数 */
  cssRuleCount: number;
  /** 布局推断统计（mode=absolute 时全为 0） */
  layout: { mode: "flex" | "absolute" } & LayoutStats;
  /** 非致命问题（素材复制失败、样式注入失败等） */
  alerts: readonly Alert[];
  /** 令牌接入统计（tokens=false 时全为 0） */
  tokens: { enabled: boolean; replaced: number; vars: number; byDomain: Record<string, number> };
  /** flow 统计（flow=false 时全为 0） */
  flow: { enabled: boolean } & FlowStats;
}

/**
 * 直译：把 capture.json 拍平成「一张图」。
 *
 * 关键取舍（写在代码里，免得后人以为是偷懒）：
 * 1. 所有节点都是 root 的直接子元素，用文档坐标绝对定位。嵌套会让 absolute 的参照系变成父级，坐标全错。
 * 2. 丢掉 transform —— rect 已经是变换后的视觉边界，再加一次变换等于偏两次。
 * 3. 保真优先于优雅：这一版故意不生成 flex、不拆组件，只求像素对得上。
 *
 * 不产出 js/：原站 JS 属于他人代码，搬运既有版权问题也无法维护；
 * 交互要到 M2 的「交互蒸馏 → 状态机 → 新写的脚本」，那是一份我们自己生成的 js。
 */
export async function transpile(
  jobDir: string,
  options: TranspileOptions = {},
): Promise<TranspileResult> {
  // flow 默认开（R23 起）。**必须在库层兜底**：CLI 走 pipeline（已兜底），
  // 但库/脚本直接调 transpile() 时 options.flow 是 undefined ——
  // 若不兜底，直接调用方的 flow 永远关（实测 fidelity/e2e 脚本因此跑的是旧产物）。
  options = { flow: true, ...options };
  const alertBox = options.alerts ?? new AlertCollector();
  const cssMode = options.css ?? "file";
  // 三个「路径类入参」都来自调用方（CLI --name/--css-dir、脚本 outDir），必须清洗：
  // 实测 `--name ../../kage-escape-test.html` 把产物写到了 jobs/ 根下（产物目录之外），
  // 写成 `../../README.md` 就会覆盖项目文件。safeRelPath 丢弃 `..` 段并做跨平台清洗。
  const cssDir = safeRelPath(options.cssDir ?? "css", "css");
  const outDirName = safeRelPath(options.outDir ?? `out${options.outSuffix ?? ""}`, "out");
  const selfContained = options.selfContained ?? true;

  const capturePath = path.join(jobDir, options.snapshot ?? "capture.json");
  // 唯一读入口：走 loadCapture 做版本迁移（0.1 旧快照纯透传），并做运行时 schema 校验。
  // 裸 JSON.parse + as 会绕过校验，旧数据读 flow 字段会 silently 得 undefined（docs/23 §3.4）。
  const raw = loadCapture(await readFile(capturePath, "utf8"), capturePath);
  const outDir = path.join(jobDir, outDirName);
  await mkdir(outDir, { recursive: true });
  if (cssMode === "file") await mkdir(path.join(outDir, cssDir), { recursive: true });

  // 文件名要在算路径前缀之前定下来：产物可能落在子目录（如 zh-CN/index.html），
  // 此时相对 out/ 的层级不同，../ 的数量必须跟着变，否则又是一堆 404。
  const route = routeOf(raw.meta.finalUrl);
  const rawFileName = safeRelPath(options.fileName ?? fileNameForRoute(route, options.rules), "index.html");
  const depth = depthOf(rawFileName);
  const up = "../".repeat(depth);

  // 产物默认自包含：素材复制进 out/assets/，这样 out/ 可以单独拷走、直接双击打开。
  //
  // 这里有三套「基准目录」，混用任意两个都会 404，必须各自算前缀：
  //   html 在 out/<up>/file.html   → 到素材：up + assetsDirFromOut
  //   css  在 out/<cssDir>/style.css → 到素材："../"×cssDir 段数 + assetsDirFromOut
  //   inline 模式的样式落在 html 的 style 属性里，url() 按 html 的基准解析
  //     → 必须用 html 的前缀，不能用 css 的（实测：曾把 ../assets 写进 html，断图）
  const assetsDirFromOut = selfContained ? "assets" : "../assets";
  const htmlAssetPrefix = `${up}${assetsDirFromOut}`;
  // cssDir 可能配成多级（--css-dir a/b），此前固定写 "../assets"，
  // 只对单级目录正确；多级时少了一层，引用会指到 out/a/assets。
  const cssBaseDepth = cssDir.replace(/\\/g, "/").split("/").filter((s) => s && s !== ".").length;
  const cssAssetPrefix = `${"../".repeat(cssBaseDepth)}${assetsDirFromOut}`;
  if (selfContained) {
    const srcAssets = path.join(jobDir, "assets");
    const dstAssets = path.join(outDir, "assets");
    await mkdir(dstAssets, { recursive: true });
    for (const a of raw.assets) {
      if (a.status !== "ok" || !a.localPath) continue;
      const fileName = path.basename(a.localPath);
      const from = path.join(srcAssets, fileName);
      const to = path.join(dstAssets, fileName);
      try {
        await unlink(to);
      } catch {
        /* 目标不存在是常态 */
      }
      try {
        // 必须做**独立复制**，不能用硬链接。
        // 实测：link(from, to) 后修改 out/assets/x.svg，采集快照 assets/x.svg 会同步变成
        // 修改后的内容（同一 inode）—— 产物不是"可独立编辑的副本"，反而污染了源快照，
        // 破坏可重放性。跨卷时 link 本来也会失败，统一 cp 也让行为与平台无关。
        await cp(from, to);
      } catch (err) {
        // 复制失败是真问题 —— 产物会引用不存在的文件（破图），必须让人知道。
        alertBox.error(
          "asset-copy-failed",
          "素材复制失败，产物会引用不存在的文件（破图）",
          `${path.basename(a.localPath)}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
        );
      }
    }
  }

  const htmlAssetMap = new Map<string, string>();
  const cssAssetMap = new Map<string, string>();
  for (const a of raw.assets) {
    if (a.status === "ok" && a.localPath) {
      const name = path.basename(a.localPath);
      htmlAssetMap.set(a.url, `${htmlAssetPrefix}/${name}`);
      cssAssetMap.set(a.url, `${cssAssetPrefix}/${name}`);
    }
  }

  let localRefs = 0;
  let remoteRefs = 0;
  let classSeq = 0;

  // D6 的 templateMap / makeClassName 定义在剪枝之后（需要 kept），见下方。
  const rules: string[] = [];

  /**
   * 哪张映射表：file 模式的 url() 会落到 style.css 里，按 css 基准；
   * inline 模式的 url() 直接落在 html 的 style 属性里，按 html 基准。
   * 之前一律用 cssAssetMap，inline 产物里写的是 ../assets（html 在 out/ 根），断图。
   */
  const assetMapForStyles = cssMode === "inline" ? htmlAssetMap : cssAssetMap;

  const rewriteUrls = (value: string, map: Map<string, string>): string => {
    const r = rewriteCssUrls(value, (url) => map.get(url) ?? null);
    localRefs += r.rewritten;
    remoteRefs += r.kept;
    return r.value;
  };

  /**
   * 重建 @font-face（docs/87）。
   *
   * 产物此前**从不输出 @font-face**：字体文件下载成功也不会被用上，页面回退到系统字体，
   * 字宽比原站宽，定宽盒里的文字于是溢出/被裁 —— python.org 导航的
   * "Success Stories" 直接显示成 "Success"。
   *
   * 只输出「至少有一个 src 落到本地素材」的字族：一个都没下到时不输出，
   * 否则产物会多出几条指向不存在文件的 @font-face（既不生效又吓人）。
   */
  const fontFaceCss = ((): string => {
    const faces = raw.meta.fonts ?? [];
    if (faces.length === 0) return "";
    const out: string[] = [];
    for (const face of faces) {
      const srcs: string[] = [];
      for (const url of face.urls) {
        // data: 自带字体数据（图标字体常见：远程只有 eot，可用的 woff 内联在 CSS 里），
        // 原样输出即可，不需要也不应该走素材映射。
        if (url.startsWith("data:")) {
          srcs.push(`url("${url}")`);
          continue;
        }
        const local = assetMapForStyles.get(url);
        if (local) srcs.push(`url("${local}")`);
      }
      if (srcs.length === 0) continue;
      const decls = [`font-family:${face.family}`, `src:${srcs.join(",")}`];
      if (face.style) decls.push(`font-style:${face.style}`);
      if (face.weight) decls.push(`font-weight:${face.weight}`);
      if (face.display) decls.push(`font-display:${face.display}`);
      out.push(`@font-face{${decls.join(";")}}`);
    }
    return out.join("\n");
  })();
  const fontBlock = fontFaceCss ? `${fontFaceCss}\n\n` : "";

  /** declsOf 的行为开关：不同渲染位置对「原站声明」的取舍不同 */
  interface DeclsOpts {
    /** 是否补 overflow:hidden。§7：产物里有内部渲染节点时必须不补 */
    injectOverflow: boolean;
    /** 是否丢掉 margin。进流的子项间距已由 gap 精确复现，margin 留着会再叠一次 */
    dropMargin: boolean;
    /** 是否丢掉流相关声明（align-self / order / flex-* / vertical-align） */
    dropFlowProps: boolean;
    /** 是否丢掉原站 flex 容器声明（justify-content / flex-wrap / gap / align-items…） */
    dropContainerFlowProps: boolean;
  }

  /**
   * 令牌表。`options.tokens` 为 false 时是 null，所有替换分支短路，
   * 产物与不接令牌时逐字节相同。
   *
   * 为什么在这里（transpile 内部）而不是调用方预处理 IR：
   * 令牌替换必须发生在「声明生成」这一步，因为需要按 CSS 属性名决定用哪张表
   * （`16px` 在 padding 上是 space 令牌、在 font-size 上是 text 令牌）。
   * 预处理 IR 拿不到属性名，会错换。
   */
  const tokenVars: TokenVars | null = options.tokens
    ? buildTokenVars(
        extractDesignSystem(
          raw.nodes,
          { source: raw.meta.finalUrl },
          // minUsage 放宽到 1：`kage tokens` 面向人工看色板，低于 2 次的视为噪音；
          // 但产物令牌化是另一回事——只要产物里有这个值，就值得给它一个变量名，
          // 否则会出现「同一个 16px，一半是 var(--space-4) 一半是字面值」的割裂产物。
          {
            minUsage: 1,
            // 产物令牌化必须补收高频非栅格值，否则同一元素的 padding 会出现
            // 「padding-right:var(--space-6) + padding-top:18px」的割裂。
            includeFrequent: true,
            // 门槛取 8 而不是 2：实测 vuejs 内页的非栅格值里，1px/1.95px/2.1px/
            // 4.37px 这类亚像素残留占了 15 个中的一半，全是 rem 换算与浏览器
            // 舍入的产物——人不会把它们当设计刻度，令牌化只会让 :root 变噪音。
            // 而 18px(82 次)/14px(27 次) 这类是真实的高频间距，必须收录。
            frequentMinUsage: 8,
          },
        ),
      )
    : null;
  const tokenDomains = options.tokenDomains ?? ["spacing"];

  /**
   * 把派生出来的 px 值格式化成「该用变量就用变量」。
   *
   * 为什么需要：D4 的 flex 派生声明（gap / padding-left / padding-top）是
   * 直接拼 `${n}px` 的，绕过了 declsOf 的令牌替换。结果同一元素的 padding
   * 会变成 `padding-top:var(--space-1); ... padding-top:16px` —— 前面令牌、
   * 后面字面值，且后者覆盖前者，令牌形同失效。
   *
   * 实测这个 bug 让某容器出现 4 条 padding 全被派生值盖回字面值。
   */
  const pxDecl = (prop: string, value: number): string => {
    if (!tokenVars) return `${prop}:${value}px`;
    const replaced = replaceDecl(prop, `${value}px`, tokenVars, { domains: tokenDomains });
    if (!replaced) return `${prop}:${value}px`;
    const varName = /^var\((--[^)]+)\)$/.exec(replaced)?.[1];
    if (varName) usedVars.add(varName);
    return `${prop}:${replaced}`;
  };
  /** 实际被 var() 引用到的变量名，用于裁剪 :root */
  const usedVars = new Set<string>();
  /** 因含非法字符被丢弃的声明，收尾时汇入 alerts */
  const droppedDecls: string[] = [];

  /** 返回该节点的 CSS 声明列表（不含 position/left... 这些由调用方补） */
  const declsOf = (node: KageNode, opts: DeclsOpts): string[] => {
    const decls: string[] = [];
    for (const [k, v] of Object.entries(node.style)) {
      if (SKIP_STYLE.has(k)) continue;
      // 注：`-kage-` 前缀的伪私有字段（如 iframe scrolling）**不需要在这里特殊过滤**——
      // isSafeCssDecl 的属性名规则是 `^[a-z][a-z0-9-]*$`，`-kage-xxx` 以 `-` 开头
      // 本来就被拒。这里曾写过一条显式的 startsWith 过滤，是冗余的第二道防线，
      // 删除后变异验证无法变红（因为第一道已经拦住）——冗余代码留着只会误导读者。
      if (opts.dropMargin && k.startsWith("margin")) continue;
      if (opts.dropFlowProps && FLOW_PROPS.has(k)) continue;
      if (opts.dropContainerFlowProps && CONTAINER_FLOW_PROPS.has(k)) continue;
      // CSS 值安全校验：`style` 是 z.record(z.string())，值不受约束，
      // 而这里是直接拼进 CSS 的。值里一个 `}` 就能闭合规则并注入任意 CSS
      // （实测 `16px}body{display:none}` 能让整页黑屏）。
      // 非法值直接丢弃并计入 alerts —— 合法的 CSS 值不会含 {};<>@ 这些字符，
      // 所以丢弃不会损失真实还原度。
      const pushSafe = (prop: string, value: string): void => {
        if (isSafeCssDecl(prop, value)) {
          decls.push(`${prop}:${value}`);
        } else {
          droppedDecls.push(`${prop}:${value.slice(0, 80)}`);
        }
      };

      if (k === "background-image") {
        pushSafe(k, rewriteUrls(v, assetMapForStyles));
        continue;
      }
      // 令牌替换：只换按属性域命中令牌的值，未命中一律保留字面值
      if (tokenVars) {
        const replaced = replaceDecl(k, v, tokenVars, { domains: tokenDomains });
        if (replaced) {
          const varName = /^var\((--[^)]+)\)$/.exec(replaced)?.[1];
          if (varName) usedVars.add(varName);
          pushSafe(k, replaced);
          continue;
        }
      }
      pushSafe(k, v);
    }
    if (!node.style["box-sizing"]) decls.push("box-sizing:border-box");
    // §7 不变式：基线产物里任意两节点可见像素互不裁切，所以「子树收进父盒 +
    // 移除该父盒 overflow」在几何贴合时是像素等价变换。反过来，一旦节点有了
    // 内部渲染节点，overflow:hidden 就从「形同虚设」变成「真的裁切」：
    // 父盒与子项边界精确贴合，任何 0.1px 舍入都会被切成一条缺边。
    //
    // ⛔ R81：inline 文字节点不靠「不注入」来救，而是先把盒子撑到行高
    // （见下方 lineHeightBoxFix）。实测「不注入 overflow」会让文字溢出盒子，
    // 在绝对定位重叠的场景里画到别人身上，总分反而从 97.6 降到 97.3。
    if (opts.injectOverflow && !node.style["overflow-x"] && !node.style["overflow-y"]) {
      decls.push("overflow:hidden");
    }
    return decls;
  };

  /**
   * 统一出口：inline 返回 style 属性，file 返回 class 名并把规则塞进 rules。
   *
   * 两种形态：
   *   absolute — 定位到相对 origin 的坐标（D3 基线，逐字节不变）
   *   inFlow   — 进流，位置交给父容器 flex 决定，只留 position:relative 作
   *              自身绝对定位子节点（伪元素）的参照系
   *
   * `tail` 是必须排在原站声明**之后**的派生声明（flex 容器的 display/gap/padding）。
   * 顺序在这里统一保证，调用方不用做字符串拼接 —— 曾经用「取最后一条规则再追加」
   * 的写法，file 模式下会改写错规则（并发两次 emitStyle 时索引就飘了）。
   */
  /**
   * 决定一个节点该用哪个 HTML 标签渲染。
   *
   * ## 为什么必须保留语义标签
   *
   * 实测（保真度审计，scripts/fidelity.ts）：产物里所有节点都是 `<div>`，
   * 6 站交互元素保留率**全部 0%**。具体后果：
   * - 189 个 `<a href>` 全变成 `<div>` → **所有链接不可点击**
   * - 20 个 `<button>`、input 全变 div → 表单不可用
   *
   * 而采集侧的 IR **是有 `href` 的**（189 个 a 节点全部记录了 href），
   * 只是直译器从来没用它。
   *
   * ## 为什么这不影响像素
   *
   * 产物里每个节点都是 `position:absolute` + 显式 width/height + 显式
   * font/color/line-height，几何与样式完全由 CSS 钉死。在这个前提下
   * `<a>`/`<button>`/`<span>` 与 `<div>` 的渲染结果逐像素相同
   * （实测验证：同 class 下 a 与 div 都是 100×40、display:block）。
   *
   * ## 必须显式重置浏览器默认样式（实测踩到）
   *
   * 语义标签不是「白改名」，浏览器给它们带了默认样式，而采集侧的
   * `PROPS_K` 白名单**没有采集**这些属性：
   * - `<a>`：默认 `text-decoration: underline`。实测 189 个 a 全部被加下划线，
   *   采集里 188/189 个节点根本没有 `text-decoration-line` 字段 → 无法靠 CSS 覆盖
   * - `<button>`：默认 `appearance:auto` + `2px outset` 边框 + `rgb(240,240,240)` 背景
   *
   * 实测后果：改用语义标签后 vuejs 内页差异像素 175072 → 179515（+4443），
   * 全是这些默认样式染上的。所以渲染时必须显式归零：
   * `text-decoration:none` / `appearance:none` / `border:0` /
   * `background:transparent` / `padding:0` / `font:inherit`。
   *
   * ## 保守白名单
   *
   * 只放**几何与 div 完全一致**的标签。刻意不含：
   * - `table/tr/td`：有独立的表格布局算法，改标签会重排
   * - `ul/ol/li`：默认 `list-style` 与 padding，产物样式未必覆盖全
   * - `h1~h6`：默认 font-size/weight/margin 差异大（虽然产物写了 font，
   *   但 `margin` 被 `dropMargin` 丢了，改成 h2 会多出默认下边距）
   * - `p`：默认 margin 同理
   *
   * 这些都是「像素风险 > 语义收益」，先不放。要放得先逐个验证。
   */
  const SAFE_SEMANTIC_TAGS = new Set(["a", "button", "span", "label", "strong", "em", "code", "small", "b", "i"]);

  const renderTagOf = (node: KageNode): string => {
    const t = node.tag.toLowerCase();
    // 无 href 但带折叠标记：保留 <button> 才有键盘操作
    if (t === "a" && toggleOf(node)) return "button";
    // a 必须有 href 才有意义（无 href 的 a 是锚点占位，保持 div 更安全）
    if (t === "a") return node.href && isSafeLinkHref(node.href) ? "a" : "div";
    // svg / path / g：只有拿到了形状数据才值得输出真标签，否则空 svg 反而多一层
    if (t === "svg") return "svg";
    if (t === "path") return node.d ? "path" : "div";
    // SVG 分组：必须给真 <g>，否则子 path 被包进 div 后不会渲染（第104轮 example.com 书本图标实测）
    if (t === "g") return "g";
    // 第 106 轮：SVG 图形/定义标签输出真标签（几何/引用属性来自采集的 svgAttrs）。
    // 缺关键几何属性的退化节点仍回退 div，避免产出不可见的空壳形状。
    const svgCanon = SVG_TAG_CANON[t];
    if (svgCanon) {
      const a = node.svgAttrs;
      if (t === "defs") return "defs";
      if (t === "rect") return a?.width !== undefined && a?.height !== undefined ? "rect" : "div";
      if (t === "circle") return a?.r !== undefined ? "circle" : "div";
      if (t === "ellipse") return a?.rx !== undefined && a?.ry !== undefined ? "ellipse" : "div";
      if (t === "line") {
        return a?.x1 !== undefined && a?.y1 !== undefined && a?.x2 !== undefined && a?.y2 !== undefined ? "line" : "div";
      }
      if (t === "polyline" || t === "polygon") return a?.points !== undefined ? svgCanon : "div";
      if (t === "use") return a?.href?.startsWith("#") ? "use" : "div";
      if (t === "stop") return a?.["stop-color"] !== undefined || a?.offset !== undefined ? "stop" : "div";
      return a?.id !== undefined ? svgCanon : "div";
    }
    if (SAFE_SEMANTIC_TAGS.has(t)) return t;
    return "div";
  };

  /**
   * 语义标签的默认样式归零声明。
   *
   * 不能靠采集的 computed style 覆盖——PROPS_K 白名单里没有这些属性
   * （实测 188/189 个 a 节点无 text-decoration-line）。
   * 所以按标签注入归零声明，位置在 decls **之前**，让采集到的真实声明覆盖它
   * （若原站真有下划线，采集会带 underline，会覆盖这里的 none）。
   */
  const resetDeclsFor = (node: KageNode): string[] => {
    const t = node.tag.toLowerCase();
    if (t === "a") {
      // 只有「采集里确实没有 decoration 字段」时才需要归零；
      // 若有，采集的真实值会覆盖这个 none，所以无条件加也安全。
      return ["text-decoration:none"];
    }
    if (t === "svg") {
      // SVG 默认 display:inline，会产生 line-height 基线空隙（多出几像素）。
      // 产物本来就是绝对定位，显式 block 更稳。
      return ["display:block", "overflow:visible"];
    }
    if (t === "button") {
      return [
        "appearance:none",
        "-webkit-appearance:none",
        "border:0",
        "background:transparent",
        "padding:0",
        "font:inherit",
        "color:inherit",
      ];
    }
    return [];
  };

  // 无可见尺寸的定位锚点独立于剪枝后的节点树，避免空 section 被剪掉后目录失效。
  const anchorTargets = new Map<string, { id: string; x: number; y: number; hidden: boolean }>();
  for (const node of raw.nodes) {
    const id = node.domId;
    if (id && !anchorTargets.has(id)) {
      anchorTargets.set(id, {
        id: `kage-anchor-${anchorTargets.size}`,
        x: node.rect[0],
        y: node.rect[1],
        hidden: node.visHidden === true,
      });
    }
  }
  const usedAnchors = new Set<string>();
  const localHref = (href: string): string => {
    try {
      const source = new URL(raw.meta.finalUrl || raw.meta.url);
      const link = new URL(href, source);
      if (link.origin !== source.origin || link.pathname !== source.pathname || link.search !== source.search || !link.hash) return href;
      const target = anchorTargets.get(decodeURIComponent(link.hash.slice(1)));
      if (!target) return href;
      usedAnchors.add(target.id);
      return `#${target.id}`;
    } catch { return href; }
  };

  const toggleSpecs: ToggleSpec[] = [];
  /** 仅将目标存在的同页链接本地化；跨页、外链、mailto 保持源站语义。 */
  /** 第 106 轮：把采集到的 SVG 属性按白名单渲染为 HTML 属性（读侧二次校验） */
  const renderSvgAttrs = (node: KageNode): string => {
    let out = "";
    if (!node.svgAttrs) return out;
    for (const [k, v] of Object.entries(node.svgAttrs)) {
      if (!SVG_ATTR_ALLOW.has(k)) continue;
      if (typeof v !== "string" || v.length === 0 || v.length > 8000) continue;
      // 属性值里出现引号/尖括号不是合法 SVG 几何/引用值，直接丢弃（转义之外再加一道）
      if (/["<>]/.test(v)) continue;
      if (k === "href" && !v.startsWith("#")) continue;
      if ((k === "clip-path" || k === "mask" || k === "filter") && v !== "none" && !/^url\(["']?#[\w.-]+["']?\)$/.test(v.trim())) continue;
      out += ` ${k}="${esc(v)}"`;
    }
    return out;
  };

  const renderExtraAttrs = (node: KageNode): string => {
    const t = node.tag.toLowerCase();
    const toggle = toggleOf(node);
    if (toggle) toggleSpecs.push(toggle);
    const fold = toggle
      ? ` id="${esc(node.domId!)}" aria-controls="${esc(node.ariaControls!)}" aria-expanded="${node.ariaExpanded!}"`
      : "";
    // 折叠标记只挂在 a / button 上；其他元素只在有独立定位锚点需求时保留 id
    const foldAttr = t === "a" || t === "button" ? fold : "";
    if (t === "a" && node.href) {
      // 协议白名单：javascript:/vbscript:/data:text/html 点击即执行脚本，
      // 直接写进产物等于把后门带进用户自己的站点（实测可复现）。
      if (!isSafeLinkHref(node.href)) return foldAttr;
      return `${foldAttr} href="${esc(localHref(node.href))}" rel="noopener noreferrer"`;
    }
    // SVG：viewBox 决定坐标系，d 决定形状。两者都从采集的 IR 来。
    // 注意 <path> 必须放在 <svg> 内部才有意义——采集时 path 的 parent 就是 svg，
    // 所以渲染树形时会自然嵌套（前提是该 svg 被认作 flex 容器或顶层兄弟）。
    const svgAttrs = renderSvgAttrs(node);
    if (t === "svg") {
      // viewBox 只从 node.viewBox 输出一次（旧版/手工 IR 若只在 svgAttrs 里也兜底取用）
      const rawVb = node.viewBox ?? node.svgAttrs?.viewBox;
      const vb = rawVb ? ` viewBox="${esc(rawVb)}"` : "";
      // 去掉 renderSvgAttrs 已输出的 viewBox，避免同一属性出现两次
      const dedupAttrs = svgAttrs.replace(/ viewBox="[^"]*"/g, "");
      return `${vb} xmlns="http://www.w3.org/2000/svg"${dedupAttrs}`;
    }
    const isRealSvgNode = t === "g" || t === "path" || SVG_TAG_CANON[t] !== undefined;
    // 第 106 轮：path/rect/circle/ellipse/line/polyline/polygon/use 统一补 fill/stroke；
    // 几何/引用属性来自 svgAttrs（path 的 d 仍来自 node.d 以兼容旧快照）。
    if (SVG_SHAPE_TAGS.has(t)) {
      let attrs = svgAttrs;
      if (t === "path" && node.d) attrs = ` d="${esc(node.d)}"` + attrs;
      // fill / stroke 必须用采集到的真实值，**不能写死 currentColor**。
      // 实测踩到的坑：搜索放大镜是「描边图标」（fill:none + stroke:rgba(60,60,60,.7)
      // + stroke-width:1.6px），写死 fill="currentColor" 会把它填成实心圆点。
      const fill = node.svgFill ?? (t === "path" ? "currentColor" : "");
      if (fill) attrs += ` fill="${esc(fill)}"`;
      if (node.svgStroke) {
        attrs += ` stroke="${esc(node.svgStroke)}"`;
        if (node.svgStrokeWidth) attrs += ` stroke-width="${esc(node.svgStrokeWidth)}"`;
      }
      return attrs;
    }
    if (node.svgAttrs && isRealSvgNode) return svgAttrs;
    return foldAttr;
  };

  // D6：模板识别与可读类名。声明放前面（emitStyle 要用），
  // 实际内容在剪枝之后填充（classifyAll 需要 kept）。
  let templateMap: Map<string, TemplateMatch> = new Map();

  const emitStyle = (
    parts: { mode: "absolute"; left: number; top: number } | { mode: "inFlow" },
    size: { w: number; h: number },
    decls: string[],
    tail: string[] = [],
    /** D6：该节点的可读类名与模板信息。不传则回落到 k1..kN（兼容既有调用） */
    naming?: { cls: string; node: KageNode },
  ): string => {
    /**
     * 合并声明并对同名属性去重：**后者（派生值）胜出**，但保留在前者的位置。
     *
     * 为什么必须去重而不是「靠 CSS 后者覆盖前者」：
     * 1. 令牌化后，原站声明可能是 `padding-top:var(--space-4)`，
     *    派生声明是 `padding-top:16px` —— 后者覆盖前者，令牌白写了。
     * 2. 同一属性在一份规则里出现两次，人读产物时会以为写错了。
     * 实测 vuejs 内页有 12 个 flex 容器出现这种重复。
     *
     * 保留在前者的位置（而非追加到末尾）是为了让声明顺序稳定，
     * 便于产物 diff 与人工阅读——位置不影响 CSS 语义，同名属性本来就只有最后一个生效。
     */
    const mergeDecls = (list: string[]): string[] => {
      const order: string[] = [];
      const byProp = new Map<string, string>();
      for (const d of list) {
        const colon = d.indexOf(":");
        const prop = colon > 0 ? d.slice(0, colon) : d;
        if (!byProp.has(prop)) order.push(prop);
        byProp.set(prop, d);
      }
      return order.map((p) => byProp.get(p)!);
    };

    const base =
      parts.mode === "absolute"
        ? mergeDecls([
            "position:absolute",
            `left:${parts.left}px`,
            `top:${parts.top}px`,
            `width:${size.w}px`,
            `height:${size.h}px`,
            ...decls,
            ...tail,
          ])
        : mergeDecls([
            "position:relative",
            `width:${size.w}px`,
            `height:${size.h}px`,
            ...decls,
            ...tail,
          ]);
    if (cssMode === "inline") return ` style="${esc(base.join(";"))}"`;
    if (!naming) {
      // 没传命名信息 → 保持旧行为（k1..kN），供不关心可读性的调用方使用
      const k = `k${++classSeq}`;
      rules.push(`.${k}{${base.join(";")}}`);
      return ` class="${k}"`;
    }
    const tpl = templateMap.get(naming.node.id);
    // 规则前加一行注释，说明这个类是什么、为什么这么判 —— 这才是「可读可改」
    const comment = tpl && tpl.kind !== "box" ? `/* ${naming.node.tag} · ${tpl.kind} · ${tpl.reason} */\n` : "";
    rules.push(`${comment}.${naming.cls}{${base.join(";")}}`);
    return ` class="${naming.cls}"`;
  };

  const body: string[] = [];

  // 剪枝必须在拍平之后：此时父子关系已丢弃、不存在继承与裁切，
  // 「自己没画东西」等价于「删了对像素没影响」。
  //
  // D4 起判据加「无子节点」：现在的产物会按父子关系嵌套，布局信息全在
  // 父子关系里，把结构容器剪掉等于先把要推断的对象删了（1118→1003 而非 592）。
  // 折叠面板的控制目标必须存活：即使它因 visibility:hidden 被判无绘制，
  // 删掉后切换脚本就没有可切换的对象，交互直接失效。
  const controlled = new Set<ToggleSpec>();
  for (const node of raw.nodes) {
    const spec = toggleOf(node);
    if (spec) controlled.add(spec);
  }
  const isControlled = (node: KageNode): boolean => node.domId !== undefined && [...controlled].some((spec) => spec.controls === node.domId);

  const pruned = options.prune === false
    ? { kept: raw.nodes, keptIndex: raw.nodes.map((_n, i) => i), prunedCount: 0 }
    // 显式传 keepContainers: true —— 默认值恰好是 true，但 D4 的布局推断完全依赖
    // 结构容器存活，靠默认值兜着太脆（改一次默认值就静默毁掉整个推断）。
    : prunePaintless(raw.nodes, { keepContainers: true });
  // 救回被剪掉的控制目标（保持原顺序，剪枝结果之外的节点追加在后面）
  const kept = [...pruned.kept, ...raw.nodes.filter((node, i) => !pruned.keptIndex.includes(i) && isControlled(node))];
  const keptIndex = [...pruned.keptIndex, ...raw.nodes.map((_n, i) => i).filter((i) => !pruned.keptIndex.includes(i) && isControlled(raw.nodes[i] as KageNode))];
  const prunedCount = pruned.prunedCount - (kept.length - pruned.kept.length);
  const keptSet = new Set(keptIndex);

  // D6：模板识别（需要 kept 的兄弟关系）。只影响类名与注释，不影响样式与几何。
  templateMap = classifyAll(kept);

  // flow 行内子元素引用是 node.id（如 "n515"），渲染时需要反查回数组下标
  const nodeIndexById = new Map<string, number>();
  for (let ni = 0; ni < raw.nodes.length; ni++) nodeIndexById.set((raw.nodes[ni] as KageNode).id, ni);


  /**
   * 生成可读类名：`<模板>-<原站短名>`，重名时加序号。
   * 例：`btn-docsearch`、`card-vt-menu`、`navbar-vpnav-nav-bar`、`list-menu-item`。
   * 原站类名取不到时退化为纯模板名 + 序号（如 `box`、`box-2`）。
   */
  const usedClassNames = new Set<string>();
  const makeClassName = (node: KageNode): string => {
    const tpl = templateMap.get(node.id);
    const prefix = tpl ? TEMPLATE_CLASS_PREFIX[tpl.kind] : "box";
    const short = readableName(node.cls);
    const base = short ? `${prefix}-${short}` : prefix;
    let name = base;
    let i = 1;
    while (usedClassNames.has(name)) name = `${base}-${++i}`;
    usedClassNames.add(name);
    return name;
  };

  // P2 推断：必须跑在**完整树**上。交叉轴齐平要看得见全部直子项，
  // 用 keptSet 过滤「是否会渲染」——被剪掉的子项不进 items，否则流里会留空洞。
  const layoutPlan: LayoutPlan =
    options.layout === "absolute"
      ? {
          flex: new Map(),
          rejects: [],
          stats: {
            containersConverted: 0,
            itemsInFlow: 0,
            leftTopSaved: 0,
            netDeclDelta: 0,
            lossyContainers: 0,
            rejected: {},
          },
          // absolute 模式（renderFlat）不做 flow：F5 承诺与 D3 逐字节一致
          flow: new Map(),
          flowRejects: [],
          flowStats: { flowContainers: 0, flowRuns: 0, flowChars: 0, rejected: {} },
        }
      : planLayout(raw.nodes, keptSet);

  // 被 flow 容器内联引用的子节点：由 renderFlowNode 内联输出，
  // **绝不能**再被顶层循环或父级递归单独渲染一遍（否则文字/元素重复出现）。
  const flowInlineChildIdx = new Set<number>();
  if (options.flow) {
    for (const [, plan] of layoutPlan.flow) {
      const pnode = raw.nodes[plan.parentIdx] as KageNode;
      for (const run of pnode.flow?.runs ?? []) {
        if (run.k === "n") {
          const ci = nodeIndexById.get(run.id);
          if (ci !== undefined) flowInlineChildIdx.add(ci);
        }
      }
    }
  }

  // 完整树的直子索引。注意木格式是「原始下标」，不做重映射：
  // 剪掉的父节点不会把它保留的子节点提升上来 —— 那些子节点按 nested 判定
  // 会退化成 #kage-root 的绝对定位兄弟，与 D3 基线一致。
  const kidsOfFull = buildChildIndex(raw.nodes);
  /** 该节点会被渲染的直子项（文档顺序） */
  const keptKidsOf = (i: number): number[] =>
    (kidsOfFull[i] ?? []).filter((k) => keptSet.has(k));

  /**
   * 收拢判定（§4）：
   *   inFlow(i) = i 的父节点是转换容器 && i ∈ 该容器的 items
   *   nested(i) = inFlow(i) || nested(父节点)
   *
   * **未 nested 的节点必须仍是 #kage-root 的兄弟**，绝对定位 + 文档坐标
   * —— 这是「与 D3 逐字节一致」的落地方式，也是 M4（root 子元素降幅）能
   * 如实反映「收拢真的发生了」的前提。若无条件按父子关系嵌套 DOM，
   * root 子元素会永远变成 1，指标就失去意义了。
   *
   * 递归而非按 depth 排序：父不一定比子先算完（数组是文档顺序，不保证深度序）。
   */
  const mockNode = raw.nodes;
  const nestedMemo = new Map<number, boolean>();

  const isNested = (i: number): boolean => {
    const hit = nestedMemo.get(i);
    if (hit !== undefined) return hit;
    const p = mockNode[i]?.parent ?? null;
    let v: boolean;
    if (p === null) {
      v = false;
    } else {
      const plan = layoutPlan.flex.get(p);
      const inFlow = plan ? plan.items.includes(i) : false;
      // ⛔ R80：父节点裁剪且本节点越界 → 必须保持嵌套。
      //
      // 不加这条，people 的整条轮播会被拍平：`.swiper-container{overflow:hidden}`
      // 的 6 个 slide 靠 position:relative + left 排开，除正中那个之外全都越界、
      // 本该被父节点裁掉。拍平后裁剪关系消失，越界部分原样画出。
      // 实测收益：首屏差异 234,345px → 27,170px，首屏 80.3 → 96.2，总分 95.8 → 97.6。
      //
      // 判据只看「父裁剪 ∧ 本节点越界」两个可观测事实，不猜布局模式。
      // 详见 codegen/clip-nesting.ts 的推导与边界。
      const self = mockNode[i];
      const par = mockNode[p];
      // 受控隐藏面板的后代必须嵌套在面板内：面板初始 display:none，
      // 平铺到 root 的兄弟不会随面板显隐（会在面板收起时仍然露出）。
      const inTogglePanel = self?.toggleHidden === true && par?.toggleHidden === true;
      // ⛔ 第 104 轮：SVG 子节点必须嵌套在 <svg> 内。旧逻辑只按 flex/裁剪/堆叠判定，
      // svg 不是 flex 容器时 path/g 被拍平到 #kage-root 成为 `<svg></svg><path>` 兄弟，
      // path 脱离 svg 不渲染（example.com 书本图标整块消失、门禁报空壳 SVG）。
      const insideSvg = (par?.tag ?? "").toLowerCase() === "svg";
      const clippedByParent = self && par ? mustNestForClip(self, par) : false;
      // ⛔ R81：父节点 z-index 为正数且与子节点重叠 → 必须保持嵌套。
      // 拍平后两者成为同层兄弟，父的 z-index 会盖住子节点。
      // 实测 people 跑马灯：父 .news-container{z-index:9} 与子 .news-wrapper 矩形完全重合，
      // 拍平后整条跑马灯文字墨量 262,584 → 0。
      const stackedByParent = self && par ? mustNestForStacking(self, par) : false;
      v = inFlow || inTogglePanel || clippedByParent || stackedByParent || insideSvg || isNested(p);
    }
    nestedMemo.set(i, v);
    return v;
  };


  /**
   * 平铺形态的 declsOf 开关，等价于 D4 之前那三个写死的 boolean：
   * 无条件补 overflow:hidden、margin 与流属性原样保留。
   */
  const FLAT_DECLS: DeclsOpts = {
    injectOverflow: true,
    dropMargin: false,
    dropFlowProps: false,
    dropContainerFlowProps: false,
  };

  /**
   * 递归渲染。
   *
   * @param i      节点下标（原始数组下标）
   * @param origin 最近一个「绝对定位祖先」的内容盒原点。绝对定位子节点要相对它算
   *               left/top —— 收拢后我们要的是「相对父盒」而非「文档坐标」，
   *               否则嵌套一层就偏一次父的偏移量。
   * @param inFlow 该节点是否作为 flex item 进流（位置由父容器决定，不写 left/top）
   */
  /**
   * 行内元素样式（flow 容器内部的行内子元素用）。
   *
   * 与 emitStyle 的区别：这里是**行内流**里的元素，不能有 position/left/top/width/height
   * ——它的位置与宽度由浏览器按文字流算，硬写死会把流排版again变成绝对定位（等于白做）。
   * 只发「影响文字外观」的声明（字体/颜色/背景/边框/圆角等）。
   */
  const emitInlineStyle = (node: KageNode, cls: string): void => {
    const declsForInline: string[] = [];
    // 复用 declsOf 但关掉一切布局相关的派生：不补 overflow、不丢 margin（行内 margin 有意义）、
    // 丢掉 position/top/left/width/height/display（这些由流决定）
    const rawDecls = declsOf(node, {
      injectOverflow: false,
      dropMargin: false,
      dropFlowProps: false,
      dropContainerFlowProps: false,
    });
    for (const d of rawDecls) {
      const prop = d.slice(0, d.indexOf(":"));
      // 行内元素：位置/尺寸/定位一律不发（由文字流决定）
      if (["position", "top", "right", "bottom", "left", "width", "height", "display", "float"].includes(prop)) continue;
      declsForInline.push(d);
    }
    // 语义标签默认样式归零（如 <a> 的 underline、<code> 的等宽底色）
    const reset = resetDeclsFor(node);
    if (reset.length > 0) declsForInline.unshift(...reset);
    rules.push(`.${cls}{${declsForInline.join(";")}}`);
  };

  /**
   * 伪元素渲染（docs/87）。
   *
   * 三处曾经踩实的错法，都在这一个函数里收口：
   * 1. **一律绝对定位**：旧代码不分 position 直接画成 `left:0;top:0` 的 div。原站的行内
   *    伪元素（如 `a::before{content:'>>>'}`、图标字体字形）于是全部叠到正文左上角 ——
   *    python.org 的 "Learn More" 与 `>>>` 叠字就是这么来的。
   * 2. **丢掉 display**：SKIP_STYLE 里含 display，`display:none` 的伪元素内容照旧输出。
   *    实测 `<body>` 的 `::after{content:'drawer_navigation load_supernavs';display:none}`
   *    被渲染成可见文字，泄漏进 `document.body.innerText`。
   * 3. **顺序固定在后**：::before 也排在文字之后，行内流里位置就错了。
   *
   * 现在的规则：
   * - `display:none` / `visibility:hidden` → 完全不输出
   * - 没有文字也没有可见盒子（清浮动的 `content:"";display:table`）→ 不输出，只是空壳
   * - 原 position 是 absolute/fixed → 保持绝对定位，left/top 用**原值**（相对父盒 padding box）
   * - 其余 → 回到行内流：`<span data-pseudo>`，不发定位/尺寸（inline-block 例外）
   */
  const buildPseudo = (
    node: KageNode,
    which: "before" | "after",
    size: { w: number; h: number },
    inlineOnly = false,
  ): string | null => {
    const pse = node.pse?.[which];
    if (!pse) return null;
    const st = pse.style;
    const display = st["display"] ?? "inline";
    if (display === "none") return null;
    if ((st["visibility"] ?? "visible") === "hidden") return null;
    const num = (k: string): number => {
      const v = Number.parseFloat(st[k] ?? "");
      return Number.isFinite(v) ? v : 0;
    };
    const text = pseudoText(pse.content);
    const hasPaint =
      (!!st["background-image"] && st["background-image"] !== "none") ||
      num("border-top-width") > 0 ||
      num("border-bottom-width") > 0 ||
      num("width") > 0 ||
      num("height") > 0;
    if (text === "" && !hasPaint) return null;
    const pos = st["position"] ?? "static";
    const isAbs = pos === "absolute" || pos === "fixed";
    if (isAbs && inlineOnly) return null;
    // 声明先按 [属性, 原值] 收着：url() 落到哪个文件决定用哪套素材前缀，
    // css 里是 ../assets/，html 的 style 属性里是 assets/。
    const pairs: Array<[string, string]> = [];
    for (const [prop, value] of Object.entries(st)) {
      if (prop === "content") continue;
      if (isAbs) {
        if (SKIP_STYLE.has(prop) && prop !== "display") continue;
      } else {
        if (
          [
            "position",
            "top",
            "right",
            "bottom",
            "left",
            "float",
            "clear",
            "transform",
            "filter",
            "backdrop-filter",
            "transition",
            "animation",
            "visibility",
            "pointer-events",
          ].includes(prop)
        )
          continue;
        if ((prop === "width" || prop === "height") && display === "inline") continue;
      }
      pairs.push([prop, value]);
    }
    if (isAbs) {
      const absDecls = pairs.map(([prop, value]) => prop + ":" + (prop === "background-image" ? rewriteUrls(value, assetMapForStyles) : value));
      const style = emitStyle({ mode: "absolute", left: num("left"), top: num("top") }, size, absDecls);
      return "<div data-pseudo=\"" + which + "\"" + style + ">" + esc(text) + "</div>";
    }
    // 行内伪元素不回退到绝对定位，也不走 emitStyle（它会补 position/width/height）。
    // file 模式给一条独立类规则，让 url() 仍落在 style.css 里；inline 模式才写 style 属性。
    const map = cssMode === "inline" ? htmlAssetMap : cssAssetMap;
    const rendered = pairs.map(([prop, value]) => prop + ":" + (prop === "background-image" ? rewriteUrls(value, map) : value));
    if (rendered.length === 0) {
      return "<span data-pseudo=\"" + which + "\">" + esc(text) + "</span>";
    }
    if (cssMode === "inline") {
      return (
        "<span data-pseudo=\"" + which + "\" style=\"" + esc(rendered.join(";")) + "\">" + esc(text) + "</span>"
      );
    }
    const pcls = "pseudo-" + ++classSeq;
    rules.push("." + pcls + "{" + rendered.join(";") + "}");
    return "<span data-pseudo=\"" + which + "\" class=\"" + pcls + "\">" + esc(text) + "</span>";
  };

  /**
   * 渲染 flow 容器（混排文字的方案 D 落地）。
   *
   * 结构：
   *   <div class="..." data-flow="nX" style="position:absolute;left;top;width">
   *     文本段1<a class="...">行内子元素</a>文本段2...
   *   </div>
   *
   * 关键点（每条都对应 docs/23 §3.2 的一条代码事实）：
   * - **height 不发**（F3）：高度由内容流决定，写死会裁掉换行后的行
   * - **width 发**（F3）：宽度是断行的依据，必须精确
   * - typography 全发（F2）：字号/行高/字重/字距/对齐/white-space 决定断行
   * - runs 里 k:'n' 的行内子元素**不进 DOM 子树**（它们是行内输出，不是嵌套）
   */
  const renderFlowNode = (i: number, origin: readonly [number, number], inFlow: boolean): string => {
    const node = raw.nodes[i] as KageNode;
    const flow = node.flow!;
    const [x, y, w, h] = node.rect;
    void h;

    // 容器的样式：绝对定位 + 宽度 + typography。**不发 height**。
    const containerDecls = declsOf(node, {
      injectOverflow: false, // flow 容器不能 overflow:hidden（会裁掉重排溢出，F3）
      dropMargin: true,      // margin 已在 rect 里（同 renderNode 的理由）
      dropFlowProps: inFlow,
      dropContainerFlowProps: false,
    });
    // 删掉 height（declsOf 不直接给 height，但原站 style 里可能有，保险起见过滤）
    const filtered = containerDecls.filter((d) => !d.startsWith("height:") && !d.startsWith("overflow"));
    const reset = resetDeclsFor(node);
    if (reset.length > 0) filtered.unshift(...reset);
    if (node.visHidden) filtered.push("visibility:hidden");
    // 受控隐藏面板（toggleHidden 且是 aria-controls 目标）初始仍应隐藏，
    // 即使走 flow 渲染也要发 display:none（renderNode 分支同样处理）。
    if (node.toggleHidden && isControlled(node)) filtered.push("display:none");

    const cls = makeClassName(node);
    const tpl = templateMap.get(node.id);
    const comment = tpl && tpl.kind !== "box" ? `/* ${node.tag} · ${tpl.kind} · flow · ${tpl.reason} */\n` : "";
    const baseStyle: string[] = [];
    if (inFlow) {
      baseStyle.push("position:relative", `width:${w}px`);
    } else {
      baseStyle.push("position:absolute", `left:${Math.round((x - origin[0]) * 10) / 10}px`, `top:${Math.round((y - origin[1]) * 10) / 10}px`, `width:${w}px`);
    }
    // white-space 决定「换行怎么算」，是 flow 最关键的排版参数：
    // - 普通段落：用 normal（交给浏览器按容器宽度断行）
    // - 代码块：**必须保留 pre / pre-wrap**，否则换行被吞、代码挤成一行（实测会全乱）
    // - 原站明确 nowrap 就照发
    //
    // 实测教训：v3 之前无条件把非 normal 的 white-space 都覆盖成 normal，
    // 只处理了「!= normal 就不发」的情况——代码块因此丢了换行，视觉完全错。
    const ws = node.style["white-space"];
    if (!ws) {
      baseStyle.push("white-space:normal");
    } else {
      // 原值照发（pre / pre-wrap / pre-line / nowrap 都要保留）
      baseStyle.push(`white-space:${ws}`);
    }
    baseStyle.push(...filtered);
    rules.push(`${comment}.${cls}{${baseStyle.join(";")}}`);

    // 渲染 runs：文本段原样输出，行内子元素渲染为无定位的行内元素
    const innerParts: string[] = [];
    // 容器自身的伪元素（docs/87）：::before 放在所有 run 之前，::after 放到最后。
    // flow 容器原本只输出 runs，`p::before{content:'•'}` 这类列表符号/引号直接丢了。
    const beforePse = buildPseudo(node, "before", { w, h });
    const afterPse = buildPseudo(node, "after", { w, h });
    if (beforePse) innerParts.push(beforePse);
    for (const run of flow.runs) {
      if (run.k === "t") {
        innerParts.push(esc(run.s));
      } else {
        // 行内子元素：它在 nodes 里的下标由 id 反查
        const childIdx = nodeIndexById.get(run.id);
        if (childIdx === undefined) continue; // 引用悬空（已被剪），跳过不渲染
        const child = raw.nodes[childIdx] as KageNode;
        const childCls = makeClassName(child);
        emitInlineStyle(child, childCls);
        const childTag = renderTagOf(child);
        const childExtra = renderExtraAttrs(child);
        const childMeta = (child.cls ? ` data-cls="${esc(child.cls.slice(0, 60))}"` : "") + ` data-tag="${esc(child.tag)}"`;
        // 优先用 run.t（采集端带的完整文字，含嵌套 span 的文字）；没有才用 child.text。
        // 代码块高亮是 <code><span><span>tok</span></span></code>，内联渲染不递归，
        // 只用 child.text 会拿到空串、整块代码文字消失（实测踩过）。
        const inlineText = run.t !== undefined ? run.t : (child.text ?? "");
        // 行内子元素自己的伪元素也要输出（docs/87）：图标字体字形（`span::before` 承载
        // glyph）、`a::before{content:'>>>'}` 都落在这一层。只走行内形式 ——
        // 绝对定位伪元素挂在行内元素里，会相对外层定位盒定位，反而把文字挤出流。
        const childSize = { w: child.rect[2], h: child.rect[3] };
        const childBefore = buildPseudo(child, "before", childSize, true);
        const childAfter = buildPseudo(child, "after", childSize, true);
        innerParts.push(
          `<${childTag} class="${childCls}"${childMeta}${childExtra}>` +
            (childBefore ?? "") +
            esc(inlineText) +
            (childAfter ?? "") +
            `</${childTag}>`,
        );
      }
    }
    const meta = (node.cls ? ` data-cls="${esc(node.cls.slice(0, 60))}"` : "") + ` data-tag="${esc(node.tag)}"` + ` data-flow="${esc(node.id)}"`;
    const tag = renderTagOf(node);
    const flowId = isControlled(node) ? ` id="${esc(node.domId!)}"` : "";
    return `<${tag}${flowId}${meta} class="${cls}">${innerParts.join("")}${afterPse ?? ""}</${tag}>`;
  };

  const renderNode = (i: number, origin: readonly [number, number], inFlow: boolean): string => {
    const node = raw.nodes[i] as KageNode;
    const plan = layoutPlan.flex.get(i);
    // 折叠面板被脚本按 id 找回，必须带上原 id；其余节点沿用原有的锚点机制
    const idAttr = isControlled(node) ? ` id="${esc(node.domId!)}"` : "";

    // ---- flow 分支（R20 T3，docs/23 §3.5）----
    // 只在 flex 模式 + options.flow 开启 + 该节点被 planFlow 选中时走。
    // 容器自身仍是绝对定位的盒子（几何精确），但内部回归文档流，断行交给浏览器。
    if (options.flow && layoutPlan.flow.has(i) && node.flow) {
      return renderFlowNode(i, origin, inFlow);
    }

    const kids = keptKidsOf(i);
    // hasInner 判的是「产物里这个节点 DOM 内还有没有东西」，所以必须数**会被嵌套**的
    // 子项，而不是 kept 子项：未收拢的子项都成了 #kage-root 的兄弟，不在本节点内部，
    // 对本节点的 overflow:hidden 毫无影响。
    //
    // 两种错法都会真退像素：
    //   按原始子项数 → 「子项全被剪掉」的叶子被误判为容器，不注入 overflow，长文本溢出
    //   按 kept 子项数 → 「子项全被剪掉」或「子项都平铺到 root」的节点同样被误判为容器
    const hasInner = kids.some((k) => isNested(k));
    const [x, yRaw, wRaw, hRaw] = node.rect;
    const widthFix = inlineTextWidthFix(node);
    const w = widthFix ? Math.round((wRaw + widthFix) * 100) / 100 : wRaw;

    // ⛔ R81：inline 文字节点的盒高修正。
    // rect 高度是行内盒（em box）高度、不含 leading，而 line-height 常远大于它
    // （people 跑马灯 18px 盒 / 36px 行高）。盒子撑到行高、top 上移一半，
    // 行盒仍居中在原位，视觉不变但不再被 overflow 切字。
    // 实测：某条标题墨量 262,584 → 0（整行消失），修正后恢复。
    const boxFix = lineHeightBoxFix(node, { inFlow });
    const h = hRaw + boxFix.extraHeight;
    const y = yRaw + boxFix.topDelta;

    const decls = declsOf(node, {
      injectOverflow: !hasInner && !plan,
      // 嵌套模式下 margin 必须一律丢掉，**不只是进流子项**。
      //
      // 依据：rect 是浏览器算出来的 border box 位置，margin 的效果已经体现在里面了。
      // 再发一次 margin，绝对定位的节点会 `top(已含 margin) + margin` 双重计算。
      // 实测：vue 里 #527 <div tip custom-block> 的 rect 是 y=703.1，但带
      // margin-top:28 后实际渲染到 731.1 —— 平铺模式下这个 28px 只错它自己一个，
      // 一旦收拢就把它所有后代一起往下推 28px，这正是 A/B 闸门 Δ165030 的主因。
      //
      // 平铺模式（renderFlat）不能改，那里必须保持 D3 逐字节一致（A/B 对照基线）。
      dropMargin: true,
      dropFlowProps: inFlow,
      // 转换容器必须丢掉原站 flex 容器声明（实测 A/B 回归主因之一）
      dropContainerFlowProps: plan !== undefined,
    });

    // 语义标签的默认样式归零，必须排在采集声明**之前**（真实声明才能覆盖它）
    const resetDecls = resetDeclsFor(node);
    if (resetDecls.length > 0) decls.unshift(...resetDecls);

    // 视觉隐藏的节点（下拉菜单初始态）保留 visibility:hidden。
    // 渲染端 SKIP_STYLE 会丢掉 visibility，不补的话隐藏内容会被显示出来（实测踩过）。
    if (node.visHidden) decls.push("visibility:hidden");
    // 被显式折叠按钮控制、采集时临时展开的 display:none 面板：初始仍隐藏。
    // 只给面板本身加（isControlled 判定面板是被 aria-controls 指向的目标），
    // 子节点不带，切换时随父面板一起显示。
    if (node.toggleHidden && isControlled(node)) decls.push("display:none");

    const meta =
      (node.cls ? ` data-cls="${esc(node.cls.slice(0, 60))}"` : "") + ` data-tag="${esc(node.tag)}"`;

    // 转换容器：flex + gap + 派生 padding。排在 decls 之后，
    // 否则原站同名声明（padding-left 等）会把派生值覆盖掉。
    const containerDecls: string[] = [];
    if (plan) {
      containerDecls.push("display:flex");
      // row 是 flex-direction 默认值，不发（少一条声明也是收益，net 指标直接受益）。
      if (plan.dir === "column") containerDecls.push("flex-direction:column");
      containerDecls.push(pxDecl("gap", plan.gap));
      // align-items 不发：子项宽高都显式，normal(=stretch) 在尺寸确定时等价于 flex-start。
      // plan.align 目前恒为 start，P2 放开 center/end 时才需要发对应值。
      if (plan.align === "center") containerDecls.push("align-items:center");
      else if (plan.align === "end") containerDecls.push("align-items:flex-end");
      containerDecls.push(pxDecl("padding-left", plan.dir === "row" ? plan.padMain : plan.padCross));
      containerDecls.push(pxDecl("padding-top", plan.dir === "row" ? plan.padCross : plan.padMain));
    }

  // 子节点渲染顺序：转换容器按主轴升序（= 视觉顺序，可能 ≠ 文档顺序），
  // 未转换节点保持文档顺序。
  const order = plan ? plan.items : kids;
  // 子级的坐标基准：父节点内容盒左上角（border box 内缩**真实存在**的边框）。
  // 用 realBorder 而非直接读 width，理由见 util/border.ts（P1：style 缺失时
  // width 实际是 0，照扣会让整棵子树偏移 1px）。
  //
  // padding 也必须扣（R24 / docs/87）：绝对定位的包含块是父级的 padding box，
  // 只扣边框会让子节点多推一个 padding-left/top。python.org 页脚 Status 的
  // 绿色圆点就因此压在文字上（13.58px）。
  const innerOrigin: [number, number] = [
    x + realBorder(node, "left"),
    y + realBorder(node, "top"),
  ];

  if (node.tag === "img" && node.src && isSafeResourceSrc(node.src, "img")) {
    const local = htmlAssetMap.get(node.src);
    const src = local ?? node.src;
    if (local) localRefs++;
    else remoteRefs++;
    if (!decls.some((d) => d.startsWith("object-fit:"))) {
      decls.push(`object-fit:${node.style["object-fit"] ?? "fill"}`);
    }
    const style = emitStyle(
      { mode: "absolute", left: x - origin[0], top: y - origin[1] },
      { w, h },
      decls,
    );
    return `<img src="${esc(src)}" alt="${esc(node.alt ?? "")}"${meta}${style}>`;
  }

  // iframe：必须输出真正的 <iframe> 而非空 div。
  //
  // 实测 vuejs 页头的跨域广告横幅（1440×48）此前被渲染成空 div，
  // 该区域差异 97.69%——占整个页头差异的 94.9%。
  // 跨域内容我们抓不到（SecurityError），但只要把 src 带上，
  // 浏览器打开产物时会自己去加载，横幅就能正常显示。
  //
  // 注意：src 必须过 SSRF 白名单吗？
  // **不**。这里只是写进产物的 HTML 属性，我们不主动请求它——
  // 是用户在浏览器里打开产物时才由浏览器发起。这与 downloadAssets
  // 的 fetch 是两回事（那个是 Node 侧主动请求，必须拦）。
  // 若在此处也拦，会把「用户自己网页里本来就有的 iframe」误伤掉。
  if (node.tag === "iframe" && (node.srcdoc || (node.src && isSafeResourceSrc(node.src, "iframe")))) {
    const style = emitStyle(
      { mode: "absolute", left: x - origin[0], top: y - origin[1] },
      { w, h },
      decls,
    );
    // srcdoc 优先（内联内容比远程地址更保真）
    const attrs = node.srcdoc
      ? `srcdoc="${esc(node.srcdoc)}"`
      : `src="${esc(node.src ?? "")}"`;
    // scrolling / frameborder 影响外观，带上更接近原站
    const scrolling = node.style["-kage-iframe-scrolling"];
    return `<iframe ${attrs}${scrolling ? ` scrolling="${esc(scrolling)}"` : ""} frameborder="0"${meta}${style}></iframe>`;
  }

  // 样式必须在递归之前发：class 编号 k1..kN 的顺序决定 rules 里的输出顺序，
  // 先发子节点会让编号与文档顺序错位，file 模式产物随之变动（曾踩到）。
  const tag = renderTagOf(node);
  // 第 106 轮：SVG 图形/定义标签只输出属性，不发 HTML 盒模型样式（width/height
  // 等 CSS 几何属性会覆盖 rect/circle 的 SVG 属性，把形状撑成文档包围盒）。
  let style: string;
  if (SVG_STYLELESS_TAGS.has(tag)) {
    style = "";
  } else {
    const naming = { cls: makeClassName(node), node };
    style = inFlow
      ? emitStyle({ mode: "inFlow" }, { w, h }, decls, [
          // flex item 的基线形态：尺寸显式、不许收缩、不放大。
          // 显式写 flex:0 0 auto 而不是靠默认值 —— 默认 flex-shrink 是 1，
          // 一旦父盒被 padding 挤窄，子项会被压缩，与实测 rect 不符。
          "flex:0 0 auto",
          "min-width:0",
          "min-height:0",
          ...containerDecls,
        ], naming)
      : emitStyle(
          { mode: "absolute", left: x - origin[0], top: y - origin[1] },
          { w, h },
          decls,
          containerDecls,
          naming,
        );
  }

  const children: string[] = [];
  for (const k of order) {
    // 只有会被嵌套的节点（父是转换容器且它是 items，或祖先已经嵌套）才放进 DOM 子树。
    // 其余节点稍后由顶层循环作为 #kage-root 的兄弟输出（= D3 基线形态）。
    if (!isNested(k)) continue;
    if (flowInlineChildIdx.has(k)) continue; // 已由 flow 容器内联渲染，跳过
    children.push(renderNode(k, innerOrigin, plan ? plan.items.includes(k) : false));
  }
  // 伪元素：位置由它原来的 position 决定（docs/87）。
  //
  // - absolute/fixed：仍作绝对定位子节点挂在父节点内部（父是定位元素，left/top 用原值）
  // - 其余：回到行内流里 —— ::before 排在文字/子节点**之前**，::after 之后。
  //   旧代码一律画成 `left:0;top:0` 的绝对定位 div 且恒定排在最后，
  //   行内伪元素于是全叠在正文左上角（python.org 的 `>>>`/图标就是这么叠字的）。
  const beforeHtml = buildPseudo(node, "before", { w, h });
  const afterHtml = buildPseudo(node, "after", { w, h });
  const innerHtml =
    (beforeHtml ?? "") + (node.text ? esc(node.text) : "") + children.join("") + (afterHtml ?? "");
  const extra = renderExtraAttrs(node);
  return `<${tag}${idAttr}${meta}${extra}${style}>${innerHtml}</${tag}>`;
};

  /**
   * D3 旧形态：全部节点拍平成 #kage-root 的绝对定位兄弟。
   *
   * 这段代码刻意保持与 D4 之前逐字节一致（A/B 像素闸门的对照基线）：
   * 同一个扁平循环、同一条 emitStyle 调用、同一个 declsOf 语义、同样的
   * 「先节点后伪元素」顺序。改动它会污染闸门结论。
   */
  const renderFlat = (): string[] => {
    const out: string[] = [];
    for (const node of kept) {
      const meta =
        (node.cls ? ` data-cls="${esc(node.cls.slice(0, 60))}"` : "") + ` data-tag="${esc(node.tag)}"`;

      if (node.tag === "img" && node.src) {
        const decls = declsOf(node, FLAT_DECLS);
        if (!decls.some((d) => d.startsWith("object-fit:"))) {
          decls.push(`object-fit:${node.style["object-fit"] ?? "fill"}`);
        }
        const local = htmlAssetMap.get(node.src);
        const src = local ?? node.src;
        if (local) localRefs++;
        else remoteRefs++;
        out.push(
          `<img src="${esc(src)}" alt="${esc(node.alt ?? "")}"${meta}${emitStyle({ mode: "absolute", left: node.rect[0], top: node.rect[1] }, { w: node.rect[2], h: node.rect[3] }, decls)}>`,
        );
      } else {
        const flatDecls = declsOf(node, FLAT_DECLS);
        const resetDecls = resetDeclsFor(node);
        if (resetDecls.length > 0) flatDecls.unshift(...resetDecls);
        const style = emitStyle(
          { mode: "absolute", left: node.rect[0], top: node.rect[1] },
          { w: node.rect[2], h: node.rect[3] },
          flatDecls,
          [],
          { cls: makeClassName(node), node },
        );
        const tag = renderTagOf(node);
        const extra = renderExtraAttrs(node);
        out.push(`<${tag}${meta}${extra}${style}>${node.text ? esc(node.text) : ""}</${tag}>`);
      }

      // 伪元素：同样拍平成兄弟节点，位置取父节点边界
      for (const which of ["before", "after"] as const) {
        const pse = node.pse?.[which];
        if (!pse) continue;
        const pDecls: string[] = [];
        for (const [k, v] of Object.entries(pse.style)) {
          if (k === "content" || SKIP_STYLE.has(k)) continue;
          pDecls.push(`${k}:${k === "background-image" ? rewriteUrls(v, assetMapForStyles) : v}`);
        }
        const style = emitStyle(
          { mode: "absolute", left: node.rect[0], top: node.rect[1] },
          { w: node.rect[2], h: node.rect[3] },
          pDecls,
        );
        out.push(`<div data-pseudo="${which}"${style}>${esc(pseudoText(pse.content))}</div>`);
      }
    }
    return out;
  };

  if (options.layout === "absolute") {
    body.push(...renderFlat());
  } else {
    // 顶层：所有「没被收拢进任何转换容器」的保留节点，都作为 #kage-root 的兄弟
    // 绝对定位 + 文档坐标输出。转换容器自身也是顶层节点（它是收拢的根），
    // 它的 items 已经在它的 DOM 子树里，不会在这里重复出现。
    for (const i of keptIndex) {
      if (isNested(i)) continue;
      if (flowInlineChildIdx.has(i)) continue; // 已由 flow 容器内联渲染，跳过
      body.push(renderNode(i, [0, 0], false));
    }
  }

  const width = Math.max(raw.meta.scrollWidth, raw.meta.viewport.width);
  const height = raw.meta.scrollHeight;

  const reset = `*{margin:0;padding:0;box-sizing:border-box}
html,body{background:#fff}
img{display:block}
#kage-root{position:relative;width:${width}px;height:${height}px;overflow:hidden}`;

  let cssPath: string | undefined;
  let headLinks = "";
  let inlineStyle = "";

  // 令牌变量只输出「实际被引用到的」那些。
  // 设计系统可能提取出 12 个间距令牌，但产物只用到 8 个；把没用到的也写进
  // :root 会让产物反而更长，还会误导读者以为那些值在用。
  const rootVars =
    tokenVars && usedVars.size > 0 ? renderRootVars(pruneUnusedVars(tokenVars, usedVars)) : "";
  const rootBlock = rootVars ? `${rootVars}\n\n` : "";

  if (cssMode === "file") {
    cssPath = path.join(outDir, cssDir, "style.css");
    await writeFile(cssPath, `${rootBlock}${fontBlock}${reset}\n\n${rules.join("\n")}\n`, "utf8");
    headLinks = `<link rel="stylesheet" href="${up}${cssDir}/style.css">`;
  } else {
    // inline 模式：变量必须在 style 标签内、且在用到它们的规则之前
    inlineStyle = `<style>\n${rootBlock}${fontBlock}${reset}\n</style>`;
  }

  // 语言与布局宽度照搬源站：lang 影响字体选择/断行/屏幕阅读器（CJK 字形随 zh/ja 不同）；
  // viewport 让手机按「采集宽度」布局再缩放，而不是用默认 980px 把绝对定位的产物挤变形。
  const htmlLang = esc(raw.meta.lang || "zh-CN");
  const layoutWidth = Math.max(1, Math.round(raw.meta.viewport.width || 1440));

  // 必须在 body 渲染完之后再取：渲染过程才会把触发元素登记进 toggleSpecs
  const toggleScript = renderToggleScript(toggleSpecs);

  const html = `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${layoutWidth}">
<title>${esc(raw.meta.title)} · kage clone</title>
<!-- 由 前端影分身之术 生成 | Source: ${esc(raw.meta.finalUrl)} | Captured: ${esc(raw.meta.capturedAt)} | 仅供学习/自有项目迁移 -->
${headLinks}${inlineStyle}
</head>
<body>
<div id="kage-root">
${body.join("\n")}
${[...anchorTargets.values()].filter((target) => usedAnchors.has(target.id)).map((target) => `<span id="${target.id}" aria-hidden="true" style="position:absolute;left:${Number.isFinite(target.x) ? target.x : 0}px;top:${Number.isFinite(target.y) ? target.y : 0}px;width:0;height:0;pointer-events:none${target.hidden ? ";visibility:hidden" : ""}"></span>`).join("\n")}
</div>
${toggleScript}
</body>
</html>
`;

  const fileName = rawFileName;
  const htmlPath = path.join(outDir, fileName);
  // 防御纵深：清洗后理论上一定在 outDir 内；这里在**写盘前**再确认，
  // 避免将来有人绕过 safeRelPath 直接拼路径时把文件写到目录外。
  if (!isInsideDir(outDir, htmlPath)) {
    throw new Error(`产物路径越界（拒绝写入）：${fileName}`);
  }
  await mkdir(path.dirname(htmlPath), { recursive: true });
  // 覆盖前先备份：产物的定位就是「可以手改的克隆」，重跑 `kage build` 会静默把手改
  // 冲掉（`docs/86` 模拟试用 P0-B：加标记 → 重跑 → before:1 after:0）。
  // 备份放在 job 根下的 `.prev/`，不放进 out/ —— 否则会混进下载的 zip 里。
  const prevHtml = await readFile(htmlPath, "utf8").catch(() => null);
  if (prevHtml !== null && prevHtml !== html) {
    const backupDir = path.join(jobDir, ".prev", path.basename(outDir));
    // fileName 可能是子目录路由（zh-CN/index.html）：备份目标也要建到它的父目录，
    // 旧实现只 mkdir(.prev/out) 就 copyFile，子目录站点重跑 build 会 ENOENT。
    const backupPath = path.join(backupDir, fileName);
    await mkdir(path.dirname(backupPath), { recursive: true });
    await copyFile(htmlPath, backupPath);
    alertBox.warn(
      "output-overwritten",
      `产物已重新生成，被覆盖的上一版备份在 ${path.relative(jobDir, backupPath)}`,
      fileName,
    );
  }
  await writeFile(htmlPath, html, "utf8");

  // 清单：下游（verify、未来的 server）靠它找文件，不再硬编码 index.html
  await writeFile(
    path.join(outDir, "kage.manifest.json"),
    JSON.stringify(
      {
        route,
        file: fileName,
        css: cssPath ? `${cssDir}/style.css` : null,
        assetsDir: selfContained ? "assets" : "../assets",
        source: raw.meta.finalUrl,
        capturedAt: raw.meta.capturedAt,
        // 产物是用哪种布局模式生成的。下游（A/B 脚本、人工排查、将来的增量重建）
        // 靠它判断「这份 out/ 到底是 flex 还是 absolute」，不必去 grep CSS 猜。
        layout: (options.layout ?? "flex") as "flex" | "absolute",
        layoutStats: layoutPlan.stats,
      },
      null,
      2,
    ),
    "utf8",
  );

  if (droppedDecls.length > 0) {
    alertBox.warn(
      "css-decl-dropped",
      `${droppedDecls.length} 条样式声明含非法字符被丢弃（可能被注入或 IR 损坏）`,
      droppedDecls.slice(0, 5).join(" | "),
    );
  }

  return {
    htmlPath,
    fileName,
    route,
    cssPath,
    renderedCount: (body.join("\n").match(/<[a-zA-Z]/g) ?? []).length,
    topLevelCount: body.length,
    prunedCount,
    localAssetRefs: localRefs,
    remoteAssetRefs: remoteRefs,
    cssRuleCount: rules.length,
    layout: { mode: options.layout ?? "flex", ...layoutPlan.stats },
    alerts: alertBox.all,
    tokens: {
      enabled: !!tokenVars,
      replaced: tokenVars?.stats.replaced ?? 0,
      vars: rootVars ? usedVars.size : 0,
      byDomain: tokenVars?.stats.byDomain ?? {},
    },
    flow: {
      enabled: !!options.flow,
      ...layoutPlan.flowStats,
    },
  };
}
