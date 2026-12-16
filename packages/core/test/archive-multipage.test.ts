import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";

/**
 * 第 103 轮：同域多页镜像抓取。
 *
 * 用本地临时站点（不依赖外网）验证：
 * - 按同源 <a href> 做 BFS，最多抓 maxPages 页
 * - 指向已归档页面的链接本地化成相对路径
 * - 超过页数上限/未抓的同源页面仍指回原站（并计入 anchorsToOrigin）
 * - 默认 maxPages=1 保持旧单页行为
 */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function makeFixtureSite(): Promise<{ dir: string; site: string; base: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kage-multipage-"));
  const site = path.join(dir, "src");
  await mkdir(path.join(site, "assets"), { recursive: true });
  await writeFile(path.join(site, "index.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Home</title><link rel="stylesheet" href="assets/style.css"></head><body><h1>首页</h1><a id="to-a" href="a.html">A</a><a id="to-b" href="b.html">B</a><a id="to-ext" href="https://example.org/x">ext</a><img src="assets/pixel.png" width="1" height="1"><script src="assets/app.js"></script></body></html>`);
  await writeFile(path.join(site, "a.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><title>A</title><link rel="stylesheet" href="assets/style.css"></head><body><h1>A页</h1><a id="back" href="index.html">home</a><a id="to-c" href="c.html">C</a><a id="hash" href="#top">top</a></body></html>`);
  await writeFile(path.join(site, "b.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><title>B</title></head><body><h1>B页</h1><a id="b-to-a" href="a.html">A</a></body></html>`);
  await writeFile(path.join(site, "c.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><title>C</title></head><body><h1>C页</h1></body></html>`);
  await writeFile(path.join(site, "assets", "style.css"), `body{color:#111;background-image:url(pixel.png)}\n`);
  await writeFile(path.join(site, "assets", "app.js"), `console.log("ok");\n`);
  await writeFile(path.join(site, "assets", "pixel.png"), PNG_1X1);
  const handle = await serve(site, { port: 0, entry: "index.html" });
  return { dir, site, base: handle.url, close: () => handle.close() };
}

describe("archive 同域多页抓取（第 103 轮）", () => {
  it("maxPages=3：抓入口 + a + b，c 超上限；已抓页面链接本地化，未抓页面指回原站", async () => {
    const fx = await makeFixtureSite();
    try {
      const out = await archive({
        url: fx.base,
        outRoot: path.join(fx.dir, "out"),
        jobId: "20261216120000-abcdef01",
        allowLoopback: true,
        maxPages: 3,
        settleMs: 100,
        // 本条用例验证多页与脚本资源本地化；默认冻结脚本见 mirror-r107.test.ts
        keepScripts: true,
      });
      expect(out.jobId).toBe("20261216120000-abcdef01");
      // BFS：index → 出队 a（入队 c）→ 出队 b → 达到上限 3；c 不抓
      expect(out.pages.map((p) => p.htmlRel)).toEqual(["index.html", "a.html", "b.html"]);
      expect(out.pages.every((p) => p.httpStatus === 200)).toBe(true);

      const indexHtml = await readFile(path.join(out.siteDir, "index.html"), "utf8");
      const aHtml = await readFile(path.join(out.siteDir, "a.html"), "utf8");
      const bHtml = await readFile(path.join(out.siteDir, "b.html"), "utf8");
      // 已归档页面：本地相对路径
      expect(indexHtml).toContain('href="a.html"');
      expect(indexHtml).toContain('href="b.html"');
      expect(aHtml).toContain('href="index.html"');
      expect(bHtml).toContain('href="a.html"');
      // 超过上限未抓的 c.html：保留原站绝对 URL（不是死链）
      expect(aHtml).toContain(`href="${fx.base.replace(/\/$/, "")}/c.html"`);
      // 外链/锚点原样
      expect(indexHtml).toContain('href="https://example.org/x"');
      expect(aHtml).toContain('href="#top"');
      // 锚点统计：本地化 4（index→a,b；a→index；b→a），指回原站 1（a→c）
      expect(out.rewrite.anchorsLocalized).toBe(4);
      expect(out.rewrite.anchorsToOrigin).toBe(1);
      // 资源本地化（样式/图片/脚本）
      expect(indexHtml).toContain('href="assets/style.css"');
      expect(indexHtml).toContain('src="assets/pixel.png"');
      expect(out.assets.some((a) => a.url.endsWith("/assets/style.css") && a.status === "ok")).toBe(true);
      expect(out.assets.some((a) => a.url.endsWith("/assets/app.js") && a.status === "ok")).toBe(true);

      const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as {
        pageCount?: number;
        pages?: Array<{ htmlRel: string }>;
        rewrite?: { anchorsLocalized?: number; anchorsToOrigin?: number };
      };
      expect(meta.pageCount).toBe(3);
      expect(meta.pages?.map((p) => p.htmlRel)).toEqual(["index.html", "a.html", "b.html"]);
      expect(meta.rewrite?.anchorsLocalized).toBe(4);
      expect(meta.rewrite?.anchorsToOrigin).toBe(1);
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("不传 maxPages（默认 1）：只抓入口页，站内链接指回原站（保持旧行为）", async () => {
    const fx = await makeFixtureSite();
    try {
      const out = await archive({
        url: fx.base,
        outRoot: path.join(fx.dir, "out"),
        jobId: "20261216120001-abcdef02",
        allowLoopback: true,
        settleMs: 100,
      });
      expect(out.pages.map((p) => p.htmlRel)).toEqual(["index.html"]);
      const indexHtml = await readFile(path.join(out.siteDir, "index.html"), "utf8");
      expect(indexHtml).toContain(`href="${fx.base.replace(/\/$/, "")}/a.html"`);
      expect(out.rewrite.anchorsLocalized).toBe(0);
      expect(out.rewrite.anchorsToOrigin).toBe(2);
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }, 120_000);
});