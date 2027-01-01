#!/usr/bin/env node
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { capture } from "./capture/capture";
import { archive } from "./capture/archive";
import { serve } from "./capture/serve";
import { diff } from "./verify/gap";
import { health } from "./verify/health";
import { assessFeasibility } from "./verify/feasibility";
import { analyzeRebuildPlan, renderRebuildMarkdown } from "./plan/rebuild-plan";
import { isErrorStatus, errorStatusLabel } from "./util/page-status";
import { pickEntryFile } from "./util/entry-file";
import { compareCaptures, type ConsistencyResult } from "./verify/consistency";
import { preflight } from "./capture/preflight";
import { rm } from "node:fs/promises";
import { type TranspileResult } from "./codegen/transpile";
import { extractDesignSystem } from "./distill/tokens";
import { CaptureResultSchema, loadCapture } from "./ir/schema";
import type { Alert } from "./util/alerts";
import { parseArgs, findUnknownFlags, KNOWN_FLAGS, lev } from "./util/args";
import { resolveJobDir, resolveServeDir } from "./util/jobdir";
import { pickServeTarget } from "./util/serve-target";
import { checkCaptureUrl } from "./util/url";
import { normalizeQueryParamPatterns } from "./util/query";
import {
  RESOURCE_TYPES,
  countTypeQuotaSkipped,
  formatTypeQuotaLimits,
  type ResourceType,
} from "./util/resource-type";
import { verifyJob } from "./verify/verify";
import { verifyMirror } from "./verify/mirror-verify";
import { diffArchives, type ArchiveDiffReport } from "./verify/archive-diff";
import type { VerifyReport } from "./verify/report";
import { mobileBuildRequest, runBuild, runCapture, type BuildRequest, type CaptureRequest } from "./pipeline";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function parseViewport(input: string | undefined, fallback: { width: number; height: number }) {
  if (!input) return fallback;
  const m = /^(\d+)x(\d+)$/i.exec(input);
  if (!m || !m[1] || !m[2]) throw new Error(`视口格式错误：${input}（应为 1440x900）`);
  const width = Number(m[1]);
  const height = Number(m[2]);
  // 0 宽/0 高能「跑通」但采出来的 rect 全是错的（实测 0x0 时页面按最小宽度布局，
  // 拿到 480px 宽的盒子却标着 758 的 scrollWidth），必须在入口拦住。
  if (width <= 0 || height <= 0) throw new Error(`视口尺寸必须为正：${input}`);
  return { width, height };
}

