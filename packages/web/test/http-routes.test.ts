import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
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
  it("非对象或非字符串地址均为客户端错误，不启动任务", async () => {
    const { deps, started } = makeDeps();
    for (const body of [null, [], 42, { url: 123 }, { url: {} }]) {
      const { res, read } = fakeRes();
      await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify(body)), res, deps);
      expect(read().status).toBe(400);
    }
    expect(deps.jobs.size).toBe(0);
    expect(started).toHaveLength(0);
  });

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

  it("GET /api/compare（第 126 轮）：缺参 400、未知任务 404、缺镜像归档 409", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kage-web-compare-"));
    try {
      const emptyDir = path.join(root, "empty-job");
      await mkdir(emptyDir, { recursive: true });
      const { deps } = makeDeps({
        resolveJobDir: (id) => (id === "empty-job" ? emptyDir : null),
      });
      const r400 = fakeRes();
      await handleRequest(fakeReq("GET", "/api/compare?a=empty-job"), r400.res, deps);
      expect(r400.read().status).toBe(400);
      expect(JSON.parse(r400.read().body).error).toContain("缺少 a/b");

      const r404 = fakeRes();
      await handleRequest(fakeReq("GET", "/api/compare?a=missing-job&b=empty-job"), r404.res, deps);
      expect(r404.read().status).toBe(404);

      const r409 = fakeRes();
      await handleRequest(fakeReq("GET", "/api/compare?a=empty-job&b=empty-job"), r409.res, deps);
      expect(r409.read().status).toBe(409);
      expect(JSON.parse(r409.read().body).error).toContain("缺少镜像归档");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("GET /api/compare（第 126 轮）：两个已完成镜像任务返回 diffArchives 报告（页面/文字/HTML 摘要）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kage-web-compare-ok-"));
    const writeJob = async (name: string, text: string): Promise<string> => {
      const dir = path.join(root, name);
      await mkdir(path.join(dir, "site"), { recursive: true });
      await mkdir(path.join(dir, "content"), { recursive: true });
      await writeFile(path.join(dir, "site", "index.html"), `<!DOCTYPE html><html><body>${text}</body></html>`);
      await writeFile(
        path.join(dir, "content", "page-1.json"),
        JSON.stringify({
          version: 1,
          text,
          original: { text, stats: { elements: 1, images: 0, links: 0, shadowRoots: 0 } },
          extractedAt: "2026-12-17T00:00:00.000Z",
        }),
      );
      await writeFile(
        path.join(dir, "archive.meta.json"),
        JSON.stringify({
          sourceUrl: "https://site.test/",
          finalUrl: "https://site.test/",
          title: "站点",
          capturedAt: "2026-12-17T00:00:00.000Z",
          htmlRel: "index.html",
          pageCount: 1,
          pages: [
            {
              requestedUrl: "https://site.test/",
              finalUrl: "https://site.test/",
              htmlRel: "index.html",
              title: "首页",
              httpStatus: 200,
              content: "content/page-1.json",
            },
          ],
          assets: [],
        }),
      );
      return dir;
    };
    try {
      const dirA = await writeJob("job-a", "旧版公告内容 首页");
      const dirB = await writeJob("job-b", "新版公告内容 首页");
      const { deps } = makeDeps({
        resolveJobDir: (id) => (id === "job-a" ? dirA : id === "job-b" ? dirB : id === "job-empty" ? path.join(root, "none") : null),
      });
      const ok = fakeRes();
      await handleRequest(fakeReq("GET", "/api/compare?a=job-a&b=job-b"), ok.res, deps);
      expect(ok.read().status).toBe(200);
      const report = JSON.parse(ok.read().body) as {
        summary: { changed: boolean; pagesChanged: string[]; pagesVisualChanged: string[] };
        pages: { status: string; htmlChanged: boolean; htmlChange?: { removedLength: number; addedLength: number } }[];
      };
      expect(report.summary.changed).toBe(true);
      expect(report.summary.pagesChanged).toEqual(["https://site.test/"]);
      expect(report.summary.pagesVisualChanged).toEqual([]);
      expect(report.pages[0]).toMatchObject({ status: "changed", htmlChanged: true });
      expect(report.pages[0]!.htmlChange?.removedLength).toBeGreaterThan(0);
      expect(report.pages[0]!.htmlChange?.addedLength).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("GET /api/compare（第 127 轮）：ignore 参数透传忽略规则（assetsIgnored/消除埋点噪声），非法/超限正则 400", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kage-web-compare-ignore-"));
    const writeJob = async (name: string, rnd: string): Promise<string> => {
      const dir = path.join(root, name);
      await mkdir(path.join(dir, "site"), { recursive: true });
      await mkdir(path.join(dir, "content"), { recursive: true });
      await writeFile(path.join(dir, "site", "index.html"), "<!DOCTYPE html><html><body>同样内容</body></html>");
      await writeFile(
        path.join(dir, "content", "page-1.json"),
        JSON.stringify({
          version: 1,
          text: "同样内容",
          original: { text: "同样内容", stats: { elements: 1, images: 0, links: 0, shadowRoots: 0 } },
          extractedAt: "2026-12-17T00:00:00.000Z",
        }),
      );
      await writeFile(
        path.join(dir, "archive.meta.json"),
        JSON.stringify({
          sourceUrl: "https://site.test/",
          finalUrl: "https://site.test/",
          title: "站点",
          capturedAt: "2026-12-17T00:00:00.000Z",
          htmlRel: "index.html",
          pageCount: 1,
          pages: [
            {
              requestedUrl: "https://site.test/",
              finalUrl: "https://site.test/",
              htmlRel: "index.html",
              title: "首页",
              httpStatus: 200,
              content: "content/page-1.json",
            },
          ],
          assets: [
            { url: `https://site.test/hm.gif?rnd=${rnd}`, status: "ok" },
            { url: "https://site.test/app.css", status: "ok" },
          ],
        }),
      );
      return dir;
    };
    try {
      const dirA = await writeJob("job-a", "1");
      const dirB = await writeJob("job-b", "2");
      const { deps } = makeDeps({ resolveJobDir: (id) => (id === "job-a" ? dirA : id === "job-b" ? dirB : null) });
      const raw = fakeRes();
      await handleRequest(fakeReq("GET", "/api/compare?a=job-a&b=job-b"), raw.res, deps);
      expect(raw.read().status).toBe(200);
      const rawReport = JSON.parse(raw.read().body) as {
        summary: { changed: boolean; assetsAdded: string[]; assetsRemoved: string[]; assetsIgnored: number };
      };
      expect(rawReport.summary.changed).toBe(true);
      expect(rawReport.summary.assetsAdded).toHaveLength(1);
      expect(rawReport.summary.assetsRemoved).toHaveLength(1);
      expect(rawReport.summary.assetsIgnored).toBe(0);

      const ignored = fakeRes();
      await handleRequest(fakeReq("GET", "/api/compare?a=job-a&b=job-b&ignore=hm%5C.gif"), ignored.res, deps);
      expect(ignored.read().status).toBe(200);
      const ignoredReport = JSON.parse(ignored.read().body) as typeof rawReport;
      expect(ignoredReport.summary.changed).toBe(false);
      expect(ignoredReport.summary.assetsAdded).toEqual([]);
      expect(ignoredReport.summary.assetsRemoved).toEqual([]);
      expect(ignoredReport.summary.assetsIgnored).toBe(2);

      const bad = fakeRes();
      await handleRequest(fakeReq("GET", "/api/compare?a=job-a&b=job-b&ignore=%28"), bad.res, deps);
      expect(bad.read().status).toBe(400);
      expect(JSON.parse(bad.read().body).error).toContain("ignore 正则非法");

      const tooLong = fakeRes();
      await handleRequest(fakeReq("GET", `/api/compare?a=job-a&b=job-b&ignore=${"a".repeat(501)}`), tooLong.res, deps);
      expect(tooLong.read().status).toBe(400);
      expect(JSON.parse(tooLong.read().body).error).toContain("500");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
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