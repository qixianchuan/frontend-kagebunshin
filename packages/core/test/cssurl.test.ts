import { describe, expect, it } from "vitest";
import { iterCssUrls, rewriteCssUrls, isExternalUrl } from "../src/util/cssurl";

/**
 * CSS url() 解析（R46）。
 * 实测缺陷：iterCssUrls 共用模块级正则，两个生成器交错消费会互相踩 lastIndex。
 */
describe("iterCssUrls · 并发安全（R46）", () => {
  it("两个生成器交错消费互不干扰", () => {
    const g1 = iterCssUrls("url(a.png) url(b.png) url(c.png) url(d.png)");
    const g2 = iterCssUrls("url(x.png) url(y.png)");
    const seen1: string[] = [];
    const seen2: string[] = [];
    let a = g1.next();
    let b = g2.next();
    if (!a.done) seen1.push(a.value);
    if (!b.done) seen2.push(b.value);
    while (!a.done || !b.done) {
      if (!a.done) {
        a = g1.next();
        if (!a.done) seen1.push(a.value);
      }
      if (!b.done) {
        b = g2.next();
        if (!b.done) seen2.push(b.value);
      }
    }
    expect(seen1).toEqual(["a.png", "b.png", "c.png", "d.png"]);
    expect(seen2).toEqual(["x.png", "y.png"]);
  });

  it("单个生成器完整遍历（回归：不重复、不丢）", () => {
    expect([...iterCssUrls("url(a) url(b) url(c)")]).toEqual(["a", "b", "c"]);
  });

  it("各种引号形态都能取到", () => {
    expect([...iterCssUrls(`url(x.png) url("y.png") url('z.png')`)]).toEqual(["x.png", "y.png", "z.png"]);
  });
});

describe("rewriteCssUrls", () => {
  it("命中替换为 url(\"...\")，未命中保留原值并计数", () => {
    const r = rewriteCssUrls(`url(a.png) url(https://x/b.png)`, (u) => (u === "a.png" ? "assets/a.png" : null));
    expect(r.value).toBe(`url("assets/a.png") url("https://x/b.png")`);
    expect(r.rewritten).toBe(1);
    expect(r.kept).toBe(1);
  });

  it("空 url() 不处理", () => {
    const r = rewriteCssUrls("url()", () => "X");
    expect(r.rewritten).toBe(0);
  });
});

describe("isExternalUrl", () => {
  it("外部/伪协议/锚点都算外部", () => {
    for (const u of ["https://x/a", "data:image/png;base64,A", "mailto:a@b", "javascript:x", "#sec"]) {
      expect(isExternalUrl(u)).toBe(true);
    }
    expect(isExternalUrl("assets/a.png")).toBe(false);
  });
});
