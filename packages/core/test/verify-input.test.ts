import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyJob } from "../src/verify/verify";
import type { CaptureResult } from "../src/ir/schema";

/**
 * verifyJob 输入边界审计（R39）。
 *
 * 实测旧实现：
 * - manifest.file = "../../outside.html" → 解析到任务目录外（错误信息里路径在 job 外）
 * - outDirName = "../outside" → 同样越界
 * - capture.json 裸 JSON.parse + as → 损坏快照抛 SyntaxError，缺 irVersion 还会带病进浏览器
 *
 * 这些用例都在启动浏览器前失败，因此不需要真实 Chrome。
 */
function mkCapture(): CaptureResult {
  return {
    irVersion: "0.1",
    kind: "capture",
    meta: {
      url: "https://demo.com/",
      finalUrl: "https://demo.com/",
      title: "t",
      charset: "UTF-8",
      ua: "test",
      dpr: 1,
      viewport: { width: 1440, height: 900 },
      scrollHeight: 400,
      scrollWidth: 1440,
      fontsReady: true,
      capturedAt: "2026-01-01T00:00:00.000Z",
      timings: {},
    },
    nodes: [],
    assets: [],
    shots: {},
    risks: [],
    stats: { nodeCount: 0, hiddenCount: 0, inlineAssetCount: 0 },
  };
}

describe("verifyJob · 输入边界（审计 R39）", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "verify-input-"));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("损坏 JSON → 统一的「不是合法 JSON」错误（不是裸 SyntaxError）", async () => {
    const dir = path.join(root, "bad-json");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "capture.json"), "{broken");
    await expect(verifyJob(dir)).rejects.toThrow(/不是合法 JSON/);
  });

  it("缺 irVersion → 明确报「缺少 irVersion」", async () => {
    const dir = path.join(root, "no-version");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify({ kind: "capture" }));
    await expect(verifyJob(dir)).rejects.toThrow(/缺少 irVersion/);
  });

  it("manifest.file 含 ../ → 拒绝（旧实现会读到任务目录外）", async () => {
    const dir = path.join(root, "manifest-traversal");
    await mkdir(path.join(dir, "out"), { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture()));
    await writeFile(path.join(dir, "out", "kage.manifest.json"), JSON.stringify({ file: "../../outside.html" }));
    await expect(verifyJob(dir)).rejects.toThrow(/manifest\.file 不合法/);
  });

  it("outDirName 含 ../ → 拒绝", async () => {
    const dir = path.join(root, "outdir-traversal");
    await mkdir(dir, { recursive: true });
    await expect(verifyJob(dir, { outDirName: "../outside" })).rejects.toThrow(/outDirName 不合法/);
  });

  it("shotName 含 ../ → 拒绝", async () => {
    const dir = path.join(root, "shot-traversal");
    await mkdir(dir, { recursive: true });
    await expect(verifyJob(dir, { shotName: "../../secret.png" })).rejects.toThrow(/shotName 不合法/);
  });

  it("manifest.file 是绝对路径 → 拒绝", async () => {
    const dir = path.join(root, "manifest-absolute");
    await mkdir(path.join(dir, "out"), { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture()));
    await writeFile(path.join(dir, "out", "kage.manifest.json"), JSON.stringify({ file: "/etc/passwd" }));
    await expect(verifyJob(dir)).rejects.toThrow(/manifest\.file 不合法/);
  });
});
