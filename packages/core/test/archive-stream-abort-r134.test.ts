import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serve } from "../src/capture/serve";
import { downloadArchiveResources, readResponseWithLimit } from "../src/capture/archive-resources";

/**
 * 第 134 轮：归档资源预算流式早停与 Content-Length 预判。
 *
 * 验证目标：
 * 1. Content-Length 声明超预算时不读 body，直接判预算不足；
 * 2. 未声明长度时按块累计，超预算立即 cancel 流并返回 budgetExceeded；
 * 3. 资源下载遇到超大资源会记 skipped=超过总字节预算，不再整包读进内存、不占用预算；
 * 4. 超时/AbortError 不再被误当协作取消，而是按普通瞬时失败记录（可重试一次）。
 */

const relFor = (absUrl: string): string => {
  const p = new URL(absUrl).pathname.replace(/^\/+/, "");
  return p || "index.bin";
};

async function makeFixture(): Promise<{ dir: string; base: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kage-archive-stream-r134-"));
  const src = path.join(dir, "src");
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, "big.png"), Buffer.alloc(64 * 1024, 0x41));
  await writeFile(path.join(src, "small.png"), Buffer.from([1, 2, 3, 4]));
  await writeFile(path.join(src, "big.css"), ".a{color:red}\n".repeat(40), "utf8");
  await writeFile(path.join(src, "index.html"), "<!DOCTYPE html><html></html>", "utf8");
  const handle = await serve(src, { port: 0, entry: "index.html" });
  return { dir, base: handle.url, close: () => handle.close() };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("第 134 轮：归档资源流式早停（archive-resources）", () => {
  it("readResponseWithLimit：Content-Length 已超预算时完全不读 body；未声明长度时流式累计并 cancel；恰好等于预算允许", async () => {
    const declared = new Response("x".repeat(100), { headers: { "content-length": "100" } });
    const r1 = await readResponseWithLimit(declared, 10);
    expect(r1).toEqual({ ok: false, budgetExceeded: true, declaredBytes: 100 });
    // 第 135 轮起预检命中会显式 cancel 响应流以释放连接（Fetch 规范下 bodyUsed 置 true，但不读取内容）
    expect(declared.bodyUsed).toBe(true);

    let cancelled = false;
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(8).fill(pulls));
      },
      cancel() {
        cancelled = true;
      },
    });
    const chunked = new Response(stream);
    const r2 = await readResponseWithLimit(chunked, 10);
    expect(r2).toEqual({ ok: false, budgetExceeded: true });
    expect(cancelled).toBe(true);

    const exact = new Response(new Uint8Array(10).fill(7));
    const r3 = await readResponseWithLimit(exact, 10);
    expect(r3.ok).toBe(true);
    if (r3.ok) expect(r3.buf.length).toBe(10);

    const unlimited = new Response(new Uint8Array(12).fill(3));
    const r4 = await readResponseWithLimit(unlimited);
    expect(r4.ok).toBe(true);
    if (r4.ok) expect(r4.buf.length).toBe(12);
  });

  it("本地 serve 集成：超大资源被 skipped=超过总字节预算 且不写盘，小资源仍可使用剩余预算成功保存", async () => {
    const fx = await makeFixture();
    try {
      const siteDir = path.join(fx.dir, "site");
      await mkdir(siteDir, { recursive: true });
      const warnings: string[] = [];
      const out = await downloadArchiveResources({
        siteDir,
        finalUrl: fx.base,
        userAgent: "kage-test",
        allowLoopback: true,
        assetLimit: 50,
        maxTotalBytes: 4,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [
          { url: `${fx.base}/big.png`, kind: "image" },
          { url: `${fx.base}/small.png`, kind: "image" },
        ],
        localRelFor: relFor,
        warnings,
      });
      const big = out.assets.find((a) => a.url.endsWith("/big.png"));
      const small = out.assets.find((a) => a.url.endsWith("/small.png"));
      expect(big).toMatchObject({ status: "skipped", error: "超过总字节预算" });
      expect(big?.localPath).toBeUndefined();
      expect(small).toMatchObject({ status: "ok", bytes: 4 });
      expect(out.totalBytes).toBe(4);
      await expect(stat(path.join(siteDir, "big.png"))).rejects.toThrow();
      expect((await stat(path.join(siteDir, "small.png"))).size).toBe(4);
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  });

  it("external CSS 超出剩余预算：流式早停并记 skipped+warning，不写盘", async () => {
    const fx = await makeFixture();
    try {
      const siteDir = path.join(fx.dir, "site");
      await mkdir(siteDir, { recursive: true });
      const warnings: string[] = [];
      const out = await downloadArchiveResources({
        siteDir,
        finalUrl: fx.base,
        userAgent: "kage-test",
        allowLoopback: true,
        assetLimit: 50,
        maxTotalBytes: 10,
        keepScripts: false,
        cssLinks: [`${fx.base}/big.css`],
        inlineStyles: [],
        tasks: [],
        localRelFor: relFor,
        warnings,
      });
      expect(out.cssDownloaded).toBe(0);
      expect(out.totalBytes).toBe(0);
      expect(out.assets.find((a) => a.url.endsWith("/big.css"))).toMatchObject({
        status: "skipped",
        error: "超过总字节预算",
      });
      expect(warnings.some((w) => w.includes("CSS 跳过（超出总字节预算 10 B）"))).toBe(true);
      await expect(stat(path.join(siteDir, "big.css"))).rejects.toThrow();
    } finally {
      await fx.close();
      await rm(fx.dir, { recursive: true, force: true });
    }
  });

  it("无 Content-Length 的超大流在下载层被取消且不重试；超时类 AbortError 记为失败而非取消整次任务", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-archive-stream-mock-r134-"));
    try {
      let cancelCount = 0;
      let fetchCalls = 0;
      vi.stubGlobal("fetch", async () => {
        fetchCalls++;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(20).fill(1));
            controller.enqueue(new Uint8Array(20).fill(2));
            controller.close();
          },
          cancel() {
            cancelCount++;
          },
        });
        return new Response(stream, { status: 200 });
      });
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: "https://example.com/",
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 10,
        maxTotalBytes: 8,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [{ url: "https://example.com/no-length.bin", kind: "image" }],
        localRelFor: relFor,
        warnings: [],
      });
      expect(out.assets[0]).toMatchObject({ status: "skipped", error: "超过总字节预算" });
      expect(cancelCount).toBeGreaterThan(0);
      expect(fetchCalls).toBe(1);

      let abortedFetchCalls = 0;
      vi.stubGlobal("fetch", async () => {
        abortedFetchCalls++;
        const e = new Error("This operation was aborted");
        e.name = "AbortError";
        throw e;
      });
      const out2 = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: "https://example.com/",
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 10,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [{ url: "https://example.com/timeout.bin", kind: "image" }],
        localRelFor: relFor,
        warnings: [],
      });
      expect(out2.assets[0]).toMatchObject({ status: "fail" });
      expect(out2.assets[0]?.error).toMatch(/abort/i);
      expect(abortedFetchCalls).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
