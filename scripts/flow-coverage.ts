#!/usr/bin/env node
/**
 * flow 覆盖率量尺（R19 的 GA 闸门，docs/23 §3.5 T1 产出物）。
 *
 * ## 它回答什么问题
 *
 * 方案 D（流式容器）的核心赌注是「同引擎 + 同字体 + 同宽度 + 同排版参数 ⇒ 断行与原站一致」。
 * 但这个赌注能不能开始赌，取决于**采集端到底采全了没有**：
 * 如果混排容器只采到一半，后面生成端再准也没用（GA 闸门：覆盖率 ≥80% 才开工）。
 *
 * 「覆盖率」的定义（docs/23 §3.8 GA）：完整采到 runs+lines 的混排段落占比 ≥80%。
 *
 * ## 用法
 *
 *   npx tsx scripts/flow-coverage.ts jobs/<id> [jobs/<id2> ...]
 *   npx tsx scripts/flow-coverage.ts --latest      # 自动取最近 6 个站点的 job
 *
 * ## 输出
 *
 * 每个 job 一行：混排容器数 / 完整率 / 行盒数 / capture.json 体积；末尾汇总判定 GA。
 */

import { readFileSync, statSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";

interface Node {
  id: string;
  tag: string;
  flow?: {
    runs: Array<{ k: "t"; s: string } | { k: "n"; id: string }>;
    lines?: number[][][];
  };
}

interface Capture {
  irVersion: string;
  meta: { url: string; finalUrl: string };
  nodes: Node[];
}

interface Stat {
  job: string;
  url: string;
  irVersion: string;
  flowContainers: number;
  /** 文本段总数（k:'t'） */
  textRuns: number;
  /** 有行盒的文本段数 */
  textRunsWithLines: number;
  /** 完整（每个 k:'t' 段都有非空行盒）的容器数 */
  completeContainers: number;
  totalLines: number;
  captureBytes: number;
  /** 该站是否存在混排容器。false = 这个站点本来就没有混排内容（0/0 无意义） */
  applicable: boolean;
}

function analyze(job: string): Stat {
  const capPath = path.join(job, "capture.json");
  const cap = JSON.parse(readFileSync(capPath, "utf8")) as Capture;
  const flows = cap.nodes.filter((n) => n.flow);
  let textRuns = 0;
  let textRunsWithLines = 0;
  let completeContainers = 0;
  let totalLines = 0;

  for (const n of flows) {
    const lines = n.flow!.lines ?? [];
    // 只统计「有实际内容的文本段」（非纯空白）——纯空白/单标点段不产生行盒是
    // Range 的固有行为，不该算作采集不完整（实测 apple 页脚：一个「，」段
    // getClientRects 返回 0，把一个 100% 正确的容器拉成 0%）。
    let meaningful = 0;
    let meaningfulWithLines = 0;
    // ⚠️ lines 的下标是「第几个 k:'t' 段」，不是 runs 下标。
    // 实测踩过：n514 有 3 个 runs（t/n/t）但 lines 只有 2 项，
    // 用 runs 下标去取 lines[2] 会越界，把所有「第 3 段以后」全判成无行盒。
    let tIndex = -1;
    for (let i = 0; i < n.flow!.runs.length; i++) {
      const r = n.flow!.runs[i]!;
      if (r.k !== "t") continue;
      tIndex++;
      if (r.s.replace(/\s+/g, "") === "") continue; // 纯空白段不计
      meaningful++;
      const box = lines[tIndex];
      if (Array.isArray(box) && box.length > 0) {
        meaningfulWithLines++;
        totalLines += box.length;
      }
    }
    textRuns += meaningful;
    textRunsWithLines += meaningfulWithLines;
    if (meaningful > 0 && meaningfulWithLines >= meaningful) completeContainers++;
  }

  return {
    job,
    url: cap.meta.finalUrl || cap.meta.url,
    irVersion: cap.irVersion,
    flowContainers: flows.length,
    textRuns,
    textRunsWithLines,
    completeContainers,
    totalLines,
    captureBytes: statSync(capPath).size,
    applicable: flows.length > 0,
  };
}

/** 取最近的有 capture.json 的 6 个不同站点 job */
function latestJobs(): string[] {
  const jobsRoot = "jobs";
  if (!existsSync(jobsRoot)) return [];
  const dirs = readdirSync(jobsRoot)
    .map((d) => path.join(jobsRoot, d))
    .filter((d) => existsSync(path.join(d, "capture.json")))
    .sort()
    .reverse();
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const d of dirs) {
    try {
      const cap = JSON.parse(readFileSync(path.join(d, "capture.json"), "utf8")) as Capture;
      const host = new URL(cap.meta.finalUrl || cap.meta.url).host;
      const key = host + new URL(cap.meta.finalUrl || cap.meta.url).pathname;
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(d);
      if (picked.length >= 6) break;
    } catch {
      /* 跳过坏文件 */
    }
  }
  return picked;
}

