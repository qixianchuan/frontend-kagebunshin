import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("第 135 轮：工作台结果屏展示归档预算摘要", () => {
  it("结构守卫：按 a.byteBudget 条件渲染预算卡片与跳过计数，使用 textContent，且语法检查通过（第 140 轮起该渲染在 result.js）", () => {
    const pub = path.resolve(__dirname, "../public");
    const resultPath = path.join(pub, "result.js");
    const result = readFileSync(resultPath, "utf8");
    expect(result).toMatch(/function fmtBytes\(/);
    expect(result).toMatch(/if \(a\.byteBudget\)/);
    expect(result).toMatch(/fmtBytes\(bb\.usedBytes\)/);
    expect(result).toMatch(/fmtBytes\(bb\.limit\)/);
    expect(result).toMatch(/归档预算/);
    expect(result).toMatch(/预算跳过/);
    expect(result).toMatch(/bb\.skippedShots/);
    expect(result).toMatch(/bb\.skippedPages/);
    expect(result).toMatch(/bb\.skippedResources/);
    expect(result).not.toMatch(/\.innerHTML\s*=/);
    execFileSync(process.execPath, ["--check", resultPath], { stdio: "pipe" });
    // 第 140 轮按屏拆分后，app.js 不再内联预算卡片渲染（由 result.js 负责，app.js 只调 window.KageResult.render）
    const app = readFileSync(path.join(pub, "app.js"), "utf8");
    expect(app).not.toMatch(/if \(a\.byteBudget\)/);
    expect(app).toContain("window.KageResult.render(job)");
  });
});