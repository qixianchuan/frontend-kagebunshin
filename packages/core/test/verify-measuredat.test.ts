import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { verifyJob } from "../src/verify/verify";
import type { CaptureResult } from "../src/ir/schema";

/**
 * measuredAt 与确定性自检（R51）。
 * 源自外部复刻方法论：gate-failure-modes §1.8.3「门必须报出它在哪里测的」
 * 与 determinism §0「同侧连拍两次必须一致」。
 */
let root = "";

function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const p = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    p.data[i * 4] = rgb[0];
    p.data[i * 4 + 1] = rgb[1];
    p.data[i * 4 + 2] = rgb[2];
    p.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(p);
}

function mkCapture(): CaptureResult {
  return {
    irVersion: "0.1",
    kind: "capture",
    meta: {
      url: "https://demo.com/", finalUrl: "https://demo.com/", title: "t", charset: "UTF-8",
      ua: "test", dpr: 1, viewport: { width: 200, height: 200 }, scrollHeight: 200, scrollWidth: 200,
      fontsReady: true, capturedAt: "2026-01-01T00:00:00.000Z", timings: {},
    },
    nodes: [], assets: [], shots: {}, risks: [],
    stats: { nodeCount: 0, hiddenCount: 0, inlineAssetCount: 0 },
  };
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "verify-ma-"));
  const dir = path.join(root, "j");
  await mkdir(path.join(dir, "shots"), { recursive: true });
  await mkdir(path.join(dir, "out"), { recursive: true });
  await writeFile(path.join(dir, "capture.json"), JSON.stringify(mkCapture()));
  await writeFile(
    path.join(dir, "out", "index.html"),
    `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="章" style="width:200px;height:200px;background:#fff"></div>
     <a href="#%E7%AB%A0"></a><a href="#missing"></a><a href="#top"></a><a href="https://demo.com/#x"></a>
     <img src="data:image/png;base64,AA==" hidden><form hidden><button></button></form></body></html>`,
  );
  await writeFile(path.join(dir, "shots", "1440.png"), png(200, 200, [255, 255, 255]));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("verifyJob · measuredAt 与确定性（R51）", () => {
  it("报告带 measuredAt：视口/文档高/settle/不可还原占比都是数", async () => {
    const r = await verifyJob(path.join(root, "j"), { channel: "chrome" }).catch((e: Error) => {
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });
    if (r === null) return; // 环境缺浏览器，优雅跳过
    expect(r.report.pageChecks).toEqual({ anchors: 3, missing: 1, otherLinks: 1, images: 1, broken: 1,
      forms: 1, buttons: 1, sourceForms: 0, sourceButtons: 0 });
    const m = r.report.measuredAt;
    expect(m.viewport.width).toBe(200);
    expect(typeof m.docHeight).toBe("number");
    expect(m.docHeight).toBeGreaterThan(0);
    expect(m.settleMs).toBeGreaterThan(0);
    expect(m.fullPage).toBe(true);
    expect(m.unrecoverableRatio).toBeGreaterThanOrEqual(0);
    expect(m.unrecoverableRatio).toBeLessThanOrEqual(1);
  });

  it("未开确定性自检时 determinism 为 null", async () => {
    const r = await verifyJob(path.join(root, "j"), { channel: "chrome" }).catch((e: Error) => {
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });
    if (r === null) return;
    expect(r.determinism).toBeNull();
  });

  it("开启确定性自检：同一静态产物两次渲染必须完全一致", async () => {
    const r = await verifyJob(path.join(root, "j"), { channel: "chrome", determinismCheck: true }).catch((e: Error) => {
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });
    if (r === null) return;
    expect(r.determinism).not.toBeNull();
    expect(r.determinism!.pass).toBe(true);
    expect(r.determinism!.secondDiffPixels).toBe(0);
  });

  it("report.json 落盘整页差异像素/总像素，以及双渲染确定性返回值", async () => {
    const r = await verifyJob(path.join(root, "j"), { channel: "chrome", determinismCheck: true }).catch((e: Error) => {
      if (/无法启动用于比对的浏览器/.test(e.message)) return null;
      throw e;
    });
    if (r === null) return;
    const { readFile } = await import("node:fs/promises");
    const saved = JSON.parse(await readFile(path.join(root, "j", "out", "report.json"), "utf8"));
    expect(saved.diffPixels).toBe(r.diffPixels);
    expect(saved.totalPixels).toBe(r.totalPixels);
    expect(saved.determinism).toEqual(r.determinism);
    expect(saved.determinism.pass).toBe(true);
  });
});
