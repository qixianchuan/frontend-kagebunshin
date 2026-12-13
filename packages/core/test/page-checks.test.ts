import { describe, expect, it } from "vitest";
import { isPageProbe, readPageChecks, pageCheckWarnings } from "../src/verify/page-checks";

const full = { anchors: 9, missing: 0, otherLinks: 2, images: 4, broken: 0, forms: 0, buttons: 2 };

describe("静态检查 · 判定与提醒", () => {
  it("合法数据通过，含源站对照字段", () => {
    expect(isPageProbe(full)).toBe(true);
    expect(readPageChecks({ ...full, sourceForms: 1, sourceButtons: 3 })).toEqual({ ...full, sourceForms: 1, sourceButtons: 3 });
  });

  it("缺字段、负数、非整数、缺失数超过总数、缺源站对照一律不认", () => {
    expect(isPageProbe({ ...full, images: undefined })).toBe(false);
    expect(isPageProbe({ ...full, broken: -1 })).toBe(false);
    expect(isPageProbe({ ...full, anchors: 1.5 })).toBe(false);
    expect(isPageProbe({ ...full, missing: 10 })).toBe(false);
    expect(isPageProbe({ ...full, broken: 5 })).toBe(false);
    expect(readPageChecks({ ...full })).toBeNull();
    expect(readPageChecks({ ...full, sourceForms: 1 })).toBeNull();
    expect(readPageChecks(null)).toBeNull();
    expect(readPageChecks("x")).toBeNull();
  });

  it("只在需要提醒时产出文案：缺失目标、破图、控件变少", () => {
    expect(pageCheckWarnings({ ...full, sourceForms: 0, sourceButtons: 2 })).toEqual([]);
    expect(pageCheckWarnings({ ...full, missing: 2, broken: 1, forms: 0, sourceForms: 1, sourceButtons: 2 })).toEqual([
      "页内链接 9 个，缺少目标 2 个",
      "图片 4 张，未加载 1 张",
      "表单（采集 → 产物）1 → 0",
    ]);
    // 产物控件比源站多不算问题
    expect(pageCheckWarnings({ ...full, forms: 3, buttons: 5, sourceForms: 1, sourceButtons: 2 })).toEqual([]);
  });
});
