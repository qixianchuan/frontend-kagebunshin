import path from "node:path";
import { rewriteCssUrls } from "../util/cssurl";
import { shortHash } from "../util/hash";
import { sanitizePathSegment } from "../util/pathsafe";
import { canonicalUrlWithNormalizedQuery } from "../util/query";

/** 采集 DOM 和改写 HTML 共用。导航和连接提示不是要下载的文件。 */
export const RESOURCE_LINK_RELS = [
  "stylesheet", "preload", "modulepreload", "prefetch", "icon", "apple-touch-icon",
  "apple-touch-icon-precomposed", "apple-touch-startup-image", "mask-icon", "manifest",
] as const;

/** 按完整属性读取，跳过引号里的 URL 参数和其他属性值。 */
function tagAttribute(attrs: string, name: string) {
  for (const match of attrs.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    if (match[1]!.toLowerCase() !== name) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    const quoted = match[2] !== undefined || match[3] !== undefined;
    return { value, start: match.index! + match[0].length - value.length - Number(quoted) };
  }
}

/**
 * 「扒源码」的引用重写核心（v2：镜像原站目录结构）。
 *
 * ## 为什么 v1 的「全拍平到 assets/」是错的
 *
 * 实测 vuejs 内页：59 个 JS 全 net::ERR_FAILED，页面交互全废。根因不是 JS 坏了，
 * 是 ES Module 内部的相对 import：
 *
 *   assets/app.js  里写着  import "./chunks/runtime-core.js"
 *
 * v1 把 /assets/chunks/runtime-core.js 拍平存成 assets/runtime-core.js，
 * 于是 app.js 去 assets/chunks/runtime-core.js 找 → 404 → 整个模块树崩。
 *
 * ## v2 的做法：镜像原站路径
 *
 * 所有资源按「它在原站的 URL 路径」存到产物根下：
 *   https://cn.vuejs.org/assets/chunks/runtime-core.js → <job>/site/assets/chunks/runtime-core.js
 * HTML 存为 <job>/site/<finalUrl 的路径>。
 *
 * 这样：**相对引用天然成立**。重写只负责把「绝对路径 / 跨域 URL」统一成「相对当前文件的路径」，
 * 保证 file:// 或任意 http 根下都能解析。
 */

/** 把绝对 URL 映射成相对站点根的路径（不含前缀，纯 URL pathname） */
// 路径段清洗已下沉到 util/pathsafe（codegen 与 capture 共用同一套规则），
// 这里保留 re-export，避免既有调用方/测试改动。
export { sanitizePathSegment } from "../util/pathsafe";

/**
 * 同一路径被不同 URL 命中时，给后来者加 URL 短哈希后缀。
 *
 * 场景：`/a/b?c.png` 与 `/a/b*c.png` 清洗后都是 `a/b_c.png`。
 * 不处理会互相覆盖 —— 产物里两张图变成同一张，且没有任何报错。
 *
 * `taken` 由调用方维护（归档过程是流式的，无法先全量排序再分配）。
 */
export function dedupeRelPath(rel: string, url: string, taken: Set<string>): string {
  if (!taken.has(rel)) {
    taken.add(rel);
    return rel;
  }
  const slash = rel.lastIndexOf("/");
  const dir = slash >= 0 ? rel.slice(0, slash + 1) : "";
  const name = slash >= 0 ? rel.slice(slash + 1) : rel;
  const dot = name.lastIndexOf(".");
  const hasExt = dot > 0;
  const ext = hasExt ? name.slice(dot) : "";
  const base = hasExt ? name.slice(0, dot) : name;
  let out = `${dir}${base}~${shortHash(url, 8)}${ext}`;
  let n = 2;
  while (taken.has(out)) out = `${dir}${base}~${shortHash(url, 8)}-${n++}${ext}`;
  taken.add(out);
  return out;
}

