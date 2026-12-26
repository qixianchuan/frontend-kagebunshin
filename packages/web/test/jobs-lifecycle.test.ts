import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { startTestListener } from "../../../scripts/lib/test-listener";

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
  base = await startTestListener(
    async () => {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    (url) => [url],
    () => new Promise<void>((r) => server.close(() => r())),
  );
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(root, { recursive: true, force: true });
});

const get = (p: string) => fetch(base + p);

const mkJob = (id: string, status: string, createdAt: string) => ({
  id, url: "https://x.test", status, seq: 1, createdAt, updatedAt: createdAt,
  message: "", steps: [], events: [], running: false,
});

describe("磁盘回退：重启后产物仍可访问（R59）", () => {
  it("启动恢复只登记证据完整的已完成任务，供列表和详情继续打开", async () => {
    const id = "20261203121111-abcdef02";
    const jobDir = path.join(root, id);
    await mkdir(path.join(jobDir, "out", "css"), { recursive: true });
    await mkdir(path.join(jobDir, "shots"), { recursive: true });
    await writeFile(path.join(jobDir, "capture.json"), JSON.stringify({
      meta: {
        url: "https://x.test/page",
        capturedAt: "2026-12-03T12:11:11.000Z",
        viewport: { width: 1440, height: 900 },
        scrollHeight: 900,
      },
    }));
    await writeFile(path.join(jobDir, "out", "report.json"), JSON.stringify({
      contentGate: { pass: false, failures: ["缺字"], version: 2 },
      total: 97.5,
      grade: "优秀",
      breakdown: { visual: 0.98, structure: 0.94 },
    }));
    await writeFile(path.join(jobDir, "out", "kage.manifest.json"), JSON.stringify({
      file: "index.html",
      css: "css/style.css",
    }));
    for (const file of [
      "out/index.html",
      "out/css/style.css",
      "out/render.png",
      "out/diff.png",
      "shots/1440.png",
    ]) await writeFile(path.join(jobDir, file), "fixture");

    const incompleteId = "20261203121112-abcdef03";
    await mkdir(path.join(root, incompleteId, "out"), { recursive: true });
    await writeFile(path.join(root, incompleteId, "capture.json"), JSON.stringify({ meta: { url: "https://x.test" } }));
    await writeFile(path.join(root, incompleteId, "out", "report.json"), JSON.stringify({ total: 90, grade: "优秀", breakdown: { visual: 0.9, structure: 0.9 } }));

    const jobs = mod.__getJobs() as Map<string, unknown>;
    jobs.clear(); // 模拟进程重启后的空内存表
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = await mod.listenWebServer(0, "127.0.0.1");
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(jobs.size).toBe(1); // 必须由真实启动入口恢复，不手工调用恢复函数
    const restored = (await (await get(`/api/jobs/${id}`)).json()) as {
      status: string;
      score: { total: number; pixel: number | null };
      artifacts: { html?: string };
      singlePage?: boolean;
    };
    expect(restored.status).toBe("S4");
    expect(restored).toMatchObject({ mode: "rebuild", gate: { pass: false, failures: ["缺字"] } });
    expect(restored.score).toMatchObject({ total: 97.5, pixel: null });
    expect(restored.artifacts.html).toBe("out/index.html");
    expect((await get(`/files/${id}/${restored.artifacts.html}`)).status).toBe(200);
    expect((await get(`/api/jobs/${id}/download`)).status).toBe(200);
    expect(await (await get(`/api/jobs/${id}`)).text()).not.toContain(jobDir);
    const sse = await fetch(`${base}/api/jobs/${id}/events`, { headers: { "Last-Event-ID": "999" } });
    const sseText = await sse.text().catch(() => "");
    expect(sseText).toContain(`"id":"${id}"`);
    expect(sseText).toContain('"status":"S4"');
    expect(sseText).not.toContain("recovered");
    expect(sseText).not.toContain("jobDir");
    expect(restored.singlePage).toBe(true);

    const listed = (await (await get("/api/jobs")).json()) as { jobs: Array<{ id: string }> };
    expect(listed.jobs.map((job) => job.id)).toContain(id);
    expect(listed.jobs.map((job) => job.id)).not.toContain(incompleteId);
    expect(await mod.restoreCompletedJobsFromDisk()).toBe(0); // 幂等，不覆盖内存任务
    const reportPath = path.join(jobDir, "out", "report.json");
    const score = { total: 97.5, grade: "优秀", breakdown: { visual: 0.98, structure: 0.94 } };
    jobs.clear();
    await writeFile(reportPath, JSON.stringify({ ...score, contentGate: { pass: "false", failures: [] } }));
    expect(await mod.restoreCompletedJobsFromDisk()).toBe(0);
    await writeFile(reportPath, JSON.stringify(score));
    expect(await mod.restoreCompletedJobsFromDisk()).toBe(1);
    expect(jobs.get(id)).not.toHaveProperty("gate");
    jobs.clear();
    await writeFile(path.join(jobDir, "out", "kage.manifest.json"), JSON.stringify({ file: "../capture.json" }));
    expect(await mod.restoreCompletedJobsFromDisk()).toBe(0); // 清单越界不可恢复
    await writeFile(path.join(jobDir, "out", "kage.manifest.json"), JSON.stringify({ file: "index.html", css: "missing.css" }));
    expect(await mod.restoreCompletedJobsFromDisk()).toBe(0); // 缺样式不能称完整
    jobs.clear();
  });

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
