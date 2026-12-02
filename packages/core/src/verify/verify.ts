import { readFile, stat, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { chromium, type Browser } from "playwright-core";
import { loadCapture } from "../ir/schema";
import { strictRelPath, isInsideDir } from "../util/pathsafe";
import { checkRefs } from "./refs";
import { nodesInRegion, planRegions, type Region } from "./regions";
import { computeScore, gradeOf, weightedVisualSimilarity, type ScoreBreakdown } from "./score";
import { compareToIR, statsFromNodes, statsFromTags } from "./structure";
import {
  countUnrecoverable,
  findHotspots,
  type IssueCounts,
  type RegionReport,
  type VerifyReport,
} from "./report";

export interface VerifyResult {
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  /** 差异像素占比 0~1 */
  ratio: number;
  /** 还原度 0~100 = (1 - ratio) * 100 */
  score: number;
  renderPath: string;
  diffPath: string;
  originalSize: { width: number; height: number };
  renderSize: { width: number; height: number };
  /** 验收报告（分区域 / 热块 / issues）。落盘为 out/report.json */
  report: VerifyReport;
}

const VERIFY_ARGS = [
  "--hide-scrollbars",
  "--font-render-hinting=none",
  "--disable-lcd-text",
  "--force-device-scale-factor=1",
];

/**
 * 启动用于渲染分身的浏览器。
 * 顺序与采集侧一致：显式 channel → 本机 chrome → msedge → Playwright 自带内核。
 * 内置内核未安装时会给出安装提示，而不是把「环境缺失」误报成「还原度失败」。
 */
async function launchForVerify(channel?: string): Promise<Browser> {
  const candidates = channel ? [channel] : ["chrome", "msedge", ""];
  const errors: string[] = [];
  for (const c of candidates) {
    try {
      return await chromium.launch({
        headless: true,
        args: VERIFY_ARGS,
        ...(c ? { channel: c } : {}),
      });
    } catch (err) {
      errors.push(`${c || "bundled"}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
  }
  throw new Error(
    `无法启动用于比对的浏览器：\n  ${errors.join("\n  ")}\n提示：装一个 Chrome，或用 --channel 指定，或执行 npx playwright install chromium`,
  );
}

/** 裁到两张图共同的尺寸（高度常差几像素，直接比会全员错位） */function cropTo(png: PNG, width: number, height: number): PNG {
  if (png.width === width && png.height === height) return png;
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const srcStart = (y * png.width + 0) * 4;
    const dstStart = (y * width + 0) * 4;
    png.data.copy(out.data, dstStart, srcStart, srcStart + width * 4);
  }
  return out;
}

export interface VerifyOptions {
  /** 浏览器通道；不传则按 chrome → msedge → 内置 顺序回退 */
  channel?: string;
  /** 产物目录名，默认 out；移动端比对用 out-mobile */
  outDirName?: string;
  /** 原站截图文件名，默认 1440.png */
  shotName?: string;
}

/**
 * 渲染分身后与原站截图做像素比对。
 *
 * 注意：这里只做「首屏整页」比对，不做分区域加权——MVP 阶段先看一个总账。
 */
export async function verifyJob(
  jobDir: string,
  channelOrOptions?: string | VerifyOptions,
): Promise<VerifyResult> {
  const options: VerifyOptions =
    typeof channelOrOptions === "string" ? { channel: channelOrOptions } : (channelOrOptions ?? {});
  const channel = options.channel;
  // 这三个值都是「选择已有文件」的路径，必须严格拒绝越界（不像输出文件名可以丢弃 ..）
  const outName = strictRelPath(options.outDirName ?? "out", "out", "outDirName");
  const shotName = strictRelPath(options.shotName ?? "1440.png", "1440.png", "shotName");

  // 与 transpile 共用唯一读入口：JSON 语法 + irVersion + schema 校验 + 旧版本迁移。
  // 原实现裸 JSON.parse + as，损坏快照会抛看不懂的 SyntaxError，缺 irVersion 还会带病进浏览器。
  const capturePath = path.join(jobDir, "capture.json");
  const raw = loadCapture(await readFile(capturePath, "utf8"), capturePath);
  // 产物文件名可配置，优先读清单
  const outDir = path.join(jobDir, outName);
  if (!isInsideDir(jobDir, outDir)) throw new Error(`产物目录越界（拒绝读取）：${outName}`);
  let htmlPath = path.join(outDir, "index.html");
  let manifestFile: string | undefined;
  try {
    const manifest = JSON.parse(await readFile(path.join(outDir, "kage.manifest.json"), "utf8")) as {
      file?: unknown;
    };
    if (typeof manifest.file === "string" && manifest.file.trim() !== "") manifestFile = manifest.file;
  } catch {
    /* 老产物没有清单，回落到 index.html */
  }
  if (manifestFile) {
    // 清单也在 outDir 外：实测 `file: "../../outside.html"` 会被解析到任务目录外。
    const safeFile = strictRelPath(manifestFile, "index.html", "manifest.file");
    htmlPath = path.join(outDir, safeFile);
    if (!isInsideDir(outDir, htmlPath)) throw new Error(`产物路径越界（拒绝读取）：${manifestFile}`);
  }
  if (!(await stat(htmlPath).catch(() => null))) {
    throw new Error(`找不到产物 HTML：${htmlPath}，先跑 kage build`);
  }
  const originalPath = path.join(jobDir, "shots", shotName);
  if (!isInsideDir(path.join(jobDir, "shots"), originalPath)) {
    throw new Error(`截图路径越界（拒绝读取）：${shotName}`);
  }
  const renderPath = path.join(outDir, "render.png");
  const diffPath = path.join(outDir, "diff.png");

  // 渲染宽度必须以**原站截图的实际宽度**为准，不能直接用 meta.viewport.width。
  // 有站点会强制 min-width 把 375 视口撑到 1320px（people.com.cn 就是这样），
  // 这时按 375 渲染再跟 1320 宽的图比，等于拿两个不同布局页面互相对账，分数没意义。
  const originalPng = PNG.sync.read(await readFile(originalPath));
  const width = originalPng.width;

  // 与采集侧同一套回退顺序：优先本机 chrome / msedge，最后才试 Playwright 自带内核。
  // 之前只传 channel 时，CLI 不带 --channel 就直接去启动自带内核，
  // 机器上没装 chromium 的会整条评分链路失败——而采集明明跑通了，很容易误判成采集问题。
  let actualStructure: Array<{ tag: string; depth: number }> = [];
  const browser = await launchForVerify(channel);

  try {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      deviceScaleFactor: 1,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      colorScheme: "light",
    });
    const page = await context.newPage();
    // 导航用 domcontentloaded 而不是 load，且超时后**降级继续**而不是抛错。
    //
    // 实测问题：大型站点产物（vuejs 首页 588 节点、vitejs 420 节点）在 `load`
    // 上偶发逼近 30s —— 产物里有跨域资源（图片/字体/iframe）迟迟不返回，
    // 而 `load` 要等**所有**子资源。单跑通常 1~2s，但在 e2e 里并发 6 站时
    // 会因机器负载抖动到超时，导致整条比对 ERROR（实测 vuejs-doc 中了）。
    //
    // 而我们真正需要的是「DOM 结构与样式就绪」，`domcontentloaded` 足够；
    // 图片由后面的 decode() 等待兜底。所以：
    //   1. 先试 domcontentloaded（快一个数量级：实测 14ms vs 1275ms）
    //   2. 失败也不抛错，降级继续 —— 截图质量差一点，好过整个评分链路 ERROR
    let navOk = true;
    try {
      await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "domcontentloaded", timeout: 20_000 });
    } catch (err) {
      navOk = false;
      // 库层不建 alerts 通道（verify 是只读比对），用 stderr 提示即可；
      // 真要看结构化信号由调用方读 report.json 里的 score 判断。
      console.warn(
        `[verify] 产物导航超时，截图可能不完整：${err instanceof Error ? err.message.split("\n")[0]!.slice(0, 120) : String(err).slice(0, 120)}`,
      );
    }
    // 降级时给一点时间让已发出的子资源尽量到位
    if (!navOk) await page.waitForTimeout(2000);
    // 等图片解码完，否则会截到半张图
    await page
      .evaluate(() => Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => {}))))
      .catch(() => {});
    await page.waitForTimeout(400);
    await page.screenshot({ path: renderPath, fullPage: true, timeout: 60_000 });

    // 顺手采集产物 DOM 的 tag/深度分布，用于结构相似度。
    // 放在截图之后：避免 evaluate 影响渲染稳定。只读 tagName 与深度，很轻。
    //
    // **必须用字符串形式的 evaluate，不能传函数**。
    // 原因：CLI 跑在 tsx 上，tsx 的 keepNames 会给**具名函数**（含具名箭头赋值）
    // 注入 `__name` 包装。这个包装在 Node 侧存在，但函数序列化进浏览器后就没了，
    // 于是 evaluate 抛 `ReferenceError: __name is not defined`。
    // 实测：带 inner function 的 evaluate 100% 报错；无具名声明的不报。
    // 字符串形式不经过这一步转换，稳定可用。
    actualStructure = (await page
      .evaluate(`(function(){
        var out = [];
        var root = document.querySelector('#kage-root') || document.body;
        function walk(el, depth) {
          out.push({ tag: el.tagName.toLowerCase(), depth: depth });
          var k = el.children;
          for (var i = 0; i < k.length; i++) walk(k[i], depth + 1);
        }
        walk(root, 0);
        return out;
      })()`)
      .catch(() => [])) as Array<{ tag: string; depth: number }>;
    await context.close();
  } finally {
    await browser.close().catch(() => {});
  }

  const original = originalPng;
  const rendered = PNG.sync.read(await readFile(renderPath));

  const w = Math.min(original.width, rendered.width);
  const h = Math.min(original.height, rendered.height);
  const a = cropTo(original, w, h);
  const b = cropTo(rendered, w, h);

  const diff = new PNG({ width: w, height: h });
  const diffPixels = pixelmatch(a.data, b.data, diff.data, w, h, { threshold: 0.1, includeAA: false });
  await writeFile(diffPath, PNG.sync.write(diff));

  const totalPixels = w * h;
  const ratio = totalPixels === 0 ? 0 : diffPixels / totalPixels;

  // ---- 分区域统计 ----
  // 差异标记用与 pixelmatch 同一阈值（0.1），保证「哪些像素算差异」口径一致；
  // 否则会出现「总分说 1.59% 差异，但区域加起来是 3%」的自相矛盾。
  const mark = new Uint8Array(w * h);
  {
    // pixelmatch 的 threshold 是 YIQ 空间的距离，这里用等价的简化判据：
    // 逐通道差的最大值超过 25.5（即 0.1×255）视为差异。比逐像素调 pixelmatch 快得多。
    const TH = 0.1 * 255;
    for (let i = 0; i < w * h; i++) {
      const p = i * 4;
      const dr = Math.abs(a.data[p]! - b.data[p]!);
      const dg = Math.abs(a.data[p + 1]! - b.data[p + 1]!);
      const db = Math.abs(a.data[p + 2]! - b.data[p + 2]!);
      if (dr > TH || dg > TH || db > TH) mark[i] = 1;
    }
  }

  const regionDefs: Region[] = planRegions(
    raw.nodes,
    w,
    h,
    raw.meta.viewport?.height ?? 900,
  );

  // ---- 不可还原区掩码 ----
  // 采集侧已判定「拿不到内容」的节点（iframe 跨域 / canvas / video…），
  // 它们的像素我们无论如何还原不了，必须从评分分母里剔除。
  // 详见 score.ts 的 weightedVisualSimilarity 注释（实测同一站点两次采集
  // 因广告是否投放，页头差异在 2.01% 与 47.28% 之间跳）。
  const UNRECOVERABLE = new Set(["canvas", "iframe", "video", "webgl"]);
  const unrecoverable = new Uint8Array(w * h);
  for (const n of raw.nodes) {
    if (!n.risk || !UNRECOVERABLE.has(n.risk)) continue;
    const [nx, ny, nw, nh] = n.rect;
    const x0 = Math.max(0, Math.floor(nx));
    const y0 = Math.max(0, Math.floor(ny));
    const x1 = Math.min(w, Math.ceil(nx + nw));
    const y1 = Math.min(h, Math.ceil(ny + nh));
    for (let y = y0; y < y1; y++) {
      const rowOff = y * w;
      for (let x = x0; x < x1; x++) unrecoverable[rowOff + x] = 1;
    }
  }

  const regionReports: RegionReport[] = regionDefs.map((r) => {
    let diff = 0;
    let total = 0;
    let judgeablePx = 0;
    const x1 = Math.min(w, r.rect.x + r.rect.w);
    const y1 = Math.min(h, r.rect.y + r.rect.h);
    for (let y = Math.max(0, r.rect.y); y < y1; y++) {
      const rowOff = y * w;
      for (let x = Math.max(0, r.rect.x); x < x1; x++) {
        total++;
        if (!unrecoverable[rowOff + x]) judgeablePx++;
        if (mark[rowOff + x]) diff++;
      }
    }
    const rRatio = total === 0 ? 0 : diff / total;
    return {
      ...r,
      diffPixels: diff,
      totalPixels: total,
      ratio: rRatio,
      score: Math.round((1 - rRatio) * 1000) / 10,
      nodeCount: nodesInRegion(raw.nodes, r).length,
      judgeable: total === 0 ? 1 : judgeablePx / total,
      unrecoverablePx: total - judgeablePx,
    };
  });
  regionReports.sort((x, y) => y.ratio - x.ratio);

  // ---- 视觉相似度（分区域加权）与总分 ----
  const visual = weightedVisualSimilarity(
    regionReports.map((r) => ({ ratio: r.ratio, weight: r.weight, rect: r.rect, judgeable: r.judgeable })),
  );

  // 结构相似度：拿 IR 的期望结构 vs 产物实际结构
  const structBreakdown =
    actualStructure.length > 0
      ? compareToIR(statsFromNodes(raw.nodes), statsFromTags(actualStructure))
      : null;

  const breakdown: ScoreBreakdown = {
    visual,
    structure: structBreakdown?.total ?? null,
    interaction: null,
    codeQuality: null,
  };
  const total = computeScore(breakdown);

  // ---- 未达标项：本轮只做 asset / unrecoverable 两类真计数 ----
  let assetMissing = 0;
  {
    const cssRel = (() => {
      try {
        const m = JSON.parse(readFileSync(path.join(outDir, "kage.manifest.json"), "utf8")) as { css?: string | null };
        return m.css ?? null;
      } catch {
        return null;
      }
    })();
    const refResult = checkRefs(outDir, path.basename(htmlPath), cssRel);
    assetMissing = refResult.missing.length;
  }
  const issues: IssueCounts = {
    asset: assetMissing,
    unrecoverable: countUnrecoverable(raw.nodes, raw.risks),
    // style / structure 需要把差异区域反查到具体 IR 节点再判断类型，
    // 属下一轮。这里明确 null 而不是填一个猜的数字。
    style: null,
    structure: null,
  };

  const score = Math.round((1 - ratio) * 1000) / 10;
  const report: VerifyReport = {
    jobId: path.basename(path.resolve(jobDir)),
    scoredAt: new Date().toISOString(),
    score,
    grade: gradeOf(total),
    breakdown,
    total,
    structureDetail: structBreakdown,
    regions: regionReports,
    hotspots: findHotspots(mark, w, h),
    issues,
    size: { width: w, height: h, originalH: original.height, renderH: rendered.height },
  };
  await writeFile(path.join(outDir, "report.json"), JSON.stringify(report, null, 2), "utf8");

  return {
    width: w,
    height: h,
    diffPixels,
    totalPixels,
    ratio,
    score,
    renderPath,
    diffPath,
    originalSize: { width: original.width, height: original.height },
    renderSize: { width: rendered.width, height: rendered.height },
    report,
  };
}
