import { describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import { measureBand, combineBands, withinBand, pairwiseDiffRates, MIN_SESSIONS } from "../src/verify/bandwidth";

/**
 * 自比带宽（R69，verification-gates §1.3.2）。
 *
 * 「跨侧数字在自比带宽建立之前读不出意义。」
 * 五条硬纪律：≥4 次会话且逐次报值 / 容差先于数字固化 / 先判可比再入带宽 /
 *            选帧只看相位 / 两侧各建一份取更宽。
 */

/** 造一张纯色 PNG（w×h），便于精确控制差异像素数 */
function solidPng(w: number, h: number, rgb: [number, number, number] = [255, 255, 255]): Buffer {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      png.data[i] = rgb[0];
      png.data[i + 1] = rgb[1];
      png.data[i + 2] = rgb[2];
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

/** 造一张图，在左上角放 n 个黑像素（用于制造可控差异） */
function pngWithBlackPixels(w: number, h: number, n: number): Buffer {
  const png = new PNG({ width: w, height: h });
  png.data.fill(255);
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    png.data[idx] = 0;
    png.data[idx + 1] = 0;
    png.data[idx + 2] = 0;
    png.data[idx + 3] = 255;
  }
  return PNG.sync.write(png);
}

describe("pairwiseDiffRates（R69）", () => {
  it("完全相同的图 → 差异率全 0", () => {
    const p = solidPng(100, 100);
    const r = pairwiseDiffRates([p, p, p]);
    expect(r.rates).toEqual([0, 0, 0]); // C(3,2)=3 对
    expect(r.totalPixels).toBe(100 * 100);
  });

  it("4 个样本 → 6 对两两比对（不是 4 个相邻比）", () => {
    const p = solidPng(50, 50);
    const r = pairwiseDiffRates([p, p, p, p]);
    expect(r.rates.length).toBe(6);
  });

  it("尺寸不同 → 记 1.0（不可比，不当成 0 静默裁剪）", () => {
    const a = solidPng(100, 100);
    const b = solidPng(100, 120);
    const r = pairwiseDiffRates([a, b]);
    expect(r.rates[0]).toBe(1);
  });
});

describe("measureBand（R69）", () => {
  it("带宽 = 两两差异率的**最大值**（不是平均值）", () => {
    // 两张完全同 + 一张有 100 个黑像素 → 100/10000 = 1% 的那对必须成为带宽
    const base = solidPng(100, 100);
    const noisy = pngWithBlackPixels(100, 100, 100);
    const r = measureBand([
      { png: base, fingerprint: "same" },
      { png: base, fingerprint: "same" },
      { png: base, fingerprint: "same" },
      { png: noisy, fingerprint: "same" },
    ]);
    expect(r.band).toBeGreaterThan(0.009);
    expect(r.band).toBeLessThan(0.011);
    // 逐个样本都被报出来（纪律 1）
    expect(r.samples.length).toBe(6);
  });

  it("纪律 3：指纹不同的样本被剔除并计数（不平均进带宽）", () => {
    const base = solidPng(100, 100);
    const noisy = pngWithBlackPixels(100, 100, 500); // 5%
    const r = measureBand([
      { png: base, fingerprint: "h900|img0/0" },
      { png: base, fingerprint: "h900|img0/0" },
      { png: base, fingerprint: "h900|img0/0" },
      { png: noisy, fingerprint: "h4627|img14/14" }, // 另一个布局
    ]);
    expect(r.droppedSessions).toBe(1);
    expect(r.validSessions).toBe(3);
    expect(r.band).toBe(0); // 噪声样本被剔除，带宽没被污染
    expect(r.droppedSessions).toBe(1); // 但计数在，不静默
  });

  it("MIN_SESSIONS 常量 = 4（2 次不构成带宽）", () => {
    expect(MIN_SESSIONS).toBe(4);
  });
});

describe("combineBands（纪律 5：两侧各建，取更宽）", () => {
  it("取两侧更宽的那一侧，不让参照侧的运气背书", () => {
    const ref = { validSessions: 4, droppedSessions: 0, samples: [], band: 0.001, diffPixels: [], totalPixels: 100 };
    const rebuilt = { validSessions: 4, droppedSessions: 0, samples: [], band: 0.005, diffPixels: [], totalPixels: 100 };
    const c = combineBands(ref, rebuilt);
    expect(c.band).toBe(0.005); // 更宽的是被测侧
  });

  it("常数加在更宽那侧之上", () => {
    const ref = { validSessions: 4, droppedSessions: 0, samples: [], band: 0.001, diffPixels: [], totalPixels: 100 };
    const rebuilt = { validSessions: 4, droppedSessions: 0, samples: [], band: 0.001, diffPixels: [], totalPixels: 100 };
    expect(combineBands(ref, rebuilt, 0.002).band).toBeCloseTo(0.003, 6);
  });
});

describe("withinBand（R69）", () => {
  it("跨侧差异落在带宽内 → pass（不判为缺陷，那是分辨率下限）", () => {
    const band = { validSessions: 4, droppedSessions: 0, samples: [], band: 0.01, diffPixels: [], totalPixels: 100 };
    expect(withinBand(0.005, band).pass).toBe(true);
  });

  it("跨侧差异超出带宽 → fail，且给出超额量", () => {
    const band = { validSessions: 4, droppedSessions: 0, samples: [], band: 0.01, diffPixels: [], totalPixels: 100 };
    const r = withinBand(0.03, band);
    expect(r.pass).toBe(false);
    expect(r.margin).toBeCloseTo(0.02, 6);
  });
});
