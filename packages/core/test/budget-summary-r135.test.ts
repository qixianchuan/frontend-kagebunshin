import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { summarizeArchive } from "../src/artifacts/summary";
import { parseArchiveByteBudget, readArchiveArtifact } from "../src/artifacts/store";
import type { ArchiveMetaFile } from "../src/artifacts/types";

const BB = { limit: 5_000_000, usedBytes: 1_234_567, skippedShots: 2, skippedPages: 1, skippedResources: 3 };

function makeMeta(overrides: Partial<ArchiveMetaFile> = {}): ArchiveMetaFile {
  return {
    sourceUrl: "https://example.com/",
    finalUrl: "https://example.com/",
    title: "Example",
    httpStatus: 200,
    capturedAt: "2026-12-18T00:00:00.000Z",
    htmlBytes: 100,
    entryShot: null,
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

async function makeJob(meta: unknown): Promise<{ root: string; jobDir: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "kage-budget-summary-r135-"));
  const jobDir = path.join(root, "jobs", "20261218000000-abcdef12");
  await mkdir(path.join(jobDir, "site"), { recursive: true });
  await writeFile(path.join(jobDir, "site", "index.html"), "<!doctype html><html></html>", "utf8");
  await writeFile(path.join(jobDir, "archive.meta.json"), JSON.stringify(meta), "utf8");
  return { root: path.join(root, "jobs"), jobDir, cleanup: () => rm(root, { recursive: true, force: true }) };
}

const rewrite = {
  htmlRewritten: 2,
  htmlKeptRemote: 0,
  cssFilesRewritten: 0,
  totalRefs: 2,
  failedDownload: 0,
  anchors: 1,
  anchorsLocalized: 1,
  anchorsToOrigin: 0,
};

describe("第 135 轮：Web 归档摘要透传并展示 byteBudget", () => {
  it("summarizeArchive：传入 byteBudget 时原样写入摘要，不改变门禁；未传入时不写字段", () => {
    const base = {
      htmlRel: "index.html",
      assets: [{ status: "ok" }, { status: "ok" }],
      rewrite,
      warnings: [],
    };
    const withBudget = summarizeArchive({ ...base, byteBudget: BB }, null);
    expect(withBudget.gate.pass).toBe(true);
    expect(withBudget.archive.byteBudget).toEqual(BB);
    const without = summarizeArchive(base, null);
    expect(without.archive.byteBudget).toBeUndefined();
  });

  it("parseArchiveByteBudget：合法形状通过；缺字段/负数/非数字/limit<1 均丢弃", () => {
    expect(parseArchiveByteBudget(BB)).toEqual(BB);
    expect(parseArchiveByteBudget({ ...BB, limit: 0 })).toBeUndefined();
    expect(parseArchiveByteBudget({ ...BB, usedBytes: -1 })).toBeUndefined();
    expect(parseArchiveByteBudget({ ...BB, skippedShots: "2" })).toBeUndefined();
    expect(parseArchiveByteBudget({ ...BB, skippedPages: undefined })).toBeUndefined();
    expect(parseArchiveByteBudget(null)).toBeUndefined();
  });

  it("readArchiveArtifact：从 archive.meta.json 读取 byteBudget 到摘要（恢复任务也能展示）", async () => {
    const fx = await makeJob(makeMeta({ byteBudget: BB }));
    try {
      const art = await readArchiveArtifact(fx.root, fx.jobDir);
      expect(art).not.toBeNull();
      expect(art?.summary.gate.pass).toBe(true);
      expect(art?.summary.archive.byteBudget).toEqual(BB);
    } finally {
      await fx.cleanup();
    }
  });

  it("readArchiveArtifact：损坏的 byteBudget 不影响旧任务恢复，仅丢弃该字段", async () => {
    const fx = await makeJob(makeMeta({ byteBudget: { ...BB, skippedResources: -5 } as never }));
    try {
      const art = await readArchiveArtifact(fx.root, fx.jobDir);
      expect(art).not.toBeNull();
      expect(art?.summary.gate.pass).toBe(true);
      expect(art?.summary.archive.byteBudget).toBeUndefined();
    } finally {
      await fx.cleanup();
    }
  });
});
