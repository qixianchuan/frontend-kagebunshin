/**
 * 采集目标 URL 的准入校验。
 *
 * 为什么必须有：`file://` 能把本机任意文件的**内容**完整采进 capture.json。
 * 实测 `kage capture file:///D:/.../secret.html` 成功，产物里带着文件正文。
 * 一旦接上 Web 界面（用户贴 URL），这就是任意本地文件读取漏洞。
 *
 * `ftp://` / `javascript:` 目前靠 Chromium 自身拦截，但那是「碰巧拦住」，
 * 不是我们的约束——换个浏览器实现或改个 launch 参数就可能失守。
 */

/** 允许采集的协议。只放 http/https：这两个是公网资源的正常入口。 */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

export interface UrlCheckResult {
  ok: boolean;
  /** 归一化后的 href（仅在 ok 时可信） */
  href: string;
  /** 被拒的原因，可直接展示给用户 */
  reason?: string;
}

/**
 * 校验并归一化采集目标。
 *
 * 支持两种输入：
 * - 带协议的 http/https URL（标准用法）；
 * - 不带协议的裸域名（如 `www.baidu.com`、`example.com/path`），默认补 `https://`。
 *   仅当主机部分形似域名/localhost/IP 时才补全，避免把 `not-a-url` 这类非法输入误判为域名。
 *
 * 不抛异常、返回结果对象：调用方可能是 CLI（要打印友好提示）也可能是库
 * （要向上抛），这里不预设错误处理策略。
 */
export function checkCaptureUrl(input: string): UrlCheckResult {
  const raw = input?.trim() ?? "";
  if (!raw) {
    return { ok: false, href: "", reason: "URL 为空" };
  }

  const candidate = looksLikeBareHost(raw) ? `https://${raw}` : raw;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return {
      ok: false,
      href: "",
      reason: `URL 不合法：${input}（需要带协议，例如 https://example.com；也支持直接输入 www.baidu.com）`,
    };
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    // file:// 单独给一句解释，否则用户会以为是自己拼错了
    const extra =
      url.protocol === "file:"
        ? "。file:// 会读取本机文件内容，出于安全考虑已禁用"
        : "";
    return {
      ok: false,
      href: url.href,
      reason: `只支持 http / https，收到 ${url.protocol}${extra}`,
    };
  }

  return { ok: true, href: url.href };
}

/**
 * 判断输入是否像「不带协议的站点地址」：必须带点号域名 / localhost / IPv4（可带端口与路径），
 * 且不能已经带 `scheme:`。用于 `www.baidu.com` 这类用户直觉输入补全 https://。
 */
function looksLikeBareHost(input: string): boolean {
  if (/\s/.test(input)) return false;
  // 已带 `scheme://` 或常见无斜杠协议（file:/javascript:/mailto: 等）一律不补，交给协议白名单处理
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return false;
  if (/^(javascript|data|file|mailto|tel|blob|about|chrome|ftp|ws|wss):/i.test(input)) return false;
  const hostPart = input.split(/[/?#]/, 1)[0] ?? "";
  return /^(localhost|\d{1,3}(?:\.\d{1,3}){3}|[^./?#\s]+\.[^/?#\s]+)(?::\d+)?$/i.test(hostPart);
}
