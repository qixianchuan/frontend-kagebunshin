import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { capture } from "../packages/core/src/capture/capture";
import { transpile } from "../packages/core/src/codegen/transpile";
import { verifyJob } from "../packages/core/src/verify/verify";

/**
 * E2E 回归：对 fixtures/regression.json 里的每个站点跑
 * capture → transpile → verify → 产物健康检查，输出一张表。
 *
 * 用法：
 *   node --experimental-strip-types scripts/e2e.ts            # 全量
 *   node --experimental-strip-types scripts/e2e.ts apple      # 只跑某个 id
 */

interface Site {
  id: string;
  url: string;
  type: string;
  expect?: string;
  baseline?: number;
  tolerance?: number;
}

interface Row {
  id: string;
  url: string;
  score: number | null;
  baseline: number | null;
  delta: number | null;
  nodes: number;
  assets: number;
  assetFail: number;
  ms: number;
  fileName: string;
  nameOk: boolean;
  healthErrors: number;
  brokenImgs: number;
  cssMissing: number;
  status: "PASS" | "WARN" | "FAIL" | "ERROR";
  note: string;
}

const only = process.argv[2];
const config = JSON.parse(readFileSync("fixtures/regression.json", "utf8")) as { sites: Site[] };
const sites = only ? config.sites.filter((s) => s.id === only) : config.sites;

/** 检查产物内部引用是否全部存在（HTML 与 CSS 分别按各自基准目录解析） */
function checkRefs(outDir: string, entry: string): { missing: string[] } {
  const missing: string[] = [];
  const html = readFileSync(path.join(outDir, entry), "utf8");

  // entry 可能带子目录（zh-CN/index.html），html 内的相对引用相对它所在目录解析
  const baseDir = path.dirname(path.join(outDir, entry));
  const htmlRefs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
  for (const ref of htmlRefs) {
    if (/^(https?:|data:|#|mailto:)/.test(ref)) continue;
    if (!existsSync(path.join(baseDir, ref))) missing.push(`html:${ref}`);
  }

  const cssPath = path.join(outDir, "css", "style.css");
  if (existsSync(cssPath)) {
    const css = readFileSync(cssPath, "utf8");
    const cssRefs = [...css.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!);
    for (const ref of cssRefs) {
      if (/^(https?:|data:)/.test(ref)) continue;
      // css 在 out/css/ 里，相对它自身解析
      if (!existsSync(path.join(outDir, "css", ref))) missing.push(`css:${ref}`);
    }
  }
  return { missing };
}

const rows: Row[] = [];

for (const site of sites) {
  const t0 = Date.now();
  const row: Row = {
    id: site.id,
    url: site.url,
    score: null,
    baseline: site.baseline ?? null,
    delta: null,
    nodes: 0,
    assets: 0,
    assetFail: 0,
    ms: 0,
    fileName: "",
    nameOk: true,
    healthErrors: 0,
    brokenImgs: 0,
    cssMissing: 0,
    status: "ERROR",
    note: "",
  };

  try {
    console.log(`\n=== ${site.id}  ${site.url}`);
    const cap = await capture({
      url: site.url,
      onProgress: (m) => console.log(`  · ${m}`),
    });

    const out = await transpile(cap.dir);
    row.nodes = cap.result.stats.nodeCount;
    row.assets = cap.result.assets.length;
    row.assetFail = cap.result.assets.filter((a) => a.status === "fail").length;
    row.fileName = out.fileName;
    row.nameOk = !site.expect || out.fileName === site.expect;

    const v = await verifyJob(cap.dir, "chrome");
    row.score = v.score;
    if (row.baseline !== null) row.delta = Math.round((v.score - row.baseline) * 10) / 10;

    const { missing } = checkRefs(path.join(cap.dir, "out"), out.fileName);
    row.cssMissing = missing.length;

    // 判定
    const tol = site.tolerance ?? 5;
    if (row.delta !== null && Math.abs(row.delta) > tol) {
      row.status = "WARN";
      row.note = `偏离基线 ${row.delta > 0 ? "+" : ""}${row.delta}，超过容差 ${tol}`;
    } else if (!row.nameOk) {
      row.status = "FAIL";
      row.note = `命名不符：期望 ${site.expect}，实际 ${row.fileName}`;
    } else if (missing.length > 0) {
      row.status = "FAIL";
      row.note = `引用缺失 ${missing.length}：${missing.slice(0, 3).join(", ")}`;
    } else if (v.score < 75) {
      row.status = "FAIL";
      row.note = `低于 Gate 1（75）`;
    } else {
      row.status = "PASS";
      row.note = "";
    }
    row.ms = Date.now() - t0;
  } catch (err) {
    row.note = (err instanceof Error ? err.message : String(err)).slice(0, 160);
    row.ms = Date.now() - t0;
    row.status = "ERROR";
  }

  rows.push(row);
  console.log(`  → ${row.status}  分数 ${row.score ?? "-"}  文件 ${row.fileName || "-"}  ${row.ms}ms  ${row.note}`);
}

// 输出表格
const pad = (s: string | number, n: number) => String(s).padEnd(n);
console.log(`\n${"=".repeat(118)}`);
console.log(
  pad("站点", 15) + pad("分数", 7) + pad("基线", 7) + pad("Δ", 7) + pad("节点", 7) +
  pad("素材", 6) + pad("失败", 6) + pad("耗时", 9) + pad("文件", 20) + pad("状态", 7) + "备注",
);
console.log("-".repeat(118));
for (const r of rows) {
  console.log(
    pad(r.id, 15) +
      pad(r.score ?? "-", 7) +
      pad(r.baseline ?? "-", 7) +
      pad(r.delta === null ? "-" : (r.delta > 0 ? "+" : "") + r.delta, 7) +
      pad(r.nodes, 7) +
      pad(r.assets, 6) +
      pad(r.assetFail, 6) +
      pad(`${r.ms}ms`, 9) +
      pad(r.fileName || "-", 20) +
      pad(r.status, 7) +
      r.note,
  );
}
console.log("=".repeat(118));

const summary = {
  total: rows.length,
  pass: rows.filter((r) => r.status === "PASS").length,
  warn: rows.filter((r) => r.status === "WARN").length,
  fail: rows.filter((r) => r.status === "FAIL").length,
  error: rows.filter((r) => r.status === "ERROR").length,
  avgScore:
    Math.round(
      (rows.filter((r) => r.score !== null).reduce((a, r) => a + (r.score ?? 0), 0) /
        Math.max(1, rows.filter((r) => r.score !== null).length)) * 10,
    ) / 10,
};

console.log(
  `\n汇总：${summary.total} 站 · PASS ${summary.pass} / WARN ${summary.warn} / FAIL ${summary.fail} / ERROR ${summary.error}  平均分 ${summary.avgScore}`,
);

// 落盘一份结果，方便对比
await mkdir("fixtures/results", { recursive: true });
const stamp = new Date().toISOString().replace(/[-:T.]/g, "").slice(0, 14);
await writeFile(
  path.join("fixtures", "results", `${stamp}.json`),
  JSON.stringify({ stamp, summary, rows }, null, 2),
  "utf8",
);

if (summary.fail > 0 || summary.error > 0) process.exitCode = 1;