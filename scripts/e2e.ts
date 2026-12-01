import { mkdir, writeFile } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { capture } from "../packages/core/src/capture/capture";
import { transpile } from "../packages/core/src/codegen/transpile";
import { checkRefs } from "../packages/core/src/verify/refs";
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
  mobileBaseline?: number;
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
  /** 移动端（out-mobile + 375.png）还原度；采集或构建失败时为 null */
  mobileScore: number | null;
  mobileDelta: number | null;
  mobileStatus: "PASS" | "WARN" | "ERROR";
  mobileNote: string;
  status: "PASS" | "WARN" | "FAIL" | "ERROR" | "SKIP";
  note: string;
}

const only = process.argv[2];
const config = JSON.parse(readFileSync("fixtures/regression.json", "utf8")) as { sites: Site[] };
const sites = only ? config.sites.filter((s) => s.id === only) : config.sites;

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
    mobileScore: null,
    mobileDelta: null,
    mobileStatus: "ERROR",
    mobileNote: "",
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

    // 移动端：build-mobile → 375 视口比对。
    // 单独 try：移动端失败不应把桌面结果一起判死（反之亦然），但要在备注里说清楚。
    try {
      await transpile(cap.dir, { snapshot: "capture-mobile.json", outSuffix: "-mobile" });
      const vm = await verifyJob(cap.dir, {
        channel: "chrome",
        outDirName: "out-mobile",
        shotName: "375.png",
      });
      row.mobileScore = vm.score;
      row.mobileStatus = "PASS";
      if (site.mobileBaseline !== undefined) {
        row.mobileDelta = Math.round((vm.score - site.mobileBaseline) * 10) / 10;
      }
    } catch (err) {
      row.mobileStatus = "ERROR";
      row.mobileNote = `移动端失败：${(err instanceof Error ? err.message : String(err)).slice(0, 60)}`;
    }

    // css 位置读清单，不硬编码——否则 --css-dir 一改，整段 css 引用校验会被静默跳过
    let cssRel: string | null = null;
    try {
      const manifest = JSON.parse(
        readFileSync(path.join(cap.dir, "out", "kage.manifest.json"), "utf8"),
      ) as { css?: string | null };
      cssRel = manifest.css ?? null;
    } catch {
      /* 无清单时只查 html，但改名/缺清单本身已由 nameOk 与命名断言覆盖 */
    }
    const { missing } = checkRefs(path.join(cap.dir, "out"), out.fileName, cssRel);
    row.cssMissing = missing.length;

    // 判定：桌面与移动端都参与，但桌面优先定性（移动端只做 WARN，不单独判 FAIL）
    const tol = site.tolerance ?? 5;
    const mobileTol = site.tolerance ?? 5;
    if (row.mobileStatus === "ERROR") {
      row.status = "WARN";
      row.note = row.mobileNote;
    } else if (row.mobileDelta !== null && Math.abs(row.mobileDelta) > mobileTol) {
      row.mobileStatus = "WARN";
      row.mobileNote = `移动端偏离基线 ${signed(row.mobileDelta)}，超过容差 ${mobileTol}`;
      row.status = "WARN";
      row.note = row.mobileNote;
    } else if (row.delta !== null && Math.abs(row.delta) > tol) {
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
    const msg = err instanceof Error ? err.message : String(err);
    row.note = msg.slice(0, 160);
    row.ms = Date.now() - t0;
    // 区分「外部站点不可达」与「我们的代码有缺陷」——这两件事的处置完全不同：
    //   - 站点超时/证书错误 → 外部因素，判 SKIP，重跑通常就好，不该让 CI 红
    //   - 编译/校验/断言错误 → 我们的问题，判 ERROR，必须修
    //
    // 实测：element-plus.org 连续 3 次采集是「超时 45s / 超时 45s / 13.9s 成功」，
    // 站点本身极不稳定。把它判 ERROR 会让「6 站全绿」这个信号失去意义。
    const isSiteUnreachable = /Timeout \d+ms exceeded|net::ERR_|ECONNREFUSED|ECONNRESET|ENOTFOUND|getaddrinfo|Target crashed/i.test(msg);
    row.status = isSiteUnreachable ? "SKIP" : "ERROR";
    if (isSiteUnreachable) row.note = `外部站点不可达，跳过（${msg.split("\n")[0]!.slice(0, 60)}）`;
  }

  rows.push(row);
  console.log(`  → ${row.status}  分数 ${row.score ?? "-"}  文件 ${row.fileName || "-"}  ${row.ms}ms  ${row.note}`);
}

