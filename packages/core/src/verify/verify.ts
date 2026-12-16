import { readFile, stat, unlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { censusPng, judgeBlankFrames, type BlankFrameVerdict } from "./frame-census";
import { waitForSettle } from "../util/settle";
import { launchBrowser } from "../capture/launch";
import { NO_ANIM_CSS } from "../capture/no-anim-css";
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
import { keyTextOf, checkKeyText, type KeyTextCheck } from "./key-text";
import { computeContentGate, type RenderedSignals } from "./content-gate";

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
  /**
   * 同侧确定性自检结果（仅 options.determinismCheck 打开时有值）。
   * null = 未开启；pass=false 表示同一产物两次渲染并非逐像素相同 ——
   * 此时**本次比对的全部像素数字都不可信**，因为前提已破。
   */
  determinism: { pass: boolean; firstDiffPixels: number; secondDiffPixels: number } | null;
  /**
   * 帧普查（R71，verification-gates §1.3 / readable-source §4.4）。
   * ⛔ 非空帧前置条件：两侧都白屏时「差异 0」在数学上成立但毫无意义。
   * hasBlank=true 时，本次比对的分数**不可作为通过依据**。
   */
  blankFrames: BlankFrameVerdict;
}

/**
 * 渲染产物后到截图之间的固定等待（毫秒）。
 * 抽成常量是因为它同时被「实际等待」与「report.measuredAt.settleMs」引用 ——
 * 两处必须同一个值，否则报告自报的测量坐标是假的。
 */
const RENDER_SETTLE_MS = 400;

/**
 * 收集产物「真正看得见的文字」（第 104 轮）。
 *
 * 为什么不用 `body.innerText`：
 * - innerText 只反映 CSS display/visibility 隐藏，**不判断遮挡**。实测 apple 重建产物
 *   页脚文字全在 DOM 里、innerText 也包含，但被一个不透明的 z-index 背景层整块盖住 →
 *   第一版文字门禁误判「95/95 全在」，肉眼却是整块空白。
 * - 做法：对每个非空文本节点，先查祖先链 display/visibility/opacity；
 *   再用 Range.getClientRects 拿文本框，滚动到视口内用 `document.elementsFromPoint`
 *   取命中栈，找到第一个与文本父元素相关的元素；它上面的元素里只要有**真正绘制内容**的
 *   （媒体元素 / 非透明背景 / 背景图 / 边框 / 阴影 / 滤镜）就算被遮挡，透明空壳不算。
 * - 必须用字符串形式 evaluate：tsx keepNames 会给具名函数注入 `__name`，浏览器里报错。
 */
