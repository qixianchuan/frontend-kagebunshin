/**
 * 素材下载失败分类（纯函数）。
 *
 * 为什么需要分类：`capture.json` 里所有失败只有一个 `status: "fail"` + `error` 字符串，
 * 但两类失败的性质完全相反：
 *
 * - **external**：源站自己返回 404/403（如 apple 的 `appleicons_ultralight.woff`，
 *   CDN 上本来就没有这些 legacy 字体）。**这不是我们的缺陷，重试也不会好**，
 *   不应该让它参与质量门禁，否则门禁永远红着、被当成噪音。
 * - **transient**：我方下载超时 / 连接重置 / DNS 抖动
 *   （实测 vuejs-inner 的 `inter-italic-latin.woff2` 报
 *   "The operation was aborted due to timeout"）。**这是我们自己的问题**，
 *   重试一次大概率成功；持续出现说明下载层在退化，必须告警。
 * - **policy**：被 SSRF 防护拒绝（本地地址、非 http 协议等）。这是我们主动拒绝，
 *   不是缺陷，但要在报告里可见，避免"悄悄少下载了东西"。
 *
 * 分类只依赖错误字符串（`fetchOne` 的 `error` 字段），不依赖网络状态，
 * 因此可单测、可复现。
 */

export type AssetFailKind = "external" | "transient" | "policy" | "unknown";

/** 4xx（除 408/429）是源站的确定性拒绝，重试无意义 */
const EXTERNAL_RE = /^HTTP 4(?!08|29)\d\d\b/;
/** 5xx 是源站临时故障，可重试 */
const SERVER_5XX_RE = /^HTTP 5\d\d\b/;
/** 408 请求超时 / 429 限流：源站临时状态，可重试 */
const RETRYABLE_4XX_RE = /^HTTP (408|429)\b/;
/** 我方网络层问题：超时、连接被重置、DNS、socket */
const TRANSIENT_RE =
  /timeout|timed out|abort|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|fetch failed|getaddrinfo|network/i;
/** SSRF / 协议白名单拦截（我们主动拒绝，文案见 util/urlguard.ts） */
const POLICY_RE = /已拒绝|不支持的协议|URL 不合法|SSRF|白名单/i;

export function classifyAssetError(error?: string | null): AssetFailKind {
  const e = (error ?? "").trim();
  if (e === "") return "unknown";
  if (POLICY_RE.test(e)) return "policy";
  if (EXTERNAL_RE.test(e)) return "external";
  if (SERVER_5XX_RE.test(e) || RETRYABLE_4XX_RE.test(e)) return "transient";
  if (TRANSIENT_RE.test(e)) return "transient";
  return "unknown";
}

/** 是否值得重试（只有瞬时故障值得；外部 404/策略拒绝重试是浪费） */
export function isRetryableAssetError(error?: string | null): boolean {
  const kind = classifyAssetError(error);
  return kind === "transient";
}

/** 素材失败统计（e2e / 报告用） */
export interface AssetFailStats {
  total: number;
  failed: number;
  external: number;
  /** 我方瞬时失败 + 未分类（保守：未分类按我方问题算） */
  ours: number;
  policy: number;
}

export function summarizeAssetFails(
  assets: Array<{ status?: string; error?: string | null }>,
): AssetFailStats {
  const failed = assets.filter((a) => a.status === "fail");
  let external = 0;
  let transient = 0;
  let unknown = 0;
  let policy = 0;
  for (const a of failed) {
    switch (classifyAssetError(a.error)) {
      case "external":
        external++;
        break;
      case "policy":
        policy++;
        break;
      case "transient":
        transient++;
        break;
      default:
        unknown++;
    }
  }
  return {
    total: assets.length,
    failed: failed.length,
    external,
    // 未分类按「我方」算：宁可多看一眼，也不要把不明原因当成外部问题放过
    ours: transient + unknown,
    policy,
  };
}
