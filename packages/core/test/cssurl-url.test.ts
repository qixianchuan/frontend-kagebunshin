import { describe, expect, it } from "vitest";
import { isExternalUrl, iterCssUrls, rewriteCssUrls } from "../src/util/cssurl";
import { checkCaptureUrl } from "../src/util/url";

describe("iterCssUrls", () => {
  it("三种引号形态都能取到", () => {
    expect([...iterCssUrls('url("a.png")')]).toEqual(["a.png"]);
    expect([...iterCssUrls("url('a.png')")]).toEqual(["a.png"]);
    expect([...iterCssUrls("url(a.png)")]).toEqual(["a.png"]);
  });

  it("容忍引号内外的空白", () => {
    expect([...iterCssUrls('url(  "a b.png"  )')]).toEqual(["a b.png"]);
    expect([...iterCssUrls("url( a.png )")]).toEqual(["a.png"]);
  });

  it("一次取多个，含伪元素常见的多背景", () => {
    const value = 'url("a.png"), url(\'b.png\'), url(c.png)';
    expect([...iterCssUrls(value)]).toEqual(["a.png", "b.png", "c.png"]);
  });

  it("带 data URI 时原样取出（由调用方判断是否本地化）", () => {
    const urls = [...iterCssUrls('url("data:image/png;base64,AAA")')];
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^data:image\/png/);
  });

  it("没有 url() 时返回空", () => {
    expect([...iterCssUrls("none")]).toEqual([]);
    expect([...iterCssUrls("")]).toEqual([]);
  });

  it("重复遍历不会因 lastIndex 残留而少结果（模块级正则的经典坑）", () => {
    const value = 'url("a.png") url("b.png")';
    const first = [...iterCssUrls(value)];
    const second = [...iterCssUrls(value)];
    expect(second).toEqual(first);
    expect(second).toHaveLength(2);
  });
});

describe("rewriteCssUrls", () => {
  it("命中时替换并计数", () => {
    const map = new Map([["a.png", "assets/a1.png"]]);
    const r = rewriteCssUrls('url("a.png")', (u) => map.get(u) ?? null);
    expect(r.value).toBe('url("assets/a1.png")');
    expect(r.rewritten).toBe(1);
    expect(r.kept).toBe(0);
  });

  it("未命中时保留原 URL 并计入 kept（不静默丢弃远程引用）", () => {
    const r = rewriteCssUrls('url("https://x.com/a.png")', () => null);
    expect(r.value).toBe('url("https://x.com/a.png")');
    expect(r.kept).toBe(1);
    expect(r.rewritten).toBe(0);
  });

  it("单引号输入也走同一条替换路径（refs.ts 漏检的同类问题）", () => {
    const map = new Map([["a.png", "b.png"]]);
    const r = rewriteCssUrls("url('a.png')", (u) => map.get(u) ?? null);
    expect(r.value).toBe('url("b.png")');
    expect(r.rewritten).toBe(1);
  });

  it("混合命中与未命中时分别计数", () => {
    const map = new Map([["a.png", "x/a.png"]]);
    const r = rewriteCssUrls('url("a.png"), url("b.png")', (u) => map.get(u) ?? null);
    expect(r.value).toBe('url("x/a.png"), url("b.png")');
    expect(r.rewritten).toBe(1);
    expect(r.kept).toBe(1);
  });

  it("没有 url() 时原样返回，不改动其它内容", () => {
    const r = rewriteCssUrls("linear-gradient(red, blue)", () => "x");
    expect(r.value).toBe("linear-gradient(red, blue)");
    expect(r.rewritten).toBe(0);
  });
});

describe("isExternalUrl", () => {
  it("识别外部与锚点", () => {
    expect(isExternalUrl("https://a.com/x.png")).toBe(true);
    expect(isExternalUrl("http://a.com/x.png")).toBe(true);
    expect(isExternalUrl("data:image/png;base64,AAA")).toBe(true);
    expect(isExternalUrl("#top")).toBe(true);
    expect(isExternalUrl("mailto:a@b.com")).toBe(true);
  });

  it("相对路径不算外部", () => {
    expect(isExternalUrl("assets/a.png")).toBe(false);
    expect(isExternalUrl("../css/style.css")).toBe(false);
    expect(isExternalUrl("index.html")).toBe(false);
  });
});

describe("checkCaptureUrl", () => {
  it("放行 http / https 并归一化", () => {
    expect(checkCaptureUrl("https://example.com").href).toBe("https://example.com/");
    expect(checkCaptureUrl("http://a.com/x?y=1").ok).toBe(true);
  });

  it("拒绝 file:// 并给出明确原因（本地文件读取）", () => {
    const r = checkCaptureUrl("file:///D:/secret.html");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("file:");
    expect(r.reason).toContain("安全");
  });

  it("拒绝 javascript: / ftp: / 自定义协议", () => {
    for (const u of ["javascript:alert(1)", "ftp://a.com/x", "chrome://settings", "ws://a.com"]) {
      const r = checkCaptureUrl(u);
      expect(r.ok).toBe(false);
      expect(r.reason).toMatch(/只支持 http/);
    }
  });

  it("空值与不合法输入给出可读原因，不是抛异常", () => {
    expect(checkCaptureUrl("").ok).toBe(false);
    expect(checkCaptureUrl("").reason).toContain("为空");
    const bad = checkCaptureUrl("not-a-url");
    expect(bad.ok).toBe(false);
    expect(bad.reason).toContain("不合法");
  });

  it("前后空白被容忍", () => {
    expect(checkCaptureUrl("  https://example.com  ").ok).toBe(true);
  });

  it("裸域名自动补 https://（www.baidu.com 这类直觉输入可直接用）", () => {
    expect(checkCaptureUrl("www.baidu.com")).toMatchObject({ ok: true, href: "https://www.baidu.com/" });
    expect(checkCaptureUrl("baidu.com/s?wd=test")).toMatchObject({ ok: true, href: "https://baidu.com/s?wd=test" });
    expect(checkCaptureUrl("localhost:3000")).toMatchObject({ ok: true, href: "https://localhost:3000/" });
    // 不带点号且无协议的词仍按非法输入拒绝，不能误判成域名
    expect(checkCaptureUrl("not-a-url").ok).toBe(false);
  });
});
