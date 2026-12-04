import type { CaptureResult, KageNode } from "../ir/schema";

/**
 * 双抓一致性（double-capture consistency）—— 判「这一页是不是同一页」。
 *
 * ## 依据（外部方法论 scope-and-fingerprint §2 步骤 2）
 *
 * 判级树把「双抓为**内容级差异**」列为 **D 类信号**（A/B 实验分桶、个性化注水）。
 * 原因：**确定性验收彻底断裂** —— 你克隆的是「你抓到的那一版」，
 * 而用户访问时看到的是另一版。此时"还原度 98%"这个数字毫无意义。
 *
 * §2 步骤 2 的三分类：
 *
 * | 结果 | 含义 | 对克隆的影响 |
 * |---|---|---|
 * | byte-identical | SSR 输出逐字节一致 | 理想镜像对象 |
 * | token 级差异 | 仅 nonce/轮换 token/WAF 注入 | 仍可克隆，比对时加掩码 |
 * | 内容级差异 | 文案/结构/数据随请求变 | **D 类：不该当静态页克隆** |
 *
 * ## 本仓原先的盲区（R68）
 *
 * `assessFeasibility` 的所有信号（canvas 占比、节点数、文字数）都来自**一次采集**。
 * 于是「这站是否每次访问都不同」这个问题，本仓**从来没问过** —— 抓到什么就克隆什么，
 * 还会给出 98 分。分数本身没错，错的是它回答的是「我这一版有多像」，
 * 而用户需要的是「这个克隆对任何人访问都成立吗」。
 *
 * ## 判据（不依赖截图，只比快照结构 + 文本）
 *
 * 截图比对成本高（多一次完整渲染），而**内容级差异**在快照层就能看出来：
 * 文本集合变了、结构骨架变了、关键节点数变了。所以这里比快照。
 *
 * - `identical`：文本集合与结构签名完全一致
 * - `token`：仅少量文本变化（≤ 阈值比例）且结构一致 → 疑似 nonce/时间戳/轮换串
 * - `content`：结构变了，或文本变化比例超阈值 → **D 类信号**
 */

export type ConsistencyVerdict = "identical" | "token" | "content";

export interface ConsistencyResult {
  verdict: ConsistencyVerdict;
  /** 两次采集的节点数 */
  nodes: [number, number];
  /** 两次采集的可见文字总字符数 */
  textChars: [number, number];
  /** 结构签名是否一致（tag 序列 + 层级） */
  sameStructure: boolean;
  /** 文本差异比例（0~1）：以「第二份里有多少文本段在第一份里找不到」为口径 */
  textDriftRatio: number;
  /** 差异样例（最多 5 条，便于人工判断是 nonce 还是真内容） */
  samples: string[];
  /** 给用户的结论与建议 */
  reason: string;
  advice: string;
  /**
   * 可比性前置条件（R72，determinism.md §2.2 纪律 2）。
   * 两次采集的 settle 指纹不同 → 不是同一状态，内容比较结论不可采信。
   */
  comparable: boolean;
  /** 不可比原因（为空表示可比） */
  incomparableReason: string;
}

/** 结构签名：tag + 深度序列（不含具体文本/尺寸，避免尺寸抖动误判） */
function structureSignature(nodes: KageNode[]): string {
  const parts: string[] = [];
  for (const n of nodes) {
    if (n.visHidden) continue;
    parts.push(`${n.depth}:${n.tag.toLowerCase()}`);
  }
  return parts.join("|");
}

/** 收集所有非空文本段（去空白归一，便于比较） */
function textSegments(nodes: KageNode[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    const t = (n.text ?? "").replace(/\s+/g, " ").trim();
    if (t) out.push(t);
  }
  return out;
}

/** 判断一个文本段是否「像 nonce / token / 时间戳」—— 纯数字/十六进制/短随机串 */
function looksLikeToken(s: string): boolean {
  if (s.length > 40) return false;
  // 纯数字 / 十六进制 / 含时间戳形态
  if (/^[\d\s:./-]+$/.test(s)) return true;
  if (/^[0-9a-f]{8,}$/i.test(s)) return true;
  if (/^[A-Za-z0-9_-]{12,}$/.test(s) && !/\s/.test(s)) return true;
  return false;
}

