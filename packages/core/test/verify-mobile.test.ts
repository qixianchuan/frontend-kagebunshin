import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import type { CaptureResult } from "../src/ir/schema";

/**
 * verifyJob 的移动端口径测试。
 *
 * 只测「能确定性验证的部分」：目录/文件名解析、宽度基准、错误信息。
 * 不做真实渲染比对——那属于 E2E（scripts/e2e.ts），放单测里会因为
 * 依赖本机浏览器而随机失败。
 */

const ROOT = path.join(process.cwd(), ".test-tmp", "verify-mobile");

/** 造一张纯色 PNG 并落盘 */
async function writePng(file: string, width: number, height: number, rgb: [number, number, number]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    png.data[i * 4] = rgb[0];
    png.data[i * 4 + 1] = rgb[1];
    png.data[i * 4 + 2] = rgb[2];
    png.data[i * 4 + 3] = 255;
  }
  await writeFile(file, PNG.sync.write(png));
}

function mkCapture(viewportWidth: number): CaptureResult {
  return {
    irVersion: "0.1",
    kind: "capture",
    meta: {
      url: "https://demo.com/",
      finalUrl: "https://demo.com/",
      title: "t",
      charset: "UTF-8",
      ua: "test",
      dpr: 1,
      viewport: { width: viewportWidth, height: 812 },
      scrollHeight: 400,
      scrollWidth: viewportWidth,
      fontsReady: true,
      capturedAt: "2026-01-01T00:00:00.000Z",
      timings: {},
    },
    nodes: [],
    assets: [],
    shots: {},
    risks: [],
    stats: { nodeCount: 0, hiddenCount: 0, inlineAssetCount: 0 },
  };
}

describe("verifyJob 的移动端产物解析", () => {
  beforeAll(async () => {
    await mkdir(ROOT, { recursive: true });
  });

  afterAll(async () => {
    await rm(ROOT, { recursive: true, force: true });
  });

  it("截图缺失时报错带 shotName（参数透传正确）", async () => {
    const dir = path.join(ROOT, "mobile-params");
    await mkdir(path.join(dir, "shots"), { recursive: true });
    await mkdir(path.join(dir, "out-mobile"), { recursive: true });
    // 清单写 quick-start.html：验证文件名优先读清单而非硬编码 index.html
    await writeFile(
      path.join(dir, "out-mobile", "kage.manifest.json"),
      JSON.stringify({ file: "quick-start.html" }),
    );
    await writeFile(path.join(dir, "out-mobile", "quick-start.html"), "<html></html>");
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture(375)));
    // 故意不写 shots/375.png

    const err = await import("../src/verify/verify").then((m) =>
      m
        .verifyJob(dir, { channel: "chrome", outDirName: "out-mobile", shotName: "375.png" })
        .then(() => null)
        .catch((e: Error) => e),
    );
    expect(String(err?.message ?? "")).toMatch(/375\.png|ENOENT/);
  });

  it("产物缺失时报错指向 out-mobile 而不是 out", async () => {
    const dir = path.join(ROOT, "mobile-missing");
    await mkdir(path.join(dir, "shots"), { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture(375)));
    await writePng(path.join(dir, "shots", "375.png"), 375, 100, [255, 255, 255]);

    const err = await import("../src/verify/verify").then((m) =>
      m
        .verifyJob(dir, { channel: "chrome", outDirName: "out-mobile", shotName: "375.png" })
        .then(() => null)
        .catch((e: Error) => e),
    );
    expect(String(err?.message)).toContain("out-mobile");
    expect(String(err?.message)).toContain("kage build");
    expect(existsSync(path.join(dir, "out-mobile"))).toBe(false);
  });

  it("渲染宽度取自截图实际宽度，而非 meta.viewport（min-width 撑宽站的口径）", async () => {
    // people.com.cn 实测：375 视口被 min-width 撑成 1320px 截图。
    // 若按 meta.viewport.width=375 渲染，等于拿两种不同布局互相对账，分数无意义。
    const dir = path.join(ROOT, "wide-shot");
    await mkdir(path.join(dir, "shots"), { recursive: true });
    await mkdir(path.join(dir, "out-mobile"), { recursive: true });
    // 空 html：渲染出来必然是纯白，只关心视口宽度有没有按 1320 给
    await writeFile(path.join(dir, "out-mobile", "index.html"), "<!DOCTYPE html><html><body></body></html>");
    // meta 说 375，截图实际 1320
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture(375)));
    await writePng(path.join(dir, "shots", "375.png"), 1320, 300, [255, 255, 255]);

    const { verifyJob } = await import("../src/verify/verify");
    const result = await verifyJob(dir, {
      channel: "chrome",
      outDirName: "out-mobile",
      shotName: "375.png",
    }).catch((e: Error) => {
      // 环境缺浏览器：把环境问题显式跳过，不伪装成逻辑失败
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });

    if (result === null) return;
    // 关键断言：渲染视口按截图宽度（1320）走，而不是 meta 里的 375
    expect(result.renderSize.width).toBe(1320);
  });

  it("默认参数仍指向桌面产物 out/index.html + 1440.png", async () => {
    const dir = path.join(ROOT, "desktop-default");
    await mkdir(path.join(dir, "shots"), { recursive: true });
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture(1440)));
    // 不建 out/：验证默认值确实是 out，报错信息能证明
    const err = await import("../src/verify/verify").then((m) =>
      m
        .verifyJob(dir, { channel: "chrome" })
        .then(() => null)
        .catch((e: Error) => e),
    );
    expect(String(err?.message)).toContain(path.join("out", "index.html"));
  });
});
