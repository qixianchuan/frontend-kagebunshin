import { readFileSync } from "node:fs";
import path from "node:path";
import { prunePaintless } from "../packages/core/src/codegen/prune";
import { buildChildIndex, planLayout } from "../packages/core/src/codegen/layout";
import type { CaptureResult } from "../packages/core/src/ir/schema";

/**
 * 布局推断体检：对任意 job 打印转化率与拒因分布。
 *
 * 用法：
 *   npx tsx scripts/layout-stats.ts jobs/20261130114122-091f8fac
 *   npx tsx scripts/layout-stats.ts jobs/xxx --json
 *
 * 为什么单独一个脚本：判据调参必须在真实快照上看拒因分布，
 * 只看单测永远不知道「gap-not-uniform 从 12 变成 30」是判据松了还是站点变了。
 */

interface Args {
  jobDir: string;
  json: boolean;
  keepContainers: boolean;
}

function parseArgs(argv: string[]): Args {
  const rest = argv.filter((a) => !a.startsWith("--"));
  const jobDir = rest[0] ?? "jobs/20261130114122-091f8fac";
  return {
    jobDir,
    json: argv.includes("--json"),
    // --no-containers 用于复现 D3 旧剪枝口径（1118→592），对比可转换面的损失
    keepContainers: !argv.includes("--no-containers"),
  };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const capturePath = path.join(args.jobDir, "capture.json");
  const raw = JSON.parse(readFileSync(capturePath, "utf8")) as CaptureResult;
  const nodes = raw.nodes;

  const pruned = prunePaintless(nodes, { keepContainers: args.keepContainers });
  const kept = new Set(pruned.keptIndex);
  const plan = planLayout(nodes, kept);
  const trueCandidates = countTrueCandidates(nodes, kept);

  const { stats } = plan;
  // 分母用「真候选」：保留节点中保留直子项 ≥2 的数量。
  // 用 kept.size 做分母会把几百个叶子/单子项算成失败，看起来像转化率只有 5%。
  const passRate = trueCandidates === 0 ? 0 : stats.containersConverted / trueCandidates;

  if (args.json) {
    console.log(JSON.stringify({
      job: args.jobDir,
      nodes: nodes.length,
      kept: kept.size,
      pruned: pruned.prunedCount,
      trueCandidates,
      passRate,
      ...stats,
    }, null, 2));
    return;
  }

  console.log(`### ${args.jobDir}`);
  console.log(`节点 ${nodes.length} → 保留 ${kept.size}（剪掉 ${pruned.prunedCount}，keepContainers=${args.keepContainers}）`);
  console.log("");
  console.log(`flex 容器 ${stats.containersConverted}   进流子项 ${stats.itemsInFlow}`);
  console.log(`真候选 ${trueCandidates}（保留节点中保留直子项 ≥2）  转化率 ${(passRate * 100).toFixed(1)}%`);
  console.log("");
  console.log(`声明数：gross 省 ${stats.leftTopSaved}  net ${stats.netDeclDelta >= 0 ? "+" : ""}${stats.netDeclDelta}（${stats.netDeclDelta <= 0 ? "净省" : "净亏"}，负=省）  净亏容器 ${stats.lossyContainers}`);
  console.log("");
  console.log("拒因分布：");
  const entries = Object.entries(stats.rejected).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) {
    console.log("  (无)");
  } else {
    const width = Math.max(...entries.map(([k]) => k.length));
    for (const [reason, count] of entries) {
      console.log(`  ${reason.padEnd(width)}  ${String(count).padStart(4)}`);
    }
  }
  console.log("");
  // 分母必须是真候选，不能是 rejects.length + converted：rejects 里 826 条是
  // too-few-items（叶子/单子项，从未参与候选），把分母撑到 kept.size 会看起来像失败。
  console.log("方向分布：", countDir(plan), `（真候选分母 ${trueCandidates}）`);
}

/** 真候选分母：保留节点里「保留直子项 ≥ 2」的个数 */
function countTrueCandidates(
  nodes: Parameters<typeof buildChildIndex>[0],
  kept: ReadonlySet<number>,
): number {
  const kids = buildChildIndex(nodes);
  let n = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (!kept.has(i)) continue;
    if ((kids[i] ?? []).filter((c) => kept.has(c)).length >= 2) n++;
  }
  return n;
}

function countDir(plan: ReturnType<typeof planLayout>): string {
  let row = 0;
  let column = 0;
  for (const p of plan.flex.values()) {
    if (p.dir === "row") row++;
    else column++;
  }
  return `row ${row} / column ${column}`;
}

main();
