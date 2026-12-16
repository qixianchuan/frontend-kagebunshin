import type { CaptureResult, KageNode } from "../ir/schema";

/**
 * 采集完成后的「可做性预判」——告诉用户这份克隆能做到什么程度。
 *
 * ## 为什么要有它（外部复刻方法论 recon-and-rating §1）
 *
 * 那句话是：**「先证否错误的架构假设」——这个误判如果没在动手前发现，
 * 会把绝大部分力气花在极小部分画面上。** 对应到本项目：一个纯 Canvas 的站，
 * 采集能跑完、克隆能生成、分数还可能不低（空白对空白），但用户拿到的是没法用的东西。
 *
 * 与其跑完再给一句技术性报错，不如**在采集后立刻给一个可解释的判断 + 可行动的建议**。
 *
 * ## 为什么用「采集数据」而不是「URL 猜」
 *
 * 猜 URL 域名/路径不可靠（同一域名下静态页与 WebGL 页混放）。而 `capture.json`
 * 里已经有 `risks`（canvas/iframe/video 由采集脚本精确标记）与每个节点的 `rect`，
 * 可以算**真实的 canvas 面积占比**——这是最硬的判据。
 *
 * ## 判决口径（显式规则，逐条可单测）
 *
 * | 条件 | 判决 | 理由 |
 * |---|---|---|
 * | `httpStatus >= 400` | poor | 这是错误页，克隆它没有意义 |
 * | canvas/iframe 面积占比 > 50% | poor | 半个画面是采集不到内部的区域，克隆出来是空白块 |
 * | canvas/iframe 面积占比 > 20% | caution | 有相当一块还原不了，需人工目视确认 |
 * | 节点数 < 20 且页面高 > 2×视口 | caution | DOM 极稀但页面很高 = 内容由 JS 运行时生成 |
 * | 无文字且节点数 < 50 | caution | 纯图形/Canvas 站，文字保真度无意义 |
 * | 其余 | good | 静态内容为主，适合克隆 |
 *
 * 判决只做**风险提示**，不阻断流水线——用户仍可继续，只是提前知道会得到什么。
 */

export type FeasibilityVerdict = "good" | "caution" | "poor";

export interface FeasibilitySignals {
  nodeCount: number;
  /** canvas + iframe 节点的面积占「页面面积」的比例（0~1，可能 >1 时截断为 1） */
  canvasAreaRatio: number;
  /**
   * 最大的单块 canvas/iframe 面积占**视口**的比例（0~1）。
   *
   * 为什么除了总面积还要这一个：一个 1440×48 的页头广告 iframe，总面积占比只有 1.5%，
   * 但它就是用户打开页面第一眼看到的那一块。总面积小 ≠ 视觉影响小。
   */
  maxBlockViewportRatio: number;
  videoCount: number;
  httpStatus: number | null;
  /** 采集到的文字总字符数（去空白） */
  textChars: number;
  scrollHeight: number;
  viewportHeight: number;
}

export interface FeasibilityReport {
  verdict: FeasibilityVerdict;
  /** 0~100，越高越适合克隆。仅用于排序/展示，判决以 verdict 为准 */
  score: number;
  /** 为什么这么判（可解释，逐条对应信号） */
  reasons: string[];
  /** 建议怎么办（可行动） */
  advice: string[];
  signals: FeasibilitySignals;
}

const UNRECOVERABLE_TAGS = new Set(["canvas", "iframe"]);

/**
 * 计算可做性信号。纯函数，不做 IO。
 *
 * 面积口径：以「页面可见面积 = 视口宽 × 实际文档高」为分母。
 * 用实际文档高而不是视口高，否则一个 8000px 长页里顶部一个 900px 的 canvas
 * 会被算成 100%（分母错），这是最容易写错的一处。
 */
