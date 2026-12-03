import { describe, expect, it } from "vitest";
import { isSafeLinkHref, isSafeResourceSrc } from "../src/util/urlattr";

/**
 * 产物 URL 属性协议白名单（R44）。
 *
 * 实测缺陷：node.href 直接 esc() 写进产物，javascript:/vbscript:/data:text/html
 * 全部原样保留，点一下就在本地执行脚本。
 */
describe("isSafeLinkHref", () => {
  it("放行正常链接与相对引用", () => {
    expect(isSafeLinkHref("https://example.com/a")).toBe(true);
    expect(isSafeLinkHref("http://example.com")).toBe(true);
    expect(isSafeLinkHref("mailto:a@b.com")).toBe(true);
    expect(isSafeLinkHref("tel:12345")).toBe(true);
    expect(isSafeLinkHref("/docs/x")).toBe(true);
    expect(isSafeLinkHref("#anchor")).toBe(true);
    expect(isSafeLinkHref("?q=1")).toBe(true);
    expect(isSafeLinkHref("docs/x.html")).toBe(true);
    expect(isSafeLinkHref("//cdn.example.com/a")).toBe(true);
  });

  it("拒绝执行类协议（含大小写与前后空白变体）", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(2)",
      " javascript:alert(3)",
      "\tjavascript:alert(4)",
      "\u0000javascript:alert(5)",
      "java\nscript:alert(6)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "blob:https://x/y",
    ]) {
      expect(isSafeLinkHref(bad)).toBe(false);
    }
  });

  it("空串与纯空白拒绝", () => {
    expect(isSafeLinkHref("")).toBe(false);
    expect(isSafeLinkHref("   ")).toBe(false);
  });
});

describe("isSafeResourceSrc", () => {
  it("img 允许 http/https/相对/data:image", () => {
    expect(isSafeResourceSrc("https://x/a.png")).toBe(true);
    expect(isSafeResourceSrc("/a.png")).toBe(true);
    expect(isSafeResourceSrc("data:image/png;base64,AAA")).toBe(true);
  });

  it("img 拒绝 data:text/html 与 javascript", () => {
    expect(isSafeResourceSrc("data:text/html,<script>")).toBe(false);
    expect(isSafeResourceSrc("javascript:alert(1)")).toBe(false);
  });

  it("iframe 连 data:image 也不允许", () => {
    expect(isSafeResourceSrc("data:image/png;base64,AAA", "iframe")).toBe(false);
    expect(isSafeResourceSrc("https://x/embed", "iframe")).toBe(true);
  });
});
