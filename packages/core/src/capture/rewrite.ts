import { readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { rewriteCssUrls } from "../util/cssurl";

/**
 * 把源稿归档里的「原站绝对/相对引用」重写成「本地相对路径」。
 *
 * ## 为什么这一步是扒源码路线的生死线
 *
 * 扒下来的 outerHTML 里，引用长这样：
 *   <script src="/assets/app.DvdNq53D.js">          （原站绝对路径）
 *   <link href="/assets/style.css">
 *   <img src="https://cdn.example.com/x.png">
 * 原站在 https://cn.vuejs.org 下有这些资源；但产物是 `file:///.../source.html`，
 * 于是 `/assets/app.js` 被解析成 `file:///C:/assets/app.js` —— 全 404。
 *
 * 实测：不重写时，直接打开产物文字只剩 44 字（0.9%）；用 HTTP 根目录托管时 6180 字（完整）。
 * **差别全在引用路径上。**
 *
 * ## 重写规则
 *
 * 1. 绝对 URL（https://）→ 先看 assets 清单里有没有下到 → 有则换成本地相对路径
 * 2. 站内绝对路径（/assets/x）→ 用原站 origin 拼成绝对 URL → 查清单 → 换本地
 * 3. 相对路径（./x、x）→ 用「该文件所在原站 URL」做 base 拼绝对 → 查清单 → 换本地
 * 4. data: / #锚点 / javascript: → 原样保留
 * 5. 查不到本地副本 → **保留原远程 URL**（联网时还能加载，比换成死链强）
 */

export interface RewriteResult {
  htmlRewritten: number;
  htmlKeptRemote: number;
  cssFilesRewritten: number;
  unresolved: string[];
}

/** 建「原站 URL → 本地相对路径（相对产物根）」的查找表 */
export function buildAssetMap(assets: Array<{ url: string; localPath?: string; status: string }>): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of assets) {
    if (a.status === "ok" && a.localPath) m.set(a.url, a.localPath);
  }
  return m;
}

/** 把一个「可能是相对/绝对」的引用，解析成绝对 URL（resolveBase 是该引用所在文档的 URL） */
function toAbsolute(ref: string, resolveBase: string): string | null {
  const t = ref.trim();
  if (!t) return null;
  if (/^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(t)) return null; // 不处理
  try {
    return new URL(t, resolveBase).href;
  } catch {
    return null;
  }
}

/** 去掉 URL 的 hash 与查询串，用于查资产表（资产是按无 hash 的完整 URL 存的） */
function urlCandidates(abs: string): string[] {
  const out = [abs];
  try {
    const u = new URL(abs);
    u.hash = "";
    out.push(u.href);
    // 有些资源表存的是带 query 的，有些不带；两种都试
    const noQuery = new URL(abs);
    noQuery.hash = "";
    noQuery.search = "";
    if (!out.includes(noQuery.href)) out.push(noQuery.href);
  } catch {
    /* ignore */
  }
  return out;
}

