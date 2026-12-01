import { describe, expect, it } from "vitest";
import { isSafeCssDecl, sanitizeDecls } from "../src/util/cssguard";

describe("isSafeCssDecl · 合法值必须放行", () => {
  it("常见声明", () => {
    expect(isSafeCssDecl("padding-top", "16px")).toBe(true);
    expect(isSafeCssDecl("background-color", "rgb(240, 240, 240)")).toBe(true);
    expect(isSafeCssDecl("border-radius", "4px 4px 0px 0px")).toBe(true);
    expect(isSafeCssDecl("font-family", 'Quotes, -apple-system, "Segoe UI", sans-serif')).toBe(true);
    expect(isSafeCssDecl("background-image", 'url("../assets/a.png")')).toBe(true);
    expect(isSafeCssDecl("padding-top", "var(--space-4)")).toBe(true);
    expect(isSafeCssDecl("box-shadow", "rgba(0,0,0,.1) 0px 12px 32px 0px, rgba(0,0,0,.08) 0px 2px 6px 0px")).toBe(true);
  });

  it("负值与小数", () => {
    expect(isSafeCssDecl("margin-top", "-11px")).toBe(true);
    expect(isSafeCssDecl("padding-top", "10.4px")).toBe(true);
  });

  it("CSS 变量作为「值」是合法的（var() 在产物里到处都是）", () => {
    expect(isSafeCssDecl("padding-top", "var(--space-4)")).toBe(true);
    expect(isSafeCssDecl("gap", "var(--space-2xs)")).toBe(true);
  });

  it("CSS 变量作为「属性名」被拒——这是对的，:root 不走这条校验", () => {
    // 自定义属性名以 -- 开头，不匹配「首字符为小写字母」的属性名规则。
    // 这不影响产物：:root 里的 --space-* 由 renderRootVars 单独生成，
    // 而元素规则里的属性名永远是标准 CSS 属性（padding-top 等）。
    expect(isSafeCssDecl("--space-4", "16px")).toBe(false);
  });
});

describe("isSafeCssDecl · 注入必须拦截", () => {
  it("值含 } 闭合规则（实测能让整页黑屏的那条）", () => {
    expect(isSafeCssDecl("padding-top", "16px}body{display:none}.x{color:red")).toBe(false);
  });

  it("值含 { 开启规则", () => {
    expect(isSafeCssDecl("padding-top", "16px{")).toBe(false);
  });

  it("值含 ; 开新声明", () => {
    expect(isSafeCssDecl("padding-top", "16px;color:red")).toBe(false);
  });

  it("值含 < > 可用于提前闭合 style 标签", () => {
    expect(isSafeCssDecl("padding-top", "16px</style><script>alert(1)</script>")).toBe(false);
  });

  it("值含 @ 可开启 at-rule", () => {
    expect(isSafeCssDecl("padding-top", "@import url(//evil.com/x.css)")).toBe(false);
  });

  it("值含控制字符", () => {
    expect(isSafeCssDecl("padding-top", "16px\u0000")).toBe(false);
    expect(isSafeCssDecl("padding-top", "16px\ncolor:red")).toBe(false);
  });

  it("非法属性名", () => {
    expect(isSafeCssDecl("padding top", "16px")).toBe(false); // 含空格
    expect(isSafeCssDecl("Padding-Top", "16px")).toBe(false); // 大写
    expect(isSafeCssDecl("", "16px")).toBe(false);
    expect(isSafeCssDecl("a:b", "16px")).toBe(false);
  });

  it("空值", () => {
    expect(isSafeCssDecl("padding-top", "")).toBe(false);
  });

  it("超长值（>4000 字符）", () => {
    expect(isSafeCssDecl("padding-top", "1".repeat(4001))).toBe(false);
    expect(isSafeCssDecl("padding-top", "1".repeat(4000))).toBe(true);
  });
});

describe("sanitizeDecls", () => {
  it("保留安全项、丢弃危险项并给出原因", () => {
    const { safe, dropped } = sanitizeDecls([
      { prop: "padding-top", value: "16px" },
      { prop: "padding-left", value: "16px}body{display:none}" },
      { prop: "color", value: "rgb(1,2,3)" },
      { prop: "BAD PROP", value: "1px" },
      { prop: "margin", value: "" },
    ]);
    expect(safe.map((d) => d.prop)).toEqual(["padding-top", "color"]);
    expect(dropped).toHaveLength(3);
    expect(dropped[0]!.reason).toContain("非法字符");
    expect(dropped[1]!.reason).toContain("属性名");
    expect(dropped[2]!.reason).toContain("空值");
  });

  it("全空输入不炸", () => {
    const { safe, dropped } = sanitizeDecls([]);
    expect(safe).toEqual([]);
    expect(dropped).toEqual([]);
  });
});
