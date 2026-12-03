import { describe, expect, it } from "vitest";
import { rewriteAnchorHrefs, buildAssetMap } from "../src/capture/rewrite";

/**
 * 导航链接（<a href>）重写（R56）。
 *
 * 实测缺陷：归档是单页产物，原来完全不碰 <a href>，于是 `<a href="/guide/x.html">`
 * 原样留在产物里 —— 双击打开（file://）时被解析成 filto:///guide/x.html，
 * 指向文件系统根目录，**100% 死链**。实测 vuejs 归档有 149 个这样的链接，
 * 而报告显示「引用重写」一切正常。
 */
const MAP = buildAssetMap([
  { url: "https://d.test/assets/a.css", localPath: "assets/a.css", status: "ok" },
]);

const hrefsOf = (html: string): string[] => [...html.matchAll(/<a\b[^>]*?href="([^"]*)"/gi)].map((m) => m[1]!);

describe("rewriteAnchorHrefs（R56）", () => {
  it("同源未归档页面 → 指回原站绝对 URL（不再是 /xxx 死链）", () => {
    const html = `<a href="/tutorial/">t</a><a href="/guide/x.html">g</a>`;
    const r = rewriteAnchorHrefs(html, "https://d.test/", "index.html", MAP);
    const hs = hrefsOf(r.text);
    expect(hs).toEqual(["https://d.test/tutorial/", "https://d.test/guide/x.html"]);
    expect(hs.every((h) => !h.startsWith("/"))).toBe(true); // 关键：没有裸绝对路径
    expect(r.toOrigin).toBe(2);
  });

  it("指向已归档资产 → 改成相对路径（产物内可打开）", () => {
    const html = `<a href="/assets/a.css">x</a>`;
    const r = rewriteAnchorHrefs(html, "https://d.test/", "index.html", MAP);
    expect(hrefsOf(r.text)).toEqual(["assets/a.css"]);
    expect(r.localized).toBe(1);
  });

  it("外链 / 锚点 / 伪协议原样保留", () => {
    const html = `<a href="https://other.test/x">o</a><a href="#sec">s</a><a href="javascript:void(0)">j</a><a href="mailto:a@b.c">m</a>`;
    const r = rewriteAnchorHrefs(html, "https://d.test/", "index.html", MAP);
    expect(hrefsOf(r.text)).toEqual(["https://other.test/x", "#sec", "javascript:void(0)", "mailto:a@b.c"]);
    // 外链算 kept（跨源，本就不该本地化）；锚点/伪协议也算 kept
    expect(r.kept).toBe(4);
    expect(r.toOrigin).toBe(0);
    expect(r.total).toBe(4);
  });

  it("计数自洽：total == localized + toOrigin + kept", () => {
    const html = `<a href="/t/">1</a><a href="/assets/a.css">2</a><a href="#x">3</a><a href="https://o.test/y">4</a>`;
    const r = rewriteAnchorHrefs(html, "https://d.test/", "index.html", MAP);
    expect(r.total).toBe(r.localized + r.toOrigin + r.kept);
    expect(r.total).toBe(4);
  });

  it("深层页面：指回原站的 URL 仍正确（相对基准用 docUrl）", () => {
    const html = `<a href="../about/">a</a>`;
    const r = rewriteAnchorHrefs(html, "https://d.test/guide/x.html", "guide/x.html", MAP);
    expect(hrefsOf(r.text)).toEqual(["https://d.test/about/"]);
  });

  it("没有 a 标签时不改动、不报错", () => {
    const html = `<div>no links</div>`;
    const r = rewriteAnchorHrefs(html, "https://d.test/", "index.html", MAP);
    expect(r.text).toBe(html);
    expect(r.total).toBe(0);
  });
});
