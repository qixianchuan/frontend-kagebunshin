import { describe, expect, it } from "vitest";
import { extractDesignSystem } from "../src/distill/tokens";
import { buildTokenVars } from "../src/codegen/tokenvars";
import type { KageNode } from "../src/ir/schema";

/**
 * 圆角/阴影令牌命名唯一性（R48）。
 *
 * 实测缺陷：超出 sm/md/lg/xl 四档后命名被钳到 xl → 第 5 档与第 4 档同名，
 * buildTokenVars 用值做 key 时静默覆盖，5 个令牌只剩 4 个变量。
 */
const nodes = (styles: Array<Record<string, string>>): KageNode[] =>
  styles.map((s, i) => ({
    id: `n${i}`, parent: null, depth: 0, tag: "div",
    rect: [0, i * 10, 10, 10], style: s, text: "x",
  } as unknown as KageNode));

describe("distill 令牌命名唯一性（R48）", () => {
  it("5 档圆角：命名不重复，下游变量数与令牌数一致", () => {
    const ns = [2, 4, 8, 12, 16].flatMap((v) =>
      nodes([{ "border-radius": `${v}px` }, { "border-radius": `${v}px` }]),
    );
    const ds = extractDesignSystem(ns, { source: "t" });
    expect(ds.radius.length).toBe(5);
    expect(new Set(ds.radius.map((r) => r.name)).size).toBe(5);
    const tv = buildTokenVars(ds);
    expect([...tv.vars.keys()].filter((k) => k.startsWith("--radius")).length).toBe(5);
  });

  it("5 档阴影：命名不重复，下游变量数与令牌数一致", () => {
    const shadows = [
      "0 1px 2px rgba(0,0,0,.1)",
      "0 2px 4px rgba(0,0,0,.1)",
      "0 4px 8px rgba(0,0,0,.1)",
      "0 8px 16px rgba(0,0,0,.1)",
      "0 16px 32px rgba(0,0,0,.1)",
    ];
    const ns = shadows.flatMap((v) => nodes([{ "box-shadow": v }, { "box-shadow": v }]));
    const ds = extractDesignSystem(ns, { source: "t" });
    expect(ds.shadows.length).toBe(5);
    expect(new Set(ds.shadows.map((s) => s.name)).size).toBe(5);
    const tv = buildTokenVars(ds);
    expect([...tv.vars.keys()].filter((k) => k.startsWith("--shadow")).length).toBe(5);
  });

  it("4 档以内仍用 sm/md/lg/xl（语义名不被破坏）", () => {
    const ns = [4, 8, 12, 16].flatMap((v) => nodes([{ "border-radius": `${v}px` }, { "border-radius": `${v}px` }]));
    const ds = extractDesignSystem(ns, { source: "t" });
    expect(ds.radius.map((r) => r.name)).toEqual(["radius-sm", "radius-md", "radius-lg", "radius-xl"]);
  });

  it("pill（>=100px）单独命名且不占序号", () => {
    const ns = [4, 8, 999].flatMap((v) => nodes([{ "border-radius": `${v}px` }, { "border-radius": `${v}px` }]));
    const ds = extractDesignSystem(ns, { source: "t" });
    const names = ds.radius.map((r) => r.name);
    expect(names).toContain("radius-pill");
    expect(new Set(names).size).toBe(names.length);
  });
});
