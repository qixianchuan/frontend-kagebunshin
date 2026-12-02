import path from "node:path";

/**
 * 决定 `kage serve` 应该托管哪个目录、入口是谁。
 *
 * 背景（实测）：`kage build` 的产物在 `<job>/out/`，而 `kage serve <job>` 原先只认归档产物的
 * `<job>/site/`，并且要求 `archive.meta.json` —— 于是「build 完想用 HTTP 预览」直接报
 * 「缺少 archive.meta.json」，而 `out/index.html` 明明就在。这里按产物类型自动选择：
 *
 * - 归档副本：`<job>/site/`，入口取 `archive.meta.json` 的 `htmlRel`（可能不是 index.html）
 * - 构建产物：`<job>/out/`，入口取 `kage.manifest.json` 的 `file`（可能带子目录，如 zh-CN/index.html）
 *
 * 两者都不存在 → null（由调用方给出可行动的错误）。
 */

export type ServeTargetKind = "site" | "out";

export interface ServeTarget {
  /** 托管根目录（绝对或相对均可，交给 serve()） */
  root: string;
  /** 访问 `/` 时返回的相对路径 */
  entry: string;
  kind: ServeTargetKind;
}

export interface ServeTargetIO {
  isDir(p: string): boolean;
  readFile(p: string): string | null;
}

/** 从 JSON 文本里安全取一个字符串字段（文件损坏/字段缺失都不该让 serve 崩） */
function pickField(text: string | null, field: string): string | null {
  if (!text) return null;
  try {
    const v = (JSON.parse(text) as Record<string, unknown>)[field];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  } catch {
    return null;
  }
}

export function pickServeTarget(
  jobDir: string,
  io: ServeTargetIO,
  entryOverride?: string,
): ServeTarget | null {
  const site = path.join(jobDir, "site");
  if (io.isDir(site)) {
    const rel = pickField(io.readFile(path.join(jobDir, "archive.meta.json")), "htmlRel");
    return { root: site, entry: entryOverride ?? rel ?? "index.html", kind: "site" };
  }

  const out = path.join(jobDir, "out");
  if (io.isDir(out)) {
    const file = pickField(io.readFile(path.join(out, "kage.manifest.json")), "file");
    return { root: out, entry: entryOverride ?? file ?? "index.html", kind: "out" };
  }

  return null;
}
