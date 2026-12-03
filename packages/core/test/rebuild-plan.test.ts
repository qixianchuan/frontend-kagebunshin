import { describe, expect, it } from "vitest";
import {
  semanticStem,
  findComponentGroups,
  extractSkeleton,
  collectLimitations,
  analyzeRebuildPlan,
  renderRebuildMarkdown,
} from "../src/plan/rebuild-plan";
import type { CaptureResult, KageNode } from "../src/ir/schema";

/**
 * 改造蓝图（R60）。
 * 核心价值：把「一堆等宽 div」整理成「AI 能读的组件清单」，
 * 且**如实列出做不到的部分**（不粉饰）。
 */

const node = (o: Partial<KageNode> & { rect: [number, number, number, number] }): KageNode =>
  ({ id: "n", parent: null, depth: 0, tag: "div", style: {}, ...o }) as KageNode;

describe("semanticStem · 类名词根提取（R60）", () => {
  it("BEM 部件归到组件词根（el-card__body → el-card）", () => {
    expect(semanticStem("el-card__body")).toBe("el-card");
    expect(semanticStem("el-card__footer")).toBe("el-card");
    expect(semanticStem("el-card is-hover-shadow")).toBe("el-card");
  });

  it("剥掉状态修饰（--active / _active）", () => {
    expect(semanticStem("el-card--active")).toBe("el-card");
    expect(semanticStem("btn_primary")).toBe("btn");
  });

  it("纯工具类全部跳过，返回空串", () => {
    expect(semanticStem("flex px-4 py-2 rounded-md md:flex")).toBe("");
    expect(semanticStem("is-active")).toBe("");
    expect(semanticStem("")).toBe("");
    expect(semanticStem(undefined)).toBe("");
  });

  it("工具类在前、语义类在后也能取到语义那个", () => {
    expect(semanticStem("text-center py-6 text-xs footer-main-link")).toBe("footer-main-link");
  });
});

describe("findComponentGroups · 重复组件识别（R60）", () => {
  it("同词根 + 同尺寸档 → 置信度 1.0", () => {
    const nodes = [0, 1, 2].map((i) =>
      node({ id: `n${i}`, tag: "div", cls: "sponsor flex px-4", rect: [0, i * 120, 380, 105] }),
    );
    const g = findComponentGroups(nodes);
    expect(g).toHaveLength(1);
    expect(g[0]!.name).toBe("sponsor");
    expect(g[0]!.count).toBe(3);
    expect(g[0]!.confidence).toBe(1.0);
  });

  it("同词根但尺寸不同 → 0.6（同组件不同内容量）", () => {
    const nodes = [
      node({ id: "a", cls: "el-card", rect: [0, 0, 390, 430] }),
      node({ id: "b", cls: "el-card", rect: [0, 0, 390, 380] }),
      node({ id: "c", cls: "el-card", rect: [0, 0, 390, 200] }),
    ];
    const g = findComponentGroups(nodes);
    expect(g[0]!.confidence).toBe(0.6);
  });

  it("SVG 基元（path/rect/circle/g/use）不算组件 —— 实测曾是 Top1「path-group×83」", () => {
    for (const tag of ["path", "rect", "circle", "g", "use"]) {
      const nodes = Array.from({ length: 20 }, (_, i) => node({ id: `x${i}`, tag, rect: [0, 0, 10, 10] }));
      expect(findComponentGroups(nodes), `${tag} 不该被当成组件`).toHaveLength(0);
    }
    // 关键：即使**带原站类名**也不能算（SVG 基元永远不是组件）
    const withCls = Array.from({ length: 5 }, (_, i) =>
      node({ id: `y${i}`, tag: "path", cls: "icon-path", rect: [0, 0, 10, 10] }),
    );
    expect(findComponentGroups(withCls)).toHaveLength(0);
  });

  it("无类名的行内元素（p/a/span）不编 xxx-group", () => {
    const nodes = Array.from({ length: 10 }, (_, i) =>
      node({ id: `p${i}`, tag: "p", rect: [0, 0, 400, 40] }),
    );
    expect(findComponentGroups(nodes)).toHaveLength(0);
  });

  it("无类名的容器但尺寸档 >2 → 不收（避免宽高各异的 div 被归成一类）", () => {
    const nodes = Array.from({ length: 8 }, (_, i) =>
      node({ id: `d${i}`, tag: "div", rect: [0, 0, 100 + i * 50, 50 + i * 30] }),
    );
    expect(findComponentGroups(nodes)).toHaveLength(0);
  });

  it("只收 ≥3 个的组（2 个可能是「左栏+右栏」的巧合）", () => {
    const nodes = [
      node({ id: "a", cls: "panel", rect: [0, 0, 100, 100] }),
      node({ id: "b", cls: "panel", rect: [0, 0, 100, 100] }),
    ];
    expect(findComponentGroups(nodes)).toHaveLength(0);
  });
});

