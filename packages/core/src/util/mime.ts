/**
 * 扩展名 → Content-Type（单一来源）。
 *
 * 为什么收敛到一处：`capture/serve.ts`（CLI 预览）与 `web/server.ts`（工作台预览）
 * 各维护过一份，结果是 web 那份只有 9 项 —— 克隆产物里的 `.webp` / `.gif` / `.avif`
 * 在 Web 预览下返回 `application/octet-stream`，`.mp4` 无法内联播放。
 * 两份表迟早会漂移，且新增格式时很容易只改一处。
 */
export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

/** 取 Content-Type；未知扩展名回退二进制流 */
export function contentTypeFor(filePath: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(filePath);
  const ext = m ? `.${m[1]!.toLowerCase()}` : "";
  return MIME[ext] ?? "application/octet-stream";
}
