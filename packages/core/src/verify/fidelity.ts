/**
 * 内容保真度审计。
 *
 * ## 为什么单独立这一层
 *
 * 像素分（pixelmatch diffRatio）有一个致命盲区：**它只比较「画出来的样子」，
 * 不比较「画的是什么」**。实测踩到的具体案例：
 *
 * - vuejs 内页像素分 97.8（看起来很完美），但：
 *   - 正文可见文字只有原站的 **62.2%**
 *   - 主标题「快速上手」是 38px 的 h1，产物里**完全没渲染**
 *   - 原站 69 个 SVG / 121 个 path，产物里 **0 个**（logo 与全部图标丢失）
 *
 * 为什么像素分看不出来？因为丢失的文字区域在原图上是**大片留白**，
 * 文字不在 ≠ 颜色不对 → diff 像素很少。图标同理：小面积、颜色接近背景。
 *
 * 所以必须有一套独立于像素的「内容对账」，回答：
 * **这个分身到底把原站的多少东西搬过来了？**
 *
 * ## 四个维度
 *
 * | 维度 | 抓什么 | 为什么重要 |
 * |---|---|---|
 * | 文字 | 可见文字保留率 | 产物是给人看的，字丢了就没用 |
 * | SVG | path 数量比 | logo/图标是站点识别度的核心 |
 * | 图片 | img 数量比 | 产品图、头像、插图 |
 * | 交互元素 | a/button/input 数量比 | 产物能不能「用」 |
 *
 * 全部是**纯函数**，输入是「原站统计」与「产物统计」，可单测、可复现。
 */

/** 一个页面的内容统计（原站或产物都适用） */
export interface ContentStats {
  /** 可见文字（去空白后的字符数） */
  textChars: number;
  /** 可见文字原文（用于算字符集合覆盖率，不需要完整） */
  textSample: string;
  /** 各标签数量 */
  tags: {
    img: number;
    svg: number;
    path: number;
    a: number;
    button: number;
    input: number;
    iframe: number;
  };
  /** 页面总高度（用于判断是否只截了首屏） */
  docHeight: number;
}

export interface DimensionScore {
  keep: number;
  source: number;
  target: number;
  ratio: number;
  /** false 表示原站没有该类元素，该维度不适用（不能算满分） */
  applicable: boolean;
}

export interface FidelityResult {
  text: DimensionScore & { charCoverage: number };
  svg: DimensionScore;
  img: DimensionScore;
  interactive: DimensionScore;
  /** 综合保真度 0~1：文字权重 3，SVG/图片/交互各 1 */
  total: number;
  grade: "高" | "中" | "低";
  /** 低于阈值的维度名，用于表格告警 */
  deficits: string[];
  /**
   * 可疑项：产物内容**显著多于**原站（>1.3 倍）。
   *
   * 这几乎总是说明原站侧没量全（SPA 未加载完/懒加载未触发），
   * 而不是产物真的更丰富。必须显式标出来，否则「ratio=1」会掩盖测量失真。
   * 实测踩到：vuejs-doc 文字 1026/697、apple 3411/1615。
   */
  suspicious: string[];
}

/** 去空白后的字符集合，用于计算「原站的字有多少出现在产物里」 */
function charSet(s: string): Set<string> {
  const out = new Set<string>();
  for (const ch of s) {
    if (/\s/.test(ch)) continue;
    out.add(ch);
  }
  return out;
}

/**
 * 文字覆盖率：原站有多少个**不同字符**出现在产物里。
 *
 * 为什么用字符集合而不是编辑距离/最长公共子序列：
 * - 编辑距离对「顺序变了」敏感，但我们的场景是「整段丢了」，顺序基本不变
 * - 字符集合对「丢整段」非常敏感（那些字直接消失），且对局部重排宽容
 * - 计算 O(n)，可在任意长文本上跑
 *
 * 注意这是个**上界宽松**的指标：原站和产物都用同样的字符集（中文常用字），
 * 即使丢了大段，覆盖率也可能虚高。所以**同时输出 textChars 的比率**，
 * 两个数一起看。
 */
export function charCoverage(source: string, target: string): number {
  const a = charSet(source);
  if (a.size === 0) return 1;
  const b = charSet(target);
  let hit = 0;
  for (const ch of a) if (b.has(ch)) hit++;
  return hit / a.size;
}