describe("extractSkeleton · 穿透单一包裹链（R60）", () => {
  it("body→包裹div→App 的纯容器链要穿透，取到真正的区块层", () => {
    // 复刻 element-plus 的真实形状
    const nodes: KageNode[] = [
      node({ id: "0", parent: null, depth: 0, tag: "body", rect: [0, 0, 1440, 2000] }),
      node({ id: "1", parent: 0, depth: 1, tag: "div", rect: [0, 0, 1440, 0] }),
      node({ id: "2", parent: 0, depth: 1, tag: "div", rect: [0, 0, 1440, 2000] }),
      node({ id: "3", parent: 2, depth: 2, tag: "div", cls: "App", rect: [0, 0, 1440, 2000] }),
      node({ id: "4", parent: 3, depth: 3, tag: "header", cls: "navbar", rect: [0, 0, 1440, 55] }),
      node({ id: "5", parent: 3, depth: 3, tag: "main", cls: "page-content", rect: [0, 55, 1440, 1945] }),
    ];
    const sk = extractSkeleton(nodes, 2000, 1440);
    const labels = sk.map((b) => b.label);
    expect(labels).toContain("navbar");
    expect(labels).toContain("page-content");
    // 关键：不能只有一个 body
    expect(sk.length).toBeGreaterThan(1);
    expect(labels).not.toEqual(["body"]);
  });

  it("visually-hidden / skip-link 不进骨架（实测混进过「skip-link 12px」）", () => {
    const nodes: KageNode[] = [
      node({ id: "0", parent: null, depth: 0, tag: "body", rect: [0, 0, 1440, 900] }),
      node({ id: "1", parent: 0, depth: 1, tag: "a", cls: "skip-link visually-hidden", rect: [12, 12, 24, 12] }),
      node({ id: "2", parent: 0, depth: 1, tag: "header", cls: "navbar", rect: [0, 0, 1440, 55] }),
      node({ id: "3", parent: 0, depth: 1, tag: "main", cls: "page-content", rect: [0, 55, 1440, 800] }),
    ];
    const sk = extractSkeleton(nodes, 900, 1440);
    expect(sk.map((b) => b.label)).not.toContain("skip-link");
  });
});

describe("collectLimitations · 必须如实说做不到（R60）", () => {
  const cap = (risks: CaptureResult["risks"] = []): CaptureResult =>
    ({ nodes: [], risks, meta: {}, stats: {} } as unknown as CaptureResult);

  it("三条产品边界永远在（交互 / 动画 / 业务逻辑）", () => {
    const l = collectLimitations(cap()).join("\n");
    expect(l).toContain("交互状态零覆盖");
    expect(l).toContain("动画与过渡未还原");
    expect(l).toContain("表单提交");
  });

  it("canvas / iframe / video 有则逐条报数量", () => {
    const risks = [
      { kind: "canvas", message: "" },
      { kind: "canvas", message: "" },
      { kind: "iframe", message: "" },
    ] as never;
    const l = collectLimitations(cap(risks)).join("\n");
    expect(l).toContain("**2 个 canvas**");
    expect(l).toContain("**1 个 iframe**");
  });
});

describe("renderRebuildMarkdown · 产出可读文档（R60）", () => {
  it("五个章节齐全，且「做不到的部分」不会被省略", () => {
    const plan = analyzeRebuildPlan({
      nodes: [node({ id: "a", tag: "div", cls: "card", rect: [0, 0, 300, 200] })],
      risks: [],
      meta: { finalUrl: "https://x.test/", url: "https://x.test/", title: "T", scrollWidth: 1440, scrollHeight: 900 },
      stats: {},
    } as unknown as CaptureResult);
    const md = renderRebuildMarkdown(plan, false);
    for (const h of ["## 一、页面骨架", "## 二、疑似重复组件", "## 三、设计令牌", "## 四、做不到的部分", "## 五、给 AI 的改造指令建议"]) {
      expect(md).toContain(h);
    }
    expect(md).toContain("交互状态零覆盖");
  });
});
