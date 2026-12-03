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

describe("滚动实现只能有一份（R54）", () => {
  it("capture/ 与 archive 不得各自定义 autoScroll", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const files = ["capture/capture.ts", "capture/archive.ts"];
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(path.resolve(__dirname, "../src", f), "utf8");
      // 顶层的 async function autoScroll 定义即违规（引用不算）
      if (/^\s*(export\s+)?async\s+function\s+autoScroll\b/m.test(src)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it("util/scroll.ts 是唯一实现，且导出 autoScrollFully", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const src = readFileSync(path.resolve(__dirname, "../src/util/scroll.ts"), "utf8");
    expect(src).toMatch(/export\s+async\s+function\s+autoScrollFully/);
    // 必须用字符串 evaluate（传函数会踩 tsx keepNames 的 __name）
    expect(src).toMatch(/page\.evaluate\(\s*PROBE\s*\)/);
  });
});

describe("错误页判定只能有一份（R58）", () => {
  it("capture/ 与 archive 不得各自硬编码 4xx 判定", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const offenders: string[] = [];
    for (const f of ["capture/capture.ts", "capture/archive.ts"]) {
      const raw = readFileSync(path.resolve(__dirname, "../src", f), "utf8");
      // ⚠ 必须先剔注释行：注释里写「原来是 httpStatus >= 400」是说明，不是判定
      // （本项目在 gate-independence 上已因「注释被误伤」踩过两次）。
      const code = raw
        .split("\n")
        .filter((l) => {
          const t = l.trim();
          return !(t.startsWith("//") || t.startsWith("*") || t.startsWith("/*"));
        })
        .join("\n");
      if (/httpStatus\s*>=\s*400/.test(code)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it("两个模块都引用了共享判定 util/page-status", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    for (const f of ["capture/capture.ts", "capture/archive.ts"]) {
      const src = readFileSync(path.resolve(__dirname, "../src", f), "utf8");
      expect(src).toMatch(/from\s+["']\.\.\/util\/page-status["']/);
    }
  });
});
describe("浏览器启动参数只能有一份（R61）", () => {
  it("capture/archive 不得各自定义 DEFAULT_ARGS / launchBrowser", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const offenders: string[] = [];
    for (const f of ["capture/capture.ts", "capture/archive.ts"]) {
      const raw = readFileSync(path.resolve(__dirname, "../src", f), "utf8");
      const code = raw
        .split("\n")
        .filter((l) => {
          const t = l.trim();
          return !(t.startsWith("//") || t.startsWith("*") || t.startsWith("/*"));
        })
        .join("\n");
      if (/const\s+DEFAULT_ARGS\b/.test(code)) offenders.push(f + ": DEFAULT_ARGS");
      if (/async\s+function\s+launchBrowser\b/.test(code)) offenders.push(f + ": launchBrowser");
    }
    expect(offenders).toEqual([]);
  });

  it("两处都引用共享的 capture/launch", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    for (const f of ["capture/capture.ts", "capture/archive.ts"]) {
      const src = readFileSync(path.resolve(__dirname, "../src", f), "utf8");
      expect(src).toMatch(/from\s+["']\.\/launch["']/);
    }
  });

  it("共享参数里不含反节流旗标（R53 实测对 rAF 无效，加了是假理由）", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const src = readFileSync(path.resolve(__dirname, "../src/capture/launch.ts"), "utf8");
    const m = /DEFAULT_LAUNCH_ARGS = \[([\s\S]*?)\]/.exec(src);
    const argsBlock = m ? m[1] : "";
    expect(argsBlock).not.toMatch(/disable-background-timer-throttling/);
    expect(argsBlock).not.toMatch(/disable-renderer-backgrounding/);
  });
});
