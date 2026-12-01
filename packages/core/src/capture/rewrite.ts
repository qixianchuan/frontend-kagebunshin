import path from "node:path";
import { rewriteCssUrls } from "../util/cssurl";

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
  // 目录穿越防护 + 去掉空段/./..
  const parts = p.split("/").filter((x) => x && x !== "." && x !== "..");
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
  rewritten: number;
  keptRemote: number;
  unresolved: Set<string>;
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
): RewriteOut {
  let rewritten = 0;
  let keptRemote = 0;
  const unresolved = new Set<string>();

  const make = (raw: string): string | null => {
    const abs = toAbsolute(raw, docUrl);
    if (!abs) return null;
    const target = lookup(abs, map);
    if (target) {
      rewritten++;
      return relFrom(docLocalRel, target);
    }
    keptRemote++;
    unresolved.add(abs);
    return /^https?:/i.test(raw.trim()) ? raw.trim() : abs;
  };

  let out = html;
  out = out.replace(/(\s)(src|poster)="([^"]*)"/gi, (full, sp, attr: string, val: string) => {
    const got = make(val);
    return got === null ? full : `${sp}${attr}="${got}"`;
  });
  out = out.replace(/(<link\b[^>]*?)(\s)(href)="([^"]*)"/gi, (full, pre, sp, attr, val: string) => {
    if (!/rel\s*=\s*["']?[^"'>]*(stylesheet|preload|prefetch|icon|apple-touch|manifest)/i.test(full)) return full;
    const got = make(val);
    return got === null ? full : `${pre}${sp}${attr}="${got}"`;
  });
  out = out.replace(/(\s)(srcset)="([^"]*)"/gi, (_full, sp, attr, val: string) => {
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
  // inline <style> 里的 url()
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open, css: string, close) => {
    const r = rewriteCssText(css, docUrl, docLocalRel, map);
    rewritten += r.rewritten;
    keptRemote += r.keptRemote;
    for (const u of r.unresolved) unresolved.add(u);
    return `${open}${r.text}${close}`;
  });

  return { text: out, rewritten, keptRemote, unresolved };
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
): RewriteOut {
  let rewritten = 0;
  let keptRemote = 0;
  const unresolved = new Set<string>();

  const make = (raw: string): string | null => {
    const abs = toAbsolute(raw, cssUrl);
    if (!abs) return null;
    const target = lookup(abs, map);
    if (target) {
      rewritten++;
      return relFrom(cssLocalRel, target);
    }
    keptRemote++;
    unresolved.add(abs);
    return /^https?:/i.test(raw.trim()) ? raw.trim() : abs;
  };

  const { value } = rewriteCssUrls(css, (raw) => make(raw));

  const out = value.replace(/@import\s+(?:url\(\s*)?(['"]?)([^'")]+)\1\s*\)?/gi, (full, q: string, u: string) => {
    const got = make(u);
    if (got === null) return full;
    return `@import ${q || '"'}${got}${q || '"'}`;
  });

  return { text: out, rewritten, keptRemote, unresolved };
}
