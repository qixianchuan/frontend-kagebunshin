import { describe, expect, it } from "vitest";
import { assessFeasibility } from "../src/verify/feasibility";
import type { CaptureResult, KageNode } from "../src/ir/schema";

/**
 * 可做性预判（R52）。源自外部方法论 recon-and-rating §1「动手前证否架构假设」。
 * 判据全部用采集数据（canvas/iframe 面积占比、节点数、文字量、HTTP 状态），不猜 URL。
 */
function cap(over: {
  nodes?: Partial<KageNode>[];
  httpStatus?: number;
  scrollHeight?: number;
  viewport?: { width: number; height: number };
}): CaptureResult {
  const vp = over.viewport ?? { width: 1440, height: 900 };
  const nodes = (over.nodes ?? []).map((n, i) => ({
    id: `n${i}`, parent: null, depth: 0, tag: "div", rect: [0, 0, 10, 10], style: {}, ...n,
  })) as KageNode[];
  return {
    irVersion: "0.2", kind: "capture",
    meta: {
      url: "https://x.test", finalUrl: "https://x.test", title: "t", charset: "UTF-8", ua: "t", dpr: 1,
      viewport: vp, scrollHeight: over.scrollHeight ?? vp.height, scrollWidth: vp.width,
      fontsReady: true, capturedAt: "2026-01-01T00:00:00Z", timings: {},
      ...(over.httpStatus === undefined ? {} : { httpStatus: over.httpStatus }),
    },
    nodes, assets: [], shots: {}, risks: [],
    stats: { nodeCount: nodes.length, hiddenCount: 0, inlineAssetCount: 0 },
  } as unknown as CaptureResult;
}
const normal = (n: number, text = "这是一段文字") =>
  Array.from({ length: n }, () => ({ tag: "p", text, rect: [0, 0, 100, 20] }));

describe("assessFeasibility", () => {
  it("正常文档站 → good", () => {
    const r = assessFeasibility(cap({ nodes: normal(60) }));
    expect(r.verdict).toBe("good");
    expect(r.score).toBeGreaterThan(80);
    expect(r.advice.join()).toContain("适合克隆");
  });

  it("HTTP 400+ → poor（错误页，优先级最高）", () => {
    const r = assessFeasibility(cap({ nodes: normal(60), httpStatus: 404 }));
    expect(r.verdict).toBe("poor");
    expect(r.score).toBe(0);
    expect(r.reasons.join()).toContain("HTTP 404");
  });

  it("canvas 面积 > 50% → poor（半个画面采不到）", () => {
    // 视口 1440x900，页面 900 高；一个 1440x900 的 canvas = 100%
    const r = assessFeasibility(cap({ nodes: [{ tag: "canvas", rect: [0, 0, 1440, 900] }] }));
    expect(r.verdict).toBe("poor");
    expect(r.reasons.join()).toContain("Canvas/iframe");
  });

  it("canvas 面积 20%~50% → caution", () => {
    // 1440x900 页面里 1440x300 的 canvas ≈ 33%
    const r = assessFeasibility(cap({ nodes: [...normal(40), { tag: "canvas", rect: [0, 0, 1440, 300] }] }));
    expect(r.verdict).toBe("caution");
  });

  it("长页顶部小 canvas 不应被误判（分母用文档高，不是视口高）", () => {
    // 页面高 8000，canvas 只有 300x100 → 总面积占比 0.26%，单块占视口 2.3%，都不该降级
    const r = assessFeasibility(
      cap({ nodes: [...normal(60), { tag: "canvas", rect: [0, 0, 300, 100] }], scrollHeight: 8000 }),
    );
    expect(r.verdict).toBe("good");
  });

  it("长页顶部一个占满视口的 canvas → caution（单块视觉影响大，即使总面积占比低）", () => {
    // 8000px 长页里 1440x900 canvas：总面积 11%，但单块占满视口 → 用户第一眼就是它
    const r = assessFeasibility(
      cap({ nodes: [...normal(60), { tag: "canvas", rect: [0, 0, 1440, 900] }], scrollHeight: 8000 }),
    );
    expect(r.verdict).toBe("caution");
  });

  it("节点极稀但页面很高 → caution（JS 运行时生成）", () => {
    const r = assessFeasibility(cap({ nodes: normal(5), scrollHeight: 5000 }));
    expect(r.verdict).toBe("caution");
    expect(r.reasons.join()).toContain("JS 运行时");
  });

  it("零文字且节点少 → caution（纯图形站）", () => {
    const r = assessFeasibility(
      cap({ nodes: Array.from({ length: 10 }, () => ({ tag: "div", rect: [0, 0, 10, 10] })) }),
    );
    expect(r.verdict).toBe("caution");
    expect(r.reasons.join()).toContain("0 个文字");
  });

  it("空 capture 不崩", () => {
    const r = assessFeasibility(cap({ nodes: [] }));
    expect(["good", "caution", "poor"]).toContain(r.verdict);
    expect(r.score).toBeGreaterThanOrEqual(0);
    expect(r.score).toBeLessThanOrEqual(100);
  });
});

describe("assessFeasibility · 单块视觉影响（R52 校准）", () => {
  it("页头 1440x48 广告 iframe：总面积小但占视口 5%，不该被判 caution", () => {
    // 视口 1440x900；页面 3066 高。iframe 1440x48 → 总面积 1.6%，单块占视口 5.3%
    const r = assessFeasibility(
      cap({ nodes: [...normal(60), { tag: "iframe", rect: [0, 0, 1440, 48] }], scrollHeight: 3066 }),
    );
    expect(r.verdict).toBe("good");
  });

  it("1440x900 的 iframe 占满整页 → poor（整页都采不到）", () => {
    const r = assessFeasibility(cap({ nodes: [{ tag: "iframe", rect: [0, 0, 1440, 900] }] }));
    expect(r.verdict).toBe("poor");
  });

  it("1440x400 的 iframe（占视口 44%，总面积 44%）→ caution", () => {
    const r = assessFeasibility(cap({ nodes: [...normal(60), { tag: "iframe", rect: [0, 0, 1440, 400] }] }));
    expect(r.verdict).toBe("caution");
    expect(r.reasons.join()).toContain("Canvas/iframe");
  });

  it("短页 + 有文字的极简页（example.com 型）不该因为节点少被判 caution", () => {
    const r = assessFeasibility(cap({ nodes: normal(13, "Example Domain"), scrollHeight: 900 }));
    expect(r.verdict).toBe("good");
  });
});
