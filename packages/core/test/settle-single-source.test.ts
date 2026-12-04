import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * settle 判据必须只有一种实现（R73）。
 *
 * 本会话已 5 次踩到「同一判断两处实现 → 只改一处」：
 * MIME 表 / autoScroll / 错误页判定 / 浏览器启动参数 / **settle**（R72 改了 capture 漏 archive）。
 * 这条用结构断言守住，防止再有人新增一处 `waitForTimeout(settleMs)` 风格的固定等待。
 */

const SRC = path.resolve(__dirname, "../src");

/** 去掉注释行，避免「注释里提到 waitForTimeout」被误判 */
function codeOnly(text: string): string {
  return text
    .split("\n")
    .filter((l) => {
      const t = l.trim();
      return !(t.startsWith("//") || t.startsWith("*") || t.startsWith("/*"));
    })
    .join("\n");
}

describe("settle 判据单一实现（R73）", () => {
  for (const f of ["capture/archive.ts", "capture/capture.ts", "verify/verify.ts"]) {
    it(`${f} 不得再用 waitForTimeout(settleMs) 风格的固定 settle`, () => {
      const code = codeOnly(readFileSync(path.join(SRC, f), "utf8"));
      // ⛔ 关键模式：把变量当固定等待时长传进 waitForTimeout
      expect(code, `${f} 出现 waitForTimeout(settleMs)，应改用 waitForSettle`).not.toMatch(
        /waitForTimeout\(\s*(settleMs|RENDER_SETTLE_MS)\s*\)/,
      );
    });

    it(`${f} 必须引用共享的 util/settle`, () => {
      const src = readFileSync(path.join(SRC, f), "utf8");
      expect(src).toMatch(/from\s+["'](\.\.\/util\/settle|\.\.\/\.\.\/util\/settle|\.\/settle)["']/);
    });
  }

  it("capture 的移动端改视口后也走 waitForSettle（不是固定 600ms）", () => {
    const code = codeOnly(readFileSync(path.join(SRC, "capture/capture.ts"), "utf8"));
    // 移动端分支：setViewportSize 之后必须跟 waitForSettle
    const m = /setViewportSize\(\s*mobileViewport\s*\)[\s\S]{0,400}?waitForSettle/.exec(code);
    expect(m, "移动端改视口后应调用 waitForSettle").not.toBeNull();
  });
});
