import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { transpile } from "../src/codegen/transpile";
import { launchBrowser } from "../src/capture/launch";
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

describe("transpile · 离线页内导航", () => {
  it("本地化同页锚点，鼠标与Enter均滚动；保留跨页和不同查询链接", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-anchor-"));
    const browser = await launchBrowser("chrome");
    try {
      const fixture = makeFixture();
      fixture.meta.scrollHeight = 2200;
      fixture.nodes = [
        { id: "n0", parent: null, depth: 0, tag: "a", text: "跳转", href: "https://demo.com/news/list#section", rect: [20,20,100,30], style: {} },
        { id: "n1", parent: null, depth: 0, tag: "h2", text: "目标章节", domId: "section", rect: [20,1500,300,40], style: {} },
        { id: "n2", parent: null, depth: 0, tag: "a", text: "外页", href: "https://demo.com/other#section", rect: [140,20,100,30], style: {} },
        { id: "n3", parent: null, depth: 0, tag: "a", text: "查询", href: "https://demo.com/news/list?q=1#section", rect: [260,20,100,30], style: {} },
      ];
      fixture.assets = [];
      await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
      const output = await transpile(dir, { flow: true });
      const html = await readFile(output.htmlPath, "utf8");
      expect(html).toContain('href="#kage-anchor-0"');
      expect(html).toContain('href="https://demo.com/other#section"');
      expect(html).toContain('href="https://demo.com/news/list?q=1#section"');
      const context = await browser.newContext({ offline: true, viewport: {width: 1440, height: 900} });
      const page = await context.newPage();
      const { pathToFileURL } = await import("node:url");
      const url = pathToFileURL(output.htmlPath).href;
      await page.goto(url);
      await page.getByText("跳转", {exact:true}).click();
      expect(page.url()).toBe(url + "#kage-anchor-0");
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
      await page.goto(url);
      await page.getByText("跳转", {exact:true}).focus();
      await page.keyboard.press("Enter");
      expect(page.url()).toBe(url + "#kage-anchor-0");
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
      await context.close();
    } finally { await browser.close(); await rm(dir, {recursive:true, force:true}); }
  });
});

describe("transpile · 折叠组件", () => {
  it("显式标记的折叠按钮离线可展开收起；无标记按钮不生成脚本", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-toggle-"));
    const browser = await launchBrowser("chrome");
    try {
      const fixture = makeFixture();
      fixture.nodes = [
        { id: "n0", parent: null, depth: 0, tag: "button", text: "菜单", domId: "menu-btn",
          ariaControls: "menu-panel", ariaExpanded: "false", rect: [20,20,120,30], style: {} },
        { id: "n1", parent: null, depth: 0, tag: "div", text: "菜单内容", domId: "menu-panel",
          rect: [20,60,200,40], style: { position: "absolute" } },
        { id: "n3", parent: null, depth: 0, tag: "button", text: "另一入口", domId: "menu-alt",
          ariaControls: "menu-panel", ariaExpanded: "false", rect: [180,20,120,30], style: {} },
        { id: "n2", parent: null, depth: 0, tag: "button", text: "普通按钮",
          rect: [20,120,120,30], style: {} },
      ];
      fixture.assets = [];
      await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
      const output = await transpile(dir, { flow: true });
      const html = await readFile(output.htmlPath, "utf8");
      expect(html).toContain('id="menu-btn" aria-controls="menu-panel" aria-expanded="false"');
      expect(html.match(/<script>/g)).toHaveLength(1);

      const context = await browser.newContext({ offline: true });
      const page = await context.newPage();
      const { pathToFileURL } = await import("node:url");
      await page.goto(pathToFileURL(output.htmlPath).href);
      const panel = page.locator("#menu-panel");
      const trigger = page.locator("#menu-btn");
      expect(await panel.count()).toBe(1);
      expect(await trigger.getAttribute("aria-expanded")).toBe("false");
      expect(await panel.isVisible()).toBe(false);
      await trigger.click();
      expect(await panel.isVisible()).toBe(true);
      expect(await trigger.getAttribute("aria-expanded")).toBe("true");
      const alternate = page.locator("#menu-alt");
      expect(await alternate.getAttribute("aria-expanded")).toBe("true");
      await alternate.press("Enter");
      expect(await alternate.getAttribute("aria-expanded")).toBe("false");
      // 收起后同时核对面板和按钮状态。
      expect(await panel.evaluate((e) => getComputedStyle(e).display)).toBe("none");
      expect(await trigger.getAttribute("aria-expanded")).toBe("false");
      await trigger.press("Space");
      expect(await panel.isVisible()).toBe(true);
      expect(await panel.evaluate((e) => getComputedStyle(e).display)).not.toBe("none");
      await panel.evaluate((e) => { (e as HTMLElement).style.display = "flex"; });
      await trigger.click();
      expect(await panel.isVisible()).toBe(false);
      await trigger.click();
      expect(await panel.evaluate((e) => getComputedStyle(e).display)).toBe("flex");
      expect(await trigger.getAttribute("aria-expanded")).toBe("true");
      await context.close();
    } finally { await browser.close(); await rm(dir, {recursive:true, force:true}); }
  });

  it("采集补采的 display:none 受控面板：生成初始隐藏，点击后展开", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-toggle-hidden-"));
    const browser = await launchBrowser("chrome");
    try {
      const fixture = makeFixture();
      fixture.nodes = [
        { id: "n0", parent: null, depth: 0, tag: "button", text: "菜单", domId: "menu-btn",
          ariaControls: "menu-panel", ariaExpanded: "false", rect: [20,20,120,30], style: {} },
        { id: "n1", parent: null, depth: 0, tag: "div", text: "隐藏菜单", domId: "menu-panel",
          toggleHidden: true, rect: [20,60,200,40], style: { position: "absolute" } },
      ];
      fixture.assets = [];
      await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
      const output = await transpile(dir, { flow: true });
      const html = await readFile(output.htmlPath, "utf8");
      expect(html).toContain("display:none");

      const context = await browser.newContext({ offline: true });
      const page = await context.newPage();
      const { pathToFileURL } = await import("node:url");
      await page.goto(pathToFileURL(output.htmlPath).href);
      const panel = page.locator("#menu-panel");
      const trigger = page.locator("#menu-btn");
      expect(await panel.isVisible()).toBe(false);
      await trigger.click();
      expect(await panel.isVisible()).toBe(true);
      expect(await panel.innerText()).toContain("隐藏菜单");
      await trigger.click();
      expect(await panel.isVisible()).toBe(false);
    } finally { await browser.close(); await rm(dir, {recursive:true, force:true}); }
  });

  it("隐藏面板内的子节点随面板显隐：初始不可见、展开可见、收起隐藏", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-toggle-child-"));
    const browser = await launchBrowser("chrome");
    try {
      const fixture = makeFixture();
      fixture.nodes = [
        { id: "n0", parent: null, depth: 0, tag: "button", text: "菜单", domId: "menu-btn",
          ariaControls: "menu-panel", ariaExpanded: "false", rect: [20,20,120,30], style: {} },
        { id: "n1", parent: null, depth: 0, tag: "div", domId: "menu-panel",
          toggleHidden: true, rect: [20,60,200,60], style: { position: "absolute" } },
        { id: "n2", parent: 1, depth: 1, tag: "a", text: "点我", href: "https://demo.com/x",
          toggleHidden: true, rect: [30,70,60,20], style: {} },
        { id: "n3", parent: 1, depth: 1, tag: "span", text: "面板链接",
          toggleHidden: true, rect: [100,70,80,20], style: {} },
      ];
      fixture.assets = [];
      await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
      const output = await transpile(dir, { flow: true });
      const html = await readFile(output.htmlPath, "utf8");
      expect(html).toMatch(/id="menu-panel"[^>]*>[\s\S]*点我[\s\S]*<\/div>/);

      const context = await browser.newContext({ offline: true });
      const page = await context.newPage();
      const { pathToFileURL } = await import("node:url");
      await page.goto(pathToFileURL(output.htmlPath).href);
      const panel = page.locator("#menu-panel");
      const link = page.getByText("点我", { exact: true });
      const trigger = page.locator("#menu-btn");
      expect(await link.isVisible()).toBe(false);
      await trigger.click();
      expect(await panel.isVisible()).toBe(true);
      expect(await link.isVisible()).toBe(true);
      expect(await page.evaluate(() => !!document.querySelector("#menu-panel a"))).toBe(true);
      await trigger.click();
      expect(await link.isVisible()).toBe(false);
    } finally { await browser.close(); await rm(dir, {recursive:true, force:true}); }
  });

  it("折叠面板内直接文字与子元素混排：走 flow，文字保留且随面板显隐", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-toggle-flow-"));
    const browser = await launchBrowser("chrome");
    try {
      const fixture = makeFixture();
      fixture.nodes = [
        { id: "n0", parent: null, depth: 0, tag: "button", text: "菜单", domId: "menu-btn",
          ariaControls: "menu-panel", ariaExpanded: "false", rect: [20,20,120,30], style: {} },
        { id: "n1", parent: null, depth: 0, tag: "div", domId: "menu-panel", toggleHidden: true,
          rect: [20,60,200,40], style: { position: "absolute" },
          flow: { runs: [{ k: "t", s: "隐藏的面板内容 " }, { k: "n", id: "n2" }] } },
        { id: "n2", parent: 1, depth: 1, tag: "a", text: "点我", href: "https://demo.com/x",
          toggleHidden: true, rect: [130,70,60,20], style: {} },
      ];
      fixture.assets = [];
      await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
      const output = await transpile(dir, { flow: true });
      const html = await readFile(output.htmlPath, "utf8");
      expect(html).toContain('id="menu-panel"');
      expect(html).toContain("隐藏的面板内容");

      const context = await browser.newContext({ offline: true });
      const page = await context.newPage();
      const { pathToFileURL } = await import("node:url");
      await page.goto(pathToFileURL(output.htmlPath).href);
      const panel = page.locator("#menu-panel");
      expect(await panel.isVisible()).toBe(false);
      await page.locator("#menu-btn").click();
      expect(await panel.isVisible()).toBe(true);
      expect(await panel.innerText()).toContain("隐藏的面板内容");
      expect(await page.evaluate(() => !!document.querySelector("#menu-panel a"))).toBe(true);
      expect(await page.locator("#menu-panel a").innerText()).toBe("点我");
    } finally { await browser.close(); await rm(dir, {recursive:true, force:true}); }
  });
});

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

  it("inline 模式：style 里的双引号必须转义（否则属性截断、后续声明全丢）", async () => {
    // 真实回归：apple 的 font-family 是 "SF Pro SC", "PingFang SC", …
    // 未转义时 style="…font-family:" 直接闭合属性，width/height/position 全部丢失，
    // 实测 100 处 style 被截断，产物版式全崩。
    const fixture = makeFixture();
    fixture.meta.url = "https://demo.com/quote";
    fixture.meta.finalUrl = "https://demo.com/quote";
    fixture.nodes = [
      { id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 800, 200], style: {} },
      {
        id: "n1",
        parent: 0,
        depth: 1,
        tag: "div",
        rect: [0, 0, 800, 200],
        style: { "font-family": '"SF Pro SC", "PingFang SC", sans-serif', "font-size": "16px" },
        text: "引号测试",
      },
    ];
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(dir, { css: "inline", fileName: "quote.html" });
    const html = await readFile(r.htmlPath, "utf8");

    // 1) 引号以实体形式存在
    expect(html).toContain("&quot;SF Pro SC&quot;");
    // 2) 属性内不得出现裸引号把 style 截断
    expect(html).not.toMatch(/style="[^"]*"SF Pro/);
    // 3) 关键：转义后同一属性里的后续声明必须还在
    expect(html).toContain("font-size:16px");
    // 4) 结构自检：每个开标签的 style 值都不含裸双引号（用宽松解析数一遍引号奇偶）
    const styleValues = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1] ?? "");
    expect(styleValues.length).toBeGreaterThan(0);
    for (const v of styleValues) {
      expect(v).not.toContain('"');
    }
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
    // inline 的样式在 style 属性里，引号必须转义成 &quot;（否则属性被截断）
    expect(html).toContain("url(&quot;assets/bg2.png&quot;)");
    expect(html).not.toContain("url(&quot;../assets/bg2.png&quot;)");
    // 同时确认没有漏出未转义的形态
    expect(html).not.toContain('style="position:absolute;left:0px;top:0px;width:1440px;height:200px;background-image:url("assets');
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

