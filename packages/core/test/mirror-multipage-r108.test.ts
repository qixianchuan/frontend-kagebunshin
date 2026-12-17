import { describe, expect, it } from "vitest";
import { cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import { verifyMirror } from "../src/verify/mirror-verify";

/**
 * 第 108 轮：镜像多页逐页画面校验。
 * 归档为每个页面保存原站截图（meta.pages[].shot），verifyMirror 对所有有截图的
 * 归档页做原站 vs 本地 HTTP 镜像像素/破图/字体/本地请求校验；顶层字段保持入口页兼容。
 */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function makeMultiSite(): Promise<{ dir: string; base: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kage-mirror-r108-"));
  const site = path.join(dir, "src");
  await mkdir(path.join(site, "assets"), { recursive: true });
  await mkdir(path.join(site, "sub"), { recursive: true });
  await writeFile(
    path.join(site, "index.html"),
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>R108 首页</title>
<link rel="stylesheet" href="assets/style.css"></head>
<body><h1>首页标题</h1><a href="b.html">去 B 页</a><img src="assets/pixel.png" width="40" height="40" alt="px"></body></html>`,
  );
  await writeFile(
    path.join(site, "b.html"),
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>R108 子页</title>
<link rel="stylesheet" href="assets/style.css"></head>
<body><h1>子页标题</h1><a href="index.html">回首页</a><div class="hero">子页内容区块</div></body></html>`,
  );
  await writeFile(
    path.join(site, "assets", "style.css"),
    `body{margin:0;padding:24px;background:#e8f0fe;font-family:sans-serif}\nh1{font-size:32px;color:#1d4ed8}\n.hero{height:360px;margin-top:16px;background:#bfdbfe}\n`,
  );
  await writeFile(path.join(site, "assets", "pixel.png"), PNG_1X1);
  const handle = await serve(site, { port: 0, entry: "index.html" });
  return { dir, base: handle.url, close: () => handle.close() };
}

describe("第 108 轮：镜像多页逐页画面校验", () => {
  it("每页保存原站截图，verifyMirror 逐页校验通过并输出子页 render/diff", async () => {
    const fx = await makeMultiSite();
    try {
      const out = await archive({
        url: fx.base,
        outRoot: path.join(fx.dir, "out"),
        jobId: "20261217090000-abcdef01",
        allowLoopback: true,
        maxPages: 2,
        verifyViewports: [],
        settleMs: 100,
      });
      expect(out.pages.length).toBe(2);
      expect(out.pages[0]?.shot).toBe("shots/1440.png");
      expect(out.pages[1]?.shot).toBe("shots/pages/page-2.png");
      expect((await stat(path.join(out.dir, "shots", "pages", "page-2.png"))).size).toBeGreaterThan(100);
      const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as {
        pages?: Array<{ htmlRel?: string; shot?: string }>;
      };
      expect(meta.pages?.map((p) => p.shot)).toEqual(["shots/1440.png", "shots/pages/page-2.png"]);

      const r = await verifyMirror(out.dir, { threshold: 90 });
      expect(r.verified).toBe(true);
      expect(r.pass).toBe(true);
      expect(r.failures).toEqual([]);
      expect(r.pages?.length).toBe(2);
      expect(r.pages?.every((p) => p.pass && p.verified)).toBe(true);
      expect(r.pages?.map((p) => p.htmlRel)).toEqual(["index.html", "b.html"]);
      expect(r.mirrorShotRel).toBe("mirror/render.png");
      expect(r.pages?.[1]?.mirrorShotRel).toBe("mirror/pages/page-2/render.png");
      expect(r.pages?.[1]?.diffRel).toBe("mirror/pages/page-2/diff.png");
      expect((await stat(path.join(out.dir, "mirror", "pages", "page-2", "render.png"))).size).toBeGreaterThan(100);
      expect((await stat(path.join(out.dir, "mirror", "pages", "page-2", "diff.png"))).size).toBeGreaterThan(50);
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }, 180_000);

  it("子页画面被改坏 → 顶层 pass=false 且 failures 指明子页；入口页自身仍通过", async () => {
    const fx = await makeMultiSite();
    try {
      const out = await archive({
        url: fx.base,
        outRoot: path.join(fx.dir, "out"),
        jobId: "20261217090001-abcdef02",
        allowLoopback: true,
        maxPages: 2,
        verifyViewports: [],
        settleMs: 100,
      });
      const broken = path.join(fx.dir, "broken-copy");
      await cp(out.dir, broken, { recursive: true });
      const bPath = path.join(broken, "site", "b.html");
      const bHtml = await readFile(bPath, "utf8");
      await writeFile(
        bPath,
        bHtml.replace("</body>", `<div style="position:fixed;inset:0;background:#ff0000;z-index:999"></div></body>`),
      );
      const bad = await verifyMirror(broken, { threshold: 90 });
      expect(bad.verified).toBe(true);
      expect(bad.pass).toBe(false);
      expect(bad.failures.join("；")).toMatch(/子页 b\.html：视觉相似度/);
      expect(bad.pages?.[0]?.pass).toBe(true);
      expect(bad.pages?.[1]?.pass).toBe(false);
      expect(bad.pages?.[1]?.pixelSimilarity).toBeLessThan(90);
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }, 180_000);
});