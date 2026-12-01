import { describe, expect, it } from "vitest";
import { charCoverage, computeFidelity, type ContentStats } from "../src/verify/fidelity";

const stats = (patch: Partial<ContentStats> = {}): ContentStats => ({
  textChars: 1000,
  textSample: "这是一段测试文字包含常见字符快速上手深度指南",
  tags: { img: 10, svg: 20, path: 40, a: 30, button: 5, input: 5, iframe: 0 },
  docHeight: 5000,
  ...patch,
});

describe("charCoverage · 字符集合覆盖率", () => {
  it("完全相同为 1", () => {
    expect(charCoverage("abc中文", "abc中文")).toBe(1);
  });

  it("产物是原文子集时按比例", () => {
    // 原站 4 个不同字「abcd」，产物只有「ab」→ 2/4
    expect(charCoverage("abcd", "ab")).toBe(0.5);
  });

  it("忽略空白", () => {
    expect(charCoverage("a b c", "abc")).toBe(1);
  });

  it("原文为空视为完全覆盖（没有可比内容）", () => {
    expect(charCoverage("", "任意")).toBe(1);
    expect(charCoverage("", "")).toBe(1);
  });

  it("产物完全为空时覆盖率为 0", () => {
    expect(charCoverage("abc", "")).toBe(0);
  });

  it("对「整段丢失」敏感——实测 vuejs 的场景", () => {
    const source = "快速上手线上尝试Vue演练场JSFiddleStackBlitz";
    const target = "快速上手"; // 正文段落全丢，只剩标题
    expect(charCoverage(source, target)).toBeLessThan(0.4);
  });
});

describe("computeFidelity · 文字维度（最重要）", () => {
  it("文字全保留时 ratio=1", () => {
    const f = computeFidelity(stats(), stats());
    expect(f.text.ratio).toBe(1);
  });

  it("文字保留 62% 时 ratio≈0.62（实测 vuejs 的真实值）", () => {
    const f = computeFidelity(stats({ textChars: 4716 }), stats({ textChars: 2932 }));
    expect(f.text.ratio).toBeCloseTo(2932 / 4716, 3);
    expect(f.text.ratio).toBeLessThan(0.7);
  });

  it("文字不足 85% 时进入 deficits", () => {
    const f = computeFidelity(stats({ textChars: 1000 }), stats({ textChars: 620 }));
    expect(f.deficits.join(" ")).toContain("文字");
  });

  it("文字 100% 时不出文字缺口", () => {
    const f = computeFidelity(stats(), stats());
    expect(f.deficits.filter((d) => d.startsWith("文字"))).toHaveLength(0);
  });
});

describe("computeFidelity · SVG / 图片 / 交互", () => {
  it("SVG 全丢时 ratio=0（实测 vuejs 69→0 的场景）", () => {
    const f = computeFidelity(stats({ tags: { img: 0, svg: 69, path: 121, a: 0, button: 0, input: 0, iframe: 0 } }), stats({ tags: { img: 0, svg: 0, path: 0, a: 0, button: 0, input: 0, iframe: 0 } }));
    expect(f.svg.ratio).toBe(0);
  });

  it("原站没有 SVG 时不算缺口（不能因为 0/0 报错）", () => {
    const f = computeFidelity(stats({ tags: { img: 0, svg: 0, path: 0, a: 5, button: 0, input: 0, iframe: 0 } }), stats({ tags: { img: 0, svg: 0, path: 0, a: 5, button: 0, input: 0, iframe: 0 } }));
    expect(f.svg.ratio).toBe(1);
    expect(f.deficits.filter((d) => d.startsWith("SVG"))).toHaveLength(0);
  });

  it("交互元素按 a+button+input 合计（实测 example a 1→0）", () => {
    const f = computeFidelity(
      stats({ tags: { img: 0, svg: 0, path: 0, a: 1, button: 0, input: 0, iframe: 0 } }),
      stats({ tags: { img: 0, svg: 0, path: 0, a: 0, button: 0, input: 0, iframe: 0 } }),
    );
    expect(f.interactive.ratio).toBe(0);
    expect(f.deficits.join(" ")).toContain("交互");
  });

  it("图片部分丢失时按比例", () => {
    const f = computeFidelity(
      stats({ tags: { img: 10, svg: 0, path: 0, a: 0, button: 0, input: 0, iframe: 0 } }),
      stats({ tags: { img: 5, svg: 0, path: 0, a: 0, button: 0, input: 0, iframe: 0 } }),
    );
    expect(f.img.ratio).toBe(0.5);
  });
});

