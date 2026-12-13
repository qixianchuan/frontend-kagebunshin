import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

/**
 * Web 工作台 HTTP 层测试（此前为 0 覆盖：只有 job-state / zip 的单测）。
 *
 * 重点覆盖**坏输入与越界访问**两类 —— 它们不走正常 UI 路径，人工点不出来：
 * - `/files/:id/%` 非法百分号编码：旧实现冒到顶层 catch → 500（把客户端错误记成服务端故障）
 * - `/files/:id/%2e%2e%2f…` 跨任务读：旧实现以 JOBS_ROOT 为根，任意任务 id 可读别的任务文件
 * - POST 非法 JSON：旧实现 500，应为 400
 */

import { startTestListener } from "../../../scripts/lib/test-listener";

let root = "";
let server: Server;
let base = "";
let jobs: Map<string, unknown>;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "kage-web-"));
  // JOBS_ROOT 在模块加载时读取，必须先设 env 再动态 import
  process.env.KAGE_JOBS_ROOT = root;
  const mod = await import("../src/server");
  jobs = mod.__getJobs() as Map<string, unknown>;
  server = mod.createWebServer();
  base = await startTestListener(
    async () => {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }, url => [url], () => new Promise<void>(resolve => server.close(() => resolve())),
  );

  // 造两个任务目录：a 有产物，b 是「别的任务」（越界目标）
  await mkdir(path.join(root, "a"), { recursive: true });
  await writeFile(path.join(root, "a", "hello.txt"), "hi");
  await mkdir(path.join(root, "b"), { recursive: true });
  await writeFile(path.join(root, "b", "secret.txt"), "SECRET");
  jobs.set("a", {
    id: "a",
    url: "https://example.com",
    status: "done",
    seq: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    message: "",
    steps: [],
    events: [],
    running: false,
    jobDir: path.join(root, "a"),
  });
});

afterAll(async () => {
  jobs?.delete("a");
  await new Promise<void>((r) => server?.close(() => r()));
  await rm(root, { recursive: true, force: true });
});

const get = (p: string) => fetch(base + p);
const post = (p: string, body: string) =>
  fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body });

describe("GET 路由", () => {
  it("/api/jobs 返回列表", async () => {
    const r = await get("/api/jobs");
    expect(r.status).toBe(200);
    const j = (await r.json()) as { jobs: unknown[] };
    expect(Array.isArray(j.jobs)).toBe(true);
  });

  it("不存在的任务 → 404（详情/事件/下载三条路由一致）", async () => {
    for (const p of ["/api/jobs/nope", "/api/jobs/nope/events", "/api/jobs/nope/download"]) {
      expect((await get(p)).status).toBe(404);
    }
  });

  it("已存在任务 → 200", async () => {
    const r = await get("/api/jobs/a");
    expect(r.status).toBe(200);
    const j = (await r.json()) as { id: string };
    expect(j.id).toBe("a");
  });

  it("首页返回 HTML（静态文件）", async () => {
    const r = await get("/");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
  });
});

describe("POST /api/jobs 入参校验", () => {
  it("缺 url → 400", async () => {
    expect((await post("/api/jobs", "{}")).status).toBe(400);
  });

  it("非 http(s) 协议 → 400（复用 core 的准入校验）", async () => {
    expect((await post("/api/jobs", JSON.stringify({ url: "file:///etc/passwd" }))).status).toBe(400);
  });

  it("非法 JSON → 400（旧实现 500，把客户端错误记成服务端故障）", async () => {
    const r = await post("/api/jobs", "{not json");
    expect(r.status).toBe(400);
    const j = (await r.json()) as { error: string };
    expect(j.error).toContain("JSON");
  });
});

