/**
 * 最近任务列表的失败信息摘要（纯函数，供浏览器与单测共用）。
 *
 * 为什么需要：实测里失败任务在列表上只有一个「失败」标签，用户点进去才知道原因；
 * 若是可重试阶段失败，列表也无法提示「进去就能重跑」。这里只做展示摘要，
 * 不改任何状态，也不决定是否重试（那是服务端 failureFor 的职责）。
 *
 * 本文件是 .mjs（无类型语法），可直接被浏览器和 vitest 同时加载。
 */

const REASON_MAX = 60;

/** 压缩空白并截断，避免长报错把列表行撑高。 */
export function shortReason(reason) {
  const flat = String(reason ?? "").replace(/\s+/g, " ").trim();
  return flat.length > REASON_MAX ? `${flat.slice(0, REASON_MAX - 1)}…` : flat;
}

/**
 * @param {{status?: string, failure?: {code?: string, reason?: string}}} job
 * @returns {{label: string, reason: string, retryable: boolean}}
 */
export function summarizeRecent(job) {
  const status = job && job.status;
  const failed = status === "FAILED";
  const label = status === "S4" ? "已完成" : failed ? "失败" : (status ?? "");
  if (!failed) return { label, reason: "", retryable: false };
  const failure = job.failure ?? {};
  const code = failure.code ?? "";
  const reason = failure.reason ? shortReason(failure.reason) : "";
  // 与 app.js 中「重试」按钮同一判据：CAPTURE_FAILED 先回输入页改地址。
  return { label, reason, retryable: code !== "" && !code.startsWith("CAPTURE_FAILED") };
}