/**
 * 比较两次采集（同一 URL、同一视口）的一致性。
 *
 * @param a 第一次采集
 * @param b 第二次采集（同参数）
 */
export function compareCaptures(a: CaptureResult, b: CaptureResult): ConsistencyResult {
  const na = a.nodes as KageNode[];
  const nb = b.nodes as KageNode[];

  const sigA = structureSignature(na);
  const sigB = structureSignature(nb);
  const sameStructure = sigA === sigB;

  const textA = textSegments(na);
  const textB = textSegments(nb);
  const setA = new Set(textA);
  // 第二份里有多少文本段在第一份里找不到
  const novel = textB.filter((t) => !setA.has(t));
  const denom = Math.max(textB.length, 1);
  const textDriftRatio = novel.length / denom;

  const charsA = textA.join("").length;
  const charsB = textB.join("").length;

  // 差异样例：区分「像 token」与「像内容」
  const samples = novel
    .slice(0, 5)
    .map((t) => `${looksLikeToken(t) ? "[疑似 token]" : "[内容变化]"} ${t.slice(0, 60)}`);

  let verdict: ConsistencyVerdict;
  let reason: string;
  let advice: string;

  if (sameStructure && novel.length === 0) {
    verdict = "identical";
    reason = `两次采集一致：${na.length} 个节点、${charsA} 字，文本集合与结构签名完全相同`;
    advice = "可以把克隆当作该页面的稳定表示；还原度分数可放心使用";
  } else if (
    sameStructure &&
    // ⚠ 比例判据在**少样本**时失效（实测：只有 2 个文本段，变 1 个就是 50%），
    // 所以小页面改用**绝对条数**：≤3 条且都像 token 就够，不看比例。
    (textB.length < 50 ? novel.length <= 3 : textDriftRatio <= 0.02) &&
    novel.every(looksLikeToken)
  ) {
    // 结构一致 + 少量差异 + 差异项都像 token → 非内容级
    verdict = "token";
    reason = `仅 ${novel.length} 处文本差异（${(textDriftRatio * 100).toFixed(1)}%），且形态像 nonce/时间戳/轮换串；结构签名一致`;
    advice = "仍可克隆；比对时这些差异应视为噪声，不是还原度缺陷";
  } else {
    verdict = "content";
    const why = !sameStructure ? "结构签名变了" : `文本差异 ${(textDriftRatio * 100).toFixed(1)}% 且含真实内容变化`;
    reason = `两次采集**内容级差异**：${why}（节点 ${na.length}→${nb.length}，文字 ${charsA}→${charsB}）`;
    advice =
      "这页每次访问内容不同（A/B 实验分桶 / 个性化注水 / 服务端随机）。克隆只会固定住「你抓到的那一版」，" +
      "对其他访问者不成立 —— 还原度分数对它没有意义，不建议当静态页交付";
  }

  // ⛔ 可比性前置条件（R72，determinism.md §2.2 纪律 2）：
  // 两次采集的 settle 指纹不同 = 不是同一状态，内容比较结论无效。
  // 「两个媒体状态可以各自稳定而互不可比」—— 给红或绿都是错的，只能报「不可比、要求重采」。
  const settleA = a.meta.settleSignature;
  const settleB = b.meta.settleSignature;
  const comparable = !settleA || !settleB || settleA === settleB; // 旧快照无指纹时不阻断（但要说明）
  const incomparableReason = comparable
    ? ""
    : `两次采集的 settle 指纹不同（${settleA} vs ${settleB}）—— 它们不是同一页面状态，内容比较结论不可采信`;

  return {
    verdict,
    nodes: [na.length, nb.length],
    textChars: [charsA, charsB],
    sameStructure,
    textDriftRatio,
    samples,
    reason,
    advice,
    comparable,
    incomparableReason,
  };
}