import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import * as api from "@kage/core";
import { runArchive } from "../src/pipeline";
import { verifyMirror } from "../src/verify/mirror-verify";
import { summarizeArchive } from "../src/artifacts/summary";
import { ARCHIVE_META_FILE, MIRROR_REPORT_REL } from "../src/artifacts/store";
import { preflight } from "../src/capture/preflight";
import { checkCaptureUrl } from "../src/util/url";

/**
 * 第 115 轮：core 公共入口契约测试。
 *
 * Web 不再深层导入 ../../core/src/*，只通过 workspace 包名 `@kage/core` 消费；
 * 这里验证公共入口确实导出归档/镜像/产物契约/校验等核心能力，并加结构守卫。
 */

describe("core 公共入口（第 115 轮）", () => {
  it("`@kage/core` 导出归档、镜像校验、产物契约、预检与安全工具，且与内部实现同一引用", () => {
    expect(api.runArchive).toBe(runArchive);
    expect(api.verifyMirror).toBe(verifyMirror);
    expect(api.summarizeArchive).toBe(summarizeArchive);
    expect(api.ARCHIVE_META_FILE).toBe(ARCHIVE_META_FILE);
    expect(api.MIRROR_REPORT_REL).toBe(MIRROR_REPORT_REL);
    expect(api.preflight).toBe(preflight);
    expect(api.checkCaptureUrl).toBe(checkCaptureUrl);
    expect(typeof api.archive).toBe("function");
    expect(typeof api.readArchiveArtifact).toBe("function");
    expect(typeof api.parseMirrorReport).toBe("function");
    expect(typeof api.strictRelPath).toBe("function");
    expect(typeof api.isInsideDir).toBe("function");
    expect(typeof api.contentTypeFor).toBe("function");
    expect(typeof api.runCapture).toBe("function");
    expect(typeof api.runBuild).toBe("function");
    expect(typeof api.verifyJob).toBe("function");
    expect(api.ARCHIVE_META_FILE).toBe("archive.meta.json");
    expect(api.MIRROR_REPORT_REL).toBe("mirror/mirror-report.json");
  });

  it("结构守卫：Web 源码只通过 `@kage/core` 消费 core，不再深层导入 ../../core/src/*", () => {
    const webSrc = path.resolve(__dirname, "../../web/src");
    const files = readdirSync(webSrc).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(6);
    let importingCore = 0;
    for (const f of files) {
      const src = readFileSync(path.join(webSrc, f), "utf8");
      expect(src, `${f} 不应再深层导入 core 源码`).not.toMatch(/from\s+["']\.\.\/\.\.\/core\//);
      expect(src, `${f} 仍应通过 @kage/core 消费 core`).not.toMatch(/from\s+["'][^"']*core\/src\//);
      if (/from\s+["']@kage\/core["']/.test(src)) importingCore++;
    }
    expect(importingCore).toBeGreaterThanOrEqual(4);
  });

  it("core 公共入口不导出服务端/外部依赖副作用模块（保持可被 Node/tsx 直接加载）", () => {
    const indexSrc = readFileSync(path.resolve(__dirname, "../src/index.ts"), "utf8");
    expect(indexSrc).toMatch(/export \{ archive, type ArchiveOptions, type ArchiveResult \} from "\.\/capture\/archive"/);
    expect(indexSrc).toMatch(/export \{ verifyMirror \} from "\.\/verify\/mirror-verify"/);
    expect(indexSrc).toMatch(/export \* from "\.\/artifacts\/types"/);
    expect(indexSrc).toMatch(/runArchive/);
    expect(indexSrc).not.toMatch(/packages\/web|\.\.\/web\//);
  });
});