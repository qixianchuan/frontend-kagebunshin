import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as api from "@kage/core";
import { archive } from "../src/capture/archive";
import { downloadArchiveResources } from "../src/capture/archive-resources";
import { serve } from "../src/capture/serve";
import { summarizeArchive } from "../src/artifacts/summary";
import {
  RESOURCE_TYPES,
  classifyResourceType,
  countTypeQuotaSkipped,
  formatTypeQuotaLimits,
  normalizeMaxAssetsByType,
} from "../src/util/resource-type";

/**
 * 第 141 轮：按资源类型独立配额（maxAssetsByType / --max-type-assets）。
 *
 * 背景：归档的「资源上限」只有总数（assetLimit=400）与两档字节预算；真实站点最常见的诉求是
 * 「这个站图片几百张，只想下前 20 张，字体/样式照常」。本轮把资源归一到 6 个类型
 * （image / font / style / script / media / other）并支持每类独立配额：
 * - 类型判定先看 URL 扩展名（css-ref / js-dep 这类 kind 不携带真实类型），认不出再看 kind 兜底；
 * - 每类最多处理 N 个（含 external CSS；与 assetLimit 同口径：尝试下载即计数）；
 * - 超出记 skipped / 超过类型配额（type），**不占用总上限 assetLimit 的名额**（否则限制图片会连带饿死字体）；
 * - 门禁如实判「副本不完整」，失败原因单独写「超过类型配额被跳过：N 个」；
 * - 未知类型/非法值在库层先于建目录、CLI 先于网络预检直接报错。
 */

const relFor = (absUrl: string): string => {
  const p = new URL(absUrl).pathname.replace(/^\/+/, "");
  return p || "index.bin";
};

/** 按路径返回小响应的 fetch 桩（记录实际被请求的 pathname，证明被配额拒绝的资源根本没发请求） */
function stubFetchByPath(handler?: (pathname: string) => Response | undefined): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const p = new URL(String(input)).pathname;
    calls.push(p);
    const custom = handler?.(p);
    if (custom) return custom;
    if (p.endsWith(".css")) {
      return new Response(".x{color:red}", { status: 200, headers: { "content-type": "text/css" } });
    }
    return new Response("0123456789", { status: 200 });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function baseRes(assets: Array<{ status: string; url?: string; error?: string }>) {
  return {
    htmlRel: "index.html",
    assets,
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
    warnings: [] as string[],
  };
}

describe("第 141 轮：资源类型归一（classifyResourceType）", () => {
  it("RESOURCE_TYPES 为 6 个稳定类型，且公共入口 @kage/core 同引用导出", () => {
    expect([...RESOURCE_TYPES]).toEqual(["image", "font", "style", "script", "media", "other"]);
    expect(api.RESOURCE_TYPES).toBe(RESOURCE_TYPES);
    expect(api.classifyResourceType).toBe(classifyResourceType);
    expect(api.normalizeMaxAssetsByType).toBe(normalizeMaxAssetsByType);
  });

  it("URL 扩展名优先于 kind：css-ref/js-dep/style-or-font 也能按扩展名归到真实类型（忽略大小写与 query）", () => {
    expect(classifyResourceType("css-ref", "https://x.test/fonts/a.woff2")).toBe("font");
    expect(classifyResourceType("css-ref", "https://x.test/bg.png")).toBe("image");
    expect(classifyResourceType("css-ref", "https://x.test/v/hero.mp4")).toBe("media");
    expect(classifyResourceType("js-dep", "https://x.test/chunks/async.js")).toBe("script");
    expect(classifyResourceType("style-or-font", "https://x.test/s.css?v=2")).toBe("style");
    expect(classifyResourceType("style-or-font", "https://x.test/f.woff2?family=a")).toBe("font");
    expect(classifyResourceType("image", "https://x.test/photo.JPEG")).toBe("image");
    expect(classifyResourceType("other", "https://x.test/ICON.ICO")).toBe("image");
    expect(classifyResourceType("other", "https://x.test/font.TTF")).toBe("font");
    expect(classifyResourceType("other", "https://x.test/app.mjs")).toBe("script");
  });

  it("扩展名认不出时按 kind 兜底；语义不明确的 kind 与非法 URL 归 other", () => {
    expect(classifyResourceType("image", "https://x.test/img?id=1")).toBe("image");
    expect(classifyResourceType("font", "https://x.test/css2?family=a")).toBe("font");
    expect(classifyResourceType("media", "https://x.test/stream?id=1")).toBe("media");
    expect(classifyResourceType("style", "https://x.test/theme")).toBe("style");
    expect(classifyResourceType("script", "https://x.test/bundle")).toBe("script");
    expect(classifyResourceType("js-dep", "https://x.test/chunk")).toBe("script");
    expect(classifyResourceType("css-ref", "https://x.test/asset?id=2")).toBe("other");
    expect(classifyResourceType("style-or-font", "https://x.test/font?id=2")).toBe("other");
    expect(classifyResourceType("iframe", "https://x.test/embed")).toBe("other");
    expect(classifyResourceType("wasm", "https://x.test/app.wasm")).toBe("other");
    expect(classifyResourceType("unknown-kind", "https://x.test/x")).toBe("other");
    // 非法 URL 不能抛异常：只按 kind 判定
    expect(classifyResourceType("image", "not a url")).toBe("image");
    expect(classifyResourceType("css-ref", "::bad::")).toBe("other");
  });
});

