import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_LAUNCH_ARGS } from "../src/capture/launch";

/**
 * 浏览器启动参数必须只有一份（R74）。
 *
 * 本会话第 6 次「同一判断两处实现」：`capture/launch.ts` 有 6 个参数、
 * `verify.ts` 单独一套只有 4 个，且都不含 `--disable-gpu`。
 *
 * 后果不是「参数不一致」这么抽象 —— 实测：people 9588px 长页上
 * **同一产物渲染两次差异 875 像素**（3/5 次复现），确定性自检把分数判为不可信。
 * 根因是 GPU 光栅化路径导致文字抗锯齿微差；`--disable-gpu` 后 5/5 次全 0。
 */

const SRC = path.resolve(__dirname, "../src");

describe("浏览器启动参数单一实现（R74）", () => {
  it("⛔ 必须含 --disable-gpu（否则文字抗锯齿不确定）", () => {
    expect([...DEFAULT_LAUNCH_ARGS]).toContain("--disable-gpu");
  });

  it("含文字渲染确定性的三个关键参数", () => {
    const args = [...DEFAULT_LAUNCH_ARGS];
    expect(args).toContain("--font-render-hinting=none");
    expect(args).toContain("--disable-lcd-text");
    expect(args).toContain("--force-device-scale-factor=1");
  });

  it("verify.ts 不得再自建一套启动参数", () => {
    const src = readFileSync(path.join(SRC, "verify/verify.ts"), "utf8");
    // 不得出现本地的 args 数组常量
    expect(src).not.toMatch(/const (VERIFY_ARGS|RENDER_ARGS)\s*=/);
    // 必须走共享的 launchBrowser
    expect(src).toMatch(/launchBrowser\(/);
  });

  it("verify.ts 不得再自己调 chromium.launch", () => {
    const src = readFileSync(path.join(SRC, "verify/verify.ts"), "utf8");
    expect(src).not.toMatch(/chromium\.launch\(/);
  });
});
