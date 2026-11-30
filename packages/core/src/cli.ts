#!/usr/bin/env node
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { capture } from "./capture/capture";
import { transpile } from "./codegen/transpile";
import { CaptureResultSchema } from "./ir/schema";
import { verifyJob } from "./verify/verify";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function parseArgs(argv: string[]): { cmd?: string; rest: string[]; flags: Record<string, string> } {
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
  return { cmd: positional[0], rest: positional.slice(1), flags };
}

function parseViewport(input: string | undefined, fallback: { width: number; height: number }) {
  if (!input) return fallback;
  const m = /^(\d+)x(\d+)$/i.exec(input);
  if (!m || !m[1] || !m[2]) throw new Error(`视口格式错误：${input}（应为 1440x900）`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** 支持 `--job latest` 或直接给 jobs/xxx 路径 */
async function resolveJobDir(input: string | undefined, outRoot = "jobs"): Promise<string> {
  if (!input || input === "latest") {
    const entries = await readdir(outRoot, { withFileTypes: true }).catch(() => []);
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    const last = dirs[dirs.length - 1];
    if (!last) throw new Error(`产物目录 ${outRoot} 为空，先跑一次 capture`);
    return path.join(outRoot, last);
  }
  const asPath = input.replace(/\\/g, "/");
  const s = await stat(asPath).catch(() => null);
  if (s?.isDirectory()) return asPath;
  return path.join(outRoot, asPath);
}

const HELP = `
kage — 前端影分身之术 CLI

用法：
  kage capture <url> [选项]     采集页面 → jobs/<id>/capture.json + 截图 + 素材
  kage build [jobs/<id>|latest] 直译成 out/index.html（绝对定位）
  kage build-mobile [jobs/<id>|latest]  移动端直译成 out-mobile/
  kage all <url> [选项]         一条龙：采集 → 直译 → 像素比对

选项：
  --out <dir>        产物根目录（默认 jobs）
  --channel <name>   浏览器：chrome | msedge | 留空用内置 chromium
  --viewport <WxH>   首屏视口（默认 1440x900）
  --mobile <WxH>     移动端视口（默认 375x812）
  --settle <ms>      稳定等待（默认 700）
  --css <mode>       样式输出：file（index.html + css/style.css，默认）| inline
  --css-dir <name>   CSS 目录名（默认 css）
  --name <file>      输出文件名，如 aboutus.html（默认按路由：/ → index.html，/about → about.html）
  --no-verify        仅采集+直译，不做比对

示例：
  npm run kage -- all https://example.com
  npm run kage -- build latest
`;

async function summarizeCapture(dir: string): Promise<void> {
  const { readFile } = await import("node:fs/promises");
  const parsed = CaptureResultSchema.safeParse(
    JSON.parse(await readFile(path.join(dir, "capture.json"), "utf8")),
  );
  if (!parsed.success) {
    console.error("\n✖ 采集结果不符合 IR schema：");
    for (const issue of parsed.error.issues.slice(0, 6)) {
      console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
    }
    process.exitCode = 2;
    return;
  }
  const r = parsed.data;
  const ok = r.assets.filter((a) => a.status === "ok").length;
  const fail = r.assets.filter((a) => a.status === "fail").length;
  const skip = r.assets.filter((a) => a.status === "skipped").length;
  const jsonSize = (await stat(path.join(dir, "capture.json"))).size;
  const shots = await Promise.all(
    Object.values(r.shots).map(async (p) => ({ p, size: (await stat(path.join(dir, p))).size })),
  );
  const risks = r.risks.reduce<Record<string, number>>((acc, x) => {
    acc[x.kind] = (acc[x.kind] ?? 0) + 1;
    return acc;
  }, {});
  const riskText = Object.keys(risks).length
    ? Object.entries(risks).map(([k, v]) => `${k}×${v}`).join(" ")
    : "无";

  console.log(`
✔ ${r.meta.title || "(无标题)"}  ${r.meta.finalUrl}
  编码      ${r.meta.charset}    DPR ${r.meta.dpr}    页面 ${r.meta.scrollWidth}×${r.meta.scrollHeight}
  节点      ${r.stats.nodeCount}   (剪掉不可见 ${r.stats.hiddenCount})
  素材      ${r.assets.length}  成功 ${ok} / 失败 ${fail} / 跳过 ${skip}
  截图      ${shots.map((s) => `${path.basename(s.p)} ${formatBytes(s.size)}`).join("  ")}
  状态      HTTP ${r.meta.httpStatus ?? "?"}${(r.meta.httpStatus ?? 0) >= 400 ? "  ⚠ 这是错误页，分身没有意义" : ""}
  风险      ${riskText}
  耗时      total ${r.meta.timings.total ?? 0}ms
  产物      ${dir}   capture.json ${formatBytes(jsonSize)}`);
}

async function main(): Promise<void> {
  const { cmd, rest, flags } = parseArgs(process.argv.slice(2));

  if (!cmd || cmd === "help" || flags.help) {
    console.log(HELP);
    return;
  }

  if (cmd === "capture") {
    const url = rest[0];
    if (!url) throw new Error("缺少 URL。用法：kage capture <url>");
    const out = await capture({
      url: new URL(url).href,
      outRoot: flags.out,
      channel: flags.channel,
      viewport: parseViewport(flags.viewport, { width: 1440, height: 900 }),
      mobileViewport: parseViewport(flags.mobile, { width: 375, height: 812 }),
      settleMs: flags.settle ? Number(flags.settle) : undefined,
      onProgress: (msg) => console.log(`  · ${msg}`),
    });
    await summarizeCapture(out.dir);
    return;
  }

  if (cmd === "build-mobile") {
    const dir = await resolveJobDir(rest[0], flags.out);
    const res = await transpile(dir, {
      css: (flags.css as "inline" | "file") ?? "file",
      cssDir: flags["css-dir"],
      fileName: flags.name,
      snapshot: "capture-mobile.json",
      outSuffix: "-mobile",
    });
    const size = (await stat(res.htmlPath)).size;
    console.log(`
✔ 移动端直译  ${res.htmlPath}
  视口      375
  节点      ${res.renderedCount}
  体积      ${formatBytes(size)}`);
    return;
  }

  if (cmd === "build") {
    const dir = await resolveJobDir(rest[0], flags.out);
    const res = await transpile(dir, {
      css: (flags.css as "inline" | "file") ?? "file",
      cssDir: flags["css-dir"],
      fileName: flags.name,
    });
    const size = (await stat(res.htmlPath)).size;
    console.log(`
✔ 直译完成  ${res.htmlPath}
  路由      ${res.route} → ${res.fileName}
  节点      ${res.renderedCount} 个 div/img（伪元素也拍平）
  CSS       ${res.cssPath ? path.relative(dir, res.cssPath) + "（" + res.cssRuleCount + " 条规则）" : "内联"}
  素材引用  本地 ${res.localAssetRefs}  远程 ${res.remoteAssetRefs}
  体积      index.html ${formatBytes(size)}`);
    return;
  }

  if (cmd === "all") {
    const url = rest[0];
    if (!url) throw new Error("缺少 URL。用法：kage all <url>");
    const out = await capture({
      url: new URL(url).href,
      outRoot: flags.out,
      channel: flags.channel,
      viewport: parseViewport(flags.viewport, { width: 1440, height: 900 }),
      mobileViewport: parseViewport(flags.mobile, { width: 375, height: 812 }),
      settleMs: flags.settle ? Number(flags.settle) : undefined,
      onProgress: (msg) => console.log(`  · ${msg}`),
    });
    await summarizeCapture(out.dir);

    const res = await transpile(out.dir, {
      css: (flags.css as "inline" | "file") ?? "file",
      cssDir: flags["css-dir"],
      fileName: flags.name,
    });
    console.log(
      `\n✔ 直译 ${res.route} → ${res.fileName}（${res.renderedCount} 个元素，本地素材 ${res.localAssetRefs}）`,
    );

    if (flags["no-verify"]) return;

    console.log(`\n  · 渲染分身并比对…`);
    const v = await verifyJob(out.dir, flags.channel);
    const pass = v.score >= 75;
    console.log(`
${pass ? "✔" : "✖"} 还原度 ${v.score}   （差异像素 ${v.diffPixels} / ${v.totalPixels}，${(v.ratio * 100).toFixed(2)}%）
  原图      ${v.originalSize.width}×${v.originalSize.height}
  分身      ${v.renderSize.width}×${v.renderSize.height}
  对比      ${path.join(out.dir, "out", "diff.png")}
  Gate 1    要求 ≥75 —— ${pass ? "通过" : "未通过，按规划应回去补采集，不要往下写生成"}`);
    if (!pass) process.exitCode = 3;
    return;
  }

  console.error(`未知命令：${cmd}\n`);
  console.log(HELP);
  process.exitCode = 1;
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`\n✖ ${msg}`);
  process.exitCode = 1;
});