/**
 * 跨域素材的 host 目录名（`_ext/<host>/…`）。
 *
 * 不能直接用 `URL.host`：带端口时是 `cdn.example.com:8080`，而 `:` 在 Windows 上
 * 是 NTFS 备用数据流分隔符 —— 实测 `mkdir('_ext/cdn.example.com:8080')` 直接抛 **ENOENT**
 * （与 apple 归档崩溃同一错误签名），IPv6 的 `[::1]:8080` 同样失败。
 *
 * 规则：只保留字母数字、`.`、`-`；其它连续字符压成 `_`；去掉首尾 `_`。
 * 端口信息保留为 `_8080` 后缀（不同端口不能混到同一目录，否则同名文件互相覆盖）。
 */
export function sanitizeHostSegment(host: string): string {
  const s = host
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return s || "host";
}

/**
 * 素材在归档产物里的落盘相对路径（纯函数）。
 *
 * - 同源：按 URL 路径镜像（`assets/app.js`）
 * - 跨域：放 `_ext/<清洗后的 host>/<路径>`，避免不同站点的同名文件互相覆盖
 */
export function assetRelPath(absUrl: string, siteOrigin: string): string {
  try {
    const u = new URL(absUrl);
    if (u.origin === siteOrigin) return urlToSitePath(absUrl);
    return `_ext/${sanitizeHostSegment(u.host)}/${urlToSitePath(absUrl)}`;
  } catch {
    return urlToSitePath(absUrl);
  }
}

/**
 * 已知的静态资源扩展名（用于「末段无扩展名但路径中间有」的补救）。
 * 只列**确定是文件类型**的，避免把 `v1.2.3` 这类版本号误判。
 */
const KNOWN_ASSET_EXT = new Set([
  ".js", ".mjs", ".cjs", ".css", ".json", ".map",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".ico",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".mp4", ".webm", ".mp3", ".wav", ".wasm", ".txt", ".xml",
]);

export function urlToSitePath(absUrl: string): string {
  let p: string;
  try {
    const u = new URL(absUrl);
    p = decodeURIComponent(u.pathname);
  } catch {
    p = absUrl.replace(/[?#].*$/, "");
  }
  p = p.replace(/^\/+/, "");
  if (p === "" || p.endsWith("/")) p += "index.html";
  // 目录穿越防护 + 去掉空段/./.. + 逐段清洗成跨平台可创建的名字
  const parts = p
    .split("/")
    .filter((x) => x && x !== "." && x !== "..")
    .map(sanitizePathSegment);

  // ⚠ 末段没有扩展名、但**路径中间**出现过已知扩展名时，补上该扩展名（R57）。
  //
  // 实测案例（element-plus 归档）：Cloudflare beacon 的 URL 是
  //   /_ext/static.cloudflareinsights.com/beacon.min.js/vce7018...
  // 末段 `vce7018...` 无扩展名 → 落盘后是裸文件名 → 本地服务按 Content-Type 推断
  // 得到 `application/octet-stream` → 浏览器拒绝执行 `type="module"`：
  //   "Failed to load module script ... MIME type of application/octet-stream"
  // 而我们自己在响应头里也没法知道它原来是 JS。补回扩展名是最小且确定的修法。
  const last = parts[parts.length - 1] ?? "";
  if (last && !/\.[a-z0-9]{1,5}$/i.test(last)) {
    // 从后往前找最近的一段里带的扩展名（`beacon.min.js` → `.js`）
    for (let i = parts.length - 2; i >= 0; i--) {
      const m = /\.([a-z0-9]{1,5})$/i.exec(parts[i] ?? "");
      if (m) {
        const ext = `.${m[1]!.toLowerCase()}`;
        if (KNOWN_ASSET_EXT.has(ext)) parts[parts.length - 1] = last + ext;
        break;
      }
    }
  }

  return parts.join("/") || "index.html";
}

/** 从 fromLocalRel 所在目录出发，指向 toLocalRel 的相对路径（posix） */
export function relFrom(fromLocalRel: string, toLocalRel: string): string {
  const fromDir = path.posix.dirname("/" + fromLocalRel.replace(/^\/+/, ""));
  const rel = path.posix.relative(fromDir, "/" + toLocalRel.replace(/^\/+/, ""));
  return rel.replace(/^\/+/, "") || path.posix.basename(toLocalRel);
}

/** 建「原站 URL → 本地相对路径（相对产物根）」的查找表 */
export function buildAssetMap(assets: Array<{ url: string; localPath?: string; status: string }>): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of assets) {
    if (a.status === "ok" && a.localPath) {
      m.set(a.url, a.localPath);
      try {
        const u = new URL(a.url);
        u.hash = "";
        if (!m.has(u.href)) m.set(u.href, a.localPath);
      } catch {
        /* ignore */
      }
    }
  }
  return m;
}

