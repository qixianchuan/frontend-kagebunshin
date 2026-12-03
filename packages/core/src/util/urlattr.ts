/**
 * 写进产物 HTML 的 URL 属性（href / src）的协议白名单。
 *
 * ## 为什么必须做（R44 实测）
 *
 * `node.href` / `node.src` 直接来自采集到的 DOM，属于**不可信输入**。转义只能
 * 防住属性截断（`"` → `&quot;`），防不住协议本身带执行语义：
 *
 *   产物里真实出现过：href="javascript:alert(1)"  href="JaVaScRiPt:alert(2)"
 *                    href=" javascript:alert(3)"  href="data:text/html,<script>…"
 *
 * 用户打开克隆页点一下链接，就等于在本地执行原站注入的脚本 —— 而这份产物是
 * 「拿去做自有项目」的，等于把后门带进了用户自己的站点。
 *
 * ## 归一化是重点
 *
 * 浏览器解析 URL 时会**丢弃前导空白与控制字符**，所以 `" javascript:..."` 会被当作
 * `javascript:...` 执行。只写 `startsWith("javascript:")` 会被这一招绕过（实测可行）。
 * 这里先做同样的归一化，再判断协议。
 *
 * 注意区分：这里不管 SSRF。产物里的 URL 是**用户在浏览器打开时**才请求的，
 * Node 侧不主动拉取，所以内网地址不在本函数职责内（见 transpile 里 iframe 的注释）。
 */

/** 允许出现在 <a href> 的协议（相对路径另行放行） */
const LINK_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

/** 归一化：去掉前导空白/控制字符 + 去掉所有控制字符，与浏览器 URL 解析一致 */
function normalize(raw: string): string {
  // eslint-disable-next-line no-control-regex -- 要处理的正是控制字符
  return raw.replace(/^[\u0000-\u0020]+/, "").replace(/[\u0000-\u001f\u007f]/g, "");
}

/** 取出协议（含冒号，小写）；没有协议返回 null */
function schemeOf(v: string): string | null {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(v);
  return m ? `${m[1]!.toLowerCase()}:` : null;
}

/** 是否为「相对引用」：以 / # ? 开头，或不带协议的普通路径 */
function isRelative(v: string): boolean {
  if (v === "") return false;
  if (/^[/#?]/.test(v)) return true;
  return schemeOf(v) === null;
}

/**
 * `<a href>` 是否可安全写入产物。
 *
 * 允许：http/https/mailto/tel + 相对路径/锚点/协议相对（`//host`）。
 * 拒绝：javascript / vbscript / data / file 及一切未知协议。
 */
export function isSafeLinkHref(raw: string): boolean {
  const v = normalize(raw);
  if (v === "") return false;
  const s = schemeOf(v);
  if (s === null) return isRelative(v);
  return LINK_SCHEMES.has(s);
}

/**
 * `<img src>` / `<iframe src>` 是否可安全写入产物。
 *
 * - `img`：额外允许 `data:image/…`（内联图是采集的正常产物）
 * - `iframe`：不允许任何 `data:`
 */
export function isSafeResourceSrc(raw: string, kind: "img" | "iframe" = "img"): boolean {
  const v = normalize(raw);
  if (v === "") return false;
  const s = schemeOf(v);
  if (s === null) return isRelative(v);
  if (s === "http:" || s === "https:") return true;
  if (s === "data:") return kind === "img" && /^data:image\//i.test(v);
  return false;
}
