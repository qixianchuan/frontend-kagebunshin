import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createWebServer, __getJobs } from "../src/server";
import { startTestListener } from "../../../scripts/lib/test-listener";

/**
 * SSE 断线续传契约：`Last-Event-ID` 之后只补发增量，已是最新时不重复推。
 *
 * 实测缺陷（R42）：Last-Event-ID=3（客户端已有 seq 3）仍收到一条重复的 seq 3，
 * 与代码注释「若 lastId 已经是当前 seq…不重复推」相反。
 */
let server: Server;
let base = "";
const jobs = () => __getJobs() as Map<string, unknown>;

function fakeJob(seq: number, events: Array<{ seq: number; payload: unknown }>) {
  return {
    id: "J",
    url: "https://x.test",
    status: "S4",
    seq,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    message: "m",
    steps: [],
    events,
    running: false,
  };
}

/** 读取 SSE 流 300ms，返回收到的 seq 列表 */
async function collect(headers: Record<string, string>): Promise<number[]> {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/jobs/J/events`, { headers, signal: ac.signal });
  const reader = res.body!.getReader();
  const chunks: Buffer[] = [];
  // 用终态任务（S4）：服务端 1s 后主动 end，读取能自然结束。
  // 5s 安全阀只防实现退化，正常路径不会用到。
  const timer = setTimeout(() => {
    void reader.cancel().catch(() => {});
    ac.abort();
  }, 5000);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(Buffer.from(value));
    }
  } catch {
    /* 安全阀触发 */
  }
  clearTimeout(timer);
  const text = Buffer.concat(chunks).toString("utf8");
  return [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
}

beforeAll(async () => {
  server = createWebServer();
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
  jobs().delete("J");
  await new Promise<void>((r) => server.close(() => r()));
});

describe("SSE 断线续传（R42）", () => {
  it("全新订阅：补发全部事件，不额外重复最新快照", async () => {
    jobs().set("J", fakeJob(3, [1, 2, 3].map((n) => ({ seq: n, payload: { seq: n } }))));
    expect(await collect({})).toEqual([1, 2, 3]);
  });

  it("Last-Event-ID=2：只补 seq 3", async () => {
    jobs().set("J", fakeJob(3, [1, 2, 3].map((n) => ({ seq: n, payload: { seq: n } }))));
    expect(await collect({ "last-event-id": "2" })).toEqual([3]);
  });

  it("Last-Event-ID=3（已最新）：不再推重复的 seq 3", async () => {
    jobs().set("J", fakeJob(3, [1, 2, 3].map((n) => ({ seq: n, payload: { seq: n } }))));
    expect(await collect({ "last-event-id": "3" })).toEqual([]);
  });

  it("没有事件缓冲的新任务：仍推一次当前快照（seq 0）", async () => {
    jobs().set("J", fakeJob(0, []));
    expect(await collect({})).toEqual([0]);
  });

  it("缓冲被裁剪但客户端落后：补最新快照", async () => {
    jobs().set("J", fakeJob(10, [{ seq: 9, payload: { seq: 9 } }]));
    expect(await collect({ "last-event-id": "8" })).toEqual([9, 10]);
  });
});