/** 在资产表里查该绝对 URL 的本地路径（容忍 query/hash 差异） */
function lookup(abs: string, map: Map<string, string>): string | undefined {
  const hit = map.get(abs);
  if (hit) return hit;
  try {
    const u = new URL(abs);
    u.hash = "";
    const a = map.get(u.href);
    if (a) return a;
    u.search = "";
    return map.get(u.href);
  } catch {
    return undefined;
  }
}

/**
 * 该绝对 URL 是否「在本次采集里出现过、但没成功下载」。
 *
 * 判据：`failed` 集合由采集侧传入（它是「归一化到资产表、但 status=fail」的那批 URL）。
 * 用它来区分两种完全不同的情况：
 *   - 属于我们本来想抓的那批，只是抓失败了 → failedDownload（产物会破图）
 *   - 本来就不该本地化的外链 → keptRemote（正常）
 *
 * 用**显式参数**而不是模块级 Set：后者是隐形共享状态，两个并发调用会互相污染
 * （本项目在 iterCssUrls 上已踩过同类坑，见 R46）。
 */
function normalizeHref(abs: string): string {
  try {
    const u = new URL(abs);
    u.hash = "";
    return u.href;
  } catch {
    return abs;
  }
}

/** 第 130 轮：解码 HTML 属性里的常见 URL 实体（DOM 序列化会把查询串 & 写成 &amp;） */
function decodeHtmlUrlEntities(raw: string): string {
  return raw.replace(/&amp;|&#0*38;|&#x0*26;/gi, "&");
}

/** 第 130 轮：写回 HTML 属性时把 & 重新转义为 &amp;（保证属性仍是合法 HTML） */
function escapeHtmlAttrUrl(url: string): string {
  return url.replace(/&/g, "&amp;");
}

function toAbsolute(ref: string, base: string): string | null {
  const t = ref.trim();
  if (!t) return null;
  if (/^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(t)) return null;
  try {
    return new URL(t, base).href;
  } catch {
    return null;
  }
}

export interface RewriteOut {
  text: string;
  /** 成功本地化的引用数 */
  rewritten: number;
  /** 保留远程的引用数 */
  keptRemote: number;
  /**
   * 归一化到资产表里、但该资产**下载失败**的引用数。
   * 它们会变成产物里的破图/破样式 —— 单独计一类，不让它藏进 keptRemote。
   */
  failedDownload: number;
  /**
   * 扫到的引用总数（= rewritten + keptRemote + failedDownload）。
   *
   * ⚠ 为什么必须上报这个数（外部方法论 gate-case-design §3.1）：
   * 「一道检查必须报出它**查了多少**，否则它的沉默什么都不是」。
   * 只报「本地化 N 处 / 保留远程 M 处」无法区分「确实只有这么多引用（全对）」
   * 与「扫描根本没跑到（漏了一大片）」—— 一个 0/0 的报告看起来比 30/0 还干净。
   */
  totalRefs: number;
  unresolved: Set<string>;
}

/**
 * 冻结可执行脚本（第 107 轮）。
 *
 * 归档保存的是**脚本执行后的 DOM 快照**：样式、类名、插入的段落/SVG 都已落在 outerHTML 里。
 * 如果再把原站 `<script>` 原样留在副本里，本地打开时脚本会在这份「已执行过」的 DOM 上
 * 再跑一遍——实测 example.com 的 `s.js` 会向 body 再插入 5 段文字和第二个 SVG，
 * 页面从 900px 变高到 1303px，内容重复（画面校验因此判失败）。
 *
 * 所以镜像副本默认冻结脚本：移除可执行 `<script>` 与内联 `on*` 事件处理器，
 * 保留 `application/ld+json` / `application/json` / 模板类等非可执行脚本块；
 * 样式、字体、图片、文字与多页导航（普通 `<a href>`）不受影响。
 * 需要保留交互（主题切换、折叠面板等）时用 `keepScripts: true` 显式开启。
 */
export function stripExecutableScripts(html: string): string {
  let out = html.replace(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>[\s\S]*?<\/script\s*>/gi, (full, attrs: string) => {
    const type = tagAttribute(attrs, "type")?.value.trim().toLowerCase() ?? "";
    const executable =
      !type ||
      type === "module" ||
      type === "text/javascript" ||
      type === "application/javascript" ||
      type === "application/ecmascript" ||
      type === "text/ecmascript" ||
      type === "text/jscript" ||
      type === "text/livescript" ||
      type === "application/x-javascript" ||
      type === "text/x-javascript";
    return executable ? "" : full;
  });
  // XHTML 风格自闭合 <script .../>
  out = out.replace(/<script\b[^>]*\/\s*>/gi, "");
  // 内联事件处理器（<body onload>、<img onerror> 等）也不应再触发；
  // 跳过保留的非可执行 <script> 数据块，避免误改 JSON-LD 里的字符串。
  const parts = out.split(/(<script\b[^>]*>[\s\S]*?<\/script\s*>)/i);
  out = parts
    .map((seg) =>
      /^<script\b/i.test(seg)
        ? seg
        : seg.replace(/<[a-zA-Z][^<>]*>/g, (tag) =>
            tag.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ""),
          ),
    )
    .join("");
  return out;
}