/**
 * D4 / T03：递归收拢渲染与 layout 回退开关。
 *
 * 核心不变式：
 *   转换容器 → display:flex + gap + 派生 padding，其 items **没有 left/top**
 *   未转换节点 → position:absolute + 相对最近绝对定位祖先的坐标（= D3 基线）
 *   layout:"absolute" → 与 D4 之前逐字节相同（A/B 像素闸门的对照基线）
 */
describe("transpile · D4 递归收拢（flex）", () => {
  /** 造一棵「父 + n 个等距子节点」的最小树，parents 全部有绘制内容以免被剪 */
  function makeFlexFixture(kind: "uniform" | "ragged"): CaptureResult {
    const base = makeFixture();
    const childStyle = { "background-color": "rgb(1, 2, 3)" };
    const nodes: CaptureResult["nodes"] = [
      {
        id: "p",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 300, 100],
        style: { "background-color": "rgb(9, 9, 9)" },
      },
    ];
    if (kind === "uniform") {
      // 等宽等高、同一 y、间距 10 → 应转成 flex row
      nodes.push(
        { id: "c0", parent: 0, depth: 1, tag: "div", rect: [10, 20, 80, 40], style: childStyle },
        { id: "c1", parent: 0, depth: 1, tag: "div", rect: [100, 20, 80, 40], style: childStyle },
        { id: "c2", parent: 0, depth: 1, tag: "div", rect: [190, 20, 80, 40], style: childStyle },
      );
    } else {
      // 间距 4 与 8 不齐 → R7 拒绝，保持绝对定位平铺
      nodes.push(
        { id: "c0", parent: 0, depth: 1, tag: "div", rect: [0, 0, 80, 40], style: childStyle },
        { id: "c1", parent: 0, depth: 1, tag: "div", rect: [84, 0, 80, 40], style: childStyle },
        { id: "c2", parent: 0, depth: 1, tag: "div", rect: [172, 0, 80, 40], style: childStyle },
      );
    }
    base.nodes = nodes;
    base.stats = { nodeCount: nodes.length, hiddenCount: 0, inlineAssetCount: 0 };
    return base;
  }

  async function run(fixture: CaptureResult, opts: Parameters<typeof transpile>[1] = {}) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-flex-"));
    await mkdir(path.join(dir, "assets"), { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(dir, { outDir: "o", ...opts });
    const html = await readFile(r.htmlPath, "utf8");
    const css = r.cssPath ? await readFile(r.cssPath, "utf8") : "";
    return { r, html, css, dir };
  }

  it("① 等距两列以上 → 含 display:flex / gap，且该容器子项无 left", async () => {
    const { r, html, css, dir } = await run(makeFlexFixture("uniform"));
    expect(r.layout.mode).toBe("flex");
    expect(r.layout.containersConverted).toBe(1);
    expect(css).toContain("display:flex");
    expect(css).toContain("gap:10px");
    // 容器自己的规则：flex + 派生 padding
    expect(css).toMatch(/display:flex;[^}]*gap:10px/);
    expect(css).toContain("padding-left:10px");
    expect(css).toContain("padding-top:20px");

    // 进流的三个子项必须是 position:relative 且不带 left/top
    // （只看 class 规则：`#kage-root` 自身也是 position:relative，不能算进来）
    const inFlowRules = css.split("\n").filter((l) => l.startsWith(".") && l.includes("position:relative"));
    expect(inFlowRules.length).toBe(3);
    for (const rule of inFlowRules) {
      expect(rule).not.toMatch(/[;{]left:/);
      expect(rule).not.toMatch(/[;{]top:/);
    }
    // 子项确实嵌在父元素里（不是 root 的兄弟）
    expect(html).toMatch(/data-tag="div"[^>]*><div[^>]*data-tag="div"/);
    await rm(dir, { recursive: true, force: true });
  });

  it("② 间距 4/8 不齐 → 无 display:flex，子项仍有 left", async () => {
    const { r, html, css, dir } = await run(makeFlexFixture("ragged"));
    expect(r.layout.mode).toBe("flex");
    expect(r.layout.containersConverted).toBe(0);
    expect(r.layout.rejected["gap-not-uniform"]).toBe(1);
    expect(css).not.toContain("display:flex");
    expect(css).not.toContain("gap:");
    // 子项回到绝对定位 + 文档坐标（3 个子项各有自己的 left）
    expect(css).toContain("left:0px;top:0px");
    expect(css).toContain("left:84px");
    expect(css).toContain("left:172px");
    // 全部是平铺兄弟，没有嵌套
    expect(html).not.toMatch(/data-tag="div"[^>]*><div/);
    await rm(dir, { recursive: true, force: true });
  });

  it("③ layout:\"absolute\" 全部拍平，无 display:flex，产物与基线同形态", async () => {
    const uniform = await run(makeFlexFixture("uniform"), { layout: "absolute" });
    expect(uniform.r.layout.mode).toBe("absolute");
    expect(uniform.r.layout.containersConverted).toBe(0);
    expect(uniform.css).not.toContain("display:flex");
    // 全部节点都是 root 的直接子元素：HTML 里是平铺的兄弟
    const rootBlock = uniform.html.split('<div id="kage-root">')[1] ?? "";
    let depth = 0;
    let rootKids = 0;
    for (let i = 0; i < rootBlock.length; i++) {
      if (rootBlock.startsWith("<div", i)) {
        if (depth === 0) rootKids++;
        depth++;
      } else if (rootBlock.startsWith("</div>", i)) {
        depth--;
      }
    }
    expect(rootKids).toBe(4); // 父 + 3 子，全部平铺
    await rm(uniform.dir, { recursive: true, force: true });
  });

  it("④ 嵌套重基：外层 left:100 / 中层 relative / 内层 left:10（不是 110）", async () => {
    const base = makeFixture();
    // 三层：outer 在 x=100 绝对定位；outer 的两个子项等距 → outer 自己是转换容器，
    // 子项「中层」进流（relative）；中层再有等距子项 → 中层也是转换容器，其子项也进流。
    const style = { "background-color": "rgb(1, 2, 3)" };
    base.nodes = [
      { id: "outer", parent: null, depth: 0, tag: "div", rect: [100, 50, 400, 200], style: { "background-color": "rgb(9,9,9)" } },
      // outer 的两个子项：同一 y 间距 10 → outer 转成 flex row，它们进流
      // mid 自己有子节点所以不会被剪；mid2 必须带文本，否则作为空壳叶子被剪，
      // outer 就只剩 1 个直子项、退化成 too-few-items
      { id: "mid", parent: 0, depth: 1, tag: "div", rect: [110, 60, 150, 100], style: {} },
      { id: "mid2", parent: 0, depth: 1, tag: "div", rect: [270, 60, 150, 100], style, text: "右" },
      // mid 自己在 x=110..260 内有两个等距子项 → mid 也转成 flex row
      { id: "a", parent: 1, depth: 2, tag: "div", rect: [110, 70, 60, 40], style },
      { id: "b", parent: 1, depth: 2, tag: "div", rect: [190, 70, 60, 40], style },
    ];
    base.stats = { nodeCount: 5, hiddenCount: 0, inlineAssetCount: 0 };
    const { r, css, dir } = await run(base);
    expect(r.layout.containersConverted).toBe(2);
    // 外层：文档坐标 100/50（origin 是 [0,0]）
    expect(css).toContain("left:100px;top:50px");
    // 关键：绝不能出现 110 —— 那是文档坐标，进流后应由 flex + padding 表达
    expect(css).not.toContain("left:110px");
    // 进流节点（4 个）都是 relative 且无 left/top
    const inFlowRules = css.split("\n").filter((l) => l.startsWith(".") && l.includes("position:relative"));
    expect(inFlowRules.length).toBe(4);
    for (const rule of inFlowRules) {
      expect(rule).not.toMatch(/[;{]left:/);
      expect(rule).not.toMatch(/[;{]top:/);
    }
    // 两个转换容器都有 flex
    expect((css.match(/display:flex/g) ?? []).length).toBe(2);
    await rm(dir, { recursive: true, force: true });
  });

  it("⑤ 叶子仍含 overflow:hidden；有内部子项的容器不注入", async () => {
    const base = makeFixture();
    base.nodes = [
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 200, 100], style: { "background-color": "rgb(9,9,9)" } },
      { id: "leaf", parent: 0, depth: 1, tag: "div", rect: [0, 0, 100, 50], style: {}, text: "长文本" },
      { id: "leaf2", parent: 0, depth: 1, tag: "div", rect: [100, 0, 100, 50], style: {}, text: "长文本2" },
    ];
    base.stats = { nodeCount: 3, hiddenCount: 0, inlineAssetCount: 0 };
    const { r, css, dir } = await run(base, { layout: "absolute" });
    // 叶子必须带 overflow:hidden
    const leafRules = css.split("\n").filter((l) => l.includes("width:100px;height:50px"));
    expect(leafRules.length).toBe(2);
    for (const rule of leafRules) {
      expect(rule).toContain("overflow:hidden");
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("⑤b 原始有子节点但全被剪掉的节点，在产物里是叶子 → 仍注入 overflow:hidden", async () => {
    // 这是架构师专门点出的形态：hasInner 若按原始子项算会误判为「有内部节点」
    const base = makeFixture();
    base.nodes = [
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 200, 100], style: { "background-color": "rgb(9,9,9)" } },
      // 子节点全是不画任何东西的空壳叶子 → 全部被剪
      { id: "e1", parent: 0, depth: 1, tag: "div", rect: [0, 0, 50, 50], style: {} },
      { id: "e2", parent: 0, depth: 1, tag: "div", rect: [60, 0, 50, 50], style: {} },
    ];
    base.stats = { nodeCount: 3, hiddenCount: 0, inlineAssetCount: 0 };
    const { r, css, dir } = await run(base, { layout: "absolute" });
    expect(r.prunedCount).toBe(2);
    // 父节点在产物里是叶子（没有内部渲染节点）→ 必须注入 overflow:hidden
    const pRule = css.split("\n").find((l) => l.includes("position:absolute") && l.includes("width:200px"));
    expect(pRule).toBeTruthy();
    expect(pRule!).toContain("overflow:hidden");
    await rm(dir, { recursive: true, force: true });
  });

  it("⑥ 转换容器默认不发 align-items（start 对齐靠默认值，省一条声明）", async () => {
    const { css, dir } = await run(makeFlexFixture("uniform"));
    expect(css).not.toContain("align-items");
    // row 也不发 flex-direction（默认值）
    expect(css).not.toContain("flex-direction:row");
    await rm(dir, { recursive: true, force: true });
  });

  it("⑦ column 方向会发 flex-direction:column", async () => {
    const base = makeFixture();
    const style = { "background-color": "rgb(1, 2, 3)" };
    base.nodes = [
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 200, 300], style: { "background-color": "rgb(9,9,9)" } },
      { id: "a", parent: 0, depth: 1, tag: "div", rect: [10, 10, 80, 40], style },
      { id: "b", parent: 0, depth: 1, tag: "div", rect: [10, 60, 80, 40], style },
    ];
    base.stats = { nodeCount: 3, hiddenCount: 0, inlineAssetCount: 0 };
    const { r, css, dir } = await run(base);
    expect(r.layout.containersConverted).toBe(1);
    expect(css).toContain("flex-direction:column");
    await rm(dir, { recursive: true, force: true });
  });

  it("⑧ result.layout 统计与产物一致：display:flex 数 == containersConverted", async () => {
    const { r, css, dir } = await run(makeFlexFixture("uniform"));
    const flexRules = (css.match(/display:flex/g) ?? []).length;
    expect(flexRules).toBe(r.layout.containersConverted);
    expect(r.layout.itemsInFlow).toBe(3);
    await rm(dir, { recursive: true, force: true });
  });

  it("⑨ 嵌套子树里的 margin 一律不发（rect 已含 margin，再发一次就双重计算）", async () => {
    // 回归守卫：实测 vue #527「tip custom-block」rect.y=703.1 但带 margin-top:28px，
    // 渲染到 731.1 —— 平铺模式只错它自己一个，收拢后会把整个子树下推 28px。
    // 这是 D4 首轮 A/B 从 412727 反弹到 577756 的真因（Δ=165030）。
    const base = makeFixture();
    const style = { "background-color": "rgb(1, 2, 3)" };
    base.nodes = [
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 400, 300], style: { "background-color": "rgb(9,9,9)" } },
      // 带 margin-top 的转换容器（两个等距子项 → 会转 flex）
      {
        id: "box",
        parent: 0,
        depth: 1,
        tag: "div",
        rect: [10, 80, 200, 100],
        style: { ...style, "margin-top": "28px" }, // rect.y=80 已经包含了这 28px
      },
      { id: "c0", parent: 1, depth: 2, tag: "div", rect: [20, 90, 80, 40], style: { "background-color": "rgb(2,3,4)" } },
      { id: "c1", parent: 1, depth: 2, tag: "div", rect: [110, 90, 80, 40], style: { "background-color": "rgb(2,3,4)" } },
    ];
    base.stats = { nodeCount: 4, hiddenCount: 0, inlineAssetCount: 0 };
    const { r, css, dir } = await run(base);
    expect(r.layout.containersConverted).toBe(1); // box 转成 flex row，子项进流
    // 关键断言：嵌套产物里不许出现 margin-*
    expect(css).not.toMatch(/margin-/);
    // 而 box 的绝对定位 top 就是文档坐标 80（不叠加 margin）
    expect(css).toContain("top:80px");
    await rm(dir, { recursive: true, force: true });
  });

  it("⑩ layout:\"absolute\" 仍然保留 margin（D3 逐字节兼容，不受上面那条影响）", async () => {
    const base = makeFixture();
    base.nodes = [
      {
        id: "n", parent: null, depth: 0, tag: "div", rect: [0, 80, 100, 50],
        style: { "background-color": "rgb(1,2,3)", "margin-top": "28px" },
      },
    ];
    base.stats = { nodeCount: 1, hiddenCount: 0, inlineAssetCount: 0 };
    const { css, dir } = await run(base, { layout: "absolute" });
    expect(css).toContain("margin-top:28px");
    await rm(dir, { recursive: true, force: true });
  });
});

