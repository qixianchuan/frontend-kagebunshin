import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KNOWN_FLAGS, findUnknownFlags, parseArgs } from "../src/util/args";
import { archive } from "../src/capture/archive";
import { serve } from "../src/capture/serve";

/**
 * 第 144 轮：CLI 资源上限旗标 `--max-assets`（K1）。
 *
 * 两件事：
 * 1. 库层 `ArchiveOptions.assetLimit`（默认 400）一直存在，但 CLI 从没暴露过——
 *    `kage archive` 想少下点资源只能改代码。本轮补旗标、`--help` 文案与传参。
 *    校验必须**先于网络预检**：写错立即失败，不启动浏览器、不留空任务目录。
 * 2. 顺带修 `parseArgs` 不拆 `--flag=value` 的既有缺陷。旧实现把
 *    `--max-assets=300` 存成 `flags["max-assets=300"]`：没有任何命令读这个键，
 *    于是**静默回退默认 400**；未知旗标检测按 `=` 前取名字，所以也不报错。
 *    「写了没生效、还不报错」比报错难查得多，因此 `=` 与空格必须等价。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const CLI = path.join(ROOT, "packages", "core", "src", "cli.ts");

function runCli(
  args: string[],
  timeoutMs = 60_000,
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TSX_CLI, CLI, ...args], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI 子进程超时：${args.join(" ")}`));
    }, timeoutMs);
    child.stdout.on("data", (c: Buffer) => (out += c.toString()));
    child.stderr.on("data", (c: Buffer) => (out += c.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

describe("第 144 轮：--max-assets 参数解析与登记", () => {
  it("parseArgs：--max-assets 300 与 --max-assets=300 等价，且旗标已登记、不吞位置参数", async () => {
    const spaced = parseArgs(["archive", "https://a.com/", "--max-assets", "300"]);
    const equal = parseArgs(["archive", "https://a.com/", "--max-assets=300"]);
    expect(spaced.flags["max-assets"]).toBe("300");
    expect(equal.flags["max-assets"]).toBe("300");
    // 两种写法解析结果必须完全一致（含 rest），否则「等价」只是嘴上说说
    expect(equal).toEqual(spaced);
    // 缺陷原形：整串当作键名，没有任何命令读它
    expect(equal.flags["max-assets=300"]).toBeUndefined();
    // `=` 形式同样不吃后面的位置参数
    const before = parseArgs(["archive", "--max-assets=300", "https://a.com/"]);
    expect(before.rest).toEqual(["https://a.com/"]);
    // 登记完整：KNOWN_FLAGS 认它，未知旗标检测不误报
    expect(KNOWN_FLAGS.has("max-assets")).toBe(true);
    expect(findUnknownFlags(["--max-assets=300"])).toEqual([]);
    expect(findUnknownFlags(["--max-asset=300"])).toEqual(["--max-asset=300"]);
    // 接线守卫：解析出来却忘了传下去，旗标同样等于没接（会静默回退 400）
    const cliSrc = await readFile(path.join(ROOT, "packages/core/src/cli.ts"), "utf8");
    expect(cliSrc).toContain('parseMaxAssets(flags["max-assets"])');
    expect(cliSrc).toContain("assetLimit: maxAssetsArg,");
  });

  it("--help 含 --max-assets 与 1~5000 区间说明", async () => {
    const r = await runCli(["--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--max-assets");
    expect(r.out).toContain("1~5000");
  }, 60_000);
});

describe("第 144 轮：--max-assets 非法值快速失败（先于网络预检）", () => {
  let outRoot: string | undefined;

  afterAll(async () => {
    if (outRoot) await rm(outRoot, { recursive: true, force: true });
  });

  it("0 / 5001 / 负数 / 小数 / 非数字：exit 1、不触网（无预检输出）、临时目录为空", async () => {
    outRoot = await mkdtemp(path.join(os.tmpdir(), "kage-r144-bad-"));
    for (const bad of ["0", "5001", "-1", "1.5", "abc"]) {
      const r = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-assets", bad]);
      expect(r.code, `--max-assets ${bad}`).toBe(1);
      expect(r.out, `--max-assets ${bad}`).toContain("--max-assets 需要 1~5000 的整数");
      // 校验先于 preflight：连预检行都不该出现（参数写错时绝不先发一次请求）
      expect(r.out, `--max-assets ${bad}`).not.toContain("预检");
      expect(await readdir(outRoot), `--max-assets ${bad}`).toEqual([]);
    }
  }, 180_000);

  it("缺值（--max-assets 结尾）与 --max-assets=abc 同样快速失败，且不留任务目录", async () => {
    outRoot = outRoot ?? (await mkdtemp(path.join(os.tmpdir(), "kage-r144-miss-")));

    const missing = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-assets"]);
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("--max-assets 需要一个 1~5000 的整数");
    expect(missing.out).not.toContain("预检");

    // `=` 形式必须走到同一个校验：旧实现会把它当未知键静默忽略并继续跑
    const badEqual = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-assets=abc"]);
    expect(badEqual.code).toBe(1);
    expect(badEqual.out).toContain("--max-assets 需要 1~5000 的整数");
    expect(badEqual.out).not.toContain("预检");

    expect(await readdir(outRoot)).toEqual([]);
  }, 180_000);
});

const svg = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="${color}"/></svg>`;

describe("第 144 轮：--max-assets 端到端（本地站 + 真实浏览器）", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> } | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r144-site-"));
    const site = path.join(dir, "src");
    await mkdir(site, { recursive: true });
    await writeFile(
      path.join(site, "index.html"),
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>资源上限测试</title>` +
        // 用 link rel=icon 显式声明图标，避免浏览器自动去请求不存在的 /favicon.ico，
        // 让入口页的资源集合确定（4 张图片 = a/b/c + icon）
        `<link rel="icon" href="/icon.svg"></head><body><h1>资源上限测试页</h1>` +
        `<img src="/a.svg" alt="a"><img src="/b.svg" alt="b"><img src="/c.svg" alt="c"></body></html>`,
    );
    await writeFile(path.join(site, "a.svg"), svg("red"));
    await writeFile(path.join(site, "b.svg"), svg("green"));
    await writeFile(path.join(site, "c.svg"), svg("blue"));
    await writeFile(path.join(site, "icon.svg"), svg("black"));
    const handle = await serve(site, { port: 0, entry: "index.html" });
    fx = { dir, base: handle.url, close: () => handle.close() };
  }, 60_000);

  afterAll(async () => {
    if (fx) {
      await fx.close().catch(() => {});
      await rm(fx.dir, { recursive: true, force: true });
    }
  });

  it("assetLimit=2：4 张图片只下 2 张，其余记 skipped=超过资源上限且不落盘", async () => {
    if (!fx) throw new Error("本地站未启动");
    const outRoot = path.join(fx.dir, "out-limit");
    // 走库层而非 CLI：CLI 没有放行环回地址的开关（allowLoopback 只由 Web 试用模式开），
    // 本地站只能在进程内归档。CLI 的「旗标 → assetLimit」接线由上面的参数用例守住。
    const out = await archive({
      url: fx.base,
      outRoot,
      jobId: "20270101120000-aaaa1441",
      allowLoopback: true,
      verifyViewports: [],
      settleMs: 80,
      assetLimit: 2,
    });

    // 入口页 4 张图片（a/b/c + link rel=icon），没有 CSS 抢名额
    const images = out.assets.filter((a) => a.url.endsWith(".svg"));
    expect(images).toHaveLength(4);
    const ok = images.filter((a) => a.status === "ok");
    const skipped = images.filter((a) => a.status === "skipped");
    expect(ok).toHaveLength(2);
    expect(skipped).toHaveLength(2);
    for (const a of skipped) {
      expect(a.error).toBe("超过资源上限");
      expect(a.localPath).toBeUndefined();
    }

    // 落盘只该有成功的 2 张：跳过的资源绝不能写进 site/
    const siteDir = out.siteDir;
    const onDisk = (await readdir(siteDir)).filter((f) => f.toLowerCase().endsWith(".svg"));
    expect(onDisk).toHaveLength(2);
    for (const a of ok) {
      expect(a.localPath).toBeTruthy();
      expect(existsSync(path.join(siteDir, a.localPath!))).toBe(true);
    }
    const okNames = new Set(ok.map((o) => path.posix.basename(new URL(o.url).pathname)));
    for (const a of skipped) {
      const name = path.posix.basename(new URL(a.url).pathname);
      if (!okNames.has(name)) expect(existsSync(path.join(siteDir, name))).toBe(false);
    }
  }, 240_000);
});