/** 毫秒参数：非数字或负数一律报错，不要静默传 NaN（NaN 会让等待逻辑立刻返回） */
function parseMs(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (value === "true") throw new Error(`--${name} 需要一个毫秒值，例如 --${name} 700`);
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} 必须是非负数字，收到：${value}`);
  return n;
}

/** `kage archive --pages N`：同域多页抓取上限（1~50 的整数；默认 1 = 只抓入口页） */
function parsePages(value: string | undefined): number {
  if (value === undefined) return 1;
  if (!/^\d+$/.test(value)) throw new Error(`--pages 需要 1~50 的整数，收到：${value}`);
  const n = Number(value);
  if (n < 1 || n > 50) throw new Error(`--pages 需要 1~50 的整数，收到：${value}`);
  return n;
}

/**
 * `--tokens` 是布尔开关：出现即开启，也可显式 `--tokens false` 关闭。
 * 默认关闭——令牌替换会改变产物文本，若默认开，所有既有 A/B 对照与
 * 逐字节基线都会失效。
 */
function parseTokens(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value === "true" || value === "") return true;
  if (value === "false") return false;
  throw new Error(`--tokens 只接受 true 或 false，收到：${value}`);
}

/** `--flow` 布尔开关：**默认开启**（R23 起）。`--flow false` 可关闭（做 A/B 对照/排查用）。 */
function parseFlow(value: string | undefined): boolean {
  if (value === undefined) return true;
  if (value === "true" || value === "") return true;
  if (value === "false") return false;
  throw new Error(`--flow 只接受 true 或 false，收到：${value}`);
}

/**
 * 把 CLI flags 归一化成构建请求。
 *
 * 这里是 **唯一** 一处把 flags 翻译成强类型选项的地方。之前 build /
 * build-mobile / all 三个命令各写一遍，加 `tokens` 开关时只同步了两处，
 * 移动端被漏掉——这类漏改在参数块复制时几乎是必然的。
 */
function buildRequestFromFlags(flags: Record<string, string | undefined>): Omit<BuildRequest, "jobDir"> {
  return {
    css: (flags.css as "inline" | "file" | undefined) ?? "file",
    ...(flags["css-dir"] === undefined ? {} : { cssDir: flags["css-dir"] }),
    ...(flags.name === undefined ? {} : { fileName: flags.name }),
    layout: parseLayout(flags.layout),
    tokens: parseTokens(flags.tokens),
    flow: parseFlow(flags.flow),
  };
}

/**
 * 把 CLI flags 归一化成采集请求。
 *
 * 不含 `onProgress`：回调是展示层的事，`capture` 与 `all` 两个命令对进度
 * 的呈现方式可能不同，由各自在调用处补。
 */
function captureRequestFromFlags(url: string, flags: Record<string, string | undefined>): CaptureRequest {
  return {
    url,
    ...(flags.out === undefined ? {} : { outRoot: flags.out }),
    ...(flags.channel === undefined ? {} : { channel: flags.channel }),
    viewport: parseViewport(flags.viewport, { width: 1440, height: 900 }),
    mobileViewport: parseViewport(flags.mobile, { width: 375, height: 812 }),
    settleMs: parseMs(flags.settle, 700, "settle"),
  };
}

function formatTokensLine(t: { enabled: boolean; replaced: number; vars: number; byDomain: Record<string, number> }): string {
  if (!t.enabled) return "  off（字面值）";
  const dom = Object.entries(t.byDomain).map(([k, v]) => `${k} ${v}`).join(" / ");
  return `  on（替换 ${t.replaced} 处 / 变量 ${t.vars} 个${dom ? " / " + dom : ""}）`;
}

/** 库层 `ArchiveOptions.assetLimit` 的默认值（CLI 帮助与解析共用同一数字，避免两处漂移） */
const DEFAULT_ASSET_LIMIT = 400;

/**
 * 第 144 轮：`kage archive --max-assets N`——资源下载总数上限（1~5000 的整数）。
 *
 * 库层 `ArchiveOptions.assetLimit` 一直是 400，但 CLI 从没暴露过它（只有 Web 的
 * `KAGE_ARCHIVE_ASSET_LIMIT` 能调）——命令行用户想少下点资源只能改代码。
 * 校验放在网络预检之前：写错立即失败，不启动浏览器、不留空任务目录。
 * 范围上限 5000 与 Web `KAGE_ARCHIVE_ASSET_LIMIT` 保持一致。
 */
function parseMaxAssets(value: string | undefined): number {
  if (value === undefined) return DEFAULT_ASSET_LIMIT;
  if (value === "true" || value.trim() === "") {
    throw new Error("--max-assets 需要一个 1~5000 的整数，例如 --max-assets 300");
  }
  const n = /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > 5000) {
    throw new Error(`--max-assets 需要 1~5000 的整数，收到：${value}`);
  }
  return n;
}

/**
 * 布局模式：`flex`（默认，推断不通的容器自动回落绝对定位）| `absolute`（平铺对照臂）。
 *
 * 非法值必须报错而不是静默回落：D4 的放行结论建立在 A/B 对照上，
 * 用户手滑写成 `--layout abs` 却静默拿到 flex 产物，会得到一份「以为在对照、
 * 其实两次都是 flex」的假结论。宁可报错让他改对。
 *
 * 注意 `absolute` **不是回到 D3 的安全网**：T01 改了剪枝判据，
 * 它只能退回「D4 内部的平铺形态」，回不到 D3 的产物。
 */
function parseLayout(value: string | undefined): "flex" | "absolute" {
  if (value === undefined) return "flex";
  if (value === "true") {
    throw new Error("--layout 需要一个值：absolute 或 flex（例如 --layout absolute）");
  }
  if (value !== "flex" && value !== "absolute") {
    throw new Error(`--layout 只接受 absolute 或 flex，收到：${value}`);
  }
  return value;
}

/** 第 120 轮：解析 --verify-viewports（逗号分隔的额外校验视口宽度；off/none 关闭） */
function parseVerifyViewports(value: string | undefined): number[] | undefined {
  if (value === undefined) return undefined;
  if (value === "true" || value.trim() === "") {
    throw new Error("--verify-viewports 需要宽度列表，例如 375 或 375,768；关闭请写 off");
  }
  if (/^(off|none)$/i.test(value.trim())) return [];
  const out: number[] = [];
  for (const part of value.split(",")) {
    const t = part.trim();
    if (!/^\d+$/.test(t)) throw new Error(`--verify-viewports 只接受 240~3840 的整数宽度，收到：${part}`);
    const n = Number(t);
    if (!Number.isInteger(n) || n < 240 || n > 3840) {
      throw new Error(`--verify-viewports 只接受 240~3840 的整数宽度，收到：${part}`);
    }
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** 第 121 轮：解析 --depth（最大链接深度，0~50） */
function parseDepth(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (value === "true" || value.trim() === "") {
    throw new Error("--depth 需要 0~50 的整数，例如 --depth 1");
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 50) {
    throw new Error(`--depth 需要 0~50 的整数，收到：${value}`);
  }
  return n;
}

/** 第 121 轮：解析单条路径正则旗标（--include/--exclude） */
function parsePathPattern(value: string | undefined, flag: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (value === "true" || value.trim() === "") {
    throw new Error(`${flag} 需要一个路径正则，例如 ${flag} "^/docs/"`);
  }
  try {
    new RegExp(value, "i");
  } catch (e) {
    throw new Error(`${flag} 正则非法：${e instanceof Error ? e.message : "未知错误"}`);
  }
  return [value];
}

/** 第 130 轮：解析 --ignore-query-params（逗号分隔参数名，精确名或末尾 * 通配） */
function parseIgnoreQueryParams(value: string): string[] {
  if (value === "true" || value.trim() === "") {
    throw new Error("--ignore-query-params 需要参数名列表，例如 utm_*,spm,from");
  }
  const parts = value.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  if (parts.length === 0) {
    throw new Error("--ignore-query-params 需要参数名列表，例如 utm_*,spm,from");
  }
  try {
    return normalizeQueryParamPatterns(parts);
  } catch (e) {
    throw new Error(`--ignore-query-params 非法：${e instanceof Error ? e.message : "未知错误"}`);
  }
}

/** 解析字节预算（支持 B/KB/MB/GB 后缀，按 1024 进制）；flag 用于报错与示例 */
function parseMaxBytes(value: string, flag = "--max-bytes"): number {
  if (value === "true" || value.trim() === "") {
    throw new Error(`${flag} 需要字节大小，例如 10MB / 512KB / 1048576`);
  }
  const m = /^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)?$/i.exec(value.trim());
  if (!m?.[1]) throw new Error(`${flag} 格式错误：${value}（示例：10MB / 512KB / 1048576）`);
  const unit = (m[2] ?? "B").toUpperCase();
  const mult = unit === "GB" ? 1024 ** 3 : unit === "MB" ? 1024 ** 2 : unit === "KB" ? 1024 : 1;
  const bytes = Math.floor(Number(m[1]) * mult);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new Error(`${flag} 必须为正整数且不超过安全整数：${value}`);
  }
  return bytes;
}

/**
 * 第 141 轮：解析 `--max-type-assets image=20,font=4`（按资源类型独立配额）。
 *
 * 类型必须是 RESOURCE_TYPES 之一；数量必须是 ≥1 的整数；同一类型重复写直接报错
 * （避免「后者静默覆盖前者」这种看起来生效、实际只认一个的坑）。
 */
function parseTypeAssets(value: string | undefined): Partial<Record<ResourceType, number>> | undefined {
  if (value === undefined) return undefined;
  if (value === "true" || value.trim() === "") {
    throw new Error(
      `--max-type-assets 需要「类型=数量」列表，例如 image=20,font=4（可选类型：${RESOURCE_TYPES.join("/")}）`,
    );
  }
  const out: Partial<Record<ResourceType, number>> = {};
  for (const rawPart of value.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq < 0) {
      throw new Error(`--max-type-assets 格式错误：${part}（应为 类型=数量，如 image=20,font=4）`);
    }
    const type = part.slice(0, eq).trim();
    const numText = part.slice(eq + 1).trim();
    if (!(RESOURCE_TYPES as readonly string[]).includes(type)) {
      throw new Error(`--max-type-assets 未知资源类型：${type}（可选：${RESOURCE_TYPES.join("/")}）`);
    }
    if (Object.prototype.hasOwnProperty.call(out, type)) {
      throw new Error(`--max-type-assets 重复的类型：${type}`);
    }
    const n = /^\d+$/.test(numText) ? Number(numText) : Number.NaN;
    if (!Number.isSafeInteger(n) || n < 1) {
      throw new Error(`--max-type-assets ${type} 需要 ≥1 的整数，收到：${numText || "（空）"}`);
    }
    out[type as ResourceType] = n;
  }
  if (Object.keys(out).length === 0) {
    throw new Error("--max-type-assets 需要「类型=数量」列表，例如 image=20,font=4");
  }
  return out;
}

/** 第 123 轮：解析 --ignore-asset（compare 忽略匹配的资源 URL 正则） */
function parseIgnoreAsset(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  if (value === "true" || value.trim() === "") {
    throw new Error("--ignore-asset 需要一个资源 URL 正则，例如 --ignore-asset \"hm\\.gif|analytics\"");
  }
  try {
    new RegExp(value, "i");
  } catch (e) {
    throw new Error(`--ignore-asset 正则非法：${e instanceof Error ? e.message : "未知错误"}`);
  }
  return [value];
}

/** 第 120 轮：解析 --content-threshold（0~100） */
function parseContentThreshold(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (value === "true" || value.trim() === "") {
    throw new Error("--content-threshold 需要 0~100 的数字，例如 95");
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new Error(`--content-threshold 需要 0~100 的数字，收到：${value}`);
  }
  return n;
}

/**
 * 布局统计行的统一格式（`build` 与 `build-mobile` 共用，避免两处措辞漂移）。
 *
 * gross（leftTopSaved）与 net（netDeclDelta）必须同时出现：
 * gross 只算省下的 left+top，会把「column + 2 item」的容器算成「省了 4 条」，
 * 而它实际要多写 5 条（display/flex-direction/gap/padLeft/padTop），是净亏的。
 * 只报 gross 会让人误以为收拢必然划算。
 */
function formatLayoutLine(layout: TranspileResult["layout"]): string {
  if (layout.mode === "absolute") return "  absolute（未推断）";
  const net = layout.netDeclDelta;
  return (
    `  flex（容器 ${layout.containersConverted} / 进流 ${layout.itemsInFlow} / ` +
    `省下 left-top ${layout.leftTopSaved} / 净声明 ${net > 0 ? "+" : ""}${net}）` +
    (layout.lossyContainers > 0 ? `  净亏容器 ${layout.lossyContainers}` : "")
  );
}


/**
 * 打印非致命问题。
 *
 * 按 code 聚合而不是逐条刷屏：反爬站可能产生几百条同类告警，
 * 逐条打印会淹没真正要看的信息。聚合后「哪类几条 + 一个样本」足够定位。
 */
/**
 * 打印验收报告的分区域明细与未达标项。
 *
 * 打印顺序有讲究：**按差异率降序**——第一条就是「最该去看的地方」。
 * 报告的价值不是给个总分，而是回答「哪里坏了」。
 */
function printReport(r: VerifyReport, jobDir: string): void {
  const sd = r.structureDetail;
  console.log(`
  综合评分  ${r.total}（${r.grade}）  视觉 ${r.breakdown.visual.toFixed(3)}  结构 ${sd ? sd.total.toFixed(3) : "未算"}
