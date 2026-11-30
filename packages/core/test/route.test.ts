import { describe, expect, it } from "vitest";
import { depthOf, fileNameForRoute, routeOf } from "../src/util/route";
import { makeJobId, shortHash } from "../src/util/hash";

describe("routeOf", () => {
  it("从 URL 取路径，忽略 query 与 hash", () => {
    expect(routeOf("https://a.com/about")).toBe("/about");
    expect(routeOf("https://a.com/about/")).toBe("/about/");
    expect(routeOf("https://a.com/?utm_source=x#frag")).toBe("/");
    expect(routeOf("https://a.com/news/list.html?id=3")).toBe("/news/list.html");
  });

  it("首页与根路径归一", () => {
    expect(routeOf("https://a.com")).toBe("/");
    expect(routeOf("https://a.com/")).toBe("/");
  });

  it("非法输入兜底为 /", () => {
    expect(routeOf("not-a-url")).toBe("/");
  });

  it("解码百分号编码", () => {
    expect(routeOf("https://a.com/%E8%81%94%E7%B3%BB")).toBe("/联系");
  });
});

describe("fileNameForRoute", () => {
  it("首页 → index.html", () => {
    expect(fileNameForRoute("/")).toBe("index.html");
    expect(fileNameForRoute("")).toBe("index.html");
  });

  it("无尾斜杠 = 一个页面；有尾斜杠 = 目录首页", () => {
    expect(fileNameForRoute("/about")).toBe("about.html");
    expect(fileNameForRoute("/about/")).toBe("about/index.html");
  });

  it("多语言首页不互相覆盖（/zh-CN/ ≠ /）", () => {
    expect(fileNameForRoute("/zh-CN/")).toBe("zh-CN/index.html");
    expect(fileNameForRoute("/en-US/")).toBe("en-US/index.html");
  });

  it("多段无尾斜杠取最后一段（对齐织梦文档命名）", () => {
    expect(fileNameForRoute("/news/list")).toBe("list.html");
    expect(fileNameForRoute("/guide/quick-start.html")).toBe("quick-start.html");
    expect(fileNameForRoute("/news/list/")).toBe("list/index.html");
  });

  it("已带 .html 的保持原名", () => {
    expect(fileNameForRoute("/detail/post.html")).toBe("post.html");
  });

  it("覆盖规则优先于推断（aboutus.html）", () => {
    const rules = { "/about": "aboutus.html", "/news/list": "list.html" };
    expect(fileNameForRoute("/about", rules)).toBe("aboutus.html");
    expect(fileNameForRoute("/news/list", rules)).toBe("list.html");
    // 未覆盖的路由仍走推断
    expect(fileNameForRoute("/other", rules)).toBe("other.html");
  });

  it("去掉非法文件名字符", () => {
    expect(fileNameForRoute("/a:b*c")).toBe("a-b-c.html");
  });

  it("长路径名做长度截断", () => {
    const name = fileNameForRoute("/" + "x".repeat(120));
    expect(name.length).toBeLessThan(90);
    expect(name.endsWith(".html")).toBe(true);
  });
});

describe("depthOf", () => {
  it("用来算 ../ 的数量", () => {
    expect(depthOf("index.html")).toBe(0);
    expect(depthOf("zh-CN/index.html")).toBe(1);
    expect(depthOf("a/b/index.html")).toBe(2);
  });
});

describe("hash", () => {
  it("短哈希稳定且定长", () => {
    expect(shortHash("https://a.com", 8)).toBe(shortHash("https://a.com", 8));
    expect(shortHash("https://a.com", 8).length).toBe(8);
    expect(shortHash("https://a.com", 8)).not.toBe(shortHash("https://b.com", 8));
  });

  it("jobId 带时间戳且不含非法字符", () => {
    const id = makeJobId("https://a.com");
    expect(id).toMatch(/^\d{14}-[0-9a-f]{8}$/);
  });
});
