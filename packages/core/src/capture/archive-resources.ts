import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkAssetUrl } from "../util/urlguard";
import { isRetryableAssetError } from "../util/asset-error";
import { createInFlightLedger, type InFlightLedger } from "../util/bytes";
import { iterCssUrls } from "../util/cssurl";
import { abortError, throwIfAborted } from "../util/abort";
import {
  classifyResourceType,
  normalizeMaxAssetsByType,
  type ResourceType,
} from "../util/resource-type";

/**
 * 镜像归档的资源图下载器（第 110 轮从 capture/archive.ts 抽出）。
 *
 * ## 边界
 *
 * 输入是「页面抓取阶段收集好的引用」：HTML 属性/内联样式/网络监听合并后的 tasks、
 * external CSS 列表、inline `<style>` 文本，以及一个把 URL 映射到 site/ 相对路径的
 * `localRelFor`。输出是 `assets` 清单与 `cssLocalMap`（供后续引用重写使用）。
 *
 * 不碰浏览器：页面打开、outerHTML、截图与多页 BFS 留在 archive.ts；引用重写与
 * meta 落盘也留在 archive.ts。这样资源图（CSS `@import` / JS `import()` 递归闭包、
 * 并发 worker、失败重试/写盘容错）可以独立测试与演进，不再和浏览器生命周期绑在一个函数里。
 */

/** 单条资源下载结果（与 ArchiveResult["assets"] 同构） */
export interface ResourceAssetEntry {
  url: string;
  kind: string;
  status: "ok" | "fail" | "skipped";
  localPath?: string;
  bytes?: number;
  error?: string;
}

export interface ArchiveResourceTask {
  url: string;
  kind: string;
}

export interface ArchiveInlineStyle {
  text: string;
  baseUrl: string;
}

export interface ArchiveResourceInput {
  /** 产物站点根目录（site/），资源按 localRelFor 映射写入其下 */
  siteDir: string;
  /** 页面最终 URL，作为资源请求的 Referer */
  finalUrl: string;
  /** 浏览器 UA（资源请求沿用） */
  userAgent: string;
  /** 仅授权本地试用允许环回资源 */
  allowLoopback: boolean;
  /** 资源下载总数上限（超出记 skipped） */
  assetLimit: number;
  /** 第 124 轮：CSS + 资源写盘总字节预算（不传 = 不限；超出记 skipped = 超过总字节预算） */
  maxTotalBytes?: number;
  /** 第 136 轮：调用方设置的资源总预算（`--max-bytes`），仅用于告警文案；与 maxTotalBytes 不同时说明剩余额度 */
  budgetTotalBytes?: number;
  /**
   * 第 141 轮：按资源类型独立配额（如 `{ image: 20, font: 4 }`；未列出的类型不限）。
   * 类型见 `util/resource-type.ts`（image/font/style/script/media/other）；
   * 每类最多处理 N 个（含 external CSS；与 assetLimit 同口径——尝试下载即计数），
   * 超出记 `skipped` / `超过类型配额（<type>）`，不消耗总上限 assetLimit 的名额。
   */
  maxAssetsByType?: Partial<Record<ResourceType, number>>;
  /** 是否保留/下载原站脚本（默认冻结脚本，脚本资源直接跳过） */
  keepScripts: boolean;
  /** external CSS 绝对 URL（已去重） */
  cssLinks: readonly string[];
  /** inline <style> 文本与所在页面 URL 组成的 base */
  inlineStyles: readonly ArchiveInlineStyle[];
  /** HTML 引用 + 网络捕获合并后的资源任务 */
  tasks: readonly ArchiveResourceTask[];
  /** URL → site/ 下相对路径（由调用方持有撞名去重状态） */
  localRelFor: (absUrl: string) => string;
  /** 告警收集数组（会直接 push，与 archive.ts 共用同一份 warnings） */
  warnings: string[];
  log?: (msg: string) => void;
  /** 第 121 轮：协作取消信号 */
  signal?: AbortSignal;
}

