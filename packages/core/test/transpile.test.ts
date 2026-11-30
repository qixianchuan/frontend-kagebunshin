import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { transpile } from "../src/codegen/transpile";
import type { CaptureResult } from "../src/ir/schema";

/** 造一个最小但完整的 capture.json，覆盖直译要处理的所有形态 */
function makeFixture(): CaptureResult {
  return {
    irVersion: "0.1",
    kind: "capture",
    meta: {
      url: "https://demo.com/news/list",
      finalUrl: "https://demo.com/news/list",
      title: "列表页",
      charset: "UTF-8",
      ua: "test",
      dpr: 1,
      viewport: { width: 1440, height: 900 },
      scrollHeight: 800,
      scrollWidth: 1440,
      fontsReady: true,
      capturedAt: new Date().toISOString(),
      timings: {},
    },
    nodes: [
      // 背景图节点（引用远程，未下载）
      {
        id: "n0",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 1440, 200],
        style: {
          "background-color": "rgb(255, 255, 255)",
          "background-image": "url(\"https://demo.com/bg.png\")",
          "background-repeat": "no-repeat",
        },
      },
      // <img> 引用已下载素材
      {
        id: "n1",
        parent: 0,
        depth: 1,
        tag: "img",
        src: "https://demo.com/card.png",
        alt: "卡片图",
        rect: [100, 10, 200, 150],
        style: {},
      },
      // 带文本的节点
      { id: "n2", parent: 0, depth: 1, tag: "h1", rect: [40, 20, 300, 40], style: { "font-size": "28px" }, text: "列表" },
      // 伪元素（带背景图 + content）
      {
        id: "n3",
        parent: 0,
        depth: 1,
        tag: "span",
        rect: [50, 100, 60, 40],
        style: {},
        pse: {
          before: {
            content: '"★"',
            style: { "background-image": "url(\"https://demo.com/icon.png\")" },
          },
        },
      },
    ],
    assets: [
      { id: "a1", url: "https://demo.com/card.png", kind: "image", status: "ok", localPath: "assets/a1.png", bytes: 123 },
      { id: "a2", url: "https://demo.com/icon.png", kind: "background", status: "ok", localPath: "assets/a2.png", bytes: 45 },
      { id: "a3", url: "https://demo.com/bg.png", kind: "background", status: "fail", error: "HTTP 404" },
    ],
    shots: { "1440": "shots/1440.png" },
    risks: [],
    stats: { nodeCount: 4, hiddenCount: 0, inlineAssetCount: 0 },
  };
}

