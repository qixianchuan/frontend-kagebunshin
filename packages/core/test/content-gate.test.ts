import { describe, expect, it } from "vitest";
import { computeContentGate, normalizeGateText } from "../src/verify/content-gate";
import type { KageNode } from "../src/ir/schema";
import type { Region } from "../src/verify/regions";

const node = (tag: string, text: string, rect: [number, number, number, number] = [0, 0, 100, 20]): KageNode =>
  ({ tag, text, rect }) as unknown as KageNode;

const regions: Region[] = [
  { kind: "header", label: "页头", rect: { x: 0, y: 0, w: 1000, h: 80 }, weight: 1 },
  { kind: "footer", label: "页尾", rect: { x: 0, y: 800, w: 1000, h: 200 }, weight: 0.6 },
];

describe("normalizeGateText", () => {
  it("去空白、NFKC、转小写，但不吞掉真正的字", () => {
    expect(normalizeGateText("  Learn\u00a0More  ")).toBe("learnmore");
    expect(normalizeGateText("ＡＢＣ")).toBe("abc");
    expect(normalizeGateText("了解更多")).toBe("了解更多");
  });
});

describe("computeContentGate · 硬门判据", () => {
  it("文字/图片/SVG/引用全部齐全时通过", () => {
    const gate = computeContentGate({
      nodes: [node("h1", "欢迎"), node("p", "正文一段"), node("img", "", [0, 100, 10, 10]), node("svg", "", [0, 130, 10, 10])],
      regions,
      rendered: { text: "欢迎 正文一段", images: 1, loadedImages: 1, svgs: 1 },
      assetMissing: 0,
    });
    expect(gate.pass).toBe(true);
    expect(gate.failures).toEqual([]);
    expect(gate.text).toMatchObject({ total: 2, kept: 2, missing: 0, ratio: 1 });
    expect(gate.images).toMatchObject({ expected: 1, loaded: 1, missing: 0 });
    expect(gate.svg).toMatchObject({ expected: 1, rendered: 1, missing: 0 });
  });

  it("缺页脚文字会判失败，并把缺失归因到页尾", () => {
    const gate = computeContentGate({
      nodes: [
        node("h1", "标题"),
        node("a", "选购及了解", [10, 810, 80, 20]),
        node("a", "商店", [10, 840, 40, 20]),
        node("a", "iPad", [10, 870, 40, 20]),
      ],
      regions,
      rendered: { text: "标题", images: 0, loadedImages: 0, svgs: 0 },
      assetMissing: 0,
    });
    expect(gate.pass).toBe(false);
    expect(gate.text.missing).toBe(3);
    expect(gate.text.missingByRegion).toEqual({ 页尾: 3 });
    expect(gate.failures[0]).toContain("文字缺失 3/4 段");
    expect(gate.failures[0]).toContain("页尾 3");
    expect(gate.failures[0]).toContain("选购及了解");
  });

  it("文字比较容忍空白/大小写/全角差异（不把 CSS 排版差异当缺字）", () => {
    const gate = computeContentGate({
      nodes: [node("p", "Learn More"), node("p", "ＡＢＣ")],
      rendered: { text: "learnmore abc", images: 0, loadedImages: 0, svgs: 0 },
      assetMissing: 0,
    });
    expect(gate.pass).toBe(true);
    expect(gate.text.missing).toBe(0);
  });

  it("源站有 img 但产物没加载出来 -> 图片缺失失败", () => {
    const gate = computeContentGate({
      nodes: [node("img"), node("img"), node("img")],
      rendered: { text: "", images: 3, loadedImages: 1, svgs: 0 },
      assetMissing: 0,
    });
    expect(gate.pass).toBe(false);
    expect(gate.images).toMatchObject({ expected: 3, rendered: 3, loaded: 1, missing: 2 });
    expect(gate.failures.some((f) => f.includes("图片缺失"))).toBe(true);
  });

  it("源站有 SVG 但产物一个都没有 -> SVG 缺失失败（element-plus 图标丢失场景）", () => {
    const gate = computeContentGate({
      nodes: [node("svg"), node("svg"), node("svg")],
      rendered: { text: "", images: 0, loadedImages: 0, svgs: 0 },
      assetMissing: 0,
    });
    expect(gate.pass).toBe(false);
    expect(gate.svg).toMatchObject({ expected: 3, rendered: 0, missing: 3 });
    expect(gate.failures.some((f) => f.includes("SVG 缺失"))).toBe(true);
  });

  it("可见 SVG 里出现空壳（无图形子节点）也判失败（第104轮 element-plus 首屏插画场景）", () => {
    const gate = computeContentGate({
      nodes: [node("svg"), node("svg")],
      rendered: { text: "", images: 0, loadedImages: 0, svgs: 2, emptySvgs: 1 },
      assetMissing: 0,
    });
    expect(gate.version).toBe(2);
    expect(gate.pass).toBe(false);
    expect(gate.svg).toMatchObject({ expected: 2, rendered: 2, missing: 0, empty: 1 });
    expect(gate.failures.some((f) => f.includes("SVG 空壳") && f.includes("1 个"))).toBe(true);
  });

  it("源站 visually-hidden / sr-only / 1px 读屏节点不计入可见文字清单（第104轮）", () => {
    const gate = computeContentGate({
      nodes: [
        { ...node("a", "跳转到内容"), cls: "skip-link visually-hidden" },
        { ...node("div", "已经加载完毕"), cls: "visually-hidden", rect: [0, 0, 1, 1] },
        { ...node("span", "读屏摘要"), cls: "sr-only" },
        node("p", "离屏抽屉文字", [1457, 21, 75, 14]),
        node("p", "正文"),
      ],
      rendered: { text: "正文", images: 0, loadedImages: 0, svgs: 0 },
      assetMissing: 0,
      canvas: { width: 1440, height: 4627 },
    });
    expect(gate.text.total).toBe(1);
    expect(gate.text.missing).toBe(0);
    expect(gate.pass).toBe(true);
  });

  it("源站有伪元素图标（图标字体）产物一个都没渲染 -> 伪元素缺失失败（runoob 场景）", () => {
    const withPseudo = (text: string) =>
      ({ tag: "i", text, rect: [0, 0, 20, 20], pse: { before: { content: "\\e6b8", style: {} } } }) as unknown as KageNode;
    const gate = computeContentGate({
      nodes: [withPseudo(""), withPseudo(""), node("p", "正文")],
      rendered: { text: "正文", images: 0, loadedImages: 0, svgs: 0, pseudos: 0 },
      assetMissing: 0,
    });
    expect(gate.pass).toBe(false);
    expect(gate.pseudo).toMatchObject({ expected: 2, rendered: 0, missing: 2 });
    expect(gate.failures.some((f) => f.includes("伪元素/图标内容缺失"))).toBe(true);
  });

  it("资源引用缺失也判失败", () => {
    const gate = computeContentGate({
      nodes: [node("p", "正文")],
      rendered: { text: "正文", images: 0, loadedImages: 0, svgs: 0 },
      assetMissing: 2,
    });
    expect(gate.pass).toBe(false);
    expect(gate.asset.missing).toBe(2);
    expect(gate.failures).toEqual(["资源引用缺失：2 个产物内引用的文件不存在"]);
  });

  it("不计入非可见标签（script/style）里的文字", () => {
    const gate = computeContentGate({
      nodes: [node("script", "var a = 1"), node("style", "body{}"), node("p", "正文")],
      rendered: { text: "正文", images: 0, loadedImages: 0, svgs: 0 },
      assetMissing: 0,
    });
    expect(gate.pass).toBe(true);
    expect(gate.text.total).toBe(1);
  });

  it("重复文字按去重后的存在性计一次，不因重复出现重复扣分", () => {
    const gate = computeContentGate({
      nodes: [node("span", "了解更多"), node("span", "了解更多")],
      rendered: { text: "了解更多", images: 0, loadedImages: 0, svgs: 0 },
      assetMissing: 0,
    });
    expect(gate.text.total).toBe(1);
    expect(gate.text.missing).toBe(0);
    expect(gate.pass).toBe(true);
  });
});