export interface ArchiveResourceOutput {
  assets: ResourceAssetEntry[];
  /** 原站 CSS URL → 本地相对路径（重写 CSS url() 时要用） */
  cssLocalMap: Record<string, string>;
  /** 成功抓取并写盘的 external CSS 数量 */
  cssDownloaded: number;
  /** 第 124 轮：本次实际写盘的 CSS + 资源总字节数（受 maxTotalBytes 约束） */
  totalBytes: number;
}

/**
 * 判断网络监听捕获到的响应是否应忽略：2xx 且 `Content-Length: 0` 或 204 的空响应。
 *
 * 典型是埋点/统计像素（百度 `nsclick.baidu.com/v.gif?...` 返回 200、image/gif、0 字节）：
 * 它们由页面脚本动态创建，不在 outerHTML 里，对静态样式与内容没有任何作用；
 * 如果当成页面资源下载，会因「空响应」让资源门禁假红。真正的 HTML 显式引用
 * 仍会被 collectResources 收集并照常暴露失败；404/5xx 也不在忽略范围。
 */
export function isIgnorableEmptyResponse(status: number, headers: Record<string, string | undefined>): boolean {
  if (status === 204) return true;
  if (status >= 200 && status < 300) {
    const len = headers["content-length"];
    return typeof len === "string" && len.trim() === "0";
  }
  return false;
}

/** 从 CSS 文本里抽出所有 url() 与 @import 引用（转成绝对地址） */
export function cssResourceRefs(cssText: string, cssBaseUrl: string): string[] {
  const urls: string[] = [];
  for (const u of iterCssUrls(cssText)) {
    try {
      urls.push(new URL(u, cssBaseUrl).href);
    } catch {
      /* 非法 URL 跳过 */
    }
  }
  // @import "x.css"; / @import url("x.css");
  const importRe = /@import\s+(?:url\(\s*)?['"]?([^'")]+)['"]?\s*\)?/g;
  let m: RegExpExecArray | null;
  while ((m = importRe.exec(cssText))) {
    try {
      urls.push(new URL(m[1]!, cssBaseUrl).href);
    } catch {
      /* 跳过 */
    }
  }
  return urls;
}

export type LimitedReadResult =
  | { ok: true; buf: Buffer }
  | { ok: false; budgetExceeded: true; declaredBytes?: number }
  | { ok: false; budgetExceeded?: false; error: string };

/**
 * 第 134 轮：按剩余字节预算读取响应体，超限即停（不把超大资源整包读进内存）。
 *
 * - 有 `Content-Length` 且声明字节 > maxBytes：不读 body，直接判预算不足；
 * - 未声明长度或声明值偏小：按块累计，一旦超过 maxBytes 立即 `reader.cancel()`；
 * - 无 body（个别测试 mock）或未设预算：退回普通 arrayBuffer；
 * - 恰好等于预算允许通过（写盘前仍由调用方做共享预算预占）。
 *
 * 第 138 轮：可传入共享的 `ledger`（`createInFlightLedger`）代替固定 `maxBytes`——
 * 每读入一块先 `tryAcquire`，额度要同时扣掉其它并发 worker 的在途字节；
 * Content-Length 预判也以 `ledger.available()` 为准。本次读取登记的在途字节在 `finally` 统一归还
 * （读成功后由调用方同步提交，不再占用在途额度）。
 */
