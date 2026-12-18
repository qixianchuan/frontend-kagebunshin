import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { downloadArchiveResources } from "../src/capture/archive-resources";

/**
 * 第 137 轮：external CSS 抓取补一次瞬时重试（第 136 轮评审 R134-3 收尾）。
 *
 * 背景：第 134 轮起 CSS 计时器覆盖「响应头 + 响应体」，慢链路的大体积 CSS 更容易撞 15s 上限，
 * 而 CSS 路径原本没有重试 —— 一次网络抖动就固化成「整站样式全丢」。
 *
 * 这里锁住四条语义：
 * 1. 5xx 命中瞬时分类 → 重试一次，第二次成功即写盘；
 * 2. 404 是源站确定性拒绝 → 不重试（只打一次请求）；
 * 3. 连接层失败（fetch failed）同样按瞬时重试；
 * 4. 预算已耗尽时不发请求，直接记 skipped。
 */

const relFor = (absUrl: string): string => new URL(absUrl).pathname.replace(/^\/+/, "") || "index.bin";

interface CssFixture {
  base: string;
  hits: Record<string, number>;
  close: () => Promise<void>;
}

describe("第 137 轮：external CSS 瞬时重试", () => {
  let fx: CssFixture;

  beforeAll(async () => {
    const hits: Record<string, number> = {};
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = req.url ?? "/";
      hits[url] = (hits[url] ?? 0) + 1;
      if (url === "/flaky.css") {
        if (hits[url] === 1) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end("boom");
          return;
        }
        res.writeHead(200, { "content-type": "text/css" });
        res.end("body { color: rgb(1, 2, 3); }");
        return;
      }
      if (url === "/missing.css") {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("nope");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    fx = {
      base: `http://127.0.0.1:${port}`,
      hits,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  });

  afterAll(async () => {
    await fx?.close().catch(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function run(cssHref: string, extra: { maxTotalBytes?: number } = {}) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-css-retry-r137-"));
    const warnings: string[] = [];
    try {
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${fx.base}/`,
        userAgent: "kage-test",
        allowLoopback: true,
        assetLimit: 10,
        ...(extra.maxTotalBytes === undefined ? {} : { maxTotalBytes: extra.maxTotalBytes }),
        keepScripts: false,
        cssLinks: [cssHref],
        inlineStyles: [],
        tasks: [],
        localRelFor: relFor,
        warnings,
      });
      const cssPath = path.join(dir, "flaky.css");
      return { out, warnings, cssPath, cssText: existsSync(cssPath) ? await readFile(cssPath, "utf8") : "" };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("CSS 5xx 重试一次后成功：写盘且只留 1 条 ok 资源", async () => {
    const href = `${fx.base}/flaky.css`;
    const { out, warnings, cssText } = await run(href);
    expect(fx.hits["/flaky.css"]).toBe(2);
    expect(out.assets).toHaveLength(1);
    expect(out.assets[0]).toMatchObject({ status: "ok", url: href, kind: "style" });
    expect(out.cssDownloaded).toBe(1);
    expect(cssText).toContain("rgb(1, 2, 3)");
    // 重试成功不该留下失败告警
    expect(warnings.filter((w) => w.includes("CSS 抓取失败"))).toEqual([]);
  }, 30_000);

  it("CSS 404 不重试：只打一次请求，如实记 fail", async () => {
    const before = fx.hits["/missing.css"] ?? 0;
    const { out, warnings } = await run(`${fx.base}/missing.css`);
    expect((fx.hits["/missing.css"] ?? 0) - before).toBe(1);
    expect(out.assets[0]).toMatchObject({ status: "fail", error: "HTTP 404" });
    expect(warnings.some((w) => w.includes("CSS 抓取失败 HTTP 404"))).toBe(true);
  }, 30_000);

  it("连接层失败（fetch failed）按瞬时重试：第二次成功即 ok", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      if (calls === 1) throw new Error("fetch failed");
      return new Response("body { margin: 0; }", { status: 200, headers: { "content-type": "text/css" } });
    });
    const { out } = await run("https://cdn.example.com/retry.css");
    expect(calls).toBe(2);
    expect(out.assets[0]).toMatchObject({ status: "ok" });
  }, 30_000);

  it("预算已耗尽：不发请求，直接记 skipped（超过总字节预算）", async () => {
    const before = fx.hits["/flaky.css"] ?? 0;
    const { out, warnings } = await run(`${fx.base}/flaky.css`, { maxTotalBytes: 0 });
    expect((fx.hits["/flaky.css"] ?? 0) - before).toBe(0);
    expect(out.assets[0]).toMatchObject({ status: "skipped", error: "超过总字节预算" });
    expect(warnings.some((w) => w.includes("CSS 跳过"))).toBe(true);
  }, 30_000);
});