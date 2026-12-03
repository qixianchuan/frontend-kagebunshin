import { describe, expect, it } from "vitest";
// @ts-expect-error -- 纯 JS 工具
import { isBrokenImage } from "../../../scripts/lib/img-health.mjs";

/**
 * 破图判定（R57）。
 * 实测假阳性：懒加载占位 `<img>`（无 src 属性）被 `!complete || naturalWidth===0` 判成破图，
 * 导致正常产物被误判 BAD（element-plus 站点就有）。
 */
describe("isBrokenImage（R57）", () => {
  it("没有 src 属性 → 不算破图（懒加载占位）", () => {
    expect(isBrokenImage({ src: "", complete: false, naturalWidth: 0 })).toBe(false);
    expect(isBrokenImage({ src: null, complete: false, naturalWidth: 0 })).toBe(false);
  });

  it("有 src 但未加载完 → 破图", () => {
    expect(isBrokenImage({ src: "a.png", complete: false, naturalWidth: 0 })).toBe(true);
  });

  it("有 src、已 complete 但 naturalWidth=0 → 破图（404/解码失败）", () => {
    expect(isBrokenImage({ src: "a.png", complete: true, naturalWidth: 0 })).toBe(true);
  });

  it("有 src 且正常加载 → 不是破图", () => {
    expect(isBrokenImage({ src: "a.png", complete: true, naturalWidth: 100 })).toBe(false);
  });

  it("空对象不崩", () => {
    expect(isBrokenImage({})).toBe(false);
  });
});
