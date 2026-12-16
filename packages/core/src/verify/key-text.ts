/**
 * 关键文字存在性检查（纯函数）。
 *
 * 像素分有盲区：删掉标题文字只改变一小块区域的墨迹，整页像素分仍可能很高（见
 * docs/99）。`computeFidelity` 只按总量阈值（文字 ≥85%）判断，丢一个标题仍可能
 * 通过。本模块把「源站带语义的标题文字」作为独立检查：逐个核对它们是否还出现在
 * 产物渲染后的可见文字里，缺失项单独列出，不参与还原度打分。
 */
export interface KeyTextSpec {
  /** 原文（去首尾空白后） */
  text: string;
  /** 来自哪个语义标签（h1 / h2） */
  tag: string;
}

export interface KeyTextCheck {
  /** 从源站 IR 提取的关键文字数 */
  total: number;
  /** 产物可见文字中找不到的数量 */
  missing: number;
  /** 缺失项（最多保留前 20 条，避免报告过大） */
  missingItems: KeyTextSpec[];
}

const HEADING_TAGS = ["h1", "h2"];

/** 从源站 IR 提取带语义的标题文字（h1/h2，去重、去空白、跳过空串）。 */
export function keyTextOf(nodes: ReadonlyArray<{ tag: string; text?: string }>): KeyTextSpec[] {
  const seen = new Set<string>();
  const out: KeyTextSpec[] = [];
  for (const n of nodes) {
    const tag = n.tag.toLowerCase();
    if (!HEADING_TAGS.includes(tag)) continue;
    const text = (n.text ?? "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push({ text, tag });
  }
  return out;
}

/**
 * 检查关键文字是否仍出现在产物可见文字里。
 * `renderedText` 取产物渲染后的 innerText（已含真实可见性）。
 */
export function checkKeyText(specs: KeyTextSpec[], renderedText: string): KeyTextCheck {
  const haystack = renderedText.replace(/\s+/g, "");
  const missing: KeyTextSpec[] = [];
  for (const spec of specs) {
    const needle = spec.text.replace(/\s+/g, "");
    if (needle && !haystack.includes(needle)) missing.push(spec);
  }
  return { total: specs.length, missing: missing.length, missingItems: missing.slice(0, 20) };
}
