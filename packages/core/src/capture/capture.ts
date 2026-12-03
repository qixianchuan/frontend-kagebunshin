import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import {
  KAGE_IR_VERSION,
  type CaptureResult,
  type KageNode,
} from "../ir/schema";
import { makeJobId } from "../util/hash";
import { AlertCollector, type Alert } from "../util/alerts";
import { checkCaptureUrl } from "../util/url";
import { checkAssetUrl } from "../util/urlguard";
import { downloadAssets } from "./assets";
import { collectNodeAssetRefs } from "./assetrefs";
import { EXTRACT_SCRIPT, type RawExtract } from "./script";

export interface CaptureOptions {
  url: string;
  /** 产物根目录，默认 jobs/ */
  outRoot?: string;
  /** chrome | msedge | 留空用 Playwright 自带 chromium */
  channel?: string;
  /** 首屏视口，默认 1440x900 */
  viewport?: { width: number; height: number };
  /** 二级视口（移动端截图），默认 375x812 */
  mobileViewport?: { width: number; height: number };
  settleMs?: number;
  navTimeoutMs?: number;
  /** networkidle 的最长等待；等不到就继续，避免拖慢整条流水线 */
  idleTimeoutMs?: number;
  onProgress?: (msg: string) => void;
}

export interface CaptureOutput {
  jobId: string;
  dir: string;
  result: CaptureResult;
  /** 各阶段耗时（ms） */
  timings: Record<string, number>;
  /** 非致命问题（冻结样式注入失败等），由调用方决定如何展示 */
  alerts: readonly Alert[];
}

const DEFAULT_ARGS = [
  "--hide-scrollbars",
  "--font-render-hinting=none",
  "--disable-lcd-text",
  "--force-device-scale-factor=1",
  "--disable-dev-shm-usage",
  "--disable-blink-features=AutomationControlled",
];

const NO_ANIM_CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}`;

async function launchBrowser(channel?: string): Promise<Browser> {
  const candidates = channel ? [channel] : ["chrome", "msedge", ""];
  const errors: string[] = [];
  for (const c of candidates) {
    try {
      return await chromium.launch({
        headless: true,
        args: DEFAULT_ARGS,
        ...(c ? { channel: c } : {}),
      });
    } catch (err) {
      errors.push(`${c || "bundled"}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
  }
  throw new Error(`无法启动浏览器：\n  ${errors.join("\n  ")}`);
}

/**
 * 滚动触发懒加载 —— **必须先在页面里找到「真正在滚的那个容器」**。
 *
 * 实测缺陷（R53，复现自 environment-traps §1.8.2）：很多站点把滚动锁在
 * `html,body{overflow:hidden}` + 一个内层 `overflow-y:auto` 的容器上。
 * 此时 `window.scrollTo` 完全无效（window.scrollY 恒为 0），
 * 而 `documentElement.scrollHeight` 等于视口高 —— 循环连一次都不进，
 * **懒加载内容 100% 丢失，且没有任何报错**（静默失效）。
 *
 * 实测：构造「内层容器滚动才追加条目」的页面，旧实现滚完仍是 10 项（应到 100 项）。
 *
 * 修法：文档能滚就滚文档；否则找 `overflow-y` 为 auto/scroll 且
 * `scrollHeight - clientHeight` 最大的元素来滚。并把「到底有没有可滚对象」
 * 作为返回值上报，让上层能把它变成可见的事实，而不是一个静默的 0。
 */