describe("transpile · 令牌接入（R4）", () => {
  let job: string;

  beforeAll(async () => {
    job = await mkdtemp(path.join(os.tmpdir(), "kage-token-"));
    const fixture = makeFixture();
    // 造一个「间距都落在 4px 栅格上」的容器，让令牌提取能产出 space 令牌
    fixture.nodes = [
      {
        id: "p",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 200, 100],
        style: { "background-color": "rgb(240,240,240)", "padding-top": "16px" },
      },
      {
        id: "a",
        parent: 0,
        depth: 1,
        tag: "div",
        rect: [0, 16, 90, 40],
        style: { "background-color": "rgb(200,200,200)", "padding-top": "8px" },
      },
      {
        id: "b",
        parent: 0,
        depth: 1,
        tag: "div",
        rect: [110, 16, 90, 40],
        style: { "background-color": "rgb(180,180,180)", "padding-left": "12px" },
      },
    ];
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
  });

  afterAll(async () => {
    await rm(job, { recursive: true, force: true });
  });

  it("tokens 默认关闭：产物里没有 :root，也没有 var()", async () => {
    const r = await transpile(job, { outDir: "t-off" });
    const css = await readFile(r.cssPath!, "utf8");
    expect(css).not.toContain(":root");
    expect(css).not.toContain("var(--space");
    expect(r.tokens.enabled).toBe(false);
    expect(r.tokens.replaced).toBe(0);
  });

  it("tokens 开启：padding 变 var()，:root 只含实际用到的变量", async () => {
    const r = await transpile(job, { outDir: "t-on", tokens: true });
    const css = await readFile(r.cssPath!, "utf8");
    expect(css).toContain(":root {");
    expect(css).toMatch(/padding-top:var\(--space-\d+\)/);
    expect(r.tokens.enabled).toBe(true);
    expect(r.tokens.replaced).toBeGreaterThan(0);
    // 只输出用到的：产物里没有 space 令牌之外的变量
    expect(css).not.toContain("--text-");
  });

  it("替换后每个 var() 都能在 :root 里找到定义（否则产物断链）", async () => {
    const r = await transpile(job, { outDir: "t-link", tokens: true });
    const css = await readFile(r.cssPath!, "utf8");
    const used = [...css.matchAll(/var\((--[^)]+)\)/g)].map((m) => m[1]!);
    const defined = new Set([...css.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((m) => m[1]!));
    expect(used.length).toBeGreaterThan(0);
    for (const v of used) expect(defined.has(v), `未定义的变量 ${v}`).toBe(true);
  });

  it("layout:absolute + tokens:true 仍能工作（回退开关与令牌互不干扰）", async () => {
    const r = await transpile(job, { outDir: "t-abs", layout: "absolute", tokens: true });
    const css = await readFile(r.cssPath!, "utf8");
    expect(css).toContain(":root {");
    expect(r.layout.mode).toBe("absolute");
  });

  it("inline 模式下 :root 在 <style> 块内、且排在 reset 之前", async () => {
    const r = await transpile(job, { outDir: "t-inline", css: "inline", tokens: true });
    const html = await readFile(r.htmlPath, "utf8");
    const styleBlock = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
    expect(styleBlock).toContain(":root {");
    // :root 必须排在 reset 之前 —— 变量声明要早于任何可能的引用
    expect(styleBlock.indexOf(":root")).toBeLessThan(styleBlock.indexOf("box-sizing"));
    // inline 模式的 var() 落在元素的 style 属性里（不在 <style> 块内），
    // 这是两种模式的根本差异：file 模式规则在 css 文件，inline 模式在元素上。
    expect(html).toMatch(/style="[^"]*padding-top:var\(--space-\d+\)/);
    // 且每个 var() 都能在 :root 里找到定义
    const used = [...html.matchAll(/var\((--[^)]+)\)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(0);
    for (const v of used) expect(styleBlock).toContain(`${v}:`);
  });
});

