import { classifyAssetError } from "../util/asset-error";
import type { ArchiveByteBudgetSummary, ArchiveGateSummary, MirrorVerifyReport } from "./types";

/**
 * 镜像归档门禁与界面摘要的单一实现（第 109 轮从 Web server 抽到 core）。
 *
 * 镜像模式不跑像素评分：它原样保存原站 DOM/样式/资源，硬门是
 * **资源是否完整落盘 + 逐页画面校验是否通过**：
 * - 资源下载失败（会破图/模块缺失）或引用下载失败 → 未通过
 * - 超过 assetLimit 被跳过 → 未通过（副本不完整，必须如实说）
 * - 第 141 轮：超过 maxAssetsByType（按资源类型独立配额）被跳过 → 未通过，失败原因单独写「超过类型配额被跳过」
 * - 有镜像校验报告且未通过 → 未通过（逐页失败原因取前 5 条）
 *
 * 放在 core 的原因：CLI 与 Web 是两个消费者，门禁口径不能再各自维护一份。
 */
export function summarizeArchive(
  res: {
    htmlRel: string;
    assets: ReadonlyArray<{ status: string; url?: string; error?: string }>;
    rewrite: ArchiveSummaryInput["rewrite"];
    warnings: readonly string[];
    pages?: readonly unknown[];
    unavailablePages?: readonly string[];
    planFailures?: readonly string[];
    pageCount?: number;
    /** 第 135 轮：archive()/恢复读取传入的整站预算摘要 */
    byteBudget?: ArchiveByteBudgetSummary;
  },
  mirror?: ArchiveMirrorEvidence | null,
): ArchiveGateSummary {
  const assetsOk = res.assets.filter((a) => a.status === "ok").length;
  const assetsFail = res.assets.filter((a) => a.status === "fail").length;
  const assetsSkipped = res.assets.filter((a) => a.status === "skipped").length;
  // 第 137 轮：浏览器自动请求的 /favicon.ico 遇到源站 404/403，不能把整站判成「副本不完整」。
  // 实测一个只有 h1 + 一段文字的最小站点，HTML/CSS/画面全部正常，门禁却红在 favicon 上；
  // 大量真实站点（尤其内网文档站）本来就没有站点图标，这种误报会让门禁彻底失去信号。
  // 只放行「外部失败（4xx，除 408/429）+ URL 路径就是 /favicon.ico」，其余失败照旧判红。
  const autoFaviconFails = res.assets.filter(isAutoFaviconFailure).length;
  const gateAssetFails = Math.max(0, assetsFail - autoFaviconFails);
  const failures: string[] = [];
  if (gateAssetFails > 0 || res.rewrite.failedDownload > 0) {
    failures.push(
      `资源下载失败：${Math.max(gateAssetFails, res.rewrite.failedDownload)} 个（页面引用失败 ${res.rewrite.failedDownload} 个）`,
    );
  }
  if (assetsSkipped > 0) {
    // 第 141 轮：类型配额跳过与总上限/预算跳过分开说 —— 用户才知道该调哪个旋钮
    const typeSkipped = res.assets.filter(
      (a) => a.status === "skipped" && (a.error ?? "").startsWith("超过类型配额"),
    ).length;
    const otherSkipped = assetsSkipped - typeSkipped;
    const skipParts: string[] = [];
    if (otherSkipped > 0) skipParts.push(`超过资源上限被跳过：${otherSkipped} 个`);
    if (typeSkipped > 0) skipParts.push(`超过类型配额被跳过：${typeSkipped} 个`);
    failures.push(`${skipParts.join("；")}，副本不完整`);
  }
  if (mirror && !mirror.pass) {
    for (const f of mirror.failures.slice(0, 5)) failures.push(`画面校验未通过：${f}`);
    if (mirror.failures.length === 0) failures.push("画面校验未通过（原因未记录）");
  }
  const mirrorPages = Array.isArray(mirror?.pages) ? mirror.pages : [];
  const unavailable = new Set(res.unavailablePages);
  for (const p of mirrorPages) {
    if (p?.verified !== true && typeof p?.htmlRel === "string") unavailable.add(p.htmlRel);
  }
  const coverageFailures = [...(res.planFailures ?? [])];
  if (unavailable.size) coverageFailures.push(`未完成校验：${[...unavailable].join("、")}`);
  failures.push(...coverageFailures);
  const extraViewportsOf = (p: unknown): Array<{ pass?: unknown; verified?: unknown }> => {
    if (!p || typeof p !== "object") return [];
    const ev = (p as { extraViewports?: unknown }).extraViewports;
    return Array.isArray(ev) ? (ev as Array<{ pass?: unknown; verified?: unknown }>) : [];
  };
  const viewportsChecked = mirrorPages.reduce((n, p) => n + 1 + extraViewportsOf(p).length, 0);
  const viewportsPassed = mirrorPages.reduce((n, p) => {
    // 历史报告只保留了整页结论，不能反推主视口通过。
    if (unavailable.has(p?.htmlRel)) return n;
    const primaryPass = typeof p?.primaryPass === "boolean"
      ? Number(p.verified === true && p.primaryPass)
      : Number(isPassedPage(p));
    const extraPass = extraViewportsOf(p).filter(
      (v) => v && typeof v === "object" && v.pass === true && v.verified === true,
    ).length;
    return n + primaryPass + extraPass;
  }, 0);
  return {
    gate: { pass: failures.length === 0, failures },
    archive: {
      htmlRel: res.htmlRel,
      pages: res.pageCount ?? (Array.isArray(res.pages) && res.pages.length > 0 ? res.pages.length : 1),
      ...(unavailable.size ? { unverifiedPages: [...unavailable] } : {}),
      assetsOk,
      assetsFail,
      assetsSkipped,
      totalRefs: res.rewrite.totalRefs,
      failedDownload: res.rewrite.failedDownload,
      anchors: res.rewrite.anchors,
      anchorsLocalized: res.rewrite.anchorsLocalized,
      anchorsToOrigin: res.rewrite.anchorsToOrigin,
      ...(mirror
        ? {
            mirror: {
              verified: mirror.verified,
              pass: mirror.pass && coverageFailures.length === 0,
              pixelSimilarity: mirror.pixelSimilarity,
              images: mirror.images,
              brokenImages: mirror.brokenImages,
              fontErrors: mirror.fontErrors,
              localFailedRequests: mirror.localFailedRequests,
              localFailedUrls: mirror.localFailedUrls.slice(0, 5),
              failures: [...mirror.failures, ...coverageFailures].slice(0, 5),
              mirrorShotRel: mirror.mirrorShotRel,
              diffRel: mirror.diffRel,
              ...(typeof mirror.content?.textSimilarity === "number"
                ? {
                    contentSimilarity: mirror.content.textSimilarity,
                    contentThreshold: mirror.content.threshold,
                  }
                : {}),
              ...(mirror.remoteDeps ? { remoteDeps: mirror.remoteDeps.count } : {}),
              ...(mirrorPages.length > 0
                ? {
                    pagesChecked: mirrorPages.length,
                    pagesPassed: mirrorPages.filter((p) => isPassedPage(p) && !unavailable.has(p.htmlRel)).length,
                    viewportsChecked,
                    viewportsPassed,
                  }
                : {}),
            },
          }
        : {}),
      ...(res.byteBudget ? { byteBudget: res.byteBudget } : {}),
      warnings: [
        ...res.warnings,
        ...(autoFaviconFails > 0
          ? [`源站缺少 favicon（${autoFaviconFails} 个 4xx），未计入完整性门禁`]
          : []),
      ].slice(0, 20),
    },
  };
}