/** 在资产表里找到该绝对 URL 对应的本地路径（容忍 query/hash 差异） */
function lookup(abs: string, map: Map<string, string>): string | undefined {
  for (const cand of urlCandidates(abs)) {
    const hit = map.get(cand);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * 重写 HTML 里的资源引用属性。
 *
 * 只改「会被浏览器加载」的属性（src / srcset / poster / href of link），
 * 不动 <a href>（那是导航，改成 file:// 会让外链失效，保持原样更合理）。
 */
export function rewriteHtmlRefs(
  html: string,
  docUrl: string,
  map: Map<string, string>,
): { html: string; rewritten: number; keptRemote: number; unresolved: Set<string> } {
  let rewritten = 0;
  let keptRemote = 0;
  const unresolved = new Set<string>();

  const replaceAttr = (full: string, attr: string, raw: string): string => {
    const abs = toAbsolute(raw, docUrl);
    if (!abs) return full; // data:/# 等，原样
    const local = lookup(abs, map);
    if (local) {
      rewritten++;
      return `${attr}="${local}"`;
    }
    // 没本地副本：站内相对/绝对引用（原站根路径）在 file:// 下必死 → 尽量补成绝对远程
    keptRemote++;
    unresolved.add(abs);
    const remote = /^https?:/i.test(raw.trim()) ? raw.trim() : abs;
    return `${attr}="${remote}"`;
  };

  // src="..."
  let out = html.replace(/(\s)(src)="([^"]*)"/gi, (_m, sp, attr, val) => replaceAttr(`${sp}${attr}="${val}"`, attr, val));
  // poster="..."
  out = out.replace(/(\s)(poster)="([^"]*)"/gi, (_m, sp, attr, val) => replaceAttr(`${sp}${attr}="${val}"`, attr, val));
  // <link href="...">（只改 stylesheet / preload / icon 这类资源 link，不改 canonical 等）
  out = out.replace(/(<link\b[^>]*?)(\s)(href)="([^"]*)"/gi, (full, pre, sp, attr, val) => {
    if (!/rel\s*=\s*["']?[^"'>]*(stylesheet|preload|icon|apple-touch)/i.test(full)) return full;
    const replaced = replaceAttr(`${sp}${attr}="${val}"`, attr, val);
    return `${pre}${replaced}`;
  });
  // srcset="a 1x, b 2x"
  out = out.replace(/(\s)(srcset)="([^"]*)"/gi, (_m, sp, attr, val: string) => {
    const parts = val.split(",").map((p) => {
      const seg = p.trim();
      if (!seg) return seg;
      const sp2 = seg.split(/\s+/);
      const abs = toAbsolute(sp2[0] ?? "", docUrl);
      if (!abs) return seg;
      const local = lookup(abs, map);
      if (local) {
        rewritten++;
        return [local, ...sp2.slice(1)].join(" ");
      }
      keptRemote++;
      unresolved.add(abs);
      return seg;
    });
    return `${sp}${attr}="${parts.join(", ")}"`;
  });

  return { html: out, rewritten, keptRemote, unresolved };
}

/** 重写 css 目录下所有 .css 文件里的 url()（base = 该 CSS 的原站 URL） */
export async function rewriteCssDir(
  cssDir: string,
  cssOriginMap: Record<string, string>, // 本地文件名 -> 原站 URL
  map: Map<string, string>,
): Promise<{ files: number; unresolved: Set<string> }> {
  let files = 0;
  const unresolved = new Set<string>();
  let entries: string[];
  try {
    entries = await readdir(cssDir);
  } catch {
    return { files: 0, unresolved };
  }
  for (const name of entries) {
    if (!name.endsWith(".css")) continue;
    const full = path.join(cssDir, name);
    const origin = cssOriginMap[name];
    if (!origin) continue; // 不知道原站地址，无法正确解析相对 url()
    const text = await readFile(full, "utf8");
    const { value } = rewriteCssUrls(text, (raw) => {
      const abs = toAbsolute(raw, origin);
      if (!abs) return null;
      const local = lookup(abs, map);
      if (local) return `../${local}`; // CSS 在 css/ 子目录，回退一层到产物根
      unresolved.add(abs);
      // 远程绝对 URL 原样保留；站内相对路径补成绝对远程
      return /^https?:/i.test(raw.trim()) ? raw.trim() : abs;
    });
    // @import "x.css" 也补成绝对远程（本地化的 @import 暂不处理，保持可加载）
    const importFixed = value.replace(/@import\s+(['"])([^'"]+)\1/g, (full2, q, u: string) => {
      const abs = toAbsolute(u, origin);
      if (!abs) return full2;
      const local = lookup(abs, map);
      return local ? `@import ${q}../${local}${q}` : `@import ${q}${abs}${q}`;
    });
    if (importFixed !== text) {
      await writeFile(full, importFixed, "utf8");
      files++;
    }
  }
  return { files, unresolved };
}
