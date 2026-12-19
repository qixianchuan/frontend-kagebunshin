import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { downloadArchiveResources, readResponseWithLimit } from "../src/capture/archive-resources";
import { createInFlightLedger } from "../src/util/bytes";

/**
 * 第 138 轮：并发在途读取预算账本（收尾第 136 轮评审 R134-4）。
 *
 * 背景：第 134 轮起每个资源 worker 都用「自己开始时的 remaining」当单次读取上限，
 * 5 个并发 worker 各自都能读到 ≤ remaining，合计可以超过剩余预算（写盘前同步预占兜底，
 * 结果正确，但白下载、白占内存）。本轮把「正在读、还没写盘」的字节记到共享账本上：
 * 每读一块先 tryAcquire（看 committed + 在途 + 本块 ≤ 上限），超了就 cancel 流；
 * 被拒时**立刻**归还原先登记的在途字节（不等 await cancel），读完后在 finally 归还。
 *
 * 覆盖：
 * 1. createInFlightLedger 纯逻辑：available / tryAcquire / release / 非法上限；
 * 2. readResponseWithLimit 传 ledger：Content-Length 预判看 available（扣掉别的在途）、
 *    并发读取共享额度、被拒时立刻归还、读完后在途归还、恰好等于额度允许；
 * 3. downloadArchiveResources 集成：
 *    - 手工流确定性场景：A 在途 40 字节时，B 的 70 字节块被取消并记 skipped，A 正常落盘；
 *    - 5 个 100KB 大文件 / 50KB 预算：全部 skipped，拉取总量 < 旧实现（每个 worker 各读 56KB = 280KB）；
 *    - CSS 已写盘字节计入 committed：两个 10KB 资源共用剩余 12KB 只能成一个；
 *    - 失败重试不泄漏在途额度；
 *    - Content-Length 恰好等于可用额度可以落盘。
 */

const relFor = (absUrl: string): string => {
  const p = new URL(absUrl).pathname.replace(/^\/+/, "");
  return p || "index.bin";
};

/** 可计数的分块流响应：onPull 在每次 pull 产出字节时回调（含被中途 cancel 的那一块） */
function chunkedResponse(totalBytes: number, chunkBytes: number, onPull: (n: number) => void, withLength = false): Response {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const n = Math.min(chunkBytes, totalBytes - sent);
      if (n <= 0) {
        controller.close();
        return;
      }
      sent += n;
      onPull(n);
      controller.enqueue(new Uint8Array(n).fill(7));
    },
  });
  return new Response(stream, {
    status: 200,
    headers: withLength ? { "content-length": String(totalBytes) } : {},
  });
}

interface ManualStream {
  response: Response;
  push: (n: number) => void;
  close: () => void;
  readonly cancelled: boolean;
}