/**
 * 重写 HTML 里的资源引用。
 *
 * @param docUrl      该 HTML 在原站的 URL（解析相对引用）
 * @param docLocalRel 该 HTML 在产物里的相对路径（算「相对当前文件」的路径）
 */
export function rewriteHtmlRefs(
  html: string,
  docUrl: string,
  docLocalRel: string,
  map: Map<string, string>,
  failed: ReadonlySet<string> = new Set(),
): RewriteOut {
  let rewritten = 0;
  let keptRemote = 0;
  let failedDownload = 0;
  const unresolved = new Set<string>();

  const make = (raw: string): string | null => {
    const ref = decodeHtmlUrlEntities(raw);
    const abs = toAbsolute(ref, docUrl);
    if (!abs) return null;
    const target = lookup(abs, map);
    if (target) {
      rewritten++;
      return relFrom(docLocalRel, target);
    }
    // 归一化到资产表却查不到本地路径：说明**该资产下载失败**（不是远程可选引用）。
    // 它会变成产物里的破图 —— 与「本来就不该本地化的外链」是两回事，单独计数。
    if (failed.has(normalizeHref(abs))) failedDownload++;
    else keptRemote++;
    unresolved.add(abs);
    return /^https?:/i.test(ref.trim()) ? raw.trim() : escapeHtmlAttrUrl(abs);
  };

  let out = html;
  out = out.replace(/(\s)(src|poster|data-src|data-original|data-lazy-src|data-poster)="([^"]*)"/gi, (full, sp, attr: string, val: string) => {
    const got = make(val);
    return got === null ? full : `${sp}${attr}="${got}"`;
  });
  out = out.replace(/<link(?=\s)(?:[^>"']|"[^"]*"|'[^']*')*>/gi, (full) => {
    const rels = tagAttribute(full, "rel")?.value.toLowerCase().split(/\s+/);
    if (!rels || !RESOURCE_LINK_RELS.some(rel => rels.includes(rel))) return full;
    const href = tagAttribute(full, "href");
    if (!href?.value) return full;
    const got = make(href.value);
    return got === null ? full : full.slice(0, href.start) + got + full.slice(href.start + href.value.length);
  });
  out = out.replace(/(\s)(srcset|data-srcset)="([^"]*)"/gi, (_full, sp, attr: string, val: string) => {
    const parts = val.split(",").map((p) => {
      const seg = p.trim();
      if (!seg) return seg;
      const segSp = seg.split(/\s+/);
      const got = make(segSp[0] ?? "");
      if (got === null) return seg;
      return [got, ...segSp.slice(1)].join(" ");
    });
    return `${sp}${attr}="${parts.join(", ")}"`;
  });
  // 第 107 轮：内联 style="background-image:url(...)" 里的引用
  out = out.replace(/(\sstyle)="([^"]*)"/gi, (full, pre: string, css: string) => {
    if (!/url\(/i.test(css)) return full;
    const r = rewriteCssText(css, docUrl, docLocalRel, map, failed);
    rewritten += r.rewritten;
    keptRemote += r.keptRemote;
    failedDownload += r.failedDownload;
    for (const u of r.unresolved) unresolved.add(u);
    // rewriteCssText 会给 url() 加双引号；写回 HTML 属性必须转义 `&quot;`，否则属性被截断
    return `${pre}="${r.text.replace(/"/g, "&quot;")}"`;
  });
  // 第 107 轮：懒加载 data-bg / data-background / data-background-image
  out = out.replace(/(\s)(data-bg|data-background|data-background-image)="([^"]*)"/gi, (full, sp, attr: string, val: string) => {
    if (/url\(/i.test(val)) {
      const r = rewriteCssText(val, docUrl, docLocalRel, map, failed);
      rewritten += r.rewritten;
      keptRemote += r.keptRemote;
      failedDownload += r.failedDownload;
      for (const u of r.unresolved) unresolved.add(u);
      return `${sp}${attr}="${r.text.replace(/"/g, "&quot;")}"`;
    }
    const got = make(val);
    return got === null ? full : `${sp}${attr}="${got}"`;
  });
  // 第 107 轮：SVG <image href="..."> / xlink:href
  out = out.replace(/(<image\b[^>]*?)(\s)(href|xlink:href)="([^"]*)"/gi, (full, pre: string, sp: string, attr: string, val: string) => {
    if (/^#/.test(val.trim())) return full;
    const got = make(val);
    return got === null ? full : `${pre}${sp}${attr}="${got}"`;
  });
  // inline <style> 里的 url()
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open, css: string, close) => {
    const r = rewriteCssText(css, docUrl, docLocalRel, map, failed);
    rewritten += r.rewritten;
    keptRemote += r.keptRemote;
    failedDownload += r.failedDownload;
    for (const u of r.unresolved) unresolved.add(u);
    return `${open}${r.text}${close}`;
  });

  return { text: out, rewritten, keptRemote, failedDownload, totalRefs: rewritten + keptRemote + failedDownload, unresolved };
}

