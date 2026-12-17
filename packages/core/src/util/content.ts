/**
 * 镜像内容一致性校验的纯函数（第 120 轮）。
 *
 * 像素相似度能证明「画面看起来一样」，但证明不了「文字一个没少」：
 * 字号很小的一行字、被裁切的标题、缺失的一整段内容，在像素占比里可能只有千分之几，
 * 仍然落在 90% 阈值内。这里把原站与镜像的可见文字归一化后做字符二元组 Dice 相似度，
 * 并列出原站有、镜像没有的文字片段，作为镜像校验的第二道内容硬门。
 *
 * 同时负责解析/校验归档时写下的原站内容快照（content/page-N.json）。
 */

import type { MirrorContentReport, MirrorContentStats } from "../artifacts/types";

export interface ContentSnapshot {
  version: 1;
  /** 归一化后的可见文字（空白压成单空格） */
  text: string;
  stats: MirrorContentStats;
}

const EMPTY_STATS: MirrorContentStats = { elements: 0, images: 0, links: 0, shadowRoots: 0 };

/** 归一化可见文字：折叠空白、去首尾空格；不改大小写与标点（文字本身要参与比对） */
export function normalizeContentText(raw: string): string {
  return (raw || "").replace(/\s+/g, " ").trim();
}

function bigramCounts(text: string): { map: Map<string, number>; total: number } {
  const map = new Map<string, number>();
  const chars = Array.from(text);
  if (chars.length === 0) return { map, total: 0 };
  if (chars.length === 1) {
    map.set(chars[0]!, 1);
    return { map, total: 1 };
  }
  for (let i = 0; i < chars.length - 1; i++) {
    const k = chars[i]! + chars[i + 1]!;
    map.set(k, (map.get(k) ?? 0) + 1);
  }
  return { map, total: chars.length - 1 };
}

/**
 * 可见文字相似度（0~100，保留 1 位小数）：字符二元组多重集 Dice 系数。
 * - 两边都为空 → 100（空页与空页一致；是否有内容由其它门禁决定）
 * - 一边为空 → 0
 * - 中文无需分词；英文/标点也按字符二元组工作，跨语言通用
 */
export function contentTextSimilarity(original: string, mirror: string): number {
  const a = normalizeContentText(original);
  const b = normalizeContentText(mirror);
  if (!a && !b) return 100;
  if (!a || !b) return 0;
  if (a === b) return 100;
  const ga = bigramCounts(a);
  const gb = bigramCounts(b);
  if (ga.total === 0 || gb.total === 0) return a === b ? 100 : 0;
  let overlap = 0;
  for (const [k, n] of ga.map) {
    const m = gb.map.get(k);
    if (m) overlap += Math.min(n, m);
  }
  const dice = (2 * overlap) / (ga.total + gb.total);
  return Math.round(Math.max(0, Math.min(1, dice)) * 1000) / 10;
}

/**
 * 找出原站有、镜像文字里找不到的片段（按句/分句切分，最多 limit 条）。
 * 仅作排障示例，不单独作为门禁（片段切分对长句/动态数字不完美）。
 */
export function missingTextSamples(original: string, mirror: string, limit = 5): string[] {
  const orig = normalizeContentText(original);
  const mir = normalizeContentText(mirror);
  if (!orig || orig === mir) return [];
  const segs = orig
    .split(/[。！？!?；;，,]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const seg of segs) {
    if (mir.includes(seg)) continue;
    const clipped = seg.length > 80 ? seg.slice(0, 80) + "…" : seg;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    out.push(clipped);
    if (out.length >= limit) break;
  }
  return out;
}

/** 比较原站快照与镜像快照，产出可直接写进 mirror-report 的内容校验摘要 */
export function compareContentSnapshots(
  original: ContentSnapshot,
  mirror: ContentSnapshot,
  threshold: number,
): MirrorContentReport {
  const textSimilarity = contentTextSimilarity(original.text, mirror.text);
  const missingSamples = missingTextSamples(original.text, mirror.text);
  return {
    verified: true,
    textSimilarity,
    threshold,
    originalTextLength: Array.from(original.text).length,
    mirrorTextLength: Array.from(mirror.text).length,
    original: original.stats,
    mirror: mirror.stats,
    missingSamples,
  };
}

/** 解析 content/page-N.json；结构非法返回 null（旧任务缺失时调用方跳过内容门） */
export function parseContentSnapshot(raw: unknown): ContentSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.text !== "string") return null;
  const st = rec.stats && typeof rec.stats === "object" && !Array.isArray(rec.stats)
    ? (rec.stats as Record<string, unknown>)
    : {};
  const n = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  return {
    version: 1,
    text: normalizeContentText(rec.text),
    stats: {
      elements: n(st.elements),
      images: n(st.images),
      links: n(st.links),
      shadowRoots: n(st.shadowRoots),
    },
  };
}

export function emptyContentStats(): MirrorContentStats {
  return { ...EMPTY_STATS };
}