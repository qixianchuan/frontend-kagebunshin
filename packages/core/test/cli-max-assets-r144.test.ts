import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import { summarizeArchive } from "../src/artifacts/summary";
import { KNOWN_FLAGS, findUnknownFlags, parseArgs } from "../src/util/args";

/**
 * 第 144 轮：CLI 新增 `--max-assets`（归档资源下载上限）。
 *
 * 背景：库层 `ArchiveOptions.assetLimit`（默认 400）与 Web 任务级 `assetLimit`（1~5000）早就有，
 * 唯独 CLI `archive` 没有对应旗标——大站要把资源上限收紧只能改代码。本轮补上旗标，语义与 Web 对齐：
 * - 1~5000 的整数；`0` / 负数 / 小数 / 非数字 / 缺值一律报错；
 * - 校验必须在 `preflight()` 之前：写错立即失败，不触网、不留空任务目录；
 * - 透传进 `archive({ assetLimit })`，超限资源照旧记 `skipped` / `超过资源上限`。
 */

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

function runCli(args: string[], timeoutMs = 60_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs"),
        path.join(REPO_ROOT, "packages/core/src/cli.ts"),
        ...args,
      ],
      { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("CLI 子进程超时"));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe("第 144 轮：--max-assets 非法值快速失败（不触网、不留目录）", () => {
  it("各类非法值 exit 1、错误信息带 --max-assets 与区间，且不创建任务目录", async () => {
    const outRoot = await mkdtemp(path.join(os.tmpdir(), "kage-r144-cli-"));
    try {
      const cases: Array<[string, RegExp]> = [
        ["0", /需要 1~5000 的整数/],
        ["5001", /需要 1~5000 的整数/],
        ["-1", /需要 1~5000 的整数/],
        ["1.5", /需要 1~5000 的整数/],
        ["abc", /需要 1~5000 的整数/],
        ["", /需要 1~5000 的整数/],
      ];
      for (const [value, pattern] of cases) {
        // 127.0.0.1:9 是必然拒绝连接的地址：若校验晚于 preflight，错误信息会变成网络错误
        const r = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-assets", value]);
        expect(r.code, `value=${value}`).toBe(1);
        const text = r.stderr + r.stdout;
        expect(text, `value=${value}`).toContain("--max-assets");
        expect(text, `value=${value}`).toMatch(pattern);
        // 参数错误必须来自解析层，而不是「预检失败」——证明没有触网
        expect(text, `value=${value}`).not.toContain("预检");
      }
      // 缺值（写成裸开关）同样报错，不静默当 1 / 默认值
      const missing = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-assets"]);
      expect(missing.code).toBe(1);
      expect(missing.stderr + missing.stdout).toMatch(/--max-assets 需要 1~5000 的整数/);
      // `--max-assets=abc` 这种内联写法也要被读到（否则等于旗标静默失效、跑回默认 400）
      const inline = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-assets=abc"]);
      expect(inline.code).toBe(1);
      expect(inline.stderr + inline.stdout).toContain("--max-assets");
      expect(inline.stderr + inline.stdout).toMatch(/需要 1~5000 的整数/);
      // 一个任务目录都没留下
      expect(await readdir(outRoot)).toEqual([]);
    } finally {
      await rm(outRoot, { recursive: true, force: true });
    }
  }, 180_000);

  it("--help 列出 --max-assets 与区间/默认值", async () => {
    const help = await runCli(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("--max-assets");
    expect(help.stdout).toMatch(/--max-assets <n>.*1~5000.*默认 400/);
  }, 60_000);
});

describe("第 144 轮：旗标登记与透传（结构守卫）", () => {
  it("args.ts 把 max-assets 登记为「有值开关」：能取值、不被当成未知旗标", () => {
    expect(KNOWN_FLAGS.has("max-assets")).toBe(true);
    expect(findUnknownFlags(["--max-assets", "200"])).toEqual([]);
    const parsed = parseArgs(["--max-assets", "200", "archive", "https://example.test/"]);
    expect(parsed.flags["max-assets"]).toBe("200");
    expect(parsed.cmd).toBe("archive");
    expect(parsed.rest).toEqual(["https://example.test/"]);
    // 裸开关缺值时留 "true"，由 parseAssetLimit 报出可行动的错误
    expect(parseArgs(["--max-assets"]).flags["max-assets"]).toBe("true");
    // `--max-assets=300` 与 `--max-assets 300` 等价（否则会存成没人读的 "max-assets=300" 键）
    expect(parseArgs(["--max-assets=300"]).flags["max-assets"]).toBe("300");
    expect(parseArgs(["--max-assets=300", "archive"]).cmd).toBe("archive");
  });

  it("cli.ts：解析在 preflight 之前，并把值透传给 archive({ assetLimit })；库层默认仍是 400", () => {
    const cli = readFileSync(path.join(REPO_ROOT, "packages/core/src/cli.ts"), "utf8");
    const parseAt = cli.indexOf('const maxAssetsArg = parseAssetLimit(flags["max-assets"]);');
    const preflightAt = cli.indexOf("const pre = await preflight(url, 15_000);");
    expect(parseAt).toBeGreaterThan(0);
    expect(preflightAt).toBeGreaterThan(0);
    // 顺序是这一轮的核心约束：非法值不能先发请求
    expect(parseAt).toBeLessThan(preflightAt);
    expect(cli).toContain("...(maxAssetsArg === undefined ? {} : { assetLimit: maxAssetsArg })");
    expect(cli).toContain("function parseAssetLimit(value: string | undefined): number | undefined");

    const archiveSrc = readFileSync(path.join(REPO_ROOT, "packages/core/src/capture/archive.ts"), "utf8");
    expect(archiveSrc).toContain("const assetLimit = options.assetLimit ?? 400;");
  });
});

describe("第 144 轮：assetLimit 超限记 skipped（真实浏览器 + 本地站）", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r144-site-"));
    const site = path.join(dir, "src");
    await mkdir(site, { recursive: true });
    const svg = (color: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="${color}"/></svg>`;
    await writeFile(
      path.join(site, "index.html"),
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>资源上限测试</title><link rel="stylesheet" href="/style.css"><link rel="icon" href="/icon.svg"></head><body><h1>资源上限测试页</h1><img src="/a.svg" alt="a"><img src="/b.svg" alt="b"><img src="/c.svg" alt="c"><img src="/d.svg" alt="d"></body></html>`,
    );
    await writeFile(path.join(site, "style.css"), `body { color: rgb(15, 25, 35); }`);
    await writeFile(path.join(site, "a.svg"), svg("red"));
    await writeFile(path.join(site, "b.svg"), svg("green"));
    await writeFile(path.join(site, "c.svg"), svg("blue"));
    await writeFile(path.join(site, "d.svg"), svg("yellow"));
    await writeFile(path.join(site, "icon.svg"), svg("black"));
    const handle = await serve(site, { port: 0, entry: "index.html" });
    fx = { dir, base: handle.url, close: () => handle.close() };
  }, 60_000);

  afterAll(async () => {
    await fx.close().catch(() => {});
    await rm(fx.dir, { recursive: true, force: true });
  });

  it("assetLimit=2：只下 2 个资源，其余记 skipped=超过资源上限且不落盘，门禁如实判「副本不完整」", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-limit"),
      jobId: "20270101090000-aaaa1441",
      allowLoopback: true,
      verifyViewports: [],
      settleMs: 80,
      // 与 CLI --max-assets 2 透传后完全同一条路径
      assetLimit: 2,
    });
    // 入口页 4 张 <img> + link rel=icon 1 张 + style.css = 6 个任务
    expect(out.assets).toHaveLength(6);
    const ok = out.assets.filter((a) => a.status === "ok");
    const skipped = out.assets.filter((a) => a.status === "skipped");
    expect(ok).toHaveLength(2);
    expect(skipped).toHaveLength(4);
    for (const a of skipped) {
      expect(a.error).toBe("超过资源上限");
      expect(a.localPath).toBeUndefined();
      const name = path.posix.basename(new URL(a.url).pathname);
      expect(existsSync(path.join(out.siteDir, name)), name).toBe(false);
    }
    for (const a of ok) expect(existsSync(path.join(out.siteDir, a.localPath!))).toBe(true);
    // CSS 串行先下，占掉 1 个名额；图片再占 1 个
    expect(out.cssCount).toBe(1);

    const summary = summarizeArchive(out);
    expect(summary.gate.pass).toBe(false);
    expect(summary.gate.failures.join("\n")).toContain("超过资源上限被跳过：4 个，副本不完整");
  }, 120_000);
});
