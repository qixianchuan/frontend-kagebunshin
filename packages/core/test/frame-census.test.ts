import { describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import { censusPng, judgeBlankFrames, BLANK_COLOR_THRESHOLD } from "../src/verify/frame-census";

/**
 * 帧普查 / 非空帧前置条件（R71）。
 * 依据 verification-gates §1.3「byte-equal 不证明测的是想测的画面」+
 * readable-source §4.4「两侧都白屏时『一致』成立」。
 *
 * 实测盲区：两张全白图 → pixelmatch 差异 0 → 还原度 100 分。
 * 实测真实故障：白屏产物拿 98.7 分（"优秀"），而产物只有 1 种颜色。
 */

/** 造一张纯色图 */
function solid(w: number, h: number, rgb: [number, number, number] = [255, 255, 255]): PNG {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) {
    p.data[i * 4] = rgb[0];
    p.data[i * 4 + 1] = rgb[1];
    p.data[i * 4 + 2] = rgb[2];
    p.data[i * 4 + 3] = 255;
  }
  return p;
}

/** 造一张「白底 + n 种不同颜色的小块」（模拟有内容的画面） */
function withColors(w: number, h: number, n: number): PNG {
  const p = solid(w, h, [255, 255, 255]);
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    p.data[idx] = i * 7 % 256;
    p.data[idx + 1] = i * 13 % 256;
    p.data[idx + 2] = i * 29 % 256;
    p.data[idx + 3] = 255;
  }
  return p;
}

describe("censusPng（R71）", () => {
  it("纯白图 → 1 种颜色、判 blank", () => {
    const c = censusPng(solid(100, 100));
    expect(c.distinctColors).toBe(1);
    expect(c.dominantRatio).toBe(1);
    expect(c.blank).toBe(true);
  });

  it("有内容的图（≥8 种颜色）→ 不判 blank", () => {
    const c = censusPng(withColors(100, 100, 50));
    expect(c.distinctColors).toBeGreaterThanOrEqual(BLANK_COLOR_THRESHOLD);
    expect(c.blank).toBe(false);
  });

  it("⚠ 白底黑字的极简页（主色占比高但颜色种类多）→ **不判 blank**", () => {
    // 实测真实产物最简 73 种 / 主色 97.3%；这里模拟「大量白 + 少量文字色」
    const p = solid(100, 100, [255, 255, 255]);
    // 前 200 像素画成 20 种颜色（模拟文字抗锯齿）
    for (let i = 0; i < 200; i++) {
      p.data[i * 4] = (i % 20) * 12;
      p.data[i * 4 + 1] = (i % 20) * 12;
      p.data[i * 4 + 2] = (i % 20) * 12;
    }
    const c = censusPng(p);
    expect(c.dominantRatio).toBeGreaterThan(0.97); // 主色极高
    expect(c.distinctColors).toBeGreaterThanOrEqual(20); // 但颜色种类多
    expect(c.blank).toBe(false); // 关键：不能因为主色占比高就判空白
  });

  it("零尺寸图不崩（返回 blank）", () => {
    const c = censusPng(new PNG({ width: 0, height: 0 }));
    expect(c.blank).toBe(true);
  });
});

describe("judgeBlankFrames（R71）", () => {
  const nonBlank = (n = 100) => censusPng(withColors(100, 100, n));
  const blank = () => censusPng(solid(100, 100));

  it("产物空 + 原图不空 → hasBlank 且指出是产物侧故障", () => {
    const v = judgeBlankFrames(nonBlank(), blank());
    expect(v.hasBlank).toBe(true);
    expect(v.renderedBlank).toBe(true);
    expect(v.originalBlank).toBe(false);
    expect(v.reason).toContain("产物白屏");
  });

  it("原图空 + 产物不空 → 指出是采集侧没拿到内容", () => {
    const v = judgeBlankFrames(blank(), nonBlank());
    expect(v.hasBlank).toBe(true);
    expect(v.reason).toContain("采集侧");
  });

  it("两侧都空 → 明确说「0 差异是假绿」", () => {
    const v = judgeBlankFrames(blank(), blank());
    expect(v.hasBlank).toBe(true);
    expect(v.reason).toContain("假绿");
    expect(v.advice).toContain("毫无意义");
  });

  it("两侧都有内容 → hasBlank=false，没有 advice", () => {
    const v = judgeBlankFrames(nonBlank(), nonBlank());
    expect(v.hasBlank).toBe(false);
    expect(v.advice).toBe("");
  });
});