/** 手动推进的流：测试自己 enqueue/close，用来确定性地构造「A 读到一半，B 来抢额度」 */
function manualStream(): ManualStream {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(stream, { status: 200 }),
    push(n: number) {
      controller.enqueue(new Uint8Array(n).fill(1));
    },
    close() {
      controller.close();
    },
    get cancelled() {
      return cancelled;
    },
  };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const ticks = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await tick();
};
async function waitFor(cond: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (cond()) return;
    await tick();
  }
  throw new Error("waitFor 超时");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("第 138 轮：InFlightLedger（共享在途字节账本）", () => {
  it("纯逻辑：available 扣除 committed+inFlight，tryAcquire 超限不记账，release 归还不小于 0，非法上限抛错", () => {
    let committed = 0;
    const ledger = createInFlightLedger(() => committed, 100);
    expect(ledger.limit).toBe(100);
    expect(ledger.inFlight).toBe(0);
    expect(ledger.available()).toBe(100);

    expect(ledger.tryAcquire(60)).toBe(true);
    expect(ledger.inFlight).toBe(60);
    expect(ledger.available()).toBe(40);
    // 可用 40，再抢 41 失败且不记账
    expect(ledger.tryAcquire(41)).toBe(false);
    expect(ledger.inFlight).toBe(60);
    expect(ledger.tryAcquire(40)).toBe(true);
    expect(ledger.inFlight).toBe(100);
    expect(ledger.available()).toBe(0);

    ledger.release(60);
    expect(ledger.inFlight).toBe(40);
    // committed 变化立即可见（账本不复制调用方的计数状态）
    committed = 70;
    expect(ledger.available()).toBe(0);
    ledger.release(40);
    expect(ledger.available()).toBe(30);
    expect(ledger.tryAcquire(30)).toBe(true);
    // 归还超过在途时夹到 0，不产生负额度
    ledger.release(999);
    expect(ledger.inFlight).toBe(0);

    expect(() => createInFlightLedger(() => 0, -1)).toThrow();
    // limit 0 是合法状态（整站预算耗尽）：可用 0，任何 tryAcquire 都失败
    const zero = createInFlightLedger(() => 0, 0);
    expect(zero.available()).toBe(0);
    expect(zero.tryAcquire(1)).toBe(false);
    expect(() => createInFlightLedger(() => 0, Number.NaN)).toThrow();
  });

  it("readResponseWithLimit + ledger：Content-Length 预判看 available（扣掉别的在途读取），命中时仍 cancel 响应体", async () => {
    let committed = 0;
    const ledger = createInFlightLedger(() => committed, 100);
    expect(ledger.tryAcquire(60)).toBe(true);
    expect(ledger.available()).toBe(40);
    // 声明 50 > 可用 40：即使 ≤ 总上限 100 也判预算不足
    const res = new Response("x".repeat(50), { headers: { "content-length": "50" } });
    const r = await readResponseWithLimit(res, undefined, ledger);
    expect(r).toEqual({ ok: false, budgetExceeded: true, declaredBytes: 50 });
    expect(res.bodyUsed).toBe(true);
    ledger.release(60);
    // 归还后可用 100：同样声明的响应可以整包通过
    const res2 = new Response("y".repeat(50), { headers: { "content-length": "50" } });
    const r2 = await readResponseWithLimit(res2, undefined, ledger);
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.buf.length).toBe(50);
  });

  it("readResponseWithLimit + ledger：A 在途 60 时 B（100 字节、10 字节一块）只拿到 40 字节就被 cancel，且被拒时立刻归还不是等 finally", async () => {
    let committed = 0;
    const ledger = createInFlightLedger(() => committed, 100);
    const a = manualStream();
    const readA = readResponseWithLimit(a.response, undefined, ledger);
    a.push(60);
    await tick();
    expect(ledger.inFlight).toBe(60);

    let pulled = 0;
    const b = chunkedResponse(100, 10, (n) => {
      pulled += n;
    });
    const rb = await readResponseWithLimit(b, undefined, ledger);
    expect(rb).toEqual({ ok: false, budgetExceeded: true });
    // 可用 40：拿到 4 块（40 字节）后第 5 块被拒、流被 cancel；返回时账本已只剩 A 的 60
    expect(pulled).toBe(50);
    expect(ledger.inFlight).toBe(60);

    a.close();
    const ra = await readA;
    expect(ra.ok).toBe(true);
    if (ra.ok) expect(ra.buf.length).toBe(60);
    // A 读完后在途全部归还（提交由调用方同步做）
    expect(ledger.inFlight).toBe(0);
    expect(a.cancelled).toBe(false);

    // 提交 40 后可用 60：恰好 60 字节（两块 30）能通过，超过 1 字节就失败
    committed = 40;
    const exact = chunkedResponse(60, 30, () => {});
    const re = await readResponseWithLimit(exact, undefined, ledger);
    expect(re.ok).toBe(true);
    if (re.ok) expect(re.buf.length).toBe(60);
    expect(ledger.inFlight).toBe(0);
    const over = chunkedResponse(61, 30, () => {});
    const ro = await readResponseWithLimit(over, undefined, ledger);
    expect(ro).toEqual({ ok: false, budgetExceeded: true });
    expect(ledger.inFlight).toBe(0);
  });
});

