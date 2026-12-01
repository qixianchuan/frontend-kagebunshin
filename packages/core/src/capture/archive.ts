import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkCaptureUrl } from "../util/url";
import { checkAssetUrl } from "../util/urlguard";
import { iterCssUrls } from "../util/cssurl";
import { shortHash, makeJobId } from "../util/hash";
import { buildAssetMap, rewriteHtmlRefs, rewriteCssDir } from "./rewrite";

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
 * - **不改写 HTML 里的引用路径**（第一版先保证「扒到、存下来」，路径重写留到下一步）
 *   —— 这一步是「先学会扒」，不是「一步做到完美」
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
  /** 引用路径重写统计 */
  rewrite: { htmlRewritten: number; htmlKeptRemote: number; cssFilesRewritten: number };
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
async function autoScroll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const step = Math.max(window.innerHeight * 0.9, 400);
    const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
    for (let y = 0; y < height; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 80));
    }
    window.scrollTo(0, height);
    await new Promise((r) => setTimeout(r, 250));
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 150));
  });
}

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
          const u = abs((part.trim().split(/\s+/)[0]) || null);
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

/** 单个资源下载（带 SSRF 防护、超时、失败降级） */
async function fetchOne(
  url: string,
  referer: string,
  ua: string,
  timeoutMs = 15000,
): Promise<{ ok: boolean; buf?: Buffer; contentType?: string; error?: string }> {
  const guard = checkAssetUrl(url);
  if (!guard.ok) return { ok: false, error: guard.reason ?? "目标地址被拒绝" };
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

export async function archive(options: ArchiveOptions): Promise<ArchiveResult> {
  const checked = checkCaptureUrl(options.url);
  if (!checked.ok) throw new Error(checked.reason ?? "URL 校验失败");

  const log = options.onProgress ?? (() => {});
  const jobId = makeJobId(checked.href);
  const dir = path.join(options.outRoot ?? "jobs", jobId);
  const assetsDir = path.join(dir, "assets");
  const cssDir = path.join(dir, "css");
  await mkdir(assetsDir, { recursive: true });
  await mkdir(cssDir, { recursive: true });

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
    const page = await context.newPage();

    log(`打开 ${checked.href} …`);
    const resp = await page.goto(checked.href, { waitUntil: "domcontentloaded", timeout: 45000 });
    // 等待网络尽量空闲（SPA 资源），但设上限，不让慢站卡死
    await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {
      warnings.push("networkidle 等待超时（SPA 懒加载常见），按 domcontentloaded 继续");
    });
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await autoScroll(page);
    await page.waitForTimeout(settleMs);

    const finalUrl = page.url();
    const title = await page.title().catch(() => "");
    const httpStatus = resp?.status();

    log("扒取渲染后 DOM…");
    // 关键：outerHTML（含 doctype 单补齐）就是「浏览器看到的源码」
    const OUTER_SCRIPT = `(() => {
      const dt = document.doctype;
      let dtStr = "<!DOCTYPE html>\\n";
      if (dt) dtStr = "<!DOCTYPE " + dt.name + (dt.publicId ? ' PUBLIC "' + dt.publicId + '"' : "") + (dt.systemId ? ' "' + dt.systemId + '"' : "") + ">\\n";
      return dtStr + document.documentElement.outerHTML;
    })()`;
    const outer = (await page.evaluate(OUTER_SCRIPT)) as string;

    log("收集资源引用…");
    const { tasks, cssLinks, inlineStyles } = await collectResources(page);

    // ---- external CSS 原文 + 其内部资源引用 ----
    const cssRewriteList: string[] = []; // 只记日志用
    const cssExtraRefs: string[] = [];
    const cssOriginMap: Record<string, string> = {}; // 本地文件名 -> 原站 URL（重写 url() 时要用）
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
        cssRewriteList.push(href);
        cssExtraRefs.push(...cssResourceRefs(text, href));
        // 存成 css/<hash>.css，并在清单里记下原名
        const name = `${shortHash(href, 10)}.css`;
        cssOriginMap[name] = href;
        await writeFile(path.join(cssDir, name), text, "utf8");
      } catch (e) {
        clearTimeout(timer);
        warnings.push(`CSS 抓取异常（${href}）：${e instanceof Error ? e.message.slice(0, 80) : ""}`);
      }
    }

    // inline <style> 里的 url() 也要下
    for (const styleText of inlineStyles) {
      cssExtraRefs.push(...cssResourceRefs(styleText, finalUrl));
    }

    // ---- 资源下载（HTML 引用 + CSS 引用，去重） ----
    const all = new Map<string, string>(); // url -> kind
    for (const t of tasks) all.set(t.url, t.kind);
    for (const u of cssExtraRefs) if (!all.has(u)) all.set(u, "css-ref");
    const allTasks = [...all.entries()].map(([url, kind]) => ({ url, kind }));

    log(`下载资源 ${allTasks.length} 个（上限 ${assetLimit}）…`);
    const assets: ArchiveResult["assets"] = [];
    let done = 0;
    // 简单并发池
    const concurrency = 5;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = cursor++;
        if (i >= allTasks.length) return;
        const t = allTasks[i]!;
        if (i >= assetLimit) {
          assets.push({ url: t.url, kind: t.kind, status: "skipped", error: "超过资源上限" });
          continue;
        }
        const r = await fetchOne(t.url, finalUrl, ua);
        if (r.ok && r.buf) {
          const ext = extFromUrl(t.url, r.contentType);
          const name = `${shortHash(t.url, 10)}${ext}`;
          // 真正写盘 —— 只 fetch 一次、只存一次（第一版曾漏写盘，见 docs/26 §坑）
          await writeFile(path.join(assetsDir, name), r.buf);
          assets.push({ url: t.url, kind: t.kind, status: "ok", localPath: `assets/${name}`, bytes: r.buf.length });
        } else {
          assets.push({ url: t.url, kind: t.kind, status: "fail", error: r.error });
        }
        done++;
        if (done % 20 === 0) log(`  已处理 ${done}/${allTasks.length}`);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    log("重写引用路径（原站绝对路径 → 本地相对路径）…");
    const assetMap = buildAssetMap(assets);
    const rw = rewriteHtmlRefs(outer, finalUrl, assetMap);
    const cssRw = await rewriteCssDir(cssDir, cssOriginMap, assetMap);
    if (rw.unresolved.size > 0) {
      warnings.push(`${rw.unresolved.size} 个资源未本地化（保留远程 URL，联网时可加载）`);
    }

    log("写出产物…");
    const htmlPath = path.join(dir, "source.html");
    await writeFile(htmlPath, rw.html, "utf8");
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
          assets: assets.map((a) => ({ url: a.url, kind: a.kind, status: a.status, localPath: a.localPath, error: a.error })),
          warnings,
          rewrite: { htmlRewritten: rw.rewritten, htmlKeptRemote: rw.keptRemote, cssFilesRewritten: cssRw.files },
          note: "outerHTML（渲染后）+ 资源本地化 + 引用路径重写",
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
      rewrite: { htmlRewritten: rw.rewritten, htmlKeptRemote: rw.keptRemote, cssFilesRewritten: cssRw.files },
      warnings,
    };
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

function extFromUrl(url: string, contentType?: string): string {
  try {
    const p = new URL(url).pathname;
    const m = p.match(/\.([a-z0-9]{2,5})$/i);
    if (m) return `.${m[1]!.toLowerCase()}`;
  } catch {
    /* ignore */
  }
  if (contentType) {
    if (contentType.includes("css")) return ".css";
    if (contentType.includes("javascript")) return ".js";
    if (contentType.includes("woff2")) return ".woff2";
    if (contentType.includes("woff")) return ".woff";
    if (contentType.includes("png")) return ".png";
    if (contentType.includes("jpeg") || contentType.includes("jpg")) return ".jpg";
    if (contentType.includes("svg")) return ".svg";
    if (contentType.includes("gif")) return ".gif";
    if (contentType.includes("webp")) return ".webp";
  }
  return ".bin";
}
