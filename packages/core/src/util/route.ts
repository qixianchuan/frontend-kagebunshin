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
 * 路由 → 输出文件相对路径。
 *
 * 规则（对齐静态站的目录惯例，也对应织梦的「栏目目录」）：
 *   /                → index.html
 *   /about           → about.html               无尾斜杠 = 一个页面
 *   /about/          → about/index.html         有尾斜杠 = 目录首页
 *   /zh-CN/          → zh-CN/index.html         多语言首页不会互相覆盖
 *   /news/list       → list.html                多段无尾斜杠，取末段（同织梦「文档命名」）
 *   /news/list/      → list/index.html
 *
 * 想改成人读的命名（aboutus.html 这种），用 rules 精确覆盖：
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

  // 尾斜杠 = 目录首页，产 <dir>/index.html，避免多语言/多栏目互相覆盖
  const isDir = route.endsWith("/");
  const segs = route.replace(/\/+$/, "").split("/").filter(Boolean);
  const last = segs[segs.length - 1] ?? "page";

  if (isDir) {
    const dir = sanitizeName(last);
    return dir ? `${dir}/index.html` : "index.html";
  }

  if (/\.html?$/i.test(last)) return sanitizeName(last);
  return `${sanitizeName(last)}.html`;
}

/** 产物在 out/ 下的目录深度，用于算 ./ 与 ../ 前缀 */
export function depthOf(fileName: string): number {
  const segs = fileName.split("/").filter(Boolean);
  return Math.max(0, segs.length - 1);
}