import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { serve } from "../src/capture/serve";
import {
  cssResourceRefs,
  downloadArchiveResources,
  extractJsImportRefs,
  isIgnorableEmptyResponse,
} from "../src/capture/archive-resources";

/**
 * 第 110 轮：archive-resources 模块级测试（不开浏览器）。
 *
 * 资源图下载（external CSS、@import/JS import 递归闭包、inline style url()、
 * 脚本冻结、资源上限、空 CSS 降级）从 archive.ts 抽出后，这里直接验证模块契约；
 * 浏览器侧的端到端归档仍由 archive-multipage / mirror-r107 覆盖。
 */

const IMG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

async function makeFixture(): Promise<{
  dir: string;
  base: string;
  close: () => Promise<void>;
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kage-archive-res-r110-"));
  const src = path.join(dir, "src");
  await mkdir(path.join(src, "nested"), { recursive: true });
  await mkdir(path.join(src, "img"), { recursive: true });
  await writeFile(path.join(src, "index.html"), "<!DOCTYPE html><html></html>", "utf8");
  await writeFile(path.join(src, "main.css"), '@import url("nested/theme.css");\n.a{background:url("/img/bg.png");}\n', "utf8");
  await writeFile(path.join(src, "nested", "theme.css"), '.b{background:url("/img/bg2.png");}\n', "utf8");
  await writeFile(path.join(src, "empty.css"), "", "utf8");
  await writeFile(path.join(src, "app.js"), 'import("./chunk.js");\nexport * from "./dep.js";\n', "utf8");
  await writeFile(path.join(src, "chunk.js"), 'import("./sub.js");\n', "utf8");
  await writeFile(path.join(src, "dep.js"), "console.log('dep');\n", "utf8");
  await writeFile(path.join(src, "sub.js"), "console.log('sub');\n", "utf8");
  for (const p of ["img/bg.png", "img/bg2.png", "img/inline.png", "img/task.png"]) {
    await writeFile(path.join(src, p), IMG);
  }
  const handle = await serve(src, { port: 0, entry: "index.html" });
  return { dir, base: handle.url, close: () => handle.close() };
}

const relFor = (absUrl: string): string => {
  const p = new URL(absUrl).pathname.replace(/^\/+/, "");
  return p || "index.bin";
};

