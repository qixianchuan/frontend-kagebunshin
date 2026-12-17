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
 *
 * 只读取两个已完成的归档任务目录（archive.meta.json + site/ + content/ + shots/），
 * 不需要浏览器、不联网：
 * - 页面集合：新增/删除/共同页；共同页比对文字内容快照相似度、标题、HTML 哈希；
 * - 资源集合：按 URL 比对新增/删除、状态变化，共同成功资源比对本地文件哈希；
 * - 入口页视觉：若有原站截图（entryShot / shots/1440.png），做原尺寸裁剪 + 宽高惩罚像素相似度。
 */

export interface ArchiveEntryVisualDiff {
  a: { width: number; height: number };
  b: { width: number; height: number };
  diffPixels: number;
  totalPixels: number;
  similarity: number;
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
    entryTextSimilarity: number | null;
    entryMissingSamples: string[];
    entryVisual: ArchiveEntryVisualDiff | null;
    assetsAdded: string[];
    assetsRemoved: string[];
    assetsChanged: string[];
    assetStatusChanged: string[];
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

async function entryVisualDiff(dirA: string, metaA: ArchiveMetaFile, dirB: string, metaB: ArchiveMetaFile): Promise<ArchiveEntryVisualDiff | null> {
  const shotA = path.join(dirA, typeof metaA.entryShot === "string" && metaA.entryShot ? metaA.entryShot : "shots/1440.png");
  const shotB = path.join(dirB, typeof metaB.entryShot === "string" && metaB.entryShot ? metaB.entryShot : "shots/1440.png");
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

export async function diffArchives(dirAInput: string, dirBInput: string): Promise<ArchiveDiffReport> {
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
  let entryTextSimilarity: number | null = null;
  let entryMissingSamples: string[] = [];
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
    const titleChanged = pa.title !== pb.title;
    const changed = titleChanged || (textSimilarity !== null ? textSimilarity < 99.9 : htmlChanged);
    if (changed) pagesChanged.push(key);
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
    });
    if (key === entryKey) {
      entryTextSimilarity = textSimilarity;
      entryMissingSamples = missingSamples;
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
  const assetsAdded = [...assetsB.keys()].filter((u) => !assetsA.has(u)).sort();
  const assetsRemoved = [...assetsA.keys()].filter((u) => !assetsB.has(u)).sort();
  const assetsChanged: string[] = [];
  const assetStatusChanged: string[] = [];
  for (const [url, a] of assetsA) {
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

  const entryVisual = await entryVisualDiff(dirA, metaA, dirB, metaB);

  const changed =
    !sameSite ||
    pagesAdded.length > 0 ||
    pagesRemoved.length > 0 ||
    pagesChanged.length > 0 ||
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
      entryTextSimilarity,
      entryMissingSamples,
      entryVisual,
      assetsAdded,
      assetsRemoved,
      assetsChanged,
      assetStatusChanged,
    },
    pages: diffPages,
  };
}