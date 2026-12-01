import { transpile } from "../packages/core/src/codegen/transpile";
import { verifyJob } from "../packages/core/src/verify/verify";
import { readFileSync } from "node:fs";

/**
 * flow A/B 闸门（R20 GB，docs/23 §3.6）。
 *
 * 同一 job 分别产出 out-flex（flow 关）与 out-flow（flow 开），各跑一次 verifyJob。
 *
 * 三条判据（全过才算这一级放开）：
 *   ① flow.diffPixels ≤ flex.diffPixels   —— 像素不退（D4 同款）
 *   ② flow.score ≥ flex.score
 *   ③ 产物 textChars ≥ 原站 textChars × 90%  —— 文字净增（flow 特有，主判据）
 *
 * 注意：D4 的闸门只有像素判据；flow 的全部意义就是文字，所以 ③ 是主判据、
 * ①② 是护栏。任何一条不过，这一级就不能放开。
 *
 * 用法：npx tsx scripts/ab-flow.ts jobs/xxx [...]
 */

interface Row {
  job: string;
  flexDiff: number;
  flowDiff: number;
  flexScore: number;
  flowScore: number;
  flowContainers: number;
  /** 原站文字量（从 capture 快照的 innerText 估算：node.text + flow 文本段拼接） */
  sourceChars: number;
  flexTextChars: number;
  flowTextChars: number;
  pass1: boolean; // 像素不退
  pass2: boolean; // 分数不降
  pass3: boolean; // 文字 ≥90%
}

const FLEX_DIR = "out-flex";
const FLOW_DIR = "out-flow";

/** 从 capture.json 估算原站文字量：所有 node.text + flow 容器的文本段拼接 */
function sourceTextChars(job: string): number {
  const cap = JSON.parse(readFileSync(`${job}/capture.json`, "utf8")) as {
    nodes: Array<{ text?: string; flow?: { runs: Array<{ k: string; s?: string }> } }>;
  };
  let n = 0;
  for (const node of cap.nodes) {
    if (node.flow) {
      for (const run of node.flow.runs) if (run.k === "t" && run.s) n += run.s.replace(/\s+/g, "").length;
    } else if (node.text) {
      n += node.text.replace(/\s+/g, "").length;
    }
  }
  return n;
}

/** 统计产物 HTML 里的可见文字量（去标签、去空白） */
function htmlTextChars(html: string): number {
  const body = html.split('<div id="kage-root">')[1] ?? html;
  const noTags = body.replace(/<[^>]+>/g, "");
  return noTags.replace(/\s+/g, "").length;
}

async function main(): Promise<void> {
  const jobs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (jobs.length === 0) {
    console.error("用法: npx tsx scripts/ab-flow.ts <jobDir> [jobDir...]");
    process.exit(1);
  }

  const rows: Row[] = [];
  for (const job of jobs) {
    const flexR = await transpile(job, { layout: "flex", outDir: FLEX_DIR, flow: false });
    const flowR = await transpile(job, { layout: "flex", outDir: FLOW_DIR, flow: true });
    const flexV = await verifyJob(job, { outDirName: FLEX_DIR });
    const flowV = await verifyJob(job, { outDirName: FLOW_DIR });

    const htmlFlex = readFileSync(flexR.htmlPath, "utf8");
    const htmlFlow = readFileSync(flowR.htmlPath, "utf8");
    const srcChars = sourceTextChars(job);
    const flexChars = htmlTextChars(htmlFlex);
    const flowChars = htmlTextChars(htmlFlow);

    rows.push({
      job,
      flexDiff: flexV.diffPixels,
      flowDiff: flowV.diffPixels,
      flexScore: flexV.score,
      flowScore: flowV.score,
      flowContainers: flowR.flow.flowContainers,
      sourceChars: srcChars,
      flexTextChars: flexChars,
      flowTextChars: flowChars,
      pass1: flowV.diffPixels <= flexV.diffPixels,
      pass2: flowV.score >= flexV.score,
      pass3: srcChars === 0 ? true : flowChars >= srcChars * 0.9,
    });
  }

  // ---- 输出 ----
  const pad = (s: string | number, n: number, left = false): string =>
    left ? String(s).padEnd(n) : String(s).padStart(n);
  console.log("");
  console.log(
    "站点".padEnd(28) +
      pad("flow容器", 9) +
      pad("flex差异", 9) +
      pad("flow差异", 9) +
      pad("flex分", 8) +
      pad("flow分", 8) +
      pad("原站字", 8) +
      pad("flow字", 8) +
      pad("文字%", 7) +
      "  判据",
  );
  console.log("-".repeat(110));

  let allPass = true;
  for (const r of rows) {
    const textPct = r.sourceChars === 0 ? 100 : Math.round((r.flowTextChars / r.sourceChars) * 100);
    const verdict = r.pass1 && r.pass2 && r.pass3 ? "PASS" : "FAIL";
    if (verdict === "FAIL") allPass = false;
    const flags = [r.pass1 ? "" : "①", r.pass2 ? "" : "②", r.pass3 ? "" : "③"].filter(Boolean).join("");
    console.log(
      r.job.replace(/^jobs\//, "").slice(0, 28).padEnd(28) +
        pad(r.flowContainers, 9) +
        pad(r.flexDiff, 9) +
        pad(r.flowDiff, 9) +
        pad(r.flexScore, 8) +
        pad(r.flowScore, 8) +
        pad(r.sourceChars, 8) +
        pad(r.flowTextChars, 8) +
        pad(`${textPct}%`, 7) +
        `  ${verdict}${flags ? " (不过:" + flags + ")" : ""}`,
    );
  }
  console.log("-".repeat(110));
  console.log(
    "判据：① flow 差异像素 ≤ flex ② flow 分 ≥ flex 分 ③ 产物文字 ≥ 原站 90%",
  );
  console.log(allPass ? "\n[GB PASS] 全部满足，该级可放开。" : "\n[GB FAIL] 有站点不满足，按 docs/23 §3.8 回退一级。");
  process.exit(allPass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
