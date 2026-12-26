import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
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
    const r = summarizeArchive(baseArchive, {
      ...mirrorBase,
      content: { textSimilarity: 99.1, threshold: 95 } as never,
      remoteDeps: { count: 0, urls: [] } as never,
      pages: [
        { htmlRel: "index.html", pass: true, verified: true, extraViewports: [{ pass: true, verified: true }] },
        { htmlRel: "b.html", pass: true, verified: true },
      ] as never,
    });
    expect(r.gate.pass).toBe(true);
    expect(r.archive.mirror).toMatchObject({ verified: true, pass: true, pixelSimilarity: 100, brokenImages: 0 });
    expect(r.archive.mirror?.pagesChecked).toBe(2);
    expect(r.archive.mirror?.pagesPassed).toBe(2);
    expect(r.archive.mirror?.contentSimilarity).toBe(99.1);
    expect(r.archive.mirror?.contentThreshold).toBe(95);
    expect(r.archive.mirror?.remoteDeps).toBe(0);
    expect(r.archive.mirror?.viewportsChecked).toBe(3);
    expect(r.archive.mirror?.viewportsPassed).toBe(3);
  });

  it("移动端失败不能抹掉主视口的通过记录", () => {
    const r = summarizeArchive(baseArchive, {
      ...mirrorBase, pass: false, failures: ["子视口 375px 未通过"],
      pages: [{ htmlRel: "index.html", pass: false, verified: true, primaryPass: true,
        extraViewports: [{ pass: false, verified: true }] }] as never,
    });
    expect(r.gate.pass).toBe(false);
    expect(r.archive.mirror).toMatchObject({ pagesPassed: 0, viewportsChecked: 2, viewportsPassed: 1 });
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

  it("架构守卫：摘要与恢复解析归 core artifacts 层，server 不再手写 mirror-report 解析/摘要聚合", () => {
    const server = readFileSync(path.resolve(__dirname, "../src/server.ts"), "utf8");
    // 第 115 轮：Web 只通过 @kage/core 公共入口消费 core（不再深层导入 core/src/*）
    expect(server).toMatch(/from "@kage\/core"/);
    expect(server).toMatch(/summarizeArchive/);
    expect(server).toMatch(/readArchiveArtifact/);
    expect(server).not.toMatch(/core\/src\//);
    expect(server).not.toMatch(/mirror-report\.json/);
    expect(server).not.toMatch(/export function summarizeArchive\(/);
  });
});