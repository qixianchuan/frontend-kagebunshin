import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import { discoverSitemapUrls, looksLikeHtmlPageUrl, parseSitemapXml } from "../src/capture/sitemap";
import type { ArchiveMetaFile } from "../src/artifacts/types";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function mkFetch(routes: Record<string, string>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = routes[url];
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(body, { status: 200, headers: { "content-type": "application/xml" } });
  }) as typeof fetch;
}

describe("第 121 轮：sitemap 解析与发现（纯函数/假 fetch）", () => {
  it("parseSitemapXml 支持 urlset 与 sitemapindex，解码 &amp; 并区分页面/子 sitemap", () => {
    const urlset = parseSitemapXml(
      `<?xml version="1.0"?><urlset><url><loc>https://ex.test/a?x=1&amp;y=2</loc></url><url><loc>https://ex.test/b/</loc></url></urlset>`,
    );
    expect(urlset.urls).toEqual(["https://ex.test/a?x=1&y=2", "https://ex.test/b/"]);
    expect(urlset.children).toEqual([]);

    const index = parseSitemapXml(
      `<sitemapindex><sitemap><loc>https://ex.test/sitemap-1.xml</loc></sitemap><sitemap><loc>https://ex.test/sitemap-2.xml</loc></sitemap></sitemapindex>`,
    );
    expect(index.children).toEqual(["https://ex.test/sitemap-1.xml", "https://ex.test/sitemap-2.xml"]);
  });

  it("looksLikeHtmlPageUrl 接受目录/无扩展名/html/php，拒绝图片/xml/跨协议", () => {
    expect(looksLikeHtmlPageUrl("https://ex.test/")).toBe(true);
    expect(looksLikeHtmlPageUrl("https://ex.test/docs/")).toBe(true);
    expect(looksLikeHtmlPageUrl("https://ex.test/about")).toBe(true);
    expect(looksLikeHtmlPageUrl("https://ex.test/about.html")).toBe(true);
    expect(looksLikeHtmlPageUrl("https://ex.test/list?page=2")).toBe(true);
    expect(looksLikeHtmlPageUrl("https://ex.test/logo.png")).toBe(false);
    expect(looksLikeHtmlPageUrl("https://ex.test/feed.xml")).toBe(false);
    expect(looksLikeHtmlPageUrl("https://ex.test/a.pdf")).toBe(false);
    expect(looksLikeHtmlPageUrl("ftp://ex.test/a")).toBe(false);
  });

  it("discoverSitemapUrls：机器人 Sitemap → sitemapindex → 子 sitemap；只收同源 HTML 页面", async () => {
    const routes: Record<string, string> = {
      "https://ex.test/robots.txt": "User-agent: *\nSitemap: https://ex.test/sm-index.xml\n",
      "https://ex.test/sm-index.xml":
        `<sitemapindex><sitemap><loc>https://ex.test/sm-pages.xml</loc></sitemap><sitemap><loc>https://other.test/ext.xml</loc></sitemap></sitemapindex>`,
      "https://ex.test/sm-pages.xml":
        `<urlset><url><loc>https://ex.test/a.html</loc></url><url><loc>https://ex.test/img/x.png</loc></url><url><loc>https://other.test/page</loc></url><url><loc>https://ex.test/about</loc></url></urlset>`,
    };
    const r = await discoverSitemapUrls("https://ex.test", { fetchImpl: mkFetch(routes) });
    expect(r.source).toBe("https://ex.test/sm-index.xml");
    expect(r.sitemapsFetched).toBe(2);
    expect(r.urls.sort()).toEqual(["https://ex.test/a.html", "https://ex.test/about"]);
  });

  it("discoverSitemapUrls：robots 没有 Sitemap 行时回退 /sitemap.xml；404 静默返回空", async () => {
    const r = await discoverSitemapUrls("https://ex.test", {
      fetchImpl: mkFetch({
        "https://ex.test/robots.txt": "User-agent: *\nDisallow: /private\n",
        "https://ex.test/sitemap.xml": "<urlset><url><loc>https://ex.test/x/</loc></url></urlset>",
      }),
    });
    expect(r.urls).toEqual(["https://ex.test/x/"]);
    expect(r.sitemapsFetched).toBe(1);

    const empty = await discoverSitemapUrls("https://none.test", { fetchImpl: mkFetch({}) });
    expect(empty).toEqual({ urls: [], sitemapsFetched: 0, source: null });
  });
});

