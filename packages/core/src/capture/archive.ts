import { type Browser, type BrowserContext, type Page } from "playwright-core";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { checkCaptureUrl } from "../util/url";
import { makeJobId } from "../util/hash";
import { autoScrollFully } from "../util/scroll";
import { launchBrowser } from "./launch";
import { waitForSettle } from "../util/settle";
import { errorStatusWarning } from "../util/page-status";
import { freezePageForScreenshot } from "./page-snapshot";
import { RESOURCE_LINK_RELS, buildAssetMap, rewriteHtmlRefs, rewriteCssText, rewriteAnchorHrefs, assetRelPath, dedupeRelPath, stripExecutableScripts } from "./rewrite";
import { downloadArchiveResources, isIgnorableEmptyResponse } from "./archive-resources";
import { extractPageContent } from "./page-content";
import { serializeDocumentWithShadowDom } from "./shadow-dom";
import { discoverSitemapUrls } from "./sitemap";
import { createPageFrontier } from "./page-frontier";
import { isAbortError, throwIfAborted } from "../util/abort";
import { canonicalUrlWithNormalizedQuery, normalizeQueryParamPatterns } from "../util/query";
import { createByteBudget } from "../util/bytes";
import { normalizeMaxAssetsByType, type ResourceType } from "../util/resource-type";
import type { ContentSnapshot } from "../util/content";
import type { ArchiveByteBudgetSummary, ArchiveMetaFile } from "../artifacts/types";
import { writeArchiveMeta } from "../artifacts/store";

// 兼容旧导入路径：这两个函数已迁到 archive-resources.ts（第 110 轮），测试与调用方无需改 import。
export { writeAssetSafely, extractJsImportRefs } from "./archive-resources";

/**
 * 源稿归档（source archive）——「直接扒网站源码」路径。
 *
 * ## 与 capture.ts 的本质区别
 *
 * capture.ts 是「**重建**」：截图 + 读 computedStyle → 用几何反推 HTML/CSS。
 *   优点：产物干净、可改、结构可读。
 *   代价：任何「几何表达不了的东西」都会丢 —— 混排文字的断行、伪元素、Canvas、交互态。
 *
 * 本模块是「**扒取**」：把浏览器渲染后的 `document.documentElement.outerHTML`
 * + 所有 external CSS 原文 + 资源文件原样存档。
 *   优点：文字/结构/样式 100% 完整，不需要理解任何东西（这就是「先扒下来」的意义）。
 *   代价：产物是原站的「副本」，带别人的 JS、别人的类名、绝对/相对资源路径，
 *         打开需要联网补远程资源，也不适合直接改（改了会被原站 JS 覆盖）。
 *
 * 两条路径不是替代关系，是**互补**：
 *   - 要「能改、干净、像素准」→ capture + transpile（现有）
 *   - 要「一个字不差、连交互一起搬走做研究」→ 本模块
 *
 * ## 第一版的范围（刻意收窄）
 *
 * - 只处理「渲染后 DOM」（outerHTML），不做 SSR/反爬对抗
 * - 资源本地化：CSS 里的 url() / <img|link|script> 的引用，能下的下到 assets/
 * - 资源引用（src / link href / srcset / CSS url()）改写成相对路径
 * - **导航链接（`<a href>`）也改写**：已归档的资产 → 相对路径；同源但没归档的页面 →
 *   指回原站绝对 URL（单页归档不可能含全站，指回原站是唯一可用解）。见 rewrite.ts `rewriteAnchorHrefs`。
 *   ⚠ 这条是 R56 补的：此前完全不碰 `<a href>`，导致产物里 42 个绝对路径链接在 file:// 下全是死链，
 *   而报告却显示「引用重写」一切正常。
 */

export interface ArchiveOptions {
  url: string;
  /** 产物根目录，默认 jobs */
  outRoot?: string;
  /** 预分配的任务 id（Web 端要与内存任务表对齐）；不传则按 URL+时间生成 */
  jobId?: string;
  /** 仅授权本地试用允许环回入口与素材 */
  allowLoopback?: boolean;
  channel?: string;
  viewport?: { width: number; height: number };
  /** 等页面稳定的额外时间（字体/懒加载） */
  settleMs?: number;
  /** 资源下载上限（防大站把磁盘塞满） */
  assetLimit?: number;
  /**
   * 第 141 轮：按资源类型独立配额（如 `{ image: 20, font: 4 }`；未列出的类型不限）。
   * 类型：image / font / style / script / media / other（先看 URL 扩展名，再看采集 kind 兜底）；
   * 每类最多处理 N 个（含 external CSS；与 assetLimit 同口径——尝试下载即计数），
   * 超出记 `skipped` / `超过类型配额（<type>）`（门禁如实判「副本不完整」），且不占用总上限 assetLimit 的名额。
   * 未知类型或非 ≥1 整数直接报错（校验先于创建任务目录）。
   */
  maxAssetsByType?: Partial<Record<ResourceType, number>>;
  /** 第 124 轮：CSS + 资源写盘总字节预算（不传 = 不限；超出记 skipped = 超过总字节预算） */
  maxTotalBytes?: number;
  /**
   * 第 133 轮：整站归档总字节预算（≥1 的安全整数；不传 = 不限）。
   * 覆盖 shots/ 截图、content/ 内容快照与 site/ 页面 HTML + 下载资源（不含 archive.meta.json 等报告）；
   * 优先保证入口页 HTML/内容快照写出，其余可选内容（截图/子页/资源）按剩余预算写入，预算不足跳过并告警。
   */
  maxArchiveBytes?: number;
  /**
   * 同域多页抓取上限（第 103 轮）。默认 1 = 只抓入口页（保持旧行为）；
   * >1 时按页面里的同源 <a href> 做广度优先，最多抓 maxPages 个 HTML 页面，
   * 并把指向已抓页面的链接改写成产物内相对路径。
   */
  maxPages?: number;
  /** 第 121 轮：include 路径正则（对同源 URL 的 pathname 匹配；不传 = 全部允许） */
  includePaths?: string[];
  /** 第 121 轮：exclude 路径正则（优先于 include；命中即跳过） */
  excludePaths?: string[];
  /** 第 121 轮：最大链接深度（入口页 depth=0，入口页链接 depth=1；不传 = 不限） */
  maxDepth?: number;
  /** 第 121 轮：是否用同源 robots.txt / sitemap.xml 补充候选页（默认 true；仅 maxPages>1 时生效） */
  useSitemap?: boolean;
  /** 第 122 轮：多页去重与导航本地化区分 query 参数（默认 false = 按 origin+pathname 去重忽略 query） */
  keepQuery?: boolean;
  /**
   * 第 130 轮：keepQuery 模式下忽略的 query 参数（精确名或末尾 `*` 前缀通配，如 `utm_*`）。
   * 被忽略参数不参与页面去重 key 与导航本地化查找；其余参数按名排序后比较（同名保持原顺序）。
   * 抓取本身仍使用首次遇到的原 URL。
   */
  ignoreQueryParams?: string[];
  /** 第 121 轮：协作取消信号（Web 任务取消用；归档在关键节点检查并抛出 AbortError） */
  signal?: AbortSignal;
  /**
   * 是否保留原站脚本（第 107 轮）。默认 false = 冻结脚本：
   * outerHTML 已是脚本执行后的 DOM 快照，移除可执行 <script>/on* 处理器可避免
   * 本地打开时脚本二次执行导致内容重复（如 example.com 的 s.js）或触发埋点。
   * 设为 true 保留原站脚本与交互（主题切换等），但可能出现重复注入。
   */
  keepScripts?: boolean;
  /**
   * 第 120 轮：额外校验视口宽度（默认 [375]，即桌面主视口 + 移动 375 两个视口）。
   * 主视口用 options.viewport；这里列出的每个宽度都会额外抓原站截图并进入镜像校验。
   * 传 [] 可关闭多视口校验（--no-verify 时 CLI 自动传 []）。
   */
  verifyViewports?: number[];
  onProgress?: (msg: string) => void;
}

