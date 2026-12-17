import { describe, expect, it } from "vitest";
import {
  compareContentSnapshots,
  contentTextSimilarity,
  missingTextSamples,
  normalizeContentText,
  parseContentSnapshot,
} from "../src/util/content";

describe("第 120 轮：镜像文字内容一致性纯函数", () => {
  it("normalizeContentText 折叠空白并去首尾空格，不改文字与标点", () => {
    expect(normalizeContentText("  Hello   world\n\t你好，  世界！ ")).toBe("Hello world 你好， 世界！");
    expect(normalizeContentText("")).toBe("");
  });

  it("contentTextSimilarity：相同 100 / 空对空 100 / 单边空 0 / 相似内容介于 0~100", () => {
    expect(contentTextSimilarity("百度一下，你就知道", "  百度一下，你就知道\n\t")).toBe(100);
    expect(contentTextSimilarity("", "")).toBe(100);
    expect(contentTextSimilarity("有内容", "")).toBe(0);
    expect(contentTextSimilarity("", "有内容")).toBe(0);
    const partial = contentTextSimilarity(
      "百度一下，你就知道。欢迎使用百度搜索。",
      "百度一下，你就知道。",
    );
    expect(partial).toBeGreaterThan(20);
    expect(partial).toBeLessThan(100);
    const low = contentTextSimilarity("完全不同的第一段文字内容", "Completely different second block");
    expect(low).toBeLessThan(20);
  });

  it("missingTextSamples 找出镜像缺失的原站分句并截断过长片段", () => {
    const original = "第一段完整保留的文字。第二段只在原站存在。第三段也不见了。";
    const mirror = "第一段完整保留的文字。";
    const missing = missingTextSamples(original, mirror);
    expect(missing).toContain("第二段只在原站存在");
    expect(missing).toContain("第三段也不见了");
    expect(missingTextSamples(original, original)).toEqual([]);
    const long = missingTextSamples("这是一个非常非常长的原站分句".repeat(10) + "。", "");
    expect(long[0]!.endsWith("…")).toBe(true);
    expect(long[0]!.length).toBeLessThanOrEqual(81);
  });

  it("compareContentSnapshots 产出报告字段与阈值", () => {
    const report = compareContentSnapshots(
      { version: 1, text: "首页内容完整展示", stats: { elements: 10, images: 2, links: 1, shadowRoots: 0 } },
      { version: 1, text: "首页内容完整展示", stats: { elements: 10, images: 2, links: 1, shadowRoots: 0 } },
      95,
    );
    expect(report.verified).toBe(true);
    expect(report.textSimilarity).toBe(100);
    expect(report.threshold).toBe(95);
    expect(report.originalTextLength).toBe(8);
    expect(report.missingSamples).toEqual([]);
  });

  it("parseContentSnapshot：合法快照归一化；非法结构返回 null", () => {
    expect(parseContentSnapshot(null)).toBeNull();
    expect(parseContentSnapshot({ stats: {} })).toBeNull();
    const parsed = parseContentSnapshot({
      version: 1,
      text: " A   B ",
      stats: { elements: 12.9, images: -2, links: 3, shadowRoots: "x" },
    });
    expect(parsed).toEqual({
      version: 1,
      text: "A B",
      stats: { elements: 12, images: 0, links: 3, shadowRoots: 0 },
    });
  });
});