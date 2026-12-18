import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as api from "../src";
import { pageIdentityKey, normalizeQuerySearch } from "../src/util/query";
import { createPageFrontier } from "../src/capture/page-frontier";
import { discoverSitemapUrls } from "../src/capture/sitemap";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import type { ArchiveMetaFile } from "../src/artifacts/types";

function mkFetch(routes: Record<string, string>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = routes[url];
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(body, { status: 200, headers: { "content-type": "application/xml" } });
  }) as typeof fetch;
}

/**
 * 第 132 轮：统一页面身份键 + 多页 BFS 队列抽离 + sitemap 候选查询规范化去重。
 */
describe("第 132 轮：pageIdentityKey 与 page-frontier（纯函数）", () => {
  it("pageIdentityKey 公共入口导出：默认按 origin+pathname，keepQuery 按名排序并丢弃忽略参数", () => {
    expect(api.pageIdentityKey).toBe(pageIdentityKey);
    const a = new URL("https://ex.test/list?b=2&a=1&utm_source=x#frag");
    expect(pageIdentityKey(a, false)).toBe("https://ex.test/list");
    expect(pageIdentityKey(new URL("https://ex.test/list?utm_source=x"), false)).toBe("https://ex.test/list");
    expect(pageIdentityKey(a, true)).toBe("https://ex.test/list?a=1&b=2&utm_source=x");
    expect(pageIdentityKey(a, true, ["utm_*"])).toBe("https://ex.test/list?a=1&b=2");
    expect(pageIdentityKey(new URL("https://ex.test/list?utm_source=x"), true, ["utm_*"])).toBe("https://ex.test/list");
    expect(pageIdentityKey(a, true, ["utm_*"])).toBe(
      `https://ex.test/list${normalizeQuerySearch("?b=2&a=1&utm_source=x", ["utm_*"])}`,
    );
  });

  it("createPageFrontier：入口已见、query 等价去重、过滤/深度计数与出队顺序", () => {
    const frontier = createPageFrontier({
      siteOrigin: "https://ex.test",
      includeRules: [/^\/(list|deep|admin|other)/],
      excludeRules: [/^\/admin/],
      maxDepth: 2,
      keepQuery: true,
      ignoreQueryParams: ["utm_*"],
      initialUrls: ["https://ex.test/"],
    });
    expect(frontier.consider("https://ex.test/", 1)).toBe("duplicate");
    expect(frontier.consider("https://ex.test/list?b=2&a=1&utm_source=x", 1)).toBe("queued");
    expect(frontier.consider("https://ex.test/list?a=1&b=2", 1)).toBe("duplicate");
    expect(frontier.consider("https://ex.test/list?a=1&b=3#top", 2)).toBe("queued");
    expect(frontier.consider("https://ex.test/list?a=1&b=3", 1)).toBe("duplicate");
    expect(frontier.consider("https://other.test/list", 1)).toBe("cross-origin");
    expect(frontier.consider("::not-a-url", 1)).toBe("invalid");
    expect(frontier.consider("https://ex.test/admin/secret", 1)).toBe("filtered");
    expect(frontier.consider("https://ex.test/admin/secret", 2)).toBe("duplicate");
    expect(frontier.consider("https://ex.test/deep", 3)).toBe("too-deep");
    expect(frontier.filterSkipped).toBe(1);
    expect(frontier.depthSkipped).toBe(1);
    expect(frontier.size).toBe(2);
    expect(frontier.shift()).toEqual({ url: "https://ex.test/list?b=2&a=1&utm_source=x", depth: 1 });
    expect(frontier.shift()).toEqual({ url: "https://ex.test/list?a=1&b=3", depth: 2 });
    expect(frontier.shift()).toBeUndefined();

    const plain = createPageFrontier({ siteOrigin: "https://ex.test", keepQuery: false });
    expect(plain.consider("https://ex.test/list?page=1", 1)).toBe("queued");
    expect(plain.consider("https://ex.test/list?page=2", 1)).toBe("duplicate");
  });
});

