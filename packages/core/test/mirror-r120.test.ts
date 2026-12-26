import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archive, type ArchiveResult } from "../src/capture/archive";
import { serve } from "../src/capture/serve";
import { verifyMirror } from "../src/verify/mirror-verify";
import { parseMirrorReport, readArchiveArtifact } from "../src/artifacts/store";
import { buildMirrorPlan } from "../src/verify/mirror-plan";
import type { ArchiveMetaFile } from "../src/artifacts/types";

/**
 * 第 120 轮：内容一致性门 + 离线依赖审计 + 多视口校验 + open Shadow DOM / adoptedStyleSheets。
 * 归档夹具只跑一次，各用例复制产物后分别破坏不同维度，验证各门独立生效。
 */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function makeSite(): Promise<{ dir: string; site: string; base: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kage-mirror-r120-"));
  const site = path.join(dir, "src");
  await mkdir(path.join(site, "assets"), { recursive: true });
  for (const f of ["shadow.png", "shadow-bg.png"]) {
    await writeFile(path.join(site, "assets", f), PNG_1X1);
  }
  await writeFile(
    path.join(site, "assets", "main.css"),
    `#banner{width:100%;height:80px;background:#2563eb;color:#fff;font-weight:700;}
@media (max-width: 500px){
  #banner{height:140px;background:#16a34a;}
}
`,
  );
  await writeFile(
    path.join(site, "index.html"),
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>R120</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link href="assets/main.css" rel="stylesheet">
<link rel="index" href="/not-an-asset.html">
<link rel="prev" href="/previous.html">
<link rel="preconnect" href="/hint-only">
</head><body style="margin:0">
<header id="banner">桌面与移动视口不同的横幅标题</header>
<main id="app">
  <p class="lead">这是原站正文第一段，必须完整保留。</p>
  <p class="second">第二段文字也不应该丢失。</p>
</main>
<script>
  const sharedSheet = new CSSStyleSheet();
  sharedSheet.replaceSync('.shadow-box { display:flex; align-items:center; gap:8px; padding:8px; background-image:url("assets/shadow-bg.png"); color:#111827; }');
  class KageCard extends HTMLElement {
    constructor() {
      super();
      const sr = this.attachShadow({ mode: "open" });
      sr.adoptedStyleSheets = [sharedSheet];
      const img = document.createElement("img");
      img.src = "assets/shadow.png"; img.width = 24; img.height = 24; img.alt = "shadow";
      const span = document.createElement("span");
      span.className = "shadow-box";
      span.textContent = "Shadow 内部文字也可读";
      span.appendChild(img);
      sr.appendChild(span);
    }
  }
  customElements.define("kage-card", KageCard);
  const card = document.createElement("kage-card");
  document.getElementById("app").appendChild(card);
  const docSheet = new CSSStyleSheet();
  docSheet.replaceSync("#app { min-height: 40px; }");
  document.adoptedStyleSheets = [docSheet];
</script>
</body></html>`,
  );
  const handle = await serve(site, { port: 0, entry: "index.html" });
  return { dir, site, base: handle.url, close: () => handle.close() };
}

/** 只校验主视口的副本：去掉 extraShots（避免在内容/远程依赖用例里重复跑 375 截图） */
async function stripExtraShots(dir: string): Promise<ArchiveMetaFile> {
  const metaPath = path.join(dir, "archive.meta.json");
  const meta = JSON.parse(await readFile(metaPath, "utf8")) as ArchiveMetaFile;
  for (const p of meta.pages) delete p.extraShots;
  await writeFile(metaPath, JSON.stringify(meta, null, 2), "utf8");
  return meta;
}

describe("第 120 轮：镜像内容一致性 / 多视口 / Shadow DOM", () => {
  let fx: Awaited<ReturnType<typeof makeSite>>;
  let outRoot = "";
  let baseOut!: ArchiveResult;

  beforeAll(async () => {
    fx = await makeSite();
    outRoot = path.join(fx.dir, "out");
    baseOut = await archive({
      url: fx.base,
      outRoot,
      jobId: "20261217120000-abcdef01",
      allowLoopback: true,
      settleMs: 100,
    });
  }, 120_000);

  afterAll(async () => {
    await fx.close().catch(() => {});
    await rm(fx.dir, { recursive: true, force: true });
  });

  it("归档写出 extraShots、content 快照、remoteDeps 与声明式 shadow 模板；镜像逐视口/逐内容校验通过", async () => {
    const meta = JSON.parse(
      await readFile(path.join(baseOut.dir, "archive.meta.json"), "utf8"),
    ) as ArchiveMetaFile;
    const entry = meta.pages[0]!;
    expect(meta.assets.filter(a => /not-an-asset|previous\.html|hint-only/.test(a.url))).toEqual([]);
    expect(entry.shot).toBe("shots/1440.png");
    expect(entry.extraShots).toEqual([{ width: 375, shot: "shots/375.png" }]);
    expect(entry.content).toBe("content/page-1.json");
    expect((await stat(path.join(baseOut.dir, "shots", "375.png"))).size).toBeGreaterThan(100);
    const snap = JSON.parse(await readFile(path.join(baseOut.dir, "content", "page-1.json"), "utf8")) as {
      text: string;
      stats: { shadowRoots: number; images: number };
    };
    expect(snap.text).toContain("第二段文字也不应该丢失");
    expect(snap.text).toContain("Shadow 内部文字也可读");
    expect(snap.stats.shadowRoots).toBeGreaterThanOrEqual(1);
    expect(meta.remoteDeps).toEqual({ count: 0, urls: [] });

    const html = await readFile(path.join(baseOut.siteDir, "index.html"), "utf8");
    expect(html).toContain('<template shadowrootmode="open">');
    expect(html).not.toMatch(/<script\b/i);
    expect(html).toContain("Shadow 内部文字也可读");
    expect(html).toContain("assets/shadow.png");
    expect(baseOut.assets.some((a) => a.url.endsWith("/assets/shadow.png") && a.status === "ok")).toBe(true);
    expect(baseOut.assets.some((a) => a.url.endsWith("/assets/shadow-bg.png") && a.status === "ok")).toBe(true);

    const ok = await verifyMirror(baseOut.dir, { threshold: 90 });
    expect(ok.pass).toBe(true);
    expect(ok.failures).toEqual([]);
    expect(ok.content?.textSimilarity).toBe(100);
    expect(ok.content?.original.shadowRoots).toBeGreaterThanOrEqual(1);
    expect(ok.remoteDeps).toBeUndefined();
    expect(ok.images).toBeGreaterThanOrEqual(1);
    expect(ok.brokenImages).toBe(0);
    const page = ok.pages![0]!;
    expect(page.extraViewports).toHaveLength(1);
    expect(page.extraViewports![0]!.width).toBe(375);
    expect(page.extraViewports![0]!.pass).toBe(true);
    expect((await stat(path.join(baseOut.dir, "mirror", "viewports", "375", "page-1", "render.png"))).size).toBeGreaterThan(100);
  }, 180_000);

  it("删掉镜像页一段文字：即使像素阈值放到 0，内容一致性门仍单独判失败并给出缺失示例", async () => {
    const badDir = path.join(outRoot, "bad-content");
    await cp(baseOut.dir, badDir, { recursive: true });
    await stripExtraShots(badDir);
    const htmlPath = path.join(badDir, "site", "index.html");
    const html = await readFile(htmlPath, "utf8");
    await writeFile(htmlPath, html.replace("第二段文字也不应该丢失。", ""), "utf8");
    const bad = await verifyMirror(badDir, { threshold: 0 });
    expect(bad.verified).toBe(true);
    expect(bad.pass).toBe(false);
    expect(bad.failures.join("；")).toContain("文字内容相似度");
    expect(bad.failures.join("；")).toContain("第二段文字也不应该丢失");
    expect(bad.content?.textSimilarity).toBeLessThan(95);
    expect(bad.content?.missingSamples.join("")).toContain("第二段文字也不应该丢失");
  }, 120_000);

  it.each(["完整", "缺少 HTML", "缺少截图", "截图损坏"])("双页归档：%s", async (scenario) => {
    const dir = path.join(outRoot, `multi-${scenario}`);
    await cp(baseOut.dir, dir, { recursive: true });
    const meta = await stripExtraShots(dir);
    const entry = meta.pages[0]!;
    const htmlRel = "other.html";
    const shot = "shots/other.png";
    meta.pages.push({ ...entry, htmlRel, shot });
    meta.pageCount = 2;
    await writeFile(path.join(dir, "archive.meta.json"), JSON.stringify(meta));
    if (scenario !== "缺少 HTML") await cp(path.join(dir, "site", entry.htmlRel), path.join(dir, "site", htmlRel));
    if (scenario === "截图损坏") await writeFile(path.join(dir, shot), "invalid");
    else if (scenario !== "缺少截图") await cp(path.join(dir, entry.shot!), path.join(dir, shot));
    const report = await verifyMirror(dir, { threshold: 0 });
    const complete = scenario === "完整";
    expect(report.pass).toBe(complete);
    expect(report.pages).toHaveLength(2);
    expect(report.pages?.[0]?.pass).toBe(true);
    expect(report.pages?.[1]).toMatchObject({ htmlRel, verified: complete, pass: complete });
    if (!complete) expect(report.failures.join("；")).toContain("子页 other.html");
  }, 120_000);

  it.each(["页数不一致", "子视口声明非法"])("清单异常：%s，实时与恢复均拒绝", async reason => {
    const dir = path.join(outRoot, reason);
    await cp(baseOut.dir, dir, { recursive: true });
    const meta = await stripExtraShots(dir);
    if (reason === "页数不一致") meta.pageCount = 2;
    else meta.pages[0]!.extraShots = [{ width: 375, shot: "" }];
    await writeFile(path.join(dir, "archive.meta.json"), JSON.stringify(meta));
    const live = await verifyMirror(dir);
    expect(live.pass).toBe(false);
    expect(live.failures.join()).toContain(reason);
    // 旧报告可能写着通过，恢复时仍应独立检查清单。
    await writeFile(path.join(dir, "mirror/mirror-report.json"), JSON.stringify({ ...live, pass: true, failures: [] }));
    const restored = await readArchiveArtifact(outRoot, dir);
    expect(restored?.summary.gate.pass).toBe(false);
    expect(restored?.summary.gate.failures.join()).toContain(reason);
  }, 120_000);

  it("恢复时按视口宽度核对报告和文件，主视口独立计数", async () => {
    const dir = path.join(outRoot, "restore-mobile");
    await cp(baseOut.dir, dir, { recursive: true });
    const live = await verifyMirror(dir);
    expect(live.pass).toBe(true);
    const restore = async () => (await readArchiveArtifact(outRoot, dir))?.summary;
    const baseline = await restore();
    expect(baseline?.gate).toEqual({ pass: true, failures: [] });
    const primary = path.join(dir, "shots/1440.png");
    const original = await readFile(primary);
    await rm(primary);
    expect((await restore())?.gate.pass).toBe(false);
    await writeFile(primary, original);
    const file = path.join(dir, "mirror/mirror-report.json");
    const saved = JSON.stringify(live);
    live.pages![0]!.extraViewports![0]!.width = 768;
    await writeFile(file, JSON.stringify(live));
    expect((await restore())?.gate.pass).toBe(false);
    await writeFile(file, saved);
    await rm(path.join(dir, "shots/375.png"));
    const stale = await restore();
    expect(stale?.gate.pass).toBe(false);
    expect(stale?.gate.failures.join()).toContain("375px");
    expect(stale?.archive.mirror).toMatchObject({ pagesPassed: 0, viewportsChecked: 2, viewportsPassed: 1 });
    expect(await readFile(file, "utf8")).toBe(saved);
  }, 120_000);

  it("清单拒绝重复页面、无效宽度和重复视口，兼容未声明视口的旧任务", () => {
    const entry = { htmlRel: "index.html" };
    const shot = { width: 375, shot: "shots/375.png" };
    const plan = (pages: unknown[]) => buildMirrorPlan({ pages }, outRoot, baseOut.siteDir, entry.htmlRel, "shots/1440.png");
    expect(plan([entry]).failures).toEqual([]);
    expect(plan([entry, entry]).failures.length).toBeGreaterThan(0);
    for (const extraShots of [[shot, shot], [{ ...shot, width: 0 }], [null], "invalid"]) {
      expect(plan([{ ...entry, extraShots }]).failures.join()).toContain("子视口声明非法");
    }
  });

  it("已声明的移动截图缺失时不能降级为仅校验主视口", async () => {
    const dir = path.join(outRoot, "missing-mobile");
    await cp(baseOut.dir, dir, { recursive: true });
    const meta = await stripExtraShots(dir);
    meta.pages[0]!.extraShots = [{ width: 375, shot: "shots/missing.png" }];
    await writeFile(path.join(dir, "archive.meta.json"), JSON.stringify(meta));
    const report = await verifyMirror(dir, { threshold: 0 });
    expect(report.pass).toBe(false);
    expect(report.pages?.[0]?.extraViewports?.[0]).toMatchObject({ width: 375, verified: false, pass: false });
    expect(report.failures.join("；")).toContain("子视口 375px");
  }, 120_000);

  it("只改坏移动端响应式样式：主视口通过，375 子视口单独判失败", async () => {
    const badDir = path.join(outRoot, "bad-mobile");
    await cp(baseOut.dir, badDir, { recursive: true });
    const cssPath = path.join(badDir, "site", "assets", "main.css");
    const css = await readFile(cssPath, "utf8");
    await writeFile(cssPath, css.replace("#16a34a", "#dc2626"), "utf8");
    const bad = await verifyMirror(badDir, { threshold: 90 });
    expect(bad.verified).toBe(true);
    expect(bad.pass).toBe(false);
    expect(bad.pages![0]!.pass).toBe(false);
    expect(bad.pages![0]!.primaryPass).toBe(true);
    expect(parseMirrorReport(JSON.parse(JSON.stringify(bad)), "index.html")?.pages?.[0]?.primaryPass).toBe(true);
    const ev = bad.pages![0]!.extraViewports![0]!;
    expect(ev.width).toBe(375);
    expect(ev.verified).toBe(true);
    expect(ev.pass).toBe(false);
    expect(ev.pixelSimilarity).toBeLessThan(90);
    expect(bad.failures.join("；")).toContain("子视口 375px");
  }, 180_000);

  it("archive.meta.json 记录未本地化远程依赖：verifyMirror 单独判失败并在报告列出 URL", async () => {
    const badDir = path.join(outRoot, "bad-remote");
    await cp(baseOut.dir, badDir, { recursive: true });
    const meta = await stripExtraShots(badDir);
    meta.remoteDeps = {
      count: 2,
      urls: ["https://cdn.example.com/theme.css", "https://cdn.example.com/hero.png"],
    };
    await writeFile(path.join(badDir, "archive.meta.json"), JSON.stringify(meta, null, 2), "utf8");
    const bad = await verifyMirror(badDir, { threshold: 90 });
    expect(bad.pass).toBe(false);
    expect(bad.remoteDeps).toEqual(meta.remoteDeps);
    expect(bad.failures.join("；")).toContain("离线依赖未本地化 2 个");
    expect(bad.failures.join("；")).toContain("https://cdn.example.com/theme.css");
  }, 120_000);
});