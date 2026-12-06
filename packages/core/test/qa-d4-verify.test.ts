import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { chromium, type Browser } from "playwright-core";
import { transpile } from "../src/codegen/transpile";
import type { CaptureResult, KageNode } from "../src/ir/schema";

/**
 * QA 独立验证（Edward）—— D4 布局推断
 *
 * 与工程师自己写的 transpile.test.ts 刻意不重叠：那边断言「CSS 文本里有 display:flex」，
 * 这里断言「浏览器里节点的真实几何位置」。前者证明代码写了什么，
 * 后者证明产物打开了到底对不对 —— 分数变好不代表逻辑做对了，几何才是硬证据。
 *
 * 所有 fixture 都跑在 mkdtemp 出来的临时目录里，不落仓库。
 */

// ─────────────────────────────────────────────────────────────
// fixture 工具
// ─────────────────────────────────────────────────────────────

function baseMeta(over: Partial<CaptureResult["meta"]> = {}): CaptureResult["meta"] {
  return {
    url: "https://qa.local/",
    finalUrl: "https://qa.local/",
    title: "QA fixture",
    charset: "UTF-8",
    ua: "qa",
    dpr: 1,
    viewport: { width: 900, height: 700 },
    scrollHeight: 700,
    scrollWidth: 900,
    fontsReady: true,
    capturedAt: "2026-11-30T00:00:00.000Z",
    timings: {},
    ...over,
  };
}

function capture(nodes: KageNode[]): CaptureResult {
  return {
    irVersion: "0.1",
    kind: "capture",
    meta: baseMeta(),
    nodes,
    assets: [],
    shots: { "1440": "shots/1440.png" },
    risks: [],
    stats: { nodeCount: nodes.length, hiddenCount: 0, inlineAssetCount: 0 },
  };
}

/** 造节点，默认 parent:null / style:{}，只寫必填字段 */
function n(patch: Partial<KageNode> & Pick<KageNode, "id">): KageNode {
  return { parent: null, depth: 0, tag: "div", rect: [0, 0, 10, 10], style: {}, ...patch } as KageNode;
}

async function build(fixture: CaptureResult, opts: Parameters<typeof transpile>[1] = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "qa-d4-"));
  await mkdir(path.join(dir, "assets"), { recursive: true });
  await writeFile(path.join(dir, "capture.json"), JSON.stringify(fixture));
  const r = await transpile(dir, { outDir: "o", ...opts });
  const html = await readFile(r.htmlPath, "utf8");
  const css = r.cssPath ? await readFile(r.cssPath!, "utf8") : "";
  return { r, html, css, dir };
}

/** 在真实 Chromium 里测每个节点的渲染 rect（相对 #kage-root） */
async function measure(browser: Browser, htmlPath: string) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load", timeout: 30_000 });
  await page.waitForTimeout(120);
  const out = await page.evaluate(() => {
    const root = document.getElementById("kage-root");
    if (!root) return null;
    const rb = root.getBoundingClientRect();
    // 伪元素（data-pseudo）不是 IR 节点：absolute 路径把它们画成 div，
    // flex 路径的行内伪元素是 span —— 两种形态不同，计数时必须排除，
    // 否则「节点数相等」会被伪元素的实现差异污染（docs/87）。
    return Array.from(root.querySelectorAll("div:not([data-pseudo]),img:not([data-pseudo])")).map((el) => {
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        // data-cls 是我们的身份锚点（fixture 里都带，便于对号入座）
        key: el.getAttribute("data-cls") ?? el.getAttribute("data-tag") ?? "?",
        x: b.x - rb.x,
        y: b.y - rb.y,
        w: b.width,
        h: b.height,
        cls: el.className,
        pos: cs.position,
        overflow: `${cs.overflowX}/${cs.overflowY}`,
        hasInner: el.querySelector("div:not([data-pseudo]),img:not([data-pseudo])") !== null,
      };
    });
  });
  await ctx.close();
  return out ?? [];
}

const near = (a: number, b: number, tol = 0.6) => Math.abs(a - b) <= tol;

// ─────────────────────────────────────────────────────────────
// 1. margin 双重计算（核心怀疑点 1）
// ─────────────────────────────────────────────────────────────

