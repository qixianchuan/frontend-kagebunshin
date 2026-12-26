import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { summarizeArchive } from "../src/artifacts/summary";
import { parseMirrorReport, readArchiveArtifact, writeArchiveMeta, writeMirrorReport } from "../src/artifacts/store";
import type { ArchiveMetaFile, MirrorPageReport, MirrorVerifyReport } from "../src/artifacts/types";

function makeMeta(overrides: Partial<ArchiveMetaFile> = {}): ArchiveMetaFile {
  return {
    sourceUrl: "https://example.com/",
    finalUrl: "https://example.com/",
    title: "Example",
    httpStatus: 200,
    capturedAt: "2026-12-17T00:00:00.000Z",
    htmlBytes: 100,
    entryShot: "shots/1440.png",
    pageCount: 1,
    pages: [{ url: "https://example.com/", finalUrl: "https://example.com/", htmlRel: "index.html", title: "Example", httpStatus: 200 }],
    cssLinks: [],
    inlineStyleCount: 0,
    htmlRel: "index.html",
    siteRoot: "site",
    assets: [{ url: "https://example.com/a.css", kind: "style", status: "ok", localPath: "a.css" }],
    warnings: [],
    rewrite: {
      htmlRewritten: 1,
      htmlKeptRemote: 0,
      cssFilesRewritten: 0,
      totalRefs: 1,
      failedDownload: 0,
      anchors: 0,
      anchorsLocalized: 0,
      anchorsToOrigin: 0,
    },
    note: "test",
    ...overrides,
  };
}

function makeMirror(overrides: Partial<MirrorVerifyReport> = {}): MirrorVerifyReport {
  return {
    version: 1,
    verified: true,
    pass: true,
    checkedAt: "2026-12-17T00:00:01.000Z",
    htmlRel: "index.html",
    sourceUrl: "https://example.com/",
    width: 1440,
    height: 900,
    original: { width: 1440, height: 900 },
    mirror: { width: 1440, height: 900 },
    diffPixels: 10,
    totalPixels: 1_296_000,
    pixelSimilarity: 99.9,
    threshold: 90,
    images: 2,
    brokenImages: 0,
    fontErrors: 0,
    localFailedRequests: 0,
    localFailedUrls: [],
    failures: [],
    mirrorShotRel: "mirror/render.png",
    diffRel: "mirror/diff.png",
    ...overrides,
  };
}

function makePage(overrides: Partial<MirrorPageReport> = {}): MirrorPageReport {
  return {
    htmlRel: "index.html",
    pass: true,
    verified: true,
    original: { width: 1440, height: 900 },
    mirror: { width: 1440, height: 900 },
    diffPixels: 10,
    totalPixels: 1_296_000,
    pixelSimilarity: 99.9,
    images: 2,
    brokenImages: 0,
    fontErrors: 0,
    localFailedRequests: 0,
    localFailedUrls: [],
    failures: [],
    mirrorShotRel: "mirror/render.png",
    diffRel: "mirror/diff.png",
    ...overrides,
  };
}

