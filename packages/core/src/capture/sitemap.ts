import { checkAssetUrl } from "../util/urlguard";
import { normalizeQueryParamPatterns, pageIdentityKey } from "../util/query";

/**
 * 第 121 轮：sitemap 发现（多页归档的可选补充入口）。
 *
 * 只做同源候选页发现：先读 /robots.txt 的 Sitemap 行，没有就尝试 /sitemap.xml；
 * 支持一层 sitemapindex 子 sitemap（最多 maxSitemaps 个），只保留看起来像 HTML 页面的
 * 同源 URL（排除图片/XML/PDF 等静态文件）。最终是否抓取仍由 archive 的 include/exclude、
 * maxPages、maxDepth 与去重规则决定。
 */

export interface SitemapDiscoveryOptions {
  allowLoopback?: boolean;
  userAgent?: string;
  /** 最多抓几个 sitemap 文件（含索引与子 sitemap），默认 5 */
  maxSitemaps?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** 第 132 轮：与归档多页 BFS 一致，按页面身份键对候选去重（keepQuery 时 query 规范化 + 忽略参数） */
  keepQuery?: boolean;
  ignoreQueryParams?: readonly string[];
}

export interface SitemapDiscoveryResult {
  urls: string[];
  sitemapsFetched: number;
  source: string | null;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** 解析 sitemap XML：返回页面 urls 与子 sitemap 地址（均为绝对或原始字符串，调用方再规范化） */
export function parseSitemapXml(xml: string): { urls: string[]; children: string[] } {
  const urls: string[] = [];
  const children: string[] = [];
  const isIndex = /<sitemapindex\b/i.test(xml);
  // 逐个 <url> / <sitemap> 块取 <loc>，避免同时把 index 的 loc 当页面
  const blockRe = /<(url|sitemap)\b[\s\S]*?<\/\1\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(xml))) {
    const kind = (m[1] ?? "").toLowerCase();
    const loc = /<loc>\s*([\s\S]*?)\s*<\/loc>/i.exec(m[0])?.[1] ?? "";
    const clean = loc
      .trim()
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'");
    if (!clean) continue;
    if (kind === "sitemap" || isIndex) children.push(clean);
    else urls.push(clean);
  }
  if (urls.length === 0 && children.length === 0) {
    // 容错：不规范的 sitemap（缺少闭合标签）直接抓所有 <loc>
    for (const m2 of xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)) {
      const clean = (m2[1] ?? "").trim().replace(/&amp;/gi, "&");
      if (clean) urls.push(clean);
    }
  }
  return { urls, children };
}

/** 同源 URL 是否看起来像可归档的 HTML 页面（排除静态文件与明显非页面格式） */
export function looksLikeHtmlPageUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const pathname = u.pathname;
  if (pathname === "/" || pathname.endsWith("/")) return true;
  const last = pathname.slice(pathname.lastIndexOf("/") + 1);
  if (!last) return true;
  if (/\.[a-z0-9]{1,8}$/i.test(last)) {
    return /\.(html?|shtml|php|aspx?|jsp|do)$/i.test(last);
  }
  return true;
}

async function fetchText(url: string, opts: Required<Pick<SitemapDiscoveryOptions, "allowLoopback" | "userAgent" | "timeoutMs">> & { fetchImpl: typeof fetch }): Promise<string | null> {
  const guard = checkAssetUrl(url, { allowLoopback: opts.allowLoopback });
  if (!guard.ok) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  try {
    const res = await opts.fetchImpl(url, {
      headers: { "User-Agent": opts.userAgent, Accept: "application/xml,text/xml,text/plain,*/*" },
      signal: ctrl.signal,
      redirect: "follow",
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.length > 2_000_000 ? text.slice(0, 2_000_000) : text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverSitemapUrls(origin: string, options: SitemapDiscoveryOptions = {}): Promise<SitemapDiscoveryResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const opts = {
    allowLoopback: options.allowLoopback === true,
    userAgent: options.userAgent ?? DEFAULT_UA,
    timeoutMs: options.timeoutMs ?? 5000,
    fetchImpl,
  };
  let siteOrigin = "";
  try {
    siteOrigin = new URL(origin).origin;
  } catch {
    return { urls: [], sitemapsFetched: 0, source: null };
  }
  const maxSitemaps = Math.max(1, Math.min(20, Math.floor(options.maxSitemaps ?? 5)));
  const keepQuery = options.keepQuery === true;
  const ignorePatterns = normalizeQueryParamPatterns(options.ignoreQueryParams);
  if (!keepQuery && ignorePatterns.length > 0) {
    throw new Error("ignoreQueryParams 需要 keepQuery=true 才生效（与 archive 页面身份规则一致）");
  }

  // 1) robots.txt 里的 Sitemap 行（只取同源）；没有则回退 /sitemap.xml
  const robots = await fetchText(`${siteOrigin}/robots.txt`, opts);
  const fromRobots: string[] = [];
  if (robots) {
    for (const line of robots.split(/\r?\n/)) {
      const m = /^\s*Sitemap:\s*(\S+)\s*$/i.exec(line);
      if (!m?.[1]) continue;
      try {
        const u = new URL(m[1]);
        if (u.origin === siteOrigin) fromRobots.push(u.href);
      } catch {
        /* 非法跳过 */
      }
    }
  }
  const queue: string[] = fromRobots.length > 0 ? [...new Set(fromRobots)] : [`${siteOrigin}/sitemap.xml`];
  const seenSitemaps = new Set<string>();
  const pageUrls = new Set<string>();
  const seenPageKeys = new Set<string>();
  const addPageUrl = (u: URL): void => {
    u.hash = "";
    if (!looksLikeHtmlPageUrl(u.href)) return;
    const key = keepQuery ? pageIdentityKey(u, true, ignorePatterns) : u.href;
    if (seenPageKeys.has(key)) return;
    seenPageKeys.add(key);
    pageUrls.add(u.href);
  };
  let sitemapsFetched = 0;
  let source: string | null = null;

  while (queue.length > 0 && sitemapsFetched < maxSitemaps) {
    const sm = queue.shift()!;
    if (seenSitemaps.has(sm)) continue;
    seenSitemaps.add(sm);
    const xml = await fetchText(sm, opts);
    if (xml === null) continue;
    sitemapsFetched++;
    if (!source) source = sm;
    const parsed = parseSitemapXml(xml);
    for (const child of parsed.children) {
      try {
        const u = new URL(child);
        if (u.origin !== siteOrigin) continue;
        if (!seenSitemaps.has(u.href) && queue.length + sitemapsFetched < maxSitemaps * 2) queue.push(u.href);
      } catch {
        /* skip */
      }
    }
    for (const raw of parsed.urls) {
      try {
        const u = new URL(raw);
        if (u.origin !== siteOrigin) continue;
        addPageUrl(u);
      } catch {
        /* skip */
      }
    }
  }
  // robots 指向的 sitemap 全失败时，回退尝试默认 /sitemap.xml（还没试过的话）
  if (sitemapsFetched === 0 && fromRobots.length > 0) {
    const fallback = `${siteOrigin}/sitemap.xml`;
    if (!seenSitemaps.has(fallback)) {
      const xml = await fetchText(fallback, opts);
      if (xml !== null) {
        sitemapsFetched++;
        source = fallback;
        for (const raw of parseSitemapXml(xml).urls) {
          try {
            const u = new URL(raw);
            if (u.origin === siteOrigin) addPageUrl(u);
          } catch {
            /* skip */
          }
        }
      }
    }
  }
  return { urls: [...pageUrls], sitemapsFetched, source };
}