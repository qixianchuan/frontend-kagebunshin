import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

/**
 * 本地静态服务：托管「扒源码」产物（kage serve <jobDir>）。
 *
 * ## 为什么必须有它，不能双击 HTML
 *
 * 扒下来的站点是 ES Module（`<script type="module" src="...">`，内部 `import "./chunks/x.js"`）。
 * 浏览器对 `file://` 下的 module **一律按 CORS 拒绝**（origin 是 null），
 * 实测：file:// 直接打开 → 59 个 JS 全 ERR_FAILED，交互全废。
 * 这不是我们的 bug，是浏览器安全模型。
 *
 * 任何 http(s) 源下 module 都正常。所以给一个**本地静态服务**是最小成本方案。
 */

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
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
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
};

export interface ServeHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

/**
 * 启动静态服务。
 * @param rootDir 站点根（archive 产物的 siteDir）
 * @param opts.port 端口，0 = 随机可用端口
 * @param opts.entry 访问 / 时返回的相对路径（默认 index.html，找不到再列目录首页）
 */
export async function serve(
  rootDir: string,
  opts: { port?: number; entry?: string; host?: string } = {},
): Promise<ServeHandle> {
  const root = path.resolve(rootDir);
  const entry = opts.entry ?? "index.html";
  const host = opts.host ?? "127.0.0.1";

  // 目录穿越防护：解析后的绝对路径必须仍在 root 内
  const safePath = (urlPath: string): string | null => {
    // decodeURIComponent 对非法百分号编码（如 `/%`、`/%E0%A4%A`）会抛 URIError，
    // 不捕获会变成 500（实测踩到）。非法编码应判为「坏请求」→ 返回 null 走 403，
    // 而不是把内部异常抛给调用方。
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath.split("?")[0]!.split("#")[0]!);
    } catch {
      return null;
    }
    const rel = decoded.replace(/^\/+/, "");
    const abs = path.resolve(root, rel);
    // 目录穿越防护：解析后的绝对路径必须仍在 root 内（含 root 本身）
    if (abs !== root && !abs.startsWith(root + path.sep)) return null;
    return abs;
  };

  const server = createServer(async (req, res) => {
    try {
      let urlPath = req.url ?? "/";
      if (urlPath === "/" || urlPath === "") urlPath = "/" + entry;
      let filePath = safePath(urlPath);

      // 根路径找不到 index.html 时，尝试目录下第一个 .html
      if (filePath && !(await exists(filePath)) && urlPath.endsWith("/")) {
        // 留给下面的 404 逻辑
      }
      if (!filePath) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("403 目录穿越被拒绝");
        return;
      }

      let st = await stat(filePath).catch(() => null);
      // 访问的是目录 → 找 index.html
      if (st?.isDirectory()) {
        const idx = path.join(filePath, "index.html");
        if (await exists(idx)) {
          filePath = idx;
          st = await stat(filePath);
        }
      }
      if (!st || !st.isFile()) {
        // 根路径没有 index.html：若只有唯一 html 就重定向过去（方便人肉打开）
        if (urlPath === "/" + entry) {
          const found = await findFirstHtml(root);
          if (found) {
            res.writeHead(302, { location: "/" + found });
            res.end();
            return;
          }
        }
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("404 Not Found：" + urlPath);
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const buf = await readFile(filePath);
      res.writeHead(200, {
        "content-type": MIME[ext] ?? "application/octet-stream",
        "content-length": buf.length,
        // 允许跨源加载模块/字体（本地调试，非生产）
        "access-control-allow-origin": "*",
        "cache-control": "no-cache",
      });
      res.end(buf);
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("500 " + (e instanceof Error ? e.message : String(e)));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, host, () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : (opts.port ?? 0);

  return {
    port,
    url: `http://${host}:${port}/`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function exists(p: string): Promise<boolean> {
  return !!(await stat(p).catch(() => null));
}

/** 在 root 下找第一个 .html（最多 2 层），用于没有 index.html 的归档 */
async function findFirstHtml(root: string, depth = 0): Promise<string | null> {
  if (depth > 2) return null;
  let entries: import("node:fs").Dirent[];
  try {
    entries = await (await import("node:fs/promises")).readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  // 先找当前层的 html（排除 _ext）
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith(".html")) return e.name;
  }
  for (const e of entries) {
    if (e.isDirectory() && e.name !== "_ext") {
      const sub = await findFirstHtml(path.join(root, e.name), depth + 1);
      if (sub) return path.posix.join(e.name, sub);
    }
  }
  return null;
}
