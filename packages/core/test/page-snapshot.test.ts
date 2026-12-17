import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  freezePageForScreenshot,
  injectFreezeStyle,
  waitForImagesDecoded,
  waitForPaintFrames,
} from "../src/capture/page-snapshot";

/**
 * 第 111 轮：页面冻结快照准备原语测试（不需要真实浏览器）。
 * 用最小 fake Page 验证调用顺序、帧数、异常吞掉；另加结构守卫防止三处再各自手写。
 */

describe("page-snapshot：页面冻结快照准备原语（第 111 轮）", () => {
  it("injectFreezeStyle 注入 NO_ANIM_CSS 且吞掉失败；waitForImagesDecoded 调 decode 评估且吞掉失败", async () => {
    const styles: string[] = [];
    const page = {
      addStyleTag: async (o: { content: string }) => {
        styles.push(o.content);
      },
      evaluate: async () => {
        throw new Error("boom");
      },
    } as never;
    await injectFreezeStyle(page);
    expect(styles).toHaveLength(1);
    expect(styles[0]).toContain("animation:none!important");
    expect(styles[0]).toContain("transition:none!important");

    // 注入失败不抛、decode 评估失败不抛
    await expect(
      injectFreezeStyle({ addStyleTag: async () => { throw new Error("no"); } } as never),
    ).resolves.toBeUndefined();
    await expect(waitForImagesDecoded(page)).resolves.toBeUndefined();
    await expect(waitForPaintFrames(page, 2)).resolves.toBeUndefined();
  });

  it("waitForPaintFrames 精确等待 N 帧；frames<=0 不调用 evaluate", async () => {
    const prev = globalThis.requestAnimationFrame;
    let requested = 0;
    (globalThis as { requestAnimationFrame?: (cb: FrameRequestCallback) => number }).requestAnimationFrame = (cb) => {
      requested++;
      cb(requested * 16);
      return requested;
    };
    try {
      const fake = { evaluate: async (fn: (n: number) => unknown, n: number) => fn(n) } as never;
      await waitForPaintFrames(fake, 2);
      expect(requested).toBe(2);
      requested = 0;
      await waitForPaintFrames(fake, 0);
      expect(requested).toBe(0);
    } finally {
      (globalThis as { requestAnimationFrame?: (cb: FrameRequestCallback) => number }).requestAnimationFrame = prev;
    }
  });

  it("freezePageForScreenshot 按 注入样式→图片 decode→两帧 rAF 顺序执行，可关闭注入/帧", async () => {
    const calls: string[] = [];
    const page = {
      addStyleTag: async () => {
        calls.push("style");
      },
      evaluate: async (_fn: unknown, arg?: unknown) => {
        calls.push(arg === 2 ? "frames" : "images");
      },
    } as never;

    await freezePageForScreenshot(page);
    expect(calls).toEqual(["style", "images", "frames"]);

    calls.length = 0;
    await freezePageForScreenshot(page, { injectStyle: false });
    expect(calls).toEqual(["images", "frames"]);

    calls.length = 0;
    await freezePageForScreenshot(page, { frames: 0 });
    expect(calls).toEqual(["style", "images"]);
  });

  it("架构守卫：归档/镜像校验/重建校验共用画前原语，不再各自手写 NO_ANIM_CSS/addStyleTag", () => {
    const read = (rel: string): string => readFileSync(path.resolve(__dirname, "../src", rel), "utf8");
    const snapshot = read("capture/page-snapshot.ts");
    const archive = read("capture/archive.ts");
    const mirror = read("verify/mirror-verify.ts");
    const verify = read("verify/verify.ts");

    expect(snapshot).toMatch(/export async function injectFreezeStyle\(/);
    expect(snapshot).toMatch(/export async function waitForImagesDecoded\(/);
    expect(snapshot).toMatch(/export async function waitForPaintFrames\(/);
    expect(snapshot).toMatch(/export async function freezePageForScreenshot\(/);

    expect(archive).toMatch(/freezePageForScreenshot/);
    expect(archive).not.toMatch(/from "\.\/no-anim-css"/);
    expect(mirror).toMatch(/injectFreezeStyle/);
    expect(mirror).toMatch(/freezePageForScreenshot\(page, \{ injectStyle: false \}\)/);
    expect(mirror).not.toMatch(/from "\.\.\/capture\/no-anim-css"/);
    expect(verify).toMatch(/injectFreezeStyle/);
    expect(verify).toMatch(/waitForImagesDecoded/);
    expect(verify).not.toMatch(/from "\.\.\/capture\/no-anim-css"/);
    for (const src of [archive, mirror, verify]) {
      expect(src).not.toMatch(/addStyleTag\(\{ content: NO_ANIM_CSS/);
      expect(src).not.toMatch(/Array\.from\(document\.images\)\.map\(\(img\) => img\.decode/);
    }
  });
});