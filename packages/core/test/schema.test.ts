import { describe, expect, it } from "vitest";
import { CaptureResultSchema, NodeSchema } from "../src/ir/schema";

const baseMeta = {
  url: "https://a.com",
  finalUrl: "https://a.com",
  title: "t",
  charset: "UTF-8",
  ua: "u",
  dpr: 1,
  viewport: { width: 1440, height: 900 },
  scrollHeight: 100,
  scrollWidth: 1440,
  fontsReady: true,
  capturedAt: "2026-01-01T00:00:00.000Z",
  timings: {},
};

describe("IR schema 校验", () => {
  it("最小合法节点通过", () => {
    const r = NodeSchema.safeParse({
      id: "n0",
      parent: null,
      depth: 0,
      tag: "div",
      rect: [0, 0, 10, 10],
      style: {},
    });
    expect(r.success).toBe(true);
  });

  it("rect 必须 4 个数字", () => {
    const bad = NodeSchema.safeParse({ id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0], style: {} });
    expect(bad.success).toBe(false);
  });

  it("parent 允许为 null（根节点），不允许为字符串", () => {
    const ok = NodeSchema.safeParse({ id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 1, 1], style: {} });
    expect(ok.success).toBe(true);
    const bad = NodeSchema.safeParse({ id: "n0", parent: "0", depth: 0, tag: "div", rect: [0, 0, 1, 1], style: {} });
    expect(bad.success).toBe(false);
  });

  it("risk 只接受已知类型", () => {
    const ok = NodeSchema.safeParse({
      id: "n0", parent: null, depth: 0, tag: "canvas", rect: [0, 0, 1, 1], style: {}, risk: "canvas",
    });
    expect(ok.success).toBe(true);
    const bad = NodeSchema.safeParse({
      id: "n0", parent: null, depth: 0, tag: "div", rect: [0, 0, 1, 1], style: {}, risk: "flash",
    });
    expect(bad.success).toBe(false);
  });

  it("空节点数组也合法（空白页）", () => {
    const r = CaptureResultSchema.safeParse({
      irVersion: "0.1",
      kind: "capture",
      meta: baseMeta,
      nodes: [],
      assets: [],
      shots: {},
      risks: [],
      stats: { nodeCount: 0, hiddenCount: 0, inlineAssetCount: 0 },
    });
    expect(r.success).toBe(true);
  });

  it("irVersion 不匹配时拒绝（契约保护）", () => {
    const r = CaptureResultSchema.safeParse({
      irVersion: "9.9",
      kind: "capture",
      meta: baseMeta,
      nodes: [],
      assets: [],
      shots: {},
      risks: [],
      stats: { nodeCount: 0, hiddenCount: 0, inlineAssetCount: 0 },
    });
    expect(r.success).toBe(false);
  });

  it("素材 status 只接受 ok/fail/skipped", () => {
    const asset = (status: string) => ({
      id: "a1", url: "https://a.com/x.png", kind: "image" as const, status: status as "ok",
    });
    const wrap = (a: object) =>
      CaptureResultSchema.safeParse({
        irVersion: "0.1",
        kind: "capture",
        meta: baseMeta,
        nodes: [],
        assets: [a],
        shots: {},
        risks: [],
        stats: { nodeCount: 0, hiddenCount: 0, inlineAssetCount: 0 },
      });
    expect(wrap(asset("ok")).success).toBe(true);
    expect(wrap(asset("skipped")).success).toBe(true);
    expect(wrap(asset("done")).success).toBe(false);
  });
});