describe("transpile · 令牌化的一致性（不留半令牌半字面值）", () => {
  it("同一元素的 padding 四边不会一半 var() 一半字面值", async () => {
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-consist-"));
    const fixture = makeFixture();
    // 构造要点：容器的**派生** padding（由子项位置算出）必须与它自身的
    // 源 padding 不同值，否则派生声明走不走令牌都一样，测不出问题。
    // 这里子项从 x=32 起 → padMain=32px，而源 padding-left 是 16px。
    fixture.nodes = [
      {
        id: "p",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 200, 100],
        style: {
          "background-color": "rgb(240,240,240)",
          "padding-top": "16px",
          "padding-left": "16px",
          "padding-right": "16px",
          "padding-bottom": "16px",
        },
      },
      // 子项从 x=32 开始、同一 y，构成严格 row → 容器会被转成 flex，
      // 派生 padding-left = 32px（与源 16px 不同），正好暴露「派生不走令牌」的 bug
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `c${i}`,
        parent: 0,
        depth: 1,
        tag: "div",
        rect: [32 + i * 28, 16, 24, 40],
        style: { "background-color": "rgb(200,200,200)", "padding-top": "18px", "padding-left": "18px" },
      })),
    ];
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(job, { outDir: "o", tokens: true });
    const css = await readFile(r.cssPath!, "utf8");

    // 真正的「割裂」是**同一个属性名被发射两次**，且后一次是字面值、前一次是 var()。
    // 那意味着派生声明绕过了令牌替换，把令牌覆盖掉了（令牌形同失效）。
    // 注意：不同属性同值（padding-top 与 padding-left 都是 16px）不算割裂。
    for (const rule of css.matchAll(/\.[a-z0-9]+\{[^}]*\}/gi)) {
      const text = rule[0];
      if (!text.includes("padding")) continue;
      const props = [...text.matchAll(/(padding(?:-(?:top|right|bottom|left))?):/g)].map((m) => m[1]!);
      const dupProps = props.filter((p, i) => props.indexOf(p) !== i);
      expect(
        dupProps.length,
        `同一属性被发射两次（派生声明绕过令牌）：${text.slice(0, 160)}`,
      ).toBe(0);
    }
    await rm(job, { recursive: true, force: true });
  });
});

describe("transpile · 派生声明优先级（去重后必须派生值胜出）", () => {
  it("容器的派生 padding 覆盖原站同名声明，且最终值是令牌形式", async () => {
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-pri-"));
    const fixture = makeFixture();
    // 原站 padding-left=16px，但子项从 x=32 起 → 派生 padMain=32px
    // 最终生效的必须是 32px（派生），不能是 16px（原站）
    fixture.nodes = [
      {
        id: "p",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 200, 100],
        style: { "background-color": "rgb(240,240,240)", "padding-left": "16px", "padding-top": "16px" },
      },
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `c${i}`,
        parent: 0,
        depth: 1,
        tag: "div",
        rect: [32 + i * 30, 16, 28, 40],
        style: { "background-color": "rgb(200,200,200)" },
      })),
    ];
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));

    const off = await transpile(job, { outDir: "off" });
    const offCss = await readFile(off.cssPath!, "utf8");
    const offRoot = /\.[a-z0-9]+\{[^}]*display:flex[^}]*\}/i.exec(offCss)?.[0] ?? "";
    // 关令牌时：派生 padding-left 必须是 32px（不是原站的 16px）
    expect(offRoot).toContain("padding-left:32px");

    const on = await transpile(job, { outDir: "on", tokens: true });
    const onCss = await readFile(on.cssPath!, "utf8");
    const onRoot = /\.[a-z0-9]+\{[^}]*display:flex[^}]*\}/i.exec(onCss)?.[0] ?? "";
    // 开令牌时：32px 若在令牌表里就是 var()，否则仍是 32px；但绝不能是 16px
    expect(onRoot).not.toContain("padding-left:16px");
    expect(onRoot).not.toMatch(/padding-left:/s*/n/);
    await rm(job, { recursive: true, force: true });
  });
});

