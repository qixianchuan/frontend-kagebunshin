import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { capture } from "../src/capture/capture";
import { downloadAssets } from "../src/capture/assets";
import { runCapture } from "../src/pipeline";

/**
 * 第 143 轮：重建路线（capture）采集接入 AbortSignal —— 取消细化收尾。
 *
 * 第 121 轮起归档（archive）路线已有协作取消，但重建路线的 `capture()` 完全没有 signal：
 * Web 上取消一个重建任务，只能等采集自然结束（素材下载单张超时 15s、失败还重试一次），
 * 取消形同虚设。本轮把 signal 贯通 `web/job-runner.ts → pipeline/runCapture → capture() →
 * downloadAssets()`：
 * - 已取消时 `capture()` 在**建目录之前**就拒绝（不留半成品目录）；
 * - 采集各关键边界（goto 重试循环 / settle / freeze / 提取 / 截图 / 移动端补下 / 写快照前）检查取消；
 * - `downloadAssets()` 把外部取消与单次超时用 `AbortSignal.any` 合并，取消能立刻中止在途 fetch
 *   （含响应体读取），且取消抛 AbortError **不重试、不降级成单素材 fail**；
 * - 单次超时仍按「瞬时失败」重试一次（原有语义不能被取消改造破坏）。
 */

const SRC = path.resolve(__dirname, "../src");
const WEB_SRC = path.resolve(__dirname, "../../web/src");

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Site {
  server: Server;
  url: string;
  close: () => Promise<void>;
}

/** 起一个本地 HTTP 站点（127.0.0.1 随机端口）；close 时强关所有连接，避免挂起的请求让钩子超时 */
async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<Site> {
  const server = createServer((req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function tempDir(tag: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `kage-r143-${tag}-`));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("第 143 轮：downloadAssets 协作取消", () => {
  it("已取消 signal：不发起任何 fetch，直接以 AbortError 拒绝", async () => {
    const tmp = await tempDir("dl-pre");
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL) => {
      calls.push(String(input));
      return new Response("x");
    });
    const err = await downloadAssets(
      [{ url: "https://example.com/a.png", kind: "image" }],
      tmp,
      { signal: AbortSignal.abort() },
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as Error | null)?.name).toBe("AbortError");
    expect(calls).toEqual([]);
    expect(await readdir(tmp)).toEqual([]);
    await rm(tmp, { recursive: true, force: true });
  });

  it("在途 fetch（等响应头阶段）被取消：立刻以 AbortError 拒绝，不重试、不写文件", async () => {
    const tmp = await tempDir("dl-head");
    let reqCount = 0;
    let gotReq: (() => void) | null = null;
    const firstReq = new Promise<void>((r) => {
      gotReq = r;
    });
    const site = await listen((req) => {
      reqCount++;
      // 只记 URL，永不响应：挂住连接直到外部取消
      void req.url;
      gotReq?.();
    });
    const ctrl = new AbortController();
    const p = downloadAssets(
      [{ url: `${site.url}/slow.png`, kind: "image" }],
      tmp,
      { signal: ctrl.signal, allowLoopback: true, timeoutMs: 30_000, concurrency: 1 },
    );
    const outcome = p.then(
      () => "resolved",
      (e: unknown) => e,
    );
    await firstReq;
    const t0 = Date.now();
    ctrl.abort();
    const e = await outcome;
    const elapsed = Date.now() - t0;
    expect((e as Error).name).toBe("AbortError");
    expect(elapsed).toBeLessThan(3000);
    // 取消不是「瞬时失败」：不应触发重试（原实现会挂到 30s 超时再重试一次）
    expect(reqCount).toBe(1);
    expect(await readdir(tmp)).toEqual([]);
    await site.close();
    await rm(tmp, { recursive: true, force: true });
  }, 20_000);

  it("响应体读取阶段被取消：arrayBuffer 立刻中断并以 AbortError 拒绝", async () => {
    const tmp = await tempDir("dl-body");
    let wrote = false;
    const site = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      res.write(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      wrote = true;
      // 不发 end：让响应体一直挂起
    });
    const ctrl = new AbortController();
    const p = downloadAssets(
      [{ url: `${site.url}/partial.png`, kind: "image" }],
      tmp,
      { signal: ctrl.signal, allowLoopback: true, timeoutMs: 30_000, concurrency: 1 },
    );
    const outcome = p.then(
      () => "resolved",
      (e: unknown) => e,
    );
    const start = Date.now();
    while (!wrote && Date.now() - start < 5000) await sleep(10);
    expect(wrote).toBe(true);
    // 留一点时间让 fetch 拿到响应头并进入 arrayBuffer 读取
    await sleep(120);
    const t0 = Date.now();
    ctrl.abort();
    const e = await outcome;
    expect((e as Error).name).toBe("AbortError");
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(await readdir(tmp)).toEqual([]);
    await site.close();
    await rm(tmp, { recursive: true, force: true });
  }, 20_000);

  it("单次超时仍按瞬时失败处理：重试一次后返回 status=fail（不被误判成取消）", async () => {
    const tmp = await tempDir("dl-timeout");
    let reqCount = 0;
    const site = await listen(() => {
      reqCount++;
      // 不响应：让单次 AbortSignal.timeout 生效
    });
    const res = await downloadAssets(
      [{ url: `${site.url}/hang.png`, kind: "image" }],
      tmp,
      { allowLoopback: true, timeoutMs: 120, concurrency: 1 },
    );
    expect(res).toHaveLength(1);
    expect(res[0]!.status).toBe("fail");
    // 首次 + 1 次重试
    expect(reqCount).toBe(2);
    await site.close();
    await rm(tmp, { recursive: true, force: true });
  }, 20_000);

  it("不传 signal 时正常下载成功（行为不变）", async () => {
    const tmp = await tempDir("dl-ok");
    const site = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from([1, 2, 3, 4]));
    });
    const res = await downloadAssets(
      [{ url: `${site.url}/ok.png`, kind: "image" }],
      tmp,
      { allowLoopback: true, timeoutMs: 5000, concurrency: 1 },
    );
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ status: "ok", bytes: 4 });
    await site.close();
    await rm(tmp, { recursive: true, force: true });
  }, 20_000);
});

