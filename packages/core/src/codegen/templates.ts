import type { KageNode } from "../ir/schema";

/**
 * 模板识别（D6）。
 *
 * ## 解决什么问题
 *
 * 直译产物当前是 580 个节点全叫 `k1..kN`，每个类名对应一条 5~15 条绝对定位声明的规则。
 * 人能看，但**改不动**——看到 `.k217{position:absolute;left:412px;...}` 完全不知道
 * 这是按钮还是卡片，改颜色要在 580 条规则里找。
 *
 * `docs/04` D6 的验收点是「**命中模板的元素代码可读、可改**」。
 * 所以这层的目标不是「让产物更好看」，而是**给元素贴上人能认的标签**：
 * `btn` / `input` / `card` / `navbar` / `list`。
 *
 * ## 为什么用规则而不是 AI
 *
 * 三个理由：
 * 1. **确定性**：同样的 IR 必须得到同样的模板判定，否则改一次产物就变一次。
 * 2. **可解释**：报告里能说「为什么这个判成 card」（radius≥4 且有背景色），
 *    比 AI 说「我觉得像卡片」有用得多。
 * 3. **零成本**：模板识别不该消耗 token，它是结构分析的副产物。
 *
 * ## 五类模板与判据
 *
 * 判据全部来自实测（vuejs 首页 609 节点的特征分布），写在每类的 `match` 里。
 * 优先级：button/input 最具体 → nav → card → list，先命中先算。
 */

export type TemplateKind = "btn" | "input" | "card" | "navbar" | "list" | "text" | "box";

export interface TemplateMatch {
  kind: TemplateKind;
  /** 判定理由，直接进报告/注释，说明「为什么是它」 */
  reason: string;
}

/**
 * 从原站类名里找「整词」语义线索。
 *
 * ⚠️ 不能用子串匹配：`VPNavBarTitle` 里含 "NavBar"，但它是个标题链接不是导航栏；
 * `DocSearch-Button` 里含 "Button"，它确实是按钮。两者的区别只在「整词」。
 *
 * 所以先按空白与连字符/驼峰拆成词，再对词做完整比较（大小写不敏感）。
 * 实测：子串匹配会让 13 个节点被误判成 navbar、53 个误判成 btn，
 * 标签说谎比不贴标签更糟。
 */
/**
 * 判断类名是否描述「某个组件的内部子结构」而非组件本身。
 *
 * 实测：`DocSearch-Button-Container` / `DocSearch-Button-Placeholder` /
 * `vt-flyout-button-text` / `DocSearch-Button-Keys` 这些都含 "button"，
 * 但它们只是**按钮内部的 span/kbd**，不是按钮。误判 43 个。
 *
 * 判据：含 button/btn 的同时，还含 container/text/keys/key/icon/placeholder/label 等
 * 「部件词」→ 判为内部结构，不贴 btn 标签。
 */
function isInnerPart(cls: string | undefined): boolean {
  if (!cls) return false;
  return /container|placeholder|keys?\b|icon|label|text|title|wrapper|inner|content/i.test(cls);
}

function clsHasWord(cls: string | undefined, words: string[]): boolean {
  if (!cls) return false;
  const tokens = cls
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2") // 驼峰拆词
    .split(/[\s\-_]+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase());
  const set = new Set(tokens);
  return words.some((w) => set.has(w));
}

const INVISIBLE_BG = new Set(["rgba(0, 0, 0, 0)", "transparent", "none", ""]);

/**
 * 判断单个节点的模板类型。
 *
 * @param node 当前节点
 * @param siblingInfo 该节点在其父级下的兄弟情况（用于 list 判定）
 */
export function classifyNode(
  node: KageNode,
  siblingInfo?: { sameSizeCount: number; sameSizeGroupSize: number },
): TemplateMatch {
  const tag = node.tag.toLowerCase();
  const cls = node.cls ?? "";
  const radius = parseFloat(node.style["border-radius"] ?? "0") || 0;
  const bg = (node.style["background-color"] ?? "").trim();
  const hasBg = bg !== "" && !INVISIBLE_BG.has(bg);
  const hasBorder =
    (parseFloat(node.style["border-top-width"] ?? "0") || 0) > 0 ||
    (parseFloat(node.style["border-left-width"] ?? "0") || 0) > 0;

  // ---- 1) input：语义最明确 ----
  if (tag === "input" || tag === "textarea" || tag === "select") {
    return { kind: "input", reason: `<${tag}> 标签` };
  }

  // ---- 2) btn：button 标签，或类名像按钮，或「圆角 + 有背景 + 单行文字」----
  if (tag === "button") {
    return { kind: "btn", reason: "<button> 标签" };
  }
  if (clsHasWord(cls, ["btn", "button"]) && !isInnerPart(cls)) {
    return { kind: "btn", reason: "类名整词含 btn/button（非内部部件）" };
  }
  // 刻意**不做**「圆角+背景+短文字」这类几何推测：
  // 实测它把「跳过导航」链接、标签页、徽章全判成按钮（53 个里大半是错的）。
  // 标签说谎（说是按钮实际不是）比不贴标签更误导人。

  // ---- 3) navbar：nav 标签，或类名像导航 ----
  if (tag === "nav") {
    return { kind: "navbar", reason: "<nav> 标签" };
  }
  if (clsHasWord(cls, ["navbar", "nav", "navigation", "menubar"])) {
    return { kind: "navbar", reason: "类名整词含 navbar/nav" };
  }

  // ---- 4) card：圆角 + 背景（+ 可选边框），且有子内容 ----
  // 要求 radius>=4：实测原站卡片的圆角都在 8px 上下；radius=0 的块状容器不算卡片。
  if (radius >= 4 && (hasBg || hasBorder)) {
    return {
      kind: "card",
      reason: `圆角${radius}px+${hasBg ? "背景" : "边框"}`,
    };
  }
  // 注：card 不额外要求「有子元素」——原站确实存在叶子卡片（如纯文字广告位），
  // 但这类极少（实测 7 个 card 全是容器）。若后续发现误判再收紧。

  // ---- 5) list：同级有 ≥3 个同尺寸兄弟，且自己是其中一员 ----
  if (siblingInfo && siblingInfo.sameSizeGroupSize >= 3) {
    return {
      kind: "list",
      reason: `同级 ${siblingInfo.sameSizeGroupSize} 个同尺寸项`,
    };
  }

  // ---- 6) text：有文字且无背景（纯文字节点）----
  if (node.text && node.text.trim()) {
    return { kind: "text", reason: "有文字、无背景" };
  }

  return { kind: "box", reason: "普通容器" };
}

