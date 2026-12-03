import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { checkCaptureUrl } from "../util/url";
import { checkAssetUrl } from "../util/urlguard";
import { isRetryableAssetError } from "../util/asset-error";
import { iterCssUrls } from "../util/cssurl";
import { makeJobId } from "../util/hash";
import { autoScrollFully } from "../util/scroll";
import { errorStatusWarning } from "../util/page-status";
import { buildAssetMap, rewriteHtmlRefs, rewriteCssText, rewriteAnchorHrefs, assetRelPath, dedupeRelPath } from "./rewrite";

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
  channel?: string;
  viewport?: { width: number; height: number };
  /** 等页面稳定的额外时间（字体/懒加载） */
  settleMs?: number;
  /** 资源下载上限（防大站把磁盘塞满） */
  assetLimit?: number;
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
  /** HTML 在 siteDir 下的相对路径 */
  htmlRel: string;
  warnings: string[];
}

const DEFAULT_ARGS = [
  "--hide-scrollbars",
  "--font-render-hinting=none",
  "--disable-lcd-text",
  "--force-device-scale-factor=1",
  "--disable-dev-shm-usage",
  "--disable-blink-features=AutomationControlled",
];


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

async function launchBrowser(channel?: string): Promise<Browser> {
  const candidates = channel ? [channel] : ["chrome", "msedge", ""];
  const errors: string[] = [];
  for (const c of candidates) {
    try {
      return await chromium.launch({ headless: true, args: DEFAULT_ARGS, ...(c ? { channel: c } : {}) });
    } catch (err) {
      errors.push(`${c || "bundled"}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
  }
  throw new Error(`无法启动浏览器：\n  ${errors.join("\n  ")}`);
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
    ["embed","src","other"],["object","data","other"],["input","src","image"]
  ];
  for (const t of RES_ATTRS) {
    const tag=t[0], attr=t[1], kind=t[2];
    const els = Array.from(document.querySelectorAll(tag));
    for (const el of els) {
      const v = el.getAttribute(attr);
      if (!v) continue;
      if (attr === "srcset") {
        for (const part of v.split(",")) {
          const u = abs((part.trim().split(/\\s+/)[0]) || null);
          if (u) out.push({ url: u, kind: kind });
        }
      } else {
        const u = abs(v);
        if (u) out.push({ url: u, kind: kind });
      }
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
): Promise<{ ok: boolean; buf?: Buffer; contentType?: string; error?: string; attempts?: number }> {
  const guard = checkAssetUrl(url);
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

export async function archive(options: ArchiveOptions): Promise<ArchiveResult> {
  const checked = checkCaptureUrl(options.url);
  if (!checked.ok) throw new Error(checked.reason ?? "URL 校验失败");

  const log = options.onProgress ?? (() => {});
  const jobId = makeJobId(checked.href);
  const dir = path.join(options.outRoot ?? "jobs", jobId);
  // 产物根下的 site/ 镜像原站路径（见 rewrite.ts 顶部说明：ES Module 相对 import 必须靠真实目录结构）
  const siteDir = path.join(dir, "site");
  await mkdir(siteDir, { recursive: true });

  const warnings: string[] = [];
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const settleMs = options.settleMs ?? 900;
  const assetLimit = options.assetLimit ?? 400;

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
      if (ct.includes("html")) return "html";
      return "other";
    };
    context.on("response", (res) => {
      const u = res.url();
      if (!u.startsWith("http")) return;
      // 只收会真正用到的资源类型（HTML 文档本身不收，避免把别的页面拉进来）
      const ct = (res.headers()["content-type"] || "").toLowerCase();
      if (ct.includes("text/html")) return;
      if (!netSeen.has(u)) netSeen.set(u, kindOfUrl(u, ct));
    });

    const page = await context.newPage();

    log(`打开 ${checked.href} …`);
    const resp = await page.goto(checked.href, { waitUntil: "domcontentloaded", timeout: 45000 });
    // 等待网络尽量空闲（SPA 资源），但设上限，不让慢站卡死
    await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {
      warnings.push("networkidle 等待超时（SPA 懒加载常见），按 domcontentloaded 继续");
    });
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    const scrollRes = await autoScrollFully(page);
    if (!scrollRes.scrollable) {
      warnings.push("页面没有可滚动区域：若是单屏页属正常；若原站需滚动才出内容，归档可能只含首屏");
    }
    await page.waitForTimeout(settleMs);

    const finalUrl = page.url(); // 稍后预热会改 URL，故先用变量固定（见下）
    const title = await page.title().catch(() => "");
    const httpStatus = resp?.status();
    // 错误页必须当场告警（与 capture 对齐，R58）。
    // 实测：抓一个 404 地址会「成功」归档 71KB 的 404 页，而 warning 里一个字不提，
    // 用户以为任务成功了。这个判据在 util/page-status.ts，两条路线共用。
    {
      const statusWarn = errorStatusWarning(httpStatus, { tool: "archive", finalUrl });
      if (statusWarn) warnings.push(statusWarn);
    }

    // 资源在产物里的落盘相对路径：同源按 URL 路径镜像，跨域放 _ext/<host>/ 下防同名冲突
    const siteOrigin = (() => { try { return new URL(finalUrl).origin; } catch { return ""; } })();
    // 已占用的落盘路径：清洗后不同 URL 可能撞名（如 `/a/b?c.png` 与 `/a/b*c.png` 都变 `a/b_c.png`），
    // 必须去重，否则后者静默覆盖前者（产物里两张图变一张，无任何报错）
    const takenPaths = new Set<string>();
    const localRelFor = (absUrl: string): string => dedupeRelPath(assetRelPath(absUrl, siteOrigin), absUrl, takenPaths);

    log("扒取渲染后 DOM…");
    // 关键：outerHTML（含 doctype 单补齐）就是「浏览器看到的源码」
    const OUTER_SCRIPT = `(() => {
      const dt = document.doctype;
      let dtStr = "<!DOCTYPE html>\\n";
      if (dt) dtStr = "<!DOCTYPE " + dt.name + (dt.publicId ? ' PUBLIC "' + dt.publicId + '"' : "") + (dt.systemId ? ' "' + dt.systemId + '"' : "") + ">\\n";
      return dtStr + document.documentElement.outerHTML;
    })()`;
    const outer = (await page.evaluate(OUTER_SCRIPT)) as string;

    // 收集 HTML 引用必须在「预热前」—— 要在目标页的 DOM 上扫，
    // 预热会导航到别的页（实测：预热后再扫，引用全来自错误页）。
    log("收集资源引用…");
    const { tasks, cssLinks, inlineStyles } = await collectResources(page);

    log("预热路由 chunk（收集懒加载资源）…");
    // 预热放在取 outer + 收集 HTML 引用**之后**，只为让浏览器把懒加载 chunk 请求出来，
    // 由网络监听 netSeen 捕获。它不能影响已抓到的 DOM 与 HTML 引用（那才是产物本体）。
    await warmRouteChunks(page).catch(() => {
      warnings.push("预热路由 chunk 时部分点击失败（不影响静态内容）");
    });

    // 并入网络监听到的资源（这是 .lean.js / 懒加载 chunk 的唯一来源）
    for (const [u, kind] of netSeen) tasks.push({ url: u, kind });
    log(`  HTML 引用 ${tasks.length - netSeen.size} + 网络捕获 ${netSeen.size}`);

    // ---- external CSS 原文 + 其内部资源引用 ----
    const cssRewriteList: string[] = []; // 只记日志用
    const cssExtraRefs: string[] = [];
    const cssLocalMap: Record<string, string> = {}; // 原站 CSS URL -> 本地相对路径（重写 url() 时要用）
    for (const href of cssLinks) {
      const guard = checkAssetUrl(href);
      if (!guard.ok) {
        warnings.push(`CSS 跳过（${href}）：${guard.reason ?? "被拒"}`);
        continue;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(href, { headers: { "User-Agent": ua, Referer: finalUrl }, signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) {
          warnings.push(`CSS 抓取失败 HTTP ${res.status}：${href}`);
          continue;
        }
        const text = await res.text();
        if (!text) {
          // 空响应不写盘（实测 v1 会留下 0 字节 CSS 文件，HTML 却引用它 → 样式全丢）
          warnings.push(`CSS 空响应，跳过：${href}`);
          continue;
        }
        cssRewriteList.push(href);
        cssExtraRefs.push(...cssResourceRefs(text, href));
        const rel = localRelFor(href);
        cssLocalMap[href] = rel;
        await mkdir(path.dirname(path.join(siteDir, rel)), { recursive: true });
        await writeFile(path.join(siteDir, rel), text, "utf8");
      } catch (e) {
        clearTimeout(timer);
        warnings.push(`CSS 抓取异常（${href}）：${e instanceof Error ? e.message.slice(0, 80) : ""}`);
      }
    }

    // inline <style> 里的 url() 也要下
    for (const styleText of inlineStyles) {
      cssExtraRefs.push(...cssResourceRefs(styleText, finalUrl));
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
      seen.add(url);
      queue.push({ url, kind });
    };
    for (const t of tasks) enqueue(t.url, t.kind);
    for (const u of cssExtraRefs) enqueue(u, "css-ref");

    log("下载资源（含 JS 依赖递归）…");
    const assets: ArchiveResult["assets"] = [];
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
        const r = await fetchOne(t.url, finalUrl, ua);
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
          // JS：解析内部 import，发现的依赖入队（用该 JS 的 URL 作 base 解析相对路径）
          if (/\.m?js$/i.test(new URL(t.url).pathname) && r.buf.length < 5_000_000) {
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
    // HTML 的落盘位置 = 原站路径（同源镜像），如 /guide/quick-start → site/guide/quick-start.html
    const htmlRel = (() => {
      const p = localRelFor(finalUrl);
      return p.endsWith(".html") || p.endsWith(".htm") ? p : p.replace(/\/$/, "") + ".html";
    })();
    const rw = rewriteHtmlRefs(outer, finalUrl, htmlRel, assetMap, failedUrlSet);
    totalRefs += rw.totalRefs;
    failedDownload += rw.failedDownload;
    // 导航链接单独一遍（它走「指回原站」而非「下载」，与资源引用是两套逻辑）
    const anchorRw = rewriteAnchorHrefs(rw.text, finalUrl, htmlRel, assetMap);
    rw.text = anchorRw.text;

    // 逐个重写 external CSS 里的 url()（base = 该 CSS 原站 URL，相对化基准 = 它的本地路径）
    let cssFilesRewritten = 0;
    for (const [cssUrl, cssRel] of Object.entries(cssLocalMap)) {
      const full = path.join(siteDir, cssRel);
      const text = await readFile(full, "utf8").catch(() => "");
      if (!text) continue;
      const cr = rewriteCssText(text, cssUrl, cssRel, assetMap, failedUrlSet);
      // ⚠ 必须把 CSS 的 rewritten/keptRemote 也累加进 rw —— 否则 totalRefs 含 CSS 的引用，
      // 而 rw.rewritten 只有 HTML 的，报告会出现「共扫 147 → 本地化 115 / 远程 1」这种
      // 差了 30 的口径漏洞（本轮实跑 vuejs 时正好被「共扫」这个新指标抓出来）。
      totalRefs += cr.totalRefs;
      failedDownload += cr.failedDownload;
      rw.rewritten += cr.rewritten;
      rw.keptRemote += cr.keptRemote;
      for (const u of cr.unresolved) rw.unresolved.add(u);
      await writeFile(full, cr.text, "utf8");
      cssFilesRewritten++;
    }
    if (rw.unresolved.size > 0) {
      warnings.push(`${rw.unresolved.size} 个资源未本地化（保留远程 URL，联网时可加载）`);
    }

    log("写出产物…");
    const htmlPath = path.join(siteDir, htmlRel);
    await mkdir(path.dirname(htmlPath), { recursive: true });
    await writeFile(htmlPath, rw.text, "utf8");
    // 附加信息（下一步做路径重写时要用）
    await writeFile(
      path.join(dir, "archive.meta.json"),
      JSON.stringify(
        {
          sourceUrl: checked.href,
          finalUrl,
          title,
          httpStatus,
          capturedAt: new Date().toISOString(),
          htmlBytes: Buffer.byteLength(outer, "utf8"),
          cssLinks,
          inlineStyleCount: inlineStyles.length,
          htmlRel,
          siteRoot: "site",
          assets: assets.map((a) => ({ url: a.url, kind: a.kind, status: a.status, localPath: a.localPath, error: a.error })),
          warnings,
          rewrite: { htmlRewritten: rw.rewritten, htmlKeptRemote: rw.keptRemote, cssFilesRewritten, totalRefs, failedDownload, anchors: anchorRw.total, anchorsLocalized: anchorRw.localized, anchorsToOrigin: anchorRw.toOrigin },
          note: "outerHTML（渲染后）+ 资源按原站目录结构镜像到 site/ + 引用相对化",
        },
        null,
        2,
      ),
      "utf8",
    );

    log(`完成：${path.basename(htmlPath)}（${(Buffer.byteLength(outer) / 1024).toFixed(0)}KB）`);

    return {
      jobId,
      dir,
      htmlPath,
      cssCount: cssRewriteList.length,
      inlineStyleCount: inlineStyles.length,
      assets,
      meta: { url: checked.href, finalUrl, title, httpStatus, htmlBytes: Buffer.byteLength(outer, "utf8") },
      rewrite: { htmlRewritten: rw.rewritten, htmlKeptRemote: rw.keptRemote, cssFilesRewritten, totalRefs, failedDownload, anchors: anchorRw.total, anchorsLocalized: anchorRw.localized, anchorsToOrigin: anchorRw.toOrigin },
      siteDir,
      htmlRel,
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
