import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import { createByteBudget } from "../src/util/bytes";
import type { ArchiveMetaFile } from "../src/artifacts/types";

async function sumDirBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? await sumDirBytes(full) : (await stat(full)).size;
  }
  return total;
}

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

function runCli(args: string[], timeoutMs = 30_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs"), path.join(REPO_ROOT, "packages/core/src/cli.ts"), ...args], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("CLI 子进程超时"));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * 第 133 轮：整站归档总字节预算 maxArchiveBytes / --max-archive-bytes。
 */
describe("第 133 轮：createByteBudget（纯函数）", () => {
  it("tryReserve / reserveForced / settle / release / add / adjust 与边界校验", () => {
    const unlimited = createByteBudget();
    expect(unlimited.limit).toBeUndefined();
    expect(unlimited.remaining).toBe(Infinity);
    expect(unlimited.tryReserve(100)).toBe(true);
    expect(unlimited.used).toBe(100);
    unlimited.settle(100, 60);
    expect(unlimited.used).toBe(60);
    unlimited.add(40);
    expect(unlimited.used).toBe(100);
    unlimited.adjust(-10);
    expect(unlimited.used).toBe(90);
    unlimited.release(30);
    expect(unlimited.used).toBe(60);
    expect(unlimited.overLimit).toBe(false);

    const capped = createByteBudget(100);
    expect(capped.tryReserve(80)).toBe(true);
    expect(capped.remaining).toBe(20);
    expect(capped.tryReserve(21)).toBe(false);
    expect(capped.used).toBe(80);
    capped.reserveForced(30);
    expect(capped.used).toBe(110);
    expect(capped.remaining).toBe(0);
    expect(capped.overLimit).toBe(true);
    capped.release(50);
    expect(capped.used).toBe(60);
    capped.settle(10, 25);
    expect(capped.used).toBe(75);
    capped.adjust(100);
    expect(capped.used).toBe(175);

    expect(() => createByteBudget(0)).toThrow(/字节预算/);
    expect(() => createByteBudget(Number.NaN)).toThrow(/字节预算/);
    expect(() => capped.tryReserve(-1)).toThrow(/非负有限数字/);
    expect(() => capped.adjust(Number.POSITIVE_INFINITY)).toThrow(/有限数字/);
  });
});

describe("第 133 轮：maxArchiveBytes 参数校验与 CLI", () => {
  it("库层非法 maxArchiveBytes 在创建任务目录前直接报错；CLI 非法值快速失败、帮助含新参数", async () => {
    const outRoot = await mkdtemp(path.join(os.tmpdir(), "kage-r133-invalid-"));
    try {
      for (const bad of [0, -1, 1.5, Number.NaN]) {
        await expect(
          archive({
            url: "https://example.test/",
            outRoot,
            jobId: `bad-${String(bad).replace(/[^\w-]/g, "_")}`,
            allowLoopback: true,
            maxArchiveBytes: bad,
          }),
        ).rejects.toThrow(/maxArchiveBytes 必须是 ≥1 的安全整数/);
      }
      expect(await readdir(outRoot)).toEqual([]);

      const cliBad = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-archive-bytes", "0"]);
      expect(cliBad.code).toBe(1);
      expect(cliBad.stderr + cliBad.stdout).toContain("--max-archive-bytes");
      expect(await readdir(outRoot)).toEqual([]);

      const cliMissing = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-archive-bytes"]);
      expect(cliMissing.code).toBe(1);
      expect(cliMissing.stderr + cliMissing.stdout).toContain("--max-archive-bytes");

      const help = await runCli(["--help"]);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain("--max-archive-bytes");
    } finally {
      await rm(outRoot, { recursive: true, force: true });
    }
  }, 90_000);
});

describe("第 133 轮：整站预算与归档集成", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r133-site-"));
    const site = path.join(dir, "src");
    await mkdir(site, { recursive: true });
    await writeFile(
      path.join(site, "index.html"),
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>预算测试</title><link rel="stylesheet" href="/style.css"></head><body><h1>预算测试页</h1><img src="/pic.svg" alt="pic"><a href="/page2.html">下一页</a></body></html>`,
    );
    await writeFile(path.join(site, "page2.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><title>第二页</title></head><body><h1>第二页</h1></body></html>`);
    await writeFile(path.join(site, "style.css"), `body { color: rgb(20, 30, 40); }`);
    await writeFile(path.join(site, "pic.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>`);
    const handle = await serve(site, { port: 0, entry: "index.html" });
    fx = { dir, base: handle.url, close: () => handle.close() };
  }, 60_000);

  afterAll(async () => {
    await fx.close().catch(() => {});
    await rm(fx.dir, { recursive: true, force: true });
  });

  it("预算极小：入口页 HTML/内容快照强制保留，跳过截图与资源并记录 byteBudget", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-tiny"),
      jobId: "20261218120000-aaaa0001",
      allowLoopback: true,
      verifyViewports: [],
      settleMs: 80,
      maxArchiveBytes: 1,
    });
    expect(out.pages).toHaveLength(1);
    expect(existsSync(out.htmlPath)).toBe(true);
    expect(out.entryShot).toBeUndefined();
    const bb = out.byteBudget!;
    expect(bb.limit).toBe(1);
    expect(bb.usedBytes).toBeGreaterThan(1);
    expect(bb.skippedShots).toBe(1);
    expect(bb.skippedPages).toBe(0);
    expect(bb.skippedResources).toBeGreaterThanOrEqual(1);
    expect(out.assets.some((a) => a.status === "skipped" && a.error === "超过总字节预算")).toBe(true);
    expect(existsSync(path.join(out.siteDir, "style.css"))).toBe(false);
    expect(out.warnings.some((w) => w.includes("截图跳过：达到归档总字节预算"))).toBe(true);
    expect(out.warnings.some((w) => w.includes("归档总字节预算 1 B 已超出"))).toBe(true);
    expect(out.warnings.some((w) => w.includes("个资源未下载"))).toBe(true);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.byteBudget).toEqual(bb);
    expect(meta.entryShot).toBeNull();
  }, 120_000);

  it("预算不足时停止多页 BFS：仅归档入口页，crawl.remaining 与 skippedPages 一致", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-multi-tiny"),
      jobId: "20261218120000-aaaa0002",
      allowLoopback: true,
      maxPages: 3,
      useSitemap: false,
      verifyViewports: [],
      settleMs: 80,
      maxArchiveBytes: 1,
    });
    expect(out.pages).toHaveLength(1);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.crawl?.remaining).toBe(1);
    expect(meta.crawl?.sitemapSeeds).toBe(0);
    expect(meta.byteBudget?.skippedPages).toBe(1);
    expect(meta.warnings.some((w) => w.includes("停止继续抓取子页") && w.includes("因预算未归档"))).toBe(true);
    expect(existsSync(path.join(out.siteDir, "page2.html"))).toBe(false);
  }, 120_000);

  it("预算充足：byteBudget.usedBytes 等于实际写入的 HTML + 内容快照 + 截图字节，且无跳过", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-ok"),
      jobId: "20261218120000-aaaa0003",
      allowLoopback: true,
      useSitemap: false,
      verifyViewports: [],
      settleMs: 80,
      maxArchiveBytes: 5 * 1024 * 1024,
    });
    const bb = out.byteBudget!;
    expect(bb.limit).toBe(5 * 1024 * 1024);
    expect(bb.skippedShots).toBe(0);
    expect(bb.skippedPages).toBe(0);
    expect(bb.skippedResources).toBe(0);
    expect(bb.usedBytes).toBeLessThanOrEqual(bb.limit);
    const p = out.pages[0]!;
    expect(p.shot).toBeTruthy();
    expect(p.content).toBeTruthy();
    const actual =
      (await sumDirBytes(path.join(out.dir, "site"))) +
      (await sumDirBytes(path.join(out.dir, "content"))) +
      (await sumDirBytes(path.join(out.dir, "shots")));
    expect(bb.usedBytes).toBe(actual);
    const meta = JSON.parse(await readFile(path.join(out.dir, "archive.meta.json"), "utf8")) as ArchiveMetaFile;
    expect(meta.byteBudget).toEqual(bb);
  }, 120_000);
});