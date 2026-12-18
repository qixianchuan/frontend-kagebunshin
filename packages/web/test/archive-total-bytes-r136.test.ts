import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * 第 136 轮：Web 路径也能设置整站总字节预算（R133-2）。
 *
 * 配置链是 `KAGE_ARCHIVE_TOTAL_BYTES` → `WebConfig.archiveTotalBytes` → `JobRunnerConfig.archiveMaxArchiveBytes`
 * → `runArchive({ maxArchiveBytes })`。前三段由 config.test.ts 覆盖，最后一段用源码结构守卫，
 * 避免 Web 明明拿到了配置却忘了透传（那样 byteBudget 永远为空）。
 */
describe("第 136 轮：Web 整站预算透传到归档请求", () => {
  it("job-runner 把 archiveMaxArchiveBytes 透传为 maxArchiveBytes（未配置时不传）", () => {
    const src = readFileSync(path.resolve(__dirname, "../src/job-runner.ts"), "utf8");
    expect(src).toMatch(/archiveMaxArchiveBytes\?: number/);
    // 第 137 轮起改由 resolveArchiveBudgets 统一做「任务级 > 服务端配置」的回落，
    // 这里改为守住「请求参数确实来自预算解析结果」而不是原来的内联三元表达式。
    expect(src).toMatch(/export function resolveArchiveBudgets\(/);
    expect(src).toMatch(
      /\.\.\.\(budgets\.maxArchiveBytes === undefined \? \{\} : \{ maxArchiveBytes: budgets\.maxArchiveBytes \}\)/,
    );
  });

  it("config 声明并使用 KAGE_ARCHIVE_TOTAL_BYTES，0 表示不下发", () => {
    const src = readFileSync(path.resolve(__dirname, "../src/config.ts"), "utf8");
    expect(src).toMatch(/KAGE_ARCHIVE_TOTAL_BYTES/);
    expect(src).toMatch(/archiveTotalBytes: number/);
    expect(src).toMatch(/\.\.\.\(cfg\.archiveTotalBytes > 0 \? \{ archiveMaxArchiveBytes: cfg\.archiveTotalBytes \} : \{\}\)/);
  });
});