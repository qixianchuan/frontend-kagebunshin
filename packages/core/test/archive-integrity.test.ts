import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { archive } from "../src/capture/archive";
import { downloadArchiveResources, type ArchiveResourceInput } from "../src/capture/archive-resources";

let dir: string;
const base = "https://example.com/";
const css = base + "a.css";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "archive-integrity-")); });
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});
function run(options: Partial<ArchiveResourceInput>) {
  return downloadArchiveResources({ siteDir: dir, finalUrl: base, userAgent: "test", allowLoopback: false,
    assetLimit: 10, keepScripts: false, cssLinks: [css], inlineStyles: [], tasks: [], warnings: [],
    localRelFor: url => new URL(url).pathname.slice(1), ...options });
}

it("failed external CSS consumes one shared slot, blocking CSS and images", async () => {
  const fetcher = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetcher);
  const result = await run({ assetLimit: 1, cssLinks: [css, base + "b.css"], tasks: [{ kind: "image", url: base + "x.png" }] });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(result.assets.map(a => a.status)).toEqual(["fail", "skipped", "skipped"]);
});

it("link and recursive import share a single download", async () => {
  const fetcher = vi.fn(async (url: string) => new Response(url === css ? "@import url(b.css);" : "@import url(a.css);", {
    headers: { "Content-Type": "text/css; charset=utf-8" },
  }));
  vi.stubGlobal("fetch", fetcher);
  const result = await run({ cssLinks: [css, css], inlineStyles: [{ text: "@import url(a.css);", baseUrl: base }] });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([css, base + "b.css"]);
  expect(result.assets).toHaveLength(2);
  expect(result.cssDownloaded).toBe(1);
  expect(result.cssLocalMap[base + "b.css"]).toBe("b.css");
});

it("failed CSS write cannot publish a path or dependencies", async () => {
  await writeFile(path.join(dir, "blocked"), "file");
  vi.stubGlobal("fetch", async () => new Response("body{background:url(x.png)}"));
  const result = await run({ localRelFor: () => "blocked/a.css" });
  expect(result.cssDownloaded).toBe(0);
  expect(result.cssLocalMap).toEqual({});
  expect(result.assets.map(a => a.status)).toEqual(["fail"]);
});

async function localArchive(cancel: boolean) {
  const server = createServer((req, res) => {
    if (req.url === "/bg.png") return res.writeHead(200, { "Content-Type": "image/png" }).end(png);
    if (req.url === "/a.css") return res.writeHead(200, { "Content-Type": "text/css" }).end("@import url(b.css);");
    if (req.url === "/b.css") return res.writeHead(200, { "Content-Type": "text/css" }).end(".later{background:url(bg.png)}");
    res.writeHead(200, { "Content-Type": "text/html" }).end("<link rel=stylesheet href=/a.css><body>Demo</body>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("missing port");
    const c = new AbortController();
    return await archive({ url: `http://127.0.0.1:${addr.port}/`, outRoot: dir, allowLoopback: true,
      verifyViewports: [], settleMs: 100, useSitemap: false, signal: c.signal,
      onProgress: msg => { if (cancel && msg.includes("重写引用路径")) c.abort(); } });
  } finally { server.close(); }
}

it("nested CSS preserves PNG bytes after rewriting", async () => {
  const result = await localArchive(false);
  const asset = result.assets.find(a => a.url.endsWith("/bg.png"));
  expect(asset?.status).toBe("ok");
  expect(await readFile(path.join(result.siteDir, asset!.localPath!))).toEqual(png);
}, 30000);

it("abort during rewriting rejects archive", async () => {
  await expect(localArchive(true)).rejects.toMatchObject({ name: "AbortError" });
}, 30000);
