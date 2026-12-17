import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { access, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { archive } from "../src/capture/archive";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const CLI = path.join(ROOT, "packages", "core", "src", "cli.ts");

function runCli(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [TSX_CLI, CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  return { status: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

/**
 * 第 131 轮：代码评审修复（参数边界 + 校验先于副作用）。
 * - 库层：ignoreQueryParams 非空但未开 keepQuery 时直接报错，且不创建任务目录；
 * - CLI：参数错误在发起网络预检前快速失败，并给出明确中文错误。
 */
describe("第 131 轮：code review 修复", () => {
  let tmp: string | undefined;

  afterAll(async () => {
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  it("archive API：ignoreQueryParams 缺少 keepQuery 时立即报错，且不留下空任务目录", async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), "kage-r131-"));
    const outRoot = path.join(tmp, "jobs");
    const jobId = "20261217180000-abcdef31";
    await expect(
      archive({
        url: "https://example.com/",
        outRoot,
        jobId,
        ignoreQueryParams: ["utm_*"],
        verifyViewports: [],
      }),
    ).rejects.toThrow(/ignoreQueryParams 需要 keepQuery=true/);
    await expect(access(path.join(outRoot, jobId))).rejects.toThrow();
  });

  it("CLI：参数校验先于网络预检，缺 keepQuery / 非法通配 / 缺值均快速报错", () => {
    const r1 = runCli(["archive", "http://127.0.0.1:9/", "--ignore-query-params", "utm_*"]);
    expect(r1.status).toBe(1);
    expect(r1.out).toContain("--ignore-query-params 需要与 --keep-query 一起使用");

    const r2 = runCli(["archive", "http://127.0.0.1:9/", "--keep-query", "--ignore-query-params", "*"]);
    expect(r2.status).toBe(1);
    expect(r2.out).toContain("--ignore-query-params 非法");
    expect(r2.out).toContain("不能是单独 *");

    const r3 = runCli(["archive", "http://127.0.0.1:9/", "--keep-query", "--ignore-query-params"]);
    expect(r3.status).toBe(1);
    expect(r3.out).toContain("--ignore-query-params 需要参数名列表");
  }, 90_000);
});
