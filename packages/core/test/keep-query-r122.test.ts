import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import type { ArchiveMetaFile } from "../src/artifacts/types";

/**
 * 第 122 轮：--keep-query 多页抓取策略。
 *
 * 默认仍按 origin+pathname 去重（忽略 query），与旧行为一致；
 * keepQuery=true 时 query 变体各自成页、精确导航本地化，未归档的 query 链接不会被误指到已归档页。
 */
describe("第 122 轮：keepQuery 多页查询参数策略", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r122-query-"));
    const site = path.join(dir, "src");
    await mkdir(site, { recursive: true });
    const page = (title: string, body: string): string =>
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
    await writeFile(
      path.join(site, "index.html"),
      page(
        "列表入口",
        `<h1>首页</h1><a id="p1" href="list.html?page=1">第一页</a><a id="p2" href="list.html?page=2">第二页</a><a id="p3" href="list.html?page=3">第三页</a>`,
      ),
    );
    await writeFile(path.join(site, "list.html"), page("列表", `<h1>列表内容</h1>`));
    const handle = await serve(site, { port: 0, entry: "index.html" });
    fx = { dir, base: handle.url, close: () => handle.close() };
  }, 60_000);

  afterAll(async () => {
    await fx.close().catch(() => {});
    await rm(fx.dir, { recursive: true, force: true });
  });

  it("默认 keepQuery=false：所有 query 变体按 pathname 去重，只归档一个 list 页面", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-default"),
      jobId: "20261217140000-abcdef01",
      allowLoopback: true,
      maxPages: 3,
      useSitemap: false,
      settleMs: 80,
      verifyViewports: [],
    });
    expect(out.pages.map((p) => p.htmlRel)).toEqual(["index.html", "list.html"]);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.crawl?.keepQuery).toBe(false);
  }, 120_000);

  it("keepQuery=true：query 变体各自成页（独立本地文件），未归档的 ?page=3 不误指到已归档页", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-keep"),
      jobId: "20261217140001-abcdef02",
      allowLoopback: true,
      maxPages: 3,
      useSitemap: false,
      keepQuery: true,
      settleMs: 80,
      verifyViewports: [],
    });
    expect(out.pages).toHaveLength(3);
    expect(out.pages[0]?.htmlRel).toBe("index.html");
    expect(new Set(out.pages.map((p) => p.htmlRel)).size).toBe(3);
    const urls = out.pages.map((p) => p.finalUrl);
    expect(urls[0]).toBe(fx.base);
    expect(urls.some((u) => u.includes("list.html?page=1"))).toBe(true);
    expect(urls.some((u) => u.includes("list.html?page=2"))).toBe(true);
    expect(urls.some((u) => u.includes("list.html?page=3"))).toBe(false);

    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.crawl?.keepQuery).toBe(true);
    expect(meta.crawl?.remaining).toBeGreaterThanOrEqual(1);

    const indexHtml = await readFile(path.join(out.dir, "site", "index.html"), "utf8");
    const hrefs = [...indexHtml.matchAll(/<a[^>]*href="([^"]+)"[^>]*>/g)].map((m) => m[1] ?? "");
    expect(hrefs).toHaveLength(3);
    // 前两个 query 链接被本地化到两个不同的本地页面文件
    expect(hrefs[0]).toBeTruthy();
    expect(hrefs[1]).toBeTruthy();
    expect(hrefs[0]).not.toBe(hrefs[1]);
    expect(hrefs[0]).not.toContain("list.html?page=1");
    expect(hrefs[1]).not.toContain("list.html?page=2");
    // 第三个链接未归档：保持指向原站 query（精确 query 模式不降级到无 query 页面）
    expect(hrefs[2]).toContain("list.html?page=3");
    expect(hrefs[2]).not.toBe(hrefs[0]);
  }, 120_000);
});