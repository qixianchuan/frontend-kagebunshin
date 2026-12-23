import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AssetKind, CaptureAsset } from "../ir/schema";
import { shortHash } from "../util/hash";
import { checkAssetUrl } from "../util/urlguard";
import { abortError, throwIfAborted } from "../util/abort";

const CT_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "font/woff2": ".woff2",
  "font/woff": ".woff",
  "font/ttf": ".ttf",
  "font/otf": ".otf",
  "application/font-woff2": ".woff2",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
};

function extFromUrl(u: string): string {
  try {
    const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(u).pathname);
    return m && m[1] ? `.${m[1].toLowerCase()}` : "";
  } catch {
    return "";
  }
}

export interface DownloadOptions {
  referer: string;
  ua: string;
  /** 只下前 N 个，防止某个页面挂 500 张图把任务拖死 */
  limit: number;
  concurrency: number;
  timeoutMs: number;
  /** 下载失败时的兜底：页面上仍引用原 URL，至少不静默 404 */
  fallback?: "remote" | "none";
  /** 仅授权本地试用允许环回素材；默认 false，不能放宽其它私网 */
  allowLoopback?: boolean;
  /** 第 143 轮：协作取消信号（中止在途 fetch 并抛 AbortError，不把取消记成单个素材失败） */
  signal?: AbortSignal;
}

/** 每个素材的重试次数（首次 + 1 次重试，间隔 800ms） */
const RETRIES = 1;
const RETRY_DELAY_MS = 800;

/**
 * 按素材类型给超时，不能用统一 15s。
 *
 * 实测：vuejs 的 Inter 字体（woff2，多字重多子集）在 15s 内下不完，
 * 一次采集稳定失败 5~8 个 —— 这些字体在产物里是 `font-family` 命中的关键，
 * 丢失会让字宽整体偏移。字体文件天生比图片大，给 3 倍时间是合理的。
 */
function timeoutFor(kind: string, base: number): number {
  if (kind === "font") return Math.max(base, 45_000);
  if (kind === "video") return Math.max(base, 60_000);
  return base;
}

const DEFAULTS: DownloadOptions = {
  referer: "",
  ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  limit: 300,
  concurrency: 4,
  timeoutMs: 15_000,
};

/**
 * 下载素材到本地。失败不抛错，降级为 status=fail 并记录原因 —— 
 * 素材缺失是常态（防盗链/跨域/404），不能让它中断整条流水线。
 */
export async function downloadAssets(
  tasks: Array<{ url: string; kind: string }>,
  dir: string,
  options: Partial<DownloadOptions> = {},
): Promise<CaptureAsset[]> {
  const opts = { ...DEFAULTS, ...options };
  await mkdir(dir, { recursive: true });

  const results: CaptureAsset[] = new Array(tasks.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const i = cursor++;
      if (i >= tasks.length) return;
      const task = tasks[i];
      if (!task) continue;
      // 第 143 轮：取消信号——已取消时尽快退出，不再发起新素材请求
      throwIfAborted(opts.signal);

      const id = shortHash(task.url, 10);

      if (i >= opts.limit) {
        results[i] = { id, url: task.url, kind: task.kind as AssetKind, status: "skipped", error: "超过单页素材上限" };
        continue;
      }

      // SSRF 防护：页面里的资源引用是不受信的（恶意页面可以写
      // <img src="http://169.254.169.254/..."> 把云元数据拉下来）。
      // 必须在 fetch 之前拦，而不是靠「请求失败」兜底 —— 实测
      // http://192.168.1.1/x 会真的返回 403，说明请求确实发出去了。
      const guard = checkAssetUrl(task.url, { allowLoopback: opts.allowLoopback });
      if (!guard.ok) {
        results[i] = {
          id,
          url: task.url,
          kind: task.kind as AssetKind,
          status: "skipped",
          error: guard.reason ?? "目标地址被拒绝",
        };
        continue;
      }

      try {
        let lastErr = "";
        let res: Response | null = null;
        // 首次 + 重试：反爬/慢响应站常见「第一枪超时」，失败重试一次能把成功率拉回两位数
        for (let attempt = 0; attempt <= RETRIES; attempt++) {
          throwIfAborted(opts.signal);
          if (attempt > 0) {
            await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
            throwIfAborted(opts.signal);
          }
          try {
            const timeout = AbortSignal.timeout(timeoutFor(task.kind, opts.timeoutMs));
            res = await fetch(task.url, {
              headers: { "user-agent": opts.ua, referer: opts.referer, accept: "*/*" },
              // 第 143 轮：外部取消与单次超时合并——取消时立刻中止在途 fetch（含响应体读取）
              signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
              redirect: "follow",
            });
            break;
          } catch (err) {
            // 第 143 轮：取消不是瞬时失败，不重试、不记 fail
            if (opts.signal?.aborted) throw abortError();
            lastErr = err instanceof Error ? err.message : String(err);
            res = null;
          }
        }
        throwIfAborted(opts.signal);
        if (!res) {
          results[i] = {
            id,
            url: task.url,
            kind: task.kind as AssetKind,
            status: "fail",
            error: (lastErr || "网络错误").slice(0, 160),
          };
          continue;
        }
        if (!res.ok) {
          results[i] = { id, url: task.url, kind: task.kind as AssetKind, status: "fail", error: `HTTP ${res.status}` };
          continue;
        }
        const contentType = res.headers.get("content-type") ?? "";
        const buf = Buffer.from(await res.arrayBuffer());
        throwIfAborted(opts.signal);
        if (buf.byteLength === 0) {
          results[i] = { id, url: task.url, kind: task.kind as AssetKind, status: "fail", error: "空响应" };
          continue;
        }
        const ext = CT_EXT[contentType.split(";")[0]?.trim() ?? ""] ?? extFromUrl(task.url) ?? "";
        const fileName = `${id}${ext || ".bin"}`;
        await writeFile(path.join(dir, fileName), buf);
        results[i] = {
          id,
          url: task.url,
          kind: task.kind as AssetKind,
          status: "ok",
          localPath: `assets/${fileName}`,
          bytes: buf.byteLength,
          contentType,
        };
      } catch (err) {
        // 第 143 轮：协作取消向上抛给调用方（capture → runCapture），不降级成 status=fail
        if (opts.signal?.aborted) throw abortError();
        const msg = err instanceof Error ? err.message : String(err);
        results[i] = {
          id,
          url: task.url,
          kind: task.kind as AssetKind,
          status: "fail",
          error: msg.slice(0, 160),
        };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(opts.concurrency, tasks.length || 1) }, worker));
  throwIfAborted(opts.signal);
  return results.filter(Boolean);
}
