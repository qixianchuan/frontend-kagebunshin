import { describe, expect, it } from "vitest";
import { isErrorStatus, errorStatusLabel, errorStatusWarning } from "../src/util/page-status";

/**
 * 错误页判定的共享实现（R58）。
 *
 * 实测缺陷：capture 遇到 4xx 会记 http-error 风险，而 archive 完全不告警 ——
 * `kage archive <404地址>` 成功归档 71KB 的 404 页面，warning 里一个字不提。
 * 同一判据两处实现必然漂移（本项目在 autoScroll / MIME 上已各踩过一次）。
 */
describe("isErrorStatus", () => {
  it("4xx / 5xx 是错误页", () => {
    for (const s of [400, 401, 403, 404, 410, 429, 500, 502, 503]) expect(isErrorStatus(s)).toBe(true);
  });
  it("2xx / 3xx / 空值不是", () => {
    for (const s of [200, 201, 204, 301, 302, 304]) expect(isErrorStatus(s)).toBe(false);
    expect(isErrorStatus(null)).toBe(false);
    expect(isErrorStatus(undefined)).toBe(false);
  });
});

describe("errorStatusLabel", () => {
  it("常见状态有中文标签", () => {
    expect(errorStatusLabel(404)).toBe("页面不存在");
    expect(errorStatusLabel(403)).toBe("访问被拒绝");
    expect(errorStatusLabel(401)).toBe("需要登录");
    expect(errorStatusLabel(410)).toBe("页面已移除");
    expect(errorStatusLabel(500)).toBe("服务端错误");
  });
  it("非错误状态返回空串", () => {
    expect(errorStatusLabel(200)).toBe("");
    expect(errorStatusLabel(null)).toBe("");
  });
  it("标签里不重复状态码（状态码单独显示，避免「HTTP 404（页面不存在（404））」）", () => {
    expect(errorStatusLabel(404)).not.toMatch(/404/);
    expect(errorStatusLabel(500)).not.toMatch(/500/);
  });
});

describe("errorStatusWarning", () => {
  it("archive 与 capture 的文案不同（一个要换 URL，一个是分身没意义）", () => {
    const a = errorStatusWarning(404, { tool: "archive", finalUrl: "https://x.test/a" });
    const c = errorStatusWarning(404, { tool: "capture" });
    expect(a).toContain("换一个正确的 URL");
    expect(a).toContain("https://x.test/a");
    expect(c).toContain("分身内容不是你想要的那个页面");
    expect(a).not.toBe(c);
  });
  it("正常页面返回 null（不刷告警）", () => {
    expect(errorStatusWarning(200, { tool: "archive" })).toBeNull();
    expect(errorStatusWarning(null, { tool: "capture" })).toBeNull();
  });
  it("文案含状态码与中文标签，两者都不缺", () => {
    const w = errorStatusWarning(503, { tool: "archive" });
    expect(w).toContain("503");
    expect(w).toContain("服务端错误");
  });
});
