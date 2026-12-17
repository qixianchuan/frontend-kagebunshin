import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  canonicalUrlWithNormalizedQuery,
  normalizeQueryParamPatterns,
  normalizeQuerySearch,
} from "../src/util/query";
import { rewriteAnchorHrefs, rewriteHtmlRefs, buildAssetMap } from "../src/capture/rewrite";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import type { ArchiveMetaFile } from "../src/artifacts/types";
import {
  normalizeQuerySearch as normalizeFromPublic,
  normalizeQueryParamPatterns as patternsFromPublic,
} from "../src/index";

/**
 * 第 130 轮：keepQuery 查询参数规范化（参数排序 + --ignore-query-params 忽略精确名/末尾通配）。
 */
describe("第 130 轮：查询参数规范化与忽略模式", () => {
  it("normalizeQuerySearch：按参数名排序、剔除精确/通配忽略项、同键保持原顺序、空结果返回空串", () => {
    expect(normalizeQuerySearch("?b=2&a=1&utm_source=x&utm_medium=y&spm=1", ["utm_*", "spm"])).toBe("?a=1&b=2");
    expect(normalizeQuerySearch("b=2&a=1")).toBe("?a=1&b=2");
    expect(normalizeQuerySearch("?tag=b&a=1&tag=a")).toBe("?a=1&tag=b&tag=a");
    expect(normalizeQuerySearch("?utm_source=x&utm_medium=y", ["utm_*"])).toBe("");
    expect(normalizeQuerySearch("", ["utm_*"])).toBe("");
    expect(canonicalUrlWithNormalizedQuery("https://site.test/p?b=2&a=1&utm_source=x#sec", ["utm_*"])).toBe(
      "https://site.test/p?a=1&b=2",
    );
    expect(canonicalUrlWithNormalizedQuery("not a url")).toBeNull();
    // 公开入口导出同一实现
    expect(normalizeFromPublic("?b=2&a=1")).toBe("?a=1&b=2");
    expect(patternsFromPublic([" utm_* ", "utm_*", "spm"])).toEqual(["utm_*", "spm"]);
  });

  it("normalizeQueryParamPatterns：校验末尾通配/长度/数量并去重", () => {
    expect(normalizeQueryParamPatterns(["utm_*", "spm", " utm_* "])).toEqual(["utm_*", "spm"]);
    expect(normalizeQueryParamPatterns(undefined)).toEqual([]);
    expect(() => normalizeQueryParamPatterns(["a*b"])).toThrow(/只支持末尾通配/);
    expect(() => normalizeQueryParamPatterns(["*"])).toThrow(/只支持末尾通配/);
    expect(() => normalizeQueryParamPatterns(["x".repeat(101)])).toThrow(/过长/);
    expect(() => normalizeQueryParamPatterns(Array.from({ length: 51 }, (_, i) => `p${i}`))).toThrow(/最多 50 条/);
  });

  it("rewriteAnchorHrefs：keepQuery 下等价 query（乱序/带 utm_*）命中同一已归档页，不同参数仍指回原站", () => {
    const pageMap = new Map<string, string>([
      ["https://site.test/item.html?a=1&b=2", "item~1.html"],
      ["https://site.test/item.html?a=1&b=3", "item~2.html"],
    ]);
    const html =
      '<a href="https://site.test/item.html?b=2&a=1&utm_source=x">等价1</a>' +
      '<a href="item.html?utm_medium=y&a=1&b=2">等价2</a>' +
      '<a href="item.html?a=1&b=3">不同页</a>' +
      '<a href="item.html?a=9&b=9">未归档</a>';
    const r = rewriteAnchorHrefs(html, "https://site.test/index.html", "index.html", new Map(), pageMap, true, ["utm_*"]);
    const hrefs = [...r.text.matchAll(/href="([^"]+)"/g)].map((m) => m[1] ?? "");
    expect(hrefs[0]).toBe("item~1.html");
    expect(hrefs[1]).toBe("item~1.html");
    expect(hrefs[2]).toBe("item~2.html");
    expect(hrefs[3]).toBe("https://site.test/item.html?a=9&amp;b=9");
    expect(r.localized).toBe(3);
    expect(r.toOrigin).toBe(1);
  });

  it("rewriteHtmlRefs：解码 HTML 属性里的 &amp; 查询串，命中多参数资源表并本地化", () => {
    const map = buildAssetMap([
      { url: "https://site.test/a.css?x=1&y=2", localPath: "assets/a.css", status: "ok" },
      { url: "https://site.test/b.js?p=1&q=2", localPath: "assets/b.js", status: "ok" },
    ]);
    const html =
      '<link rel="stylesheet" href="https://site.test/a.css?x=1&amp;y=2">' +
      '<script src="https://site.test/b.js?p=1&amp;q=2"></script>';
    const r = rewriteHtmlRefs(html, "https://site.test/index.html", "index.html", map);
    expect(r.text).toContain('href="assets/a.css"');
    expect(r.text).toContain('src="assets/b.js"');
    expect(r.rewritten).toBe(2);
  });
});

describe("第 130 轮：keepQuery + ignoreQueryParams 真实归档回归", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r130-query-"));
    const site = path.join(dir, "src");
    await mkdir(site, { recursive: true });
    const page = (title: string, body: string): string =>
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
    await writeFile(
      path.join(site, "index.html"),
      page(
        "列表入口",
        `<h1>首页</h1>` +
          `<a id="l1" href="list.html?b=2&a=1&utm_source=x">等价一</a>` +
          `<a id="l2" href="list.html?a=1&b=2">等价二</a>` +
          `<a id="l3" href="list.html?a=1&b=3&utm_medium=y">另一页</a>` +
          `<a id="l4" href="list.html?a=9&b=9">未归档</a>`,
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

  it("乱序/带 utm_* 的等价链接只归档一页并本地化到同一文件；不同参数各自成页；未归档仍指原站；crawl 记录忽略模式", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-r130"),
      jobId: "20261217170000-abcdef30",
      allowLoopback: true,
      maxPages: 3,
      useSitemap: false,
      keepQuery: true,
      ignoreQueryParams: ["utm_*"],
      settleMs: 80,
      verifyViewports: [],
    });
    // 入口 + (a=1,b=2) + (a=1,b=3) 共 3 页；两个等价链接没有产生重复页
    expect(out.pages).toHaveLength(3);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.crawl?.keepQuery).toBe(true);
    expect(meta.crawl?.ignoredQueryParams).toEqual(["utm_*"]);
    const indexHtml = await readFile(path.join(out.dir, "site", "index.html"), "utf8");
    const hrefs = [...indexHtml.matchAll(/<a[^>]*href="([^"]+)"[^>]*>/g)].map((m) => m[1] ?? "");
    expect(hrefs).toHaveLength(4);
    expect(hrefs[0]).toBeTruthy();
    expect(hrefs[0]).not.toContain("http");
    expect(hrefs[0]).toBe(hrefs[1]); // 等价 query 命中同一本地页
    expect(hrefs[2]).not.toBe(hrefs[0]); // 不同 b 值 → 不同本地页
    expect(hrefs[2]).not.toContain("http");
    expect(hrefs[3]).toContain("list.html?a=9&amp;b=9"); // 未归档保持原站（HTML 实体转义）
  }, 120_000);
});