/**
 * 给一批节点批量分类，并把「同级同尺寸兄弟」信息算好传给 list 判定。
 *
 * 为什么批量而不是逐节点：list 判定依赖兄弟关系，必须先有全局视角。
 */
export function classifyAll(nodes: KageNode[]): Map<string, TemplateMatch> {
  // 1) 按 parent 分组
  const byParent = new Map<string, KageNode[]>();
  for (const n of nodes) {
    const key = String(n.parent);
    let arr = byParent.get(key);
    if (!arr) {
      arr = [];
      byParent.set(key, arr);
    }
    arr.push(n);
  }

  // 2) 预先算每个节点「同尺寸兄弟组」大小
  const groupSize = new Map<string, number>();
  for (const [, sibs] of byParent) {
    if (sibs.length < 3) continue;
    // 按 (宽,高) 四舍五入分组
    const groups = new Map<string, KageNode[]>();
    for (const s of sibs) {
      const k = `${Math.round(s.rect[2])}x${Math.round(s.rect[3])}`;
      let g = groups.get(k);
      if (!g) {
        g = [];
        groups.set(k, g);
      }
      g.push(s);
    }
    for (const [, g] of groups) {
      if (g.length < 3) continue;
      for (const s of g) groupSize.set(s.id, g.length);
    }
  }

  // 3) 逐个分类
  const out = new Map<string, TemplateMatch>();
  for (const n of nodes) {
    const gs = groupSize.get(n.id) ?? 0;
    out.set(
      n.id,
      classifyNode(n, gs >= 3 ? { sameSizeCount: gs, sameSizeGroupSize: gs } : undefined),
    );
  }
  return out;
}

/** 模板类型 → 类名前缀。用于直译器生成可读类名 */
export const TEMPLATE_CLASS_PREFIX: Record<TemplateKind, string> = {
  btn: "btn",
  input: "input",
  card: "card",
  navbar: "navbar",
  list: "list",
  text: "text",
  box: "box",
};

/**
 * 从原站类名里提炼一个可读短名（kebab-case，只保留有意义的词）。
 *
 * 原站类名是最可靠的语义来源（实测 310/580 个节点有 data-cls）。
 * 但原站类名常有噪声：`VPNavBarSearch search` 里 `search` 更有用，
 * `vt-flyout-button` 里 `flyout-button` 比 `vt` 有信息量。
 *
 * 策略：按空白拆词 → 丢掉纯工具前缀（vt-/vp-/is-/has-）与单词长度 <3 的 →
 * 取前 2 个有意义的词拼成 kebab-case。取不到时返回空串（由调用方回落到模板名）。
 */
export function readableName(cls: string | undefined): string {
  if (!cls) return "";

  // 步骤 1：先把类名拆成「词」。
  // 必须先拆再过滤——第一版先按空格拆、再整串判工具前缀，
  // 导致 `vt-flyout-button` 因为整串以 `vt-` 开头被整个丢掉（实测返回空串）。
  const words = cls
    // 驼峰拆词：DocSearchButton → Doc Search Button
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    // 空格、下滑线、连字符都当分隔符
    .split(/[\s\-_]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  // 步骤 2：丢掉工具类前缀词（vt/vp/is/has/js）与过短词（el/x 之类无信息量）
  const meaningful = words.filter((t) => {
    const low = t.toLowerCase();
    if (/^(vt|vp|is|has|js)$/.test(low)) return false;
    return low.replace(/[^a-z0-9]/g, "").length >= 2;
  });

  // 步骤 3：去重、取前 2 个词，拼成 kebab-case
  const uniq = [...new Set(meaningful.map((t) => t.toLowerCase()))];
  if (uniq.length === 0) return "";
  return uniq
    .slice(0, 2)
    .join("-")
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}
