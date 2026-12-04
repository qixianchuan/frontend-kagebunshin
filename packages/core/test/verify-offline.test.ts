import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
// @ts-expect-error -- 纯 JS 门脚本
import { verifyOffline } from "../../../scripts/verify-offline.mjs";

/**
 * 零外联门（R66）。
 * 依据外部方法论 verification-gates §1.6：「零外联不能只靠资源级探针数请求」——
 * 必须覆盖四类漏判（连接预热 / 内联遥测 / 兜底路径 / 转义写法）。
 */
async function mkSite(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "offline-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  return root;
}

const run = async (files: Record<string, string>) => {
  const root = await mkSite(files);
  try {
    return verifyOffline(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

describe("verifyOffline · 零外联门（R66）", () => {
  it("资源位外部 URL 一律报红（img/link/script/css url）", async () => {
    const r = await run({
      "index.html": `<img src="https://cdn.x.com/a.png"><link rel="stylesheet" href="https://cdn.x.com/a.css"><div style="background:url(https://cdn.x.com/bg.png)"></div>`,
    });
    expect(r.failures.length).toBe(3);
    expect(r.failures.every((f: { verdict: string }) => f.verdict === "external")).toBe(true);
  });

  it("§1.6 第1类：preconnect / dns-prefetch 也是外联（虽不产生资源请求）", async () => {
    const r = await run({
      "index.html": `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="dns-prefetch" href="https://fonts.gstatic.com">`,
    });
    expect(r.failures.length).toBe(2);
  });

  it("§1.6 第2类：内联 <script> 里的外部 URL（遥测/API）", async () => {
    const r = await run({
      "index.html": `<script>var api="https://api.x.com/v1";navigator.sendBeacon("https://t.x.com/c")</script>`,
    });
    expect(r.failures.some((f: { url: string }) => f.url.includes("api.x.com"))).toBe(true);
  });

  it("§1.6 第4类：转义写法 https://////host（grep 'https://host' 抓不到）", async () => {
    const r = await run({
      "index.html": `<script type="application/ld+json">{"logo":"https://////brand.x.com///logo.png"}</script>`,
    });
    expect(r.failures.length).toBeGreaterThan(0);
    expect(r.failures.some((f: { where: string }) => f.where === "json")).toBe(true);
  });

  it("✅ 不算外联：SVG 命名空间（xmlns / xlink:href → w3.org）", async () => {
    const r = await run({
      "a.svg": `<svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="http://www.w3.org/1999/xlink#i"/></svg>`,
    });
    expect(r.failures.length).toBe(0);
  });

  it("✅ 不算外联：出站 <a href> 锚点（宪法§3 逐字保留）", async () => {
    const r = await run({
      "index.html": `<a href="https://github.com/foo">link</a><a href="https://x.com/p">p</a>`,
    });
    expect(r.failures.length).toBe(0);
  });

  it("✅ 不算外联：已本地化的相对路径", async () => {
    const r = await run({ "index.html": `<img src="assets/a.png"><link rel="stylesheet" href="css/style.css">` });
    expect(r.failures.length).toBe(0);
  });

  it("本方元数据文件跳过且计数（不静默）", async () => {
    const r = await run({
      "kage.manifest.json": JSON.stringify({ source: "https://element-plus.org/zh-CN/" }),
      "index.html": `<h1>ok</h1>`,
    });
    expect(r.failures.length).toBe(0);
    expect((r as { ownMetadataSkipped?: number }).ownMetadataSkipped).toBe(1);
  });
});
