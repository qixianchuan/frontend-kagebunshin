#!/usr/bin/env node
import { stat } from "node:fs/promises";
import path from "node:path";
import { capture } from "./capture/capture";
import { CaptureResultSchema } from "./ir/schema";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function parseArgs(argv: string[]): { cmd?: string; url?: string; flags: Record<string, string> } {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a) continue;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd: positional[0], url: positional[1], flags };
}

function parseViewport(input: string | undefined, fallback: { width: number; height: number }) {
  if (!input) return fallback;
  const m = /^(\d+)x(\d+)$/i.exec(input);
  if (!m || !m[1] || !m[2]) throw new Error(`视口格式错误：${input}（应为 1440x900）`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

const HELP = `
kage — 前端影分身之术 CLI

用法：
  kage capture <url> [选项]

选项：
  --out <dir>        产物根目录（默认 jobs）
  --channel <name>   浏览器：chrome | msedge | 留空用内置 chromium
  --viewport <WxH>   首屏视口（默认 1440x900）
  --mobile <WxH>     移动端视口（默认 375x812）
  --settle <ms>      稳定等待（默认 700）

示例：
  npm run kage -- capture https://example.com
`;

async function main(): Promise<void> {
  const { cmd, url, flags } = parseArgs(process.argv.slice(2));

  if (!cmd || cmd === "help" || flags.help) {
    console.log(HELP);
    return;
  }

  if (cmd !== "capture") {
    console.error(`未知命令：${cmd}\n`);
    console.log(HELP);
    process.exitCode = 1;
    return;
  }

  if (!url) {
    console.error("缺少 URL。用法：kage capture <url>\n");
    process.exitCode = 1;
    return;
  }

  let target: URL;
  try {
    target = new URL(url);
  } catch {
    console.error(`URL 不合法：${url}（需要带协议，如 https://example.com）`);
    process.exitCode = 1;
    return;
  }

  const out = await capture({
    url: target.href,
    outRoot: flags.out,
    channel: flags.channel,
    viewport: parseViewport(flags.viewport, { width: 1440, height: 900 }),
    mobileViewport: parseViewport(flags.mobile, { width: 375, height: 812 }),
    settleMs: flags.settle ? Number(flags.settle) : undefined,
    onProgress: (msg) => console.log(`  · ${msg}`),
  });

  // 用 schema 回校一次：脚本改字段忘了改 schema，会在这里当场暴露，而不是等到下游
  const validated = CaptureResultSchema.safeParse(out.result);
  if (!validated.success) {
    console.error("\n✖ 采集结果不符合 IR schema：");
    for (const issue of validated.error.issues.slice(0, 10)) {
      console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
    }
    process.exitCode = 2;
    return;
  }

  const r = out.result;
  const okAssets = r.assets.filter((a) => a.status === "ok").length;
  const failAssets = r.assets.filter((a) => a.status === "fail").length;
  const skipAssets = r.assets.filter((a) => a.status === "skipped").length;
  const captureJson = path.join(out.dir, "capture.json");
  const jsonSize = (await stat(captureJson)).size;
  const shotSizes = await Promise.all(
    Object.values(r.shots).map(async (p) => ({ p, size: (await stat(path.join(out.dir, p))).size })),
  );

  const riskCount = r.risks.reduce<Record<string, number>>((acc, x) => {
    acc[x.kind] = (acc[x.kind] ?? 0) + 1;
    return acc;
  }, {});
  const riskText = Object.keys(riskCount).length
    ? Object.entries(riskCount).map(([k, v]) => `${k}×${v}`).join(" ")
    : "无";

  console.log(`
✔ ${r.meta.title || "(无标题)"}  ${r.meta.finalUrl}
  编码      ${r.meta.charset}    DPR ${r.meta.dpr}    页面高 ${r.meta.scrollHeight}px
  节点      ${r.stats.nodeCount}   (剪掉不可见 ${r.stats.hiddenCount})
  素材      ${r.assets.length}  成功 ${okAssets} / 失败 ${failAssets} / 跳过 ${skipAssets}
  截图      ${shotSizes.map((s) => `${path.basename(s.p)} ${formatBytes(s.size)}`).join("  ")}
  风险      ${riskText}
  耗时      goto ${r.meta.timings.goto ?? 0}ms  settle ${r.meta.timings.settle ?? 0}ms  extract ${r.meta.timings.extract ?? 0}ms  total ${r.meta.timings.total ?? 0}ms
  产物      ${out.dir}
            capture.json ${formatBytes(jsonSize)}
`);
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`\n✖ 采集失败：${msg}`);
  process.exitCode = 1;
});
