import type { DesignSystem } from "../distill/tokens";

/**
 * 令牌 → CSS 变量的映射。
 *
 * 目标：把产物里的字面值换成 `var(--space-4)`，让人改一处间距只需动一个变量。
 *
 * ## 三条硬约束
 *
 * 1. **像素必须逐位不变**。这是纯文本替换，不改变任何渲染结果。若换了之后
 *    像素变了，只可能是映射错了（换到了不等价的令牌）。
 *
 * 2. **必须按属性域选表**。`12px`/`16px`/`24px` 在设计系统里同时是间距和字号
 *    （实测三站都有这个重叠）。如果做成「全局值 → 令牌」的单表，
 *    `font-size:16px` 会被换成 `var(--space-4)` —— 视觉上恰好等价（都是 16px），
 *    但语义完全错了，人改 `--space-4` 会意外改掉字号。
 *    **宁可漏换，不可错换。**
 *
 * 3. **负值与未命中值原样保留**。实测 apple 的间距有 344 条 `-11px`、
 *    173 条 `-6px`，这些是原站用负 margin 做重叠布局，令牌表里没有
 *    （`extractSpacing` 只收正值——负间距不是设计系统的概念）。
 *    强行造一个 `--space-neg-11` 只会让产物更难读。
 */

export interface TokenVars {
  /** 变量名 → 字面值。写进 :root 用 */
  vars: Map<string, string>;
  /** 变量名（不含 var() 包装），按属性域分表 */
  spacing: Map<string, string>;
  fontSize: Map<string, string>;
  lineHeight: Map<string, string>;
  color: Map<string, string>;
  radius: Map<string, string>;
  shadow: Map<string, string>;
  /** 实际替换计数，用于报告「多少个声明被令牌化」 */
  stats: { replaced: number; byDomain: Record<string, number> };
}

/** 哪些 CSS 属性吃间距令牌 */
const SPACING_PROPS = /^(padding|margin|gap|row-gap|column-gap)(-(top|right|bottom|left))?$/;

/** 哪些属性吃字号令牌 */
const FONT_SIZE_PROPS = new Set(["font-size"]);

/** 哪些属性吃行高令牌（行高令牌目前只有比值，与 px 值不等价，暂不替换） */
const COLOR_PROPS = /^(color|background-color)$|^border-(top|right|bottom|left)-color$/;

const RADIUS_PROPS = /^border-radius$/;
const SHADOW_PROPS = /^box-shadow$/;

const round2 = (n: number): string => {
  const r = Math.round(n * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r);
};

/**
 * 由设计系统构建变量表。
 *
 * 命名规则沿用 `extractDesignSystem` 产出的 token.name（space-4 / h1 / primary-500…），
 * 加上域前缀避免跨域撞名：`--space-4`、`--text-h1`、`--color-primary-500`。
 */
export function buildTokenVars(ds: DesignSystem): TokenVars {
  const vars = new Map<string, string>();
  const spacing = new Map<string, string>();
  const fontSize = new Map<string, string>();
  const lineHeight = new Map<string, string>();
  const color = new Map<string, string>();
  const radius = new Map<string, string>();
  const shadow = new Map<string, string>();

  for (const t of ds.spacing) {
    const varName = `--${t.name}`;
    // 只在 px 值上建映射：`space-4` → `16px`。产物里的声明值就是 `16px` 这种形式，
    // 精确字符串匹配能保证「换的一定是同一个值」。
    spacing.set(t.value, varName);
    vars.set(varName, t.value);
  }

  for (const t of ds.typography) {
    const varName = `--text-${t.name}`;
    // 字号令牌的 value 是 `16px/1.5` 形式，取斜杠前的字号部分做匹配
    fontSize.set(`${t.size}px`, varName);
    vars.set(varName, `${t.size}px`);
    // 行高单独成变量：`--leading-<role>`。产物里 line-height 可能是 px 也可能是比值，
    // 只有比值形式能安全替换（px 行高与比值不等价，且原站换算依赖字号）
    const lhVar = `--leading-${t.name}`;
    lineHeight.set(String(t.lineHeight), lhVar);
    vars.set(lhVar, String(t.lineHeight));
  }

  for (const t of ds.colors) {
    const varName = `--color-${t.name}`;
    // 颜色令牌的 value 是 hex，但产物里的声明值是 `rgb(r, g, b)` 形式，格式不同。
    // 因此颜色**不做值匹配替换**——需要把 hex 反解成 rgb 才能对上，
    // 而 hex→rgb 转换虽有确定性，但原值可能是 rgba（带 alpha）无法还原。
    // 这里只登记变量供人使用，不参与自动替换。宁可漏换。
    vars.set(varName, t.value);
    color.set(t.value, varName);
  }

  for (const t of ds.radius) {
    const varName = `--${t.name}`;
    radius.set(t.value, varName);
    vars.set(varName, t.value);
  }

  for (const t of ds.shadows) {
    const varName = `--shadow-${t.name.replace(/^shadow-/, "")}`;
    shadow.set(t.value, varName);
    vars.set(varName, t.value);
  }

  return {
    vars,
    spacing,
    fontSize,
    lineHeight,
    color,
    radius,
    shadow,
    stats: { replaced: 0, byDomain: {} },
  };
}