describe("transpile · iframe 渲染（页头横幅丢失那个缺陷）", () => {
  const mkJob = async (iframeExtra: Record<string, unknown> = {}) => {
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-iframe-"));
    const fixture = makeFixture();
    fixture.nodes = [
      {
        id: "p",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 400, 100],
        style: { "background-color": "rgb(250,250,250)" },
      },
      {
        id: "ifr",
        parent: 0,
        depth: 1,
        tag: "iframe",
        rect: [0, 0, 400, 48],
        style: {},
        risk: "iframe",
        ...iframeExtra,
      } as never,
    ];
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
    return job;
  };

  it("有 src 的 iframe 输出真正的 <iframe src>，而不是空 div", async () => {
    const job = await mkJob({ src: "https://ads.example.com/banner?x=1&y=2" });
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain("<iframe");
    expect(html).toContain('src="https://ads.example.com/banner?x=1&amp;y=2"');
    // 关键：不能是空 div —— 那正是缺陷形态
    expect(html).not.toMatch(/<div[^>]*data-tag="iframe"[^>]*><\/div>/);
    await rm(job, { recursive: true, force: true });
  });

  it("srcdoc 优先于 src（内联内容更保真）", async () => {
    const job = await mkJob({ src: "https://x.test/a", srcdoc: "<p>内联内容</p>" });
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain("srcdoc=");
    expect(html).not.toContain('src="https://x.test/a"');
    await rm(job, { recursive: true, force: true });
  });

  it("iframe 的 src 不做 SSRF 过滤（那是 Node 侧主动请求才需要的）", async () => {
    // 写进产物 HTML 的 src 由用户浏览器发起，我们不该替用户拦
    const job = await mkJob({ src: "http://192.168.1.10/local.html" });
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain("192.168.1.10");
    await rm(job, { recursive: true, force: true });
  });

  it("scrolling 属性被带上（影响外观）", async () => {
    const job = await mkJob({ src: "https://x.test/a", style: { "-kage-iframe-scrolling": "no" } });
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain('scrolling="no"');
    await rm(job, { recursive: true, force: true });
  });

  it("`-kage-` 伪私有字段不会泄漏成 CSS 声明（走 declsOf 的普通节点）", async () => {
    // 注意：iframe 走提前 return 的分支，它的 decls 不经 declsOf，
    // 所以拿 iframe 测这条测不出问题（伪私有字段本来就不会进 CSS）。
    // 必须用普通 div 承载伪私有字段，才能真正验证 declsOf 的过滤。
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-kage-"));
    const fixture = makeFixture();
    fixture.nodes = [
      {
        id: "d",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 100, 100],
        style: { "background-color": "rgb(1,1,1)", "-kage-iframe-scrolling": "no" },
      },
    ];
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(job, { outDir: "o" });
    const css = await readFile(r.cssPath!, "utf8");
    expect(css).not.toContain("-kage-");
    // 但正常声明仍在（证明不是整条规则被丢）
    expect(css).toContain("background-color:rgb(1,1,1)");
    await rm(job, { recursive: true, force: true });
  });

  it("既无 src 也无 srcdoc 的 iframe 退回普通 div（不产出空 iframe）", async () => {
    const job = await mkJob({});
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).not.toContain("<iframe");
    await rm(job, { recursive: true, force: true });
  });
});

describe("transpile · 语义标签保留（交互可用性）", () => {
  const mk = async (nodes: unknown[]) => {
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-sem-"));
    const fixture = makeFixture();
    fixture.nodes = nodes as never;
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
    return job;
  };

  it("有 href 的 a 渲染成真 <a> 并保留 href（实测 189 个链接全不可点的缺陷）", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 200, 100], style: {} },
      { id: "l", parent: 0, depth: 1, tag: "a", rect: [10, 10, 80, 20], style: {}, href: "https://x.test/a", text: "Learn more" },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain("<a ");
    expect(html).toContain('href="https://x.test/a"');
    // 外部链接必须带 rel 防 tabnabbing
    expect(html).toContain('rel="noopener noreferrer"');
    await rm(job, { recursive: true, force: true });
  });

  it("无 href 的 a 保持 div（锚点占位，改成 a 会被误认为可点）", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 200, 100], style: {} },
      { id: "a", parent: 0, depth: 1, tag: "a", rect: [10, 10, 80, 20], style: {}, text: "x" },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).not.toContain('data-tag="a" class="k2" href=');
    expect(html).toContain('data-tag="a"');
  });

  it("button 渲染成真 <button> 且默认样式被归零", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 200, 100], style: {} },
      { id: "b", parent: 0, depth: 1, tag: "button", rect: [10, 10, 80, 30], style: {}, text: "OK" },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    const css = await readFile(r.cssPath!, "utf8");
    expect(html).toContain("<button");
    // 归零声明必须在产物里，否则浏览器默认 outset 边框会污染像素
    expect(css).toContain("appearance:none");
    expect(css).toContain("border:0");
    expect(css).toContain("background:transparent");
    await rm(job, { recursive: true, force: true });
  });

  it("a 必须带 text-decoration:none（采集不存该属性，只能渲染时归零）", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 200, 100], style: {} },
      { id: "l", parent: 0, depth: 1, tag: "a", rect: [10, 10, 80, 20], style: {}, href: "https://x.test/", text: "x" },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const css = await readFile(r.cssPath!, "utf8");
    expect(css).toContain("text-decoration:none");
    await rm(job, { recursive: true, force: true });
  });

  it("table / ul / h1 等有布局副作用的标签仍保持 div（白名单保守）", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 300, 200], style: {} },
      // 必须带背景色，否则会被判为「无可见像素」剪掉（prune 的逻辑）
      { id: "t", parent: 0, depth: 1, tag: "table", rect: [0, 0, 100, 50], style: { "background-color": "rgb(1,1,1)" } },
      { id: "u", parent: 0, depth: 1, tag: "ul", rect: [0, 50, 100, 50], style: { "background-color": "rgb(2,2,2)" } },
      { id: "h", parent: 0, depth: 1, tag: "h1", rect: [0, 100, 200, 50], style: { "background-color": "rgb(3,3,3)" } },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    for (const t of ["table", "ul", "h1"]) {
      expect(html).not.toContain(`<${t} `);
      expect(html).toContain(`data-tag="${t}"`);
    }
    await rm(job, { recursive: true, force: true });
  });
});

describe("transpile · SVG path 的 fill/stroke 还原", () => {
  const mk = async (nodes: unknown[]) => {
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-fill-"));
    const fixture = makeFixture();
    fixture.nodes = nodes as never;
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
    return job;
  };

  it("描边图标必须输出 fill:none + stroke（不能写死 currentColor，实测搜索放大镜变灰点）", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 100, 100], style: {} },
      { id: "s", parent: 0, depth: 1, tag: "svg", rect: [0, 0, 20, 20], style: {}, viewBox: "0 0 20 20" },
      {
        id: "pt", parent: 1, depth: 2, tag: "path", rect: [0, 0, 20, 20], style: {},
        d: "M0,0 L1,1", svgFill: "none", svgStroke: "rgb(60, 60, 60)", svgStrokeWidth: "1.6px",
      },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain('fill="none"');
    expect(html).toContain('stroke="rgb(60, 60, 60)"');
    expect(html).toContain('stroke-width="1.6px"');
    // 关键：不能出现 currentColor 冒充 fill
    expect(html).not.toMatch(/<path[^>]*fill="currentColor"[^>]*stroke=/);
    await rm(job, { recursive: true, force: true });
  });

  it("实心 path 用采集的 fill 值", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 100, 100], style: {} },
      { id: "s", parent: 0, depth: 1, tag: "svg", rect: [0, 0, 10, 10], style: {}, viewBox: "0 0 10 10" },
      { id: "pt", parent: 1, depth: 2, tag: "path", rect: [0, 0, 10, 10], style: {}, d: "M0,0", svgFill: "rgb(33, 53, 71)" },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain('fill="rgb(33, 53, 71)"');
    expect(html).not.toContain("currentColor");
    await rm(job, { recursive: true, force: true });
  });

  it("无 svgStroke 时不输出 stroke 属性", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 100, 100], style: {} },
      { id: "s", parent: 0, depth: 1, tag: "svg", rect: [0, 0, 10, 10], style: {}, viewBox: "0 0 10 10" },
      { id: "pt", parent: 1, depth: 2, tag: "path", rect: [0, 0, 10, 10], style: {}, d: "M0,0", svgFill: "red" },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).not.toContain("stroke=");
    await rm(job, { recursive: true, force: true });
  });

  it("svg 不是 flex 容器时，path/g 也必须嵌套在 <svg> 内（第104轮 example.com 书本图标）", async () => {
    const job = await mk([
      { id: "p", parent: null, depth: 0, tag: "div", rect: [0, 0, 100, 100], style: {} },
      { id: "s", parent: 0, depth: 1, tag: "svg", rect: [10, 10, 44, 44], style: {}, viewBox: "0 0 20 20" },
      { id: "g", parent: 1, depth: 2, tag: "g", rect: [12, 12, 10, 8], style: {} },
      { id: "pt", parent: 2, depth: 3, tag: "path", rect: [12, 12, 5, 8], style: {}, d: "M0,0H4V4Z", svgFill: "rgb(0, 0, 0)" },
    ]);
    const r = await transpile(job, { outDir: "o" });
    const html = await readFile(r.htmlPath, "utf8");
    const svgAt = html.indexOf("<svg");
    const gAt = html.indexOf("<g");
    const pathAt = html.indexOf("<path");
    const svgEnd = html.indexOf("</svg>");
    expect(svgAt).toBeGreaterThanOrEqual(0);
    expect(gAt).toBeGreaterThan(svgAt);
    expect(pathAt).toBeGreaterThan(gAt);
    expect(pathAt).toBeLessThan(svgEnd);
    expect(html).toContain('<g data-tag="g"');
    expect(html).not.toMatch(/<div[^>]*data-tag="g"/);
    await rm(job, { recursive: true, force: true });
  });
});

