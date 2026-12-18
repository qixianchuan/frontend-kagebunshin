import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("第 135 轮：工作台结果屏展示归档预算摘要", () => {
  it("结构守卫：app.js 按 a.byteBudget 条件渲染预算卡片与跳过计数，使用 textContent，且语法检查通过", () => {
    const pub = path.resolve(__dirname, "../public");
    const appPath = path.join(pub, "app.js");
    const app = readFileSync(appPath, "utf8");
    expect(app).toMatch(/function fmtBytes\(/);
    expect(app).toMatch(/if \(a\.byteBudget\)/);
    expect(app).toMatch(/fmtBytes\(bb\.usedBytes\)/);
    expect(app).toMatch(/fmtBytes\(bb\.limit\)/);
    expect(app).toMatch(/归档预算/);
    expect(app).toMatch(/预算跳过/);
    expect(app).toMatch(/bb\.skippedShots/);
    expect(app).toMatch(/bb\.skippedPages/);
    expect(app).toMatch(/bb\.skippedResources/);
    expect(app).not.toMatch(/\.innerHTML\s*=/);
    execFileSync(process.execPath, ["--check", appPath], { stdio: "pipe" });
  });
});
