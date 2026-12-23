import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startTestListener } from "../../../scripts/lib/test-listener";

/**
 * 第 143 轮：Web 重建路线（mode=rebuild）取消的真实服务集成测试。
 *
 * 第 121 轮的取消测试走的是默认 archive 路线；重建路线的 `runCapture()` 当时没接 signal，
 * 取消后只能干等采集自然结束（素材下载单张超时 15s、失败还重试一次）。
 * 本测试用本地慢素材站点（服务端 downloadAssets 请求挂起不响应）证明：
 * 重建任务在「素材下载在途」时被取消 → 任务迅速 FAILED/CANCELLED（远早于 15s 素材超时），
 * 且不写出 capture.json（取消的产物不算完成）。
 */

let root = "";
let target: Server;
let targetUrl = "";
let web: Server;
let base = "";

const ENV_KEYS = ["KAGE_JOBS_ROOT", "KAGE_TRIAL_ALLOW_LOOPBACK", "KAGE_WEB_MAX_CONCURRENCY"] as const;
const savedEnv: Record<string, string | undefined> = {};

let assetHits = 0;
let assetWaiters: Array<() => void> = [];
const markAssetRequested = (): void => {
  assetHits++;
  const ws = assetWaiters;
  assetWaiters = [];
  for (const w of ws) w();
};
const waitForAssetRequest = (timeoutMs: number): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (assetHits > 0) {
      resolve();
      return;
    }
    const t = setTimeout(() => reject(new Error("等待服务端素材下载请求超时")), timeoutMs);
    assetWaiters.push(() => {
      clearTimeout(t);
      resolve();
    });
  });

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error("等待条件超时");
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "kage-webrebuild-r143-"));
  // 慢素材站点：
  // - `/` 返回带 <img src="/slow.png"> 的页面
  // - 浏览器加载图片（Sec-Fetch-Dest: image）→ 立刻给 4x4 小图，不卡住 load/networkidle
  // - 服务端 downloadAssets 的请求没有 Sec-Fetch-* 头 → 挂住不响应，等取消把在途 fetch 中止
  target = createServer((req, res) => {
    const u = req.url ?? "/";
    if (u === "/" || u === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        '<!DOCTYPE html><html><head><title>rebuild-cancel-r143</title></head><body><h1>重建取消</h1><img src="/slow.png" alt="slow"></body></html>',
      );
      return;
    }
    if (u === "/slow.png") {
      const dest = String(req.headers["sec-fetch-dest"] ?? "");
      if (dest) {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>');
        return;
      }
      markAssetRequested();
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", () => r()));
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/`;

  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.KAGE_JOBS_ROOT = root;
  process.env.KAGE_TRIAL_ALLOW_LOOPBACK = "1";
  process.env.KAGE_WEB_MAX_CONCURRENCY = "2";
  const mod = await import("../src/server");
  web = mod.createWebServer();
  base = await startTestListener(
    async () => {
      await new Promise<void>((r) => web.listen(0, "127.0.0.1", () => r()));
      return `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
    },
    (url) => [url],
    () =>
      new Promise<void>((resolve) => {
        (web as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
        web.close(() => resolve());
      }),
  );
}, 60_000);

afterAll(async () => {
  (web as unknown as { closeAllConnections?: () => void } | undefined)?.closeAllConnections?.();
  await new Promise<void>((r) => web?.close(() => r()));
  (target as unknown as { closeAllConnections?: () => void } | undefined)?.closeAllConnections?.();
  await new Promise<void>((r) => target?.close(() => r()));
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await rm(root, { recursive: true, force: true });
}, 30_000);

const post = (p: string, body?: unknown) =>
  fetch(base + p, {
    method: "POST",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });

interface JobView {
  id: string;
  status: string;
  message: string;
  failure?: { code?: string };
}

describe("第 143 轮：Web 重建路线取消（真实服务）", () => {
  it(
    "mode=rebuild 任务在素材下载在途时取消 → 迅速 FAILED/CANCELLED，且不写 capture.json",
    async () => {
      const r = await post("/api/jobs", { url: targetUrl, mode: "rebuild" });
      expect(r.status).toBe(201);
      const created = (await r.json()) as { id: string; mode: string };
      expect(created.mode).toBe("rebuild");
      expect(created.id).toMatch(/^\d{14}-[0-9a-f]{8}$/);

      // 等采集真正进入「服务端下载素材」阶段（浏览器自己取图不会触发这个信号）
      await waitForAssetRequest(30_000);

      const t0 = Date.now();
      const c = await post(`/api/jobs/${created.id}/cancel`);
      expect(c.status).toBe(200);
      const failed = await waitFor(async () => {
        const rr = await fetch(`${base}/api/jobs/${created.id}`);
        const j = (await rr.json()) as JobView;
        return j.status === "FAILED" ? j : null;
      }, 10_000);
      const elapsed = Date.now() - t0;
      expect(failed.failure?.code).toBe("CANCELLED");
      expect(failed.message).toBe("已取消");
      // 取消接入前只能等单张素材超时（默认 15s）+ 重试；这里必须明显更快
      expect(elapsed).toBeLessThan(8000);

      // 取消后不写 capture.json：半成品不算完成
      await expect(stat(path.join(root, created.id, "capture.json"))).rejects.toThrow();
    },
    60_000,
  );
});