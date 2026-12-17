import { type Browser, type BrowserContext, type Page } from "playwright-core";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { checkCaptureUrl } from "../util/url";
import { checkAssetUrl } from "../util/urlguard";
import { isRetryableAssetError } from "../util/asset-error";
import { iterCssUrls } from "../util/cssurl";
import { makeJobId } from "../util/hash";
import { autoScrollFully } from "../util/scroll";
import { launchBrowser } from "./launch";
import { waitForSettle } from "../util/settle";
import { errorStatusWarning } from "../util/page-status";
import { NO_ANIM_CSS } from "./no-anim-css";
import { buildAssetMap, rewriteHtmlRefs, rewriteCssText, rewriteAnchorHrefs, assetRelPath, dedupeRelPath, stripExecutableScripts } from "./rewrite";
import type { ArchiveMetaFile } from "../artifacts/types";
import { writeArchiveMeta } from "../artifacts/store";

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
   * 同域多页抓取上限（第 103 轮）。默认 1 = 只抓入口页（保持旧行为）；
   * >1 时按页面里的同源 <a href> 做广度优先，最多抓 maxPages 个 HTML 页面，
   * 并把指向已抓页面的链接改写成产物内相对路径。
   */
  maxPages?: number;
  /**
   * 是否保留原站脚本（第 107 轮）。默认 false = 冻结脚本：
   * outerHTML 已是脚本执行后的 DOM 快照，移除可执行 <script>/on* 处理器可避免
   * 本地打开时脚本二次执行导致内容重复（如 example.com 的 s.js）或触发埋点。
   * 设为 true 保留原站脚本与交互（主题切换等），但可能出现重复注入。
   */
  keepScripts?: boolean;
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
  /** 本次实际抓到的页面清单（至少 1 个；第 103 轮起可多页；第 108 轮子页带 shot） */
  pages: Array<{ url: string; finalUrl: string; htmlRel: string; title: string; httpStatus?: number; shot?: string }>;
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
  for (const t of RES_ATTRS) {
    const tag=t[0], attr=t[1], kind=t[2];
    const els = Array.from(document.querySelectorAll(tag));
    for (const el of els) {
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
  // 第 107 轮：内联 style="background-image:url(...)" 与懒加载 data-bg / data-background 等
  const styleAttrRe = /url\\(\\s*['"]?([^'")]+)['"]?\\s*\\)/gi;
  const scanCssText = (text) => {
    let m;
    styleAttrRe.lastIndex = 0;
    while ((m = styleAttrRe.exec(text))) pushUrl(abs(m[1]), "image");
  };
  for (const el of Array.from(document.querySelectorAll("[style]"))) {
    const s = el.getAttribute("style") || "";
    if (/url\\(/i.test(s)) scanCssText(s);
  }
  for (const attr of ["data-bg", "data-background", "data-background-image"]) {
    for (const el of Array.from(document.querySelectorAll("[" + attr + "]"))) {
      const v = el.getAttribute(attr) || "";
      if (/url\\(/i.test(v)) scanCssText(v);
      else if (v.trim()) pushUrl(abs(v.trim()), "image");
    }
  }
  const cssLinks = [];
  const links = Array.from(document.querySelectorAll('link[rel~="stylesheet"]'));
  for (const link of links) {
    const u = abs(link.getAttribute("href"));
    if (u) cssLinks.push(u);
  }
  const inlineStyles = Array.from(document.querySelectorAll("style")).map((s) => s.textContent || "");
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

/** 从 CSS 文本里抽出所有 url() 与 @import 引用（转成绝对地址） */
function cssResourceRefs(cssText: string, cssBaseUrl: string): string[] {
  const urls: string[] = [];
  for (const u of iterCssUrls(cssText)) {
    try {
      urls.push(new URL(u, cssBaseUrl).href);
    } catch {
      /* 非法 URL 跳过 */
    }
  }
  // @import "x.css"; / @import url("x.css");
  const importRe = /@import\s+(?:url\(\s*)?['"]?([^'")]+)['"]?\s*\)?/g;
  let m: RegExpExecArray | null;
  while ((m = importRe.exec(cssText))) {
    try {
      urls.push(new URL(m[1]!, cssBaseUrl).href);
    } catch {
      /* 跳过 */
    }
  }
  return urls;
}

/** 单次下载尝试（带 SSRF 防护、超时） */
async function fetchAttempt(
  url: string,
  referer: string,
  ua: string,
  timeoutMs: number,
): Promise<{ ok: boolean; buf?: Buffer; contentType?: string; error?: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": ua, Referer: referer },
      signal: ctrl.signal,
      redirect: "follow",
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: true, buf, contentType: res.headers.get("content-type") ?? undefined };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 120) : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 单个资源下载（带 SSRF 防护、超时、**瞬时失败重试一次**、失败降级）。
 *
 * 为什么要有重试：原先一次 15s 超时就永久记 fail —— 实测 vuejs-inner 的
 * `inter-italic-latin.woff2` 因一次超时被记成失败，字体回退导致细微像素差异，
 * 而 e2e 表里只显示「失败 1」，看不出是我们自己的问题。
 *
 * 只对**瞬时**失败重试（超时/连接重置/5xx）。源站 404/403 重试是浪费请求，
 * SSRF 拦截更是必须立刻放弃 —— 分类见 `util/asset-error.ts`。
 */
async function fetchOne(
  url: string,
  referer: string,
  ua: string,
  timeoutMs = 15000,
  allowLoopback = false,
): Promise<{ ok: boolean; buf?: Buffer; contentType?: string; error?: string; attempts?: number }> {
  const guard = checkAssetUrl(url, { allowLoopback });
  if (!guard.ok) return { ok: false, error: guard.reason ?? "目标地址被拒绝", attempts: 0 };
  const maxAttempts = 2;
  let last: { ok: boolean; error?: string } = { ok: false, error: "未执行" };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const r = await fetchAttempt(url, referer, ua, timeoutMs);
    if (r.ok) return { ...r, attempts: attempt };
    last = r;
    if (!isRetryableAssetError(r.error)) return { ...r, attempts: attempt };
    if (attempt < maxAttempts) await new Promise((res) => setTimeout(res, 300 * attempt));
  }
  return { ok: false, error: last.error, attempts: maxAttempts };
}

/**
 * 把素材写到 `siteDir/rel`，**失败不抛**（返回结果对象）。
 *
 * 为什么单独抽出来：一个素材的写盘失败（路径过长、权限、盘满）不该让整次归档中断 ——
 * 实测 apple 首页因一个非法路径抛 ENOENT，前 250 个已下载素材全部作废。
 *
 * `io` 参数只为单测注入（默认用真实 fs）：否则「写失败不中断」这条只能靠读代码。
 */
export async function writeAssetSafely(
  siteDir: string,
  rel: string,
  buf: Buffer,
  io: {
    mkdir: (p: string, o: { recursive: boolean }) => Promise<unknown>;
    writeFile: (p: string, b: Buffer) => Promise<unknown>;
  } = { mkdir, writeFile },
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const abs = path.join(siteDir, rel);
    await io.mkdir(path.dirname(abs), { recursive: true });
    await io.writeFile(abs, buf);
    return { ok: true };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "";
    const msg = e instanceof Error ? e.message.slice(0, 100) : String(e);
    return { ok: false, error: `写盘失败 ${code}: ${msg}` .slice(0, 120) };
  }
}

/** 从页面 DOM 收集同源导航链接（第 103 轮多页抓取用）；自包含字符串，避免 tsx __name 问题 */
const COLLECT_LINKS_SCRIPT = `(() => {
  const out = [];
  const seen = new Set();
  for (const a of document.querySelectorAll("a[href]")) {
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
}

/** 页面 URL 在产物 site/ 下的 HTML 相对路径（保目录结构；无扩展名补 .html） */
function htmlRelForUrl(absUrl: string, localRelFor: (u: string) => string): string {
  const p = localRelFor(absUrl);
  return p.endsWith(".html") || p.endsWith(".htm") ? p : p.replace(/\/$/, "") + ".html";
}

/** 页面 URL 归一化 key（去 hash；用于 BFS 去重与 pageMap 查找） */
function pageKey(absUrl: string): string | null {
  try {
    const u = new URL(absUrl);
    u.hash = "";
    return u.href;
  } catch {
    return null;
  }
}

/**
 * 把页面 URL 的多个常见写法都登记到 pageMap（带/不带尾部斜杠、无 query 的路径），
 * 这样页面里的 `/about`、`/about/`、`/about?x=1` 都能命中已归档的 `/about`。
 */
function registerPageAliases(map: Map<string, string>, absUrl: string, htmlRel: string): void {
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
    push(noSearch);
    for (const base of [u, noSearch]) {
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
  await mkdir(siteDir, { recursive: true });
  const shotsDir = path.join(dir, "shots");
  await mkdir(shotsDir, { recursive: true });
  await mkdir(path.join(shotsDir, "pages"), { recursive: true });
  const entryShotFile = `${options.viewport?.width ?? 1440}.png`;
  const entryShotRel = `shots/${entryShotFile}`;
  let entryShotSaved = false;

  const warnings: string[] = [];
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const settleMs = options.settleMs ?? 900;
  const assetLimit = options.assetLimit ?? 400;
  const maxPages = Math.max(1, Math.min(50, Math.floor(options.maxPages ?? 1)));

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
      // 只收会真正用到的资源类型（HTML 文档本身不收，避免把别的页面拉进来）
      const ct = (res.headers()["content-type"] || "").toLowerCase();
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
      log(isEntry ? `打开 ${targetUrl} …` : `抓取站内页面 ${targetUrl} …`);
      const resp = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
      // 等待网络尽量空闲（SPA 资源），但设上限，不让慢站卡死
      await page.waitForLoadState("networkidle", { timeout: isEntry ? 12000 : 6000 }).catch(() => {
        if (isEntry) warnings.push("networkidle 等待超时（SPA 懒加载常见），按 domcontentloaded 继续");
      });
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
      // 关键：outerHTML（含 doctype 单补齐）就是「浏览器看到的源码」
      const OUTER_SCRIPT = `(() => {
        const dt = document.doctype;
        let dtStr = "<!DOCTYPE html>\\n";
        if (dt) dtStr = "<!DOCTYPE " + dt.name + (dt.publicId ? ' PUBLIC "' + dt.publicId + '"' : "") + (dt.systemId ? ' "' + dt.systemId + '"' : "") + ">\\n";
        return dtStr + document.documentElement.outerHTML;
      })()`;
      const outer = (await page.evaluate(OUTER_SCRIPT)) as string;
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
      // 第 107 轮：入口页原站截图；第 108 轮起每个归档页都截图（在 outer/引用收集之后
      // 冻结动画再截，避免注入的 NO_ANIM_CSS <style> 污染 outerHTML）；镜像校验逐页比对。
      const shotRel = pageNo === 1 ? entryShotRel : `shots/pages/page-${pageNo}.png`;
      const shotAbs = pageNo === 1 ? path.join(shotsDir, entryShotFile) : path.join(shotsDir, "pages", `page-${pageNo}.png`);
      let shotSaved = false;
      try {
        await page.addStyleTag({ content: NO_ANIM_CSS }).catch(() => {});
        await page
          .evaluate(() => Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => {}))))
          .catch(() => {});
        await page
          .evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
          .catch(() => {});
        await page.screenshot({ path: shotAbs, fullPage: true, timeout: 60_000 });
        shotSaved = true;
        if (pageNo === 1) entryShotSaved = true;
      } catch (e) {
        const who = pageNo === 1 ? "入口页" : `子页 ${targetUrl} `;
        warnings.push(`${who}截图失败（镜像校验将缺少该页原站对照）：${e instanceof Error ? e.message.slice(0, 80) : "未知错误"}`);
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
      };
    };

    const firstPage = await capturePage(checked.href, true, 1);
    if (!firstPage) throw new Error("入口页抓取失败");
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

    // ---- 第 103 轮：同域多页 BFS（maxPages>1 时）----
    if (maxPages > 1) {
      const seenKeys = new Set<string>();
      const addKey = (u: string): void => {
        const k = pageKey(u);
        if (!k) return;
        try {
          const url = new URL(k);
          seenKeys.add(`${url.origin}${url.pathname}`); // 按 origin+pathname 去重（忽略 query/hash，防参数变体爆炸）
        } catch {
          /* ignore */
        }
      };
      addKey(firstPage.requestedUrl);
      addKey(firstPage.finalUrl);
      const queue: string[] = [];
      const enqueueLinks = (links: readonly string[]): void => {
        for (const l of links) {
          let u: URL;
          try { u = new URL(l); } catch { continue; }
          if (u.origin !== siteOrigin) continue;
          u.hash = "";
          const key = `${u.origin}${u.pathname}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          queue.push(u.href);
        }
      };
      enqueueLinks(firstPage.links);
      let failures = 0;
      while (pages.length < maxPages && queue.length > 0) {
        const next = queue.shift()!;
        try {
          const snap = await capturePage(next, false, pages.length + 1);
          if (snap) {
            pages.push(snap);
            enqueueLinks(snap.links);
          } else failures++;
        } catch (e) {
          failures++;
          warnings.push(`站内页面抓取失败（${next}）：${e instanceof Error ? e.message.split("\n")[0]!.slice(0, 80) : "未知错误"}`);
        }
      }
      if (queue.length > 0) {
        warnings.push(`达到页数上限 ${maxPages}，还有 ${queue.length} 个站内链接未抓取（指向它们的链接会保留原站 URL）`);
      }
      log(`  多页抓取完成：${pages.length} 页${failures ? `（${failures} 页失败已跳过）` : ""}，队列剩 ${queue.length}`);
    }

    // 多页的资源引用并集（任务、CSS、内联样式）
    const tasks = pages.flatMap((p) => p.tasks);
    const cssLinks = [...new Set(pages.flatMap((p) => p.cssLinks))];
    const inlineStyles = pages.flatMap((p) => p.inlineStyles);

    // 并入网络监听到的资源（这是 .lean.js / 懒加载 chunk 的唯一来源）
    const htmlRefCount = tasks.length;
    for (const [u, kind] of netSeen) tasks.push({ url: u, kind });
    log(`  HTML 引用 ${htmlRefCount} + 网络捕获 ${netSeen.size}`);

    // ---- external CSS 原文 + 其内部资源引用 ----
    const assets: ArchiveResult["assets"] = [];
    const cssRewriteList: string[] = []; // 只记日志用
    const cssExtraRefs: string[] = [];
    const cssLocalMap: Record<string, string> = {}; // 原站 CSS URL -> 本地相对路径（重写 url() 时要用）
    for (const href of cssLinks) {
      const guard = checkAssetUrl(href, { allowLoopback });
      if (!guard.ok) {
        warnings.push(`CSS 跳过（${href}）：${guard.reason ?? "被拒"}`);
        assets.push({ url: href, kind: "style", status: "fail", error: guard.reason ?? "被拒" });
        continue;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(href, { headers: { "User-Agent": ua, Referer: finalUrl }, signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) {
          warnings.push(`CSS 抓取失败 HTTP ${res.status}：${href}`);
          assets.push({ url: href, kind: "style", status: "fail", error: `HTTP ${res.status}` });
          continue;
        }
        const text = await res.text();
        if (!text) {
          // 空响应不写盘（实测 v1 会留下 0 字节 CSS 文件，HTML 却引用它 → 样式全丢）
          warnings.push(`CSS 空响应，跳过：${href}`);
          assets.push({ url: href, kind: "style", status: "fail", error: "空响应" });
          continue;
        }
        cssRewriteList.push(href);
        cssExtraRefs.push(...cssResourceRefs(text, href));
        const rel = localRelFor(href);
        cssLocalMap[href] = rel;
        await mkdir(path.dirname(path.join(siteDir, rel)), { recursive: true });
        await writeFile(path.join(siteDir, rel), text, "utf8");
        assets.push({ url: href, kind: "style", status: "ok", localPath: rel, bytes: Buffer.byteLength(text, "utf8") });
      } catch (e) {
        clearTimeout(timer);
        warnings.push(`CSS 抓取异常（${href}）：${e instanceof Error ? e.message.slice(0, 80) : ""}`);
        assets.push({ url: href, kind: "style", status: "fail", error: e instanceof Error ? e.message.slice(0, 80) : "异常" });
      }
    }

    // inline <style> 里的 url() 也要下（每段用所在页面 URL 作 base）
    for (const st of inlineStyles) {
      cssExtraRefs.push(...cssResourceRefs(st.text, st.baseUrl));
    }

    // ---- 资源下载：按 import 依赖递归扩展的工作队列 ----
    //
    // v2 关键改进：JS 的内部依赖（`import()` 代码分割）HTML 里看不到，
    // 必须下载后再解析、发现新依赖就继续下，直到闭包稳定。
    // 实测不做这步：vuejs 缺 4 个 chunk（PartnerJoin/ReplLoading/PartnerCard/config），
    // 点开对应功能 404、交互静默失效。
    const seen = new Set<string>();
    const queue: Array<{ url: string; kind: string }> = [];
    const enqueue = (url: string, kind: string): void => {
      if (seen.has(url) || url.startsWith("data:") || url.startsWith("blob:")) return;
      // 第 107 轮：默认冻结脚本时，脚本资源不再下载 —— 副本不会执行它们，
      // 既省体积也避免第三方统计脚本下载失败把资源门禁拖红。
      if (!options.keepScripts && kind === "script") return;
      seen.add(url);
      queue.push({ url, kind });
    };
    // CSS 文件在上面已经单独抓取并写盘；任务队列里从 <link rel=stylesheet> 扫到的同 URL
    // 不能再下一次，否则 localRelFor 会把它去重成 `style~hash.css`，assetMap 被覆盖成重复文件。
    const cssLinkSet = new Set(cssLinks);
    for (const t of tasks) {
      if (cssLinkSet.has(t.url)) continue;
      enqueue(t.url, t.kind);
    }
    for (const u of cssExtraRefs) enqueue(u, "css-ref");

    log("下载资源（含 JS 依赖递归）…");
    let processed = 0;
    let qi = 0;
    const concurrency = 5;
    const worker = async (): Promise<void> => {
      for (;;) {
        // 队列是动态增长的：用 qi 游标在「当前」长度内取任务；取不到且无在途任务则退出
        if (qi >= queue.length) return;
        const t = queue[qi++]!;
        if (processed >= assetLimit) {
          assets.push({ url: t.url, kind: t.kind, status: "skipped", error: "超过资源上限" });
          continue;
        }
        processed++;
        const r = await fetchOne(t.url, finalUrl, ua, undefined, allowLoopback);
        if (r.ok && r.buf && r.buf.length > 0) {
          const rel = localRelFor(t.url);
          const w = await writeAssetSafely(siteDir, rel, r.buf);
          if (!w.ok) {
            // 单个素材写盘失败（路径过长/权限/盘满）不能中断整次归档
            assets.push({ url: t.url, kind: t.kind, status: "fail", error: w.error });
            log(`  ⚠ 素材写盘失败（已跳过，不影响其它素材）：${rel} —— ${w.error}`);
            continue;
          }
          assets.push({ url: t.url, kind: t.kind, status: "ok", localPath: rel, bytes: r.buf.length });
          const pathname = (() => { try { return new URL(t.url).pathname; } catch { return ""; } })();
          // 第 107 轮：递归处理 CSS @import 链。此前 @import 的 CSS 只当普通素材下载，
          // 它内部的 url()（字体/背景图）和更深层 @import 不会入队，也不会被重写。
          const isCssAsset =
            t.kind === "css-ref" ||
            /\.css$/i.test(pathname) ||
            (r.contentType ?? "").toLowerCase().includes("text/css");
          if (isCssAsset) {
            if (!cssLocalMap[t.url]) cssLocalMap[t.url] = rel;
            try {
              const cssText = r.buf.toString("utf8");
              for (const ref of cssResourceRefs(cssText, t.url)) enqueue(ref, "css-ref");
            } catch {
              /* 解析失败不影响资源本身 */
            }
          } else if (/\.m?js$/i.test(pathname) && r.buf.length < 5_000_000) {
            // JS：解析内部 import，发现的依赖入队（用该 JS 的 URL 作 base 解析相对路径）
            const jsText = r.buf.toString("utf8");
            for (const ref of extractJsImportRefs(jsText)) {
              try {
                const abs2 = new URL(ref, t.url).href;
                enqueue(abs2, "js-dep");
              } catch {
                /* 非法引用跳过 */
              }
            }
          }
        } else {
          assets.push({ url: t.url, kind: t.kind, status: "fail", error: r.error ?? "空响应" });
        }
        if (processed % 25 === 0) log(`  已处理 ${processed}（队列 ${queue.length}）`);
      }
    };
    // 并发 worker 会各自因 queue 暂时为空而退出；用轮询把新增任务消化完
    for (let round = 0; round < 50; round++) {
      const before = qi;
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      if (qi >= queue.length) break; // 队列已耗尽
      if (qi === before) break; // 没有进展，防死循环
    }

    log("重写引用路径（镜像路径 + 相对化）…");
    const assetMap = buildAssetMap(assets);
    // 「本想抓但失败了」的 URL 集合：用于区分「下载失败（会破图）」与「本来就不本地化的外链」
    const failedUrlSet = new Set(
      assets
        .filter((a) => a.status === "fail")
        .map((a) => {
          try {
            const u = new URL(a.url);
            u.hash = "";
            return u.href;
          } catch {
            return a.url;
          }
        }),
    );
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
      for (const u of [p.requestedUrl, p.finalUrl]) registerPageAliases(pageMap, u, rel);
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
      const anchorRw = rewriteAnchorHrefs(rw.text, p.finalUrl, rel, assetMap, pageMap);
      anchors.total += anchorRw.total;
      anchors.localized += anchorRw.localized;
      anchors.toOrigin += anchorRw.toOrigin;
      renderedHtml.set(p, anchorRw.text);
    }

    // 逐个重写 external CSS 里的 url()（base = 该 CSS 原站 URL，相对化基准 = 它的本地路径）
    let cssFilesRewritten = 0;
    for (const [cssUrl, cssRel] of Object.entries(cssLocalMap)) {
      const full = path.join(siteDir, cssRel);
      const text = await readFile(full, "utf8").catch(() => "");
      if (!text) continue;
      const cr = rewriteCssText(text, cssUrl, cssRel, assetMap, failedUrlSet);
      // ⚠ 必须把 CSS 的 rewritten/keptRemote 也累加进去 —— 否则 totalRefs 含 CSS 的引用，
      // 而报告的 htmlRewritten 只有 HTML 的，会出现口径漏洞。
      totalRefs += cr.totalRefs;
      failedDownload += cr.failedDownload;
      agg.rewritten += cr.rewritten;
      agg.keptRemote += cr.keptRemote;
      for (const u of cr.unresolved) agg.unresolved.add(u);
      await writeFile(full, cr.text, "utf8");
      cssFilesRewritten++;
    }
    if (agg.unresolved.size > 0) {
      warnings.push(`${agg.unresolved.size} 个资源未本地化（保留远程 URL，联网时可加载）`);
    }

    log("写出产物…");
    for (const p of pages) {
      const rel = pageRelMap.get(p)!;
      const file = path.join(siteDir, rel);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, renderedHtml.get(p)!, "utf8");
    }
    const htmlPath = path.join(siteDir, htmlRel);
    const pagesMeta = pages.map((p) => ({
      url: p.requestedUrl,
      finalUrl: p.finalUrl,
      htmlRel: pageRelMap.get(p)!,
      title: p.title,
      httpStatus: p.httpStatus,
      ...(p.shotRel ? { shot: p.shotRel } : {}),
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
      note:
        "outerHTML（渲染后）+ 同域多页（maxPages>1 时）+ 每页原站截图 + 资源按原站目录结构镜像到 site/ + 引用相对化" +
        (options.keepScripts ? " + 保留原站脚本" : " + 冻结可执行脚本（避免二次注入）"),
    };
    await writeArchiveMeta(dir, metaFile);

    log(`完成：${path.basename(htmlPath)}（${(Buffer.byteLength(outer) / 1024).toFixed(0)}KB）${pages.length > 1 ? `，共 ${pages.length} 页` : ""}`);

    return {
      jobId,
      dir,
      htmlPath,
      cssCount: cssRewriteList.length,
      inlineStyleCount: inlineStyles.length,
      assets,
      meta: { url: checked.href, finalUrl, title, httpStatus, htmlBytes: Buffer.byteLength(outer, "utf8") },
      rewrite: rewriteSummary,
      siteDir,
      htmlRel,
      pages: pagesMeta,
      ...(entryShotSaved ? { entryShot: entryShotRel } : {}),
      warnings,
    };
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}


/**
 * 从一段 JS 源码里提取「相对 import / 动态 import / export from」的目标（原样字符串）。
 *
 * 为什么需要：JS 的内部依赖（尤其 `import()` 代码分割）不会出现在 HTML 里，
 * 只靠「扫 HTML 资源属性」永远抓不到 —— 实测 vuejs 缺 4 个 chunk（PartnerJoin 等），
 * 它们只被别的 JS 动态 import，结果点开对应功能就 404、交互静默失效。
 *
 * 覆盖三类：
 *   import ... from "./chunks/x.js"
 *   import "./chunks/x.js"
 *   import("./chunks/x.js")            ← 动态（Vue Router 懒加载全走这个）
 *   export ... from "./chunks/x.js"
 *
 * 只取「相对路径」与「http(s) 绝对」两种；不含 bare import（node_modules 名，运行时无意义）。
 */
export function extractJsImportRefs(js: string): string[] {
  const out: string[] = [];
  // from "..." / import("...") / import "..."
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s+["']([^"']+)["']/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(js))) {
      const spec = m[1]!.trim();
      if (spec.startsWith("./") || spec.startsWith("../") || /^https?:/i.test(spec)) out.push(spec);
    }
  }
  return out;
}
