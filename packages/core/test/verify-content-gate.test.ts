import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { verifyJob } from "../src/verify/verify";
import type { CaptureResult, KageNode } from "../src/ir/schema";

/**
 * 内容完整性门禁的渲染侧校准（第 104 轮）。
 *
 * 覆盖三个只有真浏览器才能验证的口径：
 * 1. 被不透明层盖住的文字不算可见（innerText 仍包含 → 旧版漏报）；透明覆盖层不算遮挡；
 * 2. 直译器落地成 `<span data-pseudo>` 的伪元素必须计入已渲染伪元素（旧版误报缺失）；
 * 3. 可见但没有任何图形子节点的 `<svg>` 必须报「SVG 空壳」。
 */
let root = "";

function whitePng(width: number, height: number): Buffer {
  const p = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    p.data[i * 4] = 255;
    p.data[i * 4 + 1] = 255;
    p.data[i * 4 + 2] = 255;
    p.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(p);
}

function mkCapture(nodes: unknown[]): CaptureResult {
  return {
    irVersion: "0.1",
    kind: "capture",
    meta: {
      url: "https://demo.com/", finalUrl: "https://demo.com/", title: "t", charset: "UTF-8",
      ua: "test", dpr: 1, viewport: { width: 400, height: 300 }, scrollHeight: 300, scrollWidth: 400,
      fontsReady: true, capturedAt: "2026-01-01T00:00:00.000Z", timings: {},
    },
    nodes: nodes as KageNode[],
    assets: [],
    shots: {},
    risks: [],
    stats: { nodeCount: nodes.length, hiddenCount: 0, inlineAssetCount: 0 },
  };
}

async function makeJob(name: string, html: string, nodes: unknown[]): Promise<string> {
  const dir = path.join(root, name);
  await mkdir(path.join(dir, "shots"), { recursive: true });
  await mkdir(path.join(dir, "out"), { recursive: true });
  await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture(nodes)));
  await writeFile(path.join(dir, "out", "index.html"), html);
  await writeFile(path.join(dir, "shots", "1440.png"), whitePng(400, 300));
  return dir;
}

let seq = 0;
const n = (tag: string, text: string, extra: Record<string, unknown> = {}) =>
  ({ id: `n${++seq}`, parent: null, depth: 1, tag, text, rect: [0, 0, 40, 20], style: {}, ...extra });

describe("verifyJob · 内容门禁渲染侧（第104轮校准）", () => {
  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "verify-gate-v2-"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("被不透明层盖住的文字判缺失；透明覆盖不算遮挡；data-pseudo 落地节点计入伪元素", async () => {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;min-height:300px;background:#fff;font:14px sans-serif}</style></head><body>
      <div style="position:relative;width:360px">
        <div style="height:20px">可见正文</div>
        <div style="height:20px">被遮挡文字</div>
        <div style="height:20px"><span data-pseudo="before" style="display:inline-block;width:10px;height:10px">★</span>图标项</div>
        <div style="position:absolute;left:0;top:20px;width:360px;height:20px;background:#fff;z-index:5"></div>
        <div style="position:absolute;left:0;top:60px;width:360px;height:20px;z-index:6"></div>
      </div>
    </body></html>`;
    const dir = await makeJob("occlusion-pseudo", html, [
      n("div", "可见正文", { rect: [0, 0, 100, 20] }),
      n("div", "被遮挡文字", { rect: [0, 20, 100, 20] }),
      n("span", "图标项", { rect: [0, 60, 100, 20] }),
      n("span", "", { rect: [0, 60, 10, 10], pse: { before: { content: '"★"', style: {} } } }),
    ]);
    const r = await verifyJob(dir, { channel: "chrome" }).catch((e: Error) => {
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });
    if (r === null) return;
    const g = r.report.contentGate!;
    expect(g.version).toBe(2);
    expect(g.pass).toBe(false);
    expect(g.text.missing).toBe(1);
    expect(g.text.missingExamples).toEqual(["被遮挡文字"]);
    expect(g.pseudo).toMatchObject({ expected: 1, rendered: 1, missing: 0 });
    expect(g.failures).toEqual([expect.stringContaining("文字缺失 1/3 段")]);
  });

  it("原生 CSS ::before/::after 也计入已渲染伪元素", async () => {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;min-height:300px;background:#fff}
      .b::before{content:"●";display:inline-block;width:8px;height:8px}</style></head><body>
      <div class="b">正文带原生伪元素</div></body></html>`;
    const dir = await makeJob("native-pseudo", html, [
      n("div", "", { pse: { before: { content: '"●"', style: {} } } }),
      n("div", "正文带原生伪元素"),
    ]);
    const r = await verifyJob(dir, { channel: "chrome" }).catch((e: Error) => {
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });
    if (r === null) return;
    const g = r.report.contentGate!;
    expect(g.pseudo).toMatchObject({ expected: 1, rendered: 1, missing: 0 });
    expect(g.text.missing).toBe(0);
    expect(g.pass).toBe(true);
  });

  it("子目录路由的入口 HTML 按相对 outDir 路径检查资源（第105轮）", async () => {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;min-height:300px;background:#fff;font:14px sans-serif}</style></head><body>
      <div>子目录正文</div><img src="../assets/logo.png" alt="" style="width:10px;height:10px">
    </body></html>`;
    const dir = await makeJob("nested-route", html, [n("div", "子目录正文", { rect: [0, 0, 120, 20] })]);
    await mkdir(path.join(dir, "out", "zh-CN"), { recursive: true });
    await mkdir(path.join(dir, "out", "assets"), { recursive: true });
    await rm(path.join(dir, "out", "index.html"), { force: true });
    await writeFile(path.join(dir, "out", "zh-CN", "index.html"), html);
    await writeFile(path.join(dir, "out", "kage.manifest.json"), JSON.stringify({ route: "/zh-CN/", file: "zh-CN/index.html", css: null, assetsDir: "assets" }));
    await writeFile(path.join(dir, "out", "assets", "logo.png"), Buffer.from("x"));
    const r = await verifyJob(dir, { channel: "chrome" }).catch((e: Error) => {
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });
    if (r === null) return;
    expect(r.report.contentGate?.asset.missing).toBe(0);
    expect(r.report.issues.asset).toBe(0);
    expect(r.report.contentGate?.pass).toBe(true);
  });

  it("可见空壳 SVG 判失败，带图形子节点的 SVG 不算空壳", async () => {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;min-height:300px;background:#fff}</style></head><body>
      <svg viewBox="0 0 10 10" style="width:20px;height:20px;display:block"></svg>
      <svg viewBox="0 0 10 10" style="width:20px;height:20px;display:block"><path d="M0 0h8v8z" fill="#000"/></svg>
    </body></html>`;
    const dir = await makeJob("empty-svg", html, [n("svg", "", { viewBox: "0 0 10 10" }), n("svg", "", { viewBox: "0 0 10 10" })]);
    const r = await verifyJob(dir, { channel: "chrome" }).catch((e: Error) => {
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });
    if (r === null) return;
    const g = r.report.contentGate!;
    expect(g.svg).toMatchObject({ expected: 2, rendered: 2, missing: 0, empty: 1 });
    expect(g.pass).toBe(false);
    expect(g.failures.some((f) => f.includes("SVG 空壳") && f.includes("1 个"))).toBe(true);
  });
});