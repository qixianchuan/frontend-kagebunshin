import { describe, expect, it } from "vitest";
import { countUnrecoverable, findHotspots } from "../src/verify/report";
import type { KageNode } from "../src/ir/schema";

const n = (id: string, risk?: KageNode["risk"]): KageNode =>
  ({ id, parent: null, depth: 0, tag: "div", rect: [0, 0, 10, 10], style: {}, ...(risk ? { risk } : {}) }) as KageNode;

describe("countUnrecoverable", () => {
  it("统计 canvas / iframe / video / webgl / svg-inline", () => {
    const nodes = [
      n("a", "canvas"),
      n("b", "iframe"),
      n("c", "video"),
      n("d", "webgl"),
      n("e", "svg-inline"),
      n("f"),
    ];
    expect(countUnrecoverable(nodes)).toBe(5);
  });

  it("http-error 不算不可还原节点（那是整页失败，另一种信号）", () => {
    const nodes = [n("a", "http-error"), n("b", "canvas")];
    expect(countUnrecoverable(nodes)).toBe(1);
  });

  it("同一节点只算一次", () => {
    expect(countUnrecoverable([n("a", "canvas")])).toBe(1);
  });

  it("没有 risk 时为 0", () => {
    expect(countUnrecoverable([n("a"), n("b")])).toBe(0);
  });

  it("空数组为 0", () => {
    expect(countUnrecoverable([])).toBe(0);
  });
});

describe("findHotspots · 4×4 块连通聚合", () => {
  /** 造一张全零的 mark 图 */
  const blank = (w: number, h: number) => new Uint8Array(w * h);

  /** 在 mark 上填一个矩形区域为差异 */
  const fillRect = (mark: Uint8Array, w: number, x0: number, y0: number, rw: number, rh: number) => {
    for (let y = y0; y < y0 + rh; y++) {
      for (let x = x0; x < x0 + rw; x++) mark[y * w + x] = 1;
    }
  };

  it("无差异时无热块", () => {
    expect(findHotspots(blank(100, 100), 100, 100)).toEqual([]);
  });

  it("一个连续差异块聚合成一个矩形", () => {
    const w = 100;
    const mark = blank(w, 100);
    fillRect(mark, w, 20, 20, 40, 40);
    const hs = findHotspots(mark, w, 100);
    expect(hs).toHaveLength(1);
    expect(hs[0]!.x).toBeGreaterThanOrEqual(16);
    expect(hs[0]!.y).toBeGreaterThanOrEqual(16);
    expect(hs[0]!.w).toBeGreaterThanOrEqual(40);
  });

  it("分开的两块聚合成两个矩形", () => {
    const w = 100;
    const mark = blank(w, 100);
    fillRect(mark, w, 0, 0, 20, 20);
    fillRect(mark, w, 70, 70, 20, 20);
    expect(findHotspots(mark, w, 100)).toHaveLength(2);
  });

  it("稀疏差异不构成热块（低于 minRatio）", () => {
    const w = 100;
    const mark = blank(w, 100);
    // 每 8 个像素才 1 个差异，4×4 块内差异率 1/16 < 0.5
    for (let i = 0; i < mark.length; i += 8) mark[i] = 1;
    expect(findHotspots(mark, w, 100)).toEqual([]);
  });

  it("maxCount 限制返回数量，且按影响量降序", () => {
    const w = 200;
    const mark = blank(w, 200);
    // 大块 + 小块，大块应排前
    fillRect(mark, w, 0, 0, 80, 80);
    fillRect(mark, w, 150, 150, 20, 20);
    const hs = findHotspots(mark, w, 200, { maxCount: 1 });
    expect(hs).toHaveLength(1);
    expect(hs[0]!.w).toBeGreaterThan(50);
  });

  it("图太小切不出块时不炸", () => {
    expect(findHotspots(blank(2, 2), 2, 2, { block: 4 })).toEqual([]);
  });
});
