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
 * 不抛异常、返回结果对象：调用方可能是 CLI（要打印友好提示）也可能是库
 * （要向上抛），这里不预设错误处理策略。
 */
export function checkCaptureUrl(input: string): UrlCheckResult {
  if (!input || !input.trim()) {
    return { ok: false, href: "", reason: "URL 为空" };
  }

  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return {
      ok: false,
      href: "",
      reason: `URL 不合法：${input}（需要带协议，例如 https://example.com）`,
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
