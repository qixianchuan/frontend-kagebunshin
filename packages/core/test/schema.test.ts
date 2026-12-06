import { describe, expect, it } from "vitest";
import { CaptureResultSchema, NodeSchema, loadCapture } from "../src/ir/schema";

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
describe("IR 0.2 · flow 字段与版本迁移", () => {
  /** 造一份最小合法 capture 的 JSON 字符串 */
  const makeCaptureJson = (irVersion: string, nodes: unknown[]) =>
    JSON.stringify({
      irVersion,
      kind: "capture",
      meta: baseMeta,
      nodes,
      assets: [],
      shots: {},
      risks: [],
      stats: { nodeCount: nodes.length, hiddenCount: 0, inlineAssetCount: 0 },
    });

  const node = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    parent: null,
    depth: 0,
    tag: "p",
    rect: [0, 0, 100, 20],
    style: {},
    ...extra,
  });

  it("0.1 旧快照可读（flow 全缺 = 不是 flow 容器，纯透传）", () => {
    const json = makeCaptureJson("0.1", [node("n0")]);
    const cap = loadCapture(json);
    expect(cap.irVersion).toBe("0.1");
    expect(cap.nodes[0]!.flow).toBeUndefined();
  });

  it("0.2 带 flow 的节点合法（runs 文本段 + 行内引用 + lines）", () => {
    const json = makeCaptureJson("0.2", [
      node("n0", {
        flow: {
          runs: [
            { k: "t", s: "前面的文字 " },
            { k: "n", id: "n1" },
            { k: "t", s: "后面的文字" },
          ],
          lines: [[[0, 0, 100, 20]]],  // 每个 k:t 段一组行盒
        },
      }),
      node("n1", { tag: "code" }),
    ]);
    const cap = loadCapture(json);
    expect(cap.nodes[0]!.flow?.runs).toHaveLength(3);
    expect(cap.nodes[0]!.flow?.lines).toHaveLength(1);
  });

  it("0.2 无 flow 字段的节点也合法（绝大多数节点都不是 flow 容器）", () => {
    const cap = loadCapture(makeCaptureJson("0.2", [node("n0")]));
    expect(cap.nodes[0]!.flow).toBeUndefined();
  });

  it("flow.runs 引用不存在的 id —— schema 本身允许（引用完整性由 planFlow/校验层管）", () => {
    // 说明：schema 只保证「id 是字符串」，跨节点的引用完整性属于语义约束，
    // 由 T2 的 planFlow 与 T4 对账负责。此处钉住 schema 的职责边界。
    const json = makeCaptureJson("0.2", [
      node("n0", { flow: { runs: [{ k: "n", id: "ghost" }] } }),
    ]);
    expect(() => loadCapture(json)).not.toThrow();
  });

  it("未知 irVersion（0.4）明确报错，不猜", () => {
    const json = makeCaptureJson("0.4", [node("n0")]);
    expect(() => loadCapture(json)).toThrow(/不在可读集合/);
  });

  it("缺 irVersion 明确报错", () => {
    const json = JSON.stringify({ kind: "capture", meta: baseMeta, nodes: [], assets: [], shots: {}, risks: [], stats: { nodeCount: 0, hiddenCount: 0, inlineAssetCount: 0 } });
    expect(() => loadCapture(json)).toThrow(/缺少 irVersion/);
  });

  it("flow.runs 的 k 只接受 't' 与 'n'", () => {
    const json = makeCaptureJson("0.2", [
      node("n0", { flow: { runs: [{ k: "x", s: "非法" }] } }),
    ]);
    expect(() => loadCapture(json)).toThrow(/不符合 IR 0.2 schema/);
  });

  it("文本段 s 上限 600（防单段撑爆体积）", () => {
    const json = makeCaptureJson("0.2", [
      node("n0", { flow: { runs: [{ k: "t", s: "x".repeat(601) }] } }),
    ]);
    expect(() => loadCapture(json)).toThrow(/不符合 IR 0.2 schema/);
  });
});
