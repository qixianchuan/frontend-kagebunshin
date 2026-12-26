import path from "node:path";
import { isInsideDir, strictRelPath } from "../util/pathsafe";

/** 只解析清单。文件存在性由执行阶段判定，避免缺失的页面被过滤掉。 */
export function buildMirrorPlan(
  meta: { pages?: unknown; sourceUrl?: unknown }, dir: string, siteDir: string, htmlRel: string, entryShotRel: string,
) {
  // 收集 meta.pages 里每页的额外视口截图与内容快照引用
  type RawPageMeta = { htmlRel?: unknown; shot?: unknown; url?: unknown; finalUrl?: unknown; extraShots?: unknown; content?: unknown };
  const rawPageList: RawPageMeta[] = Array.isArray(meta.pages)
    ? meta.pages.filter((x): x is RawPageMeta => !!x && typeof x === "object" && !Array.isArray(x))
    : [];
  const parseExtraShots = (rec: RawPageMeta | undefined): Array<{ width: number; shotRel: string }> => {
    if (!rec || !Array.isArray(rec.extraShots)) return [];
    const out: Array<{ width: number; shotRel: string }> = [];
    const seen = new Set<number>();
    for (const raw of rec.extraShots) {
      if (!raw || typeof raw !== "object") continue;
      const x = raw as { width?: unknown; shot?: unknown };
      if (typeof x.width !== "number" || !Number.isFinite(x.width) || x.width < 240 || x.width > 3840) continue;
      if (typeof x.shot !== "string" || x.shot.trim() === "") continue;
      const width = Math.floor(x.width);
      if (seen.has(width)) continue;
      let shotRel = "";
      try {
        shotRel = strictRelPath(x.shot, "", "pages[].extraShots[].shot");
      } catch {
        continue;
      }
      const abs = path.join(dir, shotRel);
      // 声明过的截图必须进入校验；缺失与损坏统一由读取分支记录失败。
      if (!isInsideDir(dir, abs)) continue;
      seen.add(width);
      out.push({ width, shotRel });
    }
    return out.sort((a, b) => a.width - b.width);
  };

  // 第 108 轮：收集所有带原站截图的归档页（入口页固定排第 0；旧任务无 pages[].shot 时只校验入口）
  const entryRec = rawPageList.find(p => p.htmlRel === htmlRel) ?? (rawPageList[0]?.htmlRel == null ? rawPageList[0] : undefined);
  const checks: Array<{
    htmlRel: string;
    shotRel: string;
    sourceUrl?: string;
    extraShots: Array<{ width: number; shotRel: string }>;
    contentRel?: unknown;
  }> = [
    {
      htmlRel,
      shotRel: entryShotRel,
      ...(typeof meta.sourceUrl === "string" ? { sourceUrl: meta.sourceUrl } : {}),
      extraShots: parseExtraShots(entryRec),
      contentRel: entryRec?.content,
    },
  ];
  const seenRel = new Set<string>([htmlRel]);
  const failures: string[] = [];
  for (const rec of rawPageList) {
    // 老版本未声明子页截图；声明过的路径则不能因文件丢失而从计划中消失。
    if (rec.shot == null || rec.htmlRel === htmlRel) continue;
    let pageRel: string;
    let shotRel: string;
    try {
      if (typeof rec.htmlRel !== "string" || typeof rec.shot !== "string") throw new Error();
      pageRel = strictRelPath(rec.htmlRel, "", "pages[].htmlRel");
      shotRel = strictRelPath(rec.shot, "", "pages[].shot");
      if (!pageRel || !shotRel || !isInsideDir(siteDir, path.join(siteDir, pageRel)) ||
          !isInsideDir(dir, path.join(dir, shotRel))) throw new Error();
    } catch {
      failures.push("子页 HTML 或截图路径非法");
      continue;
    }
    if (seenRel.has(pageRel)) continue;
    seenRel.add(pageRel);
    const srcUrl =
      typeof rec.finalUrl === "string" ? rec.finalUrl : typeof rec.url === "string" ? rec.url : undefined;
    checks.push({
      htmlRel: pageRel,
      shotRel,
      ...(srcUrl ? { sourceUrl: srcUrl } : {}),
      extraShots: parseExtraShots(rec),
      contentRel: rec.content,
    });
  }
  return { checks, failures };
}
