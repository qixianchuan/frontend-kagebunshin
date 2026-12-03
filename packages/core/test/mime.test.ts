import { describe, expect, it } from "vitest";
import { contentTypeFor, MIME } from "../src/util/mime";

/**
 * MIME 单一来源（R43）。
 *
 * 实测缺陷：web/server.ts 曾自带一份只有 9 项的 MIME 表，克隆产物里的
 * .webp/.gif/.avif 返回 application/octet-stream（浏览器不认图），.mp4 不能内联播放。
 */
describe("contentTypeFor", () => {
  it("关键类型齐全（图片/字体/视频/模块）", () => {
    expect(contentTypeFor("a.webp")).toBe("image/webp");
    expect(contentTypeFor("a.avif")).toBe("image/avif");
    expect(contentTypeFor("a.gif")).toBe("image/gif");
    expect(contentTypeFor("a.woff2")).toBe("font/woff2");
    expect(contentTypeFor("a.ttf")).toBe("font/ttf");
    expect(contentTypeFor("a.mp4")).toBe("video/mp4");
    expect(contentTypeFor("a.mjs")).toBe("text/javascript; charset=utf-8");
    expect(contentTypeFor("a.wasm")).toBe("application/wasm");
  });

  it("扩展名大小写不敏感（归档产物可能是 .PNG）", () => {
    expect(contentTypeFor("IMG.PNG")).toBe("image/png");
    expect(contentTypeFor("X.WOFF2")).toBe("font/woff2");
  });

  it("未知扩展名回退二进制流（不猜）", () => {
    expect(contentTypeFor("a.bin")).toBe("application/octet-stream");
    expect(contentTypeFor("noext")).toBe("application/octet-stream");
  });

  it("表里每个值都是合法 Content-Type", () => {
    for (const [ext, type] of Object.entries(MIME)) {
      expect(ext.startsWith(".")).toBe(true);
      expect(type).toMatch(/^[a-z]+\/[a-zA-Z0-9.+-]+/);
    }
  });
});
