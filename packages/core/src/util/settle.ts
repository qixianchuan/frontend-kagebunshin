/**
 * 状态化 settle —— 用「页面状态签名连续不变」代替「固定 sleep」。
 *
 * ## 依据（外部方法论 verification-gates §2.2）
 *
 * > **任何 A/B 门都要写清"什么时候算测完"，而这个判据必须是页面状态，不能是固定 sleep。**
 * > "等多久"是一个**未登记的熵源**：冻结协议管的是"跑起来之后的熵"，
 * > **取样时刻是它管不到的第二个熵面**。
 *
 * 事故原文：采样脚本是 `Page.navigate → setTimeout(8000) → 读`，
 * 而布局输入每到一个媒体就重排一次，于是**镜像连自己都对不上**。
 * 「此前每一个"0 差异"都含着一个没写出来的前提：两侧恰好处在同一个未 settle 的中间态。」
 *
 * ## 本仓原先的做法（R72）
 *
 * - `capture.ts`：`await page.waitForTimeout(settleMs)`（默认 700ms）
 * - `verify.ts`：`await page.waitForTimeout(RENDER_SETTLE_MS)`（400ms）
 *
 * 实测证明这是真问题：造一个「600ms 后懒加载图片」的页面 ——
 * 400ms 截图时图片**未就绪**，700ms 时**已就绪**。同一页面，两个状态。
 * 更糟的是机器负载会让 600ms 变成 550ms 或 750ms：
 * **同一份代码在不同机器上截到不同状态**，而门对此一无所知。
 *
 * ## 三条纪律（§2.2 原文，逐条对应实现）
 *
 * | 纪律 | 实现 |
 * |---|---|
 * | 1. `--wait` 从固定 sleep 改成 **settle 轮询的上限**：每 250ms 采一次签名，连续 N 次全不变且过地板时长才算 settle | `waitForSettle` |
 * | 2. **settle 指纹写进产物**，差分器把它当**可比性前置条件**；两侧指纹不同就报「不可比、要求重采」而不是给红或绿 | 返回 `signature`，调用方写入 meta |
 * | 3. **没 settle 就非零退出，绝不落盘** —— 一份没 settle 的采样，门无法把它与「移植错了」区分开 | `settled=false` |
 *
 * ## ⛔ 实测发现的根本限制：纯「签名稳定」会 settle 得太早（R72 实测）
 *
 * 造一个「600ms 后 setTimeout 发起懒加载图片」的页面，跑纯签名判定：
 *
 * ```
 * settled: true | waited: 349ms | signature: h600|img0/1   ← 图片还没出现就判稳定了
 * ```
 *
 * 原因很朴素：**「签名不再变」只反映「此刻没在变」，它无法预知「还没发起的内容」**。
 * 懒加载的 setTimeout、滚动触发的请求、延迟挂载的组件，在它们发起之前，
 * 页面签名是**真的**稳定的 —— 判定没有错，只是太早。
 *
 * 这与 `determinism.md §0.2.1` 的原话一致：「找 ready 判据时，**容易挑到太早的状态**」
 * 「当一个站找不到便宜的可观测就绪态时，**退回墙钟 settle 是允许的，但要登记**：
 * 它偏离了『settle 必须是页面状态』，理由要写清楚。**⛔ 不要把这种偏差藏在默认值里。**」
 *
 * ## 因此本实现 = 地板时长（墙钟）+ 签名稳定，且把偏差显式登记
 *
 * | 成分 | 覆盖什么 | 是否可避开 |
 * |---|---|---|
 * | **地板时长**（`floorMs`，墙钟）| **延迟发起**的内容（懒加载 setTimeout、滚动触发请求）| ❌ 观察不到，只能等 |
 * | **签名稳定**（轮询）| **到达时间不定**的内容（图片解码、字体加载、布局收敛）| ✅ 这是状态判据真正赢的地方 |
 *
 * ⛔ 与「纯固定 sleep」的区别：固定 sleep 后**不知道页面到底稳没稳**；
 * 本实现等完地板之后**还要确认签名连续不变**，不稳就报 `settled=false`。
 * 并且把 `floorMs` 与偏离理由**写进返回值**（`wallClockFloorMs` / `deviation`），
 * 由调用方落进产物 meta —— 不藏在默认值里。
 *
 * ## 为什么用「签名不变」而不是「某个元素出现」
 *
 * §2.2 还有一条实测教训：「严格判据只能当前置条件，不能当等待条件」——
 * 试过「所有带 src 的视频都取到元数据」，但 Chrome 会**随机让 17 个里的某一个永远停在 readyState 0**，
 * 45 秒也不来。所以等待条件必须是**宽松的收敛判据**（签名不再变），
 * 而不是**严格的内容完整性判据**。
 */

/** 一次页面状态的签名快照。字段选择理由见下。 */
export interface PageSignature {
  /** 文档总高度 —— 布局重排最直接的信号 */
  docHeight: number;
  /** 已就绪图片数 / 总图片数 —— 懒加载与解码的进度 */
  imagesReady: number;
  imagesTotal: number;
  /** 字体状态：loading / loaded */
  fonts: string;
}

/** 序列化成可比较的字符串（也是要写进产物 meta 的「可比性指纹」） */
export function signatureKey(s: PageSignature): string {
  return `h${s.docHeight}|img${s.imagesReady}/${s.imagesTotal}|fonts:${s.fonts}`;
}