export interface ArchiveResult {
  jobId: string;
  dir: string;
  /** 主 HTML 文件路径 */
  htmlPath: string;
  /** 扒到的 external CSS 数量 */
  cssCount: number;
  /** inline <style> 块数量 */
  inlineStyleCount: number;
  /** 资源清单 */
  assets: Array<{ url: string; kind: string; status: "ok" | "fail" | "skipped"; localPath?: string; bytes?: number; error?: string }>;
  /** 页面元信息 */
  meta: { url: string; finalUrl: string; title: string; httpStatus?: number; htmlBytes: number };
  /** 第 133 轮：设置 maxArchiveBytes 时的整站总字节预算摘要 */
  byteBudget?: ArchiveByteBudgetSummary;
  /**
   * 引用路径重写统计。
   *
   * `totalRefs` / `failedDownload` 是 R55 新增的：只报「本地化 N / 保留远程 M」
   * 无法区分「引用就这么多（全对）」与「扫描没跑到（漏了一大片）」——
   * 一个 0/0 的报告看起来比 30/0 还干净（gate-case-design §3.1）。
   */
  rewrite: {
    htmlRewritten: number;
    htmlKeptRemote: number;
    cssFilesRewritten: number;
    /** 扫到的引用总数 */
    totalRefs: number;
    /** 其中「本想抓但下载失败」的引用数（会变成破图） */
    failedDownload: number;
    /** 导航链接（<a href>）总数 */
    anchors: number;
    /** 其中改成相对路径（产物内可打开）的数量 */
    anchorsLocalized: number;
    /** 其中同源但未归档、已指回原站的绝对 URL 数量 */
    anchorsToOrigin: number;
  };
  /** 站点根目录（产物里镜像原站结构的位置），kage serve 指向它 */
  siteDir: string;
  /** HTML 在 siteDir 下的相对路径（入口页 = 第一页） */
  htmlRel: string;
  /** 本次实际抓到的页面清单（至少 1 个；第 103 轮起可多页；第 108 轮子页带 shot；第 120 轮带 extraShots/content） */
  pages: Array<{
    url: string;
    finalUrl: string;
    htmlRel: string;
    title: string;
    httpStatus?: number;
    shot?: string;
    extraShots?: Array<{ width: number; shot: string }>;
    content?: string;
  }>;
  /** 入口页原站截图（相对 jobDir，存在时才填；第 107 轮镜像校验用） */
  entryShot?: string;
  warnings: string[];
}


/**
 * 预热 SPA 路由 chunk：点几个站内导航链接，强制触发路由懒加载。
 *
 * 为什么需要：VuePress/VitePress 的页面数据是 `import()` 懒加载的，且运行时会把
 * `x.md.HASH.js` 改写成 `x.md.HASH.lean.js` —— 这个 URL 在源码里不存在，只有真点进去才请求。
 * 不预热 → 只拿到首页 chunk，点其它页/展开菜单时 404、交互静默失效（实测踩过）。
 */
