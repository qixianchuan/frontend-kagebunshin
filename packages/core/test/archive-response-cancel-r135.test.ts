import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { downloadArchiveResources, readResponseWithLimit } from "../src/capture/archive-resources";

/**
 * 第 135 轮：并行 code review 发现的连接释放修复。
 * Content-Length 预检不读 body 时也必须显式 cancel 响应流；非 2xx 资源/CSS 响应同样 cancel，
 * 避免 undici 保留未消费响应体占用连接。
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

const relFor = (absUrl: string): string => new URL(absUrl).pathname.replace(/^\/+/, "") || "index.bin";

describe("第 135 轮：未消费响应体显式 cancel", () => {
  it("readResponseWithLimit：Content-Length 超预算直接返回时调用 body.cancel，且不触碰 arrayBuffer", async () => {
    const cancel = vi.fn(async () => {});
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
    const res = {
      headers: new Headers({ "content-length": "2048" }),
      body: { cancel },
      arrayBuffer,
    } as unknown as Response;
    const r = await readResponseWithLimit(res, 1024);
    expect(r).toEqual({ ok: false, budgetExceeded: true, declaredBytes: 2048 });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it("downloadArchiveResources：404 资源响应会 cancel 响应体并如实记 fail", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-cancel-r135-"));
    try {
      const cancel = vi.fn(async () => {});
      vi.stubGlobal("fetch", async () => ({ ok: false, status: 404, headers: new Headers(), body: { cancel } }) as unknown as Response);
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: "https://example.com/",
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 10,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [{ url: "https://example.com/missing.png", kind: "image" }],
        localRelFor: relFor,
        warnings: [],
      });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(out.assets[0]).toMatchObject({ status: "fail", error: "HTTP 404" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("external CSS 404 响应同样 cancel 响应体并写 fail 资源", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-cancel-css-r135-"));
    try {
      const cancel = vi.fn(async () => {});
      vi.stubGlobal("fetch", async () => ({ ok: false, status: 404, headers: new Headers(), body: { cancel } }) as unknown as Response);
      const warnings: string[] = [];
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: "https://example.com/",
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 10,
        keepScripts: false,
        cssLinks: ["https://example.com/missing.css"],
        inlineStyles: [],
        tasks: [],
        localRelFor: relFor,
        warnings,
      });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(out.assets[0]).toMatchObject({ status: "fail", error: "HTTP 404" });
      expect(warnings.some((w) => w.includes("CSS 抓取失败 HTTP 404"))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