export async function readResponseWithLimit(
  res: Response,
  maxBytes?: number,
  ledger?: InFlightLedger,
): Promise<LimitedReadResult> {
  // Content-Length 预判：有共享账本时以「当前可用额度（已扣掉其它在途读取）」为准
  const startCap = maxBytes ?? (ledger ? ledger.available() : undefined);
  if (startCap !== undefined) {
    const raw = res.headers.get("content-length");
    if (raw !== null && raw.trim() !== "") {
      const declared = Number(raw);
      if (Number.isFinite(declared) && declared > startCap) {
        // 第 135 轮 code review 修复：不读取 body 也要显式 cancel，否则 undici 可能保留未消费连接
        try {
          await res.body?.cancel();
        } catch {
          /* cancel 失败不影响预算判定 */
        }
        return { ok: false, budgetExceeded: true, declaredBytes: declared };
      }
    }
  }
  const body = res.body;
  if (!body) {
    try {
      const buf = Buffer.from(await res.arrayBuffer());
      const cap = maxBytes ?? (ledger ? ledger.available() : undefined);
      if (cap !== undefined && buf.length > cap) return { ok: false, budgetExceeded: true };
      return { ok: true, buf };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  // 第 138 轮：本次读取在共享账本上登记的在途字节，finally 里无论成功失败都归还
  let acquired = 0;
  const releaseAcquired = (): void => {
    if (ledger && acquired > 0) {
      ledger.release(acquired);
      acquired = 0;
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (ledger) {
        if (!ledger.tryAcquire(value.byteLength)) {
          // 立刻归还原先登记的在途字节，不能等 finally：await cancel() 期间别的 worker 会被这笔「已失败的在途」连带拒绝
          releaseAcquired();
          try {
            await reader.cancel();
          } catch {
            /* 取消失败不影响预算判定 */
          }
          return { ok: false, budgetExceeded: true };
        }
        acquired += value.byteLength;
      } else if (maxBytes !== undefined && total + value.byteLength > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* 取消失败不影响预算判定 */
        }
        return { ok: false, budgetExceeded: true };
      }
      total += value.byteLength;
      chunks.push(Buffer.from(value));
    }
  } catch (e) {
    releaseAcquired();
    try {
      await reader.cancel();
    } catch {
      /* 流已关闭/出错时忽略 */
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    releaseAcquired();
    try {
      reader.releaseLock();
    } catch {
      /* 已释放/已取消时忽略 */
    }
  }
  return { ok: true, buf: Buffer.concat(chunks, total) };
}

/** 单次下载尝试（带 SSRF 防护、超时、第134轮剩余预算流式早停；第138轮可传共享在途账本） */
async function fetchAttempt(
  url: string,
  referer: string,
  ua: string,
  timeoutMs: number,
  signal?: AbortSignal,
  maxBytes?: number,
  ledger?: InFlightLedger,
): Promise<{ ok: boolean; buf?: Buffer; contentType?: string; error?: string; skipped?: boolean }> {
  throwIfAborted(signal);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = (): void => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": ua, Referer: referer },
      signal: ctrl.signal,
      redirect: "follow",
    });
    if (signal?.aborted) throw abortError();
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const read = await readResponseWithLimit(res, maxBytes, ledger);
    if (signal?.aborted) throw abortError();
    if (!read.ok) {
      if (read.budgetExceeded) return { ok: false, skipped: true, error: "超过总字节预算" };
      return { ok: false, error: read.error };
    }
    return { ok: true, buf: read.buf, contentType: res.headers.get("content-type") ?? undefined };
  } catch (e) {
    if (signal?.aborted) throw abortError();
    // 超时由本地 ctrl.abort() 触发：返回可重试的瞬时失败，而不是把整个任务当协作取消
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 120) : String(e) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * 单个资源下载（带 SSRF 防护、超时、**瞬时失败重试一次**、失败降级）。
 *
 * 为什么要有重试：原先一次 15s 超时就永久记 fail —— 实测 vuejs-inner 的
 * `inter-italic-latin.woff2` 因一次超时被记成失败，字体回退导致细微像素差异，
 * 而 e2e 表里只显示「失败 1」，看不出是我们自己的问题。
 *
 * 只对**瞬时**失败重试（超时/连接重置/5xx）。源站 404/403 重试是浪费请求，
 * SSRF 拦截更是必须立刻放弃 —— 分类见 `util/asset-error.ts`。
 */
