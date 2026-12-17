import type { CaptureResult } from "../ir/schema";
import { checkAssetUrl } from "../util/urlguard";

/**
 * 采集前预检（preflight）—— 在花掉一次完整采集之前，先用「一条 HTTP GET + HTML 解析」判掉大半。
 *
 * ## 依据（外部方法论 scope-and-fingerprint §2 六步探测 + §3 判定树的 X/D 分项）
 *
 * 方法论的顺序是 **先判级、再动手**：
 * 「判级由 Step 0 指纹侦察决定」「C/D/X 拒绝或引导，不进入下一步」。
 *
 * ## 本仓原先的盲区（R70）
 *
 * `checkCaptureUrl` 只查协议（http/https）。真正的可做性判断（`assessFeasibility`）
 * 全在**采集之后** —— 而一次完整采集实测要 3.7 秒（example）到 20+ 秒（复杂站），
 * 期间会启动浏览器、滚动整页、下载素材、截图两次。
 *
 * 于是「给一个必然失败的 URL」这件事，我们要花 20 秒才发现。
 * 更糟的是：**`archive` 路线会先把整站资源下下来**，才在后面发现是错误页。
 *
 * ## 本模块负责的检查（全部只需一次 GET，不需要浏览器）
 *
 * | 检查 | 依据 | 省下的成本 |
 * |---|---|---|
 * | HTTP 状态 ≥400 | 判级树 X 线（路径粒度 404）| 全部采集 |
 * | 重定向到别的域 | 判级树 X（域名易主/抢注/平台回收）| 全部采集 |
 * | HTML 空 / 无 body / 极短且无脚本 | X（隐性下线、空壳）| 全部采集 |
 * | 全是 script 无可见内容 + 框架标记 | D 类信号（CSR 空壳，本仓采不到）| 全部采集 |
 * | `<canvas>` 占位符 / 全屏 canvas | 本仓明确不擅长（与 assessFeasibility 口径一致）| 全部采集 |
 *
 * ## 明确**不**在本模块做的
 *
 * - 不判 C 类（声明式框架）—— 那需要看 bundle，需要浏览器；留给采集后的 `assessFeasibility`
 * - 不做双抓内容级差异 —— 那需要两次真实渲染（R68 已单独实现）
 * - 不下「能不能做」的最终结论 —— 本模块只输出**明确不可做**的硬拦截 + 提示性风险
 *
 * ## 与 `assessFeasibility` 的关系
 *
 * 两者是**同一套判据的两个时机**：preflight 用静态 HTML 粗筛（快、粗），
 * postflight 用真实采集精判（慢、准）。preflight 只能说「别采了」，
 * 不能说「可以采」—— 后者需要 `assessFeasibility`。
 */

/** 明确不可做的原因类别（对应方法论判级树的 X/D 分项；第 121 轮增加 challenge） */
export type PreflightBlock = "http-error" | "cross-domain" | "empty-shell" | "canvas-only" | "challenge";

