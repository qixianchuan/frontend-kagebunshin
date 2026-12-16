import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { transpile } from "../src/codegen/transpile";
import { isPaintless } from "../src/codegen/prune";
import type { CaptureResult, KageNode } from "../src/ir/schema";

/**
 * 第 106 轮：SVG 图形原语（rect/circle/ellipse/line/polygon/use/defs/gradient/stop）
 * 采集 → IR → 直译整条链路的结构测试。
 */
let root = "";

function mkCapture(nodes: unknown[], finalUrl = "https://demo.com/"): CaptureResult {
  return {
    irVersion: "0.1",
    kind: "capture",
    meta: {
      url: finalUrl,
      finalUrl,
      title: "svg",
      charset: "UTF-8",
      ua: "test",
      dpr: 1,
      viewport: { width: 400, height: 300 },
      scrollHeight: 300,
      scrollWidth: 400,
      fontsReady: true,
      capturedAt: "2026-01-01T00:00:00.000Z",
      timings: {},
    },
    nodes: nodes as KageNode[],
    assets: [],
    shots: {},
    risks: [],
    stats: { nodeCount: nodes.length, hiddenCount: 0, inlineAssetCount: 0 },
  };
}

describe("SVG 图形原语直译（第 106 轮）", () => {
  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "svg-primitives-"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("rect/circle/polygon/use/defs/gradient/stop 输出真标签并保持嵌套，几何属性不丢", async () => {
    const dir = path.join(root, "job1");
    const nodes: unknown[] = [
      { id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 400, 300], style: {} },
      { id: "n1", parent: 0, depth: 1, tag: "svg", rect: [10, 10, 120, 60], style: {}, viewBox: "0 0 120 60" },
      { id: "n2", parent: 1, depth: 2, tag: "defs", rect: [0, 0, 0, 0], style: {} },
      {
        id: "n3",
        parent: 2,
        depth: 3,
        tag: "lineargradient",
        rect: [0, 0, 0, 0],
        style: {},
        svgAttrs: { id: "g1", x1: "0", x2: "1" },
      },
      {
        id: "n4",
        parent: 3,
        depth: 4,
        tag: "stop",
        rect: [0, 0, 0, 0],
        style: {},
        svgAttrs: { offset: "0", "stop-color": "rgb(255, 0, 0)" },
      },
      {
        id: "n5",
        parent: 3,
        depth: 4,
        tag: "stop",
        rect: [0, 0, 0, 0],
        style: {},
        svgAttrs: { offset: "1", "stop-color": "rgb(0, 0, 255)" },
      },
      { id: "n6", parent: 1, depth: 2, tag: "g", rect: [0, 0, 120, 60], style: {}, svgAttrs: { transform: "translate(4 5)" } },
      {
        id: "n7",
        parent: 6,
        depth: 3,
        tag: "rect",
        rect: [14, 15, 20, 10],
        style: { width: "100px", height: "50px" },
        svgAttrs: { x: "2", y: "3", width: "20", height: "10", rx: "2" },
        svgFill: 'url("#g1")',
      },
      {
        id: "n8",
        parent: 6,
        depth: 3,
        tag: "circle",
        rect: [44, 17, 16, 16],
        style: {},
        svgAttrs: { cx: "50", cy: "20", r: "8" },
        svgFill: "rgb(1, 2, 3)",
      },
      {
        id: "n9",
        parent: 6,
        depth: 3,
        tag: "polygon",
        rect: [60, 10, 20, 20],
        style: {},
        svgAttrs: { points: "70,10 90,10 80,30" },
      },
      {
        id: "n10",
        parent: 6,
        depth: 3,
        tag: "use",
        rect: [0, 0, 10, 10],
        style: {},
        svgAttrs: { href: "#shape", x: "5" },
      },
    ];
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture(nodes)));
    const built = await transpile(dir);
    const html = await readFile(built.htmlPath, "utf8");
    expect(html).toMatch(/<defs[^>]*>[\s\S]*<linearGradient[^>]*id="g1"[^>]*>[\s\S]*<stop[^>]*offset="0"[^>]*stop-color="rgb\(255, 0, 0\)"[^>]*><\/stop>/);
    expect(html).toMatch(/<rect[^>]*x="2"[^>]*y="3"[^>]*width="20"[^>]*height="10"[^>]*rx="2"[^>]*fill="url\(&quot;#g1&quot;\)"/);
    expect(html).toMatch(/<circle[^>]*cx="50"[^>]*cy="20"[^>]*r="8"[^>]*fill="rgb\(1, 2, 3\)"/);
    expect(html).toMatch(/<polygon[^>]*points="70,10 90,10 80,30"/);
    expect(html).toMatch(/<use[^>]*href="#shape"[^>]*x="5"/);
    expect(html).toMatch(/<g[^>]*transform="translate\(4 5\)"/);
    // 非 <svg> 的 SVG 图形不能带 HTML 盒模型 class（width/height 的 CSS 会覆盖 SVG 几何属性）
    expect(html).not.toMatch(/<rect[^>]*class=/);
    expect(html).not.toMatch(/<circle[^>]*class=/);
    expect(html).not.toMatch(/<stop[^>]*class=/);
  });

  it("读侧白名单过滤恶意/不支持属性（onclick / javascript href / 外链 use）", async () => {
    const dir = path.join(root, "job2");
    const nodes: unknown[] = [
      { id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 400, 300], style: {} },
      { id: "n1", parent: 0, depth: 1, tag: "svg", rect: [10, 10, 120, 60], style: {}, viewBox: "0 0 120 60" },
      {
        id: "n2",
        parent: 1,
        depth: 2,
        tag: "use",
        rect: [0, 0, 10, 10],
        style: {},
        svgAttrs: {
          href: "javascript:alert(1)",
          onclick: "alert(1)",
          "clip-path": "url(javascript:alert(1))",
          x: '5" onload="alert(1)',
        },
      },
      {
        id: "n3",
        parent: 1,
        depth: 2,
        tag: "rect",
        rect: [0, 0, 10, 10],
        style: {},
        svgAttrs: { width: "10", height: "10", onclick: "alert(1)" },
      },
    ];
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture(nodes)));
    const built = await transpile(dir);
    const html = await readFile(built.htmlPath, "utf8");
    expect(html).not.toMatch(/onclick/i);
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onload=");
    // use 没有安全本地 href → 退化成 div，不输出外链/脚本协议
    expect(html).not.toMatch(/<use[^>]*href=/);
  });

  it("剪枝：带 svgAttrs 的 SVG 图形/定义元素不被当作空壳剪掉", () => {
    expect(isPaintless({ id: "n1", parent: null, depth: 1, tag: "rect", rect: [0, 0, 10, 10], style: {}, svgAttrs: { width: "10", height: "10" } })).toBe(false);
    expect(isPaintless({ id: "n2", parent: null, depth: 1, tag: "stop", rect: [0, 0, 0, 0], style: {}, svgAttrs: { offset: "0", "stop-color": "red" } })).toBe(false);
    expect(isPaintless({ id: "n3", parent: null, depth: 1, tag: "rect", rect: [0, 0, 0, 0], style: {} })).toBe(true);
  });

  it("子目录路由产物重跑 build 时备份到 .prev 的对应子目录（第 106 轮顺带修复）", async () => {
    const dir = path.join(root, "job-sub");
    const nodes: unknown[] = [{ id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 400, 300], style: {} }];
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture(nodes, "https://demo.com/zh-CN/")));
    const first = await transpile(dir);
    expect(first.fileName).toBe("zh-CN/index.html");
    // 手改产物 → 重跑 → 旧版应被备份到 .prev/out/zh-CN/index.html
    const marked = (await readFile(first.htmlPath, "utf8")) + "\n<!-- manual -->";
    await writeFile(first.htmlPath, marked, "utf8");
    const second = await transpile(dir);
    expect(second.alerts.some((a) => a.code === "output-overwritten")).toBe(true);
    const backup = path.join(dir, ".prev", "out", "zh-CN", "index.html");
    expect(await readFile(backup, "utf8")).toContain("<!-- manual -->");
  });
});