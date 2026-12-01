import { describe, expect, it } from "vitest";
import { REGION_WEIGHTS, nodesInRegion, planRegions } from "../src/verify/regions";
import type { KageNode } from "../src/ir/schema";

function n(
  id: string,
  tag: string,
  rect: [number, number, number, number],
  extra: Partial<KageNode> = {},
): KageNode {
  return { id, parent: null, depth: 0, tag, rect, style: {}, ...extra } as KageNode;
}

describe("planRegions · 页头判定", () => {
  it("满宽 header 被识别为页头", () => {
    const nodes = [n("h", "header", [0, 0, 1440, 60])];
    const r = planRegions(nodes, 1440, 3000, 900);
    const header = r.find((x) => x.kind === "header");
    expect(header).toBeDefined();
    expect(header!.rect.h).toBe(60);
  });

  it("侧边栏 nav 不能被当成页头（实测 vuejs 的 2011px 侧栏）", () => {
    // 这是真 bug：只按 y 判定会把 x=32、宽 239、高 2011 的侧边栏算进页头
    const nodes = [
      n("real", "header", [0, 48, 1440, 55]),
      n("sidebar", "nav", [32, 48, 239, 2011]),
    ];
    const r = planRegions(nodes, 1440, 5000, 900);
    const header = r.find((x) => x.kind === "header");
    // 必须是 48+55=103，而不是 48+2011=2059
    expect(header!.rect.h).toBe(103);
  });

  it("高于一个视口的 header 不算页头", () => {
    const nodes = [n("h", "header", [0, 0, 1440, 2000])];
    const r = planRegions(nodes, 1440, 3000, 900);
    expect(r.find((x) => x.kind === "header")).toBeUndefined();
  });

  it("窄而不高的 nav 不算页头（专测满宽约束，与高度约束独立）", () => {
    // 关键：这条用例只让「满宽」这条规则起作用。
    // 侧栏宽 239/1440 = 16.6% < 60%，但高度 400 ≤ 视口 900（能通过高度检查）。
    // 若去掉满宽约束，它就会被算进页头 —— 这条断言会变红。
    // 真实页头宽 1440，必须只剩它。
    const nodes = [
      n("real", "header", [0, 0, 1440, 60]),
      n("narrow", "nav", [0, 60, 239, 400]),
    ];
    const r = planRegions(nodes, 1440, 3000, 900);
    const header = r.find((x) => x.kind === "header");
    expect(header!.rect.h).toBe(60);
  });

  it("role=banner 与 role=contentinfo 也能识别", () => {
    const nodes = [
      n("h", "div", [0, 0, 1440, 60], { role: "banner" }),
      n("f", "div", [0, 2900, 1440, 100], { role: "contentinfo" }),
    ];
    const r = planRegions(nodes, 1440, 3000, 900);
    expect(r.find((x) => x.kind === "header")).toBeDefined();
    expect(r.find((x) => x.kind === "footer")).toBeDefined();
  });
});

describe("planRegions · 权重带", () => {
  it("首屏权重 1.0 / 次屏 0.6 / 折叠 0.3", () => {
    const nodes = [n("h", "header", [0, 0, 1440, 100])];
    const r = planRegions(nodes, 1440, 5000, 900);
    const bands = r.filter((x) => x.kind === "band");
    expect(bands[0]!.weight).toBe(REGION_WEIGHTS.above);
    expect(bands[1]!.weight).toBe(REGION_WEIGHTS.middle);
    expect(bands[2]!.weight).toBe(REGION_WEIGHTS.far);
  });

  it("区域之间不重叠且覆盖到页尾", () => {
    const nodes = [
      n("h", "header", [0, 0, 1440, 60]),
      n("f", "footer", [0, 2800, 1440, 200]),
    ];
    const r = planRegions(nodes, 1440, 3000, 900).sort((a, b) => a.rect.y - b.rect.y);
    for (let i = 1; i < r.length; i++) {
      const prevBottom = r[i - 1]!.rect.y + r[i - 1]!.rect.h;
      expect(r[i]!.rect.y).toBeCloseTo(prevBottom, 0);
    }
    const last = r[r.length - 1]!;
    expect(last.rect.y + last.rect.h).toBe(3000);
  });

  it("页面很矮时不出空带", () => {
    const nodes: KageNode[] = [];
    const r = planRegions(nodes, 1440, 300, 900);
    expect(r.every((x) => x.rect.h > 0)).toBe(true);
  });

  it("高度为 0 时兜底为整页", () => {
    // 只有 imgH=0 才会一个带都切不出来；普通矮页面仍会切出「首屏」带
    const r = planRegions([], 1440, 0, 900);
    expect(r).toHaveLength(1);
    expect(r[0]!.label).toBe("整页");
  });

  it("矮页面切出单个首屏带（不是兜底整页）", () => {
    const r = planRegions([], 1440, 100, 900);
    expect(r).toHaveLength(1);
    expect(r[0]!.label).toBe("首屏");
  });
});

describe("nodesInRegion", () => {
  it("只返回中心点在区域内的节点", () => {
    const nodes = [
      n("a", "div", [0, 0, 100, 100]), // 中心 (50,50)
      n("b", "div", [0, 1000, 100, 100]), // 中心 (50,1050)
    ];
    const region = { kind: "band" as const, label: "首屏", rect: { x: 0, y: 0, w: 1440, h: 900 }, weight: 1 };
    const got = nodesInRegion(nodes, region);
    expect(got.map((x) => x.id)).toEqual(["a"]);
  });

  it("横跨两个区域的大容器只归属中心点所在的那一个", () => {
    // 高 2000 的容器中心在 y=1000，应只落在包含 y=1000 的区域
    const nodes = [n("big", "div", [0, 0, 1440, 2000])];
    const above = { kind: "band" as const, label: "首屏", rect: { x: 0, y: 0, w: 1440, h: 900 }, weight: 1 };
    const mid = { kind: "band" as const, label: "次屏", rect: { x: 0, y: 900, w: 1440, h: 1800 }, weight: 0.6 };
    expect(nodesInRegion(nodes, above)).toHaveLength(0);
    expect(nodesInRegion(nodes, mid)).toHaveLength(1);
  });
});
