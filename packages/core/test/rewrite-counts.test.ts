import { describe, expect, it } from "vitest";
import { rewriteHtmlRefs, rewriteCssText, buildAssetMap } from "../src/capture/rewrite";

/**
 * 引用重写必须报「一共扫了多少」，且分项之和必须等于总数（R55）。
 *
 * 源自外部方法论 gate-case-design §3.1：
 * 「一道检查必须报出它查了多少，否则它的沉默什么都不是。」
 * 只报「本地化 N / 保留远程 M」时，0/0 与 30/0 看不出区别 —— 一个没扫到东西的
 * 报告反而比真的扫了很多的报告更「干净」。
 */
const MAP = buildAssetMap([
  { url: "https://d.test/a.png", localPath: "assets/a.png", status: "ok" },
  { url: "https://d.test/b.png", localPath: "assets/b.png", status: "ok" },
  { url: "https://d.test/s.css", localPath: "css/s.css", status: "ok" },
  { url: "https://d.test/missing.png", status: "fail" },
]);

const sum = (r: { rewritten: number; keptRemote: number; failedDownload: number }): number =>
  r.rewritten + r.keptRemote + r.failedDownload;

describe("rewrite 统计口径（R55）", () => {
  it("HTML：分项之和 == totalRefs", () => {
    const html = `<img src="a.png"><img src="b.png"><img src="missing.png"><img src="https://other.test/x.png">`;
    const r = rewriteHtmlRefs(html, "https://d.test/", "index.html", MAP, new Set(["https://d.test/missing.png"]));
    expect(r.totalRefs).toBe(sum(r));
    expect(r.rewritten).toBe(2);
    expect(r.failedDownload).toBe(1); // 本想抓但失败 → 会破图
    expect(r.keptRemote).toBe(1); // 外链 → 正常保留
  });

  it("CSS：分项之和 == totalRefs", () => {
    const css = `.a{background:url(a.png)} .b{background:url(missing.png)} .c{background:url(https://other.test/y.png)}`;
    const r = rewriteCssText(css, "https://d.test/s.css", "css/s.css", MAP, new Set(["https://d.test/missing.png"]));
    expect(r.totalRefs).toBe(sum(r));
    expect(r.rewritten).toBe(1);
    expect(r.failedDownload).toBe(1);
    expect(r.keptRemote).toBe(1);
  });

  it("inline style 的引用并入 HTML 统计后仍自洽", () => {
    const html = `<img src="a.png"><style>.x{background:url(b.png)}</style>`;
    const r = rewriteHtmlRefs(html, "https://d.test/", "index.html", MAP);
    expect(r.totalRefs).toBe(2);
    expect(r.totalRefs).toBe(sum(r));
  });

  it("零引用时 totalRefs=0（诚实：确实没有，而不是没扫到）", () => {
    const r = rewriteHtmlRefs("<div>hello</div>", "https://d.test/", "index.html", MAP);
    expect(r.totalRefs).toBe(0);
    expect(sum(r)).toBe(0);
  });

  it("data:/javascript:/锚点不计入（它们本就不该本地化，也不算丢失）", () => {
    const html = `<img src="data:image/png;base64,AA"><a href="#x">a</a><a href="javascript:void(0)">b</a>`;
    const r = rewriteHtmlRefs(html, "https://d.test/", "index.html", MAP);
    expect(r.totalRefs).toBe(0);
  });
});
