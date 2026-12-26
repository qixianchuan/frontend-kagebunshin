import { describe, expect, it } from "vitest";
import { JobQueue } from "../src/job-queue";

interface FakeJob {
  id: string;
  cancelled?: boolean;
}

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("第 121 轮：Web 任务队列 JobQueue", () => {
  it("maxConcurrent=1：第二个起排队并收到位置回调，前一个结束自动拉起下一个；cancel 移除等待者并前移位置", async () => {
    const starts: string[] = [];
    const queued: Array<[string, number]> = [];
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const q = new JobQueue<FakeJob>({
      maxConcurrent: 1,
      start: (job) => {
        starts.push(job.id);
        const d = deferred();
        gates.set(job.id, d);
        return d.promise;
      },
      onQueued: (job, position) => queued.push([job.id, position]),
    });

    expect(q.enqueue({ id: "a" })).toEqual({ queued: false, position: 0 });
    expect(q.enqueue({ id: "b" })).toEqual({ queued: true, position: 1 });
    expect(q.enqueue({ id: "c" })).toEqual({ queued: true, position: 2 });
    expect(q.enqueue({ id: "d" })).toEqual({ queued: true, position: 3 });
    await flush();
    expect(starts).toEqual(["a"]);
    expect(q.stats()).toEqual({ maxConcurrent: 1, active: 1, queued: 3 });
    expect(queued).toEqual([
      ["b", 1],
      ["c", 2],
      ["d", 3],
    ]);

    // 取消排队中的 c：d 的位置前移到 2，c 不会被启动
    expect(q.cancel("c")).toBe(true);
    expect(q.cancel("not-exist")).toBe(false);
    expect(queued[queued.length - 1]).toEqual(["d", 2]);
    expect(q.stats().queued).toBe(2);

    gates.get("a")!.resolve();
    await flush();
    expect(starts).toEqual(["a", "b"]);
    expect(queued.at(-1)).toEqual(["d", 1]);
    expect(q.stats()).toEqual({ maxConcurrent: 1, active: 1, queued: 1 });

    gates.get("b")!.resolve();
    await flush();
    expect(starts).toEqual(["a", "b", "d"]);
    gates.get("d")!.resolve();
    await flush();
    expect(q.stats()).toEqual({ maxConcurrent: 1, active: 0, queued: 0 });
    expect(starts).not.toContain("c");
  });

  it("maxConcurrent=2 并行跑两个；shouldStart=false 的等待者在出队时被跳过", async () => {
    const starts: string[] = [];
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const jobs: Record<string, FakeJob> = { a: { id: "a" }, b: { id: "b" }, c: { id: "c" }, d: { id: "d" } };
    const q = new JobQueue<FakeJob>({
      maxConcurrent: 2,
      shouldStart: (job) => !job.cancelled,
      start: (job) => {
        starts.push(job.id);
        const dec = deferred();
        gates.set(job.id, dec);
        return dec.promise;
      },
    });
    q.enqueue(jobs.a!);
    q.enqueue(jobs.b!);
    q.enqueue(jobs.c!);
    q.enqueue(jobs.d!);
    await flush();
    expect(starts).toEqual(["a", "b"]);
    expect(q.stats()).toEqual({ maxConcurrent: 2, active: 2, queued: 2 });

    jobs.c!.cancelled = true; // 模拟已标记但仍在等待队列里的任务（如被外部取消）
    gates.get("a")!.resolve();
    await flush();
    expect(starts).toEqual(["a", "b", "d"]);
    expect(q.stats()).toEqual({ maxConcurrent: 2, active: 2, queued: 0 });
    gates.get("b")!.resolve();
    gates.get("d")!.resolve();
    await flush();
    expect(q.stats().active).toBe(0);
  });

  it("start 抛错也会释放槽位并继续下一个（不会卡死队列）", async () => {
    const starts: string[] = [];
    const q = new JobQueue<FakeJob>({
      maxConcurrent: 1,
      start: (job) => {
        starts.push(job.id);
        if (job.id === "bad") return Promise.reject(new Error("boom"));
        return Promise.resolve();
      },
    });
    q.enqueue({ id: "bad" });
    q.enqueue({ id: "ok" });
    await new Promise((r) => setTimeout(r, 10));
    expect(starts).toEqual(["bad", "ok"]);
    expect(q.stats()).toEqual({ maxConcurrent: 1, active: 0, queued: 0 });
  });
});