/**
 * 重写 `<a href>` —— 导航链接。
 *
 * ## 为什么必须单独处理（R56 实测）
 *
 * 归档是**单页**产物：只下载当前页，不含全站其它页面。原来的实现完全不碰 `<a href>`，
 * 于是 `<a href="/guide/quick-start.html">` 原样留在产物里 —— 双击打开（`file://`）时
 * 浏览器把它解析成 `file:///guide/quick-start.html`，**指向文件系统根目录，100% 死链**。
 * 实测 vuejs 归档里这样的绝对路径 href 有 42 个，而报告一个字没提。
 *
 * ## 三种情况的处理
 *
 * | 情况 | 处理 |
 * |---|---|
 * | 指向已下载的资产（在 assetMap 里）| 改成相对路径（产物内可打开）|
 * | 同源但没归档的页面（`/tutorial/`）| **改写成原站绝对 URL** —— 单页归档不可能包含全站，指回原站是唯一可用解 |
 * | 本来就是外链 / 锚点 / 伪协议 | 原样保留 |
 *
 * 为什么不"保持原样"：保持原样等于留死链，且报告会显示"全部本地化成功"，
 * 而实际点一下就是 404 —— 比明着报错更糟。
 */
export interface AnchorRewrite {
  text: string;
  /** 指向已下载资产、改成相对路径的数量 */
  localized: number;
  /** 同源但未归档、改写成原站绝对 URL 的数量 */
  toOrigin: number;
  /** 外链/锚点/伪协议，原样保留的数量 */
  kept: number;
  total: number;
}

