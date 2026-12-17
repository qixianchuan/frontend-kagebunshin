import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { contentTypeFor } from "../../core/src/util/mime";

/**
 * Web 服务的 HTTP I/O 原语（第 113 轮从 server.ts 抽出）。
 *
 * ## 边界
 *
 * 只处理「请求/响应字节与路径安全」这类无业务状态的细节：
 * JSON 响应头、请求体上限与读取、`/files/:id/*` 路径越界检查、URL 段解码、
 * 静态文件流式响应。路由匹配、任务表、SSE 与磁盘恢复仍在 server.ts。
 *
 * 拆出的意义：安全边界（目录穿越、非法百分号编码、请求体上限）与静态文件 MIME
 * 可以独立测试/复用，不再埋在 200 行路由处理函数前面。
 */

export const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

export function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

/** 请求体上限：本地工具也不该被无限缓冲（恶意页面可向 127.0.0.1 POST 大对象） */
export const MAX_BODY_BYTES = 1024 * 1024;

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += b.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, `请求体超过 ${MAX_BODY_BYTES} 字节上限`);
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * 把 `/files/:id/<rel>` 的 rel 解析成绝对路径，**必须落在该任务的目录内**。
 *
 * 原实现以 `JOBS_ROOT` 为根：`/files/A/%2e%2e%2fB/capture.json` 解码后是 `../B/capture.json`，
 * 解析到 `JOBS_ROOT/B/capture.json`，通过了「在 JOBS_ROOT 内」的检查 —— 用任意任务 id 就能读
 * 别的任务文件。路由语义是「该任务的产物」，根必须收紧到 jobDir。
 */
export function safeResolve(jobDir: string, rel: string): string | null {
  const root = path.resolve(jobDir);
  const p = path.resolve(root, rel);
  if (p !== root && !p.startsWith(root + path.sep)) return null;
  return p;
}

/**
 * 解码 URL 路径段；非法百分号编码（`/%`、`/%E0%A4%A`）返回 null。
 *
 * `decodeURIComponent` 对非法编码会抛 `URIError`。不捕获的话会冒到顶层 catch → 500，
 * 把「客户端发了坏请求」记成「服务器出错」（与 serve.ts 同款问题，R28 修过一次）。
 */
export function decodePathComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export async function serveFile(res: ServerResponse, filePath: string): Promise<void> {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
    return;
  }
  res.writeHead(200, {
    "content-type": contentTypeFor(filePath),
    "cache-control": "no-store",
  });
  createReadStream(filePath).pipe(res);
}