const args = process.argv.slice(2);
const targets = args.length === 0 || args[0] === "--latest" ? latestJobs() : args;
if (targets.length === 0) {
  console.error("用法：npx tsx scripts/flow-coverage.ts <jobDir...> | --latest");
  process.exit(2);
}

const stats: Stat[] = [];
for (const t of targets) {
  try {
    stats.push(analyze(t));
  } catch (e) {
    console.error(`[跳过] ${t}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---- 输出表 ----
const pad = (s: string | number, n: number, left = false): string => {
  const str = String(s);
  return left ? str.padEnd(n) : str.padStart(n);
};
const kb = (b: number): string => `${(b / 1024).toFixed(0)}KB`;

console.log("");
console.log(
  "站点".padEnd(16) +
    pad("flow容器", 9) +
    pad("文本段", 8) +
    pad("有行盒", 8) +
    pad("完整容器", 9) +
    pad("行盒数", 8) +
    pad("覆盖率", 8) +
    pad("体积", 8),
);
console.log("-".repeat(78));

let aggContainers = 0;
let aggComplete = 0;
let aggTextRuns = 0;
let aggTextWithLines = 0;

for (const s of stats) {
  // 0 个 flow 容器的站点 = 本来就没有混排内容，覆盖率是「不适用」而不是 100%。
  // 这是第四次踩「分母口径」坑（前三次见 docs/19 §6.2/6.4、docs/22）：
  // 把 0/0 算成满分会让「5 个站根本没有混排」伪装成「5 个站都完美覆盖」。
  const cov = s.applicable ? s.completeContainers / s.flowContainers : NaN;
  const host = (() => {
    try {
      return new URL(s.url).host.replace(/^www\./, "");
    } catch {
      return s.job;
    }
  })();
  console.log(
    host.slice(0, 16).padEnd(16) +
      pad(s.flowContainers, 9) +
      pad(s.textRuns, 8) +
      pad(s.textRunsWithLines, 8) +
      pad(s.completeContainers, 9) +
      pad(s.totalLines, 8) +
      pad(s.applicable ? `${(cov * 100).toFixed(0)}%` : "N/A", 8) +
      pad(kb(s.captureBytes), 8),
  );
  if (s.applicable) {
    aggContainers += s.flowContainers;
    aggComplete += s.completeContainers;
    aggTextRuns += s.textRuns;
    aggTextWithLines += s.textRunsWithLines;
  }
}

console.log("-".repeat(78));
const overallCov = aggContainers > 0 ? aggComplete / aggContainers : 0;
const runCov = aggTextRuns > 0 ? aggTextWithLines / aggTextRuns : 0;
const applicableCount = stats.filter((s) => s.applicable).length;
console.log(
  `汇总：${stats.length} 站中 ${applicableCount} 站有混排内容（其余 ${stats.length - applicableCount} 站 N/A，不计入分母）· ` +
    `flow 容器 ${aggContainers} · 完整 ${aggComplete} · ` +
    `容器覆盖率 ${(overallCov * 100).toFixed(1)}% · 文本段行盒覆盖率 ${(runCov * 100).toFixed(1)}%`,
);

// ---- GA 判定 ----
console.log("");
if (applicableCount === 0) {
  console.log(`[GA FAIL] 没有任何站点存在混排内容——数据不足以判断方案 D 的可行性。`);
  process.exit(1);
}
if (overallCov >= 0.8) {
  console.log(`[GA PASS] 容器覆盖率 ${(overallCov * 100).toFixed(1)}% ≥ 80%，可以开工 T2/T3。`);
  process.exit(0);
} else {
  console.log(
    `[GA FAIL] 容器覆盖率 ${(overallCov * 100).toFixed(1)}% < 80%。` +
      `按 docs/23 §3.8：停，先查 Range 在复杂容器下的盲区，不改算法。`,
  );
  process.exit(1);
}