export function rewriteAnchorHrefs(
  html: string,
  docUrl: string,
  docLocalRel: string,
  map: Map<string, string>,
  pageMap?: ReadonlyMap<string, string>,
  keepQuery = false,
  ignoreQueryParams: readonly string[] = [],
): AnchorRewrite {
  let localized = 0;
  let toOrigin = 0;
  let kept = 0;
  let total = 0;

  // 第 103 轮：多页归档时，指向**已归档页面**的链接也要本地化（按页面 URL 表查，而非资源表）。
  // 第 122 轮：keepQuery=true 时只做精确 URL 匹配，不降级到去 query 的别名
  // （否则未归档的 ?page=3 会被错误本地化到已归档的 ?page=1）。
  // 第 130 轮：keepQuery=true 时额外尝试规范化 query（参数排序 + 丢弃 ignoreQueryParams），
  // 让 ?b=2&a=1&utm_source=x 与 ?a=1&b=2 命中同一已归档页。
  const lookupPage = (abs: string): string | undefined => {
    if (!pageMap || pageMap.size === 0) return undefined;
    const direct = pageMap.get(normalizeHref(abs));
    if (direct) return direct;
    if (keepQuery) {
      const canonical = canonicalUrlWithNormalizedQuery(abs, ignoreQueryParams);
      return canonical ? pageMap.get(canonical) : undefined;
    }
    try {
      const u = new URL(abs);
      u.hash = "";
      u.search = "";
      return pageMap.get(u.href);
    } catch {
      return undefined;
    }
  };

  // total 的定义：**所有** <a href>（含锚点/伪协议），保证「分项之和 == total」
  const out = html.replace(/(<a\b[^>]*?)(\s)(href)="([^"]*)"/gi, (full, pre: string, sp: string, attr: string, val: string) => {
    total++;
    const abs = toAbsolute(decodeHtmlUrlEntities(val), docUrl);
    if (!abs) {
      kept++; // 锚点 / data: / javascript: 等，本就不该动
      return full;
    }
    const target = lookup(abs, map) ?? lookupPage(abs);
    if (target) {
      localized++;
      return `${pre}${sp}${attr}="${relFrom(docLocalRel, target)}"`;
    }
    // 区分同源与跨源：只有**同源但没归档**才叫「指回原站」；
    // 跨源外链本来就该保持外链，算作 kept（否则统计会虚报「指回原站」的数量）。
    let sameOrigin = false;
    try {
      sameOrigin = new URL(abs).origin === new URL(docUrl).origin;
    } catch {
      sameOrigin = false;
    }
    if (sameOrigin) {
      toOrigin++;
      return `${pre}${sp}${attr}="${escapeHtmlAttrUrl(abs)}"`;
    }
    kept++;
    return `${pre}${sp}${attr}="${escapeHtmlAttrUrl(abs)}"`;
  });

  return { text: out, localized, toOrigin, kept, total };
}

/**
 * 重写一段 CSS 文本里的 url() 与 @import。
 *
 * @param cssUrl      该 CSS 在原站的 URL
 * @param cssLocalRel 该 CSS 在产物里的相对路径
 */
export function rewriteCssText(
  css: string,
  cssUrl: string,
  cssLocalRel: string,
  map: Map<string, string>,
  failed: ReadonlySet<string> = new Set(),
): RewriteOut {
  let rewritten = 0;
  let keptRemote = 0;
  let failedDownload = 0;
  const unresolved = new Set<string>();

  const make = (raw: string): string | null => {
    const abs = toAbsolute(raw, cssUrl);
    if (!abs) return null;
    const target = lookup(abs, map);
    if (target) {
      rewritten++;
      return relFrom(cssLocalRel, target);
    }
    if (failed.has(normalizeHref(abs))) failedDownload++;
    else keptRemote++;
    unresolved.add(abs);
    return /^https?:/i.test(raw.trim()) ? raw.trim() : abs;
  };

  const { value } = rewriteCssUrls(css, (raw) => make(raw));

  const out = value.replace(/@import\s+(?:url\(\s*)?(['"]?)([^'")]+)\1\s*\)?/gi, (full, q: string, u: string) => {
    const got = make(u);
    if (got === null) return full;
    return `@import ${q || '"'}${got}${q || '"'}`;
  });

  return { text: out, rewritten, keptRemote, failedDownload, totalRefs: rewritten + keptRemote + failedDownload, unresolved };
}
