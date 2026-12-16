import { describe, expect, it } from "vitest";
import { keyTextOf, checkKeyText } from "../src/verify/key-text";

describe("关键文字存在性检查", () => {
  const nodes = [
    { tag: "h1", text: "一条旧街，如何重新连接社区生活" },
    { tag: "h2", text: "本期观察" },
    { tag: "p", text: "正文不会进入关键文字" },
    { tag: "h1", text: "一条旧街，如何重新连接社区生活" },
    { tag: "h2", text: "   " },
  ];

  it("只提取 h1/h2，去重、去空白、跳过空文本", () => {
    expect(keyTextOf(nodes)).toEqual([
      { text: "一条旧街，如何重新连接社区生活", tag: "h1" },
      { text: "本期观察", tag: "h2" },
    ]);
  });

  it("产物保留全部关键文字时 missing=0", () => {
    const r = checkKeyText(keyTextOf(nodes), "一条旧街，如何重新连接社区生活\n本期观察");
    expect(r.total).toBe(2);
    expect(r.missing).toBe(0);
  });

  it("删除标题后单独报告缺失项，即使正文仍在", () => {
    const r = checkKeyText(keyTextOf(nodes), "本期观察\n正文还在");
    expect(r.missing).toBe(1);
    expect(r.missingItems[0]!.text).toBe("一条旧街，如何重新连接社区生活");
  });

  it("空白差异不影响判定", () => {
    const r = checkKeyText([{ text: "本期 观察", tag: "h2" }], "本期\n观察");
    expect(r.missing).toBe(0);
  });

  it("空源站不产生误报", () => {
    expect(checkKeyText(keyTextOf([]), "任意文字")).toEqual({ total: 0, missing: 0, missingItems: [] });
  });
});