describe("第 138 轮：downloadArchiveResources 并发在途预算", () => {
  it("手工流确定性场景：A 在途 40 字节时，B 的 70 字节块被取消并记 skipped，A 正常落盘", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-inflight-manual-r138-"));
    try {
      const sites = "https://inflight-manual.test";
      const streams: Record<string, ManualStream> = {};
      vi.stubGlobal("fetch", async (input: string | URL) => {
        const p = new URL(String(input)).pathname;
        const s = manualStream();
        streams[p] = s;
        return s.response;
      });
      const running = downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 50,
        maxTotalBytes: 100,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [
          { url: `${sites}/a.png`, kind: "image" },
          { url: `${sites}/b.png`, kind: "image" },
        ],
        localRelFor: relFor,
        warnings: [],
      });
      await waitFor(() => !!streams["/a.png"] && !!streams["/b.png"]);
      // A 读入 40 字节（在途 40，未结束）
      streams["/a.png"]!.push(40);
      await ticks(3);
      // B 一次给 70 字节：40 + 70 = 110 > 100 → 被拒、流被 cancel（旧实现 B 拿到的是剩余的 100，会读完 70）
      streams["/b.png"]!.push(70);
      await ticks(3);
      expect(streams["/b.png"]!.cancelled).toBe(true);
      streams["/a.png"]!.close();
      const out = await running;
      expect(out.assets.find((a) => a.url.endsWith("/a.png"))).toMatchObject({ status: "ok", bytes: 40 });
      expect(out.assets.find((a) => a.url.endsWith("/b.png"))).toMatchObject({
        status: "skipped",
        error: "超过总字节预算",
      });
      expect(out.totalBytes).toBe(40);
      expect((await stat(path.join(dir, "a.png"))).size).toBe(40);
      await expect(stat(path.join(dir, "b.png"))).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("5 个 100KB 大文件、预算 50KB：全部 skipped 且不落盘，总拉取量小于旧实现（各拿 50KB 快照 → 每个读 56KB，共 280KB）", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-inflight-big-r138-"));
    try {
      const sites = "https://inflight-big.test";
      let pulledTotal = 0;
      vi.stubGlobal("fetch", async () => {
        return chunkedResponse(100 * 1024, 8 * 1024, (n) => {
          pulledTotal += n;
        });
      });
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 50,
        maxTotalBytes: 50 * 1024,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [0, 1, 2, 3, 4].map((i) => ({ url: `${sites}/b${i}.png`, kind: "image" })),
        localRelFor: relFor,
        warnings: [],
      });
      expect(out.totalBytes).toBe(0);
      expect(out.assets).toHaveLength(5);
      for (const a of out.assets) {
        expect(a).toMatchObject({ status: "skipped", error: "超过总字节预算" });
        expect(a.localPath).toBeUndefined();
        await expect(stat(path.join(dir, relFor(a.url)))).rejects.toThrow();
      }
      // 实测（账本）：每个 worker 拉 24–64KB，合计 184KB；旧实现每个 worker 拿开始时 remaining=50KB 一路读到 56KB → 280KB
      expect(pulledTotal).toBeLessThan(280 * 1024);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("CSS 已写盘字节计入 committed：两个 10KB 资源共用剩余 12KB，只能成一个，总写盘 = CSS + 10KB", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-inflight-css-r138-"));
    try {
      const sites = "https://inflight-css.test";
      const cssBody = ".a{color:red}\n".repeat(80);
      const cssBytes = Buffer.byteLength(cssBody, "utf8");
      vi.stubGlobal("fetch", async (input: string | URL) => {
        const p = new URL(String(input)).pathname;
        if (p === "/s.css") {
          return new Response(cssBody, { status: 200, headers: { "content-type": "text/css" } });
        }
        return chunkedResponse(10 * 1024, 4 * 1024, () => {});
      });
      const cap = cssBytes + 12 * 1024; // CSS + 12KB 剩余
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 50,
        maxTotalBytes: cap,
        keepScripts: false,
        cssLinks: [`${sites}/s.css`],
        inlineStyles: [],
        tasks: [
          { url: `${sites}/x.png`, kind: "image" },
          { url: `${sites}/y.png`, kind: "image" },
        ],
        localRelFor: relFor,
        warnings: [],
      });
      expect(out.cssDownloaded).toBe(1);
      const x = out.assets.find((a) => a.url.endsWith("/x.png"))!;
      const y = out.assets.find((a) => a.url.endsWith("/y.png"))!;
      expect([x.status, y.status].sort()).toEqual(["ok", "skipped"]);
      const skippedOne = x.status === "skipped" ? x : y;
      expect(skippedOne.error).toBe("超过总字节预算");
      expect(out.totalBytes).toBe(cssBytes + 10 * 1024);
      expect(out.totalBytes).toBeLessThanOrEqual(cap);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("失败重试不泄漏在途额度：首读 8KB 后流出错，重试的 8KB 仍能用满 16KB 预算", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-inflight-retry-r138-"));
    try {
      const sites = "https://inflight-retry.test";
      let flakyCalls = 0;
      vi.stubGlobal("fetch", async (input: string | URL) => {
        const p = new URL(String(input)).pathname;
        if (p === "/flaky.png") {
          flakyCalls++;
          if (flakyCalls === 1) {
            let sent = false;
            const stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (!sent) {
                  sent = true;
                  controller.enqueue(new Uint8Array(8 * 1024).fill(3));
                  return;
                }
                controller.error(new Error("fetch failed"));
              },
            });
            return new Response(stream, { status: 200 });
          }
        }
        return chunkedResponse(8 * 1024, 8 * 1024, () => {});
      });
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 50,
        maxTotalBytes: 16 * 1024,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [
          { url: `${sites}/flaky.png`, kind: "image" },
          { url: `${sites}/other.png`, kind: "image" },
        ],
        localRelFor: relFor,
        warnings: [],
      });
      // 若首次失败读到的 8KB 没归还：other 提交 8KB 后剩余可用 8KB，
      // 但账本里还挂着 8KB 旧在途 → 重试 8+8+8 > 16 被误判超预算，flaky 会变 skipped。
      expect(flakyCalls).toBe(2);
      expect(out.assets.find((a) => a.url.endsWith("/flaky.png"))).toMatchObject({ status: "ok", bytes: 8 * 1024 });
      expect(out.assets.find((a) => a.url.endsWith("/other.png"))).toMatchObject({ status: "ok", bytes: 8 * 1024 });
      expect(out.totalBytes).toBe(16 * 1024);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Content-Length 恰好等于可用额度：单文件 8KB（声明 8KB）在 8KB 预算下正常落盘", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-inflight-cl-r138-"));
    try {
      const sites = "https://inflight-cl.test";
      vi.stubGlobal("fetch", async () => chunkedResponse(8 * 1024, 4 * 1024, () => {}, true));
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 50,
        maxTotalBytes: 8 * 1024,
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [{ url: `${sites}/exact.png`, kind: "image" }],
        localRelFor: relFor,
        warnings: [],
      });
      expect(out.totalBytes).toBe(8 * 1024);
      expect(out.assets[0]).toMatchObject({ status: "ok", bytes: 8 * 1024 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});