describe("第 143 轮：capture / runCapture 协作取消", () => {
  it("capture()：已取消 signal 在启动浏览器与建目录之前以 AbortError 拒绝", async () => {
    const outRoot = await tempDir("cap-pre");
    const jobId = "20261223090000-ca11ab01";
    const err = await capture({
      url: "https://example.com/",
      outRoot,
      jobId,
      signal: AbortSignal.abort(),
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as Error | null)?.name).toBe("AbortError");
    // 半成品目录都不能留
    expect(existsSync(path.join(outRoot, jobId))).toBe(false);
    expect(await readdir(outRoot)).toEqual([]);
    await rm(outRoot, { recursive: true, force: true });
  });

  it("runCapture()：signal 透传到 capture()（已取消同样不建目录）", async () => {
    const outRoot = await tempDir("cap-req");
    const jobId = "20261223090000-ca11ab02";
    const err = await runCapture({
      url: "https://example.com/",
      outRoot,
      jobId,
      allowLoopback: true,
      signal: AbortSignal.abort(),
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as Error | null)?.name).toBe("AbortError");
    expect(existsSync(path.join(outRoot, jobId))).toBe(false);
    await rm(outRoot, { recursive: true, force: true });
  });

  it(
    "真实浏览器：素材下载在途时取消 → capture 迅速以 AbortError 结束，且不写 capture.json",
    async () => {
      const outRoot = await tempDir("cap-e2e");
      const jobId = "20261223090000-ca11ab03";
      let browserGotImage = "";
      let assetReq: (() => void) | null = null;
      const assetRequested = new Promise<void>((r) => {
        assetReq = r;
      });
      const site = await listen((req, res) => {
        const u = req.url ?? "/";
        if (u === "/" || u === "/index.html") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            '<!DOCTYPE html><html><head><title>r143</title></head><body><h1>取消测试</h1><img src="/slow.png" alt="slow"></body></html>',
          );
          return;
        }
        if (u === "/slow.png") {
          // 浏览器加载页面图片（Sec-Fetch-Dest: image）→ 立即给小图，别卡住 load/networkidle；
          // 服务端 downloadAssets 的请求没有 Sec-Fetch-* 头 → 挂起，等测试触发取消。
          const dest = String(req.headers["sec-fetch-dest"] ?? "");
          if (dest) {
            browserGotImage = dest;
            res.writeHead(200, { "content-type": "image/svg+xml" });
            res.end('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>');
            return;
          }
          assetReq?.();
          return;
        }
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
      });

      const ctrl = new AbortController();
      const p = capture({
        url: `${site.url}/`,
        outRoot,
        jobId,
        allowLoopback: true,
        settleMs: 60,
        idleTimeoutMs: 2000,
        navTimeoutMs: 10_000,
        signal: ctrl.signal,
      });
      const outcome = p.then(
        () => null,
        (e: unknown) => e,
      );
      await assetRequested;
      expect(browserGotImage).toBe("image");
      const t0 = Date.now();
      ctrl.abort();
      const err = await outcome;
      const elapsed = Date.now() - t0;
      expect((err as Error | null)?.name).toBe("AbortError");
      // 原实现要等单张素材 15s 超时 + 800ms 重试 + 再 15s；取消后必须在数秒内结束
      expect(elapsed).toBeLessThan(8000);
      // 截图已落盘，但 capture.json 不能写：取消的结果不是「采集完成」
      expect(existsSync(path.join(outRoot, jobId, "shots", "1440.png"))).toBe(true);
      expect(existsSync(path.join(outRoot, jobId, "capture.json"))).toBe(false);
      await site.close();
      await rm(outRoot, { recursive: true, force: true });
    },
    60_000,
  );
});

