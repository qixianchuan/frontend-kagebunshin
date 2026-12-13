import { describe, expect, it } from "vitest";
import { shortReason, summarizeRecent } from "../../../scripts/lib/recent-summary.mjs";

describe("最近任务失败摘要", () => {
  it("已完成任务不显示失败原因，也不标注可重试", () => {
    expect(summarizeRecent({ status: "S4", score: { total: 99.3 } })).toEqual({
      label: "已完成", reason: "", retryable: false,
    });
  });

  it("采集失败：给出原因但不可一键重跑（要先改地址）", () => {
    const s = summarizeRecent({ status: "FAILED", failure: { code: "CAPTURE_FAILED", reason: "页面打不开" } });
    expect(s.label).toBe("失败");
    expect(s.reason).toBe("页面打不开");
    expect(s.retryable).toBe(false);
  });

  it("构建/比对失败：可直接重跑", () => {
    for (const code of ["BUILD_FAILED", "VERIFY_FAILED"]) {
      expect(summarizeRecent({ status: "FAILED", failure: { code, reason: "x" } }).retryable).toBe(true);
    }
  });

  it("缺原因或未知代码时如实留空，不编造", () => {
    const s = summarizeRecent({ status: "FAILED", failure: {} });
    expect(s.reason).toBe("");
    expect(s.retryable).toBe(false);
  });

  it("长原因压缩空白并截断到 60 字符以内", () => {
    const long = `错误\n 详情\t${"很长的说明".repeat(20)}`;
    const out = shortReason(long);
    expect(out).not.toContain("\n");
    expect(out.length).toBeLessThanOrEqual(60);
    expect(out.endsWith("…")).toBe(true);
  });

  it("非终态任务不冒充失败", () => {
    expect(summarizeRecent({ status: "S3" })).toEqual({ label: "S3", reason: "", retryable: false });
  });
});