export interface ReplaceOptions {
  /** 只替换间距（R4 第一阶段的最小范围） */
  domains?: Array<"spacing" | "fontSize" | "radius" | "shadow">;
}

/**
 * 把一条 `prop:value` 声明按域替换成 `var()` 形式。
 *
 * 返回 null 表示不需要/不能替换，调用方保留原声明。
 */
export function replaceDecl(
  prop: string,
  value: string,
  tokenVars: TokenVars,
  options: ReplaceOptions = {},
): string | null {
  const domains = options.domains ?? ["spacing", "fontSize", "radius", "shadow"];

  // 间距：padding / margin / gap 及其四边变体
  if (domains.includes("spacing") && SPACING_PROPS.test(prop)) {
    const hit = tokenVars.spacing.get(value);
    if (hit) {
      tokenVars.stats.replaced++;
      tokenVars.stats.byDomain["spacing"] = (tokenVars.stats.byDomain["spacing"] ?? 0) + 1;
      return `var(${hit})`;
    }
    return null;
  }

  // 字号
  if (domains.includes("fontSize") && FONT_SIZE_PROPS.has(prop)) {
    const hit = tokenVars.fontSize.get(value);
    if (hit) {
      tokenVars.stats.replaced++;
      tokenVars.stats.byDomain["fontSize"] = (tokenVars.stats.byDomain["fontSize"] ?? 0) + 1;
      return `var(${hit})`;
    }
    return null;
  }

  // 圆角：值可能是 `4px` 或 `4px 4px 0px 0px`，只有单值才能精确对上令牌
  if (domains.includes("radius") && RADIUS_PROPS.test(prop)) {
    const hit = tokenVars.radius.get(value);
    if (hit) {
      tokenVars.stats.replaced++;
      tokenVars.stats.byDomain["radius"] = (tokenVars.stats.byDomain["radius"] ?? 0) + 1;
      return `var(${hit})`;
    }
    return null;
  }

  // 阴影：整串匹配（多层阴影是一个整体，拆不开）
  if (domains.includes("shadow") && SHADOW_PROPS.test(prop)) {
    const hit = tokenVars.shadow.get(value);
    if (hit) {
      tokenVars.stats.replaced++;
      tokenVars.stats.byDomain["shadow"] = (tokenVars.stats.byDomain["shadow"] ?? 0) + 1;
      return `var(${hit})`;
    }
    return null;
  }

  return null;
}

/** 生成 :root { ... } 的 CSS 文本。空表时返回空串（不产出无用规则） */
export function renderRootVars(tokenVars: TokenVars): string {
  if (tokenVars.vars.size === 0) return "";
  const lines = [...tokenVars.vars.entries()].map(([k, v]) => `  ${k}: ${v};`);
  return `:root {\n${lines.join("\n")}\n}`;
}

/**
 * 只登记「实际用到的」变量。
 *
 * 关键：设计系统里可能提取出 12 个间距令牌，但产物只用到 8 个。
 * 把没用到的也写进 :root 会让产物反而更长，且误导读者以为那些值在用。
 * 所以先跑一遍替换收集实际用到的变量名，再据此裁剪 :root。
 */
export function pruneUnusedVars(tokenVars: TokenVars, usedVarNames: Set<string>): TokenVars {
  const next = new Map<string, string>();
  for (const [k, v] of tokenVars.vars) {
    if (usedVarNames.has(k)) next.set(k, v);
  }
  return { ...tokenVars, vars: next };
}

export { round2 };
