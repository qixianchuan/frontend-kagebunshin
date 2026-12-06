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

/** 两矩形重叠面积（px²）。矩形退化或不相交时为 0。 */
export function overlapArea(a: Rect, b: Rect): number {
  const ox = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const oy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return ox * oy;
}

/**
 * 该子节点是否**因为父节点的 z-index** 而必须保持嵌套（R81）。
 *
 * ## 为什么拍平会改变绘制顺序
 *
 * 源站里子元素永远画在父元素的背景/边框之上 —— 这是树结构的天然结果，
 * 与 z-index 无关。拍平成 `#kage-root` 的兄弟之后，两者变成同一个层叠上下文里的
 * 两个定位元素，谁在上面就由 z-index 决定了。
 *
 * CSS 层叠顺序（同一上下文内，从下到上）：
 *   背景 → 负 z-index → block → float → inline → **z-index:0/auto 的定位元素（按 DOM 顺序）** → 正 z-index
 *
 * 于是「父节点 z-index 为正数、子节点 auto」在拍平后**父压子**，内容整块被盖住。
 *
 * ## 实测（people 门户首页）
 *
 * ```
 * n127 div.news-container   position:relative  z-index:9   overflow:hidden  113.4,961,280,36
 * n128 └ div.news-wrapper   position:relative  z-index:auto              113.4,961,280,36  ← 完全重合
 * n129    └ div.news-content → 跑马灯文字
 * ```
 *
 * n128 与父矩形完全相等、不越界，所以 R80 的「越界才嵌套」判据没有收它；
 * 拍平后 n127 的 z-index:9 直接盖住整条跑马灯 —— 实测该区域墨量从 262,584 降到 **0**，
 * 一条新闻标题整行消失。
 *
 * ## 判据
 *
 * 父节点 z-index 解析为**正数**且与子节点矩形有重叠 → 必须嵌套。
 * `auto` 与 `0` 不构成遮挡：它们与子节点同属「z-index:0/auto 层」，按 DOM 顺序绘制，
 * 而子节点在 DOM 里位于父之后，仍然在上 —— 拍平不改变相对顺序。
 */
export function mustNestForStacking(
  child: { rect: Rect; style?: Record<string, string> },
  parent: { rect: Rect; style?: Record<string, string> },
): boolean {
  const raw = parent.style?.["z-index"];
  if (!raw || raw === "auto") return false;
  const z = Number.parseInt(raw, 10);
  if (!Number.isFinite(z) || z <= 0) return false;
  return overlapArea(child.rect, parent.rect) > 0;
}

/**
 * 把 line-height 解析成 px。
 *
 * `normal` 按 1.2 × font-size 估 —— 浏览器实际用的是字体自带的 metrics
 * （宋体约 1.15~1.2），这里只需要判断「是否明显超出盒高」，1.2 足够。
 * 解析不出来返回 null，由调用方按「不判断」处理。
 */
export function parseLineHeightPx(
  lineHeight: string | undefined,
  fontSize: string | undefined,
): number | null {
  const fs = fontSize ? Number.parseFloat(fontSize) : Number.NaN;
  if (!lineHeight || lineHeight === "normal") {
    return Number.isFinite(fs) ? fs * 1.2 : null;
  }
  const px = /^([\d.]+)px$/.exec(lineHeight);
  if (px?.[1]) return Number.parseFloat(px[1]);
  const ratio = Number(lineHeight);
  if (Number.isFinite(ratio) && Number.isFinite(fs)) return ratio * fs;
  return null;
}

/**
 * rect 采集保留一位小数，可能比浏览器文字宽度少最多 0.05px。
 * 仅为单行 inline 文字补这个舍入预算，避免末字换行后整行重新居中。
 * 多行 inline 的 rect 是多段包围盒，不能据此当作单行处理。
 */
export function inlineTextWidthFix(node: {
  rect: Rect;
  style?: Record<string, string>;
  text?: string;
}): number {
  if (!node.text?.trim() || node.style?.display !== "inline") return 0;
  const height = node.rect[3];
  const lineHeight = parseLineHeightPx(node.style["line-height"], node.style["font-size"]);
  if (!(node.rect[2] > 0) || !(height > 0) || lineHeight === null || !(lineHeight > 0)) return 0;
  if (height >= lineHeight * 1.5) return 0;
  return 0.05;
}

/**
 * inline 文字节点的「盒高修正」（R81）。
 *
 * ## 问题
 *
 * `getBoundingClientRect()` 对 inline 元素返回**行内盒（em box）高度**，不含 leading。
 * 而 `line-height` 常明显大于它（实测 people 跑马灯：盒高 18、行高 36）。
 *
 * 直译器把 rect 高度直接当容器高度，于是产物得到 `height:18px; line-height:36px`。
 * 行盒在 18px 盒子里垂直居中 → 上下各溢出 9px → 被 `overflow:hidden` 切掉，
 * 文字只剩中间一小条甚至完全消失（实测某条标题墨量 262,584 → 0）。
 *
 * ## 修正
 *
 * 把盒子撑到行盒高度，同时把 `top` 上移一半 —— 行盒仍居中在原来的位置，
 * **视觉位置完全不变**，但盒子已经装得下整行，`overflow:hidden` 不再切字。
 *
 * 为什么不改成「不注入 overflow:hidden」：实测那样文字会溢出盒子，
 * 在绝对定位重叠的场景（轮播帧、浮层）里画到别人身上，总分反而下降
 * （97.6 → 97.3）。撑盒子是几何等价、且保留防溢出作用的做法。
 *
 * 正方向保留 R81 的 inline 系列修正；R82 增加单行 inline 的负方向修正：
 * 例如标题盒高 59、行高 56，缩高 3 并下移 1.5，恢复原始基线。
 * 负方向排除 inline-block，且用 h < 1.5 × line-height 保守筛选单行；
 * 这是高度启发式，不能保证识别所有特殊字体/多行组合。
 */
export function lineHeightBoxFix(
  node: {
    rect: Rect;
    style?: Record<string, string>;
    text?: string;
  },
  context: { inFlow?: boolean } = {},
): { extraHeight: number; topDelta: number } {
  const none = { extraHeight: 0, topDelta: 0 };
  // 进流子项由父 flex/flow 容器定位，rect 高度就是需要保留的捕获几何。
  // 此时它不属于 R81 的“绝对定位叶子 + overflow:hidden”裁字场景；撑到
  // line-height 会改变 flex item 的盒高，并让普通链接的文字基线发生偏移。
  if (context.inFlow) return none;
  const text = node.text;
  if (!text || !text.trim()) return none;
  const display = node.style?.["display"];
  if (!display || !display.startsWith("inline")) return none;
  const lh = parseLineHeightPx(node.style?.["line-height"], node.style?.["font-size"]);
  if (lh === null) return none;
  const h = node.rect[3];
  if (!(h > 0)) return none;
  const extra = lh - h;
  // 0.5px 以内视为相等，不动产物（避免无意义的舍入抖动）
  if (Math.abs(extra) <= 0.5) return none;
  // 缩盒只适用于单行 inline；inline-block 是独立盒，多行 rect 不能当单行修。
  if (extra < 0 && (display !== "inline" || h >= lh * 1.5)) return none;
  return { extraHeight: extra, topDelta: -extra / 2 };
}
