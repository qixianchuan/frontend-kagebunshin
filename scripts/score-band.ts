import { globSync, existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 分数自比带宽（score-band）—— 从**已有产物**测回归容差，零额外采集成本。
 *
 * ## 依据（外部方法论 verification-gates §1.3.2）
 *
 * > **容差不许拍脑袋，它是自比带宽，且两侧各建一份。**
 * > 「样本数是判据的一部分：至少 3–4 次独立会话，**报告里写出每一次的值，而不只是最大值**。
 * >  2 次不构成带宽。」
 * > 「**先判可比，再入带宽**：每次自比会话都要带一份可比性指纹，
 * >  **指纹不同的会话直接丢弃重采，绝不平均进带宽** —— 那不是『稍微宽一点的噪声』，
 * >  是**另一个布局**。」
 *
 * ## 为什么本仓能零成本做到
 *
 * `jobs/` 下留着每次采集的 `capture.json` + `out/report.json`。
 * 按 URL 分组、按口径（`irVersion`）与状态指纹（`docHeight`）过滤，就能得到真实分布 ——
 * **不需要重跑任何采集**。
 *
 * ## 三道过滤（缺一道结论就是错的）
 *
 * | # | 过滤 | 为什么 |
 * |---|---|---|
 * | 1 | `irVersion === "0.2"` | 0.1 与 0.2 的产物**不可比**（R73 踩过：把两代数据混算，得出假的「双峰」）|
 * | 2 | 同站同路径 | 不同路由的分数不是同一个量 |
 * | 3 | **按 docHeight 分组，取最大组** | 文档高不同 = 另一个布局（§1.3.2 纪律 3）。people 实例：9318 vs 9453 是源站两个真实状态，混在一起算带宽会把「状态差」当成「噪声」 |
 *
 * ## 输出口径
 *
 * **报每一次的值**（纪律 1），并给出 `band`（该组内的极差）。
 * ⚠ `band` 只说明「同一状态内能抖多少」，**不是**「跨状态的允许差」——
 * 后者要用状态化基线处理（见 `docs/84`）。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

export interface Sample {
  job: string;
  score: number;
  docHeight: number;
  irVersion: string;
}

export interface SiteBand {
  key: string;
  /** 通过三道过滤的样本数 */
  n: number;
  /** 被剔除的样本数与原因分布 */
  dropped: Record<string, number>;
  /** 按文档高分组的分布：docHeight → 分数数组 */
  groups: Record<string, number[]>;
  /** 选定组（样本最多）的 docHeight */
  chosenDocHeight: number;
  /** 选定组内的**每一次**分数（纪律 1） */
  samples: number[];
  /** 选定组内的极差 = 带宽 */
  band: number;
  min: number;
  max: number;
}

/** 从 jobs/ 读全部样本 */
export function collectSamples(root = ROOT): Sample[] {
  const out: Sample[] = [];
  for (const capPath of globSync("jobs/*/capture.json", { cwd: root })) {
    const dir = path.dirname(capPath);
    const repPath = path.join(dir, "out", "report.json");
    if (!existsSync(path.join(root, repPath))) continue;
    try {
      const cap = JSON.parse(readFileSync(path.join(root, capPath), "utf8")) as {
        irVersion?: string;
        meta?: { url?: string; scrollHeight?: number };
      };
      const rep = JSON.parse(readFileSync(path.join(root, repPath), "utf8")) as { score?: number };
      const url = cap.meta?.url ?? "";
      const docHeight = cap.meta?.scrollHeight ?? 0;
      if (typeof rep.score !== "number" || !url) continue;
      out.push({
        job: path.basename(dir),
        score: rep.score,
        docHeight,
        irVersion: cap.irVersion ?? "",
        // key 用 host+path，避免 http/https 与 www 差异造成分组碎片
        ...{ key: siteKey(url) },
      } as Sample & { key: string });
    } catch {
      /* 坏文件跳过 */
    }
  }
  return out;
}

/** 站点键：host(去 www) + path */
export function siteKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    return `${host}${u.pathname || "/"}`;
  } catch {
    return rawUrl;
  }
}