describe("GET /files/:id/* 文件服务", () => {
  it("任务内的文件正常返回", async () => {
    const r = await get("/files/a/hello.txt");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("hi");
  });

  it("非法百分号编码 → 400（旧实现抛 URIError → 500）", async () => {
    for (const bad of ["/files/a/%", "/files/a/%E0%A4%A", "/files/a/%zz"]) {
      expect((await get(bad)).status).toBe(400);
    }
  });

  it("编码的 ../ 不能跨任务读（旧实现以 JOBS_ROOT 为根，可以读到）", async () => {
    const r = await get("/files/a/%2e%2e%2fb%2fsecret.txt");
    expect(r.status).toBe(403);
    expect(await r.text()).not.toContain("SECRET");
  });

  it("绝对路径也被拒绝", async () => {
    expect((await get(`/files/a/${encodeURIComponent(path.join(root, "b", "secret.txt"))}`)).status).toBe(403);
  });

  it("任务内不存在的文件 → 404", async () => {
    expect((await get("/files/a/nope.txt")).status).toBe(404);
  });
});

describe("POST /api/jobs · 请求体上限（审计 R39）", () => {
  it("2MB 请求体 → 413（旧实现全量读入后才报 URL/JSON 错误）", async () => {
    const body = JSON.stringify({ url: "https://example.com", pad: "a".repeat(2 * 1024 * 1024) });
    const r = await post("/api/jobs", body);
    expect(r.status).toBe(413);
    const j = (await r.json()) as { error: string };
    expect(j.error).toContain("上限");
  });

  it("上限内的小请求仍走正常校验（400，不是 413）", async () => {
    const r = await post("/api/jobs", JSON.stringify({ url: "x", pad: "a".repeat(1024) }));
    expect(r.status).toBe(400);
  });
});


describe("GET /files/:id/* · MIME 与 CLI 预览一致（R43，自包含）", () => {
  it("webp / woff2 不再返回 application/octet-stream（与 CLI 预览同一张表）", async () => {
    const { mkdtemp: mk, mkdir: md, writeFile: wf, rm: rmrf } = await import("node:fs/promises");
    const dir = await mk(path.join(os.tmpdir(), "kage-mime-"));
    const prev = process.env.KAGE_JOBS_ROOT;
    process.env.KAGE_JOBS_ROOT = dir;
    try {
      const mod = await import("../src/server");
      const jobs2 = mod.__getJobs() as Map<string, unknown>;
      const srv = mod.createWebServer();
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
      const b = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      await md(path.join(dir, "a"), { recursive: true });
      await wf(path.join(dir, "a", "pic.webp"), Buffer.from([0x52, 0x49, 0x46, 0x46]));
      await wf(path.join(dir, "a", "f.woff2"), Buffer.from([0x77, 0x4f, 0x46, 0x32]));
      jobs2.set("a", { id: "a", url: "x", status: "S4", seq: 1, createdAt: "", updatedAt: "", message: "", steps: [], events: [], running: false, jobDir: path.join(dir, "a") });
      try {
        for (const [file, want] of [["pic.webp", "image/webp"], ["f.woff2", "font/woff2"]] as const) {
          const r = await fetch(`${b}/files/a/${file}`);
          expect(r.status).toBe(200);
          expect(r.headers.get("content-type")).toContain(want);
        }
      } finally {
        jobs2.delete("a");
        await new Promise<void>((r) => srv.close(() => r()));
      }
    } finally {
      if (prev === undefined) delete process.env.KAGE_JOBS_ROOT;
      else process.env.KAGE_JOBS_ROOT = prev;
      await rmrf(dir, { recursive: true, force: true });
    }
  });
});

describe("GET /api/jobs · 不泄漏内部字段（R47）", () => {
  it("响应里没有 jobDir 绝对路径", async () => {
    const mod = await import("../src/server");
    const jobs2 = mod.__getJobs() as Map<string, unknown>;
    jobs2.set("leak", {
      id: "leak", url: "https://x", status: "S4", seq: 1,
      createdAt: "", updatedAt: "", message: "", steps: [], events: [], running: false,
      jobDir: "C://Users//ASUS//Desktop//secret-job-dir",
    });
    try {
      const r = await get("/api/jobs");
      const body = await r.text();
      expect(body).not.toContain("jobDir");
      expect(body).not.toContain("secret-job-dir");
      // 详情接口同样不能漏
      const d = await (await get("/api/jobs/leak")).text();
      expect(d).not.toContain("jobDir");
      expect(d).not.toContain("secret-job-dir");
    } finally {
      jobs2.delete("leak");
    }
  });
});
