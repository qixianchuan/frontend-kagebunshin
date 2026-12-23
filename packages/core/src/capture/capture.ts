import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { type Browser, type BrowserContext } from "playwright-core";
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
import { autoScrollFully as autoScroll } from "../util/scroll";
import { launchBrowser } from "./launch";
import { waitForSettle } from "../util/settle";
import { NO_ANIM_CSS } from "./no-anim-css";
import { freezeAutoplay, freezeVerdict } from "./freeze-autoplay";
import { isErrorStatus, errorStatusLabel } from "../util/page-status";
import { collectNodeAssetRefs } from "./assetrefs";
import { EXTRACT_SCRIPT, type RawExtract } from "./script";
import { throwIfAborted } from "../util/abort";

export interface CaptureOptions {
  url: string;
  /** 产物根目录，默认 jobs/ */
  outRoot?: string;
  /** Web 已分配的任务标识，避免预检跨秒后重新生成另一个目录名。 */
  jobId?: string;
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
  /** 仅授权本地试用允许环回入口与素材；默认 false，不能放宽其它私网 */
  allowLoopback?: boolean;
  /** 第 143 轮：协作取消信号（重建路线采集；关键边界检查，单次 goto / 截图内部不会瞬间中断） */
  signal?: AbortSignal;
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



export async function capture(options: CaptureOptions): Promise<CaptureOutput> {
  // 准入校验放在最前：不仅 CLI 会调，库也可能被直接调用，
  // 只在 CLI 拦等于没拦（file:// 能读本机文件，实测可完整采走正文）。
  const checked = checkCaptureUrl(options.url);
  if (!checked.ok) {
    throw new Error(checked.reason ?? "URL 校验失败");
  }

  const signal = options.signal;
  // 第 143 轮：取消检查放在建目录之前——已取消的任务不留下半成品目录
  throwIfAborted(signal);

  const alertBox = new AlertCollector();
  const started = Date.now();
  const timings: Record<string, number> = {};
  /** R72：settle 的可比性指纹与偏离登记（写进产物 meta） */
  let settleSignature = "";
  let settleDeviation = "";
  if (options.jobId !== undefined && !/^\d{14}-[0-9a-f]{8}$/.test(options.jobId)) {
    throw new Error("非法任务标识");
  }
  const jobId = options.jobId ?? makeJobId(checked.href);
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
    throwIfAborted(signal);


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
      throwIfAborted(signal);
      if (attempt > 0) {
        log(`打开失败，3 秒后重试（第 2 次）…`);
        await page.waitForTimeout(3000);
        throwIfAborted(signal);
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
        // 第 143 轮：取消后不再重试，也不把取消误报成打开失败
        throwIfAborted(signal);
      }
    }
    throwIfAborted(signal);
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
    const landedGuard = checkAssetUrl(landed, { allowLoopback: options.allowLoopback });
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
    throwIfAborted(signal);


    // 必须记录：这段样式负责冻结动画/过渡/光标闪烁。注入失败时截图可能截到
    // 动画中间帧，像素分与人工看都会抖 —— 不是「无所谓」的失败。
    try {
      await page.addStyleTag({ content: NO_ANIM_CSS });
      // ⚠ R73 曾尝试在这里冻结 Swiper 自动播放，实测**在 people 上不生效**
      // （老版 Swiper 不把实例挂 el.swiper，选择器一个都没命中），当时回退了。
      // R79 重新定位了失败原因：不是「不需要冻」，而是**冻结手段选错了**——
      // 该轮播换帧靠「把 slide 节点重新 append + 重写 class 编号」，既不换 img.src
      // 也不用 transform，所以按类名找实例、锁 transform 全都抓不到。
      // 现在改为按行为发现 + MutationObserver 回滚，见 freeze-autoplay.ts。
    } catch (err) {
      alertBox.warn(
        "freeze-style-failed",
        "冻结动画的样式注入失败，截图可能截到动画中间帧",
        err instanceof Error ? err.message.slice(0, 150) : String(err).slice(0, 150),
      );
    }

