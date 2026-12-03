/**
 * 「这个页面是不是一个错误页」的统一判定与告警文案。
 *
 * ## 为什么要抽成共享判定（R58）
 *
 * `capture`（几何重建）与 `archive`（扒源码）**两条路线都会遇到 HTTP 4xx/5xx**，
 * 而它们原来的处理完全不一致：
 *
 * - `capture`：把 `http-error` 记进 `risks`，CLI 会打出「⚠ 这是错误页，分身没有意义」
 * - `archive`：只把 `httpStatus` 存进 meta，**一句告警都没有**
 *
 * 实测（R58）：`kage archive https://cn.vuejs.org/this-page-does-not-exist-12345`
 * → 成功归档了 **71KB 的 404 页面**，3 条 warning 里一个字没提「这是错误页」。
 * 用户拿到一个 404 的克隆，还以为任务成功了。
 *
 * 同一个判据两处实现必然漂移（本项目在 `autoScroll`、`MIME` 上各踩过一次），
 * 所以收敛到这里。
 */

/** 页面级 HTTP 状态是否属于「这大概率不是一个有效页面」 */
export function isErrorStatus(status: number | null | undefined): boolean {
  if (status === null || status === undefined) return false;
  // 4xx：请求的页面不存在/被拒（401/403/404/410…）
  // 5xx：服务端故障，拿到的多半是错误页而不是目标内容
  return status >= 400;
}

/** 人类可读的短判定（写进告警标题） */
export function errorStatusLabel(status: number | null | undefined): string {
  if (!isErrorStatus(status)) return "";
  const s = status as number;
  if (s === 404) return "页面不存在";
  if (s === 403) return "访问被拒绝";
  if (s === 401) return "需要登录";
  if (s === 410) return "页面已移除";
  if (s >= 500) return "服务端错误";
  return s >= 500 ? "服务端错误" : "请求失败";
}

/**
 * 生成一句完整的、可直接展示给用户的告警文案。
 * 返回 null 表示「不是错误页，无需告警」。
 */
export function errorStatusWarning(
  status: number | null | undefined,
  opts: { tool: "capture" | "archive"; finalUrl?: string },
): string | null {
  if (!isErrorStatus(status)) return null;
  const label = errorStatusLabel(status);
  const what = opts.tool === "archive" ? "归档的源稿" : "采集到的页面";
  const tail =
    opts.tool === "archive"
      ? "；若这是拼错的地址，请换一个正确的 URL"
      : "；分身内容不是你想要的那个页面";
  const at = opts.finalUrl ? `（${opts.finalUrl}）` : "";
  return `${what}是错误页：HTTP ${status} ${label}${at}${tail}`;
}
