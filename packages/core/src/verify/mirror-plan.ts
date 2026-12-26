import path from "node:path";
import { isInsideDir, strictRelPath } from "../util/pathsafe";

type RawPage = { htmlRel?: unknown; shot?: unknown; url?: unknown; finalUrl?: unknown; extraShots?: unknown; content?: unknown };
type PageCheck = {
  htmlRel: string;
  shotRel: string;
  sourceUrl?: string;
  contentRel?: unknown;
  extraShots: Array<{ width: number; shotRel: string }>;
};

function relativeFile(root: string, value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return;
  try {
    const rel = strictRelPath(value, "");
    if (rel && isInsideDir(root, path.join(root, rel))) return rel;
  } catch {
    // 统一由调用方记录清单错误，不把未校验的路径交给文件系统。
  }
}

function extraShots(dir: string, page: string, raw: unknown, failures: string[]): PageCheck["extraShots"] {
  if (raw === undefined) return [];
  const shots = new Map<number, string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const width: unknown = item?.width;
      const shot = relativeFile(dir, item?.shot);
      if (typeof width === "number" && Number.isInteger(width) && width >= 240 && width <= 3840 && shot && !shots.has(width)) {
        shots.set(width, shot);
      }
    }
  }
  if (!Array.isArray(raw) || shots.size !== raw.length) failures.push(`${page}：子视口声明非法（宽度、截图路径或重复项）`);
  return Array.from(shots, ([width, shotRel]) => ({ width, shotRel })).sort((a, b) => a.width - b.width);
}

/** 对照唯一页面清单，而非截图数量：旧版子页可能没有截图。 */
export function buildMirrorPlan(
  meta: { pages?: unknown; pageCount?: unknown; sourceUrl?: unknown },
  dir: string, siteDir: string, htmlRel: string, entryShotRel: string,
) {
  const failures: string[] = [];
  const pages = new Map<string, RawPage>();
  if (Array.isArray(meta.pages)) {
    for (const [index, row] of meta.pages.entries()) {
      const rec: RawPage | undefined = row && typeof row === "object" && !Array.isArray(row) ? row : undefined;
      const rel = index === 0 && rec && rec.htmlRel === undefined ? htmlRel : relativeFile(siteDir, rec?.htmlRel);
      if (!rec || !rel || pages.has(rel)) {
        failures.push(`页面清单第 ${index + 1} 项非法或重复`);
        continue;
      }
      pages.set(rel, rec);
    }
    if (!pages.has(htmlRel)) failures.push("页面清单缺少入口页");
  } else if (meta.pages !== undefined) failures.push("页面清单格式非法");
  const count = meta.pages === undefined ? 1 : pages.size;
  if (meta.pageCount !== undefined && (meta.pageCount !== count || count < 1)) {
    failures.push(`归档页数不一致：清单包含 ${count} 个有效页面`);
  }
  const entry = pages.get(htmlRel);
  if (!relativeFile(dir, entryShotRel)) {
    failures.push("入口截图路径非法");
    entryShotRel = "shots/1440.png";
  }
  const checks: PageCheck[] = [{
    htmlRel, shotRel: entryShotRel, contentRel: entry?.content,
    ...(typeof meta.sourceUrl === "string" ? { sourceUrl: meta.sourceUrl } : {}),
    extraShots: extraShots(dir, htmlRel, entry?.extraShots, failures),
  }];
  for (const [rel, rec] of pages) {
    if (rel === htmlRel) continue;
    const extras = extraShots(dir, rel, rec.extraShots, failures);
    if (rec.shot === undefined && !extras.length) continue;
    const shotRel = relativeFile(dir, rec.shot);
    if (!shotRel) {
      failures.push(`${rel}：子页截图路径非法或缺失`);
      continue;
    }
    const sourceUrl = typeof rec.finalUrl === "string" ? rec.finalUrl : rec.url;
    checks.push({ htmlRel: rel, shotRel, extraShots: extras, contentRel: rec.content,
      ...(typeof sourceUrl === "string" ? { sourceUrl } : {}) });
  }
  return { checks, failures, entryShotDeclared: entry?.shot !== undefined || checks[0]!.extraShots.length > 0 };
}
