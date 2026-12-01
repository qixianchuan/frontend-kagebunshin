import { describe, expect, it } from "vitest";
import {
  classifyAll,
  classifyNode,
  readableName,
  TEMPLATE_CLASS_PREFIX,
} from "../src/codegen/templates";
import type { KageNode } from "../src/ir/schema";

const n = (patch: Partial<KageNode> & { id: string }): KageNode =>
  ({
    parent: null,
    depth: 0,
    tag: "div",
    rect: [0, 0, 100, 40],
    style: {},
    ...patch,
  }) as KageNode;

describe("classifyNode · input", () => {
  it("input / textarea / select 标签直接判 input", () => {
    for (const tag of ["input", "textarea", "select"]) {
      expect(classifyNode(n({ id: "x", tag })).kind).toBe("input");
    }
  });
});

describe("classifyNode · btn（不许说谎）", () => {
  it("<button> 标签判 btn", () => {
    expect(classifyNode(n({ id: "x", tag: "button" })).kind).toBe("btn");
  });

  it("类名整词含 button 判 btn", () => {
    expect(classifyNode(n({ id: "x", cls: "vt-flyout-button" })).kind).toBe("btn");
  });

  it("按钮内部部件（Button-Container / button-text）不能判 btn", () => {
    // 实测：不排除这几类会误判 43 个 span/kbd 为按钮
    for (const cls of [
      "DocSearch-Button-Container",
      "DocSearch-Button-Placeholder",
      "vt-flyout-button-text",
      "DocSearch-Button-Keys",
    ]) {
      expect(classifyNode(n({ id: "x", cls })).kind).not.toBe("btn");
    }
  });

  it("几何猜测（圆角+背景+短文字）不再判 btn —— 实测误判 46 个", () => {
    // 跳过导航链接就是「圆角+背景+短文字」，但它不是按钮
    const skipLink = n({
      id: "x",
      tag: "a",
      cls: "VPSkipLink visually-hidden",
      text: "直接跳到内容",
      style: { "border-radius": "8px", "background-color": "rgb(255,255,255)" },
    });
    expect(classifyNode(skipLink).kind).not.toBe("btn");
  });
});

describe("classifyNode · navbar（整词匹配，不是子串）", () => {
  it("<nav> 标签判 navbar", () => {
    expect(classifyNode(n({ id: "x", tag: "nav" })).kind).toBe("navbar");
  });

  it("类名整词含 navbar 判 navbar", () => {
    expect(classifyNode(n({ id: "x", cls: "VPNav nav-bar stick" })).kind).toBe("navbar");
  });

  it("VPNavBarTitle（标题链接）不能判 navbar —— 子串匹配会误判", () => {
    // 实测：子串匹配让 13 个节点误判 navbar，其中 VPNavBarTitle 是标题链接
    const title = n({ id: "x", tag: "a", cls: "VPNavBarTitle", text: "Vue.js" });
    expect(classifyNode(title).kind).not.toBe("navbar");
  });
});

describe("classifyNode · card", () => {
  it("圆角≥4 + 背景色 判 card", () => {
    const card = n({ id: "x", style: { "border-radius": "8px", "background-color": "rgb(255,255,255)" } });
    expect(classifyNode(card).kind).toBe("card");
  });

  it("圆角≥4 + 边框 判 card", () => {
    const card = n({ id: "x", style: { "border-radius": "8px", "border-top-width": "1px" } });
    expect(classifyNode(card).kind).toBe("card");
  });

  it("圆角为 0 的块不算卡片", () => {
    const box = n({ id: "x", style: { "background-color": "rgb(255,255,255)" } });
    expect(classifyNode(box).kind).not.toBe("card");
  });

  it("透明背景 + 圆角不算卡片", () => {
    const box = n({ id: "x", style: { "border-radius": "8px", "background-color": "rgba(0, 0, 0, 0)" } });
    expect(classifyNode(box).kind).not.toBe("card");
  });
});

describe("classifyAll · list 依赖兄弟关系", () => {
  it("≥3 个同尺寸兄弟判 list", () => {
    const nodes = [
      n({ id: "p", rect: [0, 0, 400, 300] }),
      n({ id: "a", parent: 0, rect: [0, 0, 100, 30] }),
      n({ id: "b", parent: 0, rect: [0, 30, 100, 30] }),
      n({ id: "c", parent: 0, rect: [0, 60, 100, 30] }),
    ];
    const m = classifyAll(nodes);
    expect(m.get("a")!.kind).toBe("list");
    expect(m.get("b")!.kind).toBe("list");
    expect(m.get("c")!.kind).toBe("list");
  });

  it("只有 2 个同尺寸兄弟不判 list", () => {
    const nodes = [
      n({ id: "p", rect: [0, 0, 400, 300] }),
      n({ id: "a", parent: 0, rect: [0, 0, 100, 30] }),
      n({ id: "b", parent: 0, rect: [0, 30, 100, 30] }),
    ];
    expect(classifyAll(nodes).get("a")!.kind).not.toBe("list");
  });

  it("尺寸不同的兄弟不算同一组", () => {
    const nodes = [
      n({ id: "p", rect: [0, 0, 400, 300] }),
      n({ id: "a", parent: 0, rect: [0, 0, 100, 30] }),
      n({ id: "b", parent: 0, rect: [0, 30, 100, 30] }),
      n({ id: "c", parent: 0, rect: [0, 60, 300, 80] }), // 尺寸不同
    ];
    expect(classifyAll(nodes).get("c")!.kind).not.toBe("list");
  });
});

describe("classifyNode · text / box 兜底", () => {
  it("有文字无背景判 text", () => {
    expect(classifyNode(n({ id: "x", text: "一段文字" })).kind).toBe("text");
  });

  it("无文字无特征判 box", () => {
    expect(classifyNode(n({ id: "x" })).kind).toBe("box");
  });
});

describe("readableName · 从原站类名提炼短名", () => {
  it("取有意义的词，丢掉工具前缀（vt-/vp- 作为独立词时丢弃）", () => {
    // vt-flyout-button 的 vt 是工具前缀词，丢掉后剩 flyout-button
    expect(readableName("vt-flyout-button")).toBe("flyout-button");
    // 注意 vpnav 是一个词（不是 vp-nav），不会被当工具前缀，取前两词
    expect(readableName("VPNavBarSearch search")).toBe("vpnav-bar");
  });

  it("去重（避免 text-text）", () => {
    expect(readableName("text text")).toBe("text");
  });

  it("驼峰转 kebab，且只取前 2 个词", () => {
    // DocSearchButton → Doc Search Button，取前两词
    expect(readableName("DocSearchButton")).toBe("doc-search");
  });

  it("空输入返回空串", () => {
    expect(readableName("")).toBe("");
    expect(readableName(undefined)).toBe("");
  });

  it("只有工具前缀词时返回空串", () => {
    expect(readableName("vt vp is has js")).toBe("");
  });

  it("剩下的词再短也会保留第一个（el 是有效输出，不是空）", () => {
    // 「vt vp el」里 vt/vp 被丢，el 长度 2 通过 → 返回 el
    expect(readableName("vt vp el")).toBe("el");
  });

  it("长度上限 40", () => {
    expect(readableName("a".repeat(60)).length).toBeLessThanOrEqual(40);
  });
});

describe("TEMPLATE_CLASS_PREFIX · 与 TemplateKind 一一对应", () => {
  it("七种类型都有前缀", () => {
    const kinds = ["btn", "input", "card", "navbar", "list", "text", "box"] as const;
    for (const k of kinds) expect(TEMPLATE_CLASS_PREFIX[k]).toBeTruthy();
  });
});
