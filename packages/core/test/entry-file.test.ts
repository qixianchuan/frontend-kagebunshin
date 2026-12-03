import { describe, expect, it } from "vitest";
import { pickEntryFile } from "../src/util/entry-file";

/**
 * 产物入口推断（R63）。
 * 实测缺陷：kage diff 把重建入口硬编码 "index.html"，
 * 而 build 产物按路由命名（zh-CN/index.html），于是必然报「入口不存在」。
 */
describe("pickEntryFile（R63）", () => {
  it("从 manifest 的 file 字段读出真实入口", () => {
    expect(pickEntryFile(JSON.stringify({ file: "zh-CN/index.html" }))).toBe("zh-CN/index.html");
    expect(pickEntryFile(JSON.stringify({ file: "quick-start.html" }))).toBe("quick-start.html");
    expect(pickEntryFile(JSON.stringify({ file: "index.html" }))).toBe("index.html");
  });

  it("无 manifest → 回落到 index.html", () => {
    expect(pickEntryFile(null)).toBe("index.html");
    expect(pickEntryFile(undefined)).toBe("index.html");
  });

  it("manifest 缺 file / file 为空 → 回落", () => {
    expect(pickEntryFile("{}")).toBe("index.html");
    expect(pickEntryFile(JSON.stringify({ file: "" }))).toBe("index.html");
    expect(pickEntryFile(JSON.stringify({ file: "   " }))).toBe("index.html");
    expect(pickEntryFile(JSON.stringify({ file: 123 }))).toBe("index.html");
  });

  it("manifest 损坏（非 JSON）→ 回落而不是抛错", () => {
    expect(pickEntryFile("{broken")).toBe("index.html");
    expect(pickEntryFile("")).toBe("index.html");
  });

  it("可自定义 fallback", () => {
    expect(pickEntryFile(null, "page.html")).toBe("page.html");
  });
});