async function fetchOne(
  url: string,
  referer: string,
  ua: string,
  timeoutMs = 15000,
  allowLoopback = false,
  signal?: AbortSignal,
  maxBytes?: number,
  ledger?: InFlightLedger,
): Promise<{ ok: boolean; buf?: Buffer; contentType?: string; error?: string; attempts?: number; skipped?: boolean }> {
  throwIfAborted(signal);
  const guard = checkAssetUrl(url, { allowLoopback });
  if (!guard.ok) return { ok: false, error: guard.reason ?? "目标地址被拒绝", attempts: 0 };
  const maxAttempts = 2;
  let last: { ok: boolean; error?: string } = { ok: false, error: "未执行" };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);
    const r = await fetchAttempt(url, referer, ua, timeoutMs, signal, maxBytes, ledger);
    if (r.ok) return { ...r, attempts: attempt };
    if (r.skipped) return { ok: false, skipped: true, error: r.error, attempts: attempt };
    last = r;
    if (!isRetryableAssetError(r.error)) return { ...r, attempts: attempt };
    if (attempt < maxAttempts) await new Promise((res) => setTimeout(res, 300 * attempt));
  }
  return { ok: false, error: last.error, attempts: maxAttempts };
}

/**
 * 单次抓取 external CSS（第 137 轮从 downloadArchiveResources 内联块抽出）。
 *
 * 计时器覆盖「响应头 + 响应体」，在 finally 里清理；`signal` 被外部取消时抛 `abortError()`，
 * 其余失败（超时/连接重置/HTTP 状态/预算）都收敛成结果对象，交给调用方决定是否重试。
 * 预算不足（`skipped`）不是失败，调用方要记 skipped 而不是 fail。
 */
async function fetchCssAttempt(
  href: string,
  referer: string,
  ua: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  maxBytes: number | undefined,
): Promise<{ ok: true; text: string } | { ok: false; error: string; skipped?: boolean }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = (): void => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(href, { headers: { "User-Agent": ua, Referer: referer }, signal: ctrl.signal });
    if (signal?.aborted) throw abortError();
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        /* 忽略 */
      }
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const read = await readResponseWithLimit(res, maxBytes);
    if (signal?.aborted) throw abortError();
    if (!read.ok) {
      if (read.budgetExceeded) return { ok: false, skipped: true, error: "超过总字节预算" };
      return { ok: false, error: read.error };
    }
    return { ok: true, text: read.buf.toString("utf8") };
  } catch (e) {
    if (signal?.aborted) throw abortError();
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 120) : String(e) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * 把素材写到 `siteDir/rel`，**失败不抛**（返回结果对象）。
 *
 * 为什么单独抽出来：一个素材的写盘失败（路径过长、权限、盘满）不该让整次归档中断 ——
 * 实测 apple 首页因一个非法路径抛 ENOENT，前 250 个已下载素材全部作废。
 *
 * `io` 参数只为单测注入（默认用真实 fs）：否则「写失败不中断」这条只能靠读代码。
 */
export async function writeAssetSafely(
  siteDir: string,
  rel: string,
  buf: Buffer,
  io: {
    mkdir: (p: string, o: { recursive: boolean }) => Promise<unknown>;
    writeFile: (p: string, b: Buffer) => Promise<unknown>;
  } = { mkdir, writeFile },
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const abs = path.join(siteDir, rel);
    await io.mkdir(path.dirname(abs), { recursive: true });
    await io.writeFile(abs, buf);
    return { ok: true };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "";
    const msg = e instanceof Error ? e.message.slice(0, 100) : String(e);
    return { ok: false, error: `写盘失败 ${code}: ${msg}`.slice(0, 120) };
  }
}

