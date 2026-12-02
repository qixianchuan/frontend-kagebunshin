import { describe, expect, it } from "vitest";
import path from "node:path";
import { artifactRel } from "../src/server";

/**
 * Web 产物路径：必须保留路由子目录。
 * 旧实现 `${OUT_DIR_NAME}/${path.basename(htmlPath)}` 会把
 * out/zh-CN/index.html 拼成 out/index.html（element-plus 实测路径）。
 */
describe("artifactRel", () => {
  it("保留子目录（element-plus 的 zh-CN/index.html）", () => {
    const job = path.resolve("/repo/jobs/J");
    expect(artifactRel(job, path.join(job, "out", "zh-CN", "index.html"))).toBe("out/zh-CN/index.html");
  });

  it("根目录产物仍是 out/index.html", () => {
    const job = path.resolve("/repo/jobs/J");
    expect(artifactRel(job, path.join(job, "out", "index.html"))).toBe("out/index.html");
  });

  it("Windows 反斜杠统一成 /（URL/前端需要）", () => {
    const job = "C://repo//jobs//J";
    expect(artifactRel(job, "C://repo//jobs//J//out//guide//quick-start.html")).toBe("out/guide/quick-start.html");
  });
});