/** 自动化请求的站点图标失败（浏览器默认请求 /favicon.ico，页面通常没有显式引用） */
function isAutoFaviconFailure(a: { status: string; url?: string; error?: string }): boolean {
  if (a.status !== "fail" || !a.url) return false;
  if (classifyAssetError(a.error) !== "external") return false;
  try {
    return /\/favicon\.ico$/i.test(new URL(a.url).pathname);
  } catch {
    return false;
  }
}

interface ArchiveSummaryInput {
  rewrite: {
    htmlRewritten: number;
    htmlKeptRemote: number;
    cssFilesRewritten: number;
    totalRefs: number;
    failedDownload: number;
    anchors: number;
    anchorsLocalized: number;
    anchorsToOrigin: number;
  };
}

/** 摘要只需要这些字段；测试可传局部对象，不强制构造完整报告 */
export type ArchiveMirrorEvidence = Pick<
  MirrorVerifyReport,
  | "verified"
  | "pass"
  | "pixelSimilarity"
  | "images"
  | "brokenImages"
  | "fontErrors"
  | "localFailedRequests"
  | "localFailedUrls"
  | "failures"
  | "mirrorShotRel"
  | "diffRel"
  | "content"
  | "remoteDeps"
  | "pages"
>;

function isPassedPage(p: unknown): boolean {
  return !!p && typeof p === "object" && (p as { pass?: unknown }).pass === true && (p as { verified?: unknown }).verified === true;
}