describe("第 141 轮：maxAssetsByType 校验与摘要工具", () => {
  it("normalizeMaxAssetsByType：undefined/null/空对象 → undefined；合法对象返回新对象（不改入参）", () => {
    expect(normalizeMaxAssetsByType(undefined)).toBeUndefined();
    expect(normalizeMaxAssetsByType(null)).toBeUndefined();
    expect(normalizeMaxAssetsByType({})).toBeUndefined();
    const input = { image: 20, font: 4 };
    const out = normalizeMaxAssetsByType(input);
    expect(out).toEqual({ image: 20, font: 4 });
    expect(out).not.toBe(input);
    expect(normalizeMaxAssetsByType({ other: 1 })).toEqual({ other: 1 });
  });

  it("normalizeMaxAssetsByType：未知类型/非法值/非对象一律抛错（不静默忽略）", () => {
    expect(() => normalizeMaxAssetsByType({ video: 1 } as never)).toThrow(/未知资源类型：video.*image\/font\/style\/script\/media\/other/);
    expect(() => normalizeMaxAssetsByType({ image: 0 })).toThrow(/maxAssetsByType\.image 必须是 ≥1 的整数：0/);
    expect(() => normalizeMaxAssetsByType({ image: -1 })).toThrow(/maxAssetsByType\.image 必须是 ≥1 的整数/);
    expect(() => normalizeMaxAssetsByType({ image: 1.5 })).toThrow(/maxAssetsByType\.image 必须是 ≥1 的整数/);
    expect(() => normalizeMaxAssetsByType({ image: Number.NaN })).toThrow(/maxAssetsByType\.image 必须是 ≥1 的整数/);
    expect(() => normalizeMaxAssetsByType({ font: Number.POSITIVE_INFINITY })).toThrow(/maxAssetsByType\.font 必须是 ≥1 的整数/);
    expect(() => normalizeMaxAssetsByType({ image: "3" as never })).toThrow(/maxAssetsByType\.image 必须是 ≥1 的整数/);
    expect(() => normalizeMaxAssetsByType([] as never)).toThrow(/必须是「资源类型 → 上限」对象/);
    expect(() => normalizeMaxAssetsByType("image=3" as never)).toThrow(/必须是「资源类型 → 上限」对象/);
  });

  it("countTypeQuotaSkipped / formatTypeQuotaLimits：只数「超过类型配额（type）」的 skipped 条目，按类型汇总", () => {
    const assets = [
      { status: "ok" },
      { status: "fail", error: "HTTP 404" },
      { status: "skipped", error: "超过资源上限" },
      { status: "skipped", error: "超过总字节预算" },
      { status: "skipped", error: "超过类型配额（image）" },
      { status: "skipped", error: "超过类型配额（image）" },
      { status: "skipped", error: "超过类型配额（font）" },
    ];
    expect(countTypeQuotaSkipped(assets)).toEqual({ total: 3, byType: { image: 2, font: 1 } });
    expect(countTypeQuotaSkipped([])).toEqual({ total: 0, byType: {} });
    expect(formatTypeQuotaLimits({ image: 20, font: 4 })).toBe("image=20,font=4");
    expect(formatTypeQuotaLimits({})).toBe("");
  });
});

