/** 从 URL 得到路由，例如 https://a.com/about/ → /about/ */
export function routeOf(url: string): string {
  try {
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname);
    return p === "" ? "/" : p;
  } catch {
    return "/";
  }
}

const ILLEGAL = /[\\/:*?"<>|]/g;

function sanitizeName(name: string): string {
  return name.replace(ILLEGAL, "-").replace(/-+/g, "-").slice(0, 80);
}

/**
 * 路由 → 输出文件名。
 *
 * 规则（对齐织梦那套习惯，但更简单）：
 *   /            → index.html
 *   /about       → about.html
 *   /about/      → about.html
 *   /news/list   → list.html（取最后一段，和织梦「栏目/文档命名」一致）
 *
 * 想改成 aboutus.html 这种命名，用 rules 精确覆盖：
 *   { "/about": "aboutus.html", "/news/list": "list.html" }
 */
export function fileNameForRoute(route: string, rules?: Record<string, string>): string {
  if (rules) {
    const direct = rules[route];
    if (direct) return direct;
    const noTail = route.replace(/\/+$/, "");
    const hit = rules[noTail] ?? rules[noTail || "/"];
    if (hit) return hit;
  }

  if (route === "/" || route === "") return "index.html";

  const segs = route.replace(/\/+$/, "").split("/").filter(Boolean);
  const last = segs[segs.length - 1] ?? "page";
  // 已经是 xxx.html 就原样保留
  if (/\.html?$/i.test(last)) return sanitizeName(last);
  return `${sanitizeName(last)}.html`;
}

/** 目录形式的产物路径：/ → site/，/about → site/ 里仍平铺（MVP 不做多级目录） */
export function dirForRoute(_route: string): string {
  return "";
}