describe("computeFidelity · 综合与评级", () => {
  it("全维度 100% → total=1、评级「高」", () => {
    const f = computeFidelity(stats(), stats());
    expect(f.total).toBe(1);
    expect(f.grade).toBe("高");
  });

  it("文字双计：文字差比 SVG 差扣分更多", () => {
    const base = stats();
    const textBad = computeFidelity(base, stats({ textChars: 500 }));
    const svgBad = computeFidelity(base, stats({ tags: { ...base.tags, svg: 0 } }));
    expect(textBad.total).toBeLessThan(svgBad.total);
  });

  it("评级分档：≥0.95 高 / ≥0.8 中 / <0.8 低", () => {
    expect(computeFidelity(stats(), stats()).grade).toBe("高");
    // 构造中等：文字全对，但 SVG 全丢、交互全丢
    const mid = computeFidelity(
      stats({ tags: { img: 0, svg: 10, path: 0, a: 10, button: 0, input: 0, iframe: 0 } }),
      stats({ tags: { img: 0, svg: 0, path: 0, a: 0, button: 0, input: 0, iframe: 0 } }),
    );
    expect(mid.total).toBeLessThan(0.95);
    expect(["中", "低"]).toContain(mid.grade);
  });

  it("total 在 [0,1] 内", () => {
    const f = computeFidelity(stats(), stats({ textChars: 0, textSample: "", tags: { img: 0, svg: 0, path: 0, a: 0, button: 0, input: 0, iframe: 0 } }));
    expect(f.total).toBeGreaterThanOrEqual(0);
    expect(f.total).toBeLessThanOrEqual(1);
  });
});

describe("computeFidelity · 原站无该类元素时不适用（防假阳性）", () => {
  it("原站 0 个 SVG 时，svg.applicable=false，且不参与综合分", () => {
    // 实测踩到：某次采集 people 原站只有 0 个 svg，产物也 0，
    // `0/0` 被算成 100%，掩盖了「SVG 从来没还原过」。
    const f = computeFidelity(
      stats({ tags: { img: 0, svg: 0, path: 0, a: 5, button: 0, input: 0, iframe: 0 } }),
      stats({ tags: { img: 0, svg: 0, path: 0, a: 5, button: 0, input: 0, iframe: 0 } }),
    );
    expect(f.svg.applicable).toBe(false);
    // 全部维度都适用的同等情况应是 1；这里也应是 1（因为其他维度都对）
    expect(f.total).toBe(1);
  });

  it("原站有 SVG 但产物为 0 时，applicable=true 且 ratio=0（该扣就扣）", () => {
    const f = computeFidelity(
      stats({ tags: { img: 0, svg: 69, path: 0, a: 5, button: 0, input: 0, iframe: 0 } }),
      stats({ tags: { img: 0, svg: 0, path: 0, a: 5, button: 0, input: 0, iframe: 0 } }),
    );
    expect(f.svg.applicable).toBe(true);
    expect(f.svg.ratio).toBe(0);
    expect(f.total).toBeLessThan(1);
  });

  it("不适用维度不降低综合分：有无空 SVG 的等价页面得分相同", () => {
    const base = stats({ tags: { img: 0, svg: 0, path: 0, a: 5, button: 0, input: 0, iframe: 0 } });
    const withSvg = stats({ tags: { img: 0, svg: 5, path: 0, a: 5, button: 0, input: 0, iframe: 0 } });
    // 页面 A：原站/产物都无 SVG；页面 B：原站/产物都有 5 个 SVG
    const a = computeFidelity(base, base);
    const b = computeFidelity(withSvg, withSvg);
    expect(a.total).toBe(1);
    expect(b.total).toBe(1);
  });
});

describe("computeFidelity · 产物显著多于原站时报警（测量失真）", () => {
  it("产物文字是原站 1.5 倍时进 suspicious，不静默算 1.0", () => {
    // 实测：vuejs-doc 文字 1026/697、apple 3411/1615 —— 几乎都是原站没量全
    const f = computeFidelity(stats({ textChars: 697 }), stats({ textChars: 1026 }));
    expect(f.suspicious.join(" ")).toContain("文字");
    // 该维度仍按 min/source 算 1.0（不误判为缺失），但必须显式报警
    expect(f.text.ratio).toBe(1);
  });

  it("产物少于原站不进 suspicious（那是正常的缺失）", () => {
    const f = computeFidelity(stats({ textChars: 1000 }), stats({ textChars: 600 }));
    expect(f.suspicious).toEqual([]);
    expect(f.text.ratio).toBe(0.6);
  });

  it("相差在 1.3 倍以内不算可疑（正常波动）", () => {
    const f = computeFidelity(stats({ textChars: 1000 }), stats({ textChars: 1250 }));
    expect(f.suspicious).toEqual([]);
  });

  it("SVG / 图片同样检测", () => {
    const f = computeFidelity(
      stats({ tags: { img: 10, svg: 20, path: 0, a: 5, button: 0, input: 0, iframe: 0 } }),
      stats({ tags: { img: 30, svg: 20, path: 0, a: 5, button: 0, input: 0, iframe: 0 } }),
    );
    expect(f.suspicious.join(" ")).toContain("图片");
    expect(f.suspicious.join(" ")).not.toContain("SVG");
  });
});

describe("computeFidelity · 交互也纳入可疑检测", () => {
  it("产物交互元素显著多于原站时报警（实测 vuejs-inner 209 vs 125）", () => {
    const f = computeFidelity(
      stats({ tags: { img: 0, svg: 0, path: 0, a: 115, button: 10, input: 0, iframe: 0 } }),
      stats({ tags: { img: 0, svg: 0, path: 0, a: 189, button: 20, input: 0, iframe: 0 } }),
    );
    expect(f.suspicious.join(" ")).toContain("交互");
  });
});
