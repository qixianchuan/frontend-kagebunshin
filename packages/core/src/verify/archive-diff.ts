import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import type { ArchiveMetaFile } from "../artifacts/types";
import { contentTextSimilarity, missingTextSamples, parseContentSnapshot, type ContentSnapshot } from "../util/content";
import { isInsideDir } from "../util/pathsafe";

/**
 * 第 122 轮：两次镜像归档的差异对比（站点改版监控 / 回归核对）。
 * 第 123 轮增强：逐页截图视觉对比、资源忽略规则（滤掉埋点随机 query 噪声）。
 * 第 125 轮增强：共同页 extraShots 额外视口逐个视觉对比、HTML 首个差异片段摘要。
 *
 * 只读取两个已完成的归档任务目录（archive.meta.json + site/ + content/ + shots/），
 * 不需要浏览器、不联网：
 * - 页面集合：新增/删除/共同页；共同页比对文字内容快照相似度、标题、HTML 哈希、截图视觉相似度；
 * - 资源集合：按 URL 比对新增/删除、状态变化，共同成功资源比对本地文件哈希；
 * - 视觉：共同页截图（pages[].shot / entryShot）做原尺寸裁剪 + 宽高惩罚像素相似度。
 */

export interface ArchiveVisualDiff {
  a: { width: number; height: number };
  b: { width: number; height: number };
  diffPixels: number;
  totalPixels: number;
  similarity: number;
}

/** 第 122 轮导出名，保留为别名兼容 */
export type ArchiveEntryVisualDiff = ArchiveVisualDiff;

/** 第 125 轮：额外视口（如 375 移动端）的逐页截图对比 */
export interface ArchiveExtraViewportVisual {
  width: number;
  visual: ArchiveVisualDiff;
  /** 该视口视觉相似度 < 99.9 */
  visualChanged: boolean;
}

/** 第 125 轮：HTML 哈希变化时的首个差异片段摘要（无需完整 diff，便于定位改版位置） */
export interface ArchiveHtmlChangePreview {
  /** 首个差异字符偏移（两侧共同前缀长度） */
  offset: number;
  /** 变化前侧被替换片段长度（字符） */
  removedLength: number;
  /** 变化后侧新增片段长度（字符） */
  addedLength: number;
  /** 变化前后各带上下文窗口的片段（最长约 260 字符，中间差异过大时用 … 折叠） */
  before: string;
  after: string;
}

export interface ArchiveDiffOptions {
  /** 第 123 轮：忽略匹配这些正则（不区分大小写）的资源 URL，不计入新增/删除/改/状态变化 */
  ignoreAssetPatterns?: string[];
}

export interface ArchiveDiffPage {
  key: string;
  htmlRel: string;
  url: string;
  status: "added" | "removed" | "changed" | "unchanged";
  aTitle?: string;
  bTitle?: string;
  titleChanged?: boolean;
  textSimilarity?: number | null;
  missingSamples?: string[];
  htmlChanged?: boolean;
  /** 第 125 轮：HTML 哈希变化时的首个差异片段摘要（两侧 HTML 文件可读时才有） */
  htmlChange?: ArchiveHtmlChangePreview;
  /** 第 123 轮：该页主视口截图对比（两侧都有 shot 时才有） */
  visual?: ArchiveVisualDiff;
  /** 第 125 轮：该页额外视口截图对比（两侧同一 width 都有 extraShots 时才有） */
  extraVisuals?: ArchiveExtraViewportVisual[];
  /** 第 123 轮：主视口或任一额外视口视觉相似度低于 99.9（会同时使页面 status=changed） */
  visualChanged?: boolean;
}

export interface ArchiveDiffReport {
  version: 1;
  comparedAt: string;
  a: { dir: string; sourceUrl: string; title: string; capturedAt: string; pageCount: number };
  b: { dir: string; sourceUrl: string; title: string; capturedAt: string; pageCount: number };
  sameSite: boolean;
  summary: {
    changed: boolean;
    pagesAdded: string[];
    pagesRemoved: string[];
    pagesChanged: string[];
    /** 第 123 轮：有截图对比且视觉相似度 < 99.9 的页面 URL */
    pagesVisualChanged: string[];
    entryTextSimilarity: number | null;
    entryMissingSamples: string[];
    entryVisual: ArchiveVisualDiff | null;
    assetsAdded: string[];
    assetsRemoved: string[];
    assetsChanged: string[];
    assetStatusChanged: string[];
    /** 第 123 轮：命中 ignoreAssetPatterns 被忽略的资源 URL 数 */
    assetsIgnored: number;
  };
  pages: ArchiveDiffPage[];
}

function sha1(buf: Buffer): string {
  return createHash("sha1").update(buf).digest("hex");
}