    throwIfAborted(signal);
    log(`等待字体与懒加载…`);
    const tSettle = Date.now();
    // 可忽略：字体没就绪时由后面的 autoScroll + settleMs 兜底，
    // 且字体缺失会在截图里表现为「字宽略偏」，不影响结构采集。
    await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => {});
    const scrollResult = await autoScroll(page);
    throwIfAborted(signal);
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
    // ⛔ 状态化 settle（R72，verification-gates §2.2）：「等多久」是未登记熵源。
    // 原先 `waitForTimeout(settleMs)` 在机器负载不同时会截到不同状态。
    // 改为「墙钟地板 + 签名连续不变」，不稳就报 settled=false（不落盘、不参与比对）。
    const settleRes = await waitForSettle(page, {
      floorMs: settleMs, // settleMs 仍作地板时长（保持 CLI --settle 语义不破）
      capMs: Math.max(settleMs * 6, 15_000),
    });
    if (!settleRes.settled) {
      alertBox.warn("settle-timeout", "页面在超时内没有稳定下来", settleRes.reason);
    }
    settleSignature = settleRes.signature;
    settleDeviation = settleRes.deviation;
    timings.settle = Date.now() - tSettle;
    throwIfAborted(signal);


    // ⛔ R79：冻住 JS 轮播/跑马灯，否则截图与后续提取的 DOM 会落在不同帧。
    // 必须在 settle **之后**——先让页面自然加载完，再冻运动元素；
    // 顺序反了会把懒加载也冻在半途（R72 实测过这个坑）。
    // 实测收益（people 移动端）：同一次采集内连拍 8 张（跨 3.6s 轮播周期），
    // 不冻结差 494,464~494,731px，冻结后 0~321px。
    const tFreeze = Date.now();
    const freezeResult = await freezeAutoplay(page);
    timings.freeze = Date.now() - tFreeze;
    throwIfAborted(signal);

    const freezeCheck = freezeVerdict(freezeResult);
    if (!freezeCheck.ok) {
      // 冻结没成功不阻断采集，但必须如实告警：
      // 否则跨帧会悄悄污染分数，而门会把它当成「还原度不足」。
      alertBox.warn(
        "freeze-autoplay-failed",
        "轮播/跑马灯冻结未生效，截图与 DOM 可能落在不同帧",
        `${freezeCheck.reason}。若该页面有自动轮播，本次还原度分数可能因跨帧而偏低。`,
      );
    }

    throwIfAborted(signal);
    log(`提取 DOM 与样式…`);
    const tExtract = Date.now();
    const raw = (await page.evaluate(EXTRACT_SCRIPT)) as RawExtract;
    throwIfAborted(signal);
    timings.extract = Date.now() - tExtract;

    log(`截图 ${viewport.width} …`);
    const tShots = Date.now();
    const shots: Record<string, string> = {};
    const mobileShots: Record<string, string> = {};
    const shot1440 = path.join(shotsDir, `${viewport.width}.png`);
    throwIfAborted(signal);
    await page.screenshot({ path: shot1440, fullPage: true, animations: "disabled", timeout: 60_000 });
    shots[String(viewport.width)] = `shots/${viewport.width}.png`;

    // 移动端：截图 + 另存一份 DOM 快照。
    // 只截图不出分身，是之前明确的盲区——移动端还原度完全未知。这里补上快照，
    // 让 out-mobile/ 有据可依（也顺手验证了「同一套采集脚本在窄视口是否还准」）。
    throwIfAborted(signal);
    await page.setViewportSize(mobileViewport);
    // ⛔ 改视口会触发重排 + 懒加载（响应式图/媒体查询），固定 600ms 同样是固定 sleep（R73）。
    // 用状态化 settle：地板 600ms（保持原语义）+ 签名连续不变。
    const mobileSettle = await waitForSettle(page, { floorMs: 600, capMs: 15_000 });
    if (!mobileSettle.settled) {
      alertBox.warn("mobile-settle-timeout", "移动端视口切换后页面未稳定", mobileSettle.reason);
    }
    const shot375 = path.join(shotsDir, `${mobileViewport.width}.png`);
    throwIfAborted(signal);
    await page.screenshot({ path: shot375, fullPage: true, animations: "disabled", timeout: 60_000 });
    shots[String(mobileViewport.width)] = `shots/${mobileViewport.width}.png`;

    log(`提取移动端 DOM（${mobileViewport.width}）…`);
    const rawMobile = (await page.evaluate(EXTRACT_SCRIPT)) as RawExtract;
    throwIfAborted(signal);
    timings.shots = Date.now() - tShots;

    throwIfAborted(signal);
    log(`下载素材 ${raw.assets.length} 个…`);
    const tAssets = Date.now();
    const assets = await downloadAssets(raw.assets, assetsDir, {
      referer: raw.meta.url,
      ua: raw.meta.ua,
      allowLoopback: options.allowLoopback,
      ...(signal ? { signal } : {}),
    });
    timings.assets = Date.now() - tAssets;
    throwIfAborted(signal);


    // 移动端快照必须带上素材清单，否则 out-mobile/ 里所有图片都退回远程 URL：
    // 产物看着能打开，断网就全是破图，且移动端还原度秘密依赖原站可访问。
    // 素材按「桌面 + 移动」两份节点引用的并集裁剪，避免漏掉只在窄视口出现的图。
    const mobileRefs = collectNodeAssetRefs(rawMobile.nodes as unknown as KageNode[]);
    const mobileAssetUrls = new Set(mobileRefs.map((r) => r.url));
    // 字体也算移动端素材：两个快照共用同一份 @font-face 生成逻辑，
    // 只带节点引用的素材会让 out-mobile/ 丢字体（文字宽度与原站不一致）。
    const mobileAssets = assets.filter((a) => mobileAssetUrls.has(a.url) || a.kind === "font");

    // 移动端独有（桌面端未出现）的素材此前根本没进下载队列，这里补下并合并。
    const knownUrls = new Set(assets.map((a) => a.url));
    const missing = mobileRefs.filter((r) => !knownUrls.has(r.url) && !r.url.startsWith("data:"));
    if (missing.length > 0) {
      throwIfAborted(signal);
      log(`补下移动端独有素材 ${missing.length} 个…`);
      const extra = await downloadAssets(missing, assetsDir, {
        referer: raw.meta.url,
        ua: raw.meta.ua,
        allowLoopback: options.allowLoopback,
        ...(signal ? { signal } : {}),
      });
      mobileAssets.push(...extra);
      throwIfAborted(signal);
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
        ...(rawMobile.fonts && rawMobile.fonts.length > 0 ? { fonts: rawMobile.fonts } : {}),
      },
      nodes: rawMobile.nodes as unknown as KageNode[],
      assets: mobileAssets,
      shots: mobileShots,
      risks: rawMobile.risks as CaptureResult["risks"],
      stats: rawMobile.stats,
    };
    throwIfAborted(signal);
    await writeFile(path.join(dir, "capture-mobile.json"), JSON.stringify(mobileCapture), "utf8");

    // 错误页判定收敛到 util/page-status（与 archive 共用，R58）。
    // 原来这里是内联的 `httpStatus >= 400`，archive 那边则完全没有 —— 两处漂移。
    if (isErrorStatus(httpStatus)) {
      raw.risks.push({
        kind: "http-error",
        message: `页面返回 HTTP ${httpStatus}（${errorStatusLabel(httpStatus)}），这可能是一个错误页，分身内容不是你想要的那个页面`,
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
        // @font-face 字族元数据（0.3）：产物据此重建 @font-face，把 src 指向本地素材
        ...(raw.fonts && raw.fonts.length > 0 ? { fonts: raw.fonts } : {}),
        // R72：settle 指纹与偏离登记，写进产物供差分器判可比
        ...(settleSignature ? { settleSignature } : {}),
        ...(settleDeviation ? { settleDeviation } : {}),
      },
      nodes: raw.nodes as unknown as KageNode[],
      assets,
      shots,
      risks: raw.risks as CaptureResult["risks"],
      stats: raw.stats,
    };

    timings.total = Date.now() - started;
    result.meta.timings = timings;

    throwIfAborted(signal);
    await writeFile(path.join(dir, "capture.json"), JSON.stringify(result), "utf8");

    return { jobId, dir, result, timings, alerts: alertBox.all };
  } finally {
    // 可忽略：清理阶段的失败不该掩盖主流程的错误（否则 finally 抛错会吞掉真异常）
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