describe("transpile · flow 流式渲染（R20 T3）", () => {
  /** 造一个仅含 flow 容器的迷你快照 */
  const mkFlowJob = async (): Promise<string> => {
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-flow-"));
    const fixture = makeFixture();
    fixture.nodes = [
      {
        id: "n0",
        parent: null,
        depth: 0,
        tag: "div",
        rect: [0, 0, 800, 200],
        style: { "background-color": "rgb(255,255,255)" },
      },
      {
        id: "n1",
        parent: 0,
        depth: 1,
        tag: "p",
        rect: [10, 10, 600, 40],
        style: { "font-size": "16px", "line-height": "24px", color: "rgb(0,0,0)" },
        flow: {
          runs: [
            { k: "t", s: "前面的文字 " },
            { k: "n", id: "n2" },
            { k: "t", s: " 后面的文字" },
          ],
          lines: [[[10, 10, 300, 24]], [[10, 34, 200, 24]]],
        },
      },
      {
        id: "n2",
        parent: 1,
        depth: 2,
        tag: "code",
        rect: [310, 10, 60, 24],
        style: { "font-family": "monospace", color: "rgb(200,0,0)", width: "60px", height: "24px" },
        text: "代码",
      },
    ] as never;
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
    return job;
  };

  it("flow 关：不产出 data-flow，且文字不内联（保守基线）", async () => {
    const job = await mkFlowJob();
    const r = await transpile(job, { outDir: "off", flow: false });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).not.toContain("data-flow=");
    expect(r.flow.enabled).toBe(false);
    await rm(job, { recursive: true, force: true });
  });

  it("flow 开：容器带 data-flow，文字与行内元素内联输出", async () => {
    const job = await mkFlowJob();
    const r = await transpile(job, { outDir: "on", flow: true });
    const html = await readFile(r.htmlPath, "utf8");
    expect(html).toContain('data-flow="n1"');
    // 文字与 <code> 在同一容器内联
    expect(html).toMatch(/前面的文字[\s\S]*<code[\s\S]*代码[\s\S]*<\/code>[\s\S]*后面的文字/);
    expect(r.flow.flowContainers).toBe(1);
    await rm(job, { recursive: true, force: true });
  });

  it("flow 容器不发 height（高度由内容流决定，写死会裁掉换行）", async () => {
    const job = await mkFlowJob();
    const r = await transpile(job, { outDir: "on", flow: true });
    const css = await readFile(r.cssPath!, "utf8");
    // 找 data-flow 容器的类名，它的规则里不应有 height
    const html = await readFile(r.htmlPath, "utf8");
    const m = html.match(/class="([^"]+)"[^>]*data-flow="n1"|data-flow="n1"[^>]*class="([^"]+)"/);
    const cls = m ? (m[1] ?? m[2]) : null;
    expect(cls).toBeTruthy();
    const rule = css.match(new RegExp(`\\.${cls}\\{[^}]*\\}`));
    expect(rule).toBeTruthy();
    expect(rule![0]).not.toMatch(/(^|[;{])height:/);
    await rm(job, { recursive: true, force: true });
  });

  it("行内子元素不带 position/left/top/width（由文字流决定位置）", async () => {
    const job = await mkFlowJob();
    const r = await transpile(job, { outDir: "on", flow: true });
    const css = await readFile(r.cssPath!, "utf8");
    const html = await readFile(r.htmlPath, "utf8");
    // 找 <code 的类名
    const m = html.match(/<code class="([^"]+)"/);
    expect(m).toBeTruthy();
    const rule = css.match(new RegExp(`\\.${m![1]}\\{[^}]*\\}`));
    expect(rule).toBeTruthy();
    // 断言四条：行内元素不能带定位与尺寸（否则会被从流里拉出来变成绝对定位）
    expect(rule![0]).not.toMatch(/(^|[;{])position:/);
    expect(rule![0]).not.toMatch(/(^|[;{])left:/);
    expect(rule![0]).not.toMatch(/(^|[;{])width:/);
    expect(rule![0]).not.toMatch(/(^|[;{])height:/);
    await rm(job, { recursive: true, force: true });
  });

  it("flow 行内子元素不被重复渲染（关键：否则文字出现两遍）", async () => {
    const job = await mkFlowJob();
    const r = await transpile(job, { outDir: "on", flow: true });
    const html = await readFile(r.htmlPath, "utf8");
    // 「代码」二字应只在 flow 容器内出现一次，不应有第二个独立的 code 块
    const codeCount = (html.match(/<code/g) || []).length;
    expect(codeCount).toBe(1);
    await rm(job, { recursive: true, force: true });
  });
});

describe("transpile · visibility:hidden 保留（R22）", () => {
  it("visHidden 节点输出 visibility:hidden（否则隐藏菜单内容会显示）", async () => {
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-vh-"));
    const fixture = makeFixture();
    fixture.nodes = [
      { id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 800, 200], style: {} },
      // 带文字，避免被剪枝（空壳会被剪，剪了就不会渲染 visHidden）
      { id: "n1", parent: 0, depth: 1, tag: "div", rect: [10, 10, 200, 100], style: {}, text: "隐藏的菜单项", visHidden: true },
    ] as never;
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(job, { outDir: "o", flow: false });
    const css = await readFile(r.cssPath!, "utf8");
    // 必须有一条规则含 visibility:hidden
    expect(css).toContain("visibility:hidden");
    await rm(job, { recursive: true, force: true });
  });
});

describe("transpile · flow 库层兜底（R26）", () => {
  it("直接调 transpile 传空 options，flow 也默认开启", async () => {
    // 这是真 bug 的防护：CLI 走 pipeline 已兜底，但库/脚本直接调 transpile()
    // 若不兜底，flow 永远关（实测 fidelity/e2e 脚本因此跑了无 flow 的旧逻辑）。
    const job = await mkdtemp(path.join(os.tmpdir(), "kage-flowdef-"));
    const fixture = makeFixture();
    // 造一个有 flow 字段的容器（多段+行内引用+文字够长）
    fixture.nodes = [
      { id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 800, 200], style: {} },
      {
        id: "n1", parent: 0, depth: 1, tag: "p", rect: [10, 10, 600, 40],
        style: { "font-size": "16px" },
        flow: { runs: [{ k: "t", s: "这是一段足够长的说明文字" }, { k: "n", id: "n2" }, { k: "t", s: "后面还有文字" }] },
      },
      { id: "n2", parent: 1, depth: 2, tag: "code", rect: [300, 10, 60, 24], style: {}, text: "代码" },
    ] as never;
    await writeFile(path.join(job, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(job, {}); // 传空 options
    expect(r.flow.enabled).toBe(true);
    expect(r.flow.flowContainers).toBeGreaterThan(0);
    await rm(job, { recursive: true, force: true });
  });
});

describe("transpile · 路径入参安全（R35）", () => {
  /** 造一个独立任务目录（避免与主套件共享 out/ 互相干扰） */
  async function freshJob(prefix: string): Promise<string> {
    const d = await mkdtemp(path.join(os.tmpdir(), prefix));
    await mkdir(path.join(d, "assets"), { recursive: true });
    await writeFile(path.join(d, "capture.json"), JSON.stringify(makeFixture()));
    return d;
  }

  it("--name 含 ../ 时产物仍落在 out/ 内（不写到任务目录）", async () => {
    const d = await freshJob("kage-esc-");
    try {
      const r = await transpile(d, { fileName: "../../evil.html" });
      expect(r.fileName).toBe("evil.html");
      expect(existsSync(path.join(d, "out", "evil.html"))).toBe(true);
      // 旧实现会写到这里
      expect(existsSync(path.join(d, "evil.html"))).toBe(false);
      const manifest = JSON.parse(await readFile(path.join(d, "out", "kage.manifest.json"), "utf8")) as { file: string };
      expect(manifest.file).toBe("evil.html");
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });

  it("--css-dir 含 ../ 时清洗为 css（CSS 不写出 out/）", async () => {
    const d = await freshJob("kage-esc-css-");
    try {
      const r = await transpile(d, { cssDir: "../../css", fileName: "index.html" });
      expect(r.cssPath).toBe(path.join(d, "out", "css", "style.css"));
      expect(existsSync(path.join(d, "css"))).toBe(false);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });
});

describe("transpile · head 元信息（R38）", () => {
  async function build(meta: Record<string, unknown>): Promise<string> {
    const d = await mkdtemp(path.join(os.tmpdir(), "kage-head-"));
    const fixture = makeFixture();
    Object.assign(fixture.meta, meta);
    await mkdir(path.join(d, "assets"), { recursive: true });
    await writeFile(path.join(d, "capture.json"), JSON.stringify(fixture));
    const r = await transpile(d, { css: "inline" });
    const html = await readFile(r.htmlPath, "utf8");
    await rm(d, { recursive: true, force: true });
    return html;
  }

  it("源站 lang 照搬（en）", async () => {
    const html = await build({ lang: "en" });
    expect(html).toContain('<html lang="en">');
  });

  it("源站没有 lang → 退回 zh-CN（旧快照兼容）", async () => {
    const html = await build({});
    expect(html).toContain('<html lang="zh-CN">');
  });

  it("lang 含引号/尖括号被转义（不能注入属性或标签）", async () => {
    const html = await build({ lang: '"><script>alert(1)</script>' });
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
  });

  it("viewport 按采集宽度写（桌面 1440 / 移动 375），手机不会用默认 980 挤变形", async () => {
    const desktop = await build({});
    expect(desktop).toContain('<meta name="viewport" content="width=1440">');
    const mobile = await build({ viewport: { width: 375, height: 812 } });
    expect(mobile).toContain('<meta name="viewport" content="width=375">');
  });
});

describe("transpile · 产物素材独立性（审计 R39）", () => {
  it("编辑 out/assets 不污染采集快照（旧实现硬链接会同步改源文件）", async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), "kage-independent-"));
    try {
      await mkdir(path.join(d, "assets"), { recursive: true });
      await writeFile(path.join(d, "assets", "a1.png"), "ORIGINAL");
      await writeFile(path.join(d, "assets", "a2.png"), "ICON");
      await writeFile(path.join(d, "capture.json"), JSON.stringify(makeFixture()));
      const r = await transpile(d, {});
      const outAsset = path.join(path.dirname(r.htmlPath), "assets", "a1.png");
      await writeFile(outAsset, "MUTATED");
      expect(await readFile(path.join(d, "assets", "a1.png"), "utf8")).toBe("ORIGINAL");
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });
});

describe("transpile · 产物 URL 协议白名单（R44）", () => {
  async function buildWith(nodes: unknown[]): Promise<string> {
    const d = await mkdtemp(path.join(os.tmpdir(), "kage-href-"));
    const fx = makeFixture();
    (fx as unknown as { nodes: unknown[] }).nodes = nodes;
    await mkdir(path.join(d, "assets"), { recursive: true });
    await writeFile(path.join(d, "capture.json"), JSON.stringify(fx));
    const r = await transpile(d, { css: "inline" });
    const html = await readFile(r.htmlPath, "utf8");
    await rm(d, { recursive: true, force: true });
    return html;
  }
  const n = (i: number, patch: Record<string, unknown>) => ({
    id: `n${i}`, parent: null, depth: 0, tag: "a", rect: [0, i * 30, 100, 20], style: {}, ...patch,
  });

  it("javascript: href 不进入产物，a 降级为 div", async () => {
    const html = await buildWith([n(0, { href: "javascript:alert(1)", text: "x" })]);
    expect(html).not.toContain("javascript:");
    expect(html).not.toMatch(/<a [^>]*>x<\/a>/);
  });

  it("前导空白的 javascript: 同样被拦（浏览器会忽略空白）", async () => {
    const html = await buildWith([n(0, { href: "  javascript:alert(1)", text: "x" })]);
    expect(html.toLowerCase()).not.toContain("javascript:");
  });

  it("正常 https 链接保留并可点击", async () => {
    const html = await buildWith([n(0, { href: "https://example.com/a", text: "y" })]);
    expect(html).toContain('href="https://example.com/a"');
    expect(html).toMatch(/<a [^>]*>y<\/a>/);
  });

  it("data:text/html 的 img src 不进入产物", async () => {
    const html = await buildWith([n(0, { tag: "img", src: "data:text/html,<script>alert(1)</script>" })]);
    expect(html).not.toContain("data:text/html");
  });
});

describe("transpile · 产物计数与覆盖备份（docs/86 模拟试用）", () => {
  async function mkJob(): Promise<string> {
    const d = await mkdtemp(path.join(os.tmpdir(), "kage-cnt-"));
    await mkdir(path.join(d, "assets"), { recursive: true });
    await writeFile(path.join(d, "capture.json"), JSON.stringify(makeFixture()));
    return d;
  }

  it("renderedCount 数元素、topLevelCount 数顶层块（不再混为一谈）", async () => {
    // 模拟试用：上一屏「采集完成：462 个节点」，下一屏「生成完成：2 个元素」，
    // 因为 renderedCount 曾是 body.length（顶层块数）。
    const d = await mkJob();
    try {
      const r = await transpile(d, { css: "inline" });
      const html = await readFile(r.htmlPath, "utf8");
      // 与产物 <body> 里的开标签数一致 —— 这就是「元素数」的定义（不含 head/meta/style）
      const bodyHtml = html.slice(html.indexOf("<body"), html.indexOf("</body>"));
      const inBody = (bodyHtml.match(/<[a-zA-Z]/g) ?? []).length - 2; // 减掉 <body> 与 kage-root 包装层
      expect(r.renderedCount).toBe(inBody);
      // fixture 是多层结构：元素数必然多于顶层块数，两者不能相等
      expect(r.topLevelCount).toBeGreaterThan(0);
      expect(r.renderedCount).toBeGreaterThan(r.topLevelCount);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });

  it("重跑覆盖手改产物前，先备份到 job 根下的 .prev/", async () => {
    // 产品定位是「可以手改的克隆」；静默冲掉手改是模拟试用里的 P0。
    const d = await mkJob();
    try {
      const r1 = await transpile(d, { css: "inline" });
      await writeFile(r1.htmlPath, "<!-- HAND EDIT -->", "utf8");

      const r2 = await transpile(d, { css: "inline" });
      const backup = path.join(d, ".prev", path.basename(path.dirname(r1.htmlPath)), r1.fileName);
      expect(existsSync(backup)).toBe(true);
      expect(await readFile(backup, "utf8")).toBe("<!-- HAND EDIT -->");
      // 备份不能落在 out/ 里，否则会混进下载的 zip
      expect(existsSync(path.join(path.dirname(r1.htmlPath), ".prev"))).toBe(false);
      // 必带告警，CLI/Web 才能提示用户
      expect(r2.alerts.some((a) => a.code === "output-overwritten")).toBe(true);

      // 内容没变时不产生备份噪音（也不覆盖上一版真备份）
      const r3 = await transpile(d, { css: "inline" });
      expect(r3.alerts.some((a) => a.code === "output-overwritten")).toBe(false);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });
});

/** docs/87 用：造一个最小 capture，只放这个用例关心的一两个节点 */
function miniCapture(opts: {
  nodes: CaptureResult["nodes"];
  fonts?: NonNullable<CaptureResult["meta"]["fonts"]>;
  assets?: CaptureResult["assets"];
}): CaptureResult {
  return {
    irVersion: "0.3",
    kind: "capture",
    meta: {
      url: "https://demo.com/fonts",
      finalUrl: "https://demo.com/fonts",
      title: "字体与伪元素",
      charset: "UTF-8",
      ua: "test",
      dpr: 1,
      viewport: { width: 800, height: 600 },
      scrollHeight: 600,
      scrollWidth: 800,
      fontsReady: true,
      capturedAt: new Date().toISOString(),
      timings: {},
      ...(opts.fonts ? { fonts: opts.fonts } : {}),
    },
    nodes: opts.nodes,
    assets: opts.assets ?? [],
    shots: {},
    risks: [],
    stats: { nodeCount: opts.nodes.length, hiddenCount: 0, inlineAssetCount: 0 },
  } as CaptureResult;
}

/** 在一个独立临时目录里跑一遍 transpile，返回 html / css 与结果 */
async function buildOnce(cap: CaptureResult, opts: Parameters<typeof transpile>[1] = {}) {
  const d = await mkdtemp(path.join(os.tmpdir(), "kage-87-"));
  await mkdir(path.join(d, "assets"), { recursive: true });
  for (const a of cap.assets) {
    if (a.status === "ok" && a.localPath) await writeFile(path.join(d, a.localPath), "x");
  }
  await writeFile(path.join(d, "capture.json"), JSON.stringify(cap));
  const r = await transpile(d, opts);
  const html = await readFile(r.htmlPath, "utf8");
  const css = r.cssPath ? await readFile(r.cssPath, "utf8") : "";
  await rm(d, { recursive: true, force: true });
  return { r, html, css };
}

const FONT_ASSET: CaptureResult["assets"][number] = {
  id: "f1",
  url: "https://demo.com/f.woff",
  kind: "font",
  status: "ok",
  localPath: "assets/f1.woff",
  bytes: 10,
};

describe("transpile · 单行标题舍入（R82）", () => {
  it("浏览器中末字保持在首行，移除宽度修复必然换行", async () => {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      const title = "政策问答·回应关切｜全民普法怎样实现精准滴灌";
      await page.setContent(`<span id="source" style="font:700 44px/56px Microsoft YaHei;letter-spacing:-2.2px">${title}</span>`);
      const measured = await page.locator("#source").evaluate((el) => el.getBoundingClientRect().width);
      const rounded = Math.round(measured * 10) / 10;
      expect(rounded).toBeLessThan(measured); // 夹具确实触发向下舍入
      const cap = miniCapture({ nodes: [{ id: "n0", parent: null, depth: 0, tag: "a", rect: [0, 0, rounded, 59], text: title, style: { display: "inline", "line-height": "56px", "font-size": "44px", "font-family": "Microsoft YaHei", "font-weight": "700", "letter-spacing": "-2.2px" } }] });
      const { html } = await buildOnce(cap, { layout: "flex", css: "inline", flow: false });
      await page.setContent(html);
      const lines = await page.locator("[data-tag=a]").evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      });
      expect(lines).toBe(1);
    } finally {
      await browser.close();
    }
  });

  it("宽度补偿与双向盒高修正必须被生成器消费", async () => {
    const cap = miniCapture({ nodes: [{ id: "n0", parent: null, depth: 0, tag: "a", rect: [212.5, 301, 894.9, 59], text: "政策问答·回应关切｜全民普法怎样实现精准滴灌", style: { display: "inline", "line-height": "56px", "font-size": "44px" } }] });
    const { html } = await buildOnce(cap, { layout: "flex", css: "inline", flow: false });
    expect(html).toContain("width:894.95px");
    expect(html).toContain("top:302.5px");
    expect(html).toContain("height:56px");
  });

  it("进流 inline 链接保留捕获高度，非进流定位链接仍修正到行高", async () => {
    const parent = { id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 1280, 22] as const, style: { display: "block" } };
    const widths = [252, 168, 238, 168, 280] as const;
    const lefts = [63, 327, 507, 757, 937] as const;
    const links = widths.map((width, index) => ({
      id: `n${index + 1}`,
      parent: 0,
      depth: 1,
      tag: "a",
      rect: [lefts[index], 4, width, 14] as const,
      text: `链接${index + 1}`,
      style: { display: "inline", "line-height": "22px", "font-size": "14px" },
    }));
    const flex = await buildOnce(miniCapture({ nodes: [parent, ...links] }), { layout: "flex", css: "inline", flow: false });
    const positioned = await buildOnce(miniCapture({ nodes: [{ ...links[0], parent: null, depth: 0 }] }), { layout: "flex", css: "inline", flow: false });
    expect(flex.html).toContain("display:flex");
    expect(flex.html).toContain("height:14px");
    expect(positioned.html).toContain("height:22px");
  });
});