/** 按站点聚合 + 三道过滤 */
export function measureScoreBands(root = ROOT, minGroupSize = 4): SiteBand[] {
  const all = collectSamples(root) as Array<Sample & { key: string }>;
  const byKey = new Map<string, Array<Sample & { key: string }>>();
  for (const s of all) {
    const arr = byKey.get(s.key) ?? [];
    arr.push(s);
    byKey.set(s.key, arr);
  }

  const bands: SiteBand[] = [];
  for (const [key, rows] of byKey) {
    const dropped: Record<string, number> = {};
    const drop = (why: string): void => {
      dropped[why] = (dropped[why] ?? 0) + 1;
    };

    // 过滤 1：口径
    const sameVersion = rows.filter((r) => {
      if (r.irVersion !== "0.2") {
        drop(`irVersion=${r.irVersion || "?"}`);
        return false;
      }
      return true;
    });

    // 过滤 3：按 docHeight 分组，取最大组（过滤 2 已由 key 完成）
    const groups = new Map<number, number[]>();
    for (const r of sameVersion) {
      const g = groups.get(r.docHeight) ?? [];
      g.push(r.score);
      groups.set(r.docHeight, g);
    }
    let chosen = 0;
    let best: number[] = [];
    for (const [h, scores] of groups) {
      if (scores.length > best.length) {
        if (best.length > 0) drop(`docHeight=${chosen}`);
        best = scores;
        chosen = h;
      } else {
        drop(`docHeight=${h}`);
      }
    }
    if (best.length === 0) continue;

    const min = Math.min(...best);
    const max = Math.max(...best);
    bands.push({
      key,
      n: best.length,
      dropped,
      groups: Object.fromEntries([...groups].map(([h, s]) => [String(h), s])),
      chosenDocHeight: chosen,
      samples: best,
      band: max - min,
      min,
      max,
    });
  }
  // 样本多的排前面
  bands.sort((a, b) => b.n - a.n);
  return bands;
}

/** 给人读的报告：逐样本列表（纪律 1）+ 分组 + 剔除统计 */
export function formatScoreBandReport(bands: SiteBand[]): string {
  const lines: string[] = [];
  for (const b of bands) {
    lines.push(`\n=== ${b.key} ===`);
    lines.push(`  有效样本 ${b.n} 个（同口径 + 同 docHeight=${b.chosenDocHeight}）`);
    // 纪律 1：报每一次的值，不是只报最大
    const rounded = b.samples.map((s) => s.toFixed(1));
    lines.push(`  逐次分数：${rounded.join(" ")}`);
    lines.push(`  min=${b.min.toFixed(1)} max=${b.max.toFixed(1)} **带宽=${b.band.toFixed(1)}**`);
    const groupKeys = Object.keys(b.groups);
    if (groupKeys.length > 1) {
      lines.push(`  ⚠ 存在多个文档高状态（说明源站有多个合法布局）：`);
      for (const h of groupKeys) {
        const arr = b.groups[h]!;
        const tag = Number(h) === b.chosenDocHeight ? " ← 已选（样本最多）" : "";
        lines.push(`     docHeight=${h}: n=${arr.length}, ${Math.min(...arr).toFixed(1)}~${Math.max(...arr).toFixed(1)}${tag}`);
      }
    }
    const droppedKeys = Object.keys(b.dropped);
    if (droppedKeys.length > 0) {
      lines.push(`  剔除：${droppedKeys.map((k) => `${k}×${b.dropped[k]}`).join(" · ")}`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- CLI
if (process.argv[1] && process.argv[1].endsWith("score-band.ts")) {
  const bands = measureScoreBands();
  console.log("分数自比带宽（数据来自 jobs/ 历史产物，零额外采集）");
  console.log(formatScoreBandReport(bands));

  // 与 fixtures 里的 tolerance 对照
  const fixtures = JSON.parse(readFileSync(path.join(ROOT, "fixtures/regression.json"), "utf8")) as {
    sites: Array<{ id: string; url: string; tolerance: number; baseline: number }>;
  };
  console.log("\n=== 与 fixtures 的 tolerance 对照 ===");
  console.log("站点           实测带宽  tolerance  判定");
  for (const s of fixtures.sites) {
    const b = bands.find((x) => x.key === siteKey(s.url));
    if (!b) {
      console.log(`${s.id.padEnd(14)} —         ${s.tolerance}        无样本`);
      continue;
    }
    const tooTight = b.band > s.tolerance;
    console.log(
      `${s.id.padEnd(14)} ${b.band.toFixed(1).padEnd(9)} ${String(s.tolerance).padEnd(10)} ${
        tooTight ? `⚠ 容差 < 带宽（会误报）` : `✔ 余量 ${(s.tolerance - b.band).toFixed(1)}`
      }`,
    );
  }
}