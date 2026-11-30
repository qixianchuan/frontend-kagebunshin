import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AssetKind, CaptureAsset } from "../ir/schema";
import { shortHash } from "../util/hash";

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

      const id = shortHash(task.url, 10);

      if (i >= opts.limit) {
        results[i] = { id, url: task.url, kind: task.kind as AssetKind, status: "skipped", error: "超过单页素材上限" };
        continue;
      }

      try {
        const res = await fetch(task.url, {
          headers: { "user-agent": opts.ua, referer: opts.referer, accept: "*/*" },
          signal: AbortSignal.timeout(opts.timeoutMs),
          redirect: "follow",
        });
        if (!res.ok) {
          results[i] = { id, url: task.url, kind: task.kind as AssetKind, status: "fail", error: `HTTP ${res.status}` };
          continue;
        }
        const contentType = res.headers.get("content-type") ?? "";
        const buf = Buffer.from(await res.arrayBuffer());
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
  return results.filter(Boolean);
}