describe("第 121 轮：多页发现过滤/深度/sitemap 集成", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r121-crawl-"));
    const site = path.join(dir, "src");
    await mkdir(path.join(site, "assets"), { recursive: true });
    await mkdir(path.join(site, "admin"), { recursive: true });
    const page = (title: string, body: string): string =>
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
    await writeFile(
      path.join(site, "index.html"),
      page(
        "首页",
        `<h1>首页</h1><a href="a.html">A</a><a href="admin/secret.html">Secret</a><a href="b.html">B</a>`,
      ),
    );
    await writeFile(path.join(site, "a.html"), page("A", `<h1>A页</h1><a href="c.html">C</a>`));
    await writeFile(path.join(site, "b.html"), page("B", `<h1>B页</h1><a href="c.html">C</a>`));
    await writeFile(path.join(site, "c.html"), page("C", `<h1>C页</h1>`));
    await writeFile(path.join(site, "admin", "secret.html"), page("Secret", `<h1>后台页</h1>`));
    await writeFile(path.join(site, "sitemap-only.html"), page("Sitemap", `<h1>Sitemap 专属页</h1>`));
    await writeFile(path.join(site, "assets", "pixel.png"), PNG_1X1);
    const handle = await serve(site, { port: 0, entry: "index.html" });
    await writeFile(
      path.join(site, "robots.txt"),
      `User-agent: *\nSitemap: ${handle.url.replace(/\/$/, "")}/sitemap.xml\n`,
    );
    await writeFile(
      path.join(site, "sitemap.xml"),
      `<urlset><url><loc>${handle.url.replace(/\/$/, "")}/sitemap-only.html</loc></url>` +
        `<url><loc>${handle.url.replace(/\/$/, "")}/assets/pixel.png</loc></url></urlset>`,
    );
    fx = { dir, base: handle.url, close: () => handle.close() };
  }, 60_000);

  afterAll(async () => {
    await fx.close().catch(() => {});
    await rm(fx.dir, { recursive: true, force: true });
  });

  it("include/exclude + maxDepth=1 + sitemap：只抓通过过滤的入口链接与 sitemap 候选，深度外与排除项如实报数", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out1"),
      jobId: "20261217130000-abcdef01",
      allowLoopback: true,
      maxPages: 10,
      includePaths: ["^/(a\\.html|b\\.html|c\\.html|sitemap-only\\.html)$"],
      excludePaths: ["secret"],
      maxDepth: 1,
      settleMs: 100,
      verifyViewports: [],
    });
    expect(out.pages.map((p) => p.htmlRel)).toEqual(["index.html", "a.html", "b.html", "sitemap-only.html"]);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.crawl).toMatchObject({
      maxDepth: 1,
      sitemapSeeds: 1,
      filterSkipped: 1, // admin/secret.html 被 include/exclude 过滤
      depthSkipped: 1, // a.html 里的 c.html 超过 depth=1
      remaining: 0,
    });
    expect(out.warnings.some((w) => w.includes("include/exclude 规则过滤掉 1 个"))).toBe(true);
    expect(out.warnings.some((w) => w.includes("超过最大深度 1 跳过 1 个"))).toBe(true);
  }, 120_000);

  it("useSitemap=false 且不限制深度/过滤：sitemap 专属页不抓，BFS 正常跟随两层链接", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out2"),
      jobId: "20261217130001-abcdef02",
      allowLoopback: true,
      maxPages: 10,
      excludePaths: ["secret"],
      useSitemap: false,
      settleMs: 100,
      verifyViewports: [],
    });
    expect(out.pages.map((p) => p.htmlRel)).toEqual(["index.html", "a.html", "b.html", "c.html"]);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.crawl).toMatchObject({ maxDepth: null, sitemapSeeds: 0, filterSkipped: 1, depthSkipped: 0, remaining: 0 });
  }, 120_000);
});