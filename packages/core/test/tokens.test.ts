import { describe, expect, it } from "vitest";
import { extractDesignSystem } from "../src/distill/tokens";
import type { KageNode } from "../src/ir/schema";

function node(patch: Partial<KageNode> & Pick<KageNode, "id">): KageNode {
  return {
    parent: null,
    depth: 0,
    tag: "div",
    rect: [0, 0, 100, 100],
    style: {},
    ...patch,
  } as KageNode;
}

const meta = { source: "https://test.local/" };

describe("extractDesignSystem · 间距策略选择", () => {
  it("守栅格的站点走 grid 模式", () => {
    // 4/8/12/16/20 全是 4 的倍数，用量集中在栅格上
    const nodes = [
      ...Array.from({ length: 20 }, (_, i) => node({ id: `a${i}`, style: { "padding-top": "16px" } })),
      ...Array.from({ length: 15 }, (_, i) => node({ id: `b${i}`, style: { "padding-top": "8px" } })),
      ...Array.from({ length: 10 }, (_, i) => node({ id: `c${i}`, style: { "margin-top": "24px" } })),
      ...Array.from({ length: 5 }, (_, i) => node({ id: `d${i}`, style: { "margin-top": "12px" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.meta.strategy.spacing.mode).toBe("grid");
    expect(ds.meta.strategy.spacing.top5Coverage).toBe(1);
    // grid 模式下名称按基准倍数编号
    expect(ds.spacing.map((s) => s.name)).toContain("space-4");
  });

  it("不守栅格的站点降级为 frequency 模式，且保留原始怪值", () => {
    // 11/7/9 都不是 4 的倍数 —— 这是 apple 的真实特征
    const nodes = [
      ...Array.from({ length: 30 }, (_, i) => node({ id: `a${i}`, style: { "padding-top": "11px" } })),
      ...Array.from({ length: 25 }, (_, i) => node({ id: `b${i}`, style: { "padding-top": "7px" } })),
      ...Array.from({ length: 10 }, (_, i) => node({ id: `c${i}`, style: { "margin-top": "9px" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.meta.strategy.spacing.mode).toBe("frequency");
    // 关键：不能把 11px 吸附成 12px，否则产物就与原站不一致了
    expect(ds.spacing.map((s) => s.value)).toContain("11px");
    expect(ds.spacing.map((s) => s.value)).toContain("7px");
  });

  it("top5 判据不受长尾噪音影响（这是选它而非全量命中率的原因）", () => {
    // 主视觉守栅格（16/8 大量使用），但长尾有一堆 1~3px 的微调值
    const nodes = [
      ...Array.from({ length: 50 }, (_, i) => node({ id: `a${i}`, style: { "padding-top": "16px" } })),
      ...Array.from({ length: 40 }, (_, i) => node({ id: `b${i}`, style: { "padding-top": "8px" } })),
      ...Array.from({ length: 30 }, (_, i) => node({ id: `c${i}`, style: { "margin-top": "1px" } })),
      ...Array.from({ length: 30 }, (_, i) => node({ id: `d${i}`, style: { "margin-top": "2px" } })),
      ...Array.from({ length: 30 }, (_, i) => node({ id: `e${i}`, style: { "margin-top": "3px" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    // 全量命中率会被 1/2/3px 拖低（90/180 = 50%），但 top5 仍是栅格
    expect(ds.meta.strategy.spacing.coverage).toBeLessThan(0.8);
    expect(ds.meta.strategy.spacing.top5Coverage).toBeGreaterThan(0.8);
    expect(ds.meta.strategy.spacing.mode).toBe("grid");
  });

  it("0px 与负值不计入间距令牌", () => {
    const nodes = [
      ...Array.from({ length: 10 }, (_, i) => node({ id: `a${i}`, style: { "padding-top": "16px" } })),
      ...Array.from({ length: 10 }, (_, i) => node({ id: `b${i}`, style: { "margin-top": "0px" } })),
      ...Array.from({ length: 10 }, (_, i) => node({ id: `c${i}`, style: { "margin-top": "-8px" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.spacing.every((s) => s.px > 0)).toBe(true);
  });
});

describe("extractDesignSystem · 颜色", () => {
  it("中性色与品牌色分族", () => {
    const nodes = [
      ...Array.from({ length: 20 }, (_, i) => node({ id: `a${i}`, style: { color: "rgb(33, 33, 33)" } })),
      ...Array.from({ length: 20 }, (_, i) => node({ id: `b${i}`, style: { "background-color": "rgb(255, 255, 255)" } })),
      ...Array.from({ length: 10 }, (_, i) => node({ id: `c${i}`, style: { "background-color": "rgb(66, 184, 131)" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.meta.strategy.color.neutralCount).toBe(2); // 深灰 + 白
    expect(ds.meta.strategy.color.brandFamilies).toBe(1); // 品牌绿
  });

  it("完全透明色不计入", () => {
    const nodes = Array.from({ length: 20 }, (_, i) =>
      node({ id: `a${i}`, style: { "background-color": "rgba(0, 0, 0, 0)" } }),
    );
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.colors).toHaveLength(0);
  });

  it("相近色被聚类合并（ΔE < 0.02）", () => {
    // rgb(100,100,100) 与 rgb(101,101,101) 肉眼无法区分，应合成一个令牌
    const nodes = [
      ...Array.from({ length: 10 }, (_, i) => node({ id: `a${i}`, style: { color: "rgb(100, 100, 100)" } })),
      ...Array.from({ length: 10 }, (_, i) => node({ id: `b${i}`, style: { color: "rgb(101, 101, 101)" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.colors).toHaveLength(1);
    // 用量应合并
    expect(ds.colors[0]!.usage).toBe(20);
    // 代表值取用量最大的原始值
    expect(ds.colors[0]!.value).toBe("#646464");
  });

  it("品牌色带 10 档色阶", () => {
    const nodes = Array.from({ length: 20 }, (_, i) =>
      node({ id: `a${i}`, style: { "background-color": "rgb(64, 158, 255)" } }),
    );
    const ds = extractDesignSystem(nodes, meta);
    const primary = ds.colors.find((c) => c.name.startsWith("primary"));
    expect(primary).toBeDefined();
    expect(primary!.scale).toHaveLength(10);
    expect(primary!.scale!.map((s) => s.step)).toEqual([50, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
  });

  it("低频色进 leftovers 而非直接丢弃", () => {
    const nodes = [
      ...Array.from({ length: 20 }, (_, i) => node({ id: `a${i}`, style: { color: "rgb(0, 0, 0)" } })),
      node({ id: "rare", style: { color: "rgb(255, 0, 255)" } }),
    ];
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.colors.some((c) => c.value === "#ff00ff")).toBe(false);
    expect(ds.leftovers.colors).toContain("#ff00ff");
  });
});

describe("extractDesignSystem · 字体", () => {
  it("行高归一化为比值", () => {
    const nodes = Array.from({ length: 20 }, (_, i) =>
      node({ id: `a${i}`, text: "文字", style: { "font-size": "16px", "line-height": "24px" } }),
    );
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.typography[0]!.lineHeight).toBe(1.5);
  });

  it("字号吸附到 0.5px：14.4px → 14.5px 合并后不会出现碎档", () => {
    const nodes = [
      ...Array.from({ length: 10 }, (_, i) =>
        node({ id: `a${i}`, text: "x", style: { "font-size": "14.4px", "line-height": "21px" } }),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        node({ id: `b${i}`, text: "x", style: { "font-size": "14.6px", "line-height": "21px" } }),
      ),
    ];
    const ds = extractDesignSystem(nodes, meta);
    // 14.4 与 14.6 都吸附到 14.5，合并成一档
    expect(ds.typography).toHaveLength(1);
    expect(ds.typography[0]!.size).toBe(14.5);
  });

  it("无文本的容器不计入排版样本权重", () => {
    const nodes = [
      // 有文本：权重 3
      ...Array.from({ length: 5 }, (_, i) =>
        node({ id: `t${i}`, text: "内容", style: { "font-size": "16px" } }),
      ),
      // 无文本：权重 1
      ...Array.from({ length: 5 }, (_, i) => node({ id: `n${i}`, style: { "font-size": "16px" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    // 5*3 + 5*1 = 20
    expect(ds.typography[0]!.usage).toBe(20);
  });

  it("同名档位加序号（body 可能有多档）", () => {
    // 构造超过 8 档，中间会产生多个 body
    const sizes = ["56px", "44px", "40px", "34px", "28px", "24px", "21px", "17px", "14px", "12px", "10px"];
    const nodes = sizes.flatMap((size, i) =>
      Array.from({ length: 10 + i }, (_, j) =>
        node({ id: `n${i}_${j}`, text: "x", style: { "font-size": size } }),
      ),
    );
    const ds = extractDesignSystem(nodes, meta);
    const names = ds.typography.map((t) => t.name);
    // 名字必须唯一，否则下游无法引用
    expect(new Set(names).size).toBe(names.length);
  });

  it("最大字号必须保留（display 不被低频挤掉）", () => {
    // 最大字号只用了 2 次，其余档位用量都很高
    const nodes = [
      node({ id: "big", text: "x", style: { "font-size": "56px" } }),
      node({ id: "big2", text: "x", style: { "font-size": "56px" } }),
      ...["14px", "16px", "12px", "13px", "15px", "17px", "18px", "19px", "20px", "21px"].flatMap((size, i) =>
        Array.from({ length: 50 }, (_, j) => node({ id: `n${i}_${j}`, text: "x", style: { "font-size": size } })),
      ),
    ];
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.typography[0]!.role).toBe("display");
    expect(ds.typography[0]!.size).toBe(56);
  });
});

describe("extractDesignSystem · 圆角与阴影", () => {
  it("超过 100px 的圆角命名为 pill（980px 是胶囊按钮的常见写法）", () => {
    const nodes = [
      ...Array.from({ length: 20 }, (_, i) => node({ id: `a${i}`, style: { "border-radius": "980px" } })),
      ...Array.from({ length: 10 }, (_, i) => node({ id: `b${i}`, style: { "border-radius": "4px" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.radius.map((r) => r.name)).toContain("radius-pill");
    expect(ds.radius.map((r) => r.name)).toContain("radius-sm");
  });

  it("四角不同值取最大值作为代表", () => {
    const nodes = Array.from({ length: 10 }, (_, i) =>
      node({ id: `a${i}`, style: { "border-radius": "8px 8px 0px 0px" } }),
    );
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.radius[0]!.px).toBe(8);
  });

  it("box-shadow: none 不产生令牌", () => {
    const nodes = Array.from({ length: 20 }, (_, i) =>
      node({ id: `a${i}`, style: { "box-shadow": "none" } }),
    );
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.shadows).toHaveLength(0);
  });

  it("多层阴影记录层数", () => {
    const nodes = Array.from({ length: 10 }, (_, i) =>
      node({
        id: `a${i}`,
        style: { "box-shadow": "rgba(0,0,0,0.1) 0px 12px 32px 0px, rgba(0,0,0,0.08) 0px 2px 6px 0px" },
      }),
    );
    const ds = extractDesignSystem(nodes, meta);
    expect(ds.shadows[0]!.layers).toBe(2);
  });
});

describe("extractDesignSystem · 边界", () => {
  it("空节点数组不抛异常", () => {
    const ds = extractDesignSystem([], meta);
    expect(ds.colors).toEqual([]);
    expect(ds.typography).toEqual([]);
    expect(ds.spacing).toEqual([]);
    expect(ds.meta.nodeCount).toBe(0);
  });

  it("meta 记录来源与节点数，便于复核", () => {
    const ds = extractDesignSystem([node({ id: "a" })], { source: "https://x.test/p" });
    expect(ds.meta.source).toBe("https://x.test/p");
    expect(ds.meta.nodeCount).toBe(1);
    expect(ds.meta.extractedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe("extractDesignSystem · 非栅格值的命名与收录（产物令牌化专用）", () => {
  /** 造一个「守栅格 + 夹一个高频非栅格值」的站点 */
  const mixedFixture = () => {
    const nodes = [
      ...Array.from({ length: 50 }, (_, i) => node({ id: `g1_${i}`, style: { "padding-top": "16px" } })),
      ...Array.from({ length: 40 }, (_, i) => node({ id: `g2_${i}`, style: { "padding-top": "8px" } })),
      ...Array.from({ length: 30 }, (_, i) => node({ id: `off${i}`, style: { "padding-top": "18px" } })),
      ...Array.from({ length: 5 }, (_, i) => node({ id: `rare${i}`, style: { "padding-top": "10.4px" } })),
    ];
    return nodes;
  };

  it("默认不收录非栅格值（面向人工看色板时不该出现 18px 这种档位）", () => {
    const ds = extractDesignSystem(mixedFixture(), meta);
    expect(ds.spacing.every((s) => s.px % 4 === 0)).toBe(true);
  });

  it("includeFrequent 开启后收录高频非栅格值，且用 space-off- 命名", () => {
    const ds = extractDesignSystem(mixedFixture(), meta, { includeFrequent: true, frequentMinUsage: 8 });
    const off = ds.spacing.find((s) => s.px === 18);
    expect(off).toBeDefined();
    expect(off!.name).toBe("space-off-18");
    expect(off!.value).toBe("18px");
  });

  it("用量低于 frequentMinUsage 的碎值仍不收录", () => {
    const ds = extractDesignSystem(mixedFixture(), meta, { includeFrequent: true, frequentMinUsage: 8 });
    // 10.4px 只有 5 次，低于门槛 8
    expect(ds.spacing.find((s) => s.px === 10.4)).toBeUndefined();
  });

  it("亚像素值不与 1px 撞名（1px 叫 hairline，1.95px 叫 2xs）", () => {
    const nodes = [
      ...Array.from({ length: 10 }, (_, i) => node({ id: `a${i}`, style: { "padding-top": "1px" } })),
      ...Array.from({ length: 10 }, (_, i) => node({ id: `b${i}`, style: { "padding-top": "1.95px" } })),
      ...Array.from({ length: 30 }, (_, i) => node({ id: `c${i}`, style: { "padding-top": "16px" } })),
    ];
    const ds = extractDesignSystem(nodes, meta, { includeFrequent: true, frequentMinUsage: 8 });
    const names = ds.spacing.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    expect(ds.spacing.find((s) => s.px === 1)!.name).toBe("space-hairline");
    expect(ds.spacing.find((s) => s.px === 1.95)!.name).toBe("space-2xs");
  });

  it("大值用 space-wide- 命名（304px 不该叫 space-76）", () => {
    const nodes = [
      ...Array.from({ length: 20 }, (_, i) => node({ id: `a${i}`, style: { "padding-left": "304px" } })),
      ...Array.from({ length: 30 }, (_, i) => node({ id: `b${i}`, style: { "padding-top": "16px" } })),
    ];
    const ds = extractDesignSystem(nodes, meta);
    const wide = ds.spacing.find((s) => s.px === 304);
    expect(wide).toBeDefined();
    expect(wide!.name).toBe("space-wide-76");
  });

  it("所有令牌名唯一（否则 :root 里后一个会覆盖前一个）", () => {
    const ds = extractDesignSystem(mixedFixture(), meta, { includeFrequent: true, frequentMinUsage: 4 });
    const names = ds.spacing.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
