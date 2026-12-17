import { describe, expect, it } from "vitest";
import { cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import { verifyMirror } from "../src/verify/mirror-verify";

/**
 * 第 107 轮：镜像资源补全（嵌套 @import / 内联 style url() / 懒加载 data-src / SVG image）
 * + 镜像画面校验（原站截图 vs 本地 HTTP 副本像素比对、破图/字体/本地请求失败统计）。
 */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function makeSite(): Promise<{ dir: string; site: string; base: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kage-mirror-r107-"));
  const site = path.join(dir, "src");
  await mkdir(path.join(site, "assets", "nested"), { recursive: true });
  await mkdir(path.join(site, "img"), { recursive: true });
  await writeFile(
    path.join(site, "index.html"),
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>R107</title>
<link rel="stylesheet" href="assets/main.css">
</head><body style="margin:0">
<div id="hero" style="height:120px;background-color:#dbeafe;background-image:url(assets/inline.png);background-repeat:repeat-x">Hello Mirror 107</div>
<img id="lazy" data-src="assets/lazy.png" width="40" height="40" alt="lazy">
<svg width="40" height="40" viewBox="0 0 40 40"><image href="assets/pixel.png" width="40" height="40"></image></svg>
<script>
  var im = document.getElementById("lazy");
  im.src = im.getAttribute("data-src");
  im.addEventListener("load", function () { document.title = "R107-loaded"; });
</script>
</body></html>`,
  );
  await writeFile(
    path.join(site, "assets", "main.css"),
    `@import url("nested/theme.css");\n#hero{font-weight:700;color:#111827;}\n`,
  );
  await writeFile(
    path.join(site, "assets", "nested", "theme.css"),
    `#hero{background-color:#bfdbfe;background-image:url("../../img/bg.png");background-repeat:repeat-x;}\n`,
  );
  for (const p of ["assets/inline.png", "assets/lazy.png", "assets/pixel.png", "img/bg.png"]) {
    await writeFile(path.join(site, p), PNG_1X1);
  }
  const handle = await serve(site, { port: 0, entry: "index.html" });
  return { dir, site, base: handle.url, close: () => handle.close() };
}

describe("第 107 轮：镜像资源补全与画面校验", () => {
  it("嵌套 @import CSS 递归下载并重写；内联 style url()/data-src/SVG image 被收集并本地化；入口截图落盘", async () => {
    const fx = await makeSite();
    try {
      const out = await archive({
        url: fx.base,
        outRoot: path.join(fx.dir, "out"),
        jobId: "20261216130000-abcdef01",
        allowLoopback: true,
        verifyViewports: [],
        settleMs: 100,
      });
      // 嵌套 @import 的 CSS 必须被下载，且内部 url() 也被下载并重写
      expect(out.assets.some((a) => a.url.endsWith("/assets/nested/theme.css") && a.status === "ok")).toBe(true);
      expect(out.assets.some((a) => a.url.endsWith("/img/bg.png") && a.status === "ok")).toBe(true);
      expect(out.assets.some((a) => a.url.endsWith("/assets/inline.png") && a.status === "ok")).toBe(true);
      expect(out.assets.some((a) => a.url.endsWith("/assets/lazy.png") && a.status === "ok")).toBe(true);
      const mainCss = await readFile(path.join(out.siteDir, "assets", "main.css"), "utf8");
      expect(mainCss).toContain("@import");
      expect(mainCss).toContain("nested/theme.css");
      expect(mainCss).not.toContain(fx.base.replace(/\/$/, "") + "/assets/nested/theme.css");
      const themeCss = await readFile(path.join(out.siteDir, "assets", "nested", "theme.css"), "utf8");
      expect(themeCss).toContain("bg.png");
      expect(themeCss).not.toContain(fx.base.replace(/\/$/, "") + "/img/bg.png");
      const html = await readFile(path.join(out.siteDir, "index.html"), "utf8");
      // 第 107 轮：默认冻结脚本（快照已执行过，避免本地再次执行造成重复注入）
      expect(html).not.toMatch(/<script\b/i);
      expect(html).toContain("data-src=\"assets/lazy.png\"");
      expect(html).toContain('src="assets/lazy.png"');
      expect(html).not.toContain("data-src=\"http");
      expect(html).toContain("background-image:url(&quot;assets/inline.png&quot;)");
      expect(html).toContain("<image");
      expect(html).toContain("pixel.png");
      // 显式 keepScripts: true 时保留原站脚本（需要交互时使用）
      const kept = await archive({
        url: fx.base,
        outRoot: path.join(fx.dir, "out-keep"),
        jobId: "20261216130002-abcdef03",
        allowLoopback: true,
        verifyViewports: [],
        settleMs: 100,
        keepScripts: true,
      });
      const keptHtml = await readFile(path.join(kept.siteDir, "index.html"), "utf8");
      expect(keptHtml).toMatch(/<script\b/i);
      expect(keptHtml).toContain("data-src=\"assets/lazy.png\"");
      // 入口页原站截图落盘
      expect(out.entryShot).toBe("shots/1440.png");
      expect((await stat(path.join(out.dir, "shots", "1440.png"))).size).toBeGreaterThan(100);
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("verifyMirror：原站截图 vs 本地 HTTP 镜像像素比对通过；删除 CSS 后判定失败", async () => {
    const fx = await makeSite();
    try {
      const outRoot = path.join(fx.dir, "out");
      const out = await archive({
        url: fx.base,
        outRoot,
        jobId: "20261216130001-abcdef02",
        allowLoopback: true,
        verifyViewports: [],
        settleMs: 100,
      });
      const ok = await verifyMirror(out.dir, { threshold: 90 });
      expect(ok.verified).toBe(true);
      expect(ok.pass).toBe(true);
      expect(ok.failures).toEqual([]);
      expect(ok.pixelSimilarity).toBeGreaterThan(95);
      expect(ok.brokenImages).toBe(0);
      expect(ok.fontErrors).toBe(0);
      expect(ok.localFailedRequests).toBe(0);
      expect(ok.diffRel).toBe("mirror/diff.png");
      expect(ok.mirrorShotRel).toBe("mirror/render.png");
      expect((await stat(path.join(out.dir, "mirror", "mirror-report.json"))).size).toBeGreaterThan(50);

      // 破坏副本：删除嵌套 CSS → 本地请求失败 + 画面变样，校验必须判未通过
      const brokenDir = path.join(outRoot, "broken-copy");
      await cp(out.dir, brokenDir, { recursive: true });
      await rm(path.join(brokenDir, "site", "assets", "nested", "theme.css"));
      const bad = await verifyMirror(brokenDir, { threshold: 90 });
      expect(bad.verified).toBe(true);
      expect(bad.pass).toBe(false);
      expect(bad.localFailedRequests).toBeGreaterThan(0);
      expect(bad.failures.join("；")).toMatch(/本地资源请求失败|视觉相似度/);
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }, 180_000);
});