function cropPng(src: PNG, w: number, h: number): PNG {
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    src.data.copy(out.data, y * w * 4, y * src.width * 4, y * src.width * 4 + w * 4);
  }
  return out;
}

async function readMeta(dir: string): Promise<ArchiveMetaFile> {
  const abs = path.resolve(dir);
  let text: string;
  try {
    text = await readFile(path.join(abs, "archive.meta.json"), "utf8");
  } catch {
    throw new Error(`无法读取 archive.meta.json：${abs}（该目录不是镜像归档任务，或归档未完成）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`archive.meta.json 不是合法 JSON：${abs}`);
  }
  const raw = parsed as Partial<ArchiveMetaFile>;
  if (typeof raw.sourceUrl !== "string" || typeof raw.htmlRel !== "string" || !Array.isArray(raw.pages)) {
    throw new Error(`不是有效的镜像归档目录（缺少 archive.meta.json 关键字段）：${abs}`);
  }
  return raw as ArchiveMetaFile;
}

async function loadSnapshot(jobDir: string, relUnknown: unknown): Promise<ContentSnapshot | null> {
  if (typeof relUnknown !== "string" || relUnknown.trim() === "") return null;
  const abs = path.join(jobDir, relUnknown);
  if (!isInsideDir(jobDir, abs)) return null;
  try {
    return parseContentSnapshot(JSON.parse(await readFile(abs, "utf8")) as unknown);
  } catch {
    return null;
  }
}

async function fileSha1Cached(abs: string, cache: Map<string, string | null>): Promise<string | null> {
  if (cache.has(abs)) return cache.get(abs) ?? null;
  let h: string | null = null;
  try {
    h = sha1(await readFile(abs));
  } catch {
    h = null;
  }
  cache.set(abs, h);
  return h;
}

async function visualDiff(
  dirA: string,
  relA: string,
  dirB: string,
  relB: string,
): Promise<ArchiveVisualDiff | null> {
  const shotA = path.join(dirA, relA);
  const shotB = path.join(dirB, relB);
  if (!isInsideDir(dirA, shotA) || !isInsideDir(dirB, shotB)) return null;
  if (!(await stat(shotA).catch(() => null)) || !(await stat(shotB).catch(() => null))) return null;
  try {
    const a = PNG.sync.read(await readFile(shotA));
    const b = PNG.sync.read(await readFile(shotB));
    const w = Math.min(a.width, b.width);
    const h = Math.min(a.height, b.height);
    if (w <= 0 || h <= 0) return null;
    const ca = cropPng(a, w, h);
    const cb = cropPng(b, w, h);
    const diffPixels = pixelmatch(ca.data, cb.data, null, w, h, { threshold: 0.1, includeAA: false });
    const totalPixels = w * h;
    const hPenalty = h / Math.max(a.height, b.height, 1);
    const wPenalty = w / Math.max(a.width, b.width, 1);
    const similarity = Math.round(Math.max(0, Math.min(100, (1 - diffPixels / totalPixels) * hPenalty * wPenalty * 100)) * 10) / 10;
    return {
      a: { width: a.width, height: a.height },
      b: { width: b.width, height: b.height },
      diffPixels,
      totalPixels,
      similarity,
    };
  } catch {
    return null;
  }
}

/** 第 125 轮：为首个差异窗口生成有界摘要（context 上下文字符，maxLen 片段最大字符） */
function windowSnippet(s: string, start: number, end: number, context: number, maxLen: number): string {
  const from = Math.max(0, start - context);
  const to = Math.min(s.length, end + context);
  let out = s.slice(from, to);
  if (out.length <= maxLen) return out;
  const half = Math.floor((maxLen - 1) / 2);
  out = `${out.slice(0, half)}…${out.slice(out.length - (maxLen - 1 - half))}`;
  return out;
}

/** 第 125 轮：计算 HTML 首个差异片段摘要（仅共同前后缀定位，不做完整行 diff） */
export function htmlChangePreview(a: string, b: string, context = 40, maxLen = 260): ArchiveHtmlChangePreview {
  const max = Math.min(a.length, b.length);
  let start = 0;
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return {
    offset: start,
    removedLength: endA - start,
    addedLength: endB - start,
    before: windowSnippet(a, start, endA, context, maxLen),
    after: windowSnippet(b, start, endB, context, maxLen),
  };
}

export async function diffArchives(
  dirAInput: string,
  dirBInput: string,
  options: ArchiveDiffOptions = {},
): Promise<ArchiveDiffReport> {
  const ignorePatterns: RegExp[] = [];
  for (const p of options.ignoreAssetPatterns ?? []) {
    try {
      ignorePatterns.push(new RegExp(p, "i"));
    } catch (e) {
      throw new Error(`ignoreAssetPatterns 正则非法：${e instanceof Error ? e.message : "未知错误"}`);
    }
  }
  const isIgnoredAsset = (url: string): boolean => ignorePatterns.some((re) => re.test(url));
  const dirA = path.resolve(dirAInput);
  const dirB = path.resolve(dirBInput);
  const [metaA, metaB] = await Promise.all([readMeta(dirA), readMeta(dirB)]);

  let sameSite = false;
  try {
    sameSite = new URL(metaA.sourceUrl).origin === new URL(metaB.sourceUrl).origin;
  } catch {
    sameSite = false;
  }

  // ---- 页面：按 finalUrl 优先 / url 建 key ----
  const pageKeyOf = (p: ArchiveMetaFile["pages"][number]): string => {
    try {
      const u = new URL(p.finalUrl || p.url);
      u.hash = "";
      return u.href;
    } catch {
      return p.finalUrl || p.url || p.htmlRel;
    }
  };
  const pagesA = new Map<string, ArchiveMetaFile["pages"][number]>();
  const pagesB = new Map<string, ArchiveMetaFile["pages"][number]>();
  for (const p of metaA.pages) pagesA.set(pageKeyOf(p), p);
  for (const p of metaB.pages) pagesB.set(pageKeyOf(p), p);

  const htmlHashCache = new Map<string, string | null>();
  const assetHashCache = new Map<string, string | null>();
  const diffPages: ArchiveDiffPage[] = [];
  const pagesAdded: string[] = [];
  const pagesRemoved: string[] = [];
  const pagesChanged: string[] = [];
  const pagesVisualChanged: string[] = [];
  let entryTextSimilarity: number | null = null;
  let entryMissingSamples: string[] = [];
  let entryVisual: ArchiveVisualDiff | null = null;
  const entryKey = metaA.pages[0] ? pageKeyOf(metaA.pages[0]) : "";

  for (const [key, pa] of pagesA) {
    if (!pagesB.has(key)) {
      pagesRemoved.push(key);
      diffPages.push({ key, htmlRel: pa.htmlRel, url: key, status: "removed", aTitle: pa.title });
    }
  }
  for (const [key, pb] of pagesB) {
    const pa = pagesA.get(key);
    if (!pa) {
      pagesAdded.push(key);
      diffPages.push({ key, htmlRel: pb.htmlRel, url: key, status: "added", bTitle: pb.title });
      continue;
    }
    const [snapA, snapB] = await Promise.all([
      loadSnapshot(dirA, pa.content),
      loadSnapshot(dirB, pb.content),
    ]);
    let textSimilarity: number | null = null;
    let missingSamples: string[] = [];
    if (snapA && snapB) {
      textSimilarity = contentTextSimilarity(snapA.text, snapB.text);
      missingSamples = missingTextSamples(snapA.text, snapB.text);
    }
    const [hashA, hashB] = await Promise.all([
      fileSha1Cached(path.join(dirA, "site", pa.htmlRel), htmlHashCache),
      fileSha1Cached(path.join(dirB, "site", pb.htmlRel), htmlHashCache),
    ]);
    const htmlChanged = hashA !== hashB;
    let htmlChange: ArchiveHtmlChangePreview | undefined;
    if (htmlChanged) {
      const absA = path.join(dirA, "site", pa.htmlRel);
      const absB = path.join(dirB, "site", pb.htmlRel);
      if (isInsideDir(dirA, absA) && isInsideDir(dirB, absB)) {
        const [htmlA, htmlB] = await Promise.all([
          readFile(absA, "utf8").catch(() => null),
          readFile(absB, "utf8").catch(() => null),
        ]);
        if (htmlA !== null && htmlB !== null) htmlChange = htmlChangePreview(htmlA, htmlB);
      }
    }
    const titleChanged = pa.title !== pb.title;
    const shotA = pa.shot ?? (pa.htmlRel === metaA.htmlRel ? metaA.entryShot : null);
    const shotB = pb.shot ?? (pb.htmlRel === metaB.htmlRel ? metaB.entryShot : null);
    const visual = shotA && shotB ? await visualDiff(dirA, shotA, dirB, shotB) : null;
    const extraVisuals: ArchiveExtraViewportVisual[] = [];
    const extraA = new Map((pa.extraShots ?? []).map((s) => [s.width, s.shot]));
    const extraB = new Map((pb.extraShots ?? []).map((s) => [s.width, s.shot]));
    for (const width of [...extraA.keys()].filter((w) => extraB.has(w)).sort((x, y) => x - y)) {
      const sA = extraA.get(width)!;
      const sB = extraB.get(width)!;
      const v = await visualDiff(dirA, sA, dirB, sB);
      if (v) extraVisuals.push({ width, visual: v, visualChanged: v.similarity < 99.9 });
    }
    const visualChanged = (visual !== null && visual.similarity < 99.9) || extraVisuals.some((v) => v.visualChanged);
    const changed = titleChanged || visualChanged || (textSimilarity !== null ? textSimilarity < 99.9 : htmlChanged);
    if (changed) pagesChanged.push(key);
    if (visualChanged) pagesVisualChanged.push(key);
    diffPages.push({
      key,
      htmlRel: pb.htmlRel,
      url: key,
      status: changed ? "changed" : "unchanged",
      aTitle: pa.title,
      bTitle: pb.title,
      titleChanged,
      textSimilarity,
      ...(missingSamples.length > 0 ? { missingSamples } : {}),
      htmlChanged,
      ...(htmlChange ? { htmlChange } : {}),
      ...(visual ? { visual } : {}),
      ...(extraVisuals.length > 0 ? { extraVisuals } : {}),
      ...(visualChanged ? { visualChanged: true } : {}),
    });
    if (key === entryKey) {
      entryTextSimilarity = textSimilarity;
      entryMissingSamples = missingSamples;
      entryVisual = visual;
    }
  }
  // 若入口 key 没有命中（例如 B 侧入口换了 URL），用 htmlRel 对齐再算一次
  if (entryTextSimilarity === null && metaA.pages[0]) {
    const entryRel = metaA.htmlRel;
    const found = diffPages.find((p) => p.htmlRel === entryRel && typeof p.textSimilarity === "number");
    if (found) {
      entryTextSimilarity = found.textSimilarity ?? null;
      entryMissingSamples = found.missingSamples ?? [];
    }
  }

  // ---- 资源：按 URL 集合 + 共同成功资源文件哈希 ----
  const assetsA = new Map<string, { status: string; localPath?: string }>();
  const assetsB = new Map<string, { status: string; localPath?: string }>();
  for (const a of metaA.assets ?? []) assetsA.set(a.url, a);
  for (const a of metaB.assets ?? []) assetsB.set(a.url, a);
  const ignoredAssetUrls = new Set<string>();
  for (const u of new Set([...assetsA.keys(), ...assetsB.keys()])) {
    if (isIgnoredAsset(u)) ignoredAssetUrls.add(u);
  }
  const assetsAdded = [...assetsB.keys()]
    .filter((u) => !assetsA.has(u) && !ignoredAssetUrls.has(u))
    .sort();
  const assetsRemoved = [...assetsA.keys()]
    .filter((u) => !assetsB.has(u) && !ignoredAssetUrls.has(u))
    .sort();
  const assetsChanged: string[] = [];
  const assetStatusChanged: string[] = [];
  for (const [url, a] of assetsA) {
    if (ignoredAssetUrls.has(url)) continue;
    const b = assetsB.get(url);
    if (!b) continue;
    if (a.status !== b.status) assetStatusChanged.push(url);
    if (a.status === "ok" && b.status === "ok" && a.localPath && b.localPath) {
      const [ha, hb] = await Promise.all([
        fileSha1Cached(path.join(dirA, "site", a.localPath), assetHashCache),
        fileSha1Cached(path.join(dirB, "site", b.localPath), assetHashCache),
      ]);
      if (ha !== hb) assetsChanged.push(url);
    }
  }
  assetsChanged.sort();
  assetStatusChanged.sort();

  // 入口换了 URL 时上面按 entryKey 没命中：回退直接比较 entryShot 截图
  if (entryVisual === null) {
    const shotA = metaA.entryShot || "shots/1440.png";
    const shotB = metaB.entryShot || "shots/1440.png";
    entryVisual = await visualDiff(dirA, shotA, dirB, shotB);
  }

  const changed =
    !sameSite ||
    pagesAdded.length > 0 ||
    pagesRemoved.length > 0 ||
    pagesChanged.length > 0 ||
    pagesVisualChanged.length > 0 ||
    assetsAdded.length > 0 ||
    assetsRemoved.length > 0 ||
    assetsChanged.length > 0 ||
    assetStatusChanged.length > 0 ||
    (entryVisual !== null && entryVisual.similarity < 99.9);

  return {
    version: 1,
    comparedAt: new Date().toISOString(),
    a: {
      dir: dirA,
      sourceUrl: metaA.sourceUrl,
      title: metaA.title,
      capturedAt: metaA.capturedAt,
      pageCount: metaA.pageCount ?? metaA.pages.length,
    },
    b: {
      dir: dirB,
      sourceUrl: metaB.sourceUrl,
      title: metaB.title,
      capturedAt: metaB.capturedAt,
      pageCount: metaB.pageCount ?? metaB.pages.length,
    },
    sameSite,
    summary: {
      changed,
      pagesAdded,
      pagesRemoved,
      pagesChanged,
      pagesVisualChanged,
      entryTextSimilarity,
      entryMissingSamples,
      entryVisual,
      assetsAdded,
      assetsRemoved,
      assetsChanged,
      assetStatusChanged,
      assetsIgnored: ignoredAssetUrls.size,
    },
    pages: diffPages,
  };
}