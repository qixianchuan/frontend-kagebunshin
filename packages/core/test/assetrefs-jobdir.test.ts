import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectNodeAssetRefs } from "../src/capture/assetrefs";
import type { KageNode } from "../src/ir/schema";
import { resolveJobDir, resolveServeDir } from "../src/util/jobdir";

function node(patch: Partial<KageNode> & Pick<KageNode, "id">): KageNode {
  return {
    parent: null,
    depth: 0,
    tag: "div",
    rect: [0, 0, 10, 10],
    style: {},
    ...patch,
  } as KageNode;
}

describe("collectNodeAssetRefs", () => {
  it("收 img 主图、背景图、伪元素背景图三类", () => {
    const refs = collectNodeAssetRefs([
      node({ id: "n0", tag: "img", src: "https://a.com/1.png" }),
      node({ id: "n1", bg: ["https://a.com/2.png"] }),
      node({
        id: "n2",
        pse: { before: { content: '""', style: { "background-image": 'url("https://a.com/3.png")' } } },
      }),
    ]);
    expect(refs).toEqual([
      { url: "https://a.com/1.png", kind: "image" },
      { url: "https://a.com/2.png", kind: "background" },
      { url: "https://a.com/3.png", kind: "background" },
    ]);
  });

  it("同一 URL 被多处引用只收一次（素材清单不能重复下载）", () => {
    const refs = collectNodeAssetRefs([
      node({ id: "n0", tag: "img", src: "https://a.com/x.png" }),
      node({ id: "n1", bg: ["https://a.com/x.png"] }),
    ]);
    expect(refs).toHaveLength(1);
  });

  it("内联 data: URI 不算外部素材", () => {
    const refs = collectNodeAssetRefs([
      node({ id: "n0", tag: "img", src: "data:image/png;base64,AAAA" }),
      node({ id: "n1", bg: ["data:image/svg+xml,%3Csvg%3E"] }),
    ]);
    expect(refs).toEqual([]);
  });

  it("空树返回空数组", () => {
    expect(collectNodeAssetRefs([])).toEqual([]);
  });
});

describe("resolveJobDir", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "kage-jobs-"));
    // 一个正常任务
    await mkdir(path.join(root, "20260101000000-aaaaaaaa"), { recursive: true });
    await writeFile(path.join(root, "20260101000000-aaaaaaaa", "capture.json"), "{}");
    // 一个采集失败留下的空壳（目录更晚，但没有 capture.json）
    await mkdir(path.join(root, "20260101000001-bbbbbbbb"), { recursive: true });
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("latest 跳过没有快照的空壳任务", async () => {
    const dir = await resolveJobDir(undefined, root, "capture.json");
    expect(path.basename(dir)).toBe("20260101000000-aaaaaaaa");
  });

  it("指定的任务缺快照时给出可读原因，而不是 ENOENT", async () => {
    await expect(
      resolveJobDir(path.join(root, "20260101000001-bbbbbbbb"), root, "capture.json"),
    ).rejects.toThrow(/缺少 capture\.json/);
  });

  it("根目录里没有可用任务时报明确错误", async () => {
    await expect(resolveJobDir(undefined, path.join(root, "nope"), "capture.json")).rejects.toThrow(
      /先跑一次 capture/,
    );
  });

  it("【R29】指定不存在的 job 名报「任务目录不存在」，而不是下游 ENOENT", async () => {
    // 关键回归：原实现对「不是目录的输入」直接 return path.join(outRoot, input)，不校验存在性，
    // 于是 build/tokens/serve/diff 全在被原样返回的死路径上抛 ENOENT。
    await expect(resolveJobDir("does-not-exist", root, "capture.json")).rejects.toThrow(
      /任务目录不存在/,
    );
  });

  it("【R29】指定不存在的绝对路径同样报「任务目录不存在」", async () => {
    await expect(
      resolveJobDir(path.join(root, "ghost-job"), root, "capture.json"),
    ).rejects.toThrow(/任务目录不存在/);
  });
});

describe("resolveServeDir · serve 专用解析（R37）", () => {
  it("latest 选择最新的「有 site/ 或 out/」的任务，跳过空壳", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "serve-dir-"));
    try {
      await mkdir(path.join(root, "20260101-a", "out"), { recursive: true });
      await writeFile(path.join(root, "20260101-a", "out", "index.html"), "a");
      // 更新的空壳（只有 shots/），不应被选中
      await mkdir(path.join(root, "20260102-b", "shots"), { recursive: true });
      const dir = await resolveServeDir("latest", root);
      expect(dir.endsWith("20260101-a")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("显式任务没有 site/ 也没有 out/ → 报可行动错误", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "serve-dir2-"));
    try {
      await mkdir(path.join(root, "job-x", "shots"), { recursive: true });
      await expect(resolveServeDir("job-x", root)).rejects.toThrow(/没有可托管的产物/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("不存在的任务 → 报「任务目录不存在」", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "serve-dir3-"));
    try {
      await expect(resolveServeDir("nope", root)).rejects.toThrow(/任务目录不存在/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
