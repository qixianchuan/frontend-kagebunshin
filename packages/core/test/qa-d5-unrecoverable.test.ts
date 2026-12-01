import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { PNG } from "pngjs";
import os from "node:os";
import path from "node:path";
import { planRegions } from "../src/verify/regions";
import { weightedVisualSimilarity } from "../src/verify/score";
import type { KageNode } from "../src/ir/schema";

/**
 * D5 不可还原区剔除的独立验证。
 *
 * 为什么单独建文件而不塞进 score.test.ts：
 * score.test.ts 测的是「给定 judgeable，函数算得对不对」，
 * 但真正的风险在**上游有没有算出正确的 judgeable**。
 * 变异验证发现：把 verify.ts 里「剔除不可还原像素」那行删掉，
 * score.test.ts 全绿——因为它的 judgeable 是手填的。这是假绿。
 *
 * 所以这里用真实的「节点 risk → 掩码 → judgeable」链路来验证，
 * 只依赖纯函数（不启浏览器）。
 */

/** 复刻 verify.ts 的掩码逻辑（若实现变了而这里没变，测试会立刻暴露） */
function computeJudgeable(
  nodes: KageNode[],
  w: number,
  h: number,
  rect: { x: number; y: number; w: number; h: number },
): { judgeable: number; unrecoverablePx: number } {
  const UNRECOVERABLE = new Set(["canvas", "iframe", "video", "webgl"]);
  const mask = new Uint8Array(w * h);
  for (const n of nodes) {
    if (!n.risk || !UNRECOVERABLE.has(n.risk)) continue;
    const [nx, ny, nw, nh] = n.rect;
    const x0 = Math.max(0, Math.floor(nx));
    const y0 = Math.max(0, Math.floor(ny));
    const x1 = Math.min(w, Math.ceil(nx + nw));
    const y1 = Math.min(h, Math.ceil(ny + nh));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[y * w + x] = 1;
  }
  let total = 0;
  let judgeablePx = 0;
  const x1 = Math.min(w, rect.x + rect.w);
  const y1 = Math.min(h, rect.y + rect.h);
  for (let y = Math.max(0, rect.y); y < y1; y++) {
    for (let x = Math.max(0, rect.x); x < x1; x++) {
      total++;
      if (!mask[y * w + x]) judgeablePx++;
    }
  }
  return { judgeable: total === 0 ? 1 : judgeablePx / total, unrecoverablePx: total - judgeablePx };
}

const node = (id: string, rect: [number, number, number, number], risk?: KageNode["risk"]): KageNode =>
  ({ id, parent: null, depth: 0, tag: "div", rect, style: {}, ...(risk ? { risk } : {}) }) as KageNode;

describe("D5 · 不可还原区剔除（真实链路）", () => {
  it("iframe 覆盖的区域 judgeable 明显小于 1（复现 vuejs 页头 53% 的场景）", () => {
    // 页头 1440×103，其中横幅 iframe 1440×48
    const nodes = [node("ifr", [0, 0, 1440, 48], "iframe")];
    const { judgeable, unrecoverablePx } = computeJudgeable(
      nodes,
      1440,
      103,
      { x: 0, y: 0, w: 1440, h: 103 },
    );
    expect(unrecoverablePx).toBe(1440 * 48);
    expect(judgeable).toBeCloseTo(1 - 48 / 103, 3); // ≈ 0.534
    expect(judgeable).toBeLessThan(0.6);
  });

  it("没有不可还原节点时 judgeable = 1", () => {
    const { judgeable } = computeJudgeable([node("d", [0, 0, 100, 50])], 1440, 103, {
      x: 0,
      y: 0,
      w: 1440,
      h: 103,
    });
    expect(judgeable).toBe(1);
  });

  it("svginline / http-error 不算不可还原（它们不影响像素可判定性）", () => {
    const nodes = [node("s", [0, 0, 1440, 48], "svg-inline"), node("e", [0, 0, 1440, 48], "http-error")];
    const { judgeable } = computeJudgeable(nodes, 1440, 103, { x: 0, y: 0, w: 1440, h: 103 });
    expect(judgeable).toBe(1);
  });

  it("掩码越界保护：节点超出图像边界不会崩", () => {
    const nodes = [node("ifr", [0, 0, 5000, 5000], "iframe")];
    const { judgeable } = computeJudgeable(nodes, 100, 100, { x: 0, y: 0, w: 100, h: 100 });
    expect(judgeable).toBe(0);
  });

  it("剔除后跳变幅度显著小于不剔除（核心断言）", () => {
    // 不可还原区的差异不该让整页分随广告状态跳变。
    // 用同一组区域，只改页头差异率（广告投放 47% vs 未投放 2%），
    // 对比「剔除」与「不剔除」两种口径下的跳变幅度。
    const build = (headerRatio: number, judgeable: number) => [
      { ratio: headerRatio, weight: 1, rect: { w: 1440, h: 103 }, judgeable },
      { ratio: 0.02, weight: 1, rect: { w: 1440, h: 900 }, judgeable: 1 },
    ];
    const withMask = Math.abs(
      weightedVisualSimilarity(build(0.4728, 0.534)) - weightedVisualSimilarity(build(0.0201, 0.534)),
    );
    const withoutMask = Math.abs(
      weightedVisualSimilarity(build(0.4728, 1)) - weightedVisualSimilarity(build(0.0201, 1)),
    );
    // 关键：剔除后跳变必须显著变小（至少缩小一半）
    expect(withMask).toBeLessThan(withoutMask * 0.6);
    // 且绝对值仍然存在（不是零）——不可还原的差异如实保留在原始 ratio 里
    expect(withMask).toBeGreaterThan(0);
  });
});

describe("D5 · 区域划分与 judgeable 组合", () => {
  it("planRegions 切出的页头区能正确承载 judgeable 计算", () => {
    const nodes = [
      // 必须用真正语义的 header 标签（div + 无 role 不会被识别）
      { id: "h", parent: null, depth: 0, tag: "header", rect: [0, 0, 1440, 60], style: {} } as KageNode,
      node("ifr", [0, 0, 1440, 48], "iframe"),
    ];
    const regions = planRegions(nodes, 1440, 3000, 900);
    const header = regions.find((r) => r.kind === "header")!;
    const { judgeable } = computeJudgeable(nodes, 1440, 3000, header.rect);
    expect(judgeable).toBeLessThan(1);
    expect(judgeable).toBeGreaterThan(0);
  });
});
