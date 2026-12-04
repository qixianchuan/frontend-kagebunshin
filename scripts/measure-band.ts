import { mkdtemp, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import { PNG } from "pngjs";
import { capture } from "../packages/core/src/capture/capture";
import { runBuild } from "../packages/core/src/pipeline";
import { serve } from "../packages/core/src/capture/serve";
import { measureBand, combineBands, formatBandReport, type ImageSample, type BandResult } from "../packages/core/src/verify/bandwidth";
import { autoScrollFully } from "../packages/core/src/util/scroll";

/**
 * ⛔ 与 capture 完全相同的冻结样式（R69 教训）。
 * 第一版没注入它、也没 autoScroll，结果参照侧量出 36% 的「带宽」——
 * 那是**我的尺子不一致**造成的假带宽：参照侧截到的是「滚到一半、懒加载进度每次不同」的页面，
 * 而被测侧是静态 HTML 所以稳定 0%。量出来的不是源站噪声，是仪器缺陷。
 * 纪律 3「先判可比」管不了这个 —— 它要求**仪器本身先一致**。
 */
const NO_ANIM_CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}`;

/**
 * 自比带宽实测（R69，verification-gates §1.3.2）。
 *
 * ⭐ 用法：`npx tsx scripts/measure-band.ts <url> [会话次数=4]`
 *
 * ## 做什么
 *
 * 对同一个 URL：
 * - **参照侧**（源站）：采 N 次，各截一张图 → 两两比对 → 带宽
 * - **被测侧**（本仓产物）：采 1 次拿产物，再渲染 N 次 → 两两比对 → 带宽
 *
 * 按纪律 5：**A/B 交错跑**（参照→被测→参照→被测…），不是先跑完一侧。
 * 目的：把「哪一侧更幸运」与「哪一侧跑得早」分开 —— 后者若混进来，
 *       量到的是机器负载，不是两侧差异。
 *
 * 按纪律 3：每次会话带可比性指纹（文档高度 + 图片数 + 字体状态），
 *           指纹不同的样本剔除，绝不平均进带宽。
 */

interface SessionShot {
  png: Buffer;
  fingerprint: string;
  docHeight: number;
}

const SHOT_TIMEOUT = 60_000;

async function measureFingerprint(page: import("playwright-core").Page): Promise<{ fp: string; docHeight: number }> {
  const info = await page.evaluate(`(() => {
    const imgs = Array.from(document.images);
    const ready = imgs.filter((i) => i.complete && i.naturalWidth > 0).length;
    return {
      docHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
      imgTotal: imgs.length,
      imgReady: ready,
      fonts: document.fonts ? document.fonts.status : "unknown",
    };
  })()`);
  const i = info as { docHeight: number; imgTotal: number; imgReady: number; fonts: string };
  return { fp: `h${i.docHeight}|img${i.imgReady}/${i.imgTotal}|fonts:${i.fonts}`, docHeight: i.docHeight };
}

async function shootUrl(browser: Browser, url: string, width = 1440): Promise<SessionShot> {
  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
    deviceScaleFactor: 1,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    colorScheme: "light",
  });
  const page = await ctx.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
    // ① 冻结动画/过渡（与 capture 同一份样式）
    await page.addStyleTag({ content: NO_ANIM_CSS }).catch(() => {});
    // ② 等字体
    await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => {});
    // ③ 滚到底触发懒加载（与 capture 同一条 autoScroll）—— 漏了这一步就是两把尺子
    await autoScrollFully(page).catch(() => {});
    // ④ 等图片解码 + 固定 settle（与 capture 的 settleMs 默认一致）
    await page.evaluate("Promise.all(Array.from(document.images).map(i=>i.decode().catch(()=>{})))").catch(() => {});
    await page.waitForTimeout(700);
    const { fp, docHeight } = await measureFingerprint(page);
    const png = await page.screenshot({ fullPage: true, animations: "disabled", timeout: SHOT_TIMEOUT });
    return { png: Buffer.from(png), fingerprint: fp, docHeight };
  } finally {
    await ctx.close().catch(() => {});
  }
}

async function main(): Promise<void> {
  const url = process.argv[2];
  const n = Number(process.argv[3] ?? 4);
  if (!url) {
    console.error("用法：npx tsx scripts/measure-band.ts <url> [次数≥4]");
    process.exit(2);
  }
  if (n < 4) {
    // ⛔ 纪律 1：2 次不构成带宽
    console.error(`⛔ 次数必须 ≥4（§1.3.2 纪律 1：2 次不构成带宽），收到 ${n}`);
    process.exit(2);
  }

  const browser = await chromium.launch({ headless: true, channel: "chrome", args: ["--disable-dev-shm-usage"] });
  const work = await mkdtemp(path.join(os.tmpdir(), "kage-band-"));

  try {
    // ── 先采一次，拿到本仓产物（后续被测侧渲染 N 次）────────────────
    console.error(`\n[1/3] 采集一次，构建产物…`);
    const cap = await capture({ url, outRoot: work });
    await runBuild({ jobDir: cap.dir });

    // 伺服产物（file:// 有 CORS 问题，ES module 必须走 HTTP）
    const h = await serve(path.join(cap.dir, "out"), { port: 0, entry: "index.html" });
    const outUrl = h.url;

    // ── 纪律 5：A/B 交错跑 ─────────────────────────────────────────
    const refShots: SessionShot[] = [];
    const outShots: SessionShot[] = [];
    console.error(`[2/3] A/B 交错采 ${n} 轮（参照=源站 / 被测=本仓产物）…`);
    for (let i = 0; i < n; i++) {
      const a = await shootUrl(browser, url);
      refShots.push(a);
      const b = await shootUrl(browser, outUrl);
      outShots.push(b);
      console.error(`  第 ${i + 1}/${n} 轮：源站指纹 ${a.fingerprint} · 产物指纹 ${b.fingerprint}`);
    }
    await h.close();

    // ── 建带宽 ─────────────────────────────────────────────────────
    console.error(`[3/3] 建立带宽…`);
    const toSamples = (s: SessionShot[]): ImageSample[] => s.map((x) => ({ png: x.png, fingerprint: x.fingerprint }));
    const refBand: BandResult = measureBand(toSamples(refShots));
    const outBand: BandResult = measureBand(toSamples(outShots));
    const combined = combineBands(refBand, outBand);

    console.log(`\n══════ 自比带宽报告（${url}）══════`);
    console.log(formatBandReport("参照侧（源站）", refBand));
    console.log("");
    console.log(formatBandReport("被测侧（本仓产物）", outBand));
    console.log("");
    console.log(`合并带宽（纪律 5：取更宽的一侧）= ${(combined.band * 100).toFixed(3)}%`);
    const wider = refBand.band >= outBand.band ? "参照侧更宽" : "被测侧更宽";
    console.log(`  哪一侧更宽：${wider}（参照 ${(refBand.band * 100).toFixed(3)}% vs 被测 ${(outBand.band * 100).toFixed(3)}%）`);
    console.log(`\n含义：同一侧连跑 ${n} 次，整页差异率的抖动上限是 ${(combined.band * 100).toFixed(3)}%；`);
    console.log(`      跨侧差异率低于这个数时，**不能**判定为「复刻有缺陷」——那是这道门的分辨率下限。`);

    // 供后续门消费的 JSON（纪律 2：容差在数字产生前固化；这里只产出数字）
    const outFile = path.join(process.cwd(), "docs", `band-${Date.now()}.json`);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(
      outFile,
      JSON.stringify({ url, sessions: n, ref: refBand, rebuilt: outBand, combined, measuredAt: new Date().toISOString() }, null, 2),
      "utf8",
    );
    console.log(`\n原始数据 → ${outFile}`);
  } finally {
    await browser.close().catch(() => {});
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((e: unknown) => {
  console.error(`\n✖ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});