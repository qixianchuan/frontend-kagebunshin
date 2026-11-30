import { transpile } from "../packages/core/src/codegen/transpile";
import { verifyJob } from "../packages/core/src/verify/verify";

/**
 * A/B 像素闸门：同一 job 分别产出 out-abs / out-flex，各跑一次 verifyJob 比 diffPixels。
 *
 * 用法：npx tsx scripts/ab-layout.ts jobs/xxx [...]
 * 判据：flex.diffPixels ≤ absolute.diffPixels 且 flex.score ≥ absolute.score。
 */
interface Row {
  job: string;
  abs: { diff: number; score: number } | null;
  flex: { diff: number; score: number } | null;
  containers: number;
  items: number;
  net: number;
  rootAbs: number;
  rootFlex: number;
}

const ABS_DIR = "out-abs";
const FLEX_DIR = "out-flex";

function countRootKids(html: string): number {
  const rootBlock = html.split('<div id="kage-root">')[1] ?? "";
  let depth = 0;
  let kids = 0;
  const re = /<div |<\/div>|<img /g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rootBlock))) {
    const tok = m[0]!;
    if (tok === "</div>") depth--;
    else if (tok === "<img ") {
      if (depth === 0) kids++;
    } else {
      if (depth === 0) kids++;
      depth++;
    }
  }
  return kids;
}

async function main(): Promise<void> {
  const jobs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (jobs.length === 0) {
    console.error("用法: npx tsx scripts/ab-layout.ts <jobDir> [jobDir...]");
    process.exit(1);
  }

  const rows: Row[] = [];
  for (const job of jobs) {
    const absR = await transpile(job, { layout: "absolute", outDir: ABS_DIR });
    const flexR = await transpile(job, { layout: "flex", outDir: FLEX_DIR });
    const absV = await verifyJob(job, { outDirName: ABS_DIR });
    const flexV = await verifyJob(job, { outDirName: FLEX_DIR });
    rows.push({
      job,
      abs: { diff: absV.diffPixels, score: absV.score },
      flex: { diff: flexV.diffPixels, score: flexV.score },
      containers: flexR.layout.containersConverted,
      items: flexR.layout.itemsInFlow,
      net: flexR.layout.netDeclDelta,
      rootAbs: absR.renderedCount,
      rootFlex: 0,
    });
  }

  console.log("\n站点                 | 容器 | 进流 | 净声明 |   abs.diff | flex.diff |  Δdiff | abs.score | flex.score | 结论");
  console.log("---------------------|------|------|--------|------------|-----------|--------|-----------|------------|------");
  let pass = 0;
  for (const r of rows) {
    const dDiff = r.flex.diff - r.abs.diff;
    const ok = r.flex.diff <= r.abs.diff && r.flex.score >= r.abs.score;
    if (ok) pass++;
    const name = r.job.split(/[\\/]/).pop() ?? r.job;
    console.log(
      `${name.padEnd(20)} | ${String(r.containers).padStart(4)} | ${String(r.items).padStart(4)} | ${String(r.net).padStart(6)} | ` +
        `${String(r.abs.diff).padStart(10)} | ${String(r.flex.diff).padStart(9)} | ${String(dDiff).padStart(6)} | ` +
        `${String(r.abs.score).padStart(9)} | ${String(r.flex.score).padStart(10)} | ${ok ? "PASS" : "FAIL"}`,
    );
  }
  console.log(`\n${pass}/${rows.length} 站通过像素闸门`);
  process.exit(pass === rows.length ? 0 : 1);
}

void main();
