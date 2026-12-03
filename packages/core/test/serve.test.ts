import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { serve } from "../src/capture/serve";

/**
 * kage serve：本地静态服务。
 * 关键约束：file:// 下 ES Module 必被 CORS 拦，必须 HTTP；且不能目录穿越。
 */
describe("serve", () => {
  const mkSite = async (): Promise<string> => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kage-serve-"));
    await mkdir(path.join(root, "assets", "chunks"), { recursive: true });
    await writeFile(path.join(root, "index.html"), "<h1>hi</h1>");
    await writeFile(path.join(root, "guide", "page.html").replace(/\\guide/, "/guide"), "").catch(() => {});
    await mkdir(path.join(root, "guide"), { recursive: true });
    await writeFile(path.join(root, "guide", "page.html"), "<h1>guide</h1>");
    await writeFile(path.join(root, "assets", "chunks", "x.js"), "export const a=1;");
    return root;
  };

  it("返回正确 MIME（js 必须是 text/javascript，否则 module 被拒）", async () => {
    const root = await mkSite();
    const h = await serve(root, { port: 0 });
    const res = await fetch(h.url + "assets/chunks/x.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    await h.close();
    await rm(root, { recursive: true, force: true });
  });

  it("目录穿越被拒绝（不能读到根外的 package.json）", async () => {
    const root = await mkSite();
    // 在 root 的父目录放一个「秘密」文件，尝试穿越读它
    const secret = path.join(path.dirname(root), "SECRET_KAGE.txt");
    await writeFile(secret, "TOP_SECRET_CONTENT");
    const h = await serve(root, { port: 0 });
    // 多种穿越写法都要挡住
    for (const attack of [
      "../SECRET_KAGE.txt",
      "..%2fSECRET_KAGE.txt",
      "%2e%2e/SECRET_KAGE.txt",
      "assets/../../SECRET_KAGE.txt",
    ]) {
      const res = await fetch(h.url + attack);
      const body = await res.text();
      expect(body).not.toContain("TOP_SECRET_CONTENT"); // 关键：绝不能读到
      expect(res.status === 403 || res.status === 404).toBe(true);
    }
    await h.close();
    await rm(secret, { force: true });
    await rm(root, { recursive: true, force: true });
  });

  it("子目录 HTML 可访问", async () => {
    const root = await mkSite();
    const h = await serve(root, { port: 0 });
    const res = await fetch(h.url + "guide/page.html");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("guide");
    await h.close();
    await rm(root, { recursive: true, force: true });
  });

  it("非法百分号编码返 403（不是 500）", async () => {
    const root = await mkSite();
    const h = await serve(root, { port: 0 });
    // decodeURIComponent 对非法编码会抛 URIError，必须被兜住 → 403 而非 500
    for (const bad of ["/%", "/%E0%A4%A", "/%zz"]) {
      const res = await fetch(h.url.slice(0, -1) + bad);
      expect(res.status).toBe(403);
    }
    await h.close();
    await rm(root, { recursive: true, force: true });
  });

  it("404 对不存在的文件", async () => {
    const root = await mkSite();
    const h = await serve(root, { port: 0 });
    const res = await fetch(h.url + "nope.js");
    expect(res.status).toBe(404);
    await h.close();
    await rm(root, { recursive: true, force: true });
  });
});

describe("serve · 子目录入口必须 302（R62）", () => {
  it("entry = zh-CN/index.html 时，访问 / 应 302 到 /zh-CN/index.html", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kage-nested-"));
    try {
      await mkdir(path.join(root, "zh-CN"), { recursive: true });
      await writeFile(path.join(root, "zh-CN", "index.html"), "<h1>nested</h1>");
      const h = await serve(root, { port: 0, entry: "zh-CN/index.html" });
      const r = await fetch(h.url, { redirect: "manual" });
      // 关键：不能 200 直接返回内容 —— 那会让页面里的 ../assets/ 按 / 解析成 //assets/
      expect(r.status).toBe(302);
      expect(r.headers.get("location")).toBe("/zh-CN/index.html");
      // 跟随跳转后能拿到内容
      const r2 = await fetch(h.url);
      expect(r2.status).toBe(200);
      expect(await r2.text()).toContain("nested");
      await h.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("entry = index.html（根级）时，访问 / 不应 302，直接 200", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kage-root-"));
    try {
      await writeFile(path.join(root, "index.html"), "<h1>root</h1>");
      const h = await serve(root, { port: 0, entry: "index.html" });
      const r = await fetch(h.url, { redirect: "manual" });
      expect(r.status).toBe(200);
      expect(await r.text()).toContain("root");
      await h.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
