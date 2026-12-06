/**
 * 「父节点裁剪 + 子节点越界」的嵌套判定。
 *
 * ## 这个判据解决什么（R80）
 *
 * `transpile` 的 `isNested()` 原本只认两条路：
 *   1. 父节点在 `layoutPlan.flex` 里，且本节点是它的 items
 *   2. 祖先已经嵌套（递归）
 *
 * 其余子节点一律拍平成 `#kage-root` 的兄弟 —— 这是 D3 基线的设计
 * （全部绝对定位，几何精确、像素等价），绝大多数情况下是对的。
 *
 * 但有一种情况它不是等价变换：**父节点有 `overflow` 裁剪，而子节点越出父盒**。
 * 拍平后父子关系消失，裁剪随之失效，越界部分会原样画出来。
 *
 * 实测（people 门户首页移动端）：
 *   `.swiper-container { overflow:hidden; 867×567 }`
 *   └─ `.swiper-wrapper { 6069px 宽, left:-434 }`    ← 越界 6069 vs 867
 *      └─ 6 个 `.swiper-slide`（靠 position:relative + left 排开）
 * 整条轮播被拍平 → 屏幕上本该被裁掉的 5 帧全画出来
 * → 首屏 234,345px 差异、首屏得分 80.3。
 *
 * 修掉之后：首屏差异 27,170px、得分 96.2，总分 95.8 → 97.6。
 *
 * ## 为什么判据只看这两个可观测事实
 *
 * 「父裁剪」与「本节点越界」都是从 computed style 与 rect 直接读到的，
 * 不猜布局模式（flex / absolute / table / float 都成立），也不需要认识具体轮播库。
 * 换成「识别 Swiper 类名」会在下一版 DOM 结构变化时静默失效。
 */

/** 判断节点的 computed style 是否裁剪溢出内容 */
export function clipsOverflow(style: Record<string, string> | undefined): boolean {
  if (!style) return false;
  const x = style["overflow-x"];
  const y = style["overflow-y"];
  return (x !== undefined && x !== "visible") || (y !== undefined && y !== "visible");
}

/** rect = [x, y, w, h] */
export type Rect = readonly [number, number, number, number];

/**
 * 子节点矩形是否越出父节点。
 *
 * `tol` 默认 1px：rect 保留 1 位小数，0.1px 级舍入不该被判成越界。
 * 实测 people 的 slide 与容器边界精确贴合，若把容差设成 0，
 * 会有大量「差 0.05px」的邻居被误判成越界，反而制造新差异。
 */
export function exceedsParentRect(child: Rect, parent: Rect, tol = 1): boolean {
  const [cx, cy, cw, ch] = child;
  const [px, py, pw, ph] = parent;
  return cx < px - tol || cy < py - tol || cx + cw > px + pw + tol || cy + ch > py + ph + tol;
}

/**
 * 该子节点是否**因为父节点裁剪**而必须保持嵌套。
 *
 * 两个条件同时成立才算：
 *   - 父节点 overflow 非 visible（真的会裁）
 *   - 子节点矩形越出父盒（真的有东西会被裁掉）
 *
 * 只有其中一个都不构成理由：父裁剪但子节点完全在内 → 拍平无害；
 * 子节点越界但父不裁 → 原站本来就让溢出生效，拍平也一致。
 */
export function mustNestForClip(
  child: { rect: Rect; style?: Record<string, string> },
  parent: { rect: Rect; style?: Record<string, string> },
  tol = 1,
): boolean {
  return clipsOverflow(parent.style) && exceedsParentRect(child.rect, parent.rect, tol);
}