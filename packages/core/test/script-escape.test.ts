import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * 模板字符串转义守卫（**自动发现**注入浏览器的脚本）。
 *
 * ⚠️ 真实踩过的坑：注入浏览器的脚本写成 TS 模板字符串时，`\s` 会退化成字母 s，
 * 于是 `/\s+/g` 变成 `/s+/g`（匹配字母 s，不是空白）。实测后果：
 *   - capture/script.ts：中国政府网 12 个无文字容器被当 flow 容器，像素降 7.8 分
 *   - capture/archive.ts：srcset 解析被切断
 *   - scripts/fidelity.ts：文字字数统计空白没去掉
 *
 * 普通功能单测抓不到（测试里的 `\s` 是测试文件源码级写的，不走模板字符串）。
 *
 * ## 为什么改成自动发现
 *
 * 原实现硬编码 4 个文件。第 26 轮之后新增的 `verify/health.ts`（也是注入浏览器的
 * 统计脚本）不在清单里 —— 一旦它写错，守卫不会报。清单式守卫的覆盖范围会随时间腐化，
 * 所以改为：扫描源码目录 → 用「注入标记」筛出候选（`page.evaluate(` / `addInitScript(`
 * / `XXX_JS = \`` / `XXX_SCRIPT = \``）→ 逐个检查模板字符串内的单反斜杠正则。
 *
 * 同时用一条「候选清单非空且包含已知文件」的断言防空转：如果标记正则失效、
 * 候选变成空数组，逐个检查会全部"通过"，那才是真正的危险。
 */

const ROOT = path.resolve(__dirname, "../../..");
const SRC_DIRS = ["packages/core/src", "packages/web/src", "scripts"];

/** 注入浏览器的脚本特征（命中任一即视为候选） */
const INJECT_MARK = /page\.evaluate\(|addInitScript\(|\b[A-Z][A-Z0-9_]*_(JS|SCRIPT)\s*=\s*`/;

/** 必须被发现的文件：标记正则一旦失效，这条会先红 */
const MUST_INCLUDE = [
  "packages/core/src/capture/script.ts",
  "packages/core/src/capture/archive.ts",
  "packages/core/src/verify/gap.ts",
  "packages/core/src/verify/health.ts",
  "scripts/fidelity.ts",
];

function listTs(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  const out: string[] = [];
  for (const e of readdirSync(abs, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith(".ts")) continue;
    const parent = e.parentPath ?? (e as unknown as { path: string }).path;
    out.push(path.relative(ROOT, path.join(parent, e.name)).replace(/\\/g, "/"));
  }
  return out;
}

function discover(): string[] {
  return SRC_DIRS.flatMap(listTs)
    .filter((rel) => INJECT_MARK.test(readFileSync(path.join(ROOT, rel), "utf8")))
    .sort();
}

/** 判断给定行是否位于模板字符串内（粗略但够用：统计该行之前未闭合的反引号） */
function inTemplateLiteral(lines: string[], lineIdx: number): boolean {
  let open = false;
  for (let i = 0; i <= lineIdx; i++) {
    const line = lines[i]!;
    for (let j = 0; j < line.length; j++) {
      if (line[j] === "\\") {
        j++;
        continue;
      }
      if (line[j] === "`") open = !open;
    }
  }
  return open;
}

describe("模板字符串转义守卫（自动发现）", () => {
  const candidates = discover();

  it("候选清单非空且包含已知注入脚本（防空转）", () => {
    expect(candidates.length).toBeGreaterThanOrEqual(MUST_INCLUDE.length);
    for (const must of MUST_INCLUDE) {
      expect(candidates).toContain(must);
    }
  });

  for (const rel of candidates) {
    it(`${rel}：模板字符串内无退化的单反斜杠正则`, () => {
      const full = readFileSync(path.join(ROOT, rel), "utf8");
      const lines = full.split("\n");
      const violations: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        // 去掉 ${...} 插值：里面是 TS 代码，单反斜杠是正确写法
        const line = lines[i]!.replace(/\$\{[^}]*\}/g, "");
        // 模板字符串内的正则（含单反斜杠 \s \d \w \b）——排除双反斜杠
        const badRe = /(?<!\\)\/[^/\n]*\\[sdwb][^/\n]*\//.test(line);
        const hasDoubleEscape = /\\\\[sdwb]/.test(line);
        if (badRe && !hasDoubleEscape && inTemplateLiteral(lines, i)) {
          violations.push(`  第 ${i + 1} 行: ${line.trim().slice(0, 90)}`);
        }
      }
      if (violations.length) {
        throw new Error(`模板字符串内有退化的正则转义（应为 \\\\s 而非 \\s）：\n${violations.join("\n")}`);
      }
    });
  }
});
