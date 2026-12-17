import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { artifactRel, runPipeline, type JobRunnerConfig, type RunnableJob } from "../src/job-runner";
import { artifactRel as artifactRelFromServer } from "../src/server";
import { createJob } from "../src/job-state";

/**
 * 第 112 轮：Web 任务运行器测试。
 *
 * 不 mock 底层 pipeline：用 preflight 会在启动浏览器前直接拦截的非法地址，
 * 真实走一遍 runPipeline 的 S0→S1→FAILED 状态推进、StepRecord 与 failureFor 出路。
 */

const cfg: JobRunnerConfig = {
  jobsRoot: path.join(process.cwd(), "jobs-test-unused"),
  outDirName: "out",
  allowLoopback: false,
  archiveMaxPages: 6,
  archiveAssetLimit: 800,
};

function makeJob(url: string): RunnableJob {
  return { ...createJob("20261217000000-abcdef12", url), mode: "archive", running: false };
}

describe("job-runner：Web 任务运行器（第 112 轮）", () => {
  it("预检拦截非法地址：真实推进 S1→FAILED、记录 step 失败与 failureFor 出路、emit 两次", async () => {
    const job = makeJob("ftp://example.com/");
    const emitted: Array<{ status: string; seq: number }> = [];
    await runPipeline(job, cfg, (j) => emitted.push({ status: j.status, seq: j.seq }));
    expect(job.status).toBe("FAILED");
    expect(emitted.map((e) => e.status)).toEqual(["S1", "FAILED"]);
    expect(emitted.map((e) => e.seq)).toEqual([1, 2]);
    expect(job.steps).toHaveLength(1);
    expect(job.steps[0]).toMatchObject({ step: "capture", ok: false });
    expect(job.steps[0]!.finishedAt).toBeTruthy();
    expect(job.steps[0]!.detail).toBeTruthy();
    expect(job.failure?.code).toBe("CAPTURE_FAILED");
    expect(job.failure?.actionRetry).toBeTruthy();
    expect(job.failure?.actionFallback).toBeTruthy();
    expect(job.message.startsWith("失败：")).toBe(true);
    expect(job.running).toBe(false);
  });

  it("已在运行的任务不会重复触发（running=true 直接返回，不 emit）", async () => {
    const job = makeJob("https://example.com/");
    job.running = true;
    const emitted: string[] = [];
    await runPipeline(job, cfg, (j) => emitted.push(j.status));
    expect(emitted).toEqual([]);
    expect(job.status).toBe("S0");
    expect(job.running).toBe(true);
  });

  it("已设置 cancelRequested 的任务不启动（排队中取消的竞态保护）", async () => {
    const job = makeJob("https://example.com/");
    job.cancelRequested = true;
    const emitted: string[] = [];
    await runPipeline(job, cfg, (j) => emitted.push(j.status));
    expect(emitted).toEqual([]);
    expect(job.status).toBe("S0");
    expect(job.running).toBe(false);
  });

  it("运行前已 abort：真实走 S1→FAILED，code=CANCELLED、message=已取消，不再走普通失败出路", async () => {
    const job = makeJob("https://example.com/");
    const ctrl = new AbortController();
    ctrl.abort();
    job.abort = ctrl;
    const emitted: string[] = [];
    await runPipeline(job, cfg, (j) => emitted.push(j.status));
    expect(emitted).toEqual(["S1", "FAILED"]);
    expect(job.status).toBe("FAILED");
    expect(job.message).toBe("已取消");
    expect(job.failure?.code).toBe("CANCELLED");
    expect(job.failure?.actionRetry).toContain("重新提交");
    expect(job.running).toBe(false);
    expect(job.abort).toBeUndefined();
  });

  it("兼容导出与结构守卫：server 只做 HTTP/任务表，运行逻辑在 job-runner 且配置由 server 注入", () => {
    expect(artifactRelFromServer).toBe(artifactRel);
    expect(artifactRel("/job", "/job/out/zh-CN/index.html")).toBe("out/zh-CN/index.html");
    const read = (rel: string): string => readFileSync(path.resolve(__dirname, "../src", rel), "utf8");
    const server = read("server.ts");
    const runner = read("job-runner.ts");
    expect(runner).toMatch(/export interface JobRunnerConfig/);
    expect(runner).toMatch(/export async function runPipeline/);
    expect(runner).not.toMatch(/from "node:http"/);
    expect(runner).not.toMatch(/createServer\(/);
    expect(server).toMatch(/from "\.\/job-runner\.js"/);
    expect(server).toContain("runPipeline(job, RUNNER_CONFIG, emit)");
    expect(server).not.toMatch(/async function runPipeline\(/);
    expect(server).not.toMatch(/export function artifactRel\(/);
    expect(server).toMatch(/createServer\(/);
  });
});