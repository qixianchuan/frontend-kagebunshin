import { describe, expect, it } from "vitest";
import { loadCapture } from "../src/ir/schema";

/**
 * parent 环检测（R46）。
 * 实测缺陷：手改 IR 造成 parent 自环时，transpile 真实递归爆栈
 *   RangeError: Maximum call stack size exceeded —— 报错看不出是数据有环。
 * 在读入口一次性拦住，给可行动的错误。
 */
const mk = (nodes: unknown[]) =>
  JSON.stringify({
    irVersion: "0.1",
    kind: "capture",
    meta: {
      url: "https://x", finalUrl: "https://x", title: "t", charset: "UTF-8", ua: "t", dpr: 1,
      viewport: { width: 100, height: 100 }, scrollHeight: 100, scrollWidth: 100,
      fontsReady: true, capturedAt: "2026-01-01T00:00:00Z", timings: {},
    },
    nodes, assets: [], shots: {}, risks: [],
    stats: { nodeCount: nodes.length, hiddenCount: 0, inlineAssetCount: 0 },
  });
const n = (id: string, parent: number | null) => ({ id, parent, depth: 0, tag: "div", rect: [0, 0, 1, 1], style: {} });

describe("loadCapture · parent 环检测（R46）", () => {
  it("自环 → 报错且指出节点", () => {
    expect(() => loadCapture(mk([n("a", 0)]), "self.json")).toThrow(/存在环.*0 → 0/);
  });

  it("两节点互指 → 报错", () => {
    expect(() => loadCapture(mk([n("a", 1), n("b", 0)]), "pair.json")).toThrow(/存在环/);
  });

  it("更长环（3 个节点）→ 报错", () => {
    expect(() => loadCapture(mk([n("a", 2), n("b", 0), n("c", 1)]), "tri.json")).toThrow(/存在环/);
  });

  it("正常树与多根森林 → 通过", () => {
    const r = loadCapture(mk([n("a", null), n("b", 0), n("c", 1), n("d", null)]), "ok.json");
    expect(r.nodes.length).toBe(4);
  });

  it("parent 指向越界下标 → 视为无父（不误报环）", () => {
    const r = loadCapture(mk([n("a", 99)]), "oob.json");
    expect(r.nodes.length).toBe(1);
  });
});