${sd ? `            （节点保留 ${sd.retention.toFixed(2)} / 结构组织 ${sd.organization.toFixed(2)}）` : ""}${
    r.contentGate
      ? `\n  内容完整性门禁 ${r.contentGate.pass ? "✔ 通过" : "✖ 未通过（缺字/缺图，像素分不能作为交付依据）：" + r.contentGate.failures.join("；")}`
      : ""
  }

  分区域（按差异率降序，差异越大越该先看）:
    区域      位置        高度     权重   差异率    均分   可判定
${r.regions
  .map(
    (g) =>
      `    ${g.label.padEnd(8)}  y=${String(g.rect.y).padStart(5)}  ${String(g.rect.h).padStart(6)}  ${String(g.weight).padStart(4)}  ${(g.ratio * 100).toFixed(2).padStart(6)}%  ${String(g.score).padStart(5)}  ${g.judgeable < 0.999 ? (g.judgeable * 100).toFixed(0) + "%（含不可还原）" : "100%"}`,
  )
  .join("\n")}

  差异热点   ${r.hotspots.length} 处（4×4 块连通聚合，可供热力图定位）
  未达标项   资产缺失 ${r.issues.asset} · 不可还原 ${r.issues.unrecoverable}${
    r.issues.style === null ? " · 样式/结构偏差：需节点级归因（下一轮）" : ""
  }
  // 不能硬编码 "jobs/"：--out 可能指向别的根（模拟试用里报告路径缺了 trial\ 前缀，却是全链路唯一打印的路径）
  完整报告  ${path.relative(process.cwd(), path.join(jobDir, "out", "report.json"))}`);
}

function printAlerts(alerts: readonly Alert[]): void {
  if (alerts.length === 0) return;
  const groups = new Map<string, { count: number; level: string; message: string; sample?: string }>();
  for (const a of alerts) {
    const hit = groups.get(a.code);
    if (hit) hit.count++;
    else groups.set(a.code, { count: 1, level: a.level, message: a.message, sample: a.detail });
  }
  console.log(`\n⚠ 非致命问题 ${alerts.length} 条：`);
  for (const [code, g] of groups) {
    const mark = g.level === "error" ? "✖" : "·";
    console.log(`  ${mark} ${g.message} ×${g.count}   (${code})`);
    if (g.sample) console.log(`      e.g. ${g.sample}`);
  }
}

/**
 * 校验 URL 并返回归一化 href。
 *
 * 与 capture() 内部的校验是同一份实现（util/url），这里只是提前拦一次，
 * 好让用户看到 CLI 的友好提示而不是一层层抛上来的异常栈。
 */
function requireUrl(raw: string | undefined, usage: string): string {
  if (!raw) throw new Error(`缺少 URL。用法：${usage}`);
  const checked = checkCaptureUrl(raw);
  if (!checked.ok) throw new Error(checked.reason ?? "URL 校验失败");
  return checked.href;
}

/** 支持 `--job latest` 或直接给 jobs/xxx 路径；移动端构建要求 capture-mobile.json 存在 */
async function resolveJob(input: string | undefined, outRoot: string | undefined, snapshot: string) {
  return resolveJobDir(input, outRoot ?? "jobs", snapshot);
}

const HELP = `
kage — 前端影分身之术 CLI

用法：
  kage capture <url> [选项]     采集页面 → jobs/<id>/capture.json + 截图 + 素材
  kage archive <url> [选项]     扒源码：渲染后 outerHTML + 全部资源原样存档（引用路径重写为本地）
  kage compare <jobA> <jobB>    两次镜像归档差异对比（改版监控：页面/文字/资源/入口画面）
  kage serve <job> [--port]       本地托管归档产物（ES Module 需 HTTP）
  kage diff <基准job> <重建job>    内化差距：扒源码基准 vs 重建产物，量化丢了什么
  kage health [--url <url>]        全站真实体检：现场原站 vs 产物内容保真度
  kage build [jobs/<id>|latest] 直译成 out/index.html（默认 flex 布局）
  kage build-mobile [jobs/<id>|latest]  移动端直译成 out-mobile/
  kage tokens [jobs/<id>|latest]   提取设计令牌 → design-system.json
  kage all <url> [选项]         一条龙：采集 → 直译 → 像素比对

选项：
  --out <dir>        任务根目录（任务落在 <dir>/<id>/，产物在其 out/ 下；默认 jobs）
  --channel <name>   浏览器：chrome | msedge | 留空用内置 chromium
  --viewport <WxH>   首屏视口（默认 1440x900）
  --mobile <WxH>     移动端视口（默认 375x812）
  --settle <ms>      稳定等待（默认 700）
  --pages <n>        archive 同域多页抓取上限（1~50 的整数，默认 1 = 只抓入口页）
  --include <regex>  archive 只抓路径匹配的同源链接（对 pathname 匹配；默认不限）
  --exclude <regex>  archive 跳过路径匹配的同源链接（优先于 --include）
  --depth <n>        archive 最大链接深度（0 = 只抓入口页；默认不限）
  --no-sitemap       archive 多页时不尝试同源 robots.txt / sitemap.xml 候选
  --keep-query       archive 多页去重/导航本地化区分 query（默认按 origin+pathname 去重忽略 query；keepQuery 下参数按名排序比较）
  --ignore-query-params <names>  keepQuery 下忽略的 query 参数（逗号分隔，精确名或末尾 * 通配，如 utm_*,spm）
  --max-bytes <size> archive 资源总字节预算（CSS+资源写盘总大小，如 10MB / 512KB；超出记 skipped=超过总字节预算）
  --max-assets <n>   archive 资源下载数量上限（1~5000 的整数，默认 400；超出记 skipped=超过资源上限）
  --max-archive-bytes <size> archive 整站归档总字节预算（截图+内容快照+页面 HTML+资源，如 50MB / 2GB；入口页必需内容优先，超出跳过可选内容并告警）
  --max-type-assets <type=n,...> archive 按资源类型独立配额（如 image=20,font=4；类型 image/font/style/script/media/other；超出记 skipped=超过类型配额，不占总资源上限名额）
  --keep-scripts     archive 保留原站脚本与交互（默认冻结脚本：快照已执行过，避免二次注入）
  --json             compare 以 JSON 输出完整对比报告（含逐页/逐资源增删改）
  --ignore-asset <regex> compare 忽略匹配的资源 URL（不区分大小写；滤掉 hm.gif?rnd= 等埋点噪声，可多选写 a|b）
  --verify-viewports <list> archive 额外校验视口宽度（逗号分隔，默认 375；off/none 关闭多视口）
  --content-threshold <n>   archive 镜像文字内容相似度阈值（0~100，默认 95）
  --css <mode>       样式输出：file（index.html + css/style.css，默认）| inline
  --css-dir <name>   CSS 目录名（默认 css）
  --name <file>      输出文件名，如 aboutus.html（默认按路由：/ → index.html，/about → about.html）
  --layout <mode>    布局：flex（默认，把等距对齐的兄弟还原成 flex + gap，推断不通自动回落）
                          | absolute（D3 旧行为，全平铺绝对定位；用于 A/B 对照与回退）
  --flow             混排文字流式渲染（**默认开**，R23 起）。<p>文字<code>代码</code></p>
                     这类混排段落不再丢字；--flow false 可关闭（A/B 对照用）
  --tokens           设计令牌化：padding-top:16px → var(--space-4)（默认关）
  --no-verify        仅采集+直译，不做比对

  kage plan <jobDir>  生成改造蓝图 REBUILD.md（骨架/组件/令牌/局限，给 AI 做组件化）