const VISIBLE_TEXT_SCRIPT = `(async function(){
  if (!document.body) return "";
  var style = document.createElement("style");
  style.textContent = "*{pointer-events:auto !important}";
  (document.head || document.documentElement).appendChild(style);
  var origY = window.scrollY;
  var out = [];
  var skipTags = {SCRIPT:1,STYLE:1,NOSCRIPT:1,TEMPLATE:1,TITLE:1};
  function raf(){ return new Promise(function(r){ requestAnimationFrame(function(){ r(); }); }); }
  function occluder(e) {
    var tag = e.tagName;
    if (tag === "IMG" || tag === "SVG" || tag === "CANVAS" || tag === "VIDEO" || tag === "IFRAME" || tag === "OBJECT" || tag === "PICTURE") return true;
    var cs = getComputedStyle(e);
    if (Number(cs.opacity) === 0 || cs.visibility === "hidden" || cs.display === "none") return false;
    if (cs.backgroundImage && cs.backgroundImage !== "none") return true;
    var bg = cs.backgroundColor || "";
    var m = /rgba?\\(([^)]+)\\)/.exec(bg);
    if (m) { var parts = m[1].split(",").map(function(s){ return parseFloat(s); }); var a = parts.length >= 4 ? parts[3] : 1; if (a > 0.02) return true; }
    if (cs.boxShadow && cs.boxShadow !== "none") return true;
    if (cs.filter && cs.filter !== "none") return true;
    if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none") return true;
    if (parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== "none") return true;
    return false;
  }
  try {
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      var node = walker.currentNode;
      var raw = (node.textContent || "").trim();
      if (!raw) continue;
      var el = node.parentElement;
      if (!el || skipTags[el.tagName]) continue;
      var hidden = false;
      var cur = el;
      while (cur && cur !== document.documentElement) {
        var cs = getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse" || Number(cs.opacity) === 0) { hidden = true; break; }
        cur = cur.parentElement;
      }
      if (hidden) continue;
      var range = document.createRange();
      range.selectNodeContents(node);
      var rects = Array.prototype.slice.call(range.getClientRects()).filter(function(r){ return r.width > 1 && r.height > 1; }).slice(0, 3);
      if (rects.length === 0) continue;
      var visible = false;
      for (var ri = 0; ri < rects.length; ri++) {
        var r = rects[ri];
        var absY = r.top + window.scrollY;
        var maxScroll = Math.max(0, document.documentElement.scrollHeight - innerHeight);
        var targetScroll = Math.max(0, Math.min(maxScroll, absY + r.height / 2 - innerHeight / 2));
        if (Math.abs(window.scrollY - targetScroll) > 2) { window.scrollTo(0, targetScroll); await raf(); }
        var vy = absY - window.scrollY + r.height / 2;
        var vx = Math.max(1, Math.min(innerWidth - 1, r.left + r.width / 2));
        if (vy < 1 || vy > innerHeight - 1) continue;
        var stack = document.elementsFromPoint(vx, vy);
        var relatedAt = -1;
        for (var i = 0; i < stack.length; i++) {
          var se = stack[i];
          if (se === el || el.contains(se) || se.contains(el)) { relatedAt = i; break; }
        }
        if (relatedAt < 0) continue;
        var blocked = false;
        for (var j = 0; j < relatedAt; j++) { if (occluder(stack[j])) { blocked = true; break; } }
        if (!blocked) { visible = true; break; }
      }
      if (visible) out.push(raw);
    }
    return out.join("\\n");
  } finally {
    window.scrollTo(0, origY);
    if (style.parentNode) style.parentNode.removeChild(style);
  }
})()`;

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
  /**
   * 同侧确定性自检：对同一产物连拍两次，断言两张图**逐字节相同**。
   *
   * 为什么必须有（R51，源自 determinism.md §0 的硬前提）：byte-equal / 像素对拍
   * 的前提是「单侧连续两次必须一致」。本项目实测成立（49538/49538），但没有任何门
   * 守着它——一次参数改动就能悄悄破坏确定性，之后所有分数都带噪声。
   * 打开后比对耗时翻倍，故默认关闭，只在 e2e 里开。
   */
  determinismCheck?: boolean;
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
  // 渲染一次产物（主比对 + 确定性自检共用）。
  // 抽成函数的原因：确定性自检要对「同一产物」再渲染一次，两处必须走完全相同的
  // 视口/等待/截图参数，否则测的不是同一件事。
  let pageChecks: VerifyReport["pageChecks"];
  let renderedText = "";
  let renderedCounts: { images: number; loadedImages: number; svgs: number; emptySvgs: number; pseudos: number } | undefined;
  const doRender = async (
    htmlFile: string,
    outPng: string,
    wantStructure: boolean,
  ): Promise<{ docHeight: number; structure: Array<{ tag: string; depth: number }> }> => {
    let docHeight = 0;
    let structure: Array<{ tag: string; depth: number }> = [];
    const browser = await launchBrowser(channel);
    try {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        deviceScaleFactor: 1,
        locale: "zh-CN",
        timezoneId: "Asia/Shanghai",
        colorScheme: "light",
      });
      const page = await context.newPage();
      // 导航用 domcontentloaded 而不是 load，超时后**降级继续**而不是抛错。
      // 实测：大型产物在 load 上偶发逼近 30s，e2e 并发 6 站时机器负载抖动会推过超时线
      // → 整条比对 ERROR。我们需要的是「DOM 结构与样式就绪」，图片由 decode() 兜底。
      try {
        await page.goto(pathToFileURL(htmlFile).href, { waitUntil: "domcontentloaded", timeout: 20_000 });
      } catch (err) {
        console.warn(
          `[verify] 产物导航超时，截图可能不完整：${err instanceof Error ? err.message.split("\n")[0]!.slice(0, 120) : String(err).slice(0, 120)}`,
        );
        await page.waitForTimeout(2000);
      }
      // ⛔ 与 capture 同样的冻结（R73）：CSS 动画 + JS 自动播放，两侧必须同一规则。
      // 否则源站截图冻了、产物渲染没冻（或反过来），差的就是冻结不一致而非真实差异。
      await page.addStyleTag({ content: NO_ANIM_CSS }).catch(() => {});
      // 等图片解码完，否则会截到半张图
      await page
        .evaluate(() => Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => {}))))
        .catch(() => {});
      // ⛔ 状态化 settle（R72）：不再固定等 RENDER_SETTLE_MS。
      // RENDER_SETTLE_MS 保留为墙钟地板（语义不变），在它之上再要求签名连续不变。
      await waitForSettle(page, { floorMs: RENDER_SETTLE_MS, capMs: 15_000 });
      await page.screenshot({ path: outPng, fullPage: true, timeout: 60_000 });
      docHeight =
        ((await page
          .evaluate(`Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)`)
          .catch(() => 0)) as number) || 0;

      if (wantStructure) {
        // 产物渲染后「可见且未被遮挡」的文字（第 104 轮）：见 VISIBLE_TEXT_SCRIPT 注释。
        // 失败时回退 innerText，至少保留 display/visibility 层面的可见性结论。
        renderedText = (await page.evaluate(VISIBLE_TEXT_SCRIPT).catch(() => null)) as string | null
          ?? (await page.evaluate(() => (document.body ? document.body.innerText : "")).catch(() => "")) as string;
        // 主截图后只读检查：不点外链、不提交表单。跨域资源在这里最容易暴露
        // （字体/图片 404），所以文件源和 http 源都跑一遍。
        const counts = await page.evaluate(() => {
          if (!document.body) return null;
          const base = location.href.split("#")[0];
          const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"));
          const names = new Set(Array.from(document.querySelectorAll<HTMLAnchorElement>("a[name]"), a => a.name));
          let anchors = 0, missing = 0;
          for (const link of links) {
            const url = link.href;
            if (typeof url !== "string" || url.includes(":~:")) continue;
            const hash = url.indexOf("#");
            if (hash < 0 || url.slice(0, hash) !== base) continue;
            anchors++;
            const fragment = url.slice(hash + 1);
            if (!fragment || document.getElementById(fragment) || names.has(fragment)) continue;
            let id = fragment;
            try { id = decodeURIComponent(fragment); } catch { /* 保留原值 */ }
            if (id.toLowerCase() !== "top" && !document.getElementById(id) && !names.has(id)) missing++;
          }
          const images = Array.from(document.images);
          let pseudos = 0;
          // 第 104 轮：直译器把伪元素落地成 [data-pseudo] 的 span/div，必须先数这些可见节点；
          // 旧版只数 computed ::before/::after，把「已经渲染出来的图标」误判成 0 个。
          const materialized = document.querySelectorAll("[data-pseudo]");
          for (let i = 0; i < materialized.length; i++) {
            const el = materialized[i];
            if (!el) continue;
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (cs.display !== "none" && cs.visibility !== "hidden" && cs.visibility !== "collapse"
              && Number(cs.opacity) !== 0 && r.width > 0 && r.height > 0) pseudos++;
          }
          // 原生 CSS ::before/::after（未落地的，如源站样式或镜像产物）；跳过 data-pseudo 避免重复计
          const allEls = document.querySelectorAll("*");
          for (let i = 0; i < allEls.length; i++) {
            const el = allEls[i];
            if (!el || el.hasAttribute("data-pseudo")) continue;
            for (const which of ["::before", "::after"]) {
              const c = getComputedStyle(el, which).content;
              if (c && c !== "none" && c !== "normal" && c !== '""' && c !== "''") { pseudos++; break; }
            }
          }
          // 可见 SVG 空壳：有盒子但没有任何图形子节点（element-plus 首屏插画 SVG 就是 0 path）
          const SVG_GRAPHICS = "path,rect,circle,ellipse,line,polyline,polygon,use,image,text,foreignObject";
          let emptySvgs = 0;
          const svgEls = document.querySelectorAll("svg");
          for (let i = 0; i < svgEls.length; i++) {
            const s = svgEls[i];
            if (!s) continue;
            const r = s.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) continue;
            const cs = getComputedStyle(s);
            if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
            if (!s.querySelector(SVG_GRAPHICS)) emptySvgs++;
          }
          return { anchors, missing, otherLinks: links.length - anchors, images: images.length,
            broken: images.filter(img => !img.naturalWidth).length,
            loadedImages: images.filter(img => img.naturalWidth > 0).length,
            svgs: svgEls.length,
            emptySvgs,
            pseudos,
            forms: document.forms.length, buttons: document.querySelectorAll("button").length };
        }).catch(() => null);
        if (counts) {
          pageChecks = {
            anchors: counts.anchors, missing: counts.missing, otherLinks: counts.otherLinks,
            images: counts.images, broken: counts.broken,
            forms: counts.forms, buttons: counts.buttons,
            sourceForms: raw.nodes.filter(n => n.tag.toLowerCase() === "form").length,
            sourceButtons: raw.nodes.filter(n => n.tag.toLowerCase() === "button").length,
          };
          renderedCounts = { images: counts.images, loadedImages: counts.loadedImages, svgs: counts.svgs, emptySvgs: counts.emptySvgs, pseudos: counts.pseudos };
        }
        // **必须用字符串形式的 evaluate，不能传函数**：tsx 的 keepNames 会给具名函数
        // 注入 `__name` 包装，序列化进浏览器后抛 ReferenceError（实测 100% 报错）。
        structure = (await page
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
      }
      await context.close();
    } finally {
      await browser.close().catch(() => {});
    }
    return { docHeight, structure };
  };

  const mainRender = await doRender(htmlPath, renderPath, true);
  const renderedDocHeight = mainRender.docHeight;
  const actualStructure = mainRender.structure;

  const original = originalPng;
  const rendered = PNG.sync.read(await readFile(renderPath));

  const w = Math.min(original.width, rendered.width);
  const h = Math.min(original.height, rendered.height);
  const a = cropTo(original, w, h);
  const b = cropTo(rendered, w, h);

  // ⛔ 非空帧前置条件（R71）：在算差异**之前**先断言两边都有东西。
  // 实测：两张全白图 → 差异 0 → 还原度 100 分。产物白屏时会给出满分。
  const blankFrames = judgeBlankFrames(censusPng(original), censusPng(rendered));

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
    // 入口 HTML 可能在子目录（如 /zh-CN/ → zh-CN/index.html）。这里必须传相对
    // outDir 的完整路径，不能传 basename：旧实现传 "index.html"，checkRefs 在
    // out/index.html 找不到入口，把每个子目录路由站点都误报成「资源引用缺失 1 个」
    // （第 105 轮用 element-plus /zh-CN/ 实测踩到）。
    const entryRel = path.relative(outDir, htmlPath).split(path.sep).join("/");
    const refResult = checkRefs(outDir, entryRel, cssRel);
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
  // 关键文字存在性检查：源站 IR 的 h1/h2 是否仍出现在产物可见文字里。
  // 只在产物渲染成功时判定；旧调用路径未采集 renderedText 时不产出（不编造）。
  let keyText: KeyTextCheck | undefined;
  if (actualStructure.length > 0) {
    keyText = checkKeyText(keyTextOf(raw.nodes.map((n) => ({ tag: n.tag, text: n.text }))), renderedText);
  }
  // 内容完整性硬门：与像素分独立，缺字/缺图/缺 SVG/缺引用一律 pass=false。
  const contentGate = renderedCounts
    ? computeContentGate({
        nodes: raw.nodes,
        regions: regionDefs,
        rendered: { text: renderedText, ...renderedCounts } satisfies RenderedSignals,
        assetMissing,
        canvas: {
          width: raw.meta.scrollWidth || width,
          height: raw.meta.scrollHeight || raw.meta.viewport?.height || 0,
        },
      })
    : undefined;
  const report: VerifyReport = {
    ...(keyText ? { keyText } : {}),
    ...(pageChecks ? { pageChecks } : {}),
    ...(contentGate ? { contentGate } : {}),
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
    measuredAt: {
      viewport: { width: w, height: h },
      docHeight: renderedDocHeight || rendered.height,
      settleMs: RENDER_SETTLE_MS,
      fullPage: true,
      // 「扣了多少必须如实报」：不可还原蒙版（canvas/iframe…）从分母剔除的比例
      unrecoverableRatio:
        w * h === 0
          ? 0
          : Math.round((regionReports.reduce((a, rr) => a + rr.unrecoverablePx, 0) / (w * h)) * 10000) / 10000,
    },
  };

  // ---- 同侧确定性自检（外部方法论 determinism.md §0 的硬前提）----
  // 同一产物渲染两次、两张渲染图**直接互比**，差异必须为 0。
  // 不相等说明渲染侧不确定（随机/时序），后续所有分数都是噪声，必须让人看见。
  // 放在写 report 之前：双渲染返回值也要落进报告，供后续复跑对照。
  let determinism: VerifyResult["determinism"] = null;
  if (options.determinismCheck) {
    const secondRenderPath = path.join(outDir, "render-2.png");
    const secondRender = await doRender(htmlPath, secondRenderPath, false);
    const secondPng = PNG.sync.read(await readFile(secondRenderPath));
    const w2 = Math.min(rendered.width, secondPng.width);
    const h2 = Math.min(rendered.height, secondPng.height);
    const r1 = cropTo(rendered, w2, h2);
    const r2 = cropTo(secondPng, w2, h2);
    const betweenDiff = pixelmatch(r1.data, r2.data, null, w2, h2, { threshold: 0.1, includeAA: false });
    determinism = {
      pass: secondPng.width === rendered.width && secondPng.height === rendered.height && betweenDiff === 0 && secondRender.docHeight === renderedDocHeight,
      firstDiffPixels: diffPixels,
      secondDiffPixels: betweenDiff,
    };
    await unlink(secondRenderPath).catch(() => {});
  }

  // 整页差异像素/总像素与双渲染返回值落盘到 report.json：
  // 规划第五节第 2 条要求报告可解释，区域差异与整页 pixelmatch 口径不同，都留原始数。
  report.diffPixels = diffPixels;
  report.totalPixels = totalPixels;
  report.determinism = determinism;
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
    determinism,
    blankFrames,
  };
}