describe("第 132 轮：discoverSitemapUrls 查询规范化去重", () => {
  const sitemap = `<urlset>
    <url><loc>https://ex.test/list?b=2&amp;a=1</loc></url>
    <url><loc>https://ex.test/list?a=1&amp;b=2</loc></url>
    <url><loc>https://ex.test/list?a=1&amp;b=3</loc></url>
    <url><loc>https://ex.test/list?a=1&amp;b=2&amp;utm_source=x</loc></url>
    <url><loc>https://ex.test/noquery</loc></url>
    <url><loc>https://ex.test/noquery?utm_medium=y</loc></url>
  </urlset>`;

  it("keepQuery=true 时按 pageIdentityKey 合并乱序/忽略参数候选；默认保留原始 URL 行为", async () => {
    const fetchImpl = mkFetch({ "https://ex.test/sitemap.xml": sitemap });
    const kept = await discoverSitemapUrls("https://ex.test", {
      fetchImpl,
      keepQuery: true,
      ignoreQueryParams: ["utm_*"],
    });
    expect(kept.urls).toEqual(["https://ex.test/list?b=2&a=1", "https://ex.test/list?a=1&b=3", "https://ex.test/noquery"]);

    const plain = await discoverSitemapUrls("https://ex.test", { fetchImpl });
    expect(plain.urls).toHaveLength(6);
  });

  it("ignoreQueryParams 与 keepQuery 配对及非法模式会直接报错", async () => {
    const fetchImpl = mkFetch({ "https://ex.test/sitemap.xml": sitemap });
    await expect(discoverSitemapUrls("https://ex.test", { fetchImpl, ignoreQueryParams: ["utm_*"] })).rejects.toThrow(
      /ignoreQueryParams 需要 keepQuery=true/,
    );
    await expect(
      discoverSitemapUrls("https://ex.test", { fetchImpl, keepQuery: true, ignoreQueryParams: ["*"] }),
    ).rejects.toThrow(/不能是单独 \*/);
  });
});

describe("第 132 轮：sitemap 查询去重与归档 BFS 集成", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r132-sitemap-"));
    const site = path.join(dir, "src");
    await mkdir(site, { recursive: true });
    const page = (title: string, body: string): string =>
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
    await writeFile(path.join(site, "index.html"), page("首页", `<h1>首页</h1>`));
    await writeFile(path.join(site, "list.html"), page("列表", `<h1>列表页</h1>`));
    const handle = await serve(site, { port: 0, entry: "index.html" });
    const root = handle.url.replace(/\/$/, "");
    await writeFile(path.join(site, "robots.txt"), `User-agent: *\nSitemap: ${root}/sitemap.xml\n`);
    await writeFile(
      path.join(site, "sitemap.xml"),
      `<urlset>` +
        `<url><loc>${root}/list.html?b=2&amp;a=1</loc></url>` +
        `<url><loc>${root}/list.html?a=1&amp;b=2</loc></url>` +
        `<url><loc>${root}/list.html?a=1&amp;b=3</loc></url>` +
        `<url><loc>${root}/list.html?a=1&amp;b=2&amp;utm_source=x</loc></url>` +
        `</urlset>`,
    );
    fx = { dir, base: handle.url, close: () => handle.close() };
  }, 60_000);

  afterAll(async () => {
    await fx.close().catch(() => {});
    await rm(fx.dir, { recursive: true, force: true });
  });

  it("sitemap 只提供查询变体时：等价 query 只入队一次，忽略参数不产生重复页", async () => {
    const progress: string[] = [];
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-keep"),
      jobId: "20261218100000-abcdef01",
      allowLoopback: true,
      maxPages: 4,
      keepQuery: true,
      ignoreQueryParams: ["utm_*"],
      settleMs: 80,
      verifyViewports: [],
      onProgress: (m) => progress.push(m),
    });
    expect(out.pages).toHaveLength(3);
    expect(out.pages.map((p) => p.finalUrl)).toEqual([
      fx.base,
      `${fx.base}list.html?b=2&a=1`,
      `${fx.base}list.html?a=1&b=3`,
    ]);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.crawl).toMatchObject({
      keepQuery: true,
      ignoredQueryParams: ["utm_*"],
      sitemapSeeds: 2,
      remaining: 0,
    });
    expect(progress.some((m) => m.includes("sitemap 发现 2 个同源候选"))).toBe(true);
  }, 120_000);
});