async function warmRouteChunks(page: Page): Promise<void> {
  // 找侧边栏/导航里的站内链接（同源、非锚点），点 3~5 个
  const hrefs = await page.evaluate(() => {
    const set = new Set<string>();
    const anchors = Array.from(document.querySelectorAll('a[href]')) as HTMLAnchorElement[];
    for (const a of anchors) {
      const h = a.getAttribute("href") || "";
      if (!h || h.startsWith("#") || /^(mailto|tel|javascript):/i.test(h)) continue;
      try {
        const u = new URL(h, location.href);
        if (u.origin !== location.origin) continue;
        if (u.pathname === location.pathname) continue;
        set.add(u.pathname);
      } catch {
        /* skip */
      }
      if (set.size >= 6) break;
    }
    return [...set].slice(0, 5);
  });
  for (const path of hrefs) {
    try {
      await page.goto(new URL(path, page.url()).href, { waitUntil: "domcontentloaded", timeout: 15000 });
      await page.waitForTimeout(700);
    } catch {
      /* 单页失败不影响其它 */
    }
  }
  // 回到原页面，保证最终 outerHTML 是目标页
  try {
    await page.goBack({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
  } catch {
    /* ignore */
  }
}


/** 页面滚到底触发懒加载，再回顶 */
/**
 * 从页面收集所有需要下载的资源 URL（按 kind 分类）。
 *
 * 这是「扒源码」的核心难点：引用散落在 3 个地方 ——
 *   1. HTML 的 src/href 属性（img/script/link iframe…）
 *   2. external CSS 的 @import 与 url()
 *   3. inline <style> 的 url()
 * 三处都必须扫，漏一处就是静默缺图（这正是现有 capture 踩过的坑）。
 */
/**
 * 注入页面执行的脚本：收集所有资源引用。
 *
 * ⚠️ 必须是**自包含字符串**——tsx 会把 `page.evaluate(函数)` 编译成带 `__name` 辅助调用的代码，
 * 而浏览器环境没有 `__name`，直接报 `ReferenceError: __name is not defined`（实测踩过）。
 * 现有 script.ts 也是同样的原因用字符串。
 *
 * 引用散落三处（漏一处 = 静默缺图）：
 *   1. HTML 的 src/href/srcset 属性
 *   2. external CSS 的 @import 与 url()（在 Node 侧另行解析）
 *   3. inline <style> 的 url()
 */
const COLLECT_RESOURCES_SCRIPT = `(() => {
  const abs = (u) => { if (!u) return null; try { return new URL(u, document.baseURI).href; } catch (e) { return null; } };
  // 第 120 轮：收集 open Shadow DOM 里的资源引用（document.querySelectorAll 不进 shadow 树）
  const roots = [document];
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    let els = [];
    try { els = Array.from(root.querySelectorAll("*")); } catch (e) { els = []; }
    for (const el of els) {
      if (el && el.shadowRoot) roots.push(el.shadowRoot);
    }
  }
  const adoptedCss = (sheets) => {
    const out = [];
    let list = [];
    try { list = Array.from(sheets || []); } catch (e) { list = []; }
    for (const sh of list) {
      try {
        const rules = sh && sh.cssRules ? Array.from(sh.cssRules) : [];
        const text = rules.map((r) => r.cssText).join("\\n");
        if (text.trim()) out.push(text);
      } catch (e) {}
    }
    return out;
  };
  const out = [];
  const RES_ATTRS = [
    ["img","src","image"],["img","srcset","image"],["script","src","script"],
    ["link","href","style-or-font"],["iframe","src","iframe"],
    ["source","src","media"],["source","srcset","media"],
    ["video","src","media"],["video","poster","image"],["audio","src","media"],
    ["embed","src","other"],["object","data","other"],["input","src","image"],
    // 第 107 轮：懒加载属性（页面初始 HTML 里 src 可能是占位图，真实地址藏在 data-*）
    ["img","data-src","image"],["img","data-srcset","image"],["img","data-original","image"],["img","data-lazy-src","image"],
    ["source","data-src","media"],["source","data-srcset","media"],
    ["video","data-src","media"],["video","data-poster","image"],["audio","data-src","media"],
    // 第 107 轮：SVG <image href>（xlink:href 兼容旧写法）
    ["image","href","image"],["image","xlink:href","image"]
  ];
  const pushUrl = (u, kind) => { if (u && !u.startsWith("data:") && !u.startsWith("blob:")) out.push({ url: u, kind: kind }); };
  const resourceRels = new Set(${JSON.stringify(RESOURCE_LINK_RELS)});
  for (const t of RES_ATTRS) {
    const tag=t[0], attr=t[1], kind=t[2];
    for (const root of roots) {
      const els = Array.from(root.querySelectorAll(tag));
      for (const el of els) {
        if (tag === "link" && !Array.from(el.relList).some(rel => resourceRels.has(rel.toLowerCase()))) continue;
        const v = el.getAttribute(attr);
        if (!v) continue;
        if (attr === "srcset" || attr === "data-srcset") {
          for (const part of v.split(",")) {
            pushUrl(abs((part.trim().split(/\\s+/)[0]) || null), kind);
          }
        } else {
          pushUrl(abs(v), kind);
        }
      }
    }
  }
  // 第 107 轮：内联 style="background-image:url(...)" 与懒加载 data-bg / data-background 等
  const styleAttrRe = /url\\(\\s*['"]?([^'")]+)['"]?\\s*\\)/gi;
  const scanCssText = (text) => {
    let m;
    styleAttrRe.lastIndex = 0;
    while ((m = styleAttrRe.exec(text))) pushUrl(abs(m[1]), "image");
  };
  for (const root of roots) {
    for (const el of Array.from(root.querySelectorAll("[style]"))) {
      const s = el.getAttribute("style") || "";
      if (/url\\(/i.test(s)) scanCssText(s);
    }
    for (const attr of ["data-bg", "data-background", "data-background-image"]) {
      for (const el of Array.from(root.querySelectorAll("[" + attr + "]"))) {
        const v = el.getAttribute(attr) || "";
        if (/url\\(/i.test(v)) scanCssText(v);
        else if (v.trim()) pushUrl(abs(v.trim()), "image");
      }
    }
  }
  const cssLinks = [];
  const inlineStyles = [];
  for (const root of roots) {
    const links = Array.from(root.querySelectorAll('link[rel~="stylesheet" i]'));
    for (const link of links) {
      const u = abs(link.getAttribute("href"));
      if (u) cssLinks.push(u);
    }
    const styles = Array.from(root.querySelectorAll("style")).map((s) => s.textContent || "");
    for (const st of styles) inlineStyles.push(st);
  }
  // 第 120 轮：document / shadowRoot 的 adoptedStyleSheets 也作为内联样式参与资源扫描
  for (const css of adoptedCss(document.adoptedStyleSheets)) inlineStyles.push(css);
  for (let i = 1; i < roots.length; i++) {
    for (const css of adoptedCss(roots[i].adoptedStyleSheets)) inlineStyles.push(css);
  }
  return { out: out, cssLinks: cssLinks, inlineStyles: inlineStyles };
})()`;

/**
 * 第 107 轮：Performance 资源条目兜底。
 * 网络监听偶尔会漏掉「命中内存/Service Worker 缓存、未再发网络请求」的资源；
 * performance.getEntriesByType('resource') 记录所有初始化过的资源 URL（含缓存命中）。
 */
const PERF_RESOURCES_SCRIPT = `(() => {
  const out = [];
  try {
    for (const e of performance.getEntriesByType("resource")) {
      if (e && e.name && /^https?:/i.test(e.name)) out.push({ url: e.name, initiator: e.initiatorType || "" });
    }
  } catch (e) {}
  return out;
})()`;

async function collectResources(page: Page): Promise<{
  tasks: Array<{ url: string; kind: string }>;
  cssLinks: string[];
  inlineStyles: string[];
}> {
  const raw = (await page.evaluate(COLLECT_RESOURCES_SCRIPT)) as {
    out: Array<{ url: string; kind: string }>;
    cssLinks: string[];
    inlineStyles: string[];
  };
  return { tasks: raw.out, cssLinks: [...new Set(raw.cssLinks)], inlineStyles: raw.inlineStyles };
}


/** 从页面 DOM 收集同源导航链接（第 103 轮多页抓取用）；自包含字符串，避免 tsx __name 问题 */
const COLLECT_LINKS_SCRIPT = `(() => {
  const out = [];
  const seen = new Set();
  // 第 120 轮：遍历 document + open Shadow DOM
  const roots = [document];
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    let els = [];
    try { els = Array.from(root.querySelectorAll("*")); } catch (e) { els = []; }
    for (const el of els) if (el && el.shadowRoot) roots.push(el.shadowRoot);
  }
  for (const root of roots) {
    for (const a of Array.from(root.querySelectorAll("a[href]"))) {
      const raw = a.getAttribute("href") || "";
      const t = raw.trim();
      if (!t || t.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(t)) continue;
      let u;
      try { u = new URL(t, document.baseURI); } catch (e) { continue; }
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      u.hash = "";
      if (u.href === location.href.split("#")[0]) continue;
      if (seen.has(u.href)) continue;
      seen.add(u.href);
      out.push(u.href);
    }
  }
  return out;
})()`;

async function collectSameOriginLinks(page: Page): Promise<string[]> {
  try {
    return (await page.evaluate(COLLECT_LINKS_SCRIPT)) as string[];
  } catch {
    return [];
  }
}

/** 抓取阶段单页快照（资源尚未下载，稍后统一处理） */
interface PageCapture {
  /** 请求的 URL（入口页为 checkCaptureUrl 归一化后的 href） */
  requestedUrl: string;
  /** 导航结束后的最终 URL（可能重定向） */
  finalUrl: string;
  title: string;
  httpStatus?: number;
  outer: string;
  /** 该页 HTML 里扫到的资源引用 */
  tasks: Array<{ url: string; kind: string }>;
  cssLinks: string[];
  /** inline <style> 文本与其所在页面 URL（解析相对 url() 的 base） */
  inlineStyles: Array<{ text: string; baseUrl: string }>;
  /** 该页 DOM 里的同源链接（规范化去掉 hash） */
  links: string[];
  /** 该页原站截图（相对 jobDir，存在时才填；第 108 轮子页也截图） */
  shotRel?: string;
  /** 第 120 轮：额外视口原站截图 */
  extraShots?: Array<{ width: number; shot: string }>;
  /** 第 120 轮：原站可见文字/DOM 统计快照 */
  content?: ContentSnapshot;
  /** 第 120 轮：内容快照落盘相对路径（content/page-N.json） */
  contentRel?: string;
  /** 第 133 轮：整站总字节预算中为 HTML + 内容快照预占的字节数（写盘后 settle 为实际大小） */
  budgetReserved?: number;
}

/** 页面 URL 在产物 site/ 下的 HTML 相对路径（保目录结构；无扩展名补 .html） */
function htmlRelForUrl(absUrl: string, localRelFor: (u: string) => string): string {
  const p = localRelFor(absUrl);
  return p.endsWith(".html") || p.endsWith(".htm") ? p : p.replace(/\/$/, "") + ".html";
}

/**
 * 把页面 URL 的多个常见写法都登记到 pageMap（带/不带尾部斜杠、无 query 的路径），
 * 这样页面里的 `/about`、`/about/`、`/about?x=1` 都能命中已归档的 `/about`。
 */
function registerPageAliases(
  map: Map<string, string>,
  absUrl: string,
  htmlRel: string,
  keepQuery = false,
  ignoreQueryParams: readonly string[] = [],
): void {
  const variants = new Set<string>();
  const push = (u: URL): void => {
    variants.add(u.href);
  };
  try {
    const u = new URL(absUrl);
    u.hash = "";
    push(u);
    const noSearch = new URL(u.href);
    noSearch.search = "";
    const bases: URL[] = keepQuery ? [u] : [u, noSearch];
    if (keepQuery) {
      push(u); // 精确 query 模式登记原始 query 地址
      // 第 130 轮：同时登记规范化地址（参数排序 + 丢弃 ignoreQueryParams），让等价 query 链接命中同一本地页
      const canonicalHref = canonicalUrlWithNormalizedQuery(u.href, ignoreQueryParams);
      if (canonicalHref && canonicalHref !== u.href) {
        const cu = new URL(canonicalHref);
        bases.push(cu);
        push(cu);
      }
    } else push(noSearch);
    for (const base of bases) {
      const p = base.pathname;
      if (p.endsWith("/")) {
        const withIndex = new URL(base.href);
        withIndex.pathname = p + "index.html";
        push(withIndex);
        if (p !== "/") {
          const noSlash = new URL(base.href);
          noSlash.pathname = p.replace(/\/+$/, "");
          push(noSlash);
          const noSlashIndex = new URL(base.href);
          noSlashIndex.pathname = p.replace(/\/+$/, "") + "/index.html";
          push(noSlashIndex);
        }
      } else if (p.endsWith("/index.html")) {
        const dir = new URL(base.href);
        dir.pathname = p.replace(/index\.html$/, "");
        push(dir);
        const noSlash = new URL(base.href);
        noSlash.pathname = p.replace(/\/index\.html$/, "") || "/";
        push(noSlash);
      } else {
        const slash = new URL(base.href);
        slash.pathname = p + "/";
        push(slash);
      }
    }
  } catch {
    /* ignore */
  }
  for (const v of variants) if (!map.has(v)) map.set(v, htmlRel);
}

export async function archive(options: ArchiveOptions): Promise<ArchiveResult> {
  const checked = checkCaptureUrl(options.url);
  if (!checked.ok) throw new Error(checked.reason ?? "URL 校验失败");

  const log = options.onProgress ?? (() => {});
  const jobId = options.jobId ?? makeJobId(checked.href);
  const allowLoopback = options.allowLoopback === true;
  const dir = path.join(options.outRoot ?? "jobs", jobId);
  // 产物根下的 site/ 镜像原站路径（见 rewrite.ts 顶部说明：ES Module 相对 import 必须靠真实目录结构）
  const siteDir = path.join(dir, "site");
  const shotsDir = path.join(dir, "shots");
  const entryShotFile = `${options.viewport?.width ?? 1440}.png`;
  const entryShotRel = `shots/${entryShotFile}`;
  let entryShotSaved = false;

  const warnings: string[] = [];
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const settleMs = options.settleMs ?? 900;
  const assetLimit = options.assetLimit ?? 400;
  const maxPages = Math.max(1, Math.min(50, Math.floor(options.maxPages ?? 1)));
  // 第 121 轮：多页发现过滤/深度（正则非法直接报错，避免静默忽略用户写的规则）
  const compilePathRules = (patterns: readonly string[] | undefined, label: string): RegExp[] =>
    (patterns ?? []).map((p) => {
      try {
        return new RegExp(p, "i");
      } catch (e) {
        throw new Error(`${label} 正则非法（${p}）：${e instanceof Error ? e.message : "未知错误"}`);
      }
    });
  const includeRules = compilePathRules(options.includePaths, "includePaths");
  const excludeRules = compilePathRules(options.excludePaths, "excludePaths");
  const depthLimit =
    options.maxDepth === undefined || !Number.isFinite(options.maxDepth)
      ? null
      : Math.max(0, Math.floor(options.maxDepth));
  const useSitemap = options.useSitemap !== false;
  const keepQuery = options.keepQuery === true;
  const ignoreQueryParams = normalizeQueryParamPatterns(options.ignoreQueryParams);
  // 第 131 轮代码评审：忽略规则只在 keepQuery 下参与身份判定，未开 keepQuery 时静默无效容易误用，直接报错
  if (!keepQuery && ignoreQueryParams.length > 0) {
    throw new Error("ignoreQueryParams 需要 keepQuery=true 才生效（未启用 keepQuery 时所有 query 均被忽略）");
  }
  // 第 133 轮：整站总字节预算（参数校验先于目录创建；非法值直接报错）
  let maxArchiveBytes: number | undefined;
  if (options.maxArchiveBytes !== undefined) {
    if (!Number.isSafeInteger(options.maxArchiveBytes) || options.maxArchiveBytes < 1) {
      throw new Error(`maxArchiveBytes 必须是 ≥1 的安全整数（字节）：${String(options.maxArchiveBytes)}`);
    }
    maxArchiveBytes = options.maxArchiveBytes;
  }
  // 第 141 轮：按资源类型独立配额（参数校验先于目录创建；未知类型/非法值直接报错）
  const maxAssetsByType = normalizeMaxAssetsByType(options.maxAssetsByType);
  const budget = createByteBudget(maxArchiveBytes);
  let budgetSkippedShots = 0;
  let budgetSkippedPages = 0;
  let pageBudgetExceeded = false;
  const signal = options.signal;
  throwIfAborted(signal);
  // 第 120 轮：主视口 + 额外校验视口（默认增加移动 375）；范围校验防止传入异常尺寸
  const extraWidths = [
    ...new Set(
      (options.verifyViewports ?? [375])
        .map((w) => Math.floor(w))
        .filter((w) => Number.isFinite(w) && w >= 240 && w <= 3840 && w !== viewport.width),
    ),
  ].sort((a, b) => a - b);

  // 第 131 轮代码评审：所有参数校验通过后才创建产物目录，避免非法参数留下空任务目录
  await mkdir(siteDir, { recursive: true });
  await mkdir(shotsDir, { recursive: true });
  await mkdir(path.join(shotsDir, "pages"), { recursive: true });

  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  try {
    log("启动浏览器…");
    browser = await launchBrowser(options.channel);
    context = await browser.newContext({ viewport, userAgent: ua, deviceScaleFactor: 1 });

    // ---- 网络监听：记录浏览器真实请求过的所有资源 ----
    //
    // 这是扒源码最可靠的一招。静态扫 HTML/JS/grep 抓不到的东西，这里都能拿到：
    //   - VuePress 运行时把 index.md.xxx.js 拼成 index.md.xxx.**lean**.js（源码里根本没这个 URL）
    //   - 懒加载 chunk、运行时拼出来的字体/图片地址
    // 实测：只扫 HTML → 59 个 JS 可用；加网络监听后 → 82 个资源、0 缺失。
    const netSeen = new Map<string, string>(); // url -> 猜测的 kind
    const kindOfUrl = (u: string, ct: string): string => {
      if (ct.includes("text/css") || /\.css(\?|$)/i.test(u)) return "style";
      if (ct.includes("javascript") || /\.m?js(\?|$)/i.test(u)) return "script";
      if (ct.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|avif|ico)(\?|$)/i.test(u)) return "image";
      if (ct.startsWith("font/") || /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(u)) return "font";
      if (ct.includes("wasm") || /\.wasm(\?|$)/i.test(u)) return "wasm";
      if (ct.includes("json") || /\.json(\?|$)/i.test(u)) return "json";
      if (ct.includes("html")) return "html";
      return "other";
    };
    context.on("response", (res) => {
      const u = res.url();
      if (!u.startsWith("http")) return;
      // 第 107 轮：跳过 XHR/fetch/事件流等接口与埋点请求。
      // 实测 element-plus 的 Google Analytics /g/collect 被算成「资源失败 2 个（空响应）」，
      // 导致资源门禁假红；这些请求不是页面渲染资源，镜像离线也用不到。
      const rt = res.request().resourceType();
      if (rt === "xhr" || rt === "fetch" || rt === "eventsource" || rt === "websocket" || rt === "ping" || rt === "beacon") return;
      const headers = res.headers();
      // 第 116 轮：跳过 2xx 空响应（典型是 0 字节统计像素/204），否则百度等站点
      // 在脚本里创建的埋点 gif 会进入资源清单，因「空响应」把资源门禁拖红。
      if (isIgnorableEmptyResponse(res.status(), headers)) return;
      // 只收会真正用到的资源类型（HTML 文档本身不收，避免把别的页面拉进来）
      const ct = (headers["content-type"] || "").toLowerCase();
      if (ct.includes("text/html")) return;
      const kind = kindOfUrl(u, ct);
      if (kind === "other") return;
      if (!netSeen.has(u)) netSeen.set(u, kind);
    });

    const page = await context.newPage();

    /** 抓当前页快照（DOM 已渲染），不碰网络资源下载与写盘 */
    const capturePage = async (
      targetUrl: string,
      isEntry: boolean,
      pageNo: number,
    ): Promise<PageCapture | null> => {
      throwIfAborted(signal);
      log(isEntry ? `打开 ${targetUrl} …` : `抓取站内页面 ${targetUrl} …`);
      const resp = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
      throwIfAborted(signal);
      // 等待网络尽量空闲（SPA 资源），但设上限，不让慢站卡死
      await page.waitForLoadState("networkidle", { timeout: isEntry ? 12000 : 6000 }).catch(() => {
        if (isEntry) warnings.push("networkidle 等待超时（SPA 懒加载常见），按 domcontentloaded 继续");
      });
      throwIfAborted(signal);
      await page.evaluate(() => document.fonts?.ready).catch(() => {});
      const scrollRes = await autoScrollFully(page);
      if (isEntry && !scrollRes.scrollable) {
        warnings.push("页面没有可滚动区域：若是单屏页属正常；若原站需滚动才出内容，归档可能只含首屏");
      }
      // ⛔ 状态化 settle（R73）：与 capture 同型判据，R72 只改了 capture，漏了这里。
      const settleRes = await waitForSettle(page, {
        floorMs: isEntry ? settleMs : Math.min(settleMs, 500),
        capMs: isEntry ? Math.max(settleMs * 6, 15_000) : 10_000,
      });
      if (!settleRes.settled) {
        warnings.push(`页面在超时内没有稳定下来：${settleRes.reason}`);
      }
      if (resp && resp.status() >= 400) {
        // 子页面错误页不进产物（入口页仍由既有逻辑处理并告警）
        if (!isEntry) {
          warnings.push(`站内页面 HTTP ${resp.status()}，已跳过：${targetUrl}`);
          return null;
        }
      }
      const finalUrl = page.url();
      const title = await page.title().catch(() => "");
      const httpStatus = resp?.status();
      if (isEntry) {
        // 错误页必须当场告警（与 capture 对齐，R58）
        const statusWarn = errorStatusWarning(httpStatus, { tool: "archive", finalUrl });
        if (statusWarn) warnings.push(statusWarn);
      }
      // 关键：带 open Shadow DOM / adoptedStyleSheets 的声明式序列化（第 120 轮）；
      // 普通站点与 document.documentElement.outerHTML + doctype 完全一致。
      const outer = await serializeDocumentWithShadowDom(page);
      // 收集 HTML 引用必须在「预热前」—— 预热会导航到别的页（实测：预热后再扫，引用全来自错误页）。
      log(isEntry ? "收集资源引用…" : `  收集 ${targetUrl} 的资源引用…`);
      const res0 = await collectResources(page);
      // 第 107 轮：performance resource 条目兜底（缓存命中未触发网络响应的资源）
      try {
        const perf = (await page.evaluate(PERF_RESOURCES_SCRIPT)) as Array<{ url: string; initiator?: string }>;
        for (const p of perf) {
          try {
            const u = new URL(p.url);
            if (u.protocol !== "http:" && u.protocol !== "https:") continue;
            // 埋点/接口类 initiator 不算页面渲染资源（第 107 轮，防资源门禁被 beacon 假红）
            if (p.initiator === "fetch" || p.initiator === "xmlhttprequest" || p.initiator === "beacon") continue;
            const k = kindOfUrl(p.url, "");
            if (k === "other" || k === "html") continue;
            res0.tasks.push({ url: p.url, kind: k });
          } catch {
            /* 非法 URL 跳过 */
          }
        }
      } catch {
        /* performance 不可用时忽略 */
      }
      const links = await collectSameOriginLinks(page);
      // 第 120 轮：文字/DOM 内容快照（verifyMirror 用来做内容一致性硬门）
      const contentSnapshot = await extractPageContent(page);
      // 第 133 轮：先预占页面 HTML + 内容快照字节，再给截图/资源分剩余预算；
      // 入口页必需字节强制保留（即使超出预算也保证入口页可打开），子页预占失败则停止后续 BFS。
      // 第 136 轮：预占按「实际会写出的 HTML」计算 —— 默认冻结脚本时内联脚本会被剔除，
      // 若按未裁剪的 outer 预占，含大段内联脚本的页面会虚占几百 KB，把截图/资源误判成超预算。
      const contentJson = contentSnapshot ? JSON.stringify(contentSnapshot) : null;
      const contentReserveBytes = contentJson ? Buffer.byteLength(contentJson, "utf8") : 0;
      const reserveHtml = options.keepScripts ? outer : stripExecutableScripts(outer);
      const pageReserveBytes = Buffer.byteLength(reserveHtml, "utf8") + contentReserveBytes;
      let budgetReserved: number | undefined;
      if (isEntry) {
        budget.reserveForced(pageReserveBytes);
        budgetReserved = pageReserveBytes;
      } else if (budget.tryReserve(pageReserveBytes)) {
        budgetReserved = pageReserveBytes;
      } else {
        pageBudgetExceeded = true;
        return null;
      }
      // 第 107 轮：入口页原站截图；第 108 轮起每个归档页都截图（在 outer/引用收集之后
      // 冻结动画再截，避免注入的 NO_ANIM_CSS <style> 污染 outerHTML）；镜像校验逐页比对。
      const shotRel = pageNo === 1 ? entryShotRel : `shots/pages/page-${pageNo}.png`;
      const shotAbs = pageNo === 1 ? path.join(shotsDir, entryShotFile) : path.join(shotsDir, "pages", `page-${pageNo}.png`);
      let shotSaved = false;
      const extraShots: Array<{ width: number; shot: string }> = [];
      const saveShot = async (abs: string, buf: Buffer, label: string): Promise<boolean> => {
        if (!budget.tryReserve(buf.length)) {
          budgetSkippedShots++;
          warnings.push(`${label}截图跳过：达到归档总字节预算（${budget.limit} B）`);
          return false;
        }
        try {
          await writeFile(abs, buf);
          return true;
        } catch (e) {
          budget.release(buf.length);
          throw e;
        }
      };
      try {
        // 第 111 轮：冻结样式 → 图片 decode → 两帧 rAF 统一走 page-snapshot.ts
        await freezePageForScreenshot(page);
        const buf = await page.screenshot({ fullPage: true, timeout: 60_000 });
        if (await saveShot(shotAbs, buf, pageNo === 1 ? "入口页" : `子页 ${targetUrl} `)) {
          shotSaved = true;
          if (pageNo === 1) entryShotSaved = true;
        }
      } catch (e) {
        const who = pageNo === 1 ? "入口页" : `子页 ${targetUrl} `;
        warnings.push(`${who}截图失败（镜像校验将缺少该页原站对照）：${e instanceof Error ? e.message.slice(0, 80) : "未知错误"}`);
      }
      // 第 120 轮：额外视口原站截图（响应式多视口校验用；失败不阻塞主视口）
      for (const width of extraWidths) {
        const extraRel = pageNo === 1 ? `shots/${width}.png` : `shots/pages/page-${pageNo}-${width}.png`;
        const extraAbs = pageNo === 1 ? path.join(shotsDir, `${width}.png`) : path.join(shotsDir, "pages", `page-${pageNo}-${width}.png`);
        try {
          const height = width <= 480 ? 812 : 900;
          await page.setViewportSize({ width, height });
          await page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => {});
          await freezePageForScreenshot(page, { injectStyle: false });
          const buf = await page.screenshot({ fullPage: true, timeout: 60_000 });
          if (await saveShot(extraAbs, buf, `额外视口 ${width}px（${targetUrl}）`)) {
            extraShots.push({ width, shot: extraRel });
          }
        } catch (e) {
          warnings.push(`额外视口 ${width}px 截图失败（该视口不参与校验）：${e instanceof Error ? e.message.slice(0, 80) : "未知错误"}`);
        }
      }
      if (extraWidths.length > 0) {
        await page.setViewportSize(viewport).catch(() => {});
      }
      return {
        requestedUrl: targetUrl,
        finalUrl,
        title,
        httpStatus,
        outer,
        tasks: res0.tasks,
        cssLinks: res0.cssLinks,
        inlineStyles: res0.inlineStyles.map((text) => ({ text, baseUrl: finalUrl })),
        links,
        ...(shotSaved ? { shotRel } : {}),
        ...(extraShots.length > 0 ? { extraShots } : {}),
        ...(contentSnapshot ? { content: contentSnapshot } : {}),
        ...(budgetReserved === undefined ? {} : { budgetReserved }),
      };
    };

    const firstPage = await capturePage(checked.href, true, 1);
    if (!firstPage) throw new Error("入口页抓取失败");
    throwIfAborted(signal);
    const pages: PageCapture[] = [firstPage];
    const finalUrl = firstPage.finalUrl;
    const title = firstPage.title;
    const httpStatus = firstPage.httpStatus;
    const outer = firstPage.outer;

    // 资源在产物里的落盘相对路径：同源按 URL 路径镜像，跨域放 _ext/<host>/ 下防同名冲突
    const siteOrigin = (() => { try { return new URL(finalUrl).origin; } catch { return ""; } })();
    // 已占用的落盘路径：清洗后不同 URL 可能撞名，必须去重，否则后者静默覆盖前者
    const takenPaths = new Set<string>();
    const localRelFor = (absUrl: string): string => dedupeRelPath(assetRelPath(absUrl, siteOrigin), absUrl, takenPaths);

    log("预热路由 chunk（收集懒加载资源）…");
    // 预热放在取 outer + 收集 HTML 引用**之后**，只为让浏览器把懒加载 chunk 请求出来，
    // 由网络监听 netSeen 捕获。单页模式与多页模式都在入口页做一次。
    await warmRouteChunks(page).catch(() => {
      warnings.push("预热路由 chunk 时部分点击失败（不影响静态内容）");
    });

    // ---- 第 103 轮：同域多页 BFS；第 121 轮加 include/exclude、maxDepth 与 sitemap 候选 ----
    const crawlSummary = {
      maxDepth: depthLimit,
      sitemapSeeds: 0,
      filterSkipped: 0,
      depthSkipped: 0,
      remaining: 0,
      keepQuery,
      ...(keepQuery && ignoreQueryParams.length > 0 ? { ignoredQueryParams: ignoreQueryParams } : {}),
    };
    if (maxPages > 1) {
      // 第 132 轮：多页队列/去重/过滤/深度计数抽到 page-frontier.ts，与 sitemap 候选共用 pageIdentityKey；
      // keepQuery 下按 params 名排序规范化并丢弃 ignoreQueryParams，默认仍按 origin+pathname 去重。
      const frontier = createPageFrontier({
        siteOrigin,
        includeRules,
        excludeRules,
        maxDepth: depthLimit,
        keepQuery,
        ignoreQueryParams,
        initialUrls: [firstPage.requestedUrl, firstPage.finalUrl],
      });
      const enqueueLinks = (links: readonly string[], parentDepth: number): void => {
        for (const l of links) frontier.consider(l, parentDepth + 1);
      };
      enqueueLinks(firstPage.links, 0);
      // 第 121 轮：sitemap 候选追加到入口链接之后（入口链接优先）；
      // 只把同源候选按 maxPages/过滤规则入队，失败/404 静默不影响主流程。
      if (useSitemap && siteOrigin && (depthLimit === null || depthLimit >= 1)) {
        try {
          const sm = await discoverSitemapUrls(siteOrigin, {
            allowLoopback,
            userAgent: ua,
            keepQuery,
            ...(ignoreQueryParams.length > 0 ? { ignoreQueryParams } : {}),
          });
          let seeded = 0;
          for (const u of sm.urls) {
            if (frontier.consider(u, 1) === "queued") seeded++;
          }
          crawlSummary.sitemapSeeds = seeded;
          if (sm.sitemapsFetched > 0 && sm.urls.length > 0) {
            log(`  sitemap 发现 ${sm.urls.length} 个同源候选（通过过滤入队 ${seeded}）`);
          }
        } catch {
          /* sitemap 不可用不影响主流程 */
        }
      }
      let failures = 0;
      let budgetStopped = false;
      let budgetSkippedCurrent = 0;
      while (pages.length < maxPages && frontier.size > 0) {
        throwIfAborted(signal);
        if (budget.limit !== undefined && budget.remaining <= 0) {
          budgetStopped = true;
          break;
        }
        const next = frontier.shift()!;
        pageBudgetExceeded = false;
        try {
          const snap = await capturePage(next.url, false, pages.length + 1);
          if (pageBudgetExceeded) {
            budgetSkippedCurrent = 1;
            budgetStopped = true;
            break;
          }
          if (snap) {
            pages.push(snap);
            enqueueLinks(snap.links, next.depth);
          } else failures++;
        } catch (e) {
          if (isAbortError(e)) throw e;
          failures++;
          warnings.push(`站内页面抓取失败（${next.url}）：${e instanceof Error ? e.message.split("\n")[0]!.slice(0, 80) : "未知错误"}`);
        }
      }
      crawlSummary.filterSkipped = frontier.filterSkipped;
      crawlSummary.depthSkipped = frontier.depthSkipped;
      const leftoverLinks = frontier.size + budgetSkippedCurrent;
      crawlSummary.remaining = leftoverLinks;
      if (leftoverLinks > 0 && pages.length >= maxPages) {
        warnings.push(`达到页数上限 ${maxPages}，还有 ${leftoverLinks} 个站内链接未抓取（指向它们的链接会保留原站 URL）`);
      }
      if (budgetStopped) {
        budgetSkippedPages = leftoverLinks;
        warnings.push(
          `达到归档总字节预算 ${budget.limit} B，停止继续抓取子页（${budgetSkippedPages} 个站内链接因预算未归档）` +
            (frontier.size > 0 ? `，队列剩 ${frontier.size} 个链接` : ""),
        );
      }
      if (frontier.filterSkipped > 0) {
        warnings.push(`include/exclude 规则过滤掉 ${frontier.filterSkipped} 个同源链接`);
      }
      if (frontier.depthSkipped > 0) {
        warnings.push(`超过最大深度 ${depthLimit} 跳过 ${frontier.depthSkipped} 个链接`);
      }
      log(
        `  多页抓取完成：${pages.length} 页${failures ? `（${failures} 页失败已跳过）` : ""}，队列剩 ${leftoverLinks}` +
          (crawlSummary.sitemapSeeds > 0 ? `，sitemap 入队 ${crawlSummary.sitemapSeeds}` : ""),
      );
    }

    // 多页的资源引用并集（任务、CSS、内联样式）
    const tasks = pages.flatMap((p) => p.tasks);
    const cssLinks = [...new Set(pages.flatMap((p) => p.cssLinks))];
    const inlineStyles = pages.flatMap((p) => p.inlineStyles);

    // 并入网络监听到的资源（这是 .lean.js / 懒加载 chunk 的唯一来源）
    const htmlRefCount = tasks.length;
    for (const [u, kind] of netSeen) tasks.push({ url: u, kind });
    log(`  HTML 引用 ${htmlRefCount} + 网络捕获 ${netSeen.size}`);

    throwIfAborted(signal);
    // ---- 资源图下载（external CSS + 递归依赖队列；第 110 轮抽到 archive-resources.ts）----
    // 第 133 轮：若设了整站总字节预算，资源只能使用页面/截图预占后的剩余额度，且同时受 --max-bytes 约束
    const assetBudget =
      maxArchiveBytes === undefined
        ? options.maxTotalBytes
        : options.maxTotalBytes === undefined
          ? Math.floor(budget.remaining)
          : Math.min(options.maxTotalBytes, Math.floor(budget.remaining));
    const resourceResult = await downloadArchiveResources({
      siteDir,
      finalUrl,
      userAgent: ua,
      allowLoopback,
      assetLimit,
      ...(assetBudget === undefined ? {} : { maxTotalBytes: assetBudget }),
      // 第 136 轮：把用户设置的资源总预算单独传下去，预算耗尽时告警能写「剩余额度 X / 总预算 N」
      ...(options.maxTotalBytes === undefined ? {} : { budgetTotalBytes: options.maxTotalBytes }),
      // 第 141 轮：按资源类型独立配额（未设置/空对象时 undefined，不改变既有行为）
      ...(maxAssetsByType === undefined ? {} : { maxAssetsByType }),
      keepScripts: options.keepScripts === true,
      cssLinks,
      inlineStyles,
      tasks,
      localRelFor,
      warnings,
      log,
      ...(signal ? { signal } : {}),
    });
    const assets = resourceResult.assets;
    const cssLocalMap = resourceResult.cssLocalMap;
    const cssCount = resourceResult.cssDownloaded;
    budget.add(resourceResult.totalBytes);

    log("重写引用路径（镜像路径 + 相对化）…");
    throwIfAborted(signal);
    const assetMap = buildAssetMap(assets);
    // 「本想抓但失败了」的 URL 集合：用于区分「下载失败（会破图）」与「本来就不本地化的外链」
    const urlKey = (raw: string): string => {
      try {
        const u = new URL(raw);
        u.hash = "";
        return u.href;
      } catch {
        return raw;
      }
    };
    const failedUrlSet = new Set(assets.filter((a) => a.status === "fail").map((a) => urlKey(a.url)));
    let totalRefs = 0;
    let failedDownload = 0;
    // 每页的落盘位置 = 原站路径镜像（第一页=入口）；重名路径由 localRelFor 去重
    const pageRelMap = new Map<PageCapture, string>();
    for (const p of pages) pageRelMap.set(p, htmlRelForUrl(p.finalUrl, localRelFor));
    const htmlRel = pageRelMap.get(firstPage)!;

    // 页面 URL → 本地 HTML 路径表（多页模式下把站内导航链接本地化）
    const pageMap = new Map<string, string>();
    for (const p of pages) {
      const rel = pageRelMap.get(p)!;
      for (const u of [p.requestedUrl, p.finalUrl]) registerPageAliases(pageMap, u, rel, keepQuery, ignoreQueryParams);
    }

    const agg = { rewritten: 0, keptRemote: 0, unresolved: new Set<string>() };
    const anchors = { total: 0, localized: 0, toOrigin: 0 };
    const renderedHtml = new Map<PageCapture, string>();
    for (const p of pages) {
      const rel = pageRelMap.get(p)!;
      // 第 107 轮：镜像默认冻结脚本，避免在已执行过的 DOM 快照上二次执行（重复注入）。
      const sourceHtml = options.keepScripts ? p.outer : stripExecutableScripts(p.outer);
      const rw = rewriteHtmlRefs(sourceHtml, p.finalUrl, rel, assetMap, failedUrlSet);
      totalRefs += rw.totalRefs;
      failedDownload += rw.failedDownload;
      agg.rewritten += rw.rewritten;
      agg.keptRemote += rw.keptRemote;
      for (const u of rw.unresolved) agg.unresolved.add(u);
      // 导航链接单独一遍（走「指向已归档页面 → 本地相对路径 / 同源未归档 → 指回原站」）
      const anchorRw = rewriteAnchorHrefs(rw.text, p.finalUrl, rel, assetMap, pageMap, keepQuery, ignoreQueryParams);
      anchors.total += anchorRw.total;
      anchors.localized += anchorRw.localized;
      anchors.toOrigin += anchorRw.toOrigin;
      renderedHtml.set(p, anchorRw.text);
    }

    // 逐个重写 external CSS 里的 url()（base = 该 CSS 原站 URL，相对化基准 = 它的本地路径）
    let cssFilesRewritten = 0;
    for (const [cssUrl, cssRel] of Object.entries(cssLocalMap)) {
      const full = path.join(siteDir, cssRel);
      throwIfAborted(signal);
      const text = await readFile(full, "utf8").catch(() => "");
      throwIfAborted(signal);
      if (!text) continue;
      const beforeCssBytes = Buffer.byteLength(text, "utf8");
      const cr = rewriteCssText(text, cssUrl, cssRel, assetMap, failedUrlSet);
      // ⚠ 必须把 CSS 的 rewritten/keptRemote 也累加进去 —— 否则 totalRefs 含 CSS 的引用，
      // 而报告的 htmlRewritten 只有 HTML 的，会出现口径漏洞。
      totalRefs += cr.totalRefs;
      failedDownload += cr.failedDownload;
      agg.rewritten += cr.rewritten;
      agg.keptRemote += cr.keptRemote;
      for (const u of cr.unresolved) agg.unresolved.add(u);
      await writeFile(full, cr.text, "utf8");
      budget.adjust(Buffer.byteLength(cr.text, "utf8") - beforeCssBytes);
      cssFilesRewritten++;
    }
    if (agg.unresolved.size > 0) {
      warnings.push(`${agg.unresolved.size} 个资源未本地化（保留远程 URL，联网时可加载）`);
    }
    // 第 120 轮：离线依赖审计——排除已计入 failedDownload 的失败项，只留「保留远程」的 URL
    const remoteDepUrls = [...new Set([...agg.unresolved].map(urlKey))].filter((u) => !failedUrlSet.has(u));
    const remoteDeps = { count: remoteDepUrls.length, urls: remoteDepUrls.slice(0, 50) };

    log("写出产物…");
    throwIfAborted(signal);
    const writtenPageBytes = new Map<PageCapture, number>();
    for (const p of pages) {
      const rel = pageRelMap.get(p)!;
      const file = path.join(siteDir, rel);
      const htmlText = renderedHtml.get(p)!;
      await mkdir(path.dirname(file), { recursive: true });
      throwIfAborted(signal);
      await writeFile(file, htmlText, "utf8");
      throwIfAborted(signal);
      writtenPageBytes.set(p, Buffer.byteLength(htmlText, "utf8"));
    }
    // 第 120 轮：原站内容快照落盘（content/page-N.json，供离线内容一致性校验比对）
    const hasContent = pages.some((p) => p.content);
    if (hasContent) await mkdir(path.join(dir, "content"), { recursive: true });
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]!;
      if (!p.content) continue;
      p.contentRel = `content/page-${i + 1}.json`;
      const contentJson = JSON.stringify(p.content);
      throwIfAborted(signal);
      await writeFile(path.join(dir, p.contentRel), contentJson, "utf8");
      writtenPageBytes.set(p, (writtenPageBytes.get(p) ?? 0) + Buffer.byteLength(contentJson, "utf8"));
    }
    // 第 133 轮：页面 HTML/内容快照实际写盘后，把原始大小预占结算为实际字节
    for (const p of pages) {
      if (p.budgetReserved !== undefined) budget.settle(p.budgetReserved, writtenPageBytes.get(p) ?? 0);
    }
    const htmlPath = path.join(siteDir, htmlRel);
    const pagesMeta = pages.map((p) => ({
      url: p.requestedUrl,
      finalUrl: p.finalUrl,
      htmlRel: pageRelMap.get(p)!,
      title: p.title,
      httpStatus: p.httpStatus,
      ...(p.shotRel ? { shot: p.shotRel } : {}),
      ...(p.extraShots && p.extraShots.length > 0 ? { extraShots: p.extraShots } : {}),
      ...(p.contentRel ? { content: p.contentRel } : {}),
    }));
    const rewriteSummary = {
      htmlRewritten: agg.rewritten,
      htmlKeptRemote: agg.keptRemote,
      cssFilesRewritten,
      totalRefs,
      failedDownload,
      anchors: anchors.total,
      anchorsLocalized: anchors.localized,
      anchorsToOrigin: anchors.toOrigin,
    };

    const skippedResourcesByBudget = assets.filter((a) => a.status === "skipped" && a.error === "超过总字节预算").length;
    const byteBudget =
      maxArchiveBytes === undefined
        ? undefined
        : {
            limit: maxArchiveBytes,
            usedBytes: budget.used,
            skippedShots: budgetSkippedShots,
            skippedPages: budgetSkippedPages,
            skippedResources: skippedResourcesByBudget,
          };
    if (byteBudget) {
      if (skippedResourcesByBudget > 0) {
        warnings.push(`总字节预算不足：${skippedResourcesByBudget} 个资源未下载`);
      }
      if (budget.overLimit) {
        warnings.push(`归档总字节预算 ${maxArchiveBytes} B 已超出：实际 ${budget.used} B（入口页必需内容优先保证）`);
      }
    }

    // 附加信息（Web 恢复 / 镜像校验 / serve 都要用；结构归 artifacts/types.ts 管，第 109 轮）
    const metaFile: ArchiveMetaFile = {
      sourceUrl: checked.href,
      finalUrl,
      title,
      httpStatus,
      capturedAt: new Date().toISOString(),
      htmlBytes: Buffer.byteLength(outer, "utf8"),
      entryShot: entryShotSaved ? entryShotRel : null,
      pageCount: pages.length,
      pages: pagesMeta,
      cssLinks,
      inlineStyleCount: inlineStyles.length,
      htmlRel,
      siteRoot: "site",
      assets: assets.map((a) => ({ url: a.url, kind: a.kind, status: a.status, localPath: a.localPath, error: a.error })),
      warnings,
      rewrite: rewriteSummary,
      remoteDeps,
      crawl: crawlSummary,
      ...(byteBudget ? { byteBudget } : {}),
      note:
        "outerHTML（渲染后）+ 同域多页（maxPages>1 时）+ 每页原站截图（主视口+额外校验视口）+ 资源按原站目录结构镜像到 site/ + 引用相对化" +
        " + open Shadow DOM/adoptedStyleSheets 声明式序列化" +
        (options.keepScripts ? " + 保留原站脚本" : " + 冻结可执行脚本（避免二次注入）"),
    };
    throwIfAborted(signal);
    await writeArchiveMeta(dir, metaFile);
    throwIfAborted(signal);

    log(`完成：${path.basename(htmlPath)}（${(Buffer.byteLength(outer) / 1024).toFixed(0)}KB）${pages.length > 1 ? `，共 ${pages.length} 页` : ""}`);

    return {
      jobId,
      dir,
      htmlPath,
      cssCount,
      inlineStyleCount: inlineStyles.length,
      assets,
      meta: { url: checked.href, finalUrl, title, httpStatus, htmlBytes: Buffer.byteLength(outer, "utf8") },
      rewrite: rewriteSummary,
      siteDir,
      htmlRel,
      pages: pagesMeta,
      ...(entryShotSaved ? { entryShot: entryShotRel } : {}),
      ...(byteBudget ? { byteBudget } : {}),
      warnings,
    };
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}