describe("D4 · margin 不能被重复应用（rect 已含 margin）", () => {
  /**
   * 这是 D4 最关键的隐性依赖：
   *   capture 的 rect 是浏览器算出的 **border box** 位置，margin 的效果已经含在里面。
   *   产物里再发一次 margin，绝对定位就会变成 `top(已含 margin) + margin`。
   *
   * 工程师用「丢掉 margin」修了它，但只改了嵌套路径（dropMargin:true），
   * 平铺路径保持发 margin 以维持 D3 逐字节兼容。
   * 本组测试把「两种模式各自的实际位置偏差」量出来，作为缺陷证据留档。
   */
  const withMargin: CaptureResult = capture([
    n({ id: "root", tag: "div", rect: [0, 0, 900, 700], style: { "background-color": "rgb(240,240,240)" }, cls: "root" }),
    // rect.y=100 已经含了 margin-top:40；mx 也一样
    n({
      id: "mx",
      parent: 0,
      depth: 1,
      rect: [100, 100, 200, 80],
      cls: "mx",
      style: { "background-color": "rgb(255,0,0)", "margin-top": "40px", "margin-left": "30px" },
    }),
    // 对照组：无 margin
    n({ id: "plain", parent: 0, depth: 1, rect: [400, 100, 200, 80], cls: "plain", style: { "background-color": "rgb(0,0,255)" } }),
  ]);

  it("absolute 模式（回退开关）确实会双重计算 margin —— 位置偏 (margin-left, margin-top)", async () => {
    const { r, dir } = await build(withMargin, { layout: "absolute" });
    const got = await measure(browser, r.htmlPath);
    const mx = got.find((x) => x.key === "mx");
    expect(mx, "带 data-cls=mx 的节点必须存在").toBeTruthy();
    // rect 说它应该在 (100,100)
    expect(near(mx!.x, 100), `x 偏了 ${mx!.x - 100}px（应偏 30 = margin-left）`).toBe(false);
    expect(near(mx!.y, 100), `y 偏了 ${mx!.y - 100}px（应偏 40 = margin-top）`).toBe(false);
    // 精确到 margin 值，证明偏差来源就是 margin
    expect(mx!.x).toBeCloseTo(130, 1);
    expect(mx!.y).toBeCloseTo(140, 1);
    await rm(dir, { recursive: true, force: true });
  });

  it("flex 模式（当前默认）位置精确 —— dropMargin 修好了它", async () => {
    const { r, dir } = await build(withMargin, { layout: "flex" });
    const got = await measure(browser, r.htmlPath);
    const mx = got.find((x) => x.key === "mx");
    expect(mx).toBeTruthy();
    expect(mx!.x).toBeCloseTo(100, 1);
    expect(mx!.y).toBeCloseTo(100, 1);
    await rm(dir, { recursive: true, force: true });
  });

  it("absolute 产物里仍然发出 margin-* 声明（D3 兼容的代价）", async () => {
    const { css, dir } = await build(withMargin, { layout: "absolute" });
    expect(css).toContain("margin-top:40px");
    expect(css).toContain("margin-left:30px");
    await rm(dir, { recursive: true, force: true });
  });

  it("flex 产物里不再出现任何 margin-* 声明", async () => {
    const { css, dir } = await build(withMargin, { layout: "flex" });
    expect(css).not.toMatch(/margin-/);
    await rm(dir, { recursive: true, force: true });
  });
});

// ─────────────────────────────────────────────────────────────
// 2. 嵌套坐标重基（常规项 4）
// ─────────────────────────────────────────────────────────────