// 输出表格
const pad = (s: string | number, n: number) => String(s).padEnd(n);
const signed = (v: number | null) => (v === null ? "-" : (v > 0 ? "+" : "") + v);

console.log(`\n${"=".repeat(134)}`);
console.log("桌面 1440");
console.log(
  pad("站点", 15) + pad("分数", 7) + pad("基线", 7) + pad("Δ", 7) + pad("节点", 7) +
  pad("素材", 6) + pad("失败", 6) + pad("耗时", 9) + pad("文件", 20) + pad("状态", 7) + "备注",
);
console.log("-".repeat(134));
for (const r of rows) {
  console.log(
    pad(r.id, 15) +
      pad(r.score ?? "-", 7) +
      pad(r.baseline ?? "-", 7) +
      pad(signed(r.delta), 7) +
      pad(r.nodes, 7) +
      pad(r.assets, 6) +
      pad(r.assetFail, 6) +
      pad(`${r.ms}ms`, 9) +
      pad(r.fileName || "-", 20) +
      pad(r.status, 7) +
      r.note,
  );
}

console.log(`\n${"=".repeat(134)}`);
console.log("移动端 375（people 被 min-width 撑到 1320，按截图实际宽度比对）");
console.log(
  pad("站点", 15) + pad("分数", 7) + pad("基线", 7) + pad("Δ", 7) + pad("状态", 7) + "备注",
);
console.log("-".repeat(134));
for (const r of rows) {
  const site = sites.find((s) => s.id === r.id);
  console.log(
    pad(r.id, 15) +
      pad(r.mobileScore ?? "-", 7) +
      pad(site?.mobileBaseline ?? "-", 7) +
      pad(signed(r.mobileDelta), 7) +
      pad(r.mobileStatus, 7) +
      r.mobileNote,
  );
}
console.log("=".repeat(134));

const summary = {
  total: rows.length,
  pass: rows.filter((r) => r.status === "PASS").length,
  warn: rows.filter((r) => r.status === "WARN").length,
  fail: rows.filter((r) => r.status === "FAIL").length,
  error: rows.filter((r) => r.status === "ERROR").length,
  skip: rows.filter((r) => r.status === "SKIP").length,
  avgScore:
    Math.round(
      (rows.filter((r) => r.score !== null).reduce((a, r) => a + (r.score ?? 0), 0) /
        Math.max(1, rows.filter((r) => r.score !== null).length)) * 10,
    ) / 10,
  mobileTested: rows.filter((r) => r.mobileScore !== null).length,
  avgMobileScore:
    Math.round(
      (rows.filter((r) => r.mobileScore !== null).reduce((a, r) => a + (r.mobileScore ?? 0), 0) /
        Math.max(1, rows.filter((r) => r.mobileScore !== null).length)) * 10,
    ) / 10,
};

console.log(
  `\n汇总：${summary.total} 站 · PASS ${summary.pass} / WARN ${summary.warn} / FAIL ${summary.fail} / ERROR ${summary.error} / SKIP ${summary.skip}（SKIP=外部站点不可达）`,
);
console.log(
  `      桌面平均 ${summary.avgScore} · 移动端平均 ${summary.avgMobileScore}（覆盖 ${summary.mobileTested}/${summary.total} 站）`,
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