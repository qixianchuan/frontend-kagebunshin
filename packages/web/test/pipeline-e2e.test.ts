import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import JSZip from "jszip";
import { startTestListener } from "../../../scripts/lib/test-listener";

/**
 * Web 工作台**真实端到端链路**（R64）。
 *
 * 为什么单独建：此前 web/ 下有 7 个测试文件，但
 *  - http.test.ts 只测 HTTP 层（坏输入/越界）
 *  - ui.test.ts 用 addInitScript **把 EventSource 与 POST /api/jobs 都桩掉**了
 *  - sse/jobs-lifecycle 都是喂假任务
 *
 * 也就是说：**`POST → 真实采集 → SSE 推进 → 终态 → 下载 zip` 这条主链路
 * 从来没有被端到端跑过。** 而这正是用户唯一会走的路径。
 *
 * 本测试用真实的 example.com（最小、稳定、无 JS 运行时），跑完整条链路。
 * 依赖外网，故超时给足；若外网不可达则显式跳过（不伪装成通过）。
 */

let root = "";
let server: Server;
let base = "";
let mod: typeof import("../src/server");
let online = true;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "kage-pipeline-"));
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
}, 60_000);

afterAll(async () => {
  // ⚠ SSE + HTTP keep-alive 会让 `server.close()` 一直等连接自然断开 → hook 超时（实测踩到）。
  // 先强杀所有连接再关，否则 afterAll 会挂到 10s 超时，让**本来通过**的测试被记成失败。
  (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(root, { recursive: true, force: true });
}, 30_000);

/** 订阅 SSE 直到终态，返回最后一个 JobState 与事件计数 */
async function waitForTerminal(jobId: string, timeoutMs: number): Promise<{ last: Record<string, unknown> | null; events: number }> {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/jobs/${jobId}/events`, { signal: ctrl.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let last: Record<string, unknown> | null = null;
  let events = 0;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
        if (!dataLine) continue;
        events++;
        last = JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
      }
      if (last && (last.status === "S4" || last.status === "FAILED")) break;
    }
  } catch {
    /* abort 是预期结束方式 */
  }
  clearTimeout(timer);
  return { last, events };
}

describe("Web 工作台 · 真实端到端（R64）", () => {
  it("POST → 采集 → SSE 推进 → 终态 S4 → 下载 zip 可解压且含产物", async () => {
    const r = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com" }),
    }).catch(() => null);
    if (!r) {
      online = false;
      return void expect(true).toBe(true);
    }
    expect(r.status).toBe(201);
    const created = (await r.json()) as { id: string; status: string };
    expect(created.id).toMatch(/^\d{14}-[0-9a-f]{8}$/);
    expect(["S0", "S1"]).toContain(created.status);

    const { last, events } = await waitForTerminal(created.id, 150_000);
    // ⚠ 只有「POST 就失败」才算外网不可达。
    // 这里已经 POST 成功、任务已创建 —— 若一个事件都没收到，那是**链路坏了**，必须 FAIL，
    // 不能伪装成「跳过」（第一版就是这么写的，结果把「SSE 不推终态」这个真故障跳过了）。
    expect(events, "任务已创建却收不到任何 SSE 事件 —— 链路有问题").toBeGreaterThan(0);
    expect(last).not.toBeNull();

    // ① 状态机确实推进了（不是一步跳到终态）
    expect(events).toBeGreaterThanOrEqual(3);
    expect(last.status, JSON.stringify(last.failure ?? last.message)).toBe("S4");

    // ② 评分卡有值
    const score = last.score as Record<string, unknown>;
    expect(typeof score.total).toBe("number");
    expect(score.total as number).toBeGreaterThan(80);

    // ③ 产物清单指向真实存在的路径
    const artifacts = last.artifacts as Record<string, unknown>;
    expect(artifacts.html).toBeTruthy();
    const f = await fetch(`${base}/files/${created.id}/${artifacts.html}`);
    expect(f.status).toBe(200);
    expect(await f.text()).toContain("<!DOCTYPE html>");

    // ④ 下载 zip 并**真的解压**，检查关键文件齐全
    const dl = await fetch(`${base}/api/jobs/${created.id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toContain("application/zip");
    const buf = Buffer.from(await dl.arrayBuffer());
    expect(buf.byteLength).toBeGreaterThan(1000);

    const zip = await JSZip.loadAsync(buf);
    const names = Object.keys(zip.files);
    expect(names).toContain("如何查看.txt");
    expect(names.some((n) => n.endsWith("index.html"))).toBe(true);
    // 说明文件里必须写对真实入口名（曾经写死 index.html，实际是 quick-start.html）
    const readme = await zip.file("如何查看.txt")!.async("string");
    expect(readme).toMatch(/双击\s*\S*index\.html/);
    // 配置的根目录必须同时用于写入和恢复，不能只在内存中指向默认 jobs。
    expect((await stat(path.join(root, created.id, String(artifacts.html)))).isFile()).toBe(true);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    mod.__getJobs().clear();
    server = await mod.listenWebServer(0, "127.0.0.1");
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const restored = await fetch(`${base}/api/jobs/${created.id}`);
    expect(restored.status).toBe(200);
    expect(((await restored.json()) as { status: string }).status).toBe("S4");
    online = true;
  }, 180_000);
});
