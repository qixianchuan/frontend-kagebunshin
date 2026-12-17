import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startTestListener } from "../../../scripts/lib/test-listener";

/**
 * 第 121 轮：Web 服务真实队列/并发上限/取消集成测试。
 * 用慢响应本地站点 + 并发上限 1：第一个任务运行中，第二个必须排队 S0；
 * 取消排队任务立即 FAILED/CANCELLED；取消运行中任务经 AbortSignal 协作取消后 FAILED/CANCELLED。
 */

let root = "";
let target: Server;
let targetUrl = "";
let web: Server;
let base = "";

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
  root = await mkdtemp(path.join(os.tmpdir(), "kage-webqueue-r121-"));
  // 慢站点：让第一个任务停在 preflight 阶段，给第二个任务制造排队窗口
  target = createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!DOCTYPE html><html><head><title>slow</title></head><body><h1>慢站点内容</h1></body></html>");
    }, 400);
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", () => r()));
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/`;

  process.env.KAGE_JOBS_ROOT = root;
  process.env.KAGE_TRIAL_ALLOW_LOOPBACK = "1";
  process.env.KAGE_WEB_MAX_CONCURRENCY = "1";
  const mod = await import("../src/server");
  web = mod.createWebServer();
  base = await startTestListener(
    async () => {
      await new Promise<void>((r) => web.listen(0, "127.0.0.1", () => r()));
      return `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
    },
    (url) => [url],
    () => new Promise<void>((resolve) => web.close(() => resolve())),
  );
});

afterAll(async () => {
  await new Promise<void>((r) => web?.close(() => r()));
  await new Promise<void>((r) => target?.close(() => r()));
  await rm(root, { recursive: true, force: true });
});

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

describe("第 121 轮：Web 任务队列/并发上限/取消（真实服务）", () => {
  it("并发上限 1：第二个任务显示排队；取消排队任务立即 CANCELLED；取消运行中任务协作取消", async () => {
    const r1 = await post("/api/jobs", { url: targetUrl });
    expect(r1.status).toBe(201);
    const j1 = (await r1.json()) as { id: string };
    const running = await waitFor(async () => {
      const r = await fetch(`${base}/api/jobs/${j1.id}`);
      const j = (await r.json()) as JobView;
      return j.status === "S1" ? j : null;
    });

    const r2 = await post("/api/jobs", { url: `${targetUrl}?second=1` });
    expect(r2.status).toBe(201);
    const j2 = (await r2.json()) as { id: string; status: string };
    expect(j2.status).toBe("S0");
    const queued = await waitFor(async () => {
      const r = await fetch(`${base}/api/jobs/${j2.id}`);
      const j = (await r.json()) as JobView;
      return j.status === "S0" && j.message.includes("排队中") ? j : null;
    });
    expect(queued.message).toContain("前面还有 1 个任务");
    expect(queued.message).toContain("并发上限 1");

    // 列表接口附带队列统计
    const list = (await (await fetch(`${base}/api/jobs`)).json()) as {
      queue: { maxConcurrent: number; active: number; queued: number };
    };
    expect(list.queue).toEqual({ maxConcurrent: 1, active: 1, queued: 1 });

    // 取消排队中的第二个任务：立即 FAILED / CANCELLED
    const c2 = await post(`/api/jobs/${j2.id}/cancel`);
    expect(c2.status).toBe(200);
    const afterCancel2 = (await (await fetch(`${base}/api/jobs/${j2.id}`)).json()) as JobView;
    expect(afterCancel2.status).toBe("FAILED");
    expect(afterCancel2.message).toBe("已取消");
    expect(afterCancel2.failure?.code).toBe("CANCELLED");

    // 取消运行中的第一个任务：AbortSignal 协作取消
    expect(running.status).toBe("S1");
    const c1 = await post(`/api/jobs/${j1.id}/cancel`);
    expect(c1.status).toBe(200);
    const failed1 = await waitFor(async () => {
      const r = await fetch(`${base}/api/jobs/${j1.id}`);
      const j = (await r.json()) as JobView;
      return j.status === "FAILED" ? j : null;
    });
    expect(failed1.failure?.code).toBe("CANCELLED");
    expect(failed1.message).toBe("已取消");

    // 终态再取消 → 409
    const cAgain = await post(`/api/jobs/${j1.id}/cancel`);
    expect(cAgain.status).toBe(409);

    const stats = await waitFor(async () => {
      const r = (await (await fetch(`${base}/api/jobs`)).json()) as {
        queue: { maxConcurrent: number; active: number; queued: number };
      };
      return r.queue.active === 0 && r.queue.queued === 0 ? r.queue : null;
    });
    expect(stats).toEqual({ maxConcurrent: 1, active: 0, queued: 0 });
  }, 30_000);
});