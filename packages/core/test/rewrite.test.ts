import { describe, expect, it } from "vitest";
import { buildAssetMap, rewriteHtmlRefs } from "../src/capture/rewrite";

/**
 * 路径重写是「扒源码」路线的生死线（实测：不重写 → 文字只剩 0.9%）。
 * 这里钉住三条最容易错的规则。
 */
describe("rewriteHtmlRefs", () => {
  const map = buildAssetMap([
    { url: "https://cn.vuejs.org/assets/app.js", localPath: "assets/a1.js", status: "ok" },
    { url: "https://cn.vuejs.org/assets/style.css", localPath: "assets/s1.css", status: "ok" },
    { url: "https://cdn.example.com/logo.png", localPath: "assets/l1.png", status: "ok" },
  ]);
  const docUrl = "https://cn.vuejs.org/guide/quick-start.html";

  it("站内绝对路径 /assets/x → 本地相对路径", () => {
    const { html, rewritten } = rewriteHtmlRefs(
      `<script src="/assets/app.js"></script>`,
      docUrl,
      map,
    );
    expect(html).toContain('src="assets/a1.js"');
    expect(rewritten).toBe(1);
  });

  it("跨域绝对 URL 已下载 → 换本地", () => {
    const { html } = rewriteHtmlRefs(`<img src="https://cdn.example.com/logo.png">`, docUrl, map);
    expect(html).toContain('src="assets/l1.png"');
  });

  it("相对路径 ./x 用文档 URL 解析后能命中", () => {
    // 相对 base 是 /guide/ 目录，指向 /guide/pic.png；表里没有 → 保留远程（补绝对）
    const { html, keptRemote } = rewriteHtmlRefs(`<img src="pic.png">`, docUrl, map);
    expect(html).toContain('src="https://cn.vuejs.org/guide/pic.png"');
    expect(keptRemote).toBe(1);
  });

  it("data: / #锚点 原样不动", () => {
    const { html, rewritten, keptRemote } = rewriteHtmlRefs(
      `<img src="data:image/png;base64,AAA"><a href="#top">x</a>`,
      docUrl,
      map,
    );
    expect(html).toContain('src="data:image/png;base64,AAA"');
    expect(rewritten).toBe(0);
    expect(keptRemote).toBe(0);
  });

  it("不动 <a href>（导航链接）", () => {
    const { html } = rewriteHtmlRefs(`<a href="/assets/app.js">下载</a>`, docUrl, map);
    // <a href> 不是资源加载属性，不应被改写
    expect(html).toContain('href="/assets/app.js"');
  });

  it("srcset 多候选逐个重写", () => {
    const { html } = rewriteHtmlRefs(
      `<img srcset="/assets/app.js 1x, /assets/style.css 2x">`,
      docUrl,
      map,
    );
    expect(html).toContain("assets/a1.js 1x");
    expect(html).toContain("assets/s1.css 2x");
  });

  it("带 query 的资源也能命中（容忍 query 差异）", () => {
    const m2 = buildAssetMap([
      { url: "https://cn.vuejs.org/assets/app.js", localPath: "assets/a1.js", status: "ok" },
    ]);
    const { html } = rewriteHtmlRefs(`<script src="/assets/app.js?v=3"></script>`, docUrl, m2);
    expect(html).toContain('src="assets/a1.js"');
  });

  it("非 stylesheet 的 link（如 canonical）不改", () => {
    const { html } = rewriteHtmlRefs(
      `<link rel="canonical" href="https://cn.vuejs.org/assets/app.js">`,
      docUrl,
      map,
    );
    expect(html).toContain('href="https://cn.vuejs.org/assets/app.js"');
  });
});