/**
 * 下载 external CSS + 资源队列（含 CSS `@import` / JS `import()` 递归闭包）。
 *
 * 行为与第 107 轮一致：
 * - CSS 先单独抓取并写盘（失败/空响应记 fail + warning），其内部 url()/@import 进入队列；
 *   第 137 轮起 CSS 抓取也最多瞬时重试 1 次（只对超时/连接重置/5xx/408/429）；
 * - 队列按 URL 去重；默认冻结脚本时跳过 `kind === "script"`；
 * - 每资源最多瞬时重试 1 次；单素材写盘失败不中断整次归档；
 * - 超过 assetLimit 的任务记 skipped（门禁会判副本不完整）；
 * - 第 141 轮：按资源类型独立配额（maxAssetsByType），每类最多处理 N 个（含 external CSS），
 *   超出记 skipped / 超过类型配额（<type>），不占用总上限 assetLimit 的名额；
 * - 下载到的 CSS/JS 解析新依赖继续入队，直到闭包稳定或达到上限。
 */
export async function downloadArchiveResources(input: ArchiveResourceInput): Promise<ArchiveResourceOutput> {
  const {
    siteDir,
    finalUrl,
    userAgent: ua,
    allowLoopback,
    assetLimit,
    maxTotalBytes,
    budgetTotalBytes,
    keepScripts,
    cssLinks,
    inlineStyles,
    tasks,
    localRelFor,
    warnings,
  } = input;
  const signal = input.signal;
  const log = input.log ?? (() => {});
  // 第 141 轮：按资源类型独立配额（这里再做一次归一/校验：downloadArchiveResources 也可被直接调用）
  const typeLimits = normalizeMaxAssetsByType(input.maxAssetsByType);
  const typeUsed: Partial<Record<ResourceType, number>> = {};
  // 第 136 轮：整站预算生效时 maxTotalBytes 只是「本次剩余额度」，告警里必须区分剩余额度与用户设的总预算，
  // 否则会出现「超出总字节预算 0 B」这种看起来像用户把预算设成 0 的误导文案。
  const budgetNote =
    maxTotalBytes === undefined
      ? ""
      : budgetTotalBytes !== undefined && budgetTotalBytes !== maxTotalBytes
        ? `剩余额度 ${maxTotalBytes} B / 资源总预算 ${budgetTotalBytes} B`
        : `总字节预算 ${maxTotalBytes} B`;
  throwIfAborted(signal);

  // ---- external CSS 原文 + 其内部资源引用 ----
  const assets: ResourceAssetEntry[] = [];
  let cssDownloaded = 0;
  let totalBytes = 0;
  const cssExtraRefs: string[] = [];
  const cssLocalMap: Record<string, string> = {}; // 原站 CSS URL -> 本地相对路径（重写 url() 时要用）
  let processed = 0;
  const seen = new Set(cssLinks);
  for (const href of seen) {
    throwIfAborted(signal);
    if (processed >= assetLimit) {
      warnings.push(`CSS 跳过（超过资源上限）：${href}`);
      assets.push({ url: href, kind: "style", status: "skipped", error: "超过资源上限" });
      continue;
    }
    // 第 141 轮：external CSS 也计入 style 类型配额（页面必需样式也不例外：超了如实 skipped、门禁判红）
    if (typeLimits?.style !== undefined && (typeUsed.style ?? 0) >= typeLimits.style) {
      warnings.push(`CSS 跳过（超过类型配额（style））：${href}`);
      assets.push({ url: href, kind: "style", status: "skipped", error: "超过类型配额（style）" });
      continue;
    }
    const guard = checkAssetUrl(href, { allowLoopback });
    if (!guard.ok) {
      warnings.push(`CSS 跳过（${href}）：${guard.reason ?? "被拒"}`);
      assets.push({ url: href, kind: "style", status: "fail", error: guard.reason ?? "被拒" });
      continue;
    }
    const remaining = maxTotalBytes === undefined ? undefined : Math.max(0, maxTotalBytes - totalBytes);
    if (remaining !== undefined && remaining <= 0) {
      warnings.push(`CSS 跳过（超出${budgetNote}）：${href}`);
      assets.push({ url: href, kind: "style", status: "skipped", error: "超过总字节预算" });
      continue;
    }
    // 进入尝试即占用 style 名额（与资源 worker 的 processed 同口径：失败也计数）
    processed++;
    if (typeLimits?.style !== undefined) typeUsed.style = (typeUsed.style ?? 0) + 1;
    // 第 137 轮：CSS 抓取补一次瞬时重试（与资源下载 `fetchOne` 同一套分类）。
    // 起因（第 136 轮评审 R134-3）：第 134 轮起计时器覆盖「响应头 + 响应体」，慢链路上的大体积 CSS
    // 比过去更容易撞 15s 上限，而 CSS 路径原本没有重试 —— 一次网络抖动就固化成「整站样式全丢」。
    // 只重试瞬时失败（超时/连接重置/5xx/408/429）；404/403、策略拒绝与预算跳过都不重试。
    let css: { ok: true; text: string } | { ok: false; error: string; skipped?: boolean } = { ok: false, error: "未执行" };
    const cssAttempts = 2;
    for (let attempt = 1; attempt <= cssAttempts; attempt++) {
      throwIfAborted(signal);
      css = await fetchCssAttempt(href, finalUrl, ua, 15000, signal, remaining);
      if (css.ok || css.skipped) break;
      if (!isRetryableAssetError(css.error)) break;
      if (attempt < cssAttempts) await new Promise((res) => setTimeout(res, 300 * attempt));
    }
    if (!css.ok) {
      if (css.skipped) {
        warnings.push(`CSS 跳过（超出${budgetNote}）：${href}`);
        assets.push({ url: href, kind: "style", status: "skipped", error: "超过总字节预算" });
      } else if (css.error.startsWith("HTTP ")) {
        // 文案保持第 124 轮起的「CSS 抓取失败 HTTP 404：href」格式（测试与文档按此检索）
        warnings.push(`CSS 抓取失败 ${css.error}：${href}`);
        assets.push({ url: href, kind: "style", status: "fail", error: css.error });
      } else {
        warnings.push(`CSS 抓取异常（${href}）：${css.error}`);
        assets.push({ url: href, kind: "style", status: "fail", error: css.error });
      }
      continue;
    }
    const text = css.text;
    if (!text) {
      // 空响应不写盘（实测 v1 会留下 0 字节 CSS 文件，HTML 却引用它 → 样式全丢）
      warnings.push(`CSS 空响应，跳过：${href}`);
      assets.push({ url: href, kind: "style", status: "fail", error: "空响应" });
      continue;
    }
    const cssBytes = Buffer.byteLength(text, "utf8");
    if (maxTotalBytes !== undefined && totalBytes + cssBytes > maxTotalBytes) {
      warnings.push(`CSS 跳过（超出${budgetNote}）：${href}`);
      assets.push({ url: href, kind: "style", status: "skipped", error: "超过总字节预算" });
      continue;
    }
    const rel = localRelFor(href);
    try {
      await mkdir(path.dirname(path.join(siteDir, rel)), { recursive: true });
      await writeFile(path.join(siteDir, rel), text, "utf8");
    } catch (e) {
      if (signal?.aborted) throw abortError();
      warnings.push(`CSS 抓取异常（${href}）：${e instanceof Error ? e.message.slice(0, 80) : ""}`);
      assets.push({ url: href, kind: "style", status: "fail", error: e instanceof Error ? e.message.slice(0, 80) : "异常" });
      continue;
    }
    cssDownloaded++;
    cssLocalMap[href] = rel;
    cssExtraRefs.push(...cssResourceRefs(text, href));
    totalBytes += cssBytes;
    assets.push({ url: href, kind: "style", status: "ok", localPath: rel, bytes: cssBytes });
  }

  // inline <style> 里的 url() 也要下（每段用所在页面 URL 作 base）
  for (const st of inlineStyles) {
    cssExtraRefs.push(...cssResourceRefs(st.text, st.baseUrl));
  }

  // 第 138 轮：资源 worker 共享的「在途字节」账本（收尾 R134-4）。
  // CSS 在 worker 之前串行抓取，不经过账本；账本的 committed 直接读总计数 totalBytes（含已写盘 CSS）。
  const readLedger =
    maxTotalBytes === undefined ? undefined : createInFlightLedger(() => totalBytes, maxTotalBytes);

  // ---- 资源下载：按 import 依赖递归扩展的工作队列 ----
  //
  // v2 关键改进：JS 的内部依赖（`import()` 代码分割）HTML 里看不到，
  // 必须下载后再解析、发现新依赖就继续下，直到闭包稳定。
  // 实测不做这步：vuejs 缺 4 个 chunk（PartnerJoin/ReplLoading/PartnerCard/config），
  // 点开对应功能 404、交互静默失效。
  const queue: Array<{ url: string; kind: string }> = [];
  const enqueue = (url: string, kind: string): void => {
    if (seen.has(url) || url.startsWith("data:") || url.startsWith("blob:")) return;
    // 第 107 轮：默认冻结脚本时，脚本资源不再下载 —— 副本不会执行它们，
    // 既省体积也避免第三方统计脚本下载失败把资源门禁拖红。
    if (!keepScripts && kind === "script") return;
    seen.add(url);
    queue.push({ url, kind });
  };
  // CSS 文件在上面已经单独抓取并写盘；任务队列里从 <link rel=stylesheet> 扫到的同 URL
  // 不能再下一次，否则 localRelFor 会把它去重成 `style~hash.css`，assetMap 被覆盖成重复文件。
  for (const t of tasks) enqueue(t.url, t.kind);
  for (const u of cssExtraRefs) enqueue(u, "css-ref");

  log("下载资源（含 JS 依赖递归）…");
  let qi = 0;
  const concurrency = 5;
  const worker = async (): Promise<void> => {
    for (;;) {
      // 队列是动态增长的：用 qi 游标在「当前」长度内取任务；取不到且无在途任务则退出
      if (qi >= queue.length) return;
      throwIfAborted(signal);
      const t = queue[qi++]!;
      if (processed >= assetLimit) {
        assets.push({ url: t.url, kind: t.kind, status: "skipped", error: "超过资源上限" });
        continue;
      }
      // 第 141 轮：按资源类型独立配额。在总上限之后判断；被类型配额拒绝的任务不消耗 processed，
      // 否则「限制图片 N 张」会连带把字体/样式的总名额挤掉。
      const rtype = typeLimits ? classifyResourceType(t.kind, t.url) : undefined;
      if (typeLimits && rtype !== undefined) {
        const typeLimit = typeLimits[rtype];
        if (typeLimit !== undefined && (typeUsed[rtype] ?? 0) >= typeLimit) {
          assets.push({ url: t.url, kind: t.kind, status: "skipped", error: `超过类型配额（${rtype}）` });
          continue;
        }
      }
      if (maxTotalBytes !== undefined && totalBytes >= maxTotalBytes) {
        assets.push({ url: t.url, kind: t.kind, status: "skipped", error: "超过总字节预算" });
        continue;
      }
      processed++;
      if (rtype !== undefined) typeUsed[rtype] = (typeUsed[rtype] ?? 0) + 1;
      // 第 138 轮：有预算时所有 worker 共用一个在途账本（每读一块先扣掉别的 worker 已读未写盘的字节），
      // 不再各自拿开始时的 remaining 快照 —— 并发读取总量不会再超过剩余预算（R134-4）。
      const r = await fetchOne(t.url, finalUrl, ua, undefined, allowLoopback, signal, undefined, readLedger);
      if (r.skipped) {
        assets.push({ url: t.url, kind: t.kind, status: "skipped", error: "超过总字节预算" });
        continue;
      }
      if (r.ok && r.buf && r.buf.length > 0) {
        if (maxTotalBytes !== undefined && totalBytes + r.buf.length > maxTotalBytes) {
          assets.push({ url: t.url, kind: t.kind, status: "skipped", error: "超过总字节预算" });
          continue;
        }
        const rel = localRelFor(t.url);
        // 第 124 轮：在 await 写盘前同步预占字节预算，避免并发 worker 同时通过检查后写超额
        totalBytes += r.buf.length;
        const w = await writeAssetSafely(siteDir, rel, r.buf);
        if (!w.ok) {
          totalBytes -= r.buf.length;
          // 单个素材写盘失败（路径过长/权限/盘满）不能中断整次归档
          assets.push({ url: t.url, kind: t.kind, status: "fail", error: w.error });
          log(`  ⚠ 素材写盘失败（已跳过，不影响其它素材）：${rel} —— ${w.error}`);
          continue;
        }
        assets.push({ url: t.url, kind: t.kind, status: "ok", localPath: rel, bytes: r.buf.length });
        const pathname = (() => { try { return new URL(t.url).pathname; } catch { return ""; } })();
        // 第 107 轮：递归处理 CSS @import 链。此前 @import 的 CSS 只当普通素材下载，
        // 它内部的 url()（字体/背景图）和更深层 @import 不会入队，也不会被重写。
        // css-ref 仅表示发现来源；图片和字体不能送入 UTF-8 重写器。
        const mime = r.contentType?.split(";", 1)[0]?.trim().toLowerCase();
        const isCssAsset = mime === "text/css" ||
          ((!mime || mime === "text/plain" || mime === "application/octet-stream") && /\.css$/i.test(pathname));
        if (isCssAsset) {
          if (!cssLocalMap[t.url]) cssLocalMap[t.url] = rel;
          try {
            const cssText = r.buf.toString("utf8");
            for (const ref of cssResourceRefs(cssText, t.url)) enqueue(ref, "css-ref");
          } catch {
            /* 解析失败不影响资源本身 */
          }
        } else if (/\.m?js$/i.test(pathname) && r.buf.length < 5_000_000) {
          // JS：解析内部 import，发现的依赖入队（用该 JS 的 URL 作 base 解析相对路径）
          const jsText = r.buf.toString("utf8");
          for (const ref of extractJsImportRefs(jsText)) {
            try {
              const abs2 = new URL(ref, t.url).href;
              enqueue(abs2, "js-dep");
            } catch {
              /* 非法引用跳过 */
            }
          }
        }
      } else {
        assets.push({ url: t.url, kind: t.kind, status: "fail", error: r.error ?? "空响应" });
      }
      if (processed % 25 === 0) log(`  已处理 ${processed}（队列 ${queue.length}）`);
    }
  };
  // 并发 worker 会各自因 queue 暂时为空而退出；用轮询把新增任务消化完
  for (let round = 0; round < 50; round++) {
    throwIfAborted(signal);
    const before = qi;
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (qi >= queue.length) break; // 队列已耗尽
    if (qi === before) break; // 没有进展，防死循环
  }
  throwIfAborted(signal);

  return { assets, cssLocalMap, cssDownloaded, totalBytes };
}

/**
 * 从一段 JS 源码里提取「相对 import / 动态 import / export from」的目标（原样字符串）。
 *
 * 为什么需要：JS 的内部依赖（尤其 `import()` 代码分割）不会出现在 HTML 里，
 * 只靠「扫 HTML 资源属性」永远抓不到 —— 实测 vuejs 缺 4 个 chunk（PartnerJoin 等），
 * 它们只被别的 JS 动态 import，结果点开对应功能 404、交互静默失效。
 *
 * 覆盖三类：
 *   import ... from "./chunks/x.js"
 *   import "./chunks/x.js"
 *   import("./chunks/x.js")            ← 动态（Vue Router 懒加载全走这个）
 *   export ... from "./chunks/x.js"
 *
 * 只取「相对路径」与「http(s) 绝对」两种；不含 bare import（node_modules 名，运行时无意义）。
 */
export function extractJsImportRefs(js: string): string[] {
  const out: string[] = [];
  // from "..." / import("...") / import "..."
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s+["']([^"']+)["']/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(js))) {
      const spec = m[1]!.trim();
      if (spec.startsWith("./") || spec.startsWith("../") || /^https?:/i.test(spec)) out.push(spec);
    }
  }
  return out;
}