import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

/**
 * Web 服务任务表的生命周期（R59）。
 *
 * 两个实测缺陷：
 * 1. `jobs` 只增不删 —— 每任务约 100KB（含最多 500 条 SSE 事件），长期运行会一直涨
 * 2. `jobs` 是纯内存表，**重启即空**，导致磁盘上还在的产物 `/files/...` 与 `/download` 全 404
 */
let root = "";
let server: Server;
let base = "";
let mod: typeof import("../src/server");

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "kage-jobs-"));
  process.env.KAGE_JOBS_ROOT = root;
  mod = await import("../src/server");
  server = mod.createWebServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(root, { recursive: true, force: true });
});

const mkJob = (id: string, status: string, createdAt: string) => ({
  id, url: "https://x.test", status, seq: 1, createdAt, updatedAt: createdAt,
  message: "", steps: [], events: [], running: false,
});

describe("磁盘回退：重启后产物仍可访问（R59）", () => {
  it("磁盘上存在但内存里没有的 job → /files 返回 200", async () => {
    const id = "20261203111111-abcdef01";
    await mkdir(path.join(root, id, "out"), { recursive: true });
    await writeFile(path.join(root, id, "out", "index.html"), "<h1>persisted</h1>");
    expect((mod.__getJobs() as Map<string, unknown>).has(id)).toBe(false);
    const r = await fetch(`${base}/files/${id}/out/index.html`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("persisted");
  });

  it("非法 job id 一律 404（不允许 ../../etc 拼出任意路径）", async () => {
    for (const bad of ["../../etc", "..%2f..%2fetc", "20261203111111-ABCDEF01", "abc"]) {
      const r = await fetch(`${base}/files/${encodeURIComponent(bad)}/out/index.html`);
      expect(r.status).toBe(404);
    }
  });

  it("磁盘上不存在的合法形状 id → 404", async () => {
    const r = await fetch(`${base}/files/20261203999999-ffffffff/out/index.html`);
    expect(r.status).toBe(404);
  });
});

describe("内存表上限：LRU 只淘汰终态（R59）", () => {
  it("超过 100 个后淘汰旧终态，但运行中的任务全部保留", () => {
    const jobs = mod.__getJobs() as Map<string, ReturnType<typeof mkJob>>;
    jobs.clear();
    for (let i = 0; i < 130; i++) {
      const id = `2026120${String(i).padStart(6, "0")}-aaaaaaaa`;
      jobs.set(id, mkJob(id, "S4", `2026-12-03T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`));
    }
    const running = ["20261201000000-bbbbbbbb", "20261201000001-bbbbbbbb", "20261201000002-bbbbbbbb"];
    for (const id of running) jobs.set(id, mkJob(id, "S3", "2026-12-01T00:00:00Z"));

    expect(jobs.size).toBe(133);
    mod.__evictForTest();
    expect(jobs.size).toBe(100);
    // 运行中的不能被淘汰（否则 SSE 与状态机会指向不存在的对象）
    for (const id of running) expect(jobs.has(id)).toBe(true);
    jobs.clear();
  });
});
