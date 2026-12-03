/**
 * 从产物目录推断入口文件名。
 *
 * ## 为什么需要（R63）
 *
 * `build` 产物按**路由**命名，不是固定 `index.html`：
 *   `/`          → index.html
 *   `/zh-CN/`    → zh-CN/index.html
 *   `/guide/x`   → quick-start.html（按末段命名）
 *
 * 但 `kage diff` 原来把重建侧入口硬编码成 `"index.html"` —— 于是
 * `kage diff <archive> <build>` 在非根路由的站上**必然报「重建入口不存在」**，
 * 用户得自己翻 manifest 再手敲 `--rebuilt-entry`。实测踩到（element-plus）。
 *
 * 权威来源是产物自带的 `kage.manifest.json` 的 `file` 字段。只有老产物没有 manifest
 * 时才回落到 `index.html`（并允许调用方覆盖）。
 */
export function pickEntryFile(manifestJson: string | null | undefined, fallback = "index.html"): string {
  if (!manifestJson) return fallback;
  try {
    const m = JSON.parse(manifestJson) as { file?: unknown };
    return typeof m.file === "string" && m.file.trim() !== "" ? m.file : fallback;
  } catch {
    // manifest 损坏/非 JSON：回落而不是抛错 —— 入口猜错最多报「入口不存在」，
    // 抛 JSON 解析错反而让人以为是 diff 本身坏了。
    return fallback;
  }
}