export interface SettleState {
  /** 连续多少次签名相同 */
  stableStreak: number;
  /** 上一次签名（用于比较） */
  lastKey: string | null;
}

export const INITIAL_SETTLE_STATE: SettleState = { stableStreak: 0, lastKey: null };

/**
 * 纯函数：喂一个新的签名，返回更新后的状态与「是否可以停」。
 *
 * 抽成纯函数是为了可单测 —— 轮询与判定分离，判定逻辑不依赖计时器。
 *
 * @param state 上一步状态
 * @param key 本次签名
 * @param stableCount 需要连续多少次相同才算稳定
 */
export function stepSettle(
  state: SettleState,
  key: string,
  stableCount: number,
): { state: SettleState; done: boolean } {
  if (key === state.lastKey) {
    const stableStreak = state.stableStreak + 1;
    return { state: { stableStreak, lastKey: key }, done: stableStreak >= stableCount };
  }
  // 签名变了 —— 重置为 1（第一次见到这个签名算「1 次」）
  return { state: { stableStreak: 1, lastKey: key }, done: 1 >= stableCount };
}

export interface SettleOptions {
  /** 采样间隔，默认 250ms（§2.2 原文值） */
  intervalMs?: number;
  /** 连续多少次相同才算稳定，默认 12 次（≈3s，§2.2 原文值） */
  stableCount?: number;
  /**
   * 地板时长（墙钟）：即使一开始就稳定，也至少等这么久。
   * 默认 900ms —— 覆盖常见懒加载/延迟发起（实测 600ms 的 setTimeout 懒加载能被覆盖）。
   * ⚠ 这是**登记过的墙钟偏差**，见文件头「根本限制」一节。
   */
  floorMs?: number;
  /** 上限：超过就判「没 settle」，默认 15000ms */
  capMs?: number;
}

export interface SettleResult {
  settled: boolean;
  /** 最后一次观测到的签名（写进产物 meta 作可比性前置条件） */
  signature: string;
  /** 实际等了多久 */
  waitedMs: number;
  /** 轮询次数 */
  polls: number;
  /** 人话结论 */
  reason: string;
  /** 实际使用的地板时长（墙钟成分）—— 登记用，不藏在默认值里 */
  wallClockFloorMs: number;
  /**
   * ⛔ 偏离说明（determinism.md §0.2.1 要求「退回墙钟 settle 必须登记」）。
   * 非空即表示：本次 settle 依赖了墙钟成分，因为「延迟发起的内容」无法靠签名观测到。
   */
  deviation: string;
}

/** 从页面读一次签名（浏览器侧执行，必须是字符串形式的 evaluate —— tsx 的 __name 会炸） */
export async function readPageSignature(page: {
  evaluate: (fn: string) => Promise<unknown>;
}): Promise<PageSignature> {
  const raw = (await page.evaluate(`(() => {
    const imgs = Array.from(document.images);
    return {
      docHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
      imagesReady: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
      imagesTotal: imgs.length,
      fonts: document.fonts ? document.fonts.status : "unknown",
    };
  })()`)) as PageSignature;
  return raw;
}

/**
 * 轮询直到页面状态稳定，或超出上限。
 *
 * ⛔ 没 settle 时返回 `settled: false` —— **调用方必须据此拒绝落盘/出分**，
 * 不许拿一份中间态去比对（§2.2 纪律 3）。
 */
export async function waitForSettle(
  page: { evaluate: (fn: string) => Promise<unknown> },
  opts: SettleOptions = {},
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<SettleResult> {
  const intervalMs = opts.intervalMs ?? 250;
  const stableCount = opts.stableCount ?? 12;
  const floorMs = opts.floorMs ?? 900;
  const capMs = opts.capMs ?? 15_000;

  const start = Date.now();
  let state = INITIAL_SETTLE_STATE;
  let polls = 0;
  let signature = "";

  while (true) {
    const sig = await readPageSignature(page);
    polls++;
    signature = signatureKey(sig);
    const step = stepSettle(state, signature, stableCount);
    state = step.state;
    const elapsed = Date.now() - start;

    if (step.done && elapsed >= floorMs) {
      return {
        settled: true,
        signature,
        waitedMs: elapsed,
        polls,
        reason: `页面状态连续 ${state.stableStreak} 次不变（${signature}），用了 ${elapsed}ms（含墙钟地板 ${floorMs}ms）`,
        wallClockFloorMs: floorMs,
        deviation:
          "依赖墙钟地板：" +
          "延迟发起的内容（懒加载 setTimeout / 滚动触发的请求）在发起前页面签名是真的稳定的，" +
          "签名判定观察不到，只能用地板时长覆盖。签名判据只负责『到达时间不定』的那部分（解码/字体/布局收敛）。",
      };
    }
    if (elapsed >= capMs) {
      return {
        settled: false,
        signature,
        waitedMs: elapsed,
        polls,
        reason: `超出上限 ${capMs}ms 仍未稳定（最后签名 ${signature}，连续 ${state.stableStreak} 次）—— 页面可能仍在持续变化（动画/轮询/无限加载）`,
        wallClockFloorMs: floorMs,
        deviation: "未 settle：超出上限仍需继续观察",
      };
    }
    await sleep(intervalMs);
  }
}