describe("transpile · 字体 @font-face（docs/87）", () => {
  it("只对「有本地 src」的字族输出 @font-face（否则产物多出一堆 404 字体）", async () => {
    const cap = miniCapture({
      nodes: [{ id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 800, 100], style: {}, text: "正文" }],
      assets: [FONT_ASSET],
      fonts: [
        { family: "Demo Sans", weight: "700", style: "normal", urls: ["https://demo.com/f.woff"] },
        { family: "Ghost", urls: ["https://demo.com/missing.woff"] },
      ],
    });
    const { css } = await buildOnce(cap);
    // 族名 / 描述符原样带出，src 走 css 目录的素材前缀
    expect(css).toContain(
      '@font-face{font-family:Demo Sans;src:url("../assets/f1.woff");font-style:normal;font-weight:700}',
    );
    // 一个本地文件都没下到的字族不能输出（写了也不会生效）
    expect(css).not.toContain("Ghost");
  });

  it("inline 模式：@font-face 里的 url 按 html 基准写（不是 ../assets）", async () => {
    const cap = miniCapture({
      nodes: [{ id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 800, 100], style: {}, text: "正文" }],
      assets: [FONT_ASSET],
      fonts: [{ family: "Demo Sans", urls: ["https://demo.com/f.woff"] }],
    });
    const { html } = await buildOnce(cap, { css: "inline" });
    expect(html).toContain('@font-face{font-family:Demo Sans;src:url("assets/f1.woff")}');
    expect(html).not.toContain('url("../assets/f1.woff")');
  });

  it("没有 meta.fonts（0.1/0.2 旧快照）时产物不出现 @font-face", async () => {
    const cap = miniCapture({
      nodes: [{ id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 800, 100], style: {}, text: "正文" }],
    });
    const { html, css } = await buildOnce(cap);
    expect(css).not.toContain("@font-face");
    expect(html).not.toContain("@font-face");
  });
});

