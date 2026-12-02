import { describe, expect, it } from "vitest";
import {
  classifyAssetError,
  isRetryableAssetError,
  summarizeAssetFails,
} from "../src/util/asset-error";

/**
 * 素材失败分类单测。
 *
 * 这套分类的意义：把「源站 404」（不是我们的缺陷，不该让门禁红）
 * 与「我方超时」（我们的缺陷，重试能救，救不回来说明下载层退化）分开。
 * 实测依据：apple 9 个 `HTTP 404` 的 legacy 字体 vs vuejs-inner 1 个
 * `The operation was aborted due to timeout`。
 */
describe("classifyAssetError", () => {
  it("源站 4xx → external（重试无意义）", () => {
    expect(classifyAssetError("HTTP 404")).toBe("external");
    expect(classifyAssetError("HTTP 403")).toBe("external");
    expect(classifyAssetError("HTTP 410")).toBe("external");
    expect(isRetryableAssetError("HTTP 404")).toBe(false);
  });

  it("源站 5xx / 408 / 429 → transient（可重试）", () => {
    expect(classifyAssetError("HTTP 500")).toBe("transient");
    expect(classifyAssetError("HTTP 503")).toBe("transient");
    expect(classifyAssetError("HTTP 408")).toBe("transient");
    expect(classifyAssetError("HTTP 429")).toBe("transient");
    expect(isRetryableAssetError("HTTP 503")).toBe(true);
  });

  it("我方超时/连接重置/DNS → transient（可重试）", () => {
    expect(classifyAssetError("The operation was aborted due to timeout")).toBe("transient");
    expect(classifyAssetError("fetch failed")).toBe("transient");
    expect(classifyAssetError("read ECONNRESET")).toBe("transient");
    expect(classifyAssetError("getaddrinfo ENOTFOUND cdn.example.com")).toBe("transient");
    expect(classifyAssetError("socket hang up")).toBe("transient");
  });

  it("SSRF / 协议拦截 → policy（我们主动拒绝，不可重试）", () => {
    expect(classifyAssetError("指向本机的地址已拒绝（localhost）")).toBe("policy");
    expect(classifyAssetError("私有/保留网段已拒绝（127.0.0.1）")).toBe("policy");
    expect(classifyAssetError("不支持的协议 file:（只允许 http / https）")).toBe("policy");
    expect(classifyAssetError("URL 不合法")).toBe("policy");
    expect(isRetryableAssetError("指向本机的地址已拒绝（localhost）")).toBe(false);
  });

  it("空错误 / 未知错误 → unknown（保守按我方算，宁可多看一眼）", () => {
    expect(classifyAssetError("")).toBe("unknown");
    expect(classifyAssetError(null)).toBe("unknown");
    expect(classifyAssetError("something strange")).toBe("unknown");
    expect(isRetryableAssetError("something strange")).toBe(false);
  });
});

describe("summarizeAssetFails", () => {
  it("区分外部 404 与我方超时", () => {
    const stats = summarizeAssetFails([
      { status: "ok" },
      { status: "ok" },
      { status: "fail", error: "HTTP 404" },
      { status: "fail", error: "HTTP 404" },
      { status: "fail", error: "The operation was aborted due to timeout" },
      { status: "skipped" },
    ]);
    expect(stats.total).toBe(6);
    expect(stats.failed).toBe(3);
    expect(stats.external).toBe(2);
    expect(stats.ours).toBe(1); // 超时 1 + 未分类 0
    expect(stats.policy).toBe(0);
  });

  it("未分类计入 ours（不把不明原因当外部问题放过）", () => {
    const stats = summarizeAssetFails([{ status: "fail", error: "weird" }]);
    expect(stats.ours).toBe(1);
    expect(stats.external).toBe(0);
  });
});
