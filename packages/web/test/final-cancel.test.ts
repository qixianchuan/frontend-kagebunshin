import { expect, it, vi } from "vitest";
import { createJob } from "../src/job-state";
import { runPipeline, type RunnableJob } from "../src/job-runner";

// 把取消精确放在最后一次报告读取内，不依赖定时器碰撞。
const controller = vi.hoisted(() => new AbortController());
vi.mock("@kage/core", async (original) => ({
  ...await original<typeof import("@kage/core")>(),
  preflight: async () => ({ ok: true }),
  runCapture: async () => ({ dir: "job", result: { nodes: [], meta: { scrollHeight: 10 } } }),
  runBuild: async () => ({ renderedCount: 0, htmlPath: "job/out/index.html" }),
  verifyJob: async () => ({ score: 90, report: { total: 90, grade: "优秀", breakdown: { visual: 1, structure: 1 } } }),
}));
vi.mock("node:fs/promises", async (original) => ({
  ...await original<typeof import("node:fs/promises")>(),
  readFile: async (file: string) => {
    if (String(file).endsWith("report.json")) controller.abort();
    return "{}";
  },
}));

it("读取最终报告时受理取消，不发送完成快照", async () => {
  const job: RunnableJob = { ...createJob("20261226000000-abcdef12", "https://example.com"), mode: "rebuild", running: false, abort: controller };
  const statuses: string[] = [];
  await runPipeline(job, { jobsRoot: "jobs", outDirName: "out", allowLoopback: false, archiveMaxPages: 6, archiveAssetLimit: 800 }, j => statuses.push(j.status));
  expect(controller.signal.aborted).toBe(true);
  expect(statuses).not.toContain("S4");
  expect(job).toMatchObject({ status: "FAILED", failure: { code: "CANCELLED" }, running: false });
});