示例：
  npm run kage -- all https://example.com
  npm run kage -- build latest
  npm run kage -- build latest --layout absolute     # 回退到 D3 平铺产物
  npm run kage -- compare <jobA> <jobB> [--json]      # 两次归档差异对比（改版监控）
`;

async function summarizeCapture(dir: string): Promise<void> {
  const { readFile } = await import("node:fs/promises");
  const parsed = CaptureResultSchema.safeParse(
    JSON.parse(await readFile(path.join(dir, "capture.json"), "utf8")),
  );
  if (!parsed.success) {
    console.error("\n✖ 采集结果不符合 IR schema：");
    for (const issue of parsed.error.issues.slice(0, 6)) {
      console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
    }
    process.exitCode = 2;
    return;
  }
  const r = parsed.data;
  const ok = r.assets.filter((a) => a.status === "ok").length;
  const fail = r.assets.filter((a) => a.status === "fail").length;
  const skip = r.assets.filter((a) => a.status === "skipped").length;
  const jsonSize = (await stat(path.join(dir, "capture.json"))).size;
  const shots = await Promise.all(
    Object.values(r.shots).map(async (p) => ({ p, size: (await stat(path.join(dir, p))).size })),
  );
  const risks = r.risks.reduce<Record<string, number>>((acc, x) => {
    acc[x.kind] = (acc[x.kind] ?? 0) + 1;
    return acc;
  }, {});
  const riskText = Object.keys(risks).length
    ? Object.entries(risks).map(([k, v]) => `${k}×${v}`).join(" ")
    : "无";

  console.log(`