export interface PreflightResult {
  /** 是否放行（false 表示不该继续采集） */
  ok: boolean;
  /** 硬拦截类别（ok=false 时必有） */
  blockedBy: PreflightBlock | null;
  /** 给人看的一句话结论 */
  reason: string;
  /** 建议动作 */
  advice: string;
  /** 实测到的客观数据，便于核对 */
  facts: {
    status: number | null;
    finalUrl: string | null;
    /** 是否发生跨域重定向 */
    crossDomain: boolean;
    htmlBytes: number;
    /** 可见文字量（去掉 script/style 后） */
    visibleTextChars: number;
    /** 未剥离前的 DOM 标签数（粗估） */
    tagCount: number;
    /** 框架/空壳标记命中的名字 */
    shellMarkers: string[];
    /** 第 121 轮：反爬/挑战页特征命中的名字 */
    challengeMarkers: string[];
  };
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** 空壳 CSR 标记：命中这些说明内容要靠 JS 渲染，静态 HTML 里几乎没东西 */
const SHELL_MARKERS: Array<{ name: string; re: RegExp }> = [
  { name: "next-app", re: /self\.__next_f/ },
  { name: "nuxt", re: /__NUXT__|__NUXT_DATA__/ },
  { name: "react-root", re: /id=["']root["']|<div id="app">\s*<\/div>/ },
  { name: "ng-app", re: /ng-version=/ },
  { name: "svelte-kit", re: /sveltekit|__sveltekit/ },
];

/** 第 121 轮：反爬/人机验证/挑战页特征（避免把正常登录表单误拦：只在页面很薄或强特征命中时拦截） */
export const CHALLENGE_MARKERS: Array<{ name: string; re: RegExp; strong?: boolean }> = [
  { name: "cloudflare-challenge", re: /__cf_chl_|cf-browser-verification|challenge-platform|cdn-cgi\/challenge-platform/i, strong: true },
  { name: "cloudflare-moment", re: /just a moment\.\.\.|attention required!\s*\|\s*cloudflare|checking your browser before accessing/i },
  { name: "akamai-denied", re: /access denied[\s\S]{0,200}reference\s*#|reference\s*#\d+\.[0-9a-f]+/i, strong: true },
  { name: "perimeterx", re: /perimeterx|px-captcha|_pxhd|px-captcha-container/i, strong: true },
  { name: "datadome", re: /datadome|captcha-delivery\.com|geo\.captcha-delivery/i, strong: true },
  { name: "imperva-incapsula", re: /incapsula incident|request unsuccessful\.\s*incapsula|_incap_ses/i, strong: true },
  { name: "google-sorry", re: /our systems have detected unusual traffic|google\.[^/]+\/sorry\/|g-recaptcha|recaptcha\/api/i, strong: true },
  { name: "baidu-security", re: /百度安全验证|wappass\.baidu\.com\/static\/captcha|verify\.baidu\.com/i, strong: true },
  { name: "aliyun-captcha", re: /aliyun\.com\/captcha|nc_1_n1z|滑块验证|滑动验证/i, strong: true },
  { name: "generic-challenge", re: /人机验证|安全验证|请完成验证|verify you are human|complete the security check|checking your browser/i },
];

/** 第 121 轮：纯判定挑战页特征；强特征命中，或弱特征 + 薄页面/403/429/503 才判 challenge */
export function detectChallenge(
  html: string,
  status: number | null,
  visibleTextChars: number,
  tagCount: number,
): { markers: string[]; blocked: boolean } {
  const hits = CHALLENGE_MARKERS.filter((m) => m.re.test(html));
  const markers = hits.map((m) => m.name);
  if (hits.length === 0) return { markers, blocked: false };
  const strongHit = hits.some((m) => m.strong === true);
  const blockedStatus = status === 403 || status === 429 || status === 503;
  const thinPage = visibleTextChars < 500 && tagCount < 80;
  return { markers, blocked: strongHit || blockedStatus || thinPage };
}

/** 去掉 script/style/注释后统计可见文本量 */
export function visibleTextOf(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sameSite(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    // 去掉 www. 前缀再比，避免 www 与裸域判成跨域（那是同一站）
    const norm = (h: string): string => h.replace(/^www\./i, "").toLowerCase();
    return norm(ua.hostname) === norm(ub.hostname);
  } catch {
    return false;
  }
}

/**
 * 纯判定：给定一次 GET 的结果，决定放行还是拦截。
 *
 * 抽成纯函数是为了可单测 —— 抓取（fetch）与判定分离，
 * 判定逻辑不依赖网络，测试时可以直接喂构造好的 HTML。
 */
export function judgePreflight(input: {
  requestedUrl: string;
  status: number | null;
  finalUrl: string | null;
  html: string;
  /** fetch 抛错时的错误信息（此时 status=null） */
  fetchError?: string;
}): PreflightResult {
  const htmlBytes = Buffer.byteLength(input.html, "utf8");
  const visible = visibleTextOf(input.html);
  const tagCount = (input.html.match(/<[a-zA-Z][^>]*>/g) ?? []).length;
  const shellMarkers = SHELL_MARKERS.filter((m) => m.re.test(input.html)).map((m) => m.name);
  const challenge = detectChallenge(input.html, input.status, visible.length, tagCount);
  const crossDomain = input.finalUrl ? !sameSite(input.requestedUrl, input.finalUrl) : false;

  const facts = {
    status: input.status,
    finalUrl: input.finalUrl,
    crossDomain,
    htmlBytes,
    visibleTextChars: visible.length,
    tagCount,
    shellMarkers,
    challengeMarkers: challenge.markers,
  };

  // ① 网络层失败
  if (input.status === null) {
    return {
      ok: false,
      blockedBy: "http-error",
      reason: `请求失败：${input.fetchError ?? "未知错误"}`,
      advice: "检查地址是否拼写正确、站点是否可达（内网地址需要能访问外网）",
      facts,
    };
  }

  // ② 反爬/人机验证/挑战页（第 121 轮）：403/429/503 与正常页都在 HTTP 错误判定之前识别，
  // 否则 Cloudflare 等 403 挑战页会被归成普通 http-error，给不出「不绕过」的可行动建议。
  if (challenge.blocked && (input.status < 400 || input.status === 403 || input.status === 429 || input.status === 503)) {
    return {
      ok: false,
      blockedBy: "challenge",
      reason: `疑似反爬/人机验证页面（命中 ${challenge.markers.join("/")}；HTTP ${input.status ?? "-"}，可见文字 ${visible.length} 字）`,
      advice: "站点返回了验证码/挑战页，本工具不绕过；请换一个公开页面、稍后重试或用浏览器手动确认能正常访问",
      facts,
    };
  }

  // ② HTTP 错误页（判级树 X 线：路径粒度 404）
  if (input.status >= 400) {
    return {
      ok: false,
      blockedBy: "http-error",
      reason: `页面返回 HTTP ${input.status}，这是错误页`,
      advice: "换一个能正常打开的地址；错误页克隆出来没有意义",
      facts,
    };
  }

  // ③ 跨域重定向（判级树 X 线：域名易主 / 抢注 / 平台回收）
  if (crossDomain) {
    return {
      ok: false,
      blockedBy: "cross-domain",
      reason: `请求被重定向到另一个域：${input.requestedUrl} → ${input.finalUrl}`,
      advice:
        "这个域名可能已易主/被抢注，或目标页已迁移。若确认要复刻的是最终落点，请直接使用最终 URL",
      facts,
    };
  }

  // ⑥ 全屏 canvas（本仓不擅长；与 assessFeasibility 的 poor 阈值一致）
  //    ⚠ 必须排在 empty-shell 之前：canvas 页通常也没有 script 和可见文字，
  //    先判 empty-shell 会把「纯 Canvas 站」误诊成「空壳页」，给出的建议完全不同。
  const canvases = input.html.match(/<canvas[\s>]/gi) ?? [];
  if (canvases.length > 0 && visible.length < 100 && tagCount < 30) {
    return {
      ok: false,
      blockedBy: "canvas-only",
      reason: `页面是 ${canvases.length} 个 canvas + 极少 DOM（可见文字 ${visible.length} 字、${tagCount} 个标签）—— 疑似纯 Canvas 站点`,
      advice:
        "本工具擅长文档站/企业官网/静态落地页，不擅长 WebGL/Canvas 特效站（内部结构采集不到）。建议改用其它方案",
      facts,
    };
  }

  // ④ 空壳页（没有可见内容，也没有脚本能生成内容）
  //    ⚠ 判据分层：有内容就放行（哪怕有框架标记）；无内容且无脚本才是死页
  const hasScript = /<script[\s\S]*?<\/script>/i.test(input.html);
  if (visible.length < 20 && tagCount < 10 && !hasScript) {
    return {
      ok: false,
      blockedBy: "empty-shell",
      reason: `HTML 里几乎什么都没有（${htmlBytes} 字节、可见文字 ${visible.length} 字、${tagCount} 个标签、无脚本）`,
      advice: "这可能是空壳页或隐性下线页；确认地址是否正确",
      facts,
    };
  }

  // ⑤ CSR 空壳：全靠 JS 渲染，静态 HTML 无内容
  //    本仓是「渲染后采集」，理论上能吃 JS 渲染——但那意味着采集更慢更脆；
  //    若静态 HTML 完全空白且有框架标记，提示风险但不硬拦（可能仍能采到）
  if (visible.length < 20 && shellMarkers.length > 0) {
    return {
      ok: true, // 不硬拦：本仓会等 JS 渲染，只是风险高
      blockedBy: null,
      reason: `静态 HTML 几乎无可见内容（${visible.length} 字），但有框架标记（${shellMarkers.join("/")}）—— 内容全靠 JS 渲染`,
      advice: "可以尝试采集，但若本站 JS 渲染慢或有登录墙，产物可能只有首屏骨架",
      facts,
    };
  }

  // 放行
  return {
    ok: true,
    blockedBy: null,
    reason: `预检通过：HTTP ${input.status}、可见文字 ${visible.length} 字、${tagCount} 个标签${shellMarkers.length ? `、框架 ${shellMarkers.join("/")}` : ""}`,
    advice: shellMarkers.length
      ? "含框架标记，采集时会给 JS 渲染留时间；若产物只有首屏请检查是否需要滚动触发"
      : "可以直接采集",
    facts,
  };
}

/** 真实抓一次做预检（不需要浏览器） */
export async function preflight(
  url: string,
  timeoutMs = 15_000,
  options: { allowLoopback?: boolean; signal?: AbortSignal } = {},
): Promise<PreflightResult> {
  const guard = checkAssetUrl(url, { allowLoopback: options.allowLoopback });
  if (!guard.ok) {
    return judgePreflight({
      requestedUrl: url,
      status: null,
      finalUrl: null,
      html: "",
      fetchError: guard.reason ?? "目标地址不被允许",
    });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = (): void => ctrl.abort();
  if (options.signal?.aborted) ctrl.abort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
      signal: ctrl.signal,
    });
    const html = await res.text();
    return judgePreflight({
      requestedUrl: url,
      status: res.status,
      finalUrl: res.url || url,
      html,
    });
  } catch (e) {
    return judgePreflight({
      requestedUrl: url,
      status: null,
      finalUrl: null,
      html: "",
      fetchError: e instanceof Error ? `${e.name}: ${e.message.slice(0, 120)}` : String(e),
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * 采集后复核：把 preflight 的结论与真实采集结果对照。
 *
 * 用途：验证 preflight 的判据是否与真实情况一致（防止 preflight 与 postflight 口径漂移）。
 * 返回 `diverged=true` 表示两者结论冲突 —— 那说明预检判据需要修。
 */
export function crossCheck(pre: PreflightResult, capture: CaptureResult): {
  diverged: boolean;
  note: string;
} {
  const nodes = capture.nodes.length;
  const text = capture.nodes.reduce((n, x) => n + (x.text ?? "").length, 0);
  const realOk = nodes >= 20 && text >= 20; // 真实采集到的东西够不够
  if (pre.ok && !realOk) {
    return {
      diverged: true,
      note: `预检说「可以采」，但真实采集只有 ${nodes} 个节点 / ${text} 字 —— 预检过于乐观`,
    };
  }
  if (!pre.ok && realOk) {
    return {
      diverged: true,
      note: `预检说「不该采」，但真实采集到 ${nodes} 个节点 / ${text} 字 —— 预检过于悲观（可能误拦）`,
    };
  }
  return { diverged: false, note: "预检与真实采集结论一致" };
}