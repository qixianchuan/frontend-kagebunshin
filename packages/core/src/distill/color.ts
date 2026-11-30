/**
 * 颜色科学工具：sRGB → OKLCH、ΔE 感知距离、色阶生成。
 *
 * 为什么不用 RGB 距离聚类：RGB 欧氏距离与人眼感知严重不符。
 * `rgb(0,0,0)` 与 `rgb(40,40,40)` 的 RGB 距离是 69，`rgb(200,200,0)` 与
 * `rgb(200,240,0)` 只有 40，但前者肉眼几乎难分、后者一眼能看出。
 * OKLab 是为此设计的感知均匀空间，ΔE 在其中近似人眼的「刚好能分辨」。
 *
 * 所有函数纯函数，无 IO，可独立单测。
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
  /** 0~1，独立于 r/g/b 记，因为 `rgba(0,0,0,0)` 与 `rgb(0,0,0)` 视觉完全不同 */
  a: number;
}

export interface Oklch {
  /** 亮度 0~1 */
  l: number;
  /** 彩度 0~0.4 左右 */
  c: number;
  /** 色相角度 0~360 */
  h: number;
}

/** 解析 `rgb(r, g, b)` / `rgba(r, g, b, a)`；其他格式返回 null（不猜） */
export function parseColor(value: string): Rgb | null {
  const m = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/.exec(
    value.trim(),
  );
  if (!m) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  // 缺省 alpha 为 1；显式写了才按值取（`rgba(0,0,0,0)` 的 a=0 必须保留）
  const a = m[4] === undefined ? 1 : Number(m[4]);
  if ([r, g, b, a].some((n) => !Number.isFinite(n))) return null;
  return { r, g, b, a };
}

/** sRGB 分量（0~255）转为线性光（0~1）。OKLab 的前置步骤 */
function toLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function fromLinear(c: number): number {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}

/**
 * sRGB → OKLCH。
 * 公式出自 Björn Ottosson 的 OKLab 定义（2020），是目前公认感知最均匀的
 * 轻量色彩空间实现——比 CIELAB 更贴合人眼对色相的非线性感知。
 */
export function rgbToOklch(rgb: Rgb): Oklch {
  const r = toLinear(rgb.r);
  const g = toLinear(rgb.g);
  const b = toLinear(rgb.b);

  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const c = Math.sqrt(A * A + B * B);
  let h = (Math.atan2(B, A) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

/** OKLCH → sRGB（生成色阶时需要回到 sRGB 输出 hex） */
export function oklchToRgb(color: Oklch): Rgb {
  const hRad = (color.h * Math.PI) / 180;
  const A = color.c * Math.cos(hRad);
  const B = color.c * Math.sin(hRad);

  const l_ = color.l + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = color.l - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = color.l - 0.0894841775 * A - 1.291485548 * B;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return {
    r: fromLinear(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    // OKLCH 不含 alpha（它描述的是色相/明度/彩度），转回 sRGB 时按不透明处理。
    // 需要保 alpha 的场景（半透明遮罩）不应走色阶生成，直接沿用原始 rgba。
    a: 1,
  };
}

/**
 * 感知色差 ΔE（OKLab 空间欧氏距离）。
 *
 * 经验阈值（拿来做聚类判断）：
 * - ΔE < 0.02：肉眼几乎无法区分，应视为同一色
 * - 0.02 ~ 0.06：并排能看出差异，不同场景下可能被判为同族
 * - > 0.06：明显不同的颜色
 */
export function deltaE(a: Oklch, b: Oklch): number {
  // 转回 a/b 直角坐标再算距离——直接对 L/C/H 求差会把「色相 359° 与 1°」
  // 当成相距 358，而它们实际几乎同色。
  const toCartesian = (c: Oklch) => {
    const rad = (c.h * Math.PI) / 180;
    return [c.l, c.c * Math.cos(rad), c.c * Math.sin(rad)] as const;
  };
  const [l1, a1, b1] = toCartesian(a);
  const [l2, a2, b2] = toCartesian(b);
  return Math.sqrt((l1 - l2) ** 2 + (a1 - a2) ** 2 + (b1 - b2) ** 2);
}

/** 是否无彩色（饱和度极低）。用于区分「品牌色」与「中性灰阶」 */
export function isNeutral(color: Oklch): boolean {
  return color.c < 0.04;
}

/** 转 #rrggbb（忽略 alpha）。只用于展示，判断一律走 ΔE */
export function toHex(rgb: Rgb): string {
  const h = (n: number) => n.toString(16).padStart(2, "0");
  return `#${h(rgb.r)}${h(rgb.g)}${h(rgb.b)}`;
}

/** 相对亮度（WCAG 定义），用于判断深色/浅色底与对比度 */
export function relativeLuminance(rgb: Rgb): number {
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

/**
 * 按亮度生成色阶（50~900）。
 *
 * 保留原色相与彩度，只改亮度——这样生成的色阶「像人设计的」，
 * 而不是从 12 个原始值里硬挑。彩度会随亮度做抑制：
 * 极亮（浅底）与极暗处的纯色在视觉上会显得过饱和，实际设计系统都会压。
 */
export function generateScale(base: Oklch, steps = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]): Array<{ step: number; hex: string; oklch: Oklch }> {
  // 按 index 线性插值到 [L_LIGHT, L_DARK] 区间，而不是「以 base.l 为锚点上下推」。
  //
  // 为什么改：以 base 为锚点再 clamp 到 [0.15, 0.98] 时，base 本身的亮度若偏亮
  // （如天蓝 l≈0.72），50 与 100 两档都会被夹到 0.98，生成两个一模一样的颜色。
  // 实测 element-plus 的主色就踩到了。改成固定区间插值后，10 档亮度严格单调。
  const L_LIGHT = 0.97;
  const L_DARK = 0.18;
  return steps.map((step, i) => {
    // 50 最亮、900 最暗；500 落在区间中点附近，与常见设计系统的视觉一致
    const t = steps.length === 1 ? 0 : i / (steps.length - 1);
    const l = L_LIGHT + (L_DARK - L_LIGHT) * t;
    // 彩度：中间档最饱和，两端递减。人眼对极亮/极暗处的高饱和更敏感，
    // 实际设计系统都会压（否则浅色底上的纯色会刺眼、深色底会脏）。
    const midness = 1 - Math.abs(t - 0.45) / 0.55; // 峰值在 t=0.45
    const c = Math.max(0, base.c * Math.max(0.25, midness));
    const oklch: Oklch = { l, c, h: base.h };
    return { step, hex: toHex(oklchToRgb(oklch)), oklch };
  });
}