describe("镜像归档产物契约（第 109 轮）", () => {
  it("summarizeArchive：资源失败/跳过 + 逐页画面失败合并为门禁失败并保留分项", () => {
    const r = summarizeArchive(
      {
        htmlRel: "index.html",
        pageCount: 2,
        assets: [{ status: "ok" }, { status: "fail" }, { status: "skipped" }],
        rewrite: {
          htmlRewritten: 3,
          htmlKeptRemote: 0,
          cssFilesRewritten: 1,
          totalRefs: 5,
          failedDownload: 2,
          anchors: 4,
          anchorsLocalized: 3,
          anchorsToOrigin: 1,
        },
        warnings: ["w1", "w2"],
      },
      makeMirror({
        pass: false,
        pixelSimilarity: 88,
        failures: ["子页 b.html：视觉相似度 80.0 低于阈值 90"],
        pages: [
          makePage({ htmlRel: "index.html" }),
          makePage({ htmlRel: "b.html", pass: false, failures: ["视觉相似度 80.0 低于阈值 90"] }),
        ],
      }),
    );
    expect(r.gate.pass).toBe(false);
    expect(r.gate.failures.join("\n")).toContain("资源下载失败：2 个");
    expect(r.gate.failures.join("\n")).toContain("超过资源上限被跳过：1 个");
    expect(r.gate.failures.join("\n")).toContain("画面校验未通过：子页 b.html");
    expect(r.archive.pages).toBe(2);
    expect(r.archive.assetsOk).toBe(1);
    expect(r.archive.mirror).toMatchObject({ pagesChecked: 2, pagesPassed: 1, pixelSimilarity: 88 });
  });

  it("parseMirrorReport：归一化损坏字段并保留逐页明细", () => {
    const parsed = parseMirrorReport(
      {
        version: 1,
        pass: true,
        verified: "yes",
        width: -3,
        height: "900",
        original: { width: "1440", height: 900 },
        mirror: null,
        localFailedUrls: ["http://127.0.0.1/a.css", 3],
        failures: ["x", null],
        content: {
          verified: true,
          textSimilarity: 97.5,
          threshold: 95,
          originalTextLength: 100,
          mirrorTextLength: 98,
          original: { elements: 10, images: 2, links: 1, shadowRoots: 1 },
          mirror: { elements: 10, images: 2, links: 1, shadowRoots: 1 },
          missingSamples: ["缺一句"],
        },
        remoteDeps: { count: 1, urls: ["https://cdn.example.com/a.css", 3] },
        pages: [
          {
            htmlRel: "b.html",
            pass: true,
            verified: true,
            original: { width: 1440, height: 900 },
            pixelSimilarity: 98.5,
            localFailedUrls: ["u1", 4],
            mirrorShotRel: 9,
            extraViewports: [
              {
                width: 375,
                pass: false,
                verified: true,
                original: { width: 375, height: 800 },
                mirror: { width: 375, height: 800 },
                pixelSimilarity: 60,
                failures: ["视觉相似度 60 低于阈值 90"],
                mirrorShotRel: "mirror/viewports/375/page-1/render.png",
                diffRel: "mirror/viewports/375/page-1/diff.png",
              },
            ],
          },
          "bad-page",
        ],
      },
      "index.html",
      "2026-12-17T00:00:02.000Z",
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.htmlRel).toBe("index.html");
    expect(parsed!.verified).toBe(false);
    expect(parsed!.width).toBe(0);
    expect(parsed!.height).toBe(0);
    expect(parsed!.original).toEqual({ width: 0, height: 900 });
    expect(parsed!.mirror).toEqual({ width: 0, height: 0 });
    expect(parsed!.checkedAt).toBe("2026-12-17T00:00:02.000Z");
    expect(parsed!.localFailedUrls).toEqual(["http://127.0.0.1/a.css"]);
    expect(parsed!.failures).toEqual(["x"]);
    expect(parsed!.pages).toHaveLength(1);
    expect(parsed!.pages![0]).toMatchObject({
      htmlRel: "b.html",
      pass: true,
      verified: true,
      pixelSimilarity: 98.5,
      localFailedUrls: ["u1"],
      mirrorShotRel: null,
      diffRel: null,
    });
    expect(parsed!.content).toMatchObject({ textSimilarity: 97.5, threshold: 95, missingSamples: ["缺一句"] });
    expect(parsed!.remoteDeps).toEqual({ count: 1, urls: ["https://cdn.example.com/a.css"] });
    expect(parsed!.pages![0]!.extraViewports).toHaveLength(1);
    expect(parsed!.pages![0]!.extraViewports![0]).toMatchObject({
      width: 375,
      pass: false,
      verified: true,
      pixelSimilarity: 60,
      failures: ["视觉相似度 60 低于阈值 90"],
    });
  });

  it("parseMirrorReport：版本/关键字段不合法返回 null，旧报告无 pages 时不伪造", () => {
    expect(parseMirrorReport(null, "index.html")).toBeNull();
    expect(parseMirrorReport({ version: 2, pass: true }, "index.html")).toBeNull();
    expect(parseMirrorReport({ version: 1, pass: "yes" }, "index.html")).toBeNull();
    const legacy = parseMirrorReport({ version: 1, pass: true }, "index.html");
    expect(legacy).not.toBeNull();
    expect("pages" in legacy!).toBe(false);
  });

  it("writeArchiveMeta / writeMirrorReport：写入磁盘后 readArchiveArtifact 能还原摘要与逐页校验", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kage-artifact-r109-"));
    try {
      const jobDir = path.join(root, "20261217000000-abcdef12");
      await mkdir(path.join(jobDir, "site"), { recursive: true });
      await writeFile(path.join(jobDir, "site", "index.html"), "<!DOCTYPE html><html></html>", "utf8");
      const meta = makeMeta({ pageCount: 2, pages: [
        { url: "https://example.com/", finalUrl: "https://example.com/", htmlRel: "index.html", title: "Example" },
        { url: "https://example.com/b", finalUrl: "https://example.com/b", htmlRel: "b.html", title: "B", shot: "shots/pages/page-2.png" },
      ] });
      const report = makeMirror({
        pages: [
          makePage({ htmlRel: "index.html" }),
          makePage({ htmlRel: "b.html" }),
        ],
      });
      await writeArchiveMeta(jobDir, meta);
      await writeMirrorReport(jobDir, report);
      const missing = await readArchiveArtifact(root, jobDir);
      expect(missing?.summary.gate.pass).toBe(false);
      expect(missing?.summary.gate.failures.join(" ")).toContain("b.html");
      expect(missing?.summary.archive.unverifiedPages).toEqual(["b.html"]);
      expect(missing?.summary.archive.mirror).toMatchObject({ pass: false, pagesPassed: 1, viewportsPassed: 1 });
      await writeFile(path.join(jobDir, "site", "b.html"), "<body>Example</body>");
      await mkdir(path.join(jobDir, "shots", "pages"), { recursive: true });
      await writeFile(path.join(jobDir, "shots", "pages", "page-2.png"), "fixture");
      await writeMirrorReport(jobDir, makeMirror({ pages: [makePage({ htmlRel: "index.html" })] }));
      expect((await readArchiveArtifact(root, jobDir))?.summary.gate.pass).toBe(false);
      await writeMirrorReport(jobDir, report);

      const art = await readArchiveArtifact(root, jobDir);
      expect(art).not.toBeNull();
      expect(art!.sourceUrl).toBe("https://example.com/");
      expect(art!.htmlRel).toBe("index.html");
      expect(art!.pageCount).toBe(2);
      expect(art!.capturedAt).toBe("2026-12-17T00:00:00.000Z");
      expect(art!.mirror?.pages).toHaveLength(2);
      expect(art!.summary.gate.pass).toBe(true);
      expect(art!.summary.archive.mirror).toMatchObject({
        verified: true,
        pass: true,
        pagesChecked: 2,
        pagesPassed: 2,
        pixelSimilarity: 99.9,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("readArchiveArtifact：旧任务无 mirror-report 仍能恢复且只按资源门禁判定", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kage-artifact-r109-legacy-"));
    try {
      const jobDir = path.join(root, "20261217000000-abcdef13");
      await mkdir(path.join(jobDir, "site"), { recursive: true });
      await writeFile(path.join(jobDir, "site", "index.html"), "<html></html>", "utf8");
      await writeArchiveMeta(jobDir, makeMeta());
      const art = await readArchiveArtifact(root, jobDir);
      expect(art).not.toBeNull();
      expect(art!.mirror).toBeNull();
      expect(art!.summary.gate.pass).toBe(true);
      expect(art!.summary.archive.mirror).toBeUndefined();
      expect(art!.pageCount).toBe(1);
      for (const [file, pass] of [["favicon.ico", true], ["logo.png", false]] as const) {
        await writeArchiveMeta(jobDir, makeMeta({ assets: [
          { url: `https://example.com/${file}`, kind: "image", status: "fail", error: "HTTP 404" },
        ] }));
        const restored = await readArchiveArtifact(root, jobDir);
        expect(restored?.summary.gate.pass).toBe(pass);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("readArchiveArtifact：损坏/越界/缺入口 HTML 的产物一律拒绝", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kage-artifact-r109-bad-"));
    try {
      const job1 = path.join(root, "20261217000000-abcdef14");
      await mkdir(path.join(job1, "site"), { recursive: true });
      await writeFile(path.join(job1, "site", "index.html"), "<html></html>", "utf8");
      await writeFile(path.join(job1, "archive.meta.json"), "{broken", "utf8");
      expect(await readArchiveArtifact(root, job1)).toBeNull();

      const job2 = path.join(root, "20261217000000-abcdef15");
      await mkdir(path.join(job2, "site"), { recursive: true });
      await writeFile(path.join(job2, "site", "index.html"), "<html></html>", "utf8");
      await writeArchiveMeta(job2, makeMeta({ htmlRel: "../escape.html" }));
      expect(await readArchiveArtifact(root, job2)).toBeNull();

      const job3 = path.join(root, "20261217000000-abcdef16");
      await mkdir(path.join(job3, "site"), { recursive: true });
      await writeArchiveMeta(job3, makeMeta({ sourceUrl: "file:///etc/passwd" }));
      expect(await readArchiveArtifact(root, job3)).toBeNull();

      const job4 = path.join(root, "20261217000000-abcdef17");
      await mkdir(path.join(job4, "site"), { recursive: true });
      await writeArchiveMeta(job4, makeMeta());
      expect(await readArchiveArtifact(root, job4)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});