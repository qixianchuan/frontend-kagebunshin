import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * 门不许 import 生产者（R51，源自外部复刻方法论 verification-gates §2.1.2）。
 *
 * 为什么用结构断言而不是行为测试：这是**架构约束**，行为测不出来 ——
 * 违规时代码照样能跑、结果照样"绿"，只是门的独立性没了。
 * 所以直接扫源码 import 语句。实测踩过：`verify/health.ts` 曾
 * `import { transpile } from "../codegen/transpile"`，用生产者的实现验证生产者的产物。
 */
const VERIFY_DIR = path.resolve(__dirname, "../src/verify");

describe("门与生产者的隔离（R51）", () => {
  it("verify/ 下任何文件都不得 import codegen/（生产者）", () => {
    const offenders: string[] = [];
    for (const f of readdirSync(VERIFY_DIR)) {
      if (!f.endsWith(".ts")) continue;
      const src = readFileSync(path.join(VERIFY_DIR, f), "utf8");
      // 只看真实 import 语句，注释里提到 codegen 不算
      const importLines = src.split("\n").filter((l) => /^\s*import\b/.test(l));
      for (const line of importLines) {
        if (/from\s+["'][^"']*codegen\//.test(line)) {
          offenders.push(`${f}: ${line.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("verify/health.ts 走编排层 runBuild，不直接调 transpile", () => {
    const raw = readFileSync(path.join(VERIFY_DIR, "health.ts"), "utf8");
    const importLines = raw.split("\n").filter((l) => /^\s*import\b/.test(l));
    expect(importLines.some((l) => /from\s+["'][^"']*pipeline["']/.test(l))).toBe(true);
    // 调用点也不许出现 transpile( —— 先剔除注释行，否则文档字符串里的
    // `transpile(cap.dir, {})` 字样会被误判成真实调用（实测踩到）。
    const codeOnly = raw
      .split("\n")
      .filter((l) => {
        const t = l.trim();
        return !(t.startsWith("//") || t.startsWith("*") || t.startsWith("/*"));
      })
      .join("\n");
    expect(/\btranspile\s*\(/.test(codeOnly)).toBe(false);
  });
});
