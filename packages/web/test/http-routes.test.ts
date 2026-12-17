import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleRequest, type HttpRouteDeps } from "../src/http-routes";
import type { Job } from "../src/job-runner";

/**
 * 第 114 轮：Web 路由处理模块测试（无网络/无浏览器）。
 * 直接调用 handleRequest + fake deps 验证请求校验、任务创建与依赖注入边界。
 */

function fakeReq(method: string, url: string, body?: string): IncomingMessage {
  const stream = body === undefined ? Readable.from([]) : Readable.from([Buffer.from(body, "utf8")]);
  return Object.assign(stream, { method, url, headers: { host: "localhost" } }) as unknown as IncomingMessage;
}

function fakeRes(): { res: ServerResponse; read: () => { status: number; body: string } } {
  let status = 0;
  let body = "";
  const res = {
    writeHead(code: number) {
      status = code;
    },
    write() {
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) body += chunk.toString();
    },
  } as unknown as ServerResponse;
  return { res, read: () => ({ status, body }) };
}

function makeDeps(overrides: Partial<HttpRouteDeps> = {}): {
  deps: HttpRouteDeps;
  emitted: Job[];
  started: Job[];
} {
  const emitted: Job[] = [];
  const started: Job[] = [];
  const deps: HttpRouteDeps = {
    jobs: new Map(),
    subscribers: new Map(),
    jobsRoot: path.join(process.cwd(), "jobs-routes-test"),
    outDirName: "out",
    emit: (job) => emitted.push(job),
    snapshot: (job) => ({ ...job }),
    makeJobId: () => "20261217000000-abcdef12",
    resolveJobDir: () => null,
    evictOldJobs: () => {},
    startPipeline: (job) => started.push(job),
    writeSse: () => {},
    ...overrides,
  };
  return { deps, emitted, started };
}

describe("http-routes：Web 路由处理模块（第 114 轮）", () => {
  it("POST /api/jobs：非法 URL 返回 400，不建任务、不 emit、不启动运行器", async () => {
    const { deps, emitted, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify({ url: "ftp://example.com/" })), res, deps);
    expect(read().status).toBe(400);
    expect(JSON.parse(read().body).error).toBeTruthy();
    expect(deps.jobs.size).toBe(0);
    expect(emitted).toEqual([]);
    expect(started).toEqual([]);
  });

  it("POST /api/jobs：合法 URL 默认 archive，创建任务并入表、emit + 异步启动运行器", async () => {
    const { deps, emitted, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify({ url: "https://example.com/page" })), res, deps);
    expect(read().status).toBe(201);
    const payload = JSON.parse(read().body) as { id: string; mode: string; status: string };
    expect(payload).toEqual({ id: "20261217000000-abcdef12", mode: "archive", status: "S0" });
    expect(deps.jobs.size).toBe(1);
    const job = deps.jobs.get(payload.id)!;
    expect(job.url).toBe("https://example.com/page");
    expect(job.mode).toBe("archive");
    expect(job.events).toEqual([]);
    expect(job.running).toBe(false);
    expect(job.jobDir).toBe(path.join(deps.jobsRoot, payload.id));
    expect(emitted).toEqual([job]);
    expect(started).toEqual([job]);
  });

  it("POST /api/jobs/:id/cancel：未知任务 404、非终态调用 cancelJob 返回 200、终态 409", async () => {
    const cancelled: string[] = [];
    const { deps } = makeDeps({
      cancelJob: (job) => {
        cancelled.push(job.id);
        job.message = "正在取消…";
        return { ok: true };
      },
    });
    const r404 = fakeRes();
    await handleRequest(fakeReq("POST", "/api/jobs/nope/cancel"), r404.res, deps);
    expect(r404.read().status).toBe(404);

    const createdAt = fakeRes();
    await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify({ url: "https://example.com/page" })), createdAt.res, deps);
    const id = "20261217000000-abcdef12";
    const r200 = fakeRes();
    await handleRequest(fakeReq("POST", `/api/jobs/${id}/cancel`), r200.res, deps);
    expect(r200.read().status).toBe(200);
    expect(JSON.parse(r200.read().body)).toMatchObject({ id, message: "正在取消…" });
    expect(cancelled).toEqual([id]);

    deps.jobs.get(id)!.status = "S4";
    const r409 = fakeRes();
    await handleRequest(fakeReq("POST", `/api/jobs/${id}/cancel`), r409.res, deps);
    expect(r409.read().status).toBe(409);
  });

  it("结构守卫：路由逻辑在 http-routes，server 只注入依赖并保留 createWebServer/兼容导出", () => {
    const read = (rel: string): string => readFileSync(path.resolve(__dirname, "../src", rel), "utf8");
    const server = read("server.ts");
    const routes = read("http-routes.ts");
    expect(routes).toMatch(/export interface HttpRouteDeps/);
    expect(routes).toMatch(/export async function handleRequest\(/);
    expect(routes).toMatch(/from "\.\/http-io\.js"/);
    expect(routes).toMatch(/safeResolve\(jobDir, rel\)/);
    expect(routes).not.toMatch(/createServer\(/);
    expect(routes).not.toMatch(/runPipeline\(/);
    expect(server).toMatch(/from "\.\/http-routes\.js"/);
    expect(server).toContain("handleRequest(req, res, HTTP_ROUTE_DEPS)");
    expect(server).not.toMatch(/async function handle\(/);
    expect(server).not.toMatch(/\/api\/jobs\/:id\/events/);
    expect(server).toMatch(/export function createWebServer\(/);
  });
});