✔ ${r.meta.title || "(无标题)"}  ${r.meta.finalUrl}
  编码      ${r.meta.charset}    DPR ${r.meta.dpr}    页面 ${r.meta.scrollWidth}×${r.meta.scrollHeight}
  节点      ${r.stats.nodeCount}   (剪掉不可见 ${r.stats.hiddenCount})
  素材      ${r.assets.length}  成功 ${ok} / 失败 ${fail} / 跳过 ${skip}
  截图      ${shots.map((s) => `${path.basename(s.p)} ${formatBytes(s.size)}`).join("  ")}
  状态      HTTP ${r.meta.httpStatus ?? "?"}${(r.meta.httpStatus ?? 0) >= 400 ? "  ⚠ 这是错误页，分身没有意义" : ""}
  风险      ${riskText}
  耗时      total ${r.meta.timings.total ?? 0}ms
  产物      ${dir}   capture.json ${formatBytes(jsonSize)}`);

  // 可做性预判：采集后立刻告诉用户「这份克隆能做到什么程度」。
  // 为什么放在采集之后而不是开工之前：纯 Canvas 站的 URL 往往看不出，
  // 而 capture.json 里的 canvas/iframe 面积占比是硬证据（recon-and-rating §1「先证否架构假设」）。
  printFeasibility(assessFeasibility(r));
}

/** 把可做性预判打成一段人可读的提示（good 只一行，caution/poor 带建议） */
function printFeasibility(f: ReturnType<typeof assessFeasibility>): void {
  const label = f.verdict === "good" ? "适合克隆" : f.verdict === "caution" ? "谨慎可用" : "不建议克隆";
  console.log(`\n  可做性    ${label}（${f.score}/100）`);
  for (const reason of f.reasons) console.log(`    · ${reason}`);
  if (f.verdict !== "good") {
    for (const a of f.advice) console.log(`    → ${a}`);
  }
}

/** 第 122 轮：把两次归档差异报告打印成人可读摘要（完整逐页明细走 --json） */
function printArchiveDiff(r: ArchiveDiffReport): void {
  const s = r.summary;
  const list = (items: string[], max = 4): string => {
    if (items.length === 0) return "无";
    const head = items.slice(0, max).join("、");
    return items.length > max ? `${head} 等 ${items.length} 项` : head;
  };
  const pct = (n: number | null): string => (n === null ? "不可比（缺少内容快照）" : `${n}%`);
  const unchanged = r.pages.filter((p) => p.status === "unchanged").length;
  console.log(
    `\n${s.changed ? "⚠" : "✔"} 归档对比${s.changed ? "：检测到变化" : "：未检测到变化"}`,
  );
  console.log(`  A ${r.a.sourceUrl}   ${r.a.capturedAt}   页面 ${r.a.pageCount}`);
  console.log(`  B ${r.b.sourceUrl}   ${r.b.capturedAt}   页面 ${r.b.pageCount}   同站 ${r.sameSite ? "是" : "否"}`);
  console.log(
    `  页面 ${r.a.pageCount} → ${r.b.pageCount}：新增 ${s.pagesAdded.length} / 删除 ${s.pagesRemoved.length} / 变化 ${s.pagesChanged.length} / 未变 ${unchanged}`,
  );
  if (s.pagesAdded.length) console.log(`    新增：${list(s.pagesAdded)}`);
  if (s.pagesRemoved.length) console.log(`    删除：${list(s.pagesRemoved)}`);
  if (s.pagesChanged.length) console.log(`    变化：${list(s.pagesChanged)}`);
  if (s.pagesVisualChanged.length) console.log(`    视觉变化：${list(s.pagesVisualChanged)}`);
  console.log(`  入口文字相似度 ${pct(s.entryTextSimilarity)}`);
  if (s.entryMissingSamples.length) {
    console.log(`    新版缺失示例：${s.entryMissingSamples.slice(0, 3).map((x) => `「${x}」`).join(" ")}`);
  }
  if (s.entryVisual) {
    const v = s.entryVisual;
    console.log(
      `  入口画面相似度 ${v.similarity}%  差异像素 ${v.diffPixels}/${v.totalPixels}  A ${v.a.width}×${v.a.height} / B ${v.b.width}×${v.b.height}`,
    );
  } else {
    console.log("  入口画面相似度 不可比（缺少两侧截图）");
  }
  console.log(
    `  资源：新增 ${s.assetsAdded.length} / 删除 ${s.assetsRemoved.length} / 内容变化 ${s.assetsChanged.length} / 状态变化 ${s.assetStatusChanged.length}`,
  );
  if (s.assetsAdded.length) console.log(`    新增资源：${list(s.assetsAdded, 3)}`);
  if (s.assetsRemoved.length) console.log(`    删除资源：${list(s.assetsRemoved, 3)}`);
  if (s.assetsChanged.length) console.log(`    内容变化资源：${list(s.assetsChanged, 3)}`);
  if (s.assetsIgnored > 0) console.log(`    已忽略资源（--ignore-asset）：${s.assetsIgnored} 项`);
}

async function main(): Promise<void> {
  // ⛔ 未知旗标必须 FATAL（R65）。先于任何解析动作，避免"打错一个字母 → 静默忽略 → 全绿"。
  // 实测：`kage build <job> --tokenz` 曾退出码 0、令牌化没开、报告只显示「令牌 off」。
  // 提示里做 did-you-mean，直接说出最接近的合法旗标。
  const unknown = findUnknownFlags(process.argv.slice(2));
  if (unknown.length > 0) {
    const all = [...KNOWN_FLAGS];
    const suggest = (bad: string): string => {
      const n = bad.replace(/^--/, "");
      // 编辑距离最小者（只做一次插入/删除/替换的近似，足够抓拼写错误）
      let best = "";
      let bestD = Infinity;
      for (const k of all) {
        const d = lev(n, k);
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      return bestD <= 3 ? `  是不是想写 --${best}？` : "";
    };
    console.error(`\n✖ 未知参数：${unknown.join(" ")}`);
    for (const u of unknown) {
      const sg = suggest(u);
      if (sg) console.error(sg);
    }
    console.error(`\n可用参数见：npm run kage -- --help`);
    process.exitCode = 1;
    return;
  }
  const { cmd, rest, flags } = parseArgs(process.argv.slice(2));

  if (!cmd || cmd === "help" || flags.help) {
    console.log(HELP);
    return;
  }

  if (cmd === "capture") {
    const url = requireUrl(rest[0], "kage capture <url>");
    const out = await runCapture(captureRequestFromFlags(url, flags));
    await summarizeCapture(out.dir);
    printAlerts(out.alerts);
    return;
  }

  if (cmd === "archive") {
    // 扒源码：把渲染后的 outerHTML + 全部资源原样存下来，引用路径重写为本地。
    // 与 capture（几何反推重建）是两条互补路线，见 docs/26。
    const url = requireUrl(rest[0], "kage archive <url>");
    // 第 131 轮代码评审：先完成全部本地参数解析/校验，再发起网络预检（避免参数写错却先发请求/留空目录）
    const viewportArg = flags.viewport === undefined ? undefined : parseViewport(flags.viewport, { width: 1440, height: 900 });
    const maxPagesArg = parsePages(flags.pages);
    const includeArg = flags.include === undefined ? undefined : parsePathPattern(flags.include, "--include");
    const excludeArg = flags.exclude === undefined ? undefined : parsePathPattern(flags.exclude, "--exclude");
    const depthArg = flags.depth === undefined ? undefined : parseDepth(flags.depth);
    const ignoreQueryParamsArg =
      flags["ignore-query-params"] === undefined ? undefined : parseIgnoreQueryParams(flags["ignore-query-params"]);
    if (ignoreQueryParamsArg !== undefined && !flags["keep-query"]) {
      throw new Error("--ignore-query-params 需要与 --keep-query 一起使用");
    }
    const maxBytesArg = flags["max-bytes"] === undefined ? undefined : parseMaxBytes(flags["max-bytes"]);
    const maxArchiveBytesArg =
      flags["max-archive-bytes"] === undefined
        ? undefined
        : parseMaxBytes(flags["max-archive-bytes"], "--max-archive-bytes");
    // 第 141 轮：按资源类型独立配额（同样在网络预检之前校验，写错立即失败不触网）
    const maxTypeAssetsArg = parseTypeAssets(flags["max-type-assets"]);
    // 第 144 轮：资源总数上限（缺省 400；非法值同样在预检之前失败）
    const maxAssetsArg = parseMaxAssets(flags["max-assets"]);
    const verifyViewportsArg = flags["no-verify"]
      ? []
      : flags["verify-viewports"] === undefined
        ? undefined
        : parseVerifyViewports(flags["verify-viewports"]);
    // 第 121 轮：CLI archive 也先识别反爬/挑战页（只拦 challenge，其它错误页仍按原逻辑归档+告警）
    const pre = await preflight(url, 15_000);
    if (!pre.ok && pre.blockedBy === "challenge") {
      throw new Error(`${pre.reason}。${pre.advice}`);
    }
    const out = await archive({
      url,
      ...(flags.out === undefined ? {} : { outRoot: flags.out }),
      ...(flags.channel === undefined ? {} : { channel: flags.channel }),
      ...(viewportArg === undefined ? {} : { viewport: viewportArg }),
      maxPages: maxPagesArg,
      assetLimit: maxAssetsArg,
      ...(includeArg === undefined ? {} : { includePaths: includeArg }),
      ...(excludeArg === undefined ? {} : { excludePaths: excludeArg }),
      ...(depthArg === undefined ? {} : { maxDepth: depthArg }),
      ...(flags["no-sitemap"] ? { useSitemap: false } : {}),
      ...(flags["keep-query"] ? { keepQuery: true } : {}),
      ...(ignoreQueryParamsArg === undefined ? {} : { ignoreQueryParams: ignoreQueryParamsArg }),
      ...(maxBytesArg === undefined ? {} : { maxTotalBytes: maxBytesArg }),
      ...(maxArchiveBytesArg === undefined ? {} : { maxArchiveBytes: maxArchiveBytesArg }),
      ...(maxTypeAssetsArg === undefined ? {} : { maxAssetsByType: maxTypeAssetsArg }),
      ...(flags["keep-scripts"] ? { keepScripts: true } : {}),
      ...(verifyViewportsArg === undefined ? {} : { verifyViewports: verifyViewportsArg }),
      onProgress: (msg) => console.log(`  · ${msg}`),
    });
    // 错误页要在标题行就点破，而不是埋在 warning 列表里（R58）。
    // 实测：抓 404 地址会「成功」归档 71KB 的 404 页，用户看到「✔ 源稿归档」以为完成了。
    const isErr = isErrorStatus(out.meta.httpStatus);
    console.log(`\n${isErr ? "⚠" : "✔"} 源稿归档 → ${out.htmlPath}${isErr ? "   ← 注意：这是错误页" : ""}`);
    const errSuffix = isErr ? `  ${errorStatusLabel(out.meta.httpStatus)}` : "";
    console.log(`  标题 ${out.meta.title}   HTTP ${out.meta.httpStatus ?? "-"}${errSuffix}   HTML ${(out.meta.htmlBytes / 1024).toFixed(0)}KB   页面 ${out.pages.length}`);
    const extraPages = out.pages.slice(1, 6).map((p) => p.htmlRel).join("、");
    if (extraPages) console.log(`  同域页面 ${extraPages}${out.pages.length > 6 ? " …" : ""}`);
    const okA = out.assets.filter((a) => a.status === "ok").length;
    const failA = out.assets.filter((a) => a.status === "fail").length;
    console.log(`  资源 成功 ${okA} / 失败 ${failA}   external CSS ${out.cssCount}   inline style ${out.inlineStyleCount}`);
    if (maxTypeAssetsArg) {
      // 第 141 轮：用了类型配额就报出每类跳过了多少，否则用户只看到「完整性未通过」不知道跳过发生在哪
      const typeSkipped = countTypeQuotaSkipped(out.assets);
      const detail = Object.keys(typeSkipped.byType)
        .map((k) => `${k} ${typeSkipped.byType[k]}`)
        .join(" / ");
      console.log(
        `  类型配额 ${formatTypeQuotaLimits(maxTypeAssetsArg)}：跳过 ${typeSkipped.total} 个${detail ? `（${detail}）` : ""}`,
      );
    }
    if (out.byteBudget) {
      const bb = out.byteBudget;
      console.log(
        `  总字节预算 ${bb.limit} B：已用 ${bb.usedBytes} B，跳过截图 ${bb.skippedShots} 张 / 子页 ${bb.skippedPages} 页 / 资源 ${bb.skippedResources} 个`,
      );
    }
    // 必须报「一共扫了多少」+「其中多少是本想抓但抓失败的」：
    // 只报「本地化 / 保留远程」时，0/0 与 30/0 看不出区别（gate-case-design §3.1）。
    const rw = out.rewrite;
    const failNote = rw.failedDownload > 0 ? `  ⚠ 其中 ${rw.failedDownload} 处下载失败会破图` : "";
    console.log(
      `  引用重写 共扫 ${rw.totalRefs} 处 → 本地化 ${rw.htmlRewritten} / 保留远程 ${rw.htmlKeptRemote}${failNote}   CSS 文件 ${rw.cssFilesRewritten}`,
    );
    const anchorNote =
      rw.anchorsToOrigin > 0
        ? `（其中 ${rw.anchorsToOrigin} 处同源页面未归档，已指回原站）`
        : "";
    console.log(`  导航链接 ${rw.anchors} 处 → 产物内可打开 ${rw.anchorsLocalized} / 指回原站 ${rw.anchorsToOrigin}${anchorNote}`);
    if (!flags["no-verify"]) {
      console.log(`  正在校验本地镜像与原站画面/内容一致性…`);
      const contentThreshold = parseContentThreshold(flags["content-threshold"]);
      const mv = await verifyMirror(out.dir, {
        ...(flags.channel === undefined ? {} : { channel: flags.channel }),
        ...(contentThreshold === undefined ? {} : { contentThreshold }),
      });
      const mvPages = mv.pages ?? [];
      const mvPageNote = mvPages.length > 1 ? `  页面 ${mvPages.filter((p) => p.pass).length}/${mvPages.length}` : "";
      const mvContentNote = mv.content ? `  文字相似度 ${mv.content.textSimilarity}%` : "";
      const viewportTotal = mvPages.reduce((n, p) => n + 1 + (p.extraViewports?.length ?? 0), 0);
      const viewportPassed = mvPages.reduce(
        (n, p) =>
          n +
          (p.pass && p.verified ? 1 : 0) +
          (p.extraViewports ?? []).filter((v) => v.pass && v.verified).length,
        0,
      );
      const mvViewportNote = viewportTotal > mvPages.length ? `  视口 ${viewportPassed}/${viewportTotal}` : "";
      console.log(
        `  镜像校验 ${mv.pass ? "✔ 通过" : "✖ 未通过"}  画面相似度 ${mv.pixelSimilarity}%${mvContentNote}${mvViewportNote}  破图 ${mv.brokenImages}/${mv.images}  字体失败 ${mv.fontErrors}  本地请求失败 ${mv.localFailedRequests}${mvPageNote}`,
      );
      if (!mv.pass) {
        for (const f of mv.failures.slice(0, 5)) console.log(`    · ${f}`);
      }
    }
    console.log(`  本地预览：npm run kage -- serve ${path.basename(out.dir)}（ES Module 需 HTTP，file:// 会被 CORS 拦）`);
    if (out.warnings.length) {
      console.log(`\n⚠ 提示 ${out.warnings.length} 条：`);
      for (const w of out.warnings.slice(0, 5)) console.log(`  · ${w}`);
    }
    return;
  }

  if (cmd === "compare") {
    // 第 122 轮：两次镜像归档差异对比（改版监控），只读本地任务目录，不联网/不开浏览器。
    const aArg = rest[0];
    const bArg = rest[1];
    if (!aArg || !bArg) {
      throw new Error("用法：kage compare <jobA> <jobB> [--out <任务根目录>] [--json]");
    }
    const outRoot = flags.out ?? "jobs";
    const [dirA, dirB] = await Promise.all([
      resolveJobDir(aArg, outRoot, "archive.meta.json"),
      resolveJobDir(bArg, outRoot, "archive.meta.json"),
    ]);
    const ignorePatterns = parseIgnoreAsset(flags["ignore-asset"]);
    const report = await diffArchives(
      dirA,
      dirB,
      ignorePatterns === undefined ? {} : { ignoreAssetPatterns: ignorePatterns },
    );
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printArchiveDiff(report);
    }
    return;
  }

  if (cmd === "serve") {
    // 托管归档产物（ES Module 必须走 HTTP，见 serve.ts 顶部说明）
    const jobArg = rest[0];
    if (!jobArg) throw new Error("用法：kage serve <jobDir|latest> [--port 8080]");
    const { existsSync, statSync, readFileSync } = await import("node:fs");
    // 兼容直接传 site/out 目录（旧用法）
    const asDir = jobArg.replace(/\\/g, "/").replace(/\/+$/, "");
    const target = asDir.endsWith("/site") || asDir.endsWith("/out")
      ? { root: jobArg, entry: flags.entry ?? "index.html", kind: asDir.endsWith("/site") ? "site" as const : "out" as const }
      : pickServeTarget(
          await resolveServeDir(jobArg, flags.out ?? "jobs"),
          {
            isDir: (p) => existsSync(p) && statSync(p).isDirectory(),
            readFile: (p) => (existsSync(p) ? readFileSync(p, "utf8") : null),
          },
          flags.entry,
        );
    if (!target) {
      throw new Error(
        `该任务没有可托管的产物（需要 site/ 或 out/）\n` +
          `  · 归档副本：kage archive <url>（产物在 <job>/site/）\n` +
          `  · 构建产物：kage build <job>（产物在 <job>/out/）`,
      );
    }
    // 站点根必须存在 —— 否则服务会白起、用户打开是 404（实测坑：不存在的 job 也照启动）
    if (!existsSync(target.root)) {
      throw new Error(`站点根不存在：${target.root}`);
    }
    const port = flags.port === undefined ? 8080 : Number(flags.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`--port 必须是 0~65535 的整数，收到：${flags.port}`);
    }
    const h = await serve(target.root, { port, entry: target.entry });
    console.log(`\n✔ 已在本地托管${target.kind === "site" ? "归档副本" : "构建产物"}`);
    console.log(`  站点根  ${target.root}`);
    console.log(`  入口    ${target.entry}`);
    console.log(`  访问    ${h.url}`);
    console.log(`  停止    Ctrl+C\n`);
    // 阻塞：让服务常驻直到用户 Ctrl+C
    await new Promise<void>((resolve) => {
      process.on("SIGINT", () => {
        h.close().then(() => {
          console.log("\n已停止。");
          resolve();
        });
      });
    });
    return;
  }

  if (cmd === "diff") {
    // 内化差距：扒源码基准 vs 重建产物（见 verify/gap.ts 顶部说明为何不复用 fidelity）
    const baseJob = rest[0];
    const rebuiltJob = rest[1];
    if (!baseJob || !rebuiltJob) {
      throw new Error("用法：kage diff <基准job(archive产物)> <重建job> [--base-html guide/xx.html] [--rebuilt-entry xx.html]");
    }
    const baseDir = path.join(await resolveJobDir(baseJob, flags.out ?? "jobs", "archive.meta.json"), "site");
    const { existsSync } = await import("node:fs");
    const { readFile: rf } = await import("node:fs/promises");
    const baseMetaPath = path.join(path.dirname(baseDir), "archive.meta.json");
    if (!existsSync(baseMetaPath)) {
      throw new Error(
        `基准 job 不存在或不是归档产物：${baseMetaPath}\n` +
          `  · 先跑：kage archive <url>（生成 <job>/site/ + archive.meta.json）`,
      );
    }
    let baseMeta: { htmlRel?: string };
    try {
      baseMeta = JSON.parse(await rf(baseMetaPath, "utf8")) as { htmlRel?: string };
    } catch (e) {
      throw new Error(`基准 archive.meta.json 解析失败（文件损坏？）：${baseMetaPath} —— ${e instanceof Error ? e.message : ""}`);
    }
    const rebuiltDir = path.join(await resolveJobDir(rebuiltJob, flags.out ?? "jobs", "capture.json"), flags["rebuilt-sub"] ?? "out");
    const baseHtmlRel = flags["base-html"] ?? baseMeta.htmlRel ?? "index.html";
    // 重建侧入口：**默认从产物的 kage.manifest.json 读**（R63）。
    // 原来硬编码 "index.html" —— 而 build 产物按路由命名（`zh-CN/index.html` /
    // `quick-start.html`），于是 `kage diff a b` 必然报「重建入口不存在」，
    // 用户得自己去翻 manifest 再手敲 --rebuilt-entry。实测踩到。
    let rebuiltEntry = flags["rebuilt-entry"];
    if (!rebuiltEntry) {
      let man: string | null = null;
      try {
        man = await readFile(path.join(rebuiltDir, "kage.manifest.json"), "utf8");
      } catch {
        /* 老产物无 manifest */
      }
      rebuiltEntry = pickEntryFile(man);
    }
    console.log(`\n基准 ${baseDir} :: ${baseHtmlRel}`);
    console.log(`重建 ${rebuiltDir} :: ${rebuiltEntry}\n`);
    const r = await diff({ baseSiteDir: baseDir, baseHtmlRel, rebuiltDir, rebuiltEntry });

    const pad = (s: string | number, n: number) => String(s).padStart(n);
    console.log("维度".padEnd(12) + pad("基准", 8) + pad("重建", 8) + "   判定");
    console.log("-".repeat(64));
    for (const d of r.dims) {
      const v = d.verdict === "ok" ? "✓ 对齐" : d.verdict === "missing" ? "✗ 丢失" : d.verdict === "inflated" ? "⚠ 偏多" : "— 不适用";
      console.log(d.name.padEnd(12) + pad(d.base, 8) + pad(d.rebuilt, 8) + `   ${v}  ${d.note}`);
    }
    console.log("-".repeat(64));
    console.log(`文字字符覆盖率 ${(r.textCharCoverage * 100).toFixed(1)}%   内化完成度 ${r.completeness}%`);
    console.log("");
    for (const line of r.summary) console.log(`  ${line.startsWith("内化") || line.startsWith("重建") ? "" : "• "}${line}`);
    return;
  }

  if (cmd === "health") {
    // 全站真实体检（现场原站 vs 本地产物的内容保真度）
    const { readFile } = await import("node:fs/promises");
    const cfgPath = flags.sites ?? "fixtures/regression.json";
    let sites: Array<{ id: string; url: string }>;
    if (flags.url) {
      sites = [{ id: flags.url.replace(/https?:\/\//, "").slice(0, 20), url: flags.url }];
    } else {
      const { existsSync } = await import("node:fs");
      if (!existsSync(cfgPath)) throw new Error(`站点配置文件不存在：${cfgPath}（可用 --sites <file> 指定，或 --url <url> 测单站）`);
      let cfg: { sites: Array<{ id: string; url: string }> };
      try {
        cfg = JSON.parse(await readFile(cfgPath, "utf8")) as { sites: Array<{ id: string; url: string }> };
      } catch (e) {
        throw new Error(`站点配置 ${cfgPath} 解析失败（不是合法 JSON？）：${e instanceof Error ? e.message : ""}`);
      }
      sites = cfg.sites;
    }
    const rep = await health({ sites, channel: flags.channel, onProgress: (m) => console.log(`  · ${m}`) });
    // null（不适用）显示「—」；数字加 %；NaN 也显示「—」（防 ratio 计算异常时输出 NaN%）
    const cell = (v: number | null): string => (v === null || Number.isNaN(v) ? "—" : `${v}%`);
    const pad = (s: string, n: number) => s.padStart(n);
    console.log(
      "\n站点".padEnd(15) + pad("文字", 7) + pad("字符", 7) + pad("SVG", 7) + pad("图片", 7) + pad("交互", 7) + pad("保真", 7) + "  缺口",
    );
    console.log("-".repeat(74));
    const feasTag = (v?: string): string =>
      v === "poor" ? "  ⛔不建议克隆" : v === "caution" ? "  ⚠谨慎可用" : "";
    for (const r of rep.rows) {
      if (r.error) { console.log(r.id.padEnd(15) + " " + r.error); continue; }
      console.log(
        r.id.padEnd(15) + pad(cell(r.text), 7) + pad(cell(r.charCoverage), 7) + pad(cell(r.svg), 7) + pad(cell(r.img), 7) + pad(cell(r.interactive), 7) + pad(cell(r.fidelity), 7) + "  " + r.deficits.join(","),
      );
      if (r.feasibility && r.feasibility !== "good") console.log("".padEnd(15) + feasTag(r.feasibility));
    }
    console.log("-".repeat(74));
    const avg = rep.avgFidelity === null ? "无成功样本" : `平均保真 ${rep.avgFidelity}%`;
    console.log(`${avg} · 低于阈值 ${rep.belowThreshold} 站 · 失败 ${rep.failed} 站`);
    if (rep.warnings.length) for (const w of rep.warnings) console.log(`⚠ ${w}`);
    return;
  }

  if (cmd === "build-mobile") {
    const dir = await resolveJob(rest[0], flags.out, "capture-mobile.json");
    // 移动端与桌面的差异只在这里声明（snapshot + outSuffix），不再复制整块参数
    const res = await runBuild(mobileBuildRequest(dir, buildRequestFromFlags(flags)));
    const size = (await stat(res.htmlPath)).size;
    console.log(`
✔ 移动端直译  ${res.htmlPath}
  视口      375
  元素      ${res.renderedCount}
  布局${formatLayoutLine(res.layout)}
  体积      ${formatBytes(size)}`);
    printAlerts(res.alerts);
    return;
  }

  if (cmd === "tokens") {
    const dir = await resolveJob(rest[0], flags.out, "capture.json");
    const raw = loadCapture(await readFile(path.join(dir, "capture.json"), "utf8"), path.join(dir, "capture.json"));
    const ds = extractDesignSystem(raw.nodes, { source: raw.meta.finalUrl });
    const outPath = path.join(dir, "design-system.json");
    await writeFile(outPath, JSON.stringify(ds, null, 2), "utf8");

    const st = ds.meta.strategy.spacing;
    console.log(`
✔ 令牌提取  ${outPath}
  间距策略  ${st.mode}（全量命中 ${(st.coverage * 100).toFixed(1)}% / top5 ${(st.top5Coverage * 100).toFixed(1)}%，栅格 ${st.base}px）
  颜色      ${ds.colors.length} 个（中性 ${ds.meta.strategy.color.neutralCount} / 品牌族 ${ds.meta.strategy.color.brandFamilies}）
  字体      ${ds.typography.length} 档
  间距      ${ds.spacing.length} 个
  圆角      ${ds.radius.length} 个
  阴影      ${ds.shadows.length} 个`);
    if (ds.spacing.length) console.log(`  间距值    ${ds.spacing.map((s) => s.value).join("  ")}`);
    if (ds.typography.length) {
      console.log(`  字阶      ${ds.typography.map((t) => `${t.role}:${t.size}`).join(" ")}`);
    }
    return;
  }

  if (cmd === "plan") {
    // 改造蓝图：把「一堆等宽 div」整理成「AI 能读的组件清单」。
    // 输入只有本地快照 + 可选的设计令牌，不依赖任何外部服务（对比 dify 那类方案）。
    const dir = await resolveJob(rest[0], flags.out, "capture.json");
    const capPath = path.join(dir, "capture.json");
    const raw = loadCapture(await readFile(capPath, "utf8"), capPath);

    // 设计系统：优先复用已有的 design-system.json（kage tokens 的产物），否则现场提取
    let ds = null;
    try {
      ds = JSON.parse(await readFile(path.join(dir, "design-system.json"), "utf8"));
    } catch {
      ds = extractDesignSystem(raw.nodes, { source: raw.meta.finalUrl });
    }
    // 产物是否真的用了 var(--*)？直接看 css 里有没有
    let tokensEnabled = false;
    try {
      const css = await readFile(path.join(dir, "out", "css", "style.css"), "utf8");
      tokensEnabled = /var\(--/.test(css);
    } catch {
      /* 无 CSS（inline 模式）或未构建 */
    }

    const plan = analyzeRebuildPlan(raw, ds);
    const md = renderRebuildMarkdown(plan, tokensEnabled);
    const outPath = path.join(dir, "REBUILD.md");
    await writeFile(outPath, md, "utf8");

    console.log(`\n✔ 改造蓝图  ${outPath}`);
    console.log(`  源站      ${plan.sourceUrl}`);
    console.log(`  页面      ${plan.page.width}×${plan.page.height}  节点 ${plan.nodeCount}（${plan.evidence.withClass} 个带原站类名）`);
    console.log(`  骨架      ${plan.skeleton.length} 个区块`);
    console.log(`  组件候选  ${plan.components.length} 组${plan.components.length ? `（Top：${plan.components.slice(0, 3).map((c) => `${c.name}×${c.count}`).join(" / ")}）` : ""}`);
    console.log(`  令牌      ${tokensEnabled ? "产物已启用 var(--*)" : "未启用（可跑 kage build <job> --tokens）"}`);
    console.log(`  已知局限  ${plan.limitations.length} 条（见文档第四节）`);
    return;
  }

  if (cmd === "build") {
    const dir = await resolveJob(rest[0], flags.out, "capture.json");
    const res = await runBuild({ ...buildRequestFromFlags(flags), jobDir: dir });
    const size = (await stat(res.htmlPath)).size;
    console.log(`
✔ 直译完成  ${res.htmlPath}
  路由      ${res.route} → ${res.fileName}
  元素      ${res.renderedCount} 个（顶层 ${res.topLevelCount} 块，剪掉无像素节点 ${res.prunedCount}）
  布局${formatLayoutLine(res.layout)}
  令牌${formatTokensLine(res.tokens)}
  CSS       ${res.cssPath ? path.relative(dir, res.cssPath) + "（" + res.cssRuleCount + " 条规则）" : "内联"}
  素材引用  本地 ${res.localAssetRefs}  远程 ${res.remoteAssetRefs}
  体积      ${res.fileName} ${formatBytes(size)}`);
    printAlerts(res.alerts);
    return;
  }

  if (cmd === "all") {
    const url = requireUrl(rest[0], "kage all <url>");
    // ⛔ 采集前预检（R70，scope-and-fingerprint §2 步骤 1/3 的 X 分项）。
    // 一次完整采集实测 3.7s（小站）~20s+（复杂站），会在发现「这是 404」之前
    // 先启动浏览器、滚整页、下素材、截两次图。一次 GET 就能提前拦掉。
    console.log(`\n  · 采集前预检…`);
    const pre = await preflight(url);
    console.log(`  ${pre.ok ? "✔" : "✖"} ${pre.reason}`);
    if (!pre.ok) {
      console.error(`\n✖ 预检未通过，已停止（未启动浏览器、未下载任何资源）`);
      console.error(`  ${pre.advice}`);
      process.exitCode = 4;
      return;
    }
    // 采集参数走同一个归一化函数，不再与 capture 命令各写一遍
    const out = await capture({
      ...captureRequestFromFlags(url, flags),
      onProgress: (msg) => console.log(`  · ${msg}`),
    });
    await summarizeCapture(out.dir);

    const res = await runBuild({ ...buildRequestFromFlags(flags), jobDir: out.dir });
    console.log(
      `\n✔ 直译 ${res.route} → ${res.fileName}（${res.renderedCount} 个元素，本地素材 ${res.localAssetRefs}）`,
    );
    console.log(`  布局${formatLayoutLine(res.layout)}`);
    printAlerts(out.alerts);
    printAlerts(res.alerts);

    if (flags["no-verify"]) return;

    // ---- 双抓一致性（R68，scope-and-fingerprint §2 步骤 2）----
    // 判级树把「双抓内容级差异」列为 D 类信号：那意味着确定性验收彻底断裂
    // （你克隆的是抓到的那一版，对其他访问者不成立）。
    // 本仓原先所有可做性信号都来自**一次**采集，这个问题从来没被问过。
    // 成本：多一次采集（约 2-5s）。放在 verify 之前，因为它可能直接改变结论的可信度。
    console.log(`\n  · 双抓一致性（同 URL 再采一次，比内容是否稳定）…`);
    let consistency: ConsistencyResult | null = null;
    const tmpRoot = path.join(out.dir, ".recheck");
    try {
      const second = await capture({ ...captureRequestFromFlags(url, flags), outRoot: tmpRoot });
      consistency = compareCaptures(out.result, second.result);
      const mark = consistency.verdict === "content" ? "✖" : consistency.verdict === "token" ? "~" : "✔";
      console.log(`  ${mark} ${consistency.reason}`);
      // ⛔ 纪律 2：指纹不同 = 不可比，先报这个，再说内容结论
      if (!consistency.comparable) {
        console.log(`  ⚠ 不可比：${consistency.incomparableReason}`);
        console.log(`     内容比较的结论（${consistency.verdict}）在这种情况下不可采信，应重采`);
      }
      // ⛔ 纪律 2：指纹不同 = 不可比，先报这个，再说内容结论
      if (!consistency.comparable) {
        console.log(`  ⚠ 不可比：${consistency.incomparableReason}`);
        console.log(`     内容比较的结论（${consistency.verdict}）在这种情况下不可采信，应重采`);
      }
      if (consistency.verdict === "content") {
        console.log(`  ⚠ ${consistency.advice}`);
        for (const s of consistency.samples) console.log(`     · ${s}`);
      }
    } catch (e) {
      // 第二次采集失败不该让整条流水线挂掉 —— 但要如实说「没测成」，不假装一致
      console.log(`  ⚠ 双抓未完成（${e instanceof Error ? e.message.split("\n")[0]!.slice(0, 80) : "未知错误"}）—— 内容稳定性本次未经检验`);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }

    console.log(`\n  · 渲染分身并比对…`);
    const v = await verifyJob(out.dir, {
      ...(flags.channel === undefined ? {} : { channel: flags.channel }),
      determinismCheck: true,
    });
    // ⛔ 非空帧前置条件（R71）：两侧白屏时分数是假绿，不能算通过。
    const blank = v.blankFrames.hasBlank;
    const pass = v.score >= 75 && !blank;
    console.log(`
${pass ? "✔" : "✖"} 还原度 ${v.score}   （差异像素 ${v.diffPixels} / ${v.totalPixels}，${(v.ratio * 100).toFixed(2)}%）
  原图      ${v.originalSize.width}×${v.originalSize.height}
  分身      ${v.renderSize.width}×${v.renderSize.height}
  对比      ${path.join(out.dir, "out", "diff.png")}
  Gate 1    要求 ≥75 —— ${pass ? "通过" : blank ? "未通过（空帧）" : "未通过，按规划应回去补采集，不要往下写生成"}`);
    if (blank) console.log(`  ⛔ 空帧   ${v.blankFrames.reason}\n           ${v.blankFrames.advice}`);

    // ⛔ 确定性结论必须让用户看见（R67）：分数可复现才是分数，不可复现就只是个带小数点的随机数。
    if (v.determinism) {
      const d = v.determinism;
      if (d.pass) {
        console.log(`  可复现   ✔ 同产物渲染两次 0 像素差（同侧自检通过）`);
      } else {
        console.log(`  可复现   ✖ 同产物渲染两次差 ${d.secondDiffPixels} 像素 —— 分数含噪声，不可当作门用`);
      }
    }
    printReport(v.report, out.dir);
    if (!pass) process.exitCode = 3;
    // 内容完整性硬门（第 102 轮）：像素过了 75 但缺字/缺图 -> 非零退出，不当作可交付
    else if (v.report.contentGate && !v.report.contentGate.pass) {
      console.log(`  ⛔ 内容完整性门禁未通过：像素分 ${v.score} 不等于内容完整，按此任务验收为未通过`);
      process.exitCode = 5;
    }
    return;
  }

  console.error(`未知命令：${cmd}\n`);
  console.log(HELP);
  process.exitCode = 1;
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`\n✖ ${msg}`);
  process.exitCode = 1;
});
