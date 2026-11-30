import { cp, link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CaptureResult, KageNode } from "../ir/schema";
import { depthOf, fileNameForRoute, routeOf } from "../util/route";
import { prunePaintless } from "./prune";

/** 这些样式在「直译」阶段必须丢掉，否则会把渲染再偏一次 */
const SKIP_STYLE = new Set([
  "position", "top", "right", "bottom", "left",
  "float", "clear", "display", "transform", "filter", "backdrop-filter",
  "transition", "animation", "visibility", "pointer-events",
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
}

export interface TranspileResult {
  htmlPath: string;
  fileName: string;
  route: string;
  cssPath?: string;
  renderedCount: number;
  /** 被剪掉的不产生像素的节点数 */
  prunedCount: number;
  localAssetRefs: number;
  remoteAssetRefs: number;
  /** 生成的 CSS 规则条数 */
  cssRuleCount: number;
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
  const cssMode = options.css ?? "file";
  const cssDir = options.cssDir ?? "css";
  const outDirName = options.outDir ?? `out${options.outSuffix ?? ""}`;
  const selfContained = options.selfContained ?? true;

  const capturePath = path.join(jobDir, options.snapshot ?? "capture.json");
  const raw = JSON.parse(await readFile(capturePath, "utf8")) as CaptureResult;
  const outDir = path.join(jobDir, outDirName);
  await mkdir(outDir, { recursive: true });
  if (cssMode === "file") await mkdir(path.join(outDir, cssDir), { recursive: true });

  // 文件名要在算路径前缀之前定下来：产物可能落在子目录（如 zh-CN/index.html），
  // 此时相对 out/ 的层级不同，../ 的数量必须跟着变，否则又是一堆 404。
  const route = routeOf(raw.meta.finalUrl);
  const rawFileName = (options.fileName ?? fileNameForRoute(route, options.rules)).replace(/\\/g, "/");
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
        await link(from, to);
      } catch {
        await cp(from, to).catch(() => {});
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
  const rules: string[] = [];

  /**
   * 哪张映射表：file 模式的 url() 会落到 style.css 里，按 css 基准；
   * inline 模式的 url() 直接落在 html 的 style 属性里，按 html 基准。
   * 之前一律用 cssAssetMap，inline 产物里写的是 ../assets（html 在 out/ 根），断图。
   */
  const assetMapForStyles = cssMode === "inline" ? htmlAssetMap : cssAssetMap;

  const rewriteUrls = (value: string, map: Map<string, string>): string =>
    value.replace(/url\((['"]?)(.*?)\1\)/g, (_m, _q, url: string) => {
      const hit = map.get(url);
      if (hit) {
        localRefs++;
        return `url("${hit}")`;
      }
      if (url.startsWith("data:")) return `url("${url}")`;
      remoteRefs++;
      return `url("${url}")`;
    });

  /** 返回该节点的 CSS 声明列表（不含 position/left... 这些由调用方补） */
  const declsOf = (node: KageNode): string[] => {
    const decls: string[] = [];
    for (const [k, v] of Object.entries(node.style)) {
      if (SKIP_STYLE.has(k)) continue;
      decls.push(`${k}:${k === "background-image" ? rewriteUrls(v, assetMapForStyles) : v}`);
    }
    if (!node.style["box-sizing"]) decls.push("box-sizing:border-box");
    if (!node.style["overflow-x"] && !node.style["overflow-y"]) decls.push("overflow:hidden");
    return decls;
  };

  /** 统一出口：inline 返回 style 属性，file 返回 class 名并把规则塞进 rules */
  const emitStyle = (rect: [number, number, number, number], decls: string[]): string => {
    const base = [
      "position:absolute",
      `left:${rect[0]}px`,
      `top:${rect[1]}px`,
      `width:${rect[2]}px`,
      `height:${rect[3]}px`,
      ...decls,
    ];
    if (cssMode === "inline") return ` style="${base.join(";")}"`;
    const cls = `k${++classSeq}`;
    rules.push(`.${cls}{${base.join(";")}}`);
    return ` class="${cls}"`;
  };

  const body: string[] = [];

  // 剪枝必须在拍平之后：此时父子关系已丢弃、不存在继承与裁切，
  // 「自己没画东西」等价于「删了对像素没影响」。实测 vuejs 首页可剪掉 73% 节点。
  const { kept, prunedCount } = options.prune === false
    ? { kept: raw.nodes, prunedCount: 0 }
    : prunePaintless(raw.nodes);

  for (const node of kept) {
    const meta =
      (node.cls ? ` data-cls="${esc(node.cls.slice(0, 60))}"` : "") + ` data-tag="${esc(node.tag)}"`;

    if (node.tag === "img" && node.src) {
      const decls = declsOf(node);
      if (!decls.some((d) => d.startsWith("object-fit:"))) {
        decls.push(`object-fit:${node.style["object-fit"] ?? "fill"}`);
      }
      const local = htmlAssetMap.get(node.src);
      const src = local ?? node.src;
      if (local) localRefs++;
      else remoteRefs++;
      body.push(
        `<img src="${esc(src)}" alt="${esc(node.alt ?? "")}"${meta}${emitStyle(node.rect, decls)}>`,
      );
    } else {
      const style = emitStyle(node.rect, declsOf(node));
      body.push(`<div${meta}${style}>${node.text ? esc(node.text) : ""}</div>`);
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
      const style = emitStyle(node.rect, pDecls);
      body.push(
        `<div data-pseudo="${which}"${style}>${esc(pseudoText(pse.content))}</div>`,
      );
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

  if (cssMode === "file") {
    cssPath = path.join(outDir, cssDir, "style.css");
    await writeFile(cssPath, `${reset}\n\n${rules.join("\n")}\n`, "utf8");
    headLinks = `<link rel="stylesheet" href="${up}${cssDir}/style.css">`;
  } else {
    inlineStyle = `<style>\n${reset}\n</style>`;
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(raw.meta.title)} · kage clone</title>
<!-- 由 前端影分身之术 生成 | Source: ${esc(raw.meta.finalUrl)} | Captured: ${esc(raw.meta.capturedAt)} | 仅供学习/自有项目迁移 -->
${headLinks}${inlineStyle}
</head>
<body>
<div id="kage-root">
${body.join("\n")}
</div>
</body>
</html>
`;

  const fileName = rawFileName;
  const htmlPath = path.join(outDir, fileName);
  await mkdir(path.dirname(htmlPath), { recursive: true });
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
      },
      null,
      2,
    ),
    "utf8",
  );

  return {
    htmlPath,
    fileName,
    route,
    cssPath,
    renderedCount: body.length,
    prunedCount,
    localAssetRefs: localRefs,
    remoteAssetRefs: remoteRefs,
    cssRuleCount: rules.length,
  };
}