export async function autoScroll(page: Page): Promise<{ scrollable: boolean; target: "document" | "element" | "none" }> {
  // ⚠ 这里必须用**字符串形式**的 evaluate，不能传函数：
  // tsx 的 keepNames 会给具名函数（含具名箭头赋值）注入 `__name` 包装，
  // 序列化进浏览器后抛 `ReferenceError: __name is not defined`（本项目已踩过，见 verify.ts）。
  const PROBE = `(function(){
    var docEl = document.documentElement;
    var docScrollable = docEl.scrollHeight - docEl.clientHeight > 4;
    if (docScrollable) {
      return { target: "document", maxH: Math.max(docEl.scrollHeight, document.body ? document.body.scrollHeight : 0) };
    }
    var best = null, bestRange = 0;
    var all = document.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var cs = getComputedStyle(el);
      if (cs.overflowY !== "auto" && cs.overflowY !== "scroll") continue;
      var range = el.scrollHeight - el.clientHeight;
      if (range > bestRange && range > 4) { bestRange = range; best = el; }
    }
    if (!best) return { target: "none", maxH: 0 };
    return { target: "element", maxH: best.scrollHeight };
  })()`;

  const SCROLL_TO = (target: string, y: number): string =>
    target === "document"
      ? `(function(){ window.scrollTo(0, ${y}); return Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0); })()`
      : `(function(){ var all=document.querySelectorAll("*"); var best=null,br=0; for(var i=0;i<all.length;i++){var e=all[i];var cs=getComputedStyle(e);if(cs.overflowY!=="auto"&&cs.overflowY!=="scroll")continue;var r=e.scrollHeight-e.clientHeight;if(r>br&&r>4){br=r;best=e;}} if(best){best.scrollTop=${y};return best.scrollHeight;} return 0; })()`;

  const probe = (await page.evaluate(PROBE)) as { target: "document" | "element" | "none"; maxH: number };
  if (probe.target === "none") return { scrollable: false, target: "none" };

  const stepPx = Math.max(900 * 0.9, 400); // 用固定步长，视口高度在 Node 侧拿不到时也安全
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  let maxH: number = probe.maxH;
  let y = 0;
  let guard = 0;
  // 逐段滚动：每一步都读回新的 scrollHeight —— 懒加载会把内容越滚越多
  while (y < maxH && guard < 200) {
    guard++;
    const newMax = (await page.evaluate(SCROLL_TO(probe.target, y))) as number;
    if (newMax > maxH) maxH = newMax;
    y += stepPx;
    await sleep(120);
  }
  // 到底后再停一会儿，给最后的懒加载批次时间
  await page.evaluate(SCROLL_TO(probe.target, maxH)).catch(() => 0);
  await sleep(350);
  // 回到顶部（截图与提取都从顶部开始）
  await page.evaluate(SCROLL_TO(probe.target, 0)).catch(() => 0);
  await sleep(250);

  return { scrollable: true, target: probe.target };
}
export async function capture(options: CaptureOptions): Promise<CaptureOutput> {
  // 准入校验放在最前：不仅 CLI 会调，库也可能被直接调用，
  // 只在 CLI 拦等于没拦（file:// 能读本机文件，实测可完整采走正文）。
  const checked = checkCaptureUrl(options.url);
  if (!checked.ok) {
    throw new Error(checked.reason ?? "URL 校验失败");
  }

  const alertBox = new AlertCollector();
  const started = Date.now();
  const timings: Record<string, number> = {};
  const jobId = makeJobId(checked.href);
  const dir = path.join(options.outRoot ?? "jobs", jobId);
  const shotsDir = path.join(dir, "shots");
  const assetsDir = path.join(dir, "assets");
  await mkdir(shotsDir, { recursive: true });
  await mkdir(assetsDir, { recursive: true });

  const log = options.onProgress ?? (() => {});
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const mobileViewport = options.mobileViewport ?? { width: 375, height: 812 };
  const settleMs = options.settleMs ?? 700;

  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  try {
    log(`启动浏览器…`);
    const tLaunch = Date.now();
    browser = await launchBrowser(options.channel);
    timings.launch = Date.now() - tLaunch;

    context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      colorScheme: "light",
      reducedMotion: "reduce",
    });

    const page = await context.newPage();
    page.setDefaultTimeout(30_000);

    log(`打开 ${options.url} …`);
    const tGoto = Date.now();
    // 不用 networkidle 直接等：带心跳/长轮询的站点永远等不到，会白等满 45 秒。
    // 先用 domcontentloaded 保证结构就绪，再给 networkidle 一个短上限，超时就继续。
    // 打不开时重试一次：外部站点抖动会让整条 E2E 变成假失败，重试比"看起来更严谨"更可信。
    let lastGotoErr: unknown = null;
    let httpStatus = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        log(`打开失败，3 秒后重试（第 2 次）…`);
        await page.waitForTimeout(3000);
      }
      try {
        const resp = await page.goto(options.url, {
          waitUntil: "domcontentloaded",
          timeout: options.navTimeoutMs ?? 45_000,
        });
        httpStatus = resp?.status() ?? 0;
        lastGotoErr = null;
        break;
      } catch (err) {
        lastGotoErr = err;
      }
    }
    if (lastGotoErr) throw lastGotoErr;

    // 跳转后的二次校验。
    //
    // 入口 URL 校验（checkCaptureUrl）只看用户输入的那个地址，但 `page.goto`
    // 会跟随服务端 302。一个公网域名可以把人导到 http://169.254.169.254/，
    // 于是「入口是合法公网地址」而「真正打开的是内网端点」。
    //
    // 这一步用 checkAssetUrl 而不是 checkCaptureUrl：前者会拒绝私有网段，
    // 而后者只管协议。落地页指向内网时必须当场拒绝——
    // 此时 page 已经加载过内容，所以只跳过采集、抛出明确原因，不静默继续。
    const landed = page.url();
    const landedGuard = checkAssetUrl(landed);
    if (!landedGuard.ok) {
      throw new Error(
        `页面跳转到了被拒绝的地址：${landed}（${landedGuard.reason ?? "目标地址不被允许"}）。` +
          `入口是 ${options.url}，可能是重定向到内网的尝试。`,
      );
    }
    // 可忽略：networkidle 只是「尽量等」，等不到说明有长轮询/心跳，
    // 后续还有字体等待与稳定等待兜底。这里吞掉是刻意的，不是遗漏。
    await page.waitForLoadState("networkidle", { timeout: options.idleTimeoutMs ?? 12_000 }).catch(() => {});
    await page.waitForTimeout(300);
    timings.goto = Date.now() - tGoto;

    // 必须记录：这段样式负责冻结动画/过渡/光标闪烁。注入失败时截图可能截到
    // 动画中间帧，像素分与人工看都会抖 —— 不是「无所谓」的失败。
    try {
      await page.addStyleTag({ content: NO_ANIM_CSS });
    } catch (err) {
      alertBox.warn(
        "freeze-style-failed",
        "冻结动画的样式注入失败，截图可能截到动画中间帧",
        err instanceof Error ? err.message.slice(0, 150) : String(err).slice(0, 150),
      );
    }

    log(`等待字体与懒加载…`);
    const tSettle = Date.now();
    // 可忽略：字体没就绪时由后面的 autoScroll + settleMs 兜底，
    // 且字体缺失会在截图里表现为「字宽略偏」，不影响结构采集。
    await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => {});
    const scrollResult = await autoScroll(page);
    if (!scrollResult.scrollable) {
      // 「没有可滚动的东西」必须成为一个可见的事实，而不是静默的 0。
      // 这可能是正常的（单屏页），也可能是采集到的是空壳（内容全靠 JS 运行时）。
      alertBox.warn(
        "no-scroll-target",
        "页面没有可滚动区域（可能是单屏页，也可能内容尚未由 JS 渲染出来）",
        "若原站需要滚动才能看到更多内容，本产物可能只采到首屏",
      );
    }
    timings.scrollTarget = scrollResult.target === "document" ? 0 : scrollResult.target === "element" ? 1 : 0;
    await page.waitForTimeout(settleMs);
    timings.settle = Date.now() - tSettle;

    log(`提取 DOM 与样式…`);
    const tExtract = Date.now();
    const raw = (await page.evaluate(EXTRACT_SCRIPT)) as RawExtract;
    timings.extract = Date.now() - tExtract;

    log(`截图 ${viewport.width} …`);
    const tShots = Date.now();
    const shots: Record<string, string> = {};
    const mobileShots: Record<string, string> = {};
    const shot1440 = path.join(shotsDir, `${viewport.width}.png`);
    await page.screenshot({ path: shot1440, fullPage: true, animations: "disabled", timeout: 60_000 });
    shots[String(viewport.width)] = `shots/${viewport.width}.png`;

    // 移动端：截图 + 另存一份 DOM 快照。
    // 只截图不出分身，是之前明确的盲区——移动端还原度完全未知。这里补上快照，
    // 让 out-mobile/ 有据可依（也顺手验证了「同一套采集脚本在窄视口是否还准」）。
    await page.setViewportSize(mobileViewport);
    await page.waitForTimeout(600);
    const shot375 = path.join(shotsDir, `${mobileViewport.width}.png`);
    await page.screenshot({ path: shot375, fullPage: true, animations: "disabled", timeout: 60_000 });
    shots[String(mobileViewport.width)] = `shots/${mobileViewport.width}.png`;

    log(`提取移动端 DOM（${mobileViewport.width}）…`);
    const rawMobile = (await page.evaluate(EXTRACT_SCRIPT)) as RawExtract;
    timings.shots = Date.now() - tShots;

    log(`下载素材 ${raw.assets.length} 个…`);
    const tAssets = Date.now();
    const assets = await downloadAssets(raw.assets, assetsDir, {
      referer: raw.meta.url,
      ua: raw.meta.ua,
    });
    timings.assets = Date.now() - tAssets;

    // 移动端快照必须带上素材清单，否则 out-mobile/ 里所有图片都退回远程 URL：
    // 产物看着能打开，断网就全是破图，且移动端还原度秘密依赖原站可访问。
    // 素材按「桌面 + 移动」两份节点引用的并集裁剪，避免漏掉只在窄视口出现的图。
    const mobileRefs = collectNodeAssetRefs(rawMobile.nodes as unknown as KageNode[]);
    const mobileAssetUrls = new Set(mobileRefs.map((r) => r.url));
    const mobileAssets = assets.filter((a) => mobileAssetUrls.has(a.url));

    // 移动端独有（桌面端未出现）的素材此前根本没进下载队列，这里补下并合并。
    const knownUrls = new Set(assets.map((a) => a.url));
    const missing = mobileRefs.filter((r) => !knownUrls.has(r.url) && !r.url.startsWith("data:"));
    if (missing.length > 0) {
      log(`补下移动端独有素材 ${missing.length} 个…`);
      const extra = await downloadAssets(missing, assetsDir, {
        referer: raw.meta.url,
        ua: raw.meta.ua,
      });
      mobileAssets.push(...extra);
    }

    const mobileCapture: CaptureResult = {
      irVersion: KAGE_IR_VERSION,
      kind: "capture",
      meta: {
        url: options.url,
        finalUrl: rawMobile.meta.url,
        title: rawMobile.meta.title,
        httpStatus,
        charset: rawMobile.meta.charset,
        lang: rawMobile.meta.lang,
        ua: rawMobile.meta.ua,
        dpr: rawMobile.meta.dpr,
        viewport: { width: mobileViewport.width, height: mobileViewport.height },
        scrollHeight: rawMobile.meta.scrollHeight,
        scrollWidth: rawMobile.meta.scrollWidth,
        fontsReady: true,
        capturedAt: new Date().toISOString(),
        timings: {},
      },
      nodes: rawMobile.nodes as unknown as KageNode[],
      assets: mobileAssets,
      shots: mobileShots,
      risks: rawMobile.risks as CaptureResult["risks"],
      stats: rawMobile.stats,
    };
    await writeFile(path.join(dir, "capture-mobile.json"), JSON.stringify(mobileCapture), "utf8");

    if (httpStatus >= 400) {
      raw.risks.push({
        kind: "http-error",
        message: `页面返回 HTTP ${httpStatus}，这可能是一个错误页，分身内容不是你想要的那个页面`,
      });
    }

    const result: CaptureResult = {
      irVersion: KAGE_IR_VERSION,
      kind: "capture",
      meta: {
        url: options.url,
        finalUrl: raw.meta.url,
        httpStatus,
        title: raw.meta.title,
        charset: raw.meta.charset,
        lang: raw.meta.lang,
        ua: raw.meta.ua,
        dpr: raw.meta.dpr,
        viewport: { width: viewport.width, height: viewport.height },
        scrollHeight: raw.meta.scrollHeight,
        scrollWidth: raw.meta.scrollWidth,
        fontsReady: true,
        capturedAt: new Date().toISOString(),
        timings,
      },
      nodes: raw.nodes as unknown as KageNode[],
      assets,
      shots,
      risks: raw.risks as CaptureResult["risks"],
      stats: raw.stats,
    };

    timings.total = Date.now() - started;
    result.meta.timings = timings;

    await writeFile(path.join(dir, "capture.json"), JSON.stringify(result), "utf8");

    return { jobId, dir, result, timings, alerts: alertBox.all };
  } finally {
    // 可忽略：清理阶段的失败不该掩盖主流程的错误（否则 finally 抛错会吞掉真异常）
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
