import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { diffArchives } from "../src/verify/archive-diff";
import { diffArchives as diffFromPublicIndex } from "../src/index";
import type { ArchiveMetaFile } from "../src/artifacts/types";

interface JobPage {
  url: string;
  htmlRel: string;
  title: string;
  text: string;
  /** 第 123 轮：给子页写独立截图（shots/pages/page-N.png）并写入 pages[].shot */
  shotColor?: [number, number, number];
  /** 第 125 轮：给子页写额外视口截图并写入 pages[].extraShots */
  extraShots?: { width: number; color: [number, number, number] }[];
}

function makePng(width: number, height: number, color: [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = color[0];
    png.data[i + 1] = color[1];
    png.data[i + 2] = color[2];
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function writeJob(
  root: string,
  name: string,
  spec: {
    sourceUrl?: string;
    title: string;
    pages: JobPage[];
    assets: { url: string; status: string; localPath?: string; content?: string | Buffer }[];
    shotColor: [number, number, number];
  },
): Promise<string> {
  const dir = path.join(root, name);
  await mkdir(path.join(dir, "site"), { recursive: true });
  await mkdir(path.join(dir, "content"), { recursive: true });
  await mkdir(path.join(dir, "shots"), { recursive: true });
  const sourceUrl = spec.sourceUrl ?? "https://site.test/";
  const meta: Partial<ArchiveMetaFile> & Record<string, unknown> = {
    sourceUrl,
    finalUrl: sourceUrl,
    title: spec.title,
    capturedAt: "2026-12-17T00:00:00.000Z",
    htmlRel: "index.html",
    pageCount: spec.pages.length,
    entryShot: "shots/1440.png",
    pages: [],
    assets: [],
  };
  for (let i = 0; i < spec.pages.length; i++) {
    const p = spec.pages[i]!;
    await mkdir(path.dirname(path.join(dir, "site", p.htmlRel)), { recursive: true });
    await writeFile(path.join(dir, "site", p.htmlRel), `<!DOCTYPE html><html><body>${p.text}</body></html>`);
    const contentRel = `content/page-${i + 1}.json`;
    await writeFile(
      path.join(dir, contentRel),
      JSON.stringify({
        version: 1,
        text: p.text,
        original: { text: p.text, stats: { elements: 1, images: 0, links: 0, shadowRoots: 0 } },
        extractedAt: "2026-12-17T00:00:00.000Z",
      }),
    );
    await mkdir(path.join(dir, "shots", "pages"), { recursive: true });
    let pageShot: string | undefined;
    if (p.shotColor) {
      pageShot = `shots/pages/page-${i + 1}.png`;
      await writeFile(path.join(dir, pageShot), makePng(20, 10, p.shotColor));
    }
    const extraShots: { width: number; shot: string }[] = [];
    for (const ex of p.extraShots ?? []) {
      const exRel = `shots/pages/page-${i + 1}-${ex.width}.png`;
      await writeFile(path.join(dir, exRel), makePng(20, 10, ex.color));
      extraShots.push({ width: ex.width, shot: exRel });
    }
    (meta.pages as unknown[]).push({
      requestedUrl: p.url,
      finalUrl: p.url,
      htmlRel: p.htmlRel,
      title: p.title,
      httpStatus: 200,
      content: contentRel,
      ...(pageShot ? { shot: pageShot } : {}),
      ...(extraShots.length > 0 ? { extraShots } : {}),
    });
  }
  for (const a of spec.assets) {
    if (a.localPath && a.content !== undefined) {
      const abs = path.join(dir, "site", a.localPath);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, a.content);
    }
    (meta.assets as unknown[]).push({
      url: a.url,
      status: a.status,
      ...(a.localPath ? { localPath: a.localPath } : {}),
    });
  }
  await writeFile(path.join(dir, "archive.meta.json"), JSON.stringify(meta, null, 2));
  await writeFile(path.join(dir, "shots", "1440.png"), makePng(20, 10, spec.shotColor));
  return dir;
}

describe("第 122 轮：diffArchives 两次镜像归档对比（改版监控）", () => {
  let root: string;
  let aDir: string;
  let bDir: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "kage-r122-diff-"));
    aDir = await writeJob(root, "job-a", {
      title: "测试站点",
      shotColor: [255, 255, 255],
      pages: [
        { url: "https://site.test/", htmlRel: "index.html", title: "首页", text: "欢迎来到测试站点。这里有重要公告内容。登录 注册 首页" },
        { url: "https://site.test/old", htmlRel: "old.html", title: "旧页", text: "即将下线" },
        { url: "https://site.test/same", htmlRel: "same.html", title: "稳定页", text: "长期不变的内容说明" },
      ],
      assets: [
        { url: "https://site.test/app.css", status: "ok", localPath: "assets/app.css", content: "body{color:red}" },
        { url: "https://site.test/old.js", status: "ok", localPath: "assets/old.js", content: "old()" },
        { url: "https://site.test/logo.png", status: "ok", localPath: "assets/logo.png", content: "same-bytes" },
        { url: "https://site.test/status.js", status: "fail" },
      ],
    });
    bDir = await writeJob(root, "job-b", {
      title: "测试站点（新版）",
      shotColor: [0, 0, 0],
      pages: [
        { url: "https://site.test/", htmlRel: "index.html", title: "首页", text: "欢迎来到测试站点。首页全新改版。登录 注册 首页" },
        { url: "https://site.test/same", htmlRel: "same.html", title: "稳定页", text: "长期不变的内容说明" },
        { url: "https://site.test/new", htmlRel: "new.html", title: "新页", text: "新上的专题页" },
      ],
      assets: [
        { url: "https://site.test/app.css", status: "ok", localPath: "assets/app.css", content: "body{color:blue}" },
        { url: "https://site.test/logo.png", status: "ok", localPath: "assets/logo.png", content: "same-bytes" },
        { url: "https://site.test/new.js", status: "ok", localPath: "assets/new.js", content: "new()" },
        { url: "https://site.test/status.js", status: "ok", localPath: "assets/status.js", content: "ok" },
      ],
    });
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("同一归档自身对比：无变化，文字/画面相似度 100，资源无增删改", async () => {
    const r = await diffArchives(aDir, aDir);
    expect(r.sameSite).toBe(true);
    expect(r.summary.changed).toBe(false);
    expect(r.summary.pagesAdded).toEqual([]);
    expect(r.summary.pagesRemoved).toEqual([]);
    expect(r.summary.pagesChanged).toEqual([]);
    expect(r.summary.entryTextSimilarity).toBe(100);
    expect(r.summary.entryVisual?.similarity).toBe(100);
    expect(r.summary.entryVisual?.diffPixels).toBe(0);
    expect(r.summary.assetsAdded).toEqual([]);
    expect(r.summary.assetsChanged).toEqual([]);
  });

  it("改版对比：识别页面增删/文字变化、资源增删改/状态变化与入口画面差异", async () => {
    const r = await diffArchives(aDir, bDir);
    expect(r.sameSite).toBe(true);
    expect(r.summary.changed).toBe(true);
    expect(r.summary.pagesAdded).toEqual(["https://site.test/new"]);
    expect(r.summary.pagesRemoved).toEqual(["https://site.test/old"]);
    expect(r.summary.pagesChanged).toEqual(["https://site.test/"]);
    expect(r.summary.entryTextSimilarity).not.toBeNull();
    expect(r.summary.entryTextSimilarity!).toBeLessThan(100);
    expect(r.summary.entryMissingSamples.join(" ")).toContain("这里有重要公告内容");
    expect(r.summary.entryVisual).not.toBeNull();
    expect(r.summary.entryVisual!.similarity).toBe(0);
    expect(r.summary.entryVisual!.diffPixels).toBe(200);
    expect(r.summary.assetsAdded).toEqual(["https://site.test/new.js"]);
    expect(r.summary.assetsRemoved).toEqual(["https://site.test/old.js"]);
    expect(r.summary.assetsChanged).toEqual(["https://site.test/app.css"]);
    expect(r.summary.assetStatusChanged).toEqual(["https://site.test/status.js"]);
    const same = r.pages.find((p) => p.key === "https://site.test/same");
    expect(same?.status).toBe("unchanged");
    expect(same?.textSimilarity).toBe(100);
    expect(same?.htmlChanged).toBe(false);
    const entry = r.pages.find((p) => p.key === "https://site.test/");
    expect(entry?.status).toBe("changed");
    expect(entry?.titleChanged).toBe(false);
  });

  it("不同站点对比：sameSite=false 且 changed=true；公共入口导出可调用", async () => {
    const other = await writeJob(root, "job-other", {
      sourceUrl: "https://other.test/",
      title: "另一站",
      shotColor: [255, 255, 255],
      pages: [{ url: "https://other.test/", htmlRel: "index.html", title: "另一站", text: "完全不同的页面" }],
      assets: [],
    });
    const r = await diffArchives(aDir, other);
    expect(r.sameSite).toBe(false);
    expect(r.summary.changed).toBe(true);
    const viaPublic = await diffFromPublicIndex(aDir, aDir);
    expect(viaPublic.summary.changed).toBe(false);
  });

  it("第 123 轮：子页截图视觉对比——正文/HTML/标题不变仅截图变化时标记 visualChanged 与 pagesChanged", async () => {
    const mk = (name: string, subColor: [number, number, number]) =>
      writeJob(root, name, {
        title: "站点",
        shotColor: [255, 255, 255],
        pages: [
          { url: "https://site.test/", htmlRel: "index.html", title: "首页", text: "相同的首页内容" },
          { url: "https://site.test/sub", htmlRel: "sub.html", title: "子页", text: "相同的子页内容", shotColor: subColor },
        ],
        assets: [],
      });
    const ja = await mk("sub-a", [255, 255, 255]);
    const jb = await mk("sub-b", [0, 0, 0]);
    const r = await diffArchives(ja, jb);
    expect(r.summary.changed).toBe(true);
    expect(r.summary.pagesChanged).toEqual(["https://site.test/sub"]);
    expect(r.summary.pagesVisualChanged).toEqual(["https://site.test/sub"]);
    const entry = r.pages.find((p) => p.key === "https://site.test/");
    expect(entry?.status).toBe("unchanged");
    expect(entry?.visual?.similarity).toBe(100);
    const sub = r.pages.find((p) => p.key === "https://site.test/sub");
    expect(sub?.status).toBe("changed");
    expect(sub?.textSimilarity).toBe(100);
    expect(sub?.htmlChanged).toBe(false);
    expect(sub?.visualChanged).toBe(true);
    expect(sub?.visual?.similarity).toBe(0);
    expect(sub?.visual?.diffPixels).toBe(200);
  });

  it("第 123 轮：ignoreAssetPatterns 忽略埋点噪声（assetsIgnored 计数）且非法正则报错", async () => {
    const mk = (name: string, rnd: string) =>
      writeJob(root, name, {
        title: "站点",
        shotColor: [255, 255, 255],
        pages: [{ url: "https://site.test/", htmlRel: "index.html", title: "首页", text: "相同的首页内容" }],
        assets: [
          { url: `https://site.test/hm.gif?rnd=${rnd}`, status: "ok", localPath: `assets/hm-${rnd}.gif`, content: "gif" },
          { url: "https://site.test/app.css", status: "ok", localPath: "assets/app.css", content: "a{}" },
        ],
      });
    const ja = await mk("beacon-a", "1");
    const jb = await mk("beacon-b", "2");
    const raw = await diffArchives(ja, jb);
    expect(raw.summary.changed).toBe(true);
    expect(raw.summary.assetsAdded).toHaveLength(1);
    expect(raw.summary.assetsRemoved).toHaveLength(1);
    expect(raw.summary.assetsIgnored).toBe(0);

    const ignored = await diffArchives(ja, jb, { ignoreAssetPatterns: ["hm\\.gif"] });
    expect(ignored.summary.changed).toBe(false);
    expect(ignored.summary.assetsAdded).toEqual([]);
    expect(ignored.summary.assetsRemoved).toEqual([]);
    expect(ignored.summary.assetsChanged).toEqual([]);
    expect(ignored.summary.assetStatusChanged).toEqual([]);
    expect(ignored.summary.assetsIgnored).toBe(2);
    expect(ignored.summary.pagesVisualChanged).toEqual([]);

    await expect(diffArchives(ja, jb, { ignoreAssetPatterns: ["("] })).rejects.toThrow(/ignoreAssetPatterns 正则非法/);
  });

  it("第 125 轮：extraShots 额外视口逐个视觉对比——主视口相同但 375 视口变化也判 visualChanged/changed", async () => {
    const mk = (name: string, mobile: [number, number, number]) =>
      writeJob(root, name, {
        title: "站点",
        shotColor: [255, 255, 255],
        pages: [
          {
            url: "https://site.test/",
            htmlRel: "index.html",
            title: "首页",
            text: "相同的首页内容",
            extraShots: [
              { width: 375, color: mobile },
              { width: 768, color: [10, 10, 10] },
            ],
          },
        ],
        assets: [],
      });
    const ja = await mk("vp-a", [255, 255, 255]);
    const jb = await mk("vp-b", [0, 0, 0]);
    const r = await diffArchives(ja, jb);
    const page = r.pages.find((p) => p.key === "https://site.test/")!;
    expect(page.visual?.similarity).toBe(100);
    expect(page.extraVisuals?.map((v) => v.width)).toEqual([375, 768]);
    const m375 = page.extraVisuals!.find((v) => v.width === 375)!;
    expect(m375.visualChanged).toBe(true);
    expect(m375.visual.similarity).toBe(0);
    expect(page.extraVisuals!.find((v) => v.width === 768)!.visualChanged).toBe(false);
    expect(page.visualChanged).toBe(true);
    expect(page.status).toBe("changed");
    expect(r.summary.pagesVisualChanged).toEqual(["https://site.test/"]);
    expect(r.summary.changed).toBe(true);
  });

  it("第 125 轮：htmlChange 摘要给出首个差异片段与长度/截断（同一页面自对比无 htmlChange）", async () => {
    const longCommon = "A".repeat(400);
    const mk = (name: string, mid: string) =>
      writeJob(root, name, {
        title: "站点",
        shotColor: [255, 255, 255],
        pages: [
          {
            url: "https://site.test/",
            htmlRel: "index.html",
            title: "首页",
            text: `${longCommon}${mid}${longCommon}`,
          },
        ],
        assets: [],
      });
    const ja = await mk("html-a", "旧公告片段");
    const jb = await mk("html-b", `${"改版公告".repeat(80)}`);
    const r = await diffArchives(ja, jb);
    const page = r.pages[0]!;
    expect(page.htmlChanged).toBe(true);
    expect(page.htmlChange).toBeDefined();
    const delta = page.htmlChange!;
    expect(delta.offset).toBeGreaterThanOrEqual(0);
    expect(delta.removedLength).toBe("旧公告片段".length);
    expect(delta.addedLength).toBe("改版公告".repeat(80).length);
    expect(delta.before).toContain("旧公告片段");
    expect(delta.after).toContain("改版公告");
    expect(delta.before.length).toBeLessThanOrEqual(260);
    expect(delta.after.length).toBeLessThanOrEqual(260);
    expect(delta.after).toContain("…");

    const self = await diffArchives(ja, ja);
    expect(self.pages[0]!.htmlChanged).toBe(false);
    expect(self.pages[0]!.htmlChange).toBeUndefined();
  });

  it("缺少 archive.meta.json 时给出中文错误", async () => {
    const empty = path.join(root, "empty");
    await mkdir(empty, { recursive: true });
    await expect(diffArchives(aDir, empty)).rejects.toThrow(/无法读取 archive\.meta\.json/);
  });
});