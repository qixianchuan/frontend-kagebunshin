import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive } from "../src/capture/archive";
import { downloadArchiveResources } from "../src/capture/archive-resources";
import { serve } from "../src/capture/serve";
import type { ArchiveMetaFile } from "../src/artifacts/types";

/**
 * 第 136 轮：并行 code review 的 R133-1 / R134-2 修复。
 *
 * R133-1：整站预算的页面预占必须按「实际写出的 HTML」计算 —— 默认冻结脚本时内联脚本会被剔除，
 *         按未裁剪的 outer 预占会让含大段内联脚本的页面虚占几百 KB，把截图与资源误判成超预算。
 * R134-2：整站预算耗尽时传给资源层的只是「剩余额度」，告警必须同时说明剩余额度与用户设的总预算。
 */

const BIG_SCRIPT_BYTES = 300 * 1024;
const relFor = (absUrl: string): string => new URL(absUrl).pathname.replace(/^\/+/, "") || "index.bin";

describe("第 136 轮：预算预占按实际写出 HTML 计算（R133-1）", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r136-site-"));
    const site = path.join(dir, "src");
    await mkdir(site, { recursive: true });
    // 300KB 内联脚本：默认会被 stripExecutableScripts 剔除，因此实际写出的 HTML 很小
    const bigScript = `<script>var payload = "${"A".repeat(BIG_SCRIPT_BYTES)}";</script>`;
    await writeFile(
      path.join(site, "index.html"),
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>大脚本预算测试</title><link rel="stylesheet" href="/style.css"></head><body><h1>大脚本预算测试</h1><img src="/pic.svg" alt="pic">${bigScript}</body></html>`,
    );
    await writeFile(path.join(site, "style.css"), `body { color: rgb(20, 30, 40); }`);
    await writeFile(
      path.join(site, "pic.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>`,
    );
    const handle = await serve(site, { port: 0, entry: "index.html" });
    fx = { dir, base: handle.url, close: () => handle.close() };
  }, 60_000);

  afterAll(async () => {
    await fx.close().catch(() => {});
    await rm(fx.dir, { recursive: true, force: true });
  });

  it("默认冻结脚本：预算 200KB < 内联脚本 300KB，截图与资源仍应全部成功", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-strip"),
      jobId: "20261218180000-bbbb0001",
      allowLoopback: true,
      verifyViewports: [],
      settleMs: 80,
      maxArchiveBytes: 200_000,
    });
    const bb = out.byteBudget!;
    // 旧实现按未裁剪 outer 预占 300KB+，会强制超出预算并把截图/资源全部跳过
    expect(bb.skippedShots).toBe(0);
    expect(bb.skippedResources).toBe(0);
    expect(out.entryShot).toBeTruthy();
    expect(existsSync(path.join(out.siteDir, "style.css"))).toBe(true);
    expect(out.assets.filter((a) => a.status === "skipped")).toEqual([]);
    // 实际写出远小于预算，也远小于内联脚本本身
    expect(bb.usedBytes).toBeLessThan(200_000);
    expect(bb.usedBytes).toBeLessThan(BIG_SCRIPT_BYTES);
    const html = await readFile(out.htmlPath, "utf8");
    expect(html).not.toContain("payload");
    expect((await stat(out.htmlPath)).size).toBeLessThan(10_000);
    expect(out.warnings.some((w) => w.includes("截图跳过"))).toBe(false);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.byteBudget).toEqual(bb);
  }, 120_000);

  it("keepScripts: true：同一预算下按原始 HTML 预占，入口页必需字节强制超出并跳过截图", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-keep"),
      jobId: "20261218180000-bbbb0002",
      allowLoopback: true,
      verifyViewports: [],
      settleMs: 80,
      keepScripts: true,
      maxArchiveBytes: 200_000,
    });
    const bb = out.byteBudget!;
    // 保留脚本时 HTML 真的写出 300KB+：入口页强制保留 → 超预算、剩余额度为 0
    expect(bb.usedBytes).toBeGreaterThan(BIG_SCRIPT_BYTES);
    expect(bb.skippedShots).toBeGreaterThanOrEqual(1);
    expect(out.warnings.some((w) => w.includes("已超出：实际"))).toBe(true);
    const html = await readFile(out.htmlPath, "utf8");
    expect(html).toContain("payload");
  }, 120_000);

  it("整站预算耗尽 + 设置了 --max-bytes：CSS 告警同时给出剩余额度与资源总预算（R134-2）", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-note"),
      jobId: "20261218180000-bbbb0003",
      allowLoopback: true,
      verifyViewports: [],
      settleMs: 80,
      maxTotalBytes: 1000,
      maxArchiveBytes: 1,
    });
    const bb = out.byteBudget!;
    expect(bb.skippedResources).toBeGreaterThanOrEqual(1);
    // 剩余额度 0 B（整站预算已被入口页强制占满），但总预算仍是 1000 B —— 文案不能写成「超出总字节预算 0 B」
    expect(out.warnings.some((w) => w.includes("剩余额度 0 B / 资源总预算 1000 B"))).toBe(true);
    expect(out.warnings.some((w) => w.includes("CSS 跳过（超出总字节预算 0 B）"))).toBe(false);
  }, 120_000);
});

describe("第 136 轮：资源层预算告警文案（R134-2）", () => {
  it("未传 budgetTotalBytes 时保留旧文案；传了且与剩余额度不同则同时说明两者", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r136-note-"));
    try {
      const base = {
        siteDir: dir,
        finalUrl: "https://example.com/",
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 10,
        keepScripts: false,
        inlineStyles: [],
        tasks: [],
        localRelFor: relFor,
      };
      const oldWarnings: string[] = [];
      await downloadArchiveResources({
        ...base,
        warnings: oldWarnings,
        maxTotalBytes: 0,
        cssLinks: ["https://example.com/a.css"],
      });
      expect(oldWarnings).toContain("CSS 跳过（超出总字节预算 0 B）：https://example.com/a.css");

      const newWarnings: string[] = [];
      await downloadArchiveResources({
        ...base,
        warnings: newWarnings,
        maxTotalBytes: 0,
        budgetTotalBytes: 1000,
        cssLinks: ["https://example.com/b.css"],
      });
      expect(newWarnings).toContain("CSS 跳过（超出剩余额度 0 B / 资源总预算 1000 B）：https://example.com/b.css");

      const sameWarnings: string[] = [];
      await downloadArchiveResources({
        ...base,
        warnings: sameWarnings,
        maxTotalBytes: 0,
        budgetTotalBytes: 0,
        cssLinks: ["https://example.com/c.css"],
      });
      // 两者相等（没设整站预算）时不该出现「剩余额度 / 总预算」的重复表述
      expect(sameWarnings).toContain("CSS 跳过（超出总字节预算 0 B）：https://example.com/c.css");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});