describe("archive-resources：资源图下载模块（第 110 轮）", () => {
  it("external CSS + 嵌套 @import + 内联 style url() + JS 动态 import 递归闭包全部下载", async () => {
    const fx = await makeFixture();
    try {
      const siteDir = path.join(fx.dir, "site");
      await mkdir(siteDir, { recursive: true });
      const warnings: string[] = [];
      const logs: string[] = [];
      const out = await downloadArchiveResources({
        siteDir,
        finalUrl: fx.base,
        userAgent: "kage-test",
        allowLoopback: true,
        assetLimit: 50,
        keepScripts: true,
        cssLinks: [`${fx.base}/main.css`],
        inlineStyles: [{ text: 'body{background:url("/img/inline.png")}', baseUrl: fx.base }],
        tasks: [
          { url: `${fx.base}/img/task.png`, kind: "image" },
          { url: `${fx.base}/app.js`, kind: "script" },
          // 与 cssLinks 同 URL 的样式任务不再重复下载
          { url: `${fx.base}/main.css`, kind: "style-or-font" },
        ],
        localRelFor: relFor,
        warnings,
        log: (m) => logs.push(m),
      });

      const statusOf = (suffix: string): string | undefined => out.assets.find((a) => a.url.endsWith(suffix))?.status;
      for (const p of [
        "/main.css",
        "/nested/theme.css",
        "/img/bg.png",
        "/img/bg2.png",
        "/img/inline.png",
        "/img/task.png",
        "/app.js",
        "/chunk.js",
        "/dep.js",
        "/sub.js",
      ]) {
        expect(statusOf(p), `${p} 应下载成功`).toBe("ok");
      }
      expect(out.cssDownloaded).toBe(1);
      expect(out.cssLocalMap[`${fx.base}/main.css`]).toBe("main.css");
      expect(out.cssLocalMap[`${fx.base}/nested/theme.css`]).toBe("nested/theme.css");
      expect((await stat(path.join(siteDir, "nested", "theme.css"))).isFile()).toBe(true);
      expect((await stat(path.join(siteDir, "img", "bg2.png"))).isFile()).toBe(true);
      expect((await stat(path.join(siteDir, "sub.js"))).isFile()).toBe(true);
      // 主 CSS 只出现一次（不因 tasks 中重复出现而生成第二份）
      expect(out.assets.filter((a) => a.url.endsWith("/main.css"))).toHaveLength(1);
      expect(warnings).toEqual([]);
      expect(logs.join("\n")).toContain("下载资源");
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  });

  it("冻结脚本跳过 script 资源；资源上限记 skipped；空 CSS 记 fail + warning 不崩", async () => {
    const fx = await makeFixture();
    try {
      const siteDir = path.join(fx.dir, "site");
      await mkdir(siteDir, { recursive: true });
      const warnings: string[] = [];
      const out = await downloadArchiveResources({
        siteDir,
        finalUrl: fx.base,
        userAgent: "kage-test",
        allowLoopback: true,
        assetLimit: 2,
        keepScripts: false,
        cssLinks: [`${fx.base}/empty.css`],
        inlineStyles: [],
        tasks: [
          { url: `${fx.base}/img/task.png`, kind: "image" },
          { url: `${fx.base}/img/bg.png`, kind: "image" },
          { url: `${fx.base}/app.js`, kind: "script" },
        ],
        localRelFor: relFor,
        warnings,
      });
      expect(out.assets.find((a) => a.url.endsWith("/empty.css"))).toMatchObject({ status: "fail", error: "空响应" });
      expect(out.cssDownloaded).toBe(0);
      expect(warnings.some((w) => w.includes("CSS 空响应"))).toBe(true);
      // 冻结脚本：script 资源完全不进入资产清单
      expect(out.assets.some((a) => a.url.endsWith("/app.js"))).toBe(false);
      expect((await readFile(path.join(fx.dir, "src", "app.js"), "utf8")).length).toBeGreaterThan(0);
      // 两个名额：空 CSS 已占一个，两个 image 中一个 ok，另一个 skipped
      const imgs = out.assets.filter((a) => a.kind === "image");
      expect(imgs.map((a) => a.status).sort()).toEqual(["ok", "skipped"]);
      expect(imgs.find((a) => a.status === "skipped")?.error).toContain("超过资源上限");
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  });

  it("cssResourceRefs / extractJsImportRefs：解析 url()/@import 与相对/动态 import，忽略 bare import", () => {
    const cssRefs = cssResourceRefs('@import "a.css";\n.x{background:url("../img/x.png")}', "https://e.com/css/main.css");
    expect(cssRefs).toContain("https://e.com/css/a.css");
    expect(cssRefs).toContain("https://e.com/img/x.png");
    const jsRefs = extractJsImportRefs(
      'import a from "./a.js"; import("./b.js"); import "./c.js"; import x from "vue"; export * from "../d.js";',
    );
    expect(jsRefs).toEqual(expect.arrayContaining(["./a.js", "./b.js", "./c.js", "../d.js"]));
    expect(jsRefs).not.toContain("vue");
  });

  it("isIgnorableEmptyResponse：2xx 且 Content-Length:0 或 204 的统计像素视为可忽略；404/正常响应不忽略", () => {
    expect(isIgnorableEmptyResponse(200, { "content-length": "0" })).toBe(true);
    expect(isIgnorableEmptyResponse(200, { "content-length": " 0 " })).toBe(true);
    expect(isIgnorableEmptyResponse(204, {})).toBe(true);
    expect(isIgnorableEmptyResponse(200, { "content-length": "12" })).toBe(false);
    expect(isIgnorableEmptyResponse(200, {})).toBe(false);
    expect(isIgnorableEmptyResponse(404, { "content-length": "0" })).toBe(false);
    expect(isIgnorableEmptyResponse(500, { "content-length": "0" })).toBe(false);
  });

  it("第 124 轮：maxTotalBytes 总字节预算——两个 4B 图片只写一个，另一个 skipped=超过总字节预算，totalBytes 不超预算", async () => {
    const fx = await makeFixture();
    try {
      const siteDir = path.join(fx.dir, "site");
      await mkdir(siteDir, { recursive: true });
      const out = await downloadArchiveResources({
        siteDir,
        finalUrl: fx.base,
        userAgent: "kage-test",
        allowLoopback: true,
        assetLimit: 50,
        maxTotalBytes: 4,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [
          { url: `${fx.base}/img/task.png`, kind: "image" },
          { url: `${fx.base}/img/bg.png`, kind: "image" },
        ],
        localRelFor: relFor,
        warnings: [],
      });
      expect(out.totalBytes).toBe(4);
      const imgs = out.assets.filter((a) => a.kind === "image");
      expect(imgs.map((a) => a.status).sort()).toEqual(["ok", "skipped"]);
      const ok = imgs.find((a) => a.status === "ok")!;
      const skipped = imgs.find((a) => a.status === "skipped")!;
      expect(skipped.error).toBe("超过总字节预算");
      expect(skipped.localPath).toBeUndefined();
      expect((await stat(path.join(siteDir, ok.localPath!))).size).toBe(4);
      await expect(stat(path.join(siteDir, relFor(skipped.url)))).rejects.toThrow();
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  });

  it("第 124 轮：maxTotalBytes 覆盖 external CSS——超预算 CSS 记 skipped+warning，不再进入资源队列预算", async () => {
    const fx = await makeFixture();
    try {
      const siteDir = path.join(fx.dir, "site");
      await mkdir(siteDir, { recursive: true });
      const warnings: string[] = [];
      const out = await downloadArchiveResources({
        siteDir,
        finalUrl: fx.base,
        userAgent: "kage-test",
        allowLoopback: true,
        assetLimit: 50,
        maxTotalBytes: 1,
        keepScripts: false,
        cssLinks: [`${fx.base}/main.css`],
        inlineStyles: [],
        tasks: [{ url: `${fx.base}/img/task.png`, kind: "image" }],
        localRelFor: relFor,
        warnings,
      });
      const css = out.assets.find((a) => a.url.endsWith("/main.css"));
      expect(css).toMatchObject({ status: "skipped", error: "超过总字节预算" });
      expect(out.cssDownloaded).toBe(0);
      expect(out.totalBytes).toBe(0);
      expect(warnings.some((w) => w.includes("CSS 跳过（超出总字节预算"))).toBe(true);
      const img = out.assets.find((a) => a.url.endsWith("/task.png"));
      expect(img).toMatchObject({ status: "skipped", error: "超过总字节预算" });
      await expect(stat(path.join(siteDir, "main.css"))).rejects.toThrow();
      await expect(stat(path.join(siteDir, "img", "task.png"))).rejects.toThrow();
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  });

  it("架构守卫：archive.ts 引用 archive-resources 并保留旧导出，不再内联资源队列实现", () => {
    const archiveSrc = readFileSync(path.resolve(__dirname, "../src/capture/archive.ts"), "utf8");
    const resSrc = readFileSync(path.resolve(__dirname, "../src/capture/archive-resources.ts"), "utf8");
    expect(archiveSrc).toMatch(/from "\.\/archive-resources"/);
    expect(archiveSrc).toMatch(/export \{ writeAssetSafely, extractJsImportRefs \} from "\.\/archive-resources"/);
    expect(archiveSrc).not.toMatch(/async function fetchOne\(/);
    expect(archiveSrc).not.toMatch(/export async function writeAssetSafely\(/);
    expect(archiveSrc).not.toMatch(/const queue: Array<\{ url: string; kind: string \}>/);
    expect(resSrc).toMatch(/export async function downloadArchiveResources\(/);
    expect(resSrc).toMatch(/export async function writeAssetSafely\(/);
    expect(resSrc).toMatch(/export function extractJsImportRefs\(/);
  });
});