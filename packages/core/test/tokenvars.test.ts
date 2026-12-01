import { describe, expect, it } from "vitest";
import {
  buildTokenVars,
  pruneUnusedVars,
  renderRootVars,
  replaceDecl,
} from "../src/codegen/tokenvars";
import type { DesignSystem } from "../src/distill/tokens";

/** 最小设计系统 fixture：只放测试需要的字段 */
function ds(patch: Partial<DesignSystem> = {}): DesignSystem {
  return {
    meta: {
      source: "https://test.local/",
      extractedAt: "2026-12-01T00:00:00.000Z",
      nodeCount: 10,
      strategy: {
        spacing: { mode: "grid", base: 4, coverage: 1, top5Coverage: 1 },
        color: { clusterThreshold: 0.02, neutralCount: 2, brandFamilies: 1 },
      },
    },
    colors: [
      {
        name: "primary-500",
        value: "#409eff",
        usage: 20,
        confidence: 1,
        oklch: [0.65, 0.16, 250],
      },
    ],
    typography: [
      {
        name: "body",
        value: "16px/1.5",
        usage: 100,
        confidence: 1,
        family: "Inter",
        size: 16,
        weight: 400,
        lineHeight: 1.5,
        letterSpacing: 0,
        role: "body",
      },
    ],
    spacing: [
      { name: "space-1", value: "4px", usage: 50, confidence: 1, px: 4 },
      { name: "space-4", value: "16px", usage: 80, confidence: 1, px: 16 },
    ],
    radius: [{ name: "radius-sm", value: "4px", usage: 10, confidence: 1, px: 4 }],
    shadows: [],
    leftovers: { colors: [], spacing: [] },
    ...patch,
  };
}

describe("buildTokenVars", () => {
  it("间距令牌建 var 表，名称加域前缀避免撞名", () => {
    const t = buildTokenVars(ds());
    expect(t.spacing.get("16px")).toBe("--space-4");
    expect(t.vars.get("--space-4")).toBe("16px");
  });

  it("字号令牌单独成表（与间距同名不同域）", () => {
    const t = buildTokenVars(ds());
    // 关键：16px 同时是 space-4 和 body 的字号，两张表必须各自独立
    expect(t.spacing.get("16px")).toBe("--space-4");
    expect(t.fontSize.get("16px")).toBe("--text-body");
  });

  it("行高令牌用比值", () => {
    const t = buildTokenVars(ds());
    expect(t.lineHeight.get("1.5")).toBe("--leading-body");
  });

  it("颜色只登记变量，不参与值匹配（hex 与 rgb 格式不同）", () => {
    const t = buildTokenVars(ds());
    expect(t.vars.get("--color-primary-500")).toBe("#409eff");
    // 产物里的声明是 rgb(...) 形式，与 hex 对不上，故 color 表不用于替换
    expect(t.color.get("rgb(64, 158, 255)")).toBeUndefined();
  });

  it("空设计系统不抛异常", () => {
    const t = buildTokenVars(ds({ spacing: [], typography: [], colors: [], radius: [], shadows: [] }));
    expect(t.vars.size).toBe(0);
  });
});

describe("replaceDecl · 按属性域选表（核心正确性）", () => {
  it("padding 用间距令牌", () => {
    const t = buildTokenVars(ds());
    expect(replaceDecl("padding-top", "16px", t)).toBe("var(--space-4)");
    expect(replaceDecl("padding", "16px", t)).toBe("var(--space-4)");
    expect(replaceDecl("margin-left", "4px", t)).toBe("var(--space-1)");
    expect(replaceDecl("gap", "16px", t)).toBe("var(--space-4)");
    expect(replaceDecl("row-gap", "4px", t)).toBe("var(--space-1)");
  });

  it("font-size 用字号令牌，绝不用间距令牌", () => {
    const t = buildTokenVars(ds());
    const r = replaceDecl("font-size", "16px", t);
    expect(r).toBe("var(--text-body)");
    // 这是本轮最重要的一条断言：16px 同时存在于两张表，
    // 若实现时不按属性名分流，font-size 会拿到 --space-4（视觉等价但语义错）
    expect(r).not.toBe("var(--space-4)");
  });

  it("未命中令牌的值原样保留（返回 null 由调用方发原值）", () => {
    const t = buildTokenVars(ds());
    // 负 margin 是重叠布局，不是设计系统概念
    expect(replaceDecl("margin-top", "-11px", t)).toBeNull();
    // 碎值
    expect(replaceDecl("padding-top", "19.2px", t)).toBeNull();
    // 不属于任何域的属性
    expect(replaceDecl("width", "16px", t)).toBeNull();
    expect(replaceDecl("border-top-width", "16px", t)).toBeNull();
  });

  it("domains 可限制替换范围", () => {
    const t = buildTokenVars(ds());
    // 只开 fontSize 时，padding 不换
    expect(replaceDecl("padding-top", "16px", t, { domains: ["fontSize"] })).toBeNull();
    expect(replaceDecl("font-size", "16px", t, { domains: ["fontSize"] })).toBe("var(--text-body)");
  });

  it("圆角只认单值（多角值与单值令牌不等价）", () => {
    const t = buildTokenVars(ds());
    expect(replaceDecl("border-radius", "4px", t)).toBe("var(--radius-sm)");
    expect(replaceDecl("border-radius", "4px 4px 0px 0px", t)).toBeNull();
  });

  it("空阴影表时不替换 box-shadow", () => {
    const t = buildTokenVars(ds());
    expect(replaceDecl("box-shadow", "0 1px 2px rgba(0,0,0,.1)", t)).toBeNull();
  });

  it("统计按域累加", () => {
    const t = buildTokenVars(ds());
    replaceDecl("padding-top", "16px", t);
    replaceDecl("margin-top", "4px", t);
    replaceDecl("font-size", "16px", t);
    expect(t.stats.replaced).toBe(3);
    expect(t.stats.byDomain["spacing"]).toBe(2);
    expect(t.stats.byDomain["fontSize"]).toBe(1);
  });
});

describe("renderRootVars", () => {
  it("生成 :root 块", () => {
    const t = buildTokenVars(ds());
    const css = renderRootVars(t);
    expect(css).toContain(":root {");
    expect(css).toContain("--space-4: 16px;");
    expect(css).toContain("--text-body: 16px;");
  });

  it("空表返回空串（不产出无用规则）", () => {
    const t = buildTokenVars(ds({ spacing: [], typography: [], colors: [], radius: [], shadows: [] }));
    expect(renderRootVars(t)).toBe("");
  });
});

describe("pruneUnusedVars", () => {
  it("只保留实际用到的变量", () => {
    const t = buildTokenVars(ds());
    const pruned = pruneUnusedVars(t, new Set(["--space-4"]));
    expect(pruned.vars.has("--space-4")).toBe(true);
    expect(pruned.vars.has("--space-1")).toBe(false);
    // 映射表不受裁剪影响（后续替换仍要能查到）
    expect(pruned.spacing.get("4px")).toBe("--space-1");
  });

  it("一个都没用到时 :root 为空", () => {
    const t = buildTokenVars(ds());
    const pruned = pruneUnusedVars(t, new Set());
    expect(renderRootVars(pruned)).toBe("");
  });
});
