import { describe, expect, it } from "vitest";
import { buildAssetMap, rewriteHtmlRefs, urlToSitePath, relFrom } from "../src/capture/rewrite";

/**
 * 路径重写是「扒源码」路线的生死线（实测：不重写 → 文字只剩 0.9%）。
 * v2 起改为「镜像原站目录结构」，URL → 相对站点根的路径，再用相对路径互指。
 */
describe("urlToSitePath / relFrom", () => {
  it("URL 路径原样映射（保留目录结构）", () => {
    expect(urlToSitePath("https://cn.vuejs.org/assets/chunks/runtime.js")).toBe("assets/chunks/runtime.js");
    expect(urlToSitePath("https://cn.vuejs.org/guide/")).toBe("guide/index.html");
  });
  it("目录穿越被清洗", () => {
    expect(urlToSitePath("https://x.com/a/../../etc/passwd")).toBe("etc/passwd");
  });
  it("relFrom 从文件所在目录算相对路径", () => {
    expect(relFrom("guide/quick-start.html", "assets/app.js")).toBe("../assets/app.js");
    expect(relFrom("index.html", "assets/app.js")).toBe("assets/app.js");
  });
});

describe("rewriteHtmlRefs（镜像结构 + 相对化）", () => {
  const map = buildAssetMap([
    { url: "https://cn.vuejs.org/assets/app.js", localPath: "assets/app.js", status: "ok" },
    { url: "https://cn.vuejs.org/assets/style.css", localPath: "assets/style.css", status: "ok" },
    { url: "https://cdn.example.com/logo.png", localPath: "_ext/cdn.example.com/logo.png", status: "ok" },
  ]);
  const docUrl = "https://cn.vuejs.org/guide/quick-start.html";
  const docRel = "guide/quick-start.html";

  it("站内绝对路径 /assets/x → 相对当前文档的路径", () => {
    const { text, rewritten } = rewriteHtmlRefs(`<script src="/assets/app.js"></script>`, docUrl, docRel, map);
    expect(text).toContain('src="../assets/app.js"');
    expect(rewritten).toBe(1);
  });

  it("跨域绝对 URL 已下载 → 本地相对路径", () => {
    const { text } = rewriteHtmlRefs(`<img src="https://cdn.example.com/logo.png">`, docUrl, docRel, map);
    expect(text).toContain('src="../_ext/cdn.example.com/logo.png"');
  });

  it("未下载的相对路径 → 补成绝对远程（保留可加载性）", () => {
    const { text, keptRemote } = rewriteHtmlRefs(`<img src="pic.png">`, docUrl, docRel, map);
    expect(text).toContain('src="https://cn.vuejs.org/guide/pic.png"');
    expect(keptRemote).toBe(1);
  });

  it("data: / #锚点 原样不动", () => {
    const { text, rewritten, keptRemote } = rewriteHtmlRefs(
      `<img src="data:image/png;base64,AAA"><a href="#top">x</a>`, docUrl, docRel, map,
    );
    expect(text).toContain('src="data:image/png;base64,AAA"');
    expect(rewritten).toBe(0);
    expect(keptRemote).toBe(0);
  });

  it("不动 <a href>（导航链接）", () => {
    const { text } = rewriteHtmlRefs(`<a href="/assets/app.js">下载</a>`, docUrl, docRel, map);
    expect(text).toContain('href="/assets/app.js"');
  });

  it("srcset 多候选逐个重写", () => {
    const { text } = rewriteHtmlRefs(`<img srcset="/assets/app.js 1x, /assets/style.css 2x">`, docUrl, docRel, map);
    expect(text).toContain("../assets/app.js 1x");
    expect(text).toContain("../assets/style.css 2x");
  });

  it("带 query 的资源也能命中", () => {
    const { text } = rewriteHtmlRefs(`<script src="/assets/app.js?v=3"></script>`, docUrl, docRel, map);
    expect(text).toContain('src="../assets/app.js"');
  });

  it("非 stylesheet 的 link（canonical）不改", () => {
    const { text } = rewriteHtmlRefs(`<link rel="canonical" href="https://cn.vuejs.org/assets/app.js">`, docUrl, docRel, map);
    expect(text).toContain('href="https://cn.vuejs.org/assets/app.js"');
  });

  it("内联 <style> 里的 url() 也重写", () => {
    const { text } = rewriteHtmlRefs(
      `<style>.a{background:url(/assets/logo.png)}</style>`.replace("/assets/logo.png", "/assets/app.js"),
      docUrl, docRel, map,
    );
    expect(text).toContain("url(");
    expect(text).toContain("assets/app.js");
  });
});
