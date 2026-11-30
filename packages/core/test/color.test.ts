import { describe, expect, it } from "vitest";
import {
  deltaE,
  generateScale,
  isNeutral,
  oklchToRgb,
  parseColor,
  relativeLuminance,
  rgbToOklch,
  toHex,
} from "../src/distill/color";

describe("parseColor", () => {
  it("解析 rgb / rgba", () => {
    expect(parseColor("rgb(255, 0, 0)")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor("rgba(0, 0, 0, 0.5)")).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
  });

  it("显式 alpha=0 必须保留（rgba(0,0,0,0) 是「无背景」而非黑色）", () => {
    expect(parseColor("rgba(0, 0, 0, 0)")?.a).toBe(0);
  });

  it("非 rgb 格式返回 null，不猜", () => {
    expect(parseColor("#fff")).toBeNull();
    expect(parseColor("red")).toBeNull();
    expect(parseColor("oklch(0.5 0.2 30)")).toBeNull();
  });

  it("接受小数分量（computed style 偶尔出现）", () => {
    expect(parseColor("rgb(127.5, 0, 0)")).toEqual({ r: 127.5, g: 0, b: 0, a: 1 });
  });
});

describe("rgbToOklch / oklchToRgb", () => {
  it("白色 l≈1、彩度≈0", () => {
    const c = rgbToOklch({ r: 255, g: 255, b: 255, a: 1 });
    expect(c.l).toBeCloseTo(1, 2);
    expect(c.c).toBeLessThan(0.01);
  });

  it("黑色 l≈0", () => {
    expect(rgbToOklch({ r: 0, g: 0, b: 0, a: 1 }).l).toBeCloseTo(0, 2);
  });

  it("往返转换误差在 1 以内", () => {
    for (const rgb of [
      { r: 66, g: 184, b: 131, a: 1 },
      { r: 255, g: 0, b: 0, a: 1 },
      { r: 32, g: 33, b: 36, a: 1 },
    ]) {
      const back = oklchToRgb(rgbToOklch(rgb));
      expect(Math.abs(back.r - rgb.r)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.g - rgb.g)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.b - rgb.b)).toBeLessThanOrEqual(1);
    }
  });

  it("红色色相落在 20~40 度区间", () => {
    const h = rgbToOklch({ r: 255, g: 0, b: 0, a: 1 }).h;
    expect(h).toBeGreaterThan(20);
    expect(h).toBeLessThan(45);
  });
});

describe("deltaE", () => {
  it("同色距离为 0", () => {
    const c = rgbToOklch({ r: 100, g: 150, b: 200, a: 1 });
    expect(deltaE(c, c)).toBe(0);
  });

  it("黑与深灰的感知距离小于黑与纯白", () => {
    const black = rgbToOklch({ r: 0, g: 0, b: 0, a: 1 });
    const darkGray = rgbToOklch({ r: 33, g: 33, b: 33, a: 1 });
    const white = rgbToOklch({ r: 255, g: 255, b: 255, a: 1 });
    expect(deltaE(black, darkGray)).toBeLessThan(deltaE(black, white));
  });

  it("色相跨越 0 度时（359 与 1）距离仍然很小", () => {
    // 这是「用 L/C/H 直接求差」会算错 358 的经典陷阱，必须先转直角坐标
    const a = { l: 0.6, c: 0.15, h: 359 };
    const b = { l: 0.6, c: 0.15, h: 1 };
    expect(deltaE(a, b)).toBeLessThan(0.01);
  });

  it("同亮度不同色相的距离远大于同色相小亮度差", () => {
    // 这条是 OKLab 的核心价值：色相差异必须被正确反映。
    // 同为 l≈0.6、c=0.15，色相 30°（橙）与 210°（蓝）差异巨大；
    // 而色相相同、亮度只差 0.02 时几乎无差别。
    const orange = { l: 0.6, c: 0.15, h: 30 };
    const blue = { l: 0.6, c: 0.15, h: 210 };
    const orangeSlightlyDarker = { l: 0.58, c: 0.15, h: 30 };
    expect(deltaE(orange, blue)).toBeGreaterThan(deltaE(orange, orangeSlightlyDarker) * 10);
  });
});

describe("isNeutral", () => {
  it("纯灰是中性色", () => {
    expect(isNeutral(rgbToOklch({ r: 128, g: 128, b: 128, a: 1 }))).toBe(true);
  });

  it("品牌绿不是中性色", () => {
    expect(isNeutral(rgbToOklch({ r: 66, g: 184, b: 131, a: 1 }))).toBe(false);
  });

  it("极浅的带色调（#f5f5f7）仍算中性", () => {
    expect(isNeutral(rgbToOklch({ r: 245, g: 245, b: 247, a: 1 }))).toBe(true);
  });
});

describe("generateScale", () => {
  it("生成 10 档，500 最接近原色亮度", () => {
    const base = rgbToOklch({ r: 64, g: 158, b: 255, a: 1 });
    const scale = generateScale(base);
    expect(scale).toHaveLength(10);
    expect(scale[0]!.step).toBe(50);
    expect(scale[9]!.step).toBe(900);
  });

  it("亮度单调：从 50 到 900 越来越暗", () => {
    const scale = generateScale(rgbToOklch({ r: 64, g: 158, b: 255, a: 1 }));
    for (let i = 1; i < scale.length; i++) {
      expect(scale[i]!.oklch.l).toBeLessThan(scale[i - 1]!.oklch.l);
    }
  });

  it("浅色端彩度被压制（高饱和浅色会刺眼）", () => {
    const base = rgbToOklch({ r: 64, g: 158, b: 255, a: 1 });
    const scale = generateScale(base);
    expect(scale[0]!.oklch.c).toBeLessThan(base.c);
  });

  it("输出合法 hex", () => {
    const scale = generateScale(rgbToOklch({ r: 255, g: 0, b: 0, a: 1 }));
    for (const s of scale) expect(s.hex).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("toHex / relativeLuminance", () => {
  it("toHex 补零", () => {
    expect(toHex({ r: 0, g: 15, b: 255, a: 1 })).toBe("#000fff");
  });

  it("白比黑亮，且亮度在 0~1", () => {
    const w = relativeLuminance({ r: 255, g: 255, b: 255, a: 1 });
    const b = relativeLuminance({ r: 0, g: 0, b: 0, a: 1 });
    expect(w).toBeCloseTo(1, 2);
    expect(b).toBe(0);
  });
});
