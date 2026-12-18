import { describe, expect, it } from "vitest";
import { summarizeArchive } from "../src/artifacts/summary";

/**
 * 第 137 轮：门禁对「浏览器自动请求的 favicon」的校准。
 *
 * 实测（Web 冒烟）：一个只有 `h1` + 一段文字 + 一个 CSS 的最小站点，HTML/CSS/画面全部正常，
 * 门禁却红在 `GET /favicon.ico → 404` 上 —— 浏览器自动请求、页面从未引用它。
 * 大量真实站点（内网文档站、老站）本来就没有站点图标，这种误报会让「完整性未通过」失去信号。
 *
 * 放行条件刻意收得很窄：
 * - 只看 URL 路径就是 `/favicon.ico`（大小写不敏感）；
 * - 只放行外部失败（4xx，除 408/429）；5xx/超时仍按我方问题判红；
 * - 页面显式引用失败（rewrite.failedDownload）与其它资源失败照旧判红；
 * - 资源明细里仍保留 fail（不掩盖事实），只加一条告警说明未计入。
 */

function baseRes(assets: Array<{ status: string; url?: string; error?: string }>) {
  return {
    htmlRel: "index.html",
    assets,
    rewrite: {
      htmlRewritten: 1,
      htmlKeptRemote: 0,
      cssFilesRewritten: 0,
      totalRefs: 1,
      failedDownload: 0,
      anchors: 0,
      anchorsLocalized: 0,
      anchorsToOrigin: 0,
    },
    warnings: [] as string[],
  };
}

describe("第 137 轮：favicon 4xx 不计入完整性门禁", () => {
  it("只有 favicon 404：门禁通过，但资源计数如实保留并给出告警", () => {
    const out = summarizeArchive(
      baseRes([
        { status: "ok", url: "https://example.com/style.css" },
        { status: "fail", url: "https://example.com/favicon.ico", error: "HTTP 404" },
      ]),
    );
    expect(out.gate.pass).toBe(true);
    expect(out.gate.failures).toEqual([]);
    expect(out.archive.assetsFail).toBe(1);
    expect(out.archive.warnings.some((w) => w.includes("源站缺少 favicon"))).toBe(true);
  });

  it("favicon 5xx 仍判红（瞬时故障是我们自己的问题）", () => {
    const out = summarizeArchive(baseRes([{ status: "fail", url: "https://example.com/favicon.ico", error: "HTTP 503" }]));
    expect(out.gate.pass).toBe(false);
    expect(out.gate.failures[0]).toContain("资源下载失败：1 个");
  });

  it("页面引用的图片 404 照旧判红，不被 favicon 规则顺带放过", () => {
    const out = summarizeArchive(baseRes([{ status: "fail", url: "https://example.com/hero.png", error: "HTTP 404" }]));
    expect(out.gate.pass).toBe(false);
    expect(out.gate.failures[0]).toContain("资源下载失败：1 个");
  });

  it("favicon 404 + 真实失败并存：门禁红，且计数只算真实失败", () => {
    const out = summarizeArchive(
      baseRes([
        { status: "fail", url: "https://example.com/favicon.ICO", error: "HTTP 404" },
        { status: "fail", url: "https://example.com/app.js", error: "HTTP 404" },
      ]),
    );
    expect(out.gate.pass).toBe(false);
    expect(out.gate.failures[0]).toContain("资源下载失败：1 个（页面引用失败 0 个）");
    expect(out.archive.assetsFail).toBe(2);
  });

  it("favicon 超时（transient）不适用该豁免", () => {
    const out = summarizeArchive(
      baseRes([{ status: "fail", url: "https://example.com/favicon.ico", error: "The operation was aborted due to timeout" }]),
    );
    expect(out.gate.pass).toBe(false);
  });
});