describe("transpile", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "kage-t-"));
    await mkdir(path.join(dir, "assets"), { recursive: true });
    await writeFile(path.join(dir, "assets", "a1.png"), "x");
    await writeFile(path.join(dir, "assets", "a2.png"), "x");
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(makeFixture()));
  });

  it("按路由推断文件名：/news/list → list.html", async () => {
    const r = await transpile(dir);
    expect(r.fileName).toBe("list.html");
    expect(r.route).toBe("/news/list");
    expect(existsSync(r.htmlPath)).toBe(true);
  });

  it("--name 覆盖文件名", async () => {
    const r = await transpile(dir, { fileName: "list-all.html" });
    expect(r.fileName).toBe("list-all.html");
    expect(existsSync(r.htmlPath)).toBe(true);
  });

  it("写 kage.manifest.json 记录路由与文件", async () => {
    const r = await transpile(dir);
    const manifest = JSON.parse(await readFile(path.join(path.dirname(r.htmlPath), "kage.manifest.json"), "utf8"));
    expect(manifest.route).toBe("/news/list");
    expect(manifest.file).toBe("list.html");
    expect(manifest.css).toBe("css/style.css");
  });

  it("CSS 模式：html 与 css 分别产出，且引用前缀正确（bug 2 的回归）", async () => {
    const r = await transpile(dir);
    expect(r.cssPath).toBeTruthy();
    expect(existsSync(r.cssPath)).toBe(true);
    const css = await readFile(r.cssPath!, "utf8");
    // css 文件在 out/css/ 里，素材要写 ../assets/（不是 assets/）
    expect(css).toContain('url("../assets/');
    expect(css).not.toContain('url("assets/');
    const html = await readFile(r.htmlPath, "utf8");
    // html 相对 out/，素材写 assets/
    expect(html).toContain('src="assets/');
    expect(html).toContain('<link rel="stylesheet" href="css/style.css">');
  });

  it("失败的素材不写本地路径，保留远程 URL", async () => {
    const r = await transpile(dir);
    const css = await readFile(r.cssPath!, "utf8");
    expect(css).toContain('url("https://demo.com/bg.png")');
  });

  it("自包含产物把素材链接进 out/assets", async () => {
    const r = await transpile(dir);
    expect(existsSync(path.join(path.dirname(r.htmlPath), "assets", "a1.png"))).toBe(true);
    expect(existsSync(path.join(path.dirname(r.htmlPath), "assets", "a2.png"))).toBe(true);
  });

  it("inline 模式：样式内联，无 css 文件", async () => {
    const r = await transpile(dir, { css: "inline", fileName: "inline.html" });
    expect(r.cssPath).toBeUndefined();
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain('style="position:absolute');
    expect(html).not.toContain('href="css/style.css"');
  });

  it("文本做 HTML 转义（防 XSS）", async () => {
    const fixture = makeFixture();
    fixture.nodes[2]!.text = '<script>alert(1)</script>';
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(dir, { fileName: "xss.html" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("伪元素拍平为兄弟节点并渲染 content", async () => {
    const r = await transpile(dir);
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain("data-pseudo=\"before\"");
    expect(html).toContain("★");
  });

  it("img 保留 alt", async () => {
    const r = await transpile(dir);
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain('alt="卡片图"');
  });

  it("产物带来源声明（合规要求）", async () => {
    const r = await transpile(dir);
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain("Source: https://demo.com/news/list");
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
});

/**
 * 路径前缀的三条回归（code review 揪出的真缺陷）。
 * 三处曾各自写死前缀，只在默认参数下正确：
 *   inline 模式用了 css 的 ../assets（html 在 out/ 根，断图）
 *   cssDir 配成多级时固定 ../assets（少一层，指向 out/a/assets）
 */
describe("transpile · 素材路径前缀（三套基准目录）", () => {
  let job: string;
  const bgUrl = "https://demo.com/bg2.png";

  beforeAll(async () => {
    job = await mkdtemp(path.join(os.tmpdir(), "kage-prefix-"));
    await mkdir(path.join(job, "assets"), { recursive: true });
    await writeFile(path.join(job, "assets", "bg2.png"), "x");
    const fixture = makeFixture();
    fixture.nodes = [
      {
        id: "n0",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 100, 100],
        style: { "background-image": `url("${bgUrl}")` },
      },
    ];
    fixture.assets = [
      { id: "a2", url: bgUrl, kind: "background", status: "ok", localPath: "assets/bg2.png" },
    ];
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
  });

  afterAll(async () => {
    await rm(job, { recursive: true, force: true });
  });

  it("file 模式：css 在 out/css/，引用 ../assets", async () => {
    const r = await transpile(job, { css: "file", outDir: "p1" });
    expect(await readFile(r.cssPath!, "utf8")).toContain('url("../assets/bg2.png")');
  });

  it("inline 模式：样式落在 html（out/ 根），引用必须是 assets/ 而不是 ../assets", async () => {
    const r = await transpile(job, { css: "inline", outDir: "p2" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain('url("assets/bg2.png")');
    expect(html).not.toContain('url("../assets/bg2.png")');
  });

  it("cssDir 多级（a/b）：引用 ../ 的数量跟着目录深度走", async () => {
    const r = await transpile(job, { css: "file", cssDir: "a/b", outDir: "p3" });
    expect(await readFile(r.cssPath!, "utf8")).toContain('url("../../assets/bg2.png")');
  });

  it("html 落在子目录时，css 的 ../ 数量不受影响（css 基准与 html 无关）", async () => {
    const r = await transpile(job, { css: "file", fileName: "zh-CN/index.html", outDir: "p4" });
    expect(await readFile(r.cssPath!, "utf8")).toContain('url("../assets/bg2.png")');
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain('href="../css/style.css"');
  });
});

describe("transpile · 控制字符转义", () => {
  it("文本里的裸控制字符被替换，产物是合法 HTML", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-ctrl-"));
    const fixture = makeFixture();
    fixture.nodes = [
      { id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 10, 10], style: {}, text: "a\u0000b\u0001c" },
    ];
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(dir, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).not.toContain("\u0000");
    expect(html).not.toContain("\u0001");
    expect(html).toContain("\uFFFD");
    await rm(dir, { recursive: true, force: true });
  });

  it("正常文本与换行不受影响", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-ctrl2-"));
    const fixture = makeFixture();
    fixture.nodes = [
      { id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 10, 10], style: {}, text: "第一行\n第二行" },
    ];
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(dir, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain("第一行\n第二行");
    expect(html).not.toContain("\uFFFD");
    await rm(dir, { recursive: true, force: true });
  });
});
