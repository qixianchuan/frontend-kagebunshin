import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * 确定性自检必须默认开（R67）。
 *
 * 依据外部方法论 determinism.md §0：
 * 「分数若不可复现，它就是一个带小数点的随机数」。
 * 此前只有 scripts/e2e.ts 与测试开 determinismCheck，`kage all` 主路径没开 ——
 * 用户拿到 98.8 分，无从知道它稳不稳。
 *
 * 这条用**结构断言**守：主路径调用点必须显式传 determinismCheck: true。
 * （不是靠"记得要开"，因为"记得"这件事本身不可靠 —— §1 那条「只写在文档里的规矩会安静失效」。）
 */
const SRC = path.resolve(__dirname, "../src");

describe("确定性自检默认开（R67）", () => {
  it("pipeline 的 runAll 传了 determinismCheck: true", () => {
    const src = readFileSync(path.join(SRC, "pipeline/index.ts"), "utf8");
    expect(src).toContain("determinismCheck: true");
  });

  it("cli 的 all 路径传了 determinismCheck: true", () => {
    const src = readFileSync(path.join(SRC, "cli.ts"), "utf8");
    // all 分支里的 verifyJob 调用必须带 determinismCheck
    const m = src.match(/const v = await verifyJob\(out\.dir,[\s\S]{0,400}?determinismCheck: true/);
    expect(m, "找不到 all 路径的 verifyJob 调用").not.toBeNull();
    expect(m![0]).toContain("determinismCheck: true");
  });

  it("确定性结果会打印给用户（pass/fail 两个分支都有文案）", () => {
    const src = readFileSync(path.join(SRC, "cli.ts"), "utf8");
    expect(src).toContain("可复现");
    // ⚠ 必须是**两个分支都存在**（pass 与 fail 各有文案），
    // 用 `|` 或只能证明"有一个分支"——变异实测：删掉 pass 分支照样绿。
    expect(src).toContain("同产物渲染两次 0 像素差");
    expect(src).toContain("同产物渲染两次差");
  });
});
