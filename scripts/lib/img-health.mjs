/**
 * 「这张图算不算破图」的纯判定（供 check-output 与单测共用）。
 *
 * ## 为什么单独抽出来（R57）
 *
 * 原来的判据是 `!i.complete || i.naturalWidth === 0`，直接把「懒加载占位图」判成破图 ——
 * 那是 `<img>` 还没有 `src`（由 JS 稍后填入）的正常状态，浏览器根本不会为它发请求。
 * 实测 element-plus 站点就有这样的 img，导致产物被误判 BAD（假阳性）。
 *
 * 假阳性比漏报更伤：它让「真的破图」淹没在噪音里，几次之后没人再看这个检查。
 * 所以把它抽成纯函数并单测，锁住语义。
 *
 * @param {{ src?: string | null, complete?: boolean, naturalWidth?: number }} img
 *   `src` 取的是 **HTML 属性值**（`getAttribute("src")`），不是 `img.src` ——
 *   后者在无属性时会返回空字符串或当前页 URL，无法区分「没写」。
 * @returns {boolean} true = 真的破图（写了 src 但加载失败）
 */
export function isBrokenImage(img) {
  const attrSrc = (img && img.src) || "";
  // 没有 src 属性 = 懒加载占位，不算破图
  if (!attrSrc) return false;
  if (img.complete === false) return true;
  if (typeof img.naturalWidth === "number" && img.naturalWidth === 0) return true;
  return false;
}