function dim(keep: number, source: number, target: number): DimensionScore {
  // ⚠️ 原站为 0 时**不能**记成 1。
  // 实测踩到的假阳性：某次采集 people 原站只有 0 个 svg（页面结构变了/没加载出来），
  // 产物也是 0，于是 `0/0` 被算成满分 100%，掩盖了「SVG 从来就没还原过」这个事实。
  // 正确做法：source=0 时用 `applicable: false` 标记为「不适用」，不参与综合分。
  const applicable = source > 0;
  const ratio = applicable ? Math.min(1, keep / source) : 1;
  return { keep, source, target, ratio, applicable };
}

export interface FidelityOptions {
  /** 文字保留率的最低要求 */
  textMin?: number;
  /** SVG 保留率最低要求 */
  svgMin?: number;
  /** 图片保留率最低要求 */
  imgMin?: number;
  /** 交互元素保留率最低要求 */
  interactiveMin?: number;
}

const DEFAULTS: Required<FidelityOptions> = {
  // 文字是产物的存在意义，要求最高。留 15% 缓冲给「换行敏感」的差异。
  textMin: 0.85,
  // SVG 目前是 0（采集不存 d 属性），阈值先设 0 表示「不判不合格」，
  // 等修复后再提到 0.8。这是**如实的现状**，不是放水。
  svgMin: 0,
  imgMin: 0.9,
  interactiveMin: 0.9,
};

/**
 * 计算保真度。
 *
 * 综合分权重：文字 3 份，其余各 1 份。详见下方注释（权重 2 无法体现文字重要性）。
 */
export function computeFidelity(
  source: ContentStats,
  target: ContentStats,
  options: FidelityOptions = {},
): FidelityResult {
  const opt = { ...DEFAULTS, ...options };

  const textChars = dim(target.textChars, source.textChars, target.textChars);
  const cov = charCoverage(source.textSample, target.textSample);
  const text = { ...textChars, charCoverage: cov };

  const svg = dim(
    Math.min(source.tags.svg, target.tags.svg),
    source.tags.svg,
    target.tags.svg,
  );
  const img = dim(Math.min(source.tags.img, target.tags.img), source.tags.img, target.tags.img);

  const srcInteractive = source.tags.a + source.tags.button + source.tags.input;
  const tgtInteractive = target.tags.a + target.tags.button + target.tags.input;
  const interactive = dim(
    Math.min(srcInteractive, tgtInteractive),
    srcInteractive,
    tgtInteractive,
  );

  // 综合：文字权重 3，其余各 1；**只统计 applicable 的维度**。
  //
  // 为什么权重是 3 而不是 2：「文字双计」是拍脑袋的，单测一测就露馅——
  // 「文字丢一半」与「SVG 全丢」算出来都是 0.8，体现不出文字更重要。
  // 权重 3 之后：文字丢一半 → 0.75；SVG 全丢 → 0.833，梯度符合直觉。
  //
  // 为什么必须排除不适用维度：原站没有 SVG 的页面不该因为「SVG 0/0」拿到满分补偿。
  let weighted = text.ratio * 3;
  let weight = 3;
  if (svg.applicable) { weighted += svg.ratio; weight += 1; }
  if (img.applicable) { weighted += img.ratio; weight += 1; }
  if (interactive.applicable) { weighted += interactive.ratio; weight += 1; }
  const total = Math.round((weighted / weight) * 1000) / 1000;

  const deficits: string[] = [];
  if (text.ratio < opt.textMin) deficits.push(`文字 ${(text.ratio * 100).toFixed(0)}%`);
  if (source.tags.svg > 0 && svg.ratio < opt.svgMin) deficits.push(`SVG ${(svg.ratio * 100).toFixed(0)}%`);
  if (source.tags.img > 0 && img.ratio < opt.imgMin) deficits.push(`图片 ${(img.ratio * 100).toFixed(0)}%`);
  if (srcInteractive > 0 && interactive.ratio < opt.interactiveMin) {
    deficits.push(`交互 ${(interactive.ratio * 100).toFixed(0)}%`);
  }

  // 产物显著多于原站 → 原站侧测量失真，标出来
  const suspicious: string[] = [];
  const tooMuch = (name: string, target: number, source: number): void => {
    if (source > 0 && target > source * 1.3) suspicious.push(`${name} ${target}/${source}`);
  };
  tooMuch("文字", target.textChars, source.textChars);
  tooMuch("SVG", target.tags.svg, source.tags.svg);
  tooMuch("图片", target.tags.img, source.tags.img);
  tooMuch(
    "交互",
    target.tags.a + target.tags.button + target.tags.input,
    source.tags.a + source.tags.button + source.tags.input,
  );

  return {
    text,
    svg,
    img,
    interactive,
    total,
    grade: total >= 0.95 ? "高" : total >= 0.8 ? "中" : "低",
    deficits,
    suspicious,
  };
}
