import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * 模板字符串转义守卫（通用）。
 *
 * ⚠️ 真实踩过的巨坑：注入浏览器的脚本写成 TS 模板字符串时，`\s` 会退化成字母 s，
 * 于是 `/\s+/g` 变成 `/s+/g`（匹配字母 s，不是空白）。实测后果：
 *   - capture/script.ts：中国政府网 12 个无文字容器被当 flow 容器，像素降 7.8 分
 *   - capture/archive.ts：srcset 解析被切断
 *   - scripts/fidelity.ts：文字字数统计空白没去掉
 *
 * 普通功能单测抓不到（测试里的 `\s` 是测试文件源码级写的，不走模板字符串）。
 * 所以这里**静态扫描源码文件**：凡在模板字符串内出现的 `/\s`（单反斜杠）即报错。
 *
 * 判据：文件里不应出现 `replace(/\s` / `split(/\s` / `/@import\s` 这类**单反斜杠**
 * 的转义（那是 TS 源码层的写法，若该处在模板字符串内就会退化）。
 */
describe("模板字符串转义守卫（静态扫描）", () => {
  const root = path.resolve(__dirname, "../../..");
  const files = [
    "packages/core/src/capture/script.ts",
    "packages/core/src/capture/archive.ts",
    "packages/core/src/verify/gap.ts",
    "scripts/fidelity.ts",
  ];

  /** 判断给定行是否位于模板字符串内（粗略但够用：统计该行之前未闭合的反引号） */
  function inTemplateLiteral(lines: string[], lineIdx: number): boolean {
    let open = false;
    for (let i = 0; i <= lineIdx; i++) {
      const line = lines[i]!;
      // 逐字符扫，跳过转义的反引号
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

  for (const rel of files) {
    it(`${rel}：模板字符串内无退化的单反斜杠正则`, () => {
      const full = readFileSync(path.join(root, rel), "utf8");
      const lines = full.split("\n");
      const violations: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        // 模板字符串内的正则（含单反斜杠 \s \d \w \b）——注意排除双反斜杠
        // 匹配形如 /xxx\s/ 但反斜杠前不是反斜杠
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
