import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { transpile } from "../packages/core/src/codegen/transpile";
import { verifyJob } from "../packages/core/src/verify/verify";
// @ts-expect-error -- 仓库脚本库使用原生 .mjs，无独立类型声明
import { MOBILE_REPLAY_SITES, replayPassed, replayRow, requiredReplayPaths } from "./lib/trial-r84.mjs";

async function assertFile(file: string, label: string): Promise<void> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new Error(`缺少${label}：${file}`);
}

export async function replayMobile(repoRoot = process.cwd()): Promise<{
  passed: boolean;
  rows: Array<ReturnType<typeof replayRow>>;
  resultPath: string;
}> {
  const root = path.resolve(repoRoot);
  const rows: Array<ReturnType<typeof replayRow>> = [];
  for (const site of MOBILE_REPLAY_SITES) {
    const files = requiredReplayPaths(root, site);
    await assertFile(files.capture, "桌面快照（verify 结构输入）");
    await assertFile(files.mobileCapture, "移动快照");
    await assertFile(files.shot, "移动截图");
    console.log(`\n[${site.id}] ${site.jobId}`);
    await transpile(files.jobDir, {
      snapshot: "capture-mobile.json",
      outDir: "out-r84-mobile",
    });
    const result = await verifyJob(files.jobDir, {
      channel: "chrome",
      outDirName: "out-r84-mobile",
      shotName: "375.png",
      determinismCheck: true,
    });
    rows.push(replayRow(site, result));
  }

  const passed = replayPassed(rows);
  const outputDir = path.join(root, "fixtures", "results");
  await mkdir(outputDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T.]/g, "").slice(0, 14);
  const resultPath = path.join(outputDir, `r84-mobile-${stamp}.json`);
  await writeFile(resultPath, JSON.stringify({ stamp, passed, rows }, null, 2), "utf8");
  return { passed, rows, resultPath };
}

function printResult(result: Awaited<ReturnType<typeof replayMobile>>): void {
  console.log("\n站点          分数   基线    Δ   综合分   差异像素   确定性   区域差异");
  console.log("------------  -----  -----  ----  ------  ---------  -------  ------------------------------");
  for (const row of result.rows) {
    const regions = row.regions.map((region) => `${region.label}:${region.diffPixels}`).join(" / ");
    const delta = row.delta > 0 ? `+${row.delta}` : String(row.delta);
    console.log(
      `${row.id.padEnd(12)}  ${String(row.score).padStart(5)}  ${String(row.baseline).padStart(5)}  ${delta.padStart(4)}  ` +
      `${String(row.total).padStart(6)}  ${String(row.diffPixels).padStart(9)}  ` +
      `${row.determinism?.pass ? "PASS" : "FAIL"}     ${regions}`,
    );
  }
  console.log(`\n冻结快照复测：${result.passed ? "PASS" : "FAIL"}`);
  console.log(`结果：${result.resultPath}`);
}

async function main(): Promise<void> {
  const result = await replayMobile(process.cwd());
  printResult(result);
  if (!result.passed) process.exitCode = 1;
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href : false;
if (isMain) void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
