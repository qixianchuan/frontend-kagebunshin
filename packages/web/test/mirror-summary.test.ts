import { describe, expect, it } from "vitest";
import { summarizeArchive } from "../src/server";

const baseArchive = {
  htmlRel: "index.html",
  assets: [
    { status: "ok" },
    { status: "ok" },
  ] as never,
  rewrite: {
    htmlRewritten: 2,
    htmlKeptRemote: 0,
    cssFilesRewritten: 0,
    totalRefs: 2,
    failedDownload: 0,
    anchors: 1,
    anchorsLocalized: 1,
    anchorsToOrigin: 0,
  },
  warnings: [] as string[],
};

const mirrorBase = {
  verified: true,
  pass: true,
  pixelSimilarity: 100,
  images: 6,
  brokenImages: 0,
  fontErrors: 0,
  localFailedRequests: 0,
  localFailedUrls: [] as string[],
  failures: [] as string[],
  mirrorShotRel: "mirror/render.png",
  diffRel: "mirror/diff.png",
  pages: [
    { htmlRel: "index.html", pass: true, verified: true },
    { htmlRel: "b.html", pass: true, verified: true },
  ] as never,
};

describe("summarizeArchive · 第 107 轮镜像画面校验并入门禁", () => {
  it("资源完整且镜像校验通过 → 门禁通过，archive.mirror 带画面指标", () => {
    const r = summarizeArchive(baseArchive, mirrorBase);
    expect(r.gate.pass).toBe(true);
    expect(r.archive.mirror).toMatchObject({ verified: true, pass: true, pixelSimilarity: 100, brokenImages: 0 });
    expect(r.archive.mirror?.pagesChecked).toBe(2);
    expect(r.archive.mirror?.pagesPassed).toBe(2);
  });

  it("资源完整但镜像校验失败 → 门禁未通过，失败原因写明画面校验", () => {
    const r = summarizeArchive(baseArchive, {
      ...mirrorBase,
      pass: false,
      pixelSimilarity: 82.5,
      brokenImages: 2,
      failures: ["视觉相似度 82.5 低于阈值 90", "镜像页有 2/6 张图片未加载"],
    });
    expect(r.gate.pass).toBe(false);
    expect(r.gate.failures.join("；")).toContain("画面校验未通过");
    expect(r.gate.failures.join("；")).toContain("视觉相似度 82.5");
    expect(r.archive.mirror?.pass).toBe(false);
  });

  it("旧任务没有镜像校验报告 → 仅按资源门禁判定（不倒退破坏兼容）", () => {
    const r = summarizeArchive(baseArchive, null);
    expect(r.gate.pass).toBe(true);
    expect(r.archive.mirror).toBeUndefined();
  });
});