import { describe, expect, it } from "vitest";
// @ts-expect-error -- 纯 JS 判定库
import { analyzePageHealth, healthViewportsForKind } from "../../../scripts/lib/page-health.mjs";

describe("analyzePageHealth · 页内锚点与横向溢出", () => {
  it("仅将缺少目标的非空页内锚点列为缺陷", () => {
    const result = analyzePageHealth({
      scrollWidth: 390,
      clientWidth: 390,
      anchors: ["#about", "#missing", "#", "https://example.com/#remote"],
      targets: ["about"],
    });
    expect(result.brokenAnchors).toEqual(["#missing"]);
  });

  it("正确解码编码后的锚点，并将非法编码判为失效", () => {
    const result = analyzePageHealth({
      scrollWidth: 390,
      clientWidth: 390,
      anchors: ["#about%20us", "#bad%ZZ"],
      targets: ["about us"],
    });
    expect(result.brokenAnchors).toEqual(["#bad%ZZ"]);
  });

  it("一像素及以内的舍入差异不报横向溢出", () => {
    expect(analyzePageHealth({ scrollWidth: 391, clientWidth: 390 }).horizontalOverflow).toBe(false);
    expect(analyzePageHealth({ scrollWidth: 391.01, clientWidth: 390 }).horizontalOverflow).toBe(true);
  });

  it("边界或非数值尺寸不会误报横向溢出", () => {
    expect(analyzePageHealth({ scrollWidth: 390, clientWidth: 390 }).horizontalOverflow).toBe(false);
    expect(analyzePageHealth({ scrollWidth: Number.NaN, clientWidth: 390 }).horizontalOverflow).toBe(false);
  });

  it("按 out / out-mobile / site 选择明确且有序的验收视口", () => {
    expect(healthViewportsForKind("out").map((v) => v.width)).toEqual([1440]);
    expect(healthViewportsForKind("out-mobile").map((v) => v.width)).toEqual([375, 320]);
    expect(healthViewportsForKind("site").map((v) => v.width)).toEqual([1440, 1024, 768, 390, 320]);
    expect(healthViewportsForKind("unknown")).toEqual(healthViewportsForKind("out"));
  });

  it("缺省集合可安全处理", () => {
    expect(analyzePageHealth({})).toEqual({ horizontalOverflow: false, brokenAnchors: [] });
  });
});
