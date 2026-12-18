/**
 * 第 130 轮：多页查询参数规范化纯函数（供 archive BFS / 页面别名 / 导航重写共用）。
 *
 * 仅在 `--keep-query` 模式下参与页面身份与导航本地化：
 * - 参数按名排序（同名参数保持原相对顺序）；
 * - `ignoreQueryParams` 可丢弃指定参数名（精确名或末尾 `*` 前缀通配，如 `utm_*`）；
 * - 抓取仍使用首次遇到的原 URL，规范化只影响去重 key 与页面别名查找。
 */

/** 校验并标准化忽略参数模式列表（去空白/去重/上限 50 条，每条 ≤100 字符；仅允许末尾 `*` 通配） */
export function normalizeQueryParamPatterns(input: readonly string[] | undefined): string[] {
  if (!input) return [];
  const out: string[] = [];
  for (const raw of input) {
    const p = String(raw).trim();
    if (!p) continue;
    if (p.length > 100) throw new Error(`query 忽略参数模式过长（>100 字符）：${p.slice(0, 24)}…`);
    const star = p.indexOf("*");
    if (star >= 0 && (star !== p.length - 1 || p === "*")) {
      throw new Error(`query 忽略参数模式只支持末尾通配（如 utm_*），不能是单独 *：${p}`);
    }
    if (!out.includes(p)) out.push(p);
  }
  if (out.length > 50) throw new Error(`query 忽略参数模式最多 50 条（收到 ${out.length} 条）`);
  return out;
}

/** 参数名是否命中忽略模式（精确名或末尾 `*` 前缀） */
export function isIgnoredQueryParam(name: string, patterns: readonly string[]): boolean {
  for (const p of patterns) {
    if (p.endsWith("*")) {
      if (name.startsWith(p.slice(0, -1))) return true;
    } else if (name === p) {
      return true;
    }
  }
  return false;
}

/**
 * 规范化 query 字符串：
 * - 丢弃命中 ignoreParams 的参数；
 * - 其余按参数名升序排序（同键稳定保持原顺序）；
 * - 返回 `?a=1&b=2` 形式；无参数返回空串。
 */
export function normalizeQuerySearch(search: string, ignoreParams: readonly string[] = []): string {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  if (!raw) return "";
  const params = new URLSearchParams(raw);
  const kept: Array<[string, string]> = [];
  for (const [name, value] of params) {
    if (!isIgnoredQueryParam(name, ignoreParams)) kept.push([name, value]);
  }
  if (kept.length === 0) return "";
  kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out = new URLSearchParams();
  for (const [name, value] of kept) out.append(name, value);
  const s = out.toString();
  return s ? `?${s}` : "";
}

/** 把绝对 URL 的 query 规范化（移除 hash）；非法 URL 返回 null */
export function canonicalUrlWithNormalizedQuery(absUrl: string, ignoreParams: readonly string[] = []): string | null {
  try {
    const u = new URL(absUrl);
    u.hash = "";
    u.search = normalizeQuerySearch(u.search, ignoreParams);
    return u.href;
  } catch {
    return null;
  }
}

/**
 * 页面身份键（第 132 轮）：多页 BFS 去重与 sitemap 候选去重共用同一套规则。
 * - keepQuery=false：只按 origin+pathname（默认忽略 query，保留旧行为）
 * - keepQuery=true：origin+pathname+规范化 query（按名排序、丢弃 ignoreParams；空 query 为空串）
 */
export function pageIdentityKey(u: URL, keepQuery: boolean, ignoreParams: readonly string[] = []): string {
  return keepQuery
    ? `${u.origin}${u.pathname}${normalizeQuerySearch(u.search, ignoreParams)}`
    : `${u.origin}${u.pathname}`;
}