describe("第 141 轮：downloadArchiveResources 按类型配额", () => {
  it("图片配额 1：3 张图只下第一张（被拒的根本不发请求）；类型跳过不占 assetLimit 名额（字体仍成功）", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-type-quota-img-r141-"));
    try {
      const sites = "https://type-img.test";
      const calls = stubFetchByPath();
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 2,
        maxAssetsByType: { image: 1, font: 1 },
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [
          { url: `${sites}/a.png`, kind: "image" },
          { url: `${sites}/b.png`, kind: "image" },
          { url: `${sites}/c.png`, kind: "image" },
          { url: `${sites}/f.woff2`, kind: "font" },
        ],
        localRelFor: relFor,
        warnings: [],
      });
      const byPath = (p: string) => out.assets.find((a) => new URL(a.url).pathname === p)!;
      expect(byPath("/a.png")).toMatchObject({ status: "ok" });
      expect(byPath("/b.png")).toMatchObject({ status: "skipped", error: "超过类型配额（image）" });
      expect(byPath("/c.png")).toMatchObject({ status: "skipped", error: "超过类型配额（image）" });
      // b.png / c.png 若错误地计入 processed，assetLimit=2 会让字体变成「超过资源上限」——这里必须成功
      expect(byPath("/f.woff2")).toMatchObject({ status: "ok" });
      expect(calls).toEqual(["/a.png", "/f.woff2"]);
      expect(existsSync(path.join(dir, "a.png"))).toBe(true);
      expect(existsSync(path.join(dir, "b.png"))).toBe(false);
      expect(existsSync(path.join(dir, "c.png"))).toBe(false);
      expect(existsSync(path.join(dir, "f.woff2"))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("external CSS 计入 style 配额（超出跳过并告警）；CSS 里 url() 引出的字体按扩展名归 font 并受 font 配额约束", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-type-quota-css-r141-"));
    try {
      const sites = "https://type-css.test";
      stubFetchByPath((p) => {
        if (p === "/s1.css") {
          return new Response(
            "@font-face{font-family:x;src:url(/fonts/x.woff2)}@font-face{font-family:y;src:url(/fonts/y.woff2)}",
            { status: 200, headers: { "content-type": "text/css" } },
          );
        }
        return undefined;
      });
      const warnings: string[] = [];
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 50,
        maxAssetsByType: { style: 1, font: 1 },
        keepScripts: false,
        cssLinks: [`${sites}/s1.css`, `${sites}/s2.css`],
        inlineStyles: [],
        tasks: [],
        localRelFor: relFor,
        warnings,
      });
      const byPath = (p: string) => out.assets.find((a) => new URL(a.url).pathname === p)!;
      expect(byPath("/s1.css")).toMatchObject({ status: "ok" });
      expect(byPath("/s2.css")).toMatchObject({ status: "skipped", error: "超过类型配额（style）" });
      expect(out.cssDownloaded).toBe(1);
      expect(existsSync(path.join(dir, "s1.css"))).toBe(true);
      expect(existsSync(path.join(dir, "s2.css"))).toBe(false);
      // 被跳过的 s2.css 不进 cssLocalMap（引用重写不会指向不存在的文件）
      expect(out.cssLocalMap[`${sites}/s1.css`]).toBeTruthy();
      expect(out.cssLocalMap[`${sites}/s2.css`]).toBeUndefined();
      expect(byPath("/fonts/x.woff2")).toMatchObject({ status: "ok" });
      expect(byPath("/fonts/y.woff2")).toMatchObject({ status: "skipped", error: "超过类型配额（font）" });
      // CSS 跳过与其它 CSS 跳过一样进 warnings，别让用户只看到「完整性未通过」
      expect(warnings).toContain(`CSS 跳过（超过类型配额（style））：${sites}/s2.css`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("总上限优先于类型配额：assetLimit=1、image 配额 5 → 第 2/3 张图仍记「超过资源上限」", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-type-quota-total-r141-"));
    try {
      const sites = "https://type-total.test";
      stubFetchByPath();
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 1,
        maxAssetsByType: { image: 5 },
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks: [
          { url: `${sites}/a.png`, kind: "image" },
          { url: `${sites}/b.png`, kind: "image" },
          { url: `${sites}/c.png`, kind: "image" },
        ],
        localRelFor: relFor,
        warnings: [],
      });
      const byPath = (p: string) => out.assets.find((a) => new URL(a.url).pathname === p)!;
      expect(byPath("/a.png")).toMatchObject({ status: "ok" });
      expect(byPath("/b.png")).toMatchObject({ status: "skipped", error: "超过资源上限" });
      expect(byPath("/c.png")).toMatchObject({ status: "skipped", error: "超过资源上限" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("未列出的类型不限、空对象等于不启用；kind 兜底（无扩展名 image 计入 image）与 other 不占 image 配额", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-type-quota-kind-r141-"));
    try {
      const sites = "https://type-kind.test";
      stubFetchByPath();
      const tasks = [
        { url: `${sites}/img?id=1`, kind: "image" }, // 无扩展名 → 按 kind 归 image（第 1 张）
        { url: `${sites}/photo`, kind: "image" }, // 无扩展名 → 按 kind 归 image（第 2 张）
        { url: `${sites}/asset?id=2`, kind: "css-ref" }, // css-ref 无扩展名 → other，不占 image 配额
        { url: `${sites}/pic.png`, kind: "css-ref" }, // 扩展名 .png → image（第 3 张，超限）
        { url: `${sites}/f.woff2`, kind: "css-ref" }, // 扩展名 .woff2 → font（未设限，不限）
      ];
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 50,
        maxAssetsByType: { image: 2 },
        keepScripts: false,
        cssLinks: [],
        inlineStyles: [],
        tasks,
        localRelFor: relFor,
        warnings: [],
      });
      const byPath = (p: string) => out.assets.find((a) => new URL(a.url).pathname === p)!;
      expect(byPath("/img")).toMatchObject({ status: "ok" });
      expect(byPath("/photo")).toMatchObject({ status: "ok" });
      expect(byPath("/asset")).toMatchObject({ status: "ok" });
      expect(byPath("/pic.png")).toMatchObject({ status: "skipped", error: "超过类型配额（image）" });
      expect(byPath("/f.woff2")).toMatchObject({ status: "ok" });

      // 空对象 = 不启用类型配额：同样 5 个任务全部成功
      const dir2 = await mkdtemp(path.join(os.tmpdir(), "kage-type-quota-empty-r141-"));
      try {
        const out2 = await downloadArchiveResources({
          siteDir: dir2,
          finalUrl: `${sites}/`,
          userAgent: "kage-test",
          allowLoopback: false,
          assetLimit: 50,
          maxAssetsByType: {},
          keepScripts: false,
          cssLinks: [],
          inlineStyles: [],
          tasks,
          localRelFor: relFor,
          warnings: [],
        });
        expect(out2.assets.filter((a) => a.status === "ok")).toHaveLength(5);
      } finally {
        await rm(dir2, { recursive: true, force: true });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("script 配额（keepScripts=true）：script 与 js-dep 同归 script 类", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-type-quota-script-r141-"));
    try {
      const sites = "https://type-script.test";
      const calls = stubFetchByPath();
      const out = await downloadArchiveResources({
        siteDir: dir,
        finalUrl: `${sites}/`,
        userAgent: "kage-test",
        allowLoopback: false,
        assetLimit: 50,
        maxAssetsByType: { script: 2 },
        keepScripts: true,
        cssLinks: [],
        inlineStyles: [],
        tasks: [
          { url: `${sites}/a.js`, kind: "script" },
          { url: `${sites}/b.mjs`, kind: "js-dep" },
          { url: `${sites}/c.js`, kind: "script" },
        ],
        localRelFor: relFor,
        warnings: [],
      });
      const byPath = (p: string) => out.assets.find((a) => new URL(a.url).pathname === p)!;
      expect(byPath("/a.js")).toMatchObject({ status: "ok" });
      expect(byPath("/b.mjs")).toMatchObject({ status: "ok" });
      expect(byPath("/c.js")).toMatchObject({ status: "skipped", error: "超过类型配额（script）" });
      expect(calls).toEqual(["/a.js", "/b.mjs"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("downloadArchiveResources 直接调用时同样校验 maxAssetsByType（未知类型抛错，不发请求）", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-type-quota-bad-r141-"));
    try {
      const calls = stubFetchByPath();
      await expect(
        downloadArchiveResources({
          siteDir: dir,
          finalUrl: "https://type-bad.test/",
          userAgent: "kage-test",
          allowLoopback: false,
          assetLimit: 50,
          maxAssetsByType: { video: 1 } as never,
          keepScripts: false,
          cssLinks: [],
          inlineStyles: [],
          tasks: [{ url: "https://type-bad.test/a.png", kind: "image" }],
          localRelFor: relFor,
          warnings: [],
        }),
      ).rejects.toThrow(/未知资源类型：video/);
      expect(calls).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("第 141 轮：门禁摘要（summarizeArchive）区分类型配额跳过", () => {
  it("纯类型配额跳过：失败原因写「超过类型配额被跳过：N 个」，不再混用「超过资源上限」", () => {
    const out = summarizeArchive(
      baseRes([
        { status: "ok", url: "https://x.test/a.png" },
        { status: "skipped", url: "https://x.test/b.png", error: "超过类型配额（image）" },
        { status: "skipped", url: "https://x.test/c.png", error: "超过类型配额（image）" },
      ]),
    );
    expect(out.gate.pass).toBe(false);
    expect(out.gate.failures).toEqual(["超过类型配额被跳过：2 个，副本不完整"]);
    expect(out.archive.assetsSkipped).toBe(2);
  });

  it("混合跳过：资源上限/预算 与 类型配额 并列在同一条失败原因里；历史文案保持不变", () => {
    const mixed = summarizeArchive(
      baseRes([
        { status: "skipped", url: "https://x.test/a.png", error: "超过资源上限" },
        { status: "skipped", url: "https://x.test/b.png", error: "超过类型配额（image）" },
        { status: "skipped", url: "https://x.test/c.png", error: "超过类型配额（font）" },
      ]),
    );
    expect(mixed.gate.failures).toEqual(["超过资源上限被跳过：1 个；超过类型配额被跳过：2 个，副本不完整"]);

    const budgetOnly = summarizeArchive(
      baseRes([{ status: "skipped", url: "https://x.test/a.png", error: "超过总字节预算" }]),
    );
    expect(budgetOnly.gate.failures).toEqual(["超过资源上限被跳过：1 个，副本不完整"]);
  });
});

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

function runCli(args: string[], timeoutMs = 30_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs"),
        path.join(REPO_ROOT, "packages/core/src/cli.ts"),
        ...args,
      ],
      { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("CLI 子进程超时"));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe("第 141 轮：archive() 与 CLI 的参数校验（先于副作用）", () => {
  it("库层非法 maxAssetsByType 在创建任务目录前直接报错", async () => {
    const outRoot = await mkdtemp(path.join(os.tmpdir(), "kage-r141-invalid-"));
    try {
      for (const bad of [{ video: 1 }, { image: 0 }, { image: 1.5 }, { font: -2 }]) {
        await expect(
          archive({
            url: "https://example.test/",
            outRoot,
            jobId: "bad-1",
            allowLoopback: true,
            maxAssetsByType: bad as never,
          }),
        ).rejects.toThrow(/maxAssetsByType/);
      }
      expect(await readdir(outRoot)).toEqual([]);
    } finally {
      await rm(outRoot, { recursive: true, force: true });
    }
  });

  it("CLI：--max-type-assets 各类非法值快速失败（不触网、不留目录），--help 含新参数", async () => {
    const outRoot = await mkdtemp(path.join(os.tmpdir(), "kage-r141-cli-"));
    try {
      const cases: Array<[string, RegExp]> = [
        ["image=0", /需要 ≥1 的整数/],
        ["image=1.5", /需要 ≥1 的整数/],
        ["video=2", /未知资源类型：video/],
        ["image=1,image=2", /重复的类型：image/],
        ["image", /格式错误/],
        ["", /需要「类型=数量」列表/],
      ];
      for (const [value, pattern] of cases) {
        const r = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-type-assets", value]);
        expect(r.code, `value=${value}`).toBe(1);
        const text = r.stderr + r.stdout;
        expect(text, `value=${value}`).toContain("--max-type-assets");
        expect(text, `value=${value}`).toMatch(pattern);
      }
      const missing = await runCli(["archive", "http://127.0.0.1:9/", "--out", outRoot, "--max-type-assets"]);
      expect(missing.code).toBe(1);
      expect(missing.stderr + missing.stdout).toContain("--max-type-assets");
      expect(await readdir(outRoot)).toEqual([]);

      const help = await runCli(["--help"]);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain("--max-type-assets");
      expect(help.stdout).toContain("image/font/style/script/media/other");
    } finally {
      await rm(outRoot, { recursive: true, force: true });
    }
  }, 180_000);
});

describe("第 141 轮：本地站归档集成（真实浏览器 + 类型配额）", () => {
  let fx: { dir: string; base: string; close: () => Promise<void> };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-r141-site-"));
    const site = path.join(dir, "src");
    await mkdir(site, { recursive: true });
    const svg = (color: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="${color}"/></svg>`;
    await writeFile(
      path.join(site, "index.html"),
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>类型配额测试</title><link rel="stylesheet" href="/style.css"><link rel="icon" href="/icon.svg"></head><body><h1>类型配额测试页</h1><img src="/a.svg" alt="a"><img src="/b.svg" alt="b"><img src="/c.svg" alt="c"></body></html>`,
    );
    await writeFile(path.join(site, "style.css"), `body { color: rgb(15, 25, 35); }`);
    await writeFile(path.join(site, "a.svg"), svg("red"));
    await writeFile(path.join(site, "b.svg"), svg("green"));
    await writeFile(path.join(site, "c.svg"), svg("blue"));
    await writeFile(path.join(site, "icon.svg"), svg("black"));
    const handle = await serve(site, { port: 0, entry: "index.html" });
    fx = { dir, base: handle.url, close: () => handle.close() };
  }, 60_000);

  afterAll(async () => {
    await fx.close().catch(() => {});
    await rm(fx.dir, { recursive: true, force: true });
  });

  it("image=1：4 张图片只留 1 张，其余 3 张 skipped=超过类型配额（image）且不落盘；样式照常；门禁如实判红", async () => {
    const out = await archive({
      url: fx.base,
      outRoot: path.join(fx.dir, "out-quota"),
      jobId: "20261220090000-aaaa1411",
      allowLoopback: true,
      verifyViewports: [],
      settleMs: 80,
      maxAssetsByType: { image: 1 },
    });
    const images = out.assets.filter((a) => a.status !== "fail" && classifyResourceType(a.kind, a.url) === "image");
    // 入口页 3 张 <img> + link rel=icon 1 张（用 icon 链接避免浏览器去请求不存在的 /favicon.ico，保证任务集合确定）
    expect(images).toHaveLength(4);
    expect(images.filter((a) => a.status === "ok")).toHaveLength(1);
    const skippedImg = images.filter((a) => a.status === "skipped");
    expect(skippedImg).toHaveLength(3);
    for (const a of skippedImg) expect(a.error).toBe("超过类型配额（image）");
    // CSS 不受 image 配额影响
    expect(out.assets.find((a) => a.url.endsWith("/style.css"))).toMatchObject({ status: "ok" });
    expect(out.cssCount).toBe(1);
    // 只有成功的那张图片写了盘：site/ 下 1 个 .svg（就是 okImg.localPath），失败/跳过的都不落盘
    const okImg = images.find((a) => a.status === "ok")!;
    expect(existsSync(path.join(out.siteDir, okImg.localPath!))).toBe(true);
    const svgFiles = (await readdir(out.siteDir)).filter((f) => f.toLowerCase().endsWith(".svg"));
    expect(svgFiles).toHaveLength(1);
    for (const a of skippedImg) {
      expect(a.localPath).toBeUndefined();
      const name = path.posix.basename(new URL(a.url).pathname);
      if (name !== path.posix.basename(okImg.localPath!)) {
        expect(existsSync(path.join(out.siteDir, name))).toBe(false);
      }
    }
    // 门禁：类型配额单独一条失败原因
    const summary = summarizeArchive(out);
    expect(summary.gate.pass).toBe(false);
    expect(summary.gate.failures).toContain("超过类型配额被跳过：3 个，副本不完整");
    expect(summary.gate.failures.join("\n")).not.toContain("超过资源上限被跳过");
    expect(countTypeQuotaSkipped(out.assets)).toEqual({ total: 3, byType: { image: 3 } });
    expect(formatTypeQuotaLimits({ image: 1 })).toBe("image=1");
  }, 120_000);
});