describe("transpile · 伪元素渲染（docs/87）", () => {
  it("display:none / 无内容的清浮动空壳一律不输出", async () => {
    const cap = miniCapture({
      nodes: [
        {
          id: "n0",
          parent: null,
          depth: 0,
          tag: "div",
          rect: [0, 0, 800, 100],
          style: {},
          pse: {
            // 真实回归：<body>::after{content:'drawer_navigation load_supernavs';display:none}
            // 曾被渲染成可见文字，泄漏进产物的 body.innerText
            after: { content: '"drawer_navigation load_supernavs"', style: { display: "none" } },
            // 清浮动用的 content:"" display:table 只是空壳
            before: { content: '""', style: { display: "table" } },
          },
        },
      ],
    });
    const { html } = await buildOnce(cap);
    expect(html).not.toContain("drawer_navigation");
    expect(html).not.toContain("data-pseudo");
  });

  it("行内 ::before 变 span、排在文字之前，且不再写死 left:0;top:0", async () => {
    const cap = miniCapture({
      nodes: [
        {
          id: "n0",
          parent: null,
          depth: 0,
          tag: "div",
          rect: [0, 0, 800, 100],
          style: {},
          text: "Learn More",
          pse: {
            before: { content: '">>>"', style: { display: "inline", position: "static", color: "rgb(255, 0, 0)" } },
          },
        },
      ],
    });
    const { html, css } = await buildOnce(cap);
    const iSpan = html.indexOf('data-pseudo="before"');
    const iText = html.indexOf("Learn More");
    expect(iSpan).toBeGreaterThan(-1);
    expect(iSpan).toBeLessThan(iText); // ::before 必须在文字之前，而不是之后
    expect(html).toContain("&gt;&gt;&gt;");
    // 行内伪元素不能再被画成绝对定位的方块（那正是 python.org 叠字的根因）
    expect(html).not.toMatch(/data-pseudo="before"[^>]*position:absolute/);
    // file 模式下伪元素样式落成独立类规则（url 才能继续按 css 前缀写）
    expect(html).toMatch(/<span data-pseudo="before" class="pseudo-\d+">/);
    expect(css).toContain(".pseudo-");
    expect(css).toContain("color:rgb(255, 0, 0)");
  });

  it("原 position:absolute 的伪元素保持绝对定位，left/top 用原值", async () => {
    const cap = miniCapture({
      nodes: [
        {
          id: "n0",
          parent: null,
          depth: 0,
          tag: "div",
          rect: [0, 0, 800, 100],
          style: {},
          pse: {
            after: {
              content: '"×"',
              style: { position: "absolute", left: "12px", top: "8px", width: "10px", height: "10px" },
            },
          },
        },
      ],
    });
    const { html, css } = await buildOnce(cap);
    expect(html).toContain('<div data-pseudo="after"');
    expect(css).toContain("left:12px;top:8px;width:10px;height:10px");
  });

  it("flow 容器：容器与行内子元素的伪元素都按行内输出，顺序 before→内容→after", async () => {
    const cap = miniCapture({
      nodes: [
        {
          id: "n0",
          parent: null,
          depth: 0,
          tag: "p",
          rect: [0, 0, 400, 60],
          style: { display: "block" },
          pse: {
            before: { content: '"•"', style: { display: "inline" } },
            after: { content: '"。"', style: { display: "inline" } },
          },
          flow: {
            runs: [
              { k: "t", s: "START" },
              { k: "n", id: "n1", t: "链接" },
              { k: "t", s: "END" },
            ],
          },
        },
        {
          id: "n1",
          parent: 0,
          depth: 1,
          tag: "a",
          rect: [10, 0, 40, 20],
          style: { display: "inline" },
          text: "链接",
          href: "/x",
          pse: { before: { content: '">>>"', style: { display: "inline" } } },
        },
      ],
    });
    const { html } = await buildOnce(cap, { flow: true });
    const iFlow = html.indexOf('data-flow="n0"');
    const iBullet = html.indexOf("•");
    const iStart = html.indexOf("START");
    const iAnchor = html.indexOf("<a ");
    const iArrows = html.indexOf("&gt;&gt;&gt;");
    const iLink = html.indexOf("链接");
    const iPeriod = html.indexOf("。");
    expect(iFlow).toBeGreaterThan(-1);
    expect(iBullet).toBeGreaterThan(iFlow); // 容器 ::before 在 run 之前
    expect(iBullet).toBeLessThan(iStart);
    expect(iAnchor).toBeGreaterThan(-1);
    expect(iArrows).toBeGreaterThan(iAnchor); // 行内子元素的 ::before 在它自己的文字之前
    expect(iArrows).toBeLessThan(iLink);
    expect(iPeriod).toBeGreaterThan(iLink); // 容器 ::after 在最后
  });
});
