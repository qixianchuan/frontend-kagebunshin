import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleRequest, type HttpRouteDeps } from "../src/http-routes";
import { resolveArchiveBudgets, type Job, type JobRunnerConfig } from "../src/job-runner";

/**
 * 第 137 轮：Web 任务级预算参数。
 *
 * 背景：第 136 轮把整站预算接到了环境变量 `KAGE_ARCHIVE_TOTAL_BYTES`，但工作台上
 * 每一条任务都只能用同一个部署级预算 —— 想临时给某个大站多放点额度，只能重启服务。
 *
 * 这里锁住：
 * 1. `POST /api/jobs` 接受 `maxArchiveBytes` / `maxTotalBytes`（正整数或数字字符串），写进任务并在响应里回显；
 * 2. 非法值（负数/小数/非数字/布尔）一律 400，且不建任务、不启动运行器；
 * 3. `0`/缺省/null 等价于「不覆盖服务端配置」；
 * 4. 运行器的优先级是「任务级 > 服务端配置 > 不限」。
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
    jobsRoot: path.join(process.cwd(), "jobs-routes-r137-test"),
    outDirName: "out",
    emit: () => {},
    snapshot: (job) => ({ ...job }),
    makeJobId: () => "20261218200000-bcd00001",
    resolveJobDir: () => null,
    evictOldJobs: () => {},
    startPipeline: (job) => started.push(job),
    writeSse: () => {},
  };
  return { deps, started };
}

describe("第 137 轮：POST /api/jobs 任务级预算", () => {
  it("接受正整数并写进任务、在响应里回显", async () => {
    const { deps, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(
      fakeReq(
        "POST",
        "/api/jobs",
        JSON.stringify({ url: "https://example.com/page", maxArchiveBytes: 5 * 1024 * 1024, maxTotalBytes: 1024 }),
      ),
      res,
      deps,
    );
    expect(read().status).toBe(201);
    const payload = JSON.parse(read().body) as Record<string, unknown>;
    expect(payload.maxArchiveBytes).toBe(5 * 1024 * 1024);
    expect(payload.maxTotalBytes).toBe(1024);
    const job = deps.jobs.get("20261218200000-bcd00001")!;
    expect(job.maxArchiveBytes).toBe(5 * 1024 * 1024);
    expect(job.maxTotalBytes).toBe(1024);
    expect(started).toHaveLength(1);
  });

  it("接受数字字符串（表单/查询串直接透传）", async () => {
    const { deps } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(
      fakeReq("POST", "/api/jobs", JSON.stringify({ url: "https://example.com/", maxTotalBytes: "2048" })),
      res,
      deps,
    );
    expect(read().status).toBe(201);
    expect(deps.jobs.get("20261218200000-bcd00001")!.maxTotalBytes).toBe(2048);
  });

  it.each([
    ["负数", -1],
    ["小数", 1.5],
    ["非数字", "abc"],
    ["布尔", true],
    ["超出安全整数", Number.MAX_SAFE_INTEGER + 2],
  ])("非法值（%s）返回 400，不建任务也不启动", async (_label, bad) => {
    const { deps, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(
      fakeReq("POST", "/api/jobs", JSON.stringify({ url: "https://example.com/", maxArchiveBytes: bad })),
      res,
      deps,
    );
    expect(read().status).toBe(400);
    expect(JSON.parse(read().body).error).toContain("maxArchiveBytes");
    expect(deps.jobs.size).toBe(0);
    expect(started).toHaveLength(0);
  });

  it("0 / null / 缺省都不覆盖服务端配置（任务上不留字段）", async () => {
    for (const body of [
      { url: "https://example.com/", maxArchiveBytes: 0, maxTotalBytes: 0 },
      { url: "https://example.com/", maxArchiveBytes: null },
      { url: "https://example.com/" },
    ]) {
      const { deps } = makeDeps();
      const { res, read } = fakeRes();
      await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify(body)), res, deps);
      expect(read().status).toBe(201);
      const payload = JSON.parse(read().body) as Record<string, unknown>;
      expect(payload.maxArchiveBytes).toBeUndefined();
      expect(payload.maxTotalBytes).toBeUndefined();
      const job = deps.jobs.get("20261218200000-bcd00001")!;
      expect(job.maxArchiveBytes).toBeUndefined();
      expect(job.maxTotalBytes).toBeUndefined();
    }
  });
});

describe("第 137 轮：运行器预算优先级（任务级 > 服务端配置 > 不限）", () => {
  const cfg = (patch: Partial<JobRunnerConfig> = {}): JobRunnerConfig => ({
    jobsRoot: "jobs",
    outDirName: "out",
    allowLoopback: false,
    archiveMaxPages: 6,
    archiveAssetLimit: 800,
    ...patch,
  });

  it("任务级参数覆盖服务端配置", () => {
    expect(
      resolveArchiveBudgets({ maxArchiveBytes: 900, maxTotalBytes: 90 }, cfg({ archiveMaxArchiveBytes: 100, archiveMaxTotalBytes: 10 })),
    ).toEqual({ maxArchiveBytes: 900, maxTotalBytes: 90 });
  });

  it("任务未设时回落到服务端配置", () => {
    expect(resolveArchiveBudgets({}, cfg({ archiveMaxArchiveBytes: 100, archiveMaxTotalBytes: 10 }))).toEqual({
      maxArchiveBytes: 100,
      maxTotalBytes: 10,
    });
  });

  it("两边都没设：不产生上限字段（保持不限，而不是 0）", () => {
    expect(resolveArchiveBudgets({}, cfg())).toEqual({});
  });

  it("只有一侧设置时互不影响", () => {
    expect(resolveArchiveBudgets({ maxArchiveBytes: 500 }, cfg({ archiveMaxTotalBytes: 10 }))).toEqual({
      maxArchiveBytes: 500,
      maxTotalBytes: 10,
    });
  });
});

describe("第 137 轮：前端表单只发有效预算", () => {
  const appPath = path.join(import.meta.dirname, "..", "public", "app.js");
  const app = readFileSync(appPath, "utf8");

  it("MB 输入转字节，空/0/非法返回 undefined，缺省不带字段", () => {
    expect(app).toContain("function budgetBytes(id)");
    expect(app).toMatch(/mb \* 1024 \* 1024/);
    expect(app).toContain('if (budgetArchive !== undefined) payload.maxArchiveBytes = budgetArchive;');
    expect(app).toContain('if (budgetAssets !== undefined) payload.maxTotalBytes = budgetAssets;');
  });

  it("提交中禁用预算输入，避免请求飞行中被改", () => {
    expect(app).toContain('var budgetTotal = $("budget-total");');
    expect(app).toContain("if (budgetTotal) budgetTotal.disabled = pending;");
  });

  it("index.html 有高级选项与两个预算输入", () => {
    const html = readFileSync(path.join(import.meta.dirname, "..", "public", "index.html"), "utf8");
    expect(html).toContain('id="adv-box"');
    expect(html).toContain('id="budget-total"');
    expect(html).toContain('id="budget-assets"');
  });
});