import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleRequest, type HttpRouteDeps } from "../src/http-routes";
import { resolveArchiveLimits, type Job, type JobRunnerConfig } from "../src/job-runner";

/**
 * 第 139 轮：Web 任务级采集上限参数（最多页数 maxPages / 资源上限 assetLimit）。
 *
 * 背景：第 137 轮把两档字节预算做成了任务级参数，但「抓几页」「最多下多少资源」
 * 仍然只能改环境变量 `KAGE_ARCHIVE_MAX_PAGES` / `KAGE_ARCHIVE_ASSET_LIMIT` 并重启服务。
 * CLI 早就有 `--pages N`；临时只想抓 1 页的站（或资源特别多的站想收紧上限）在 Web 上做不到。
 *
 * 这里锁住：
 * 1. `POST /api/jobs` 接受 `maxPages`（1~50）/ `assetLimit`（1~5000），写进任务并在响应里回显；
 * 2. 非法值（越界/负数/小数/非数字/布尔）一律 400，且不建任务、不启动运行器；
 * 3. `0`/缺省/null 等价于「不覆盖服务端配置」；
 * 4. 运行器优先级「任务级 > 服务端配置」，未设时回落到 `archiveMaxPages` / `archiveAssetLimit`；
 * 5. 工作台「高级选项」有这两个输入，前端只在有效时附带字段、提交期间禁用。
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

function makeDeps(): { deps: HttpRouteDeps; started: Job[] } {
  const started: Job[] = [];
  const deps: HttpRouteDeps = {
    jobs: new Map(),
    subscribers: new Map(),
    jobsRoot: path.join(process.cwd(), "jobs-routes-r139-test"),
    outDirName: "out",
    emit: () => {},
    snapshot: (job) => ({ ...job }),
    makeJobId: () => "20261219200000-ef000001",
    resolveJobDir: () => null,
    evictOldJobs: () => {},
    startPipeline: (job) => started.push(job),
    writeSse: () => {},
  };
  return { deps, started };
}

describe("第 139 轮：POST /api/jobs 任务级采集上限", () => {
  it("接受正整数并写进任务、在响应里回显", async () => {
    const { deps, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(
      fakeReq("POST", "/api/jobs", JSON.stringify({ url: "https://example.com/page", maxPages: 3, assetLimit: 200 })),
      res,
      deps,
    );
    expect(read().status).toBe(201);
    const payload = JSON.parse(read().body) as Record<string, unknown>;
    expect(payload.maxPages).toBe(3);
    expect(payload.assetLimit).toBe(200);
    const job = deps.jobs.get("20261219200000-ef000001")!;
    expect(job.maxPages).toBe(3);
    expect(job.assetLimit).toBe(200);
    expect(started).toHaveLength(1);
  });

  it("接受数字字符串（表单/查询串直接透传）与边界值（1 / 50 / 1 / 5000）", async () => {
    for (const [body, wantPages, wantAssets] of [
      [{ maxPages: "12", assetLimit: " 600 " }, 12, 600],
      [{ maxPages: 1, assetLimit: 1 }, 1, 1],
      [{ maxPages: 50, assetLimit: 5000 }, 50, 5000],
    ] as Array<[Record<string, unknown>, number, number]>) {
      const { deps } = makeDeps();
      const { res, read } = fakeRes();
      await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify({ url: "https://example.com/", ...body })), res, deps);
      expect(read().status, JSON.stringify(body)).toBe(201);
      const job = deps.jobs.get("20261219200000-ef000001")!;
      expect(job.maxPages).toBe(wantPages);
      expect(job.assetLimit).toBe(wantAssets);
    }
  });

  it.each([
    ["maxPages 超上界 50", { url: "https://example.com/", maxPages: 51 }, "maxPages"],
    ["assetLimit 超上界 5000", { url: "https://example.com/", assetLimit: 5001 }, "assetLimit"],
    ["maxPages 负数", { url: "https://example.com/", maxPages: -1 }, "maxPages"],
    ["maxPages 小数", { url: "https://example.com/", maxPages: 1.5 }, "maxPages"],
    ["assetLimit 小数", { url: "https://example.com/", assetLimit: 2.5 }, "assetLimit"],
    ["maxPages 非数字", { url: "https://example.com/", maxPages: "abc" }, "maxPages"],
    ["maxPages 布尔", { url: "https://example.com/", maxPages: true }, "maxPages"],
    ["assetLimit 布尔", { url: "https://example.com/", assetLimit: false }, "assetLimit"],
    ["maxPages 空字符串", { url: "https://example.com/", maxPages: "" }, "maxPages"],
  ])("非法值（%s）返回 400，不建任务也不启动", async (_label, body, field) => {
    const { deps, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify(body)), res, deps);
    expect(read().status).toBe(400);
    expect(JSON.parse(read().body).error).toContain(field);
    expect(deps.jobs.size).toBe(0);
    expect(started).toHaveLength(0);
  });

  it("0 / null / 缺省都不覆盖服务端配置（任务与响应里都不留字段）", async () => {
    for (const body of [
      { url: "https://example.com/", maxPages: 0, assetLimit: 0 },
      { url: "https://example.com/", maxPages: null, assetLimit: null },
      { url: "https://example.com/" },
    ]) {
      const { deps } = makeDeps();
      const { res, read } = fakeRes();
      await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify(body)), res, deps);
      expect(read().status).toBe(201);
      const payload = JSON.parse(read().body) as Record<string, unknown>;
      expect(payload.maxPages).toBeUndefined();
      expect(payload.assetLimit).toBeUndefined();
      const job = deps.jobs.get("20261219200000-ef000001")!;
      expect(job.maxPages).toBeUndefined();
      expect(job.assetLimit).toBeUndefined();
    }
  });
});

describe("第 139 轮：运行器采集上限优先级（任务级 > 服务端配置）", () => {
  const cfg = (patch: Partial<JobRunnerConfig> = {}): JobRunnerConfig => ({
    jobsRoot: "jobs",
    outDirName: "out",
    allowLoopback: false,
    archiveMaxPages: 6,
    archiveAssetLimit: 800,
    ...patch,
  });

  it("任务级参数覆盖服务端配置", () => {
    expect(resolveArchiveLimits({ maxPages: 2, assetLimit: 50 }, cfg({ archiveMaxPages: 9, archiveAssetLimit: 1000 }))).toEqual({
      maxPages: 2,
      assetLimit: 50,
    });
  });

  it("任务未设时回落到服务端配置", () => {
    expect(resolveArchiveLimits({}, cfg({ archiveMaxPages: 12, archiveAssetLimit: 1500 }))).toEqual({
      maxPages: 12,
      assetLimit: 1500,
    });
  });

  it("只有一侧设置时另一侧仍回落服务端配置", () => {
    expect(resolveArchiveLimits({ maxPages: 1 }, cfg())).toEqual({ maxPages: 1, assetLimit: 800 });
    expect(resolveArchiveLimits({ assetLimit: 20 }, cfg())).toEqual({ maxPages: 6, assetLimit: 20 });
  });

  it("结构守卫：runPipeline 用 resolveArchiveLimits 的结果传给 runArchive（不再直接读 cfg.archiveMaxPages）", () => {
    const src = readFileSync(path.join(import.meta.dirname, "..", "src", "job-runner.ts"), "utf8");
    expect(src).toContain("export function resolveArchiveLimits(");
    expect(src).toContain("const limits = resolveArchiveLimits(job, cfg);");
    expect(src).toContain("maxPages: limits.maxPages,");
    expect(src).toContain("assetLimit: limits.assetLimit,");
  });
});

describe("第 139 轮：前端表单只发有效的采集上限", () => {
  const app = readFileSync(path.join(import.meta.dirname, "..", "public", "app.js"), "utf8");
  const html = readFileSync(path.join(import.meta.dirname, "..", "public", "index.html"), "utf8");

  it("limitInt 把输入读成正整数，空/0/非法/越界返回 undefined，缺省不带字段", () => {
    expect(app).toContain("function limitInt(id, max)");
    expect(app).toContain('var maxPages = limitInt("limit-pages", 50);');
    expect(app).toContain('var assetLimit = limitInt("limit-assets", 5000);');
    expect(app).toContain("if (maxPages !== undefined) payload.maxPages = maxPages;");
    expect(app).toContain("if (assetLimit !== undefined) payload.assetLimit = assetLimit;");
    expect(app).toMatch(/n <= 0 \|\| n > max \|\| Math\.floor\(n\) !== n/);
  });

  it("提交中禁用两个采集上限输入", () => {
    expect(app).toContain('var limitPages = $("limit-pages");');
    expect(app).toContain("if (limitPages) limitPages.disabled = pending;");
    expect(app).toContain("if (limitAssets) limitAssets.disabled = pending;");
  });

  it("index.html 高级选项里有最多页数（max=50）与资源上限（max=5000）两个输入", () => {
    expect(html).toContain('id="limit-pages"');
    expect(html).toContain('id="limit-assets"');
    expect(html).toMatch(/id="limit-pages"[^>]*max="50"/);
    expect(html).toMatch(/id="limit-assets"[^>]*max="5000"/);
  });
});