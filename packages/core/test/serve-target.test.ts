import { describe, expect, it } from "vitest";
import { pickServeTarget } from "../src/util/serve-target";

/**
 * `kage serve` 的产物选择。
 *
 * 实测缺陷（R37）：`kage build` 的产物在 <job>/out/，而 serve 只认 <job>/site/ 且要求
 * archive.meta.json —— build 完想用 HTTP 预览直接报「缺少 archive.meta.json」。
 */
function io(files: Record<string, string>, dirs: string[]) {
  return {
    isDir: (p: string) => dirs.some((d) => p.replace(/\\/g, "/").endsWith(d)),
    readFile: (p: string) => {
      const key = Object.keys(files).find((k) => p.replace(/\\/g, "/").endsWith(k));
      return key ? files[key]! : null;
    },
  };
}

describe("pickServeTarget", () => {
  it("归档副本：site/ 存在 → 托管 site，入口默认 index.html", () => {
    const t = pickServeTarget("/job/a", io({}, ["/job/a/site"]));
    expect(t).toEqual({ root: expect.stringContaining("site"), entry: "index.html", kind: "site" });
  });

  it("归档副本：入口取 archive.meta.json 的 htmlRel（可能不是 index.html）", () => {
    const t = pickServeTarget(
      "/job/a",
      io({ "archive.meta.json": JSON.stringify({ htmlRel: "guide/quick-start.html" }) }, ["/job/a/site"]),
    );
    expect(t?.entry).toBe("guide/quick-start.html");
  });

  it("构建产物：out/ 存在 → 托管 out，入口取 manifest 的 file（可带子目录）", () => {
    const t = pickServeTarget(
      "/job/b",
      io({ "out/kage.manifest.json": JSON.stringify({ file: "zh-CN/index.html" }) }, ["/job/b/out"]),
    );
    expect(t).toEqual({ root: expect.stringContaining("out"), entry: "zh-CN/index.html", kind: "out" });
  });

  it("构建产物：没有 manifest 时退回 index.html", () => {
    const t = pickServeTarget("/job/b", io({}, ["/job/b/out"]));
    expect(t?.entry).toBe("index.html");
    expect(t?.kind).toBe("out");
  });

  it("site 与 out 同时存在时优先 site（归档副本更完整）", () => {
    const t = pickServeTarget("/job/c", io({}, ["/job/c/site", "/job/c/out"]));
    expect(t?.kind).toBe("site");
  });

  it("元数据损坏 → 退回 index.html，不抛错", () => {
    const t = pickServeTarget("/job/a", io({ "archive.meta.json": "{broken" }, ["/job/a/site"]));
    expect(t?.entry).toBe("index.html");
  });

  it("--entry 覆盖自动推断", () => {
    const t = pickServeTarget(
      "/job/a",
      io({ "archive.meta.json": JSON.stringify({ htmlRel: "x.html" }) }, ["/job/a/site"]),
      "custom.html",
    );
    expect(t?.entry).toBe("custom.html");
  });

  it("两者都不存在 → null（由调用方给可行动错误）", () => {
    expect(pickServeTarget("/job/empty", io({}, []))).toBeNull();
  });
});