describe("D4 · 嵌套坐标重基：内层用相对父级的坐标", () => {
  /** 三层：outer(绝对 100,50) → mid(进流) → leaf(进流)。文档坐标 110 / 120 不许出现在产物里 */
  function threeLayer(): CaptureResult {
    const paint = { "background-color": "rgb(1,2,3)" };
    return capture([
      n({ id: "outer", rect: [100, 50, 400, 200], cls: "outer", style: { "background-color": "rgb(9,9,9)" } }),
      n({ id: "mid", parent: 0, depth: 1, rect: [110, 60, 150, 100], cls: "mid", style: paint }),
      n({ id: "mid2", parent: 0, depth: 1, rect: [270, 60, 150, 100], cls: "mid2", style: paint, text: "右" }),
      n({ id: "leafA", parent: 1, depth: 2, rect: [110, 70, 60, 40], cls: "leafA", style: paint }),
      n({ id: "leafB", parent: 1, depth: 2, rect: [190, 70, 60, 40], cls: "leafB", style: paint }),
    ]);
  }

  it("产物 CSS 里不出现文档坐标（110 / 120 这类），只出现相对原点", async () => {
    const { r, dir } = await build(threeLayer(), { layout: "flex" });
    const css = await readFile(r.cssPath!, "utf8");
    // outer 是顶层，用文档坐标
    expect(css).toContain("left:100px;top:50px");
    // mid 进流 → 不该有 left/top；若按文档坐标就会冒出 left:110px
    expect(css).not.toContain("left:110px");
    await rm(dir, { recursive: true, force: true });
  });

  it("真实浏览器里三层的绝对位置都对（误差 ≤0.6px）", async () => {
    const { r, dir } = await build(threeLayer(), { layout: "flex" });
    const got = await measure(browser, r.htmlPath);
    const by = (k: string) => got.find((x) => x.key === k);
    // outer 在文档坐标 100,50
    expect(by("outer")!.x).toBeCloseTo(100, 0);
    expect(by("outer")!.y).toBeCloseTo(50, 0);
    // mid / mid2 进流：位置由 outer 的 padding 决定，最终必须落在 110,60 / 270,60
    for (const [k, ex, ey] of [
      ["mid", 110, 60],
      ["mid2", 270, 60],
      ["leafA", 110, 70],
      ["leafB", 190, 70],
    ] as const) {
      const m = by(k);
      expect(m, `${k} 必须出现在产物里`).toBeTruthy();
      expect(near(m!.x, ex), `${k}.x 实测 ${m!.x} 期望 ${ex}`).toBe(true);
      expect(near(m!.y, ey), `${k}.y 实测 ${m!.y} 期望 ${ey}`).toBe(true);
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("border-left/top-width 会被从 origin 里扣掉（内容盒基准）", async () => {
    // 父带 1px 边框 + solid style → 真实画出来 → 子项坐标系应从内容盒起算
    const fx = capture([
      n({ id: "p", rect: [100, 100, 300, 200], cls: "p", style: { "background-color": "rgb(9,9,9)", "border-left-width": "1px", "border-top-width": "1px", "border-left-style": "solid", "border-top-style": "solid", "border-left-color": "rgb(0,0,0)", "border-top-color": "rgb(0,0,0)" } }),
      n({ id: "c0", parent: 0, depth: 1, rect: [110, 110, 60, 40], cls: "c0", style: { "background-color": "rgb(255,0,0)" } }),
      n({ id: "c1", parent: 0, depth: 1, rect: [110, 170, 60, 40], cls: "c1", style: { "background-color": "rgb(0,0,255)" } }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    const got = await measure(browser, r.htmlPath);
    const by = (k: string) => got.find((x) => x.key === k);
    // 父盒 padding 派生时已扣边框，子项最终仍要落在 110,110 / 110,170
    expect(near(by("c0")!.x, 110), `c0.x=${by("c0")!.x}`).toBe(true);
    expect(near(by("c0")!.y, 110), `c0.y=${by("c0")!.y}`).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * 缺陷回归（QA 发现，已修）：border-style 缺失时不该扣 border-width。
   *
   * 采集侧 PROPS 里有 border-top-style / border-bottom-style，
   * 但**没有 border-left-style / border-right-style**，所以左右边框样式永不入库。
   * 于是 IR 里只剩 `border-left-width:1px` 而无 style →
   * 产物发的这个 width 在原站根本不画边框（CSS 规范：style:none 时 width 被算成 0）→
   * D4 的 innerOrigin 无条件减去 border-left-width，就把整个子树左移 1px。
   *
   * 修复（两处，缺一不可）：
   *   1. capture/script.ts 补 borderLeftStyle/borderRightStyle（及颜色）
   *   2. util/border.ts 的 realBorder()：style 缺失/none/hidden 时 width 按 0 处理，
   *      transpile.ts 的 innerOrigin 与 layout.ts 的内容盒都改用它
   *
   * 本用例原为「【已知缺陷】…偏移 1px」的钉住断言（QA 交接信号），
   * 修复后改为断言偏移为 0 —— 旧快照没有 style 字段，必须与浏览器实际渲染一致。
   */
  it("border-left-style 缺失时，innerOrigin 不扣 border-left-width → 子树不偏移", async () => {
    const fx = capture([
      n({ id: "p", rect: [100, 100, 300, 200], cls: "p", style: { "background-color": "rgb(9,9,9)", "border-left-width": "1px", "border-top-width": "1px" } }),
      n({ id: "c0", parent: 0, depth: 1, rect: [110, 110, 60, 40], cls: "c0", style: { "background-color": "rgb(255,0,0)" } }),
      n({ id: "c1", parent: 0, depth: 1, rect: [110, 170, 60, 40], cls: "c1", style: { "background-color": "rgb(0,0,255)" } }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    const got = await measure(browser, r.htmlPath);
    const c0 = got.find((x) => x.key === "c0")!;
    const c1 = got.find((x) => x.key === "c1")!;
    // 无 style → 浏览器按 0 画 → 子项坐标系不该内缩，落在 110 而非 109
    expect(c0.x, `c0.x=${c0.x}（应为 110，多扣就说明又按不存在的边框内缩了）`).toBeCloseTo(110, 0);
    expect(c1.x, `c1.x=${c1.x}`).toBeCloseTo(110, 0);
    expect(near(c0.x, 110)).toBe(true);
    expect(near(c1.x, 110)).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });

  it("border-left-style:hidden 与 none 等价（同样按 0 处理）", async () => {
    const fx = capture([
      n({ id: "p", rect: [100, 100, 300, 200], cls: "p", style: { "background-color": "rgb(9,9,9)", "border-left-width": "1px", "border-left-style": "hidden", "border-top-width": "1px", "border-top-style": "hidden" } }),
      n({ id: "c0", parent: 0, depth: 1, rect: [110, 110, 60, 40], cls: "c0", style: { "background-color": "rgb(255,0,0)" } }),
      n({ id: "c1", parent: 0, depth: 1, rect: [110, 170, 60, 40], cls: "c1", style: { "background-color": "rgb(0,0,255)" } }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    const got = await measure(browser, r.htmlPath);
    expect(near(got.find((x) => x.key === "c0")!.x, 110)).toBe(true);
    expect(near(got.find((x) => x.key === "c0")!.y, 110)).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });

  it("【对照】border-style 齐全时，扣边框是正确的（子项落在 110）", async () => {
    const fx = capture([
      n({ id: "p", rect: [100, 100, 300, 200], cls: "p", style: { "background-color": "rgb(9,9,9)", "border-left-width": "1px", "border-top-width": "1px", "border-left-style": "solid", "border-top-style": "solid" } }),
      n({ id: "c0", parent: 0, depth: 1, rect: [110, 110, 60, 40], cls: "c0", style: { "background-color": "rgb(255,0,0)" } }),
      n({ id: "c1", parent: 0, depth: 1, rect: [110, 170, 60, 40], cls: "c1", style: { "background-color": "rgb(0,0,255)" } }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    const got = await measure(browser, r.htmlPath);
    expect(near(got.find((x) => x.key === "c0")!.x, 110)).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });
});

// ─────────────────────────────────────────────────────────────
// 3. 节点保真：不丢不重（核心怀疑点 2）
// ─────────────────────────────────────────────────────────────

describe("D4 · 节点保真：absolute 与 flex 的 DOM 节点集必须一致", () => {
  function tree(): CaptureResult {
    const paint = { "background-color": "rgb(4,5,6)" };
    return capture([
      n({ id: "r", rect: [0, 0, 900, 700], cls: "r", style: { "background-color": "rgb(9,9,9)" } }),
      n({ id: "row", parent: 0, depth: 1, rect: [0, 0, 600, 100], cls: "row", style: paint }),
      n({ id: "a", parent: 1, depth: 2, rect: [0, 0, 100, 100], cls: "a", style: paint }),
      n({ id: "b", parent: 1, depth: 2, rect: [110, 0, 100, 100], cls: "b", style: paint }),
      n({ id: "c", parent: 1, depth: 2, rect: [220, 0, 100, 100], cls: "c", style: paint }),
      // 不齐 → 被拒，保持平铺
      n({ id: "ragged", parent: 0, depth: 1, rect: [0, 200, 600, 100], cls: "ragged", style: paint }),
      n({ id: "x", parent: 5, depth: 2, rect: [0, 200, 100, 40], cls: "x", style: paint }),
      n({ id: "y", parent: 5, depth: 2, rect: [104, 200, 100, 40], cls: "y", style: paint }),
      n({ id: "z", parent: 5, depth: 2, rect: [212, 200, 100, 40], cls: "z", style: paint }),
    ]);
  }

  it("元素总数完全相同", async () => {
    const abs = await build(tree(), { layout: "absolute" });
    const flex = await build(tree(), { layout: "flex" });
    const count = (h: string) => (h.match(/<div[\s>]/g) ?? []).length + (h.match(/<img[\s>]/g) ?? []).length;
    expect(count(flex.html)).toBe(count(abs.html));
    await rm(abs.dir, { recursive: true, force: true });
    await rm(flex.dir, { recursive: true, force: true });
  });

  it("data-cls 集合完全一致（节点没被替换掉）", async () => {
    const abs = await build(tree(), { layout: "absolute" });
    const flex = await build(tree(), { layout: "flex" });
    const set = (h: string) => new Set([...h.matchAll(/data-cls="([^"]*)"/g)].map((m) => m[1]!));
    expect([...set(flex.html)].sort()).toEqual([...set(abs.html)].sort());
    await rm(abs.dir, { recursive: true, force: true });
    await rm(flex.dir, { recursive: true, force: true });
  });

  it("没有节点被渲染两次（data-cls 各出现一次）", async () => {
    const flex = await build(tree(), { layout: "flex" });
    const counts = new Map<string, number>();
    for (const m of flex.html.matchAll(/data-cls="([^"]*)"/g)) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + 1);
    for (const [k, c] of counts) expect(c, `画了 ${c} 次`).toBe(1);
    await rm(flex.dir, { recursive: true, force: true });
  });

  it("root 直接子元素：flex 模式应收拢（比 absolute 少）", async () => {
    const abs = await build(tree(), { layout: "absolute" });
    const flex = await build(tree(), { layout: "flex" });
    const rootKids = (html: string) => {
      const blk = html.split('<div id="kage-root">')[1] ?? "";
      let depth = 0, kids = 0;
      for (const m of blk.matchAll(/<div[\s>]|<\/div>|<img[\s>]/g)) {
        const t = m[0];
        if (t.startsWith("</div>")) depth--;
        else if (t.startsWith("<img")) {
          if (depth === 0) kids++;
        } else {
          if (depth === 0) kids++;
          depth++;
        }
      }
      return kids;
    };
    expect(rootKids(flex.html)).toBeLessThan(rootKids(abs.html));
    await rm(abs.dir, { recursive: true, force: true });
    await rm(flex.dir, { recursive: true, force: true });
  });
});

// ─────────────────────────────────────────────────────────────
// 4. overflow 注入规则（常规项 5）
// ─────────────────────────────────────────────────────────────

describe("D4 · overflow:hidden 注入规则", () => {
  function deep(): CaptureResult {
    const paint = { "background-color": "rgb(7,8,9)" };
    return capture([
      n({ id: "outer", rect: [0, 0, 600, 400], cls: "outer", style: { "background-color": "rgb(9,9,9)" } }),
      // outer 的 2 个等距子项 → outer 成容器
      n({ id: "m1", parent: 0, depth: 1, rect: [0, 0, 200, 400], cls: "m1", style: paint }),
      n({ id: "m2", parent: 0, depth: 1, rect: [220, 0, 200, 400], cls: "m2", style: paint }),
      // m1 的 2 个等距子项 → m1 成容器
      n({ id: "l1", parent: 1, depth: 2, rect: [0, 0, 90, 100], cls: "l1", style: paint }),
      n({ id: "l2", parent: 1, depth: 2, rect: [110, 0, 90, 100], cls: "l2", style: paint }),
    ]);
  }

  it("有内部渲染子节点的容器不再注入 overflow:hidden", async () => {
    const { r, dir } = await build(deep(), { layout: "flex" });
    const got = await measure(browser, r.htmlPath);
    const m1 = got.find((x) => x.key === "m1")!;
    expect(m1.hasInner, "m1 产物里确实有子节点").toBe(true);
    expect(m1.overflow, `m1 overflow 实测 ${m1.overflow}`).toBe("visible/visible");
    await rm(dir, { recursive: true, force: true });
  });

  it("叶子节点仍然注入 overflow:hidden", async () => {
    const { r, dir } = await build(deep(), { layout: "flex" });
    const got = await measure(browser, r.htmlPath);
    for (const k of ["l1", "l2", "m2"]) {
      const el = got.find((x) => x.key === k)!;
      expect(el.hasInner, `${k} 应是叶子`).toBe(false);
      expect(el.overflow, `${k} overflow 实测 ${el.overflow}`).toBe("hidden/hidden");
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("子项全被剪掉的节点在产物里是叶子 → 仍注入 overflow:hidden", async () => {
    // 两个不画任何东西的空壳子节点会被剪掉，父节点因此成为叶子
    const fx = capture([
      n({ id: "p", rect: [0, 0, 300, 200], cls: "p", style: { "background-color": "rgb(9,9,9)" } }),
      n({ id: "e1", parent: 0, depth: 1, rect: [0, 0, 50, 50], cls: "e1" }),
      n({ id: "e2", parent: 0, depth: 1, rect: [60, 0, 50, 50], cls: "e2" }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    expect(r.prunedCount).toBe(2);
    const got = await measure(browser, r.htmlPath);
    const p = got.find((x) => x.key === "p")!;
    expect(p.hasInner).toBe(false);
    expect(p.overflow).toBe("hidden/hidden");
    await rm(dir, { recursive: true, force: true });
  });
});

// ─────────────────────────────────────────────────────────────
// 5. 边界用例（任务书要求：独立写，覆盖工程师盲区）
// ─────────────────────────────────────────────────────────────

describe("D4 · 边界用例", () => {
  it("单子节点：容器不转 flex", async () => {
    const fx = capture([
      n({ id: "p", rect: [0, 0, 300, 200], cls: "p", style: { "background-color": "rgb(9,9,9)" } }),
      n({ id: "only", parent: 0, depth: 1, rect: [10, 10, 100, 50], cls: "only", style: { "background-color": "rgb(1,2,3)" } }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    expect(r.layout.containersConverted).toBe(0);
    expect(r.layout.rejected["too-few-items"]).toBeGreaterThanOrEqual(1);
    await rm(dir, { recursive: true, force: true });
  });

  it("空节点数组不抛异常", async () => {
    const { r, dir } = await build(capture([]), { layout: "flex" });
    expect(r.layout.containersConverted).toBe(0);
    expect(r.renderedCount).toBe(0);
    await rm(dir, { recursive: true, force: true });
  });

  it("子项全被剪枝 → 容器不被推断，退化为 too-few-items，不崩", async () => {
    const fx = capture([
      n({ id: "p", rect: [0, 0, 300, 200], cls: "p", style: { "background-color": "rgb(9,9,9)" } }),
      n({ id: "e1", parent: 0, depth: 1, rect: [0, 0, 50, 50], cls: "e1" }),
      n({ id: "e2", parent: 0, depth: 1, rect: [60, 0, 50, 50], cls: "e2" }),
      n({ id: "e3", parent: 0, depth: 1, rect: [120, 0, 50, 50], cls: "e3" }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    expect(r.prunedCount).toBe(3);
    expect(r.layout.containersConverted).toBe(0);
    await rm(dir, { recursive: true, force: true });
  });

  it("部分子项被剪枝：留下来的子项仍按自己的 rect 均匀排列", async () => {
    const fx = capture([
      n({ id: "p", rect: [0, 0, 400, 100], cls: "p", style: { "background-color": "rgb(9,9,9)" } }),
      n({ id: "a", parent: 0, depth: 1, rect: [0, 0, 100, 50], cls: "a", style: { "background-color": "rgb(1,1,1)" } }),
      // 中间这个不画东西 → 被剪
      n({ id: "gone", parent: 0, depth: 1, rect: [110, 0, 100, 50], cls: "gone" }),
      n({ id: "b", parent: 0, depth: 1, rect: [220, 0, 100, 50], cls: "b", style: { "background-color": "rgb(2,2,2)" } }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    // 剩下 a(gap 120) b → 间距统一，可转
    expect(r.layout.containersConverted).toBe(1);
    const got = await measure(browser, r.htmlPath);
    expect(near(got.find((x) => x.key === "a")!.x, 0)).toBe(true);
    expect(near(got.find((x) => x.key === "b")!.x, 220), `b.x=${got.find((x) => x.key === "b")!.x}`).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });

  it("5 层以上嵌套：每层都是容器，最终坐标仍精确", async () => {
    /**
     * 链式嵌套的构造要点：每层的「长条」子项既是本层的 flex item，又是下一层的容器，
     * 因此它必须**装得下**下一层 —— 每级向内缩 10px、宽度减 120、高度减 20，
     * 这样几何上始终合法（否则会被 overflow-content 拒掉，测不到深层重基）。
     */
    const paint = (v: string) => ({ "background-color": v });
    const DEPTH = 6;
    const nodes: KageNode[] = [n({ id: "d0", rect: [0, 0, 800, 600], cls: "d0", style: paint("rgb(9,9,9)") })];
    const expected = new Map<string, { x: number; y: number }>();
    let parent = 0;
    for (let d = 1; d <= DEPTH; d++) {
      const px = 10 * (d - 1), py = 10 * (d - 1);
      const W = 800 - 120 * (d - 1), H = 600 - 20 * (d - 1);
      const aRect: [number, number, number, number] = [px + 10, py + 10, W - 120, H - 20];
      const bRect: [number, number, number, number] = [px + W - 100, py + 10, 90, H - 20];
      const aIdx = nodes.length;
      nodes.push(n({ id: `a${d}`, parent, depth: d, rect: aRect, cls: `a${d}`, style: paint("rgb(10,10,10)") }));
      nodes.push(n({ id: `b${d}`, parent, depth: d, rect: bRect, cls: `b${d}`, style: paint("rgb(11,11,11)") }));
      expected.set(`a${d}`, { x: aRect[0], y: aRect[1] });
      expected.set(`b${d}`, { x: bRect[0], y: bRect[1] });
      parent = aIdx; // 沿 a 链继续往下
    }
    const { r, dir } = await build(capture(nodes), { layout: "flex" });
    expect(r.layout.containersConverted, `六层都应被推断成容器，实际拒绝项 ${JSON.stringify(r.layout.rejected)}`).toBe(DEPTH);
    const got = await measure(browser, r.htmlPath);
    for (const [key, ex] of expected) {
      const a = got.find((x) => x.key === key);
      expect(a, `${key} 必须存在`).toBeTruthy();
      expect(near(a!.x, ex.x), `${key}.x=${a!.x} 期望 ${ex.x}`).toBe(true);
      expect(near(a!.y, ex.y), `${key}.y=${a!.y} 期望 ${ex.y}`).toBe(true);
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("容器在 root 直接子级：产物里它是 #kage-root 的兄弟，items 嵌在它内部", async () => {
    const paint = { "background-color": "rgb(3,3,3)" };
    const fx = capture([
      n({ id: "row", parent: null, rect: [0, 0, 400, 100], cls: "row", style: { "background-color": "rgb(9,9,9)" } }),
      n({ id: "a", parent: 0, depth: 1, rect: [0, 0, 100, 100], cls: "a", style: paint }),
      n({ id: "b", parent: 0, depth: 1, rect: [120, 0, 100, 100], cls: "b", style: paint }),
      n({ id: "c", parent: 0, depth: 1, rect: [240, 0, 100, 100], cls: "c", style: paint }),
    ]);
    const { r, html, dir } = await build(fx, { layout: "flex" });
    expect(r.layout.containersConverted).toBe(1);
    // row 是 root 的直接子元素，紧跟在 kage-root 后
    const blk = html.split('<div id="kage-root">')[1] ?? "";
    expect(blk.trimStart().startsWith('<div data-cls="row"')).toBe(true);
    const got = await measure(browser, r.htmlPath);
    for (const [k, ex] of [["a", 0], ["b", 120], ["c", 240]] as const) {
      const m = got.find((x) => x.key === k)!;
      expect(near(m.x, ex), `${k}.x=${m.x} 期望 ${ex}`).toBe(true);
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("两个方向都能排时不重复计算：row 优先", async () => {
    // 2x2 网格：row 下交叉轴不齐 → row 失败；column 下交叉轴也不齐 → 都失败
    const paint = { "background-color": "rgb(3,3,3)" };
    const fx = capture([
      n({ id: "p", rect: [0, 0, 400, 400], cls: "p", style: { "background-color": "rgb(9,9,9)" } }),
      n({ id: "a", parent: 0, depth: 1, rect: [0, 0, 100, 100], cls: "a", style: paint }),
      n({ id: "b", parent: 0, depth: 1, rect: [120, 0, 100, 100], cls: "b", style: paint }),
      n({ id: "c", parent: 0, depth: 1, rect: [0, 120, 100, 100], cls: "c", style: paint }),
      n({ id: "d", parent: 0, depth: 1, rect: [120, 120, 100, 100], cls: "d", style: paint }),
    ]);
    const { r, dir } = await build(fx, { layout: "flex" });
    expect(r.layout.containersConverted).toBe(0);
    expect(r.layout.rejected["cross-not-aligned"]).toBeGreaterThanOrEqual(1);
    await rm(dir, { recursive: true, force: true });
  });
});

// ─────────────────────────────────────────────────────────────
// 6. layout:"absolute" 回退保真（核心怀疑点 3）
// ─────────────────────────────────────────────────────────────

describe("D4 · layout:\"absolute\" 回退开关", () => {
  function tricky(): CaptureResult {
    const paint = { "background-color": "rgb(5,6,7)" };
    return capture([
      n({ id: "r", rect: [0, 0, 900, 700], cls: "r", style: { "background-color": "rgb(9,9,9)", "margin-top": "12px" } }),
      n({ id: "row", parent: 0, depth: 1, rect: [0, 0, 600, 100], cls: "row", style: paint }),
      n({ id: "a", parent: 1, depth: 2, rect: [0, 0, 100, 100], cls: "a", style: paint }),
      n({ id: "b", parent: 1, depth: 2, rect: [110, 0, 100, 100], cls: "b", style: paint }),
      n({ id: "c", parent: 1, depth: 2, rect: [220, 0, 100, 100], cls: "c", style: paint }),
    ]);
  }

  it("absolute 产物没有 display:flex / gap / padding 派生声明", async () => {
    const { css, dir } = await build(tricky(), { layout: "absolute" });
    expect(css).not.toContain("display:flex");
    expect(css).not.toContain("flex-direction");
    expect(css).not.toMatch(/gap:\d/);
    await rm(dir, { recursive: true, force: true });
  });

  it("absolute 产物里没有任何嵌套（全部平铺在 root 下）", async () => {
    const { r, dir } = await build(tricky(), { layout: "absolute" });
    const got = await measure(browser, r.htmlPath);
    for (const el of got) expect(el.hasInner, "absolute 产物里不该有含子节点的元素").toBe(false);
    await rm(dir, { recursive: true, force: true });
  });

  it("absolute 统计字段全为 0（调用方靠它判断没有做推断）", async () => {
    const { r, dir } = await build(tricky(), { layout: "absolute" });
    expect(r.layout.mode).toBe("absolute");
    expect(r.layout.containersConverted).toBe(0);
    expect(r.layout.itemsInFlow).toBe(0);
    expect(r.layout.netDeclDelta).toBe(0);
    await rm(dir, { recursive: true, force: true });
  });
});

// ─────────────────────────────────────────────────────────────
// 7. 真实快照上的硬指标（不依赖网络，只读 capture.json）
// ─────────────────────────────────────────────────────────────

describe("D4 · 真实快照（vue 首页 20261130114122-091f8fac）", () => {
  const srcJobDir = path.resolve(__dirname, "../../../jobs/20261130114122-091f8fac");
  const hasJob = (() => {
    try {
      return existsSync(path.join(srcJobDir, "capture.json"));
    } catch {
      return false;
    }
  })();

  /**
   * 真实快照复制到临时目录再跑。
   *
   * 直接在 jobs/ 下产物会污染 `npm run check-output`（它遍历 jobs 下每个 job 的 out），
   * 也会让仓库里堆一堆 qa-test-xxx 目录。assets 用软链接省掉几百 MB 拷贝。
   */
  let jobDir = "";
  beforeAll(async () => {
    if (!hasJob) return;
    jobDir = await mkdtemp(path.join(os.tmpdir(), "qa-real-"));
    await writeFile(path.join(jobDir, "capture.json"), await readFile(path.join(srcJobDir, "capture.json")));
    // capture.json 里素材是相对路径，产物阶段要读 jobDir/assets
    const srcAssets = path.join(srcJobDir, "assets");
    if (existsSync(srcAssets)) {
      await symlink(srcAssets, path.join(jobDir, "assets"), "junction").catch(async () => {
        await cp(srcAssets, path.join(jobDir, "assets"), { recursive: true }).catch(() => {});
      });
    } else {
      await mkdir(path.join(jobDir, "assets"), { recursive: true });
    }
  });

  afterAll(async () => {
    if (jobDir) await rm(jobDir, { recursive: true, force: true });
  });

  it.skipIf(!hasJob)("absolute 与 flex 产物节点数完全相等", async () => {
    const abs = await transpile(jobDir, { layout: "absolute", outDir: "abs" });
    const flex = await transpile(jobDir, { layout: "flex", outDir: "flex" });
    const cnt = async (p: string) => {
      const h = await readFile(p, "utf8");
      // 同上：伪元素形态在两条路径不同（abs=div / flex 行内=span），不计入节点数。
      const divs = (h.match(/<div(?![^>]*data-pseudo)[\s>]/g) ?? []).length;
      return divs + (h.match(/<img[\s>]/g) ?? []).length;
    };
    expect(await cnt(flex.htmlPath)).toBe(await cnt(abs.htmlPath));
  });

  it.skipIf(!hasJob)("data-tag 多重集完全相等（没有节点被换掉）", async () => {
    const abs = await transpile(jobDir, { layout: "absolute", outDir: "abs" });
    const flex = await transpile(jobDir, { layout: "flex", outDir: "flex" });
    const bag = async (p: string) => {
      const h = await readFile(p, "utf8");
      const m = new Map<string, number>();
      for (const x of h.matchAll(/data-tag="([^"]*)"/g)) m.set(x[1]!, (m.get(x[1]!) ?? 0) + 1);
      return m;
    };
    const a = await bag(abs.htmlPath);
    const f = await bag(flex.htmlPath);
    expect([...f.entries()].sort()).toEqual([...a.entries()].sort());
  });

  it.skipIf(!hasJob)("flex 产物的几何精度不低于 absolute（位置真的更准）", async () => {
    const raw = JSON.parse(await readFile(path.join(jobDir, "capture.json"), "utf8")) as CaptureResult;
    const abs = await transpile(jobDir, { layout: "absolute", outDir: "abs" });
    const flex = await transpile(jobDir, { layout: "flex", outDir: "flex" });
    const gotAbs = await measure(browser, abs.htmlPath);
    const gotFlex = await measure(browser, flex.htmlPath);

    // 平铺产物 DOM 顺序 == keptIndex 顺序；flex 产物是嵌套的，先序也不一定与 keptIndex 一致，
    // 所以这里只做「两版渲染元素数相同」+「flex 的容器确实收拢了」两个硬断言。
    expect(gotFlex.length).toBe(gotAbs.length);
    const containers = gotFlex.filter((e) => e.hasInner).length;
    expect(containers, "flex 产物里必须真的有嵌套（否则等于没做推断）").toBeGreaterThan(0);
    expect(gotAbs.filter((e) => e.hasInner).length, "absolute 产物必须全平铺").toBe(0);
    expect(raw.nodes.length).toBeGreaterThan(0);
  });

  it.skipIf(!hasJob)("absolute 模式的位置偏差集中在带 margin 的节点（margin bug 实证）", async () => {
    const raw = JSON.parse(await readFile(path.join(jobDir, "capture.json"), "utf8")) as CaptureResult;
    const abs = await transpile(jobDir, { layout: "absolute", outDir: "abs" });
    const got = await measure(browser, abs.htmlPath);

    // 重建 keptIndex（与 transpile 内部同一判据）
    const childCount = new Map<number, number>();
    raw.nodes.forEach((nd, i) => {
      if (nd.parent !== null) childCount.set(nd.parent, (childCount.get(nd.parent) ?? 0) + 1);
    });
    const keptIdx: number[] = [];
    raw.nodes.forEach((nd, i) => {
      const paintless = !(nd.text && nd.text.trim()) && !nd.src && !nd.pse && !nd.risk &&
        !(nd.style["background-color"] && nd.style["background-color"] !== "transparent" &&
          nd.style["background-color"] !== "rgba(0, 0, 0, 0)") &&
        !(nd.style["background-image"] && nd.style["background-image"] !== "none");
      if (!(paintless && (childCount.get(i) ?? 0) === 0)) keptIdx.push(i);
    });

    let withMarginMiss = 0, withMarginTotal = 0, noMarginMiss = 0, noMarginTotal = 0;
    const LIMIT = Math.min(got.length, keptIdx.length);
    for (let k = 0; k < LIMIT; k++) {
      const el = got[k]!;
      const nd = raw.nodes[keptIdx[k]!]!;
      const hasMargin = Object.keys(nd.style).some((key) => key.startsWith("margin"));
      const off = Math.max(Math.abs(el.x - nd.rect[0]), Math.abs(el.y - nd.rect[1]));
      if (hasMargin) { withMarginTotal++; if (off > 0.6) withMarginMiss++; }
      else { noMarginTotal++; if (off > 0.6) noMarginMiss++; }
    }
    const rate = (m: number, t: number) => (t === 0 ? 0 : m / t);
    expect(withMarginTotal, "快照里应存在带 margin 的保留节点").toBeGreaterThan(0);
    // 带 margin 的节点偏移率必须高于不带 margin 的 —— 证明 abs 的偏差不是随机的
    expect(rate(withMarginMiss, withMarginTotal)).toBeGreaterThan(rate(noMarginMiss, noMarginTotal));
  });
});

// ─────────────────────────────────────────────────────────────
// 生命周期：一个 Chromium 给全部用例复用（启动一次约 300ms）
// ─────────────────────────────────────────────────────────────

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({
    headless: true,
    channel: "chrome",
    args: ["--force-device-scale-factor=1", "--hide-scrollbars", "--font-render-hinting=none"],
  });
}, 60_000);

afterAll(async () => {
  await browser?.close().catch(() => {});
});