export function feasibilitySignals(capture: CaptureResult): FeasibilitySignals {
  const nodes = capture.nodes as KageNode[];
  const vw = capture.meta.viewport?.width ?? 0;
  const vh = capture.meta.viewport?.height ?? 0;
  const docH = Math.max(capture.meta.scrollHeight ?? 0, vh, 1);
  const pageArea = Math.max(vw * docH, 1);

  let unrecoverableArea = 0;
  let maxBlockArea = 0;
  const viewportArea = Math.max(vw * vh, 1);
  let videoCount = 0;
  let textChars = 0;
  for (const n of nodes) {
    if (n.text) textChars += n.text.replace(/\s+/g, "").length;
    if (n.tag?.toLowerCase() === "video") videoCount++;
    if (UNRECOVERABLE_TAGS.has(n.tag?.toLowerCase() ?? "")) {
      const r = n.rect;
      if (Array.isArray(r) && r.length >= 4) {
        const w = Math.max(0, r[2] as number);
        const h = Math.max(0, r[3] as number);
        unrecoverableArea += w * h;
        maxBlockArea = Math.max(maxBlockArea, w * h);
      }
    }
  }

  return {
    nodeCount: capture.stats?.nodeCount ?? nodes.length,
    canvasAreaRatio: Math.min(1, unrecoverableArea / pageArea),
    maxBlockViewportRatio: Math.min(1, maxBlockArea / viewportArea),
    videoCount,
    httpStatus: capture.meta.httpStatus ?? null,
    textChars,
    scrollHeight: capture.meta.scrollHeight ?? 0,
    viewportHeight: vh,
  };
}

/** 按显式规则给出判决。纯函数。 */
export function assessFeasibility(capture: CaptureResult): FeasibilityReport {
  const s = feasibilitySignals(capture);
  const reasons: string[] = [];
  const advice: string[] = [];
  let verdict: FeasibilityVerdict = "good";

  const pct = (r: number): string => `${Math.round(r * 100)}%`;

  // 1) 错误页：最高优先级，任何其它信号都不重要了
  if (s.httpStatus !== null && s.httpStatus >= 400) {
    verdict = "poor";
    reasons.push(`页面返回 HTTP ${s.httpStatus}，这是错误页`);
    advice.push("换一个能正常打开的地址；错误页克隆出来也没有意义");
  }

  // 2) canvas / iframe 面积占比
  if (verdict !== "poor") {
    if (s.canvasAreaRatio > 0.5) {
      verdict = "poor";
      reasons.push(`画面有 ${pct(s.canvasAreaRatio)} 是 Canvas/iframe，内部结构采集不到`);
      advice.push("这类站建议不用本工具；它擅长文档站 / 企业官网 / 静态落地页，不擅长 WebGL/Canvas 特效站");
    } else if (s.canvasAreaRatio > 0.2 || s.maxBlockViewportRatio > 0.4) {
      verdict = "caution";
      const detail =
        s.canvasAreaRatio > 0.2
          ? `画面有 ${pct(s.canvasAreaRatio)} 是 Canvas/iframe`
          : `有一块 Canvas/iframe 占视口 ${pct(s.maxBlockViewportRatio)}`;
      reasons.push(`${detail}，这部分还原不了`);
      advice.push("可以出克隆，但 Canvas/iframe 区域会是空白或封面占位，交付前需人工目视确认");
    }
  }

  // 3) DOM 极稀但页面很高 → 内容由 JS 运行时生成
  if (verdict !== "poor" && s.nodeCount < 20 && s.scrollHeight > 2 * Math.max(s.viewportHeight, 1)) {
    verdict = "caution";
    reasons.push(`只有 ${s.nodeCount} 个节点却有 ${s.scrollHeight}px 高，内容很可能由 JS 运行时生成`);
    advice.push("克隆可能只拿到首屏骨架；建议先看采集报告里的节点数与截图核对");
  }

  // 4) 无文字且节点很少 → 纯图形站
  if (verdict !== "poor" && s.textChars === 0 && s.nodeCount < 50) {
    verdict = "caution";
    reasons.push("采集到 0 个文字字符，可能是纯图形/Canvas 页面");
    advice.push("文字保真度对这类页无意义；重点看视觉是否可接受");
  }

  if (verdict === "good" && reasons.length === 0) {
    reasons.push(`静态内容为主：${s.nodeCount} 个节点、${s.textChars} 个文字字符、Canvas/iframe 占比 ${pct(s.canvasAreaRatio)}`);
    advice.push("适合克隆：优先用镜像影分身（保存原站的样式、图片与内容快照）；可编辑重建以内容完整性门禁为准，像素分只作参考");
  }

  // 分数：从 100 往下按风险扣，只用于展示与排序
  let score = 100;
  if (verdict === "poor") score = Math.min(40, Math.round(40 - s.canvasAreaRatio * 40));
  else if (verdict === "caution") score = Math.round(85 - s.canvasAreaRatio * 50);
  if (s.videoCount > 0) score = Math.max(0, score - 5);
  if (s.httpStatus !== null && s.httpStatus >= 400) score = 0;

  return { verdict, score: Math.max(0, Math.min(100, score)), reasons, advice, signals: s };
}