describe("第 143 轮：取消信号透传结构守卫", () => {
  it("capture.ts：选项含 signal；首次取消检查早于建目录；两处 downloadAssets 透传 signal", () => {
    const src = readFileSync(path.join(SRC, "capture/capture.ts"), "utf8");
    expect(src).toContain("signal?: AbortSignal;");
    const firstCheck = src.indexOf("throwIfAborted(signal);");
    expect(firstCheck).toBeGreaterThan(0);
    expect(firstCheck).toBeLessThan(src.indexOf("await mkdir(shotsDir"));
    // 关键边界（goto 重试循环 / settle / freeze / 提取 / 截图 / 移动端补下 / 写快照前）
    expect((src.match(/throwIfAborted\(signal\);/g) ?? []).length).toBeGreaterThanOrEqual(20);
    // 公开下载 + 移动端补下两处都要透传
    expect((src.match(/\.\.\.\(signal \? \{ signal \} : \{\}\)/g) ?? []).length).toBe(2);
  });

  it("assets.ts：外部取消与单次超时合并；取消抛 AbortError 且不记 fail", () => {
    const src = readFileSync(path.join(SRC, "capture/assets.ts"), "utf8");
    expect(src).toContain("signal?: AbortSignal;");
    expect(src).toContain("AbortSignal.any([timeout, opts.signal])");
    // 内层 fetch catch + 外层 per-task catch 两处，取消都不降级为 status=fail
    expect((src.match(/if \(opts\.signal\?\.aborted\) throw abortError\(\);/g) ?? []).length).toBe(2);
    expect((src.match(/throwIfAborted\(opts\.signal\);/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });

  it("pipeline/index.ts：CaptureRequest 含 signal 且 runCapture 原样透传", () => {
    const src = readFileSync(path.join(SRC, "pipeline/index.ts"), "utf8");
    expect(src).toContain("signal?: AbortSignal;");
    expect(src).toContain("...(req.signal === undefined ? {} : { signal: req.signal }),");
  });

  it("web job-runner.ts：重建路线 runCapture 传 signal（与归档路线一致）", () => {
    const src = readFileSync(path.join(WEB_SRC, "job-runner.ts"), "utf8");
    const capIdx = src.indexOf("const cap = await runCapture({");
    expect(capIdx).toBeGreaterThan(0);
    const capBlock = src.slice(capIdx, src.indexOf("});", capIdx));
    expect(capBlock).toContain("signal,");
    const arcIdx = src.indexOf("const arc = await runArchive({");
    expect(arcIdx).toBeGreaterThan(0);
    const arcBlock = src.slice(arcIdx, src.indexOf("});", arcIdx));
    expect(arcBlock).toContain("signal,");
  });
});