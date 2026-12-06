/**
 * 冻结 JS 驱动的轮播/跑马灯（R79）。
 *
 * ## 这个文件解决什么
 *
 * 采集时会出现「截图与 DOM 不属于同一帧」，导致还原度分数虚低：
 * 截图里是轮播第 N 帧，DOM 里记的已是第 N+1 帧，产物自然对不上。
 *
 * 实测（people 首页移动端，2026-12-06）：同一份代码重建三份快照，
 * 得分 96.1 / 92.9 / 93.1。像素取证显示两份低分快照的源截图与 DOM
 * 分别匹配**不同的轮播素材**，而 96.1 那份匹配同一张。
 * 单是这处跨帧，首屏就多出 370,482 个差异像素。
 *
 * ## 为什么 CSS 冻结不够（R73 已试过，本次重新定位了原因）
 *
 * `NO_ANIM_CSS` 冻的是 `animation` / `transition`，即浏览器时间线上的动画。
 * people 的两处运动都不走 CSS 动画：
 *
 * | 运动源 | 容器 | 实现方式 | 单次差异 |
 * |---|---|---|---|
 * | 跑马灯 | `.news-content` | rAF 每帧写内联 `transform: translateX()`，约 30px/s | ~3,000px |
 * | 轮播 | `.swiper-wrapper` | **把 slide 节点重新 append 到尾部、重写 class 编号（slide-0..6 轮转）**，配合 `left` 位移 | ~491,000px |
 *
 * ⚠ 轮播这条最容易误判：它**不换 `img.src`、也不用 `transform`**。
 * 实测过三种看似合理的手段，全部抓不到它：
 *   - 监听 `src` / `srcset` 属性 → 抓不到（换帧时图片节点被整体搬走，属性没变）
 *   - 冻结 `transform` → 抓不到（它改的是 `left`）
 *   - 只冻结父容器 `left` → 只冻住位移，子节点重排照旧
 *
 * ## 因此本实现用两条互补的手段
 *
 * 1. **样式表 `!important` 锁几何**：锁住运动容器的 `transform` / `left`。
 *    ⚠ 必须是**样式表**里的 `!important`，不能是 `el.style.setProperty(..., 'important')`。
 *    后者属于内联声明，页面的 `el.style.transform = ...` 会把它连值一起改写掉
 *    —— 实测该写法完全无效（探针 15/17），换成样式表后立即生效。
 *
 * 2. **MutationObserver 回滚子节点顺序**：轮播换帧时把 slide 重排，
 *    观察器发现顺序变了就按冻结时刻的顺序 append 回去。
 *    这是唯一能覆盖「DOM 重排型」轮播的手段。
 *
 * ## 实测效果（people 移动端，连拍 8 张、跨越 3.6s 轮播周期）
 *
 * | 组别 | 与第 1 张的差异 |
 * |---|---|
 * | 不冻结 | 494,464 ~ 494,731px |
 * | 本实现 | 0 / 268 / 268 / 268 / 321 / 310 / 310px |
 *
 * 残余 268~321px 来自 class 编号本身（`slide-0` → `slide-1`）被重写后
 * 命中了不同的选择器，面积远小于轮播帧差异，且不再随轮播累积。
 * 这部分不影响「截图与 DOM 同帧」这个目标 —— 那是同一次采集内的稳定偏移，
 * 不是跨帧漂移。
 *
 * ## 边界（必须一起读）
 *
 * - 这是**采集期**的冻结，只用于让截图与 DOM 对齐。
 *   它改变不了源站本身在两次采集之间换了内容。
 * - 冻结发生在 `settle` **之后**：先让页面自然加载完，再冻住运动元素。
 *   顺序反了会把懒加载也一起冻在半途。
 * - 冻结失败不阻断采集，但要如实告警（见 `freezeAutoplay` 的返回值）。
 * - 它不改变评分口径、更不碰基线。跨帧消除了，分数该是多少还是多少。
 */

/** 注入页面的冻结脚本。自包含字符串：要过 `page.evaluate`，不能引用外部常量。 */
export const FREEZE_AUTOPLAY_SCRIPT = `(async () => {
  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  // ---- 第一步：按行为发现「谁在动」 ----
  // 不猜选择器、不绑定具体轮播库：任何在 1.2s 内几何或子节点顺序变过的容器都算。
  // 这个窗口必须覆盖一个轮播周期（主流轮播 2~5s），太短会漏掉「3s 才换一次」的图片轮播
  // —— 实测 200ms 窗口下捕获数为 0，而换帧照旧发生。
  const all = Array.from(document.querySelectorAll("*"));
  const geoOf = function (el) {
    const cs = getComputedStyle(el);
    return cs.transform + "|" + cs.left + "|" + cs.top;
  };
  const geo1 = all.map(geoOf);
  const childOrder = all.map(function (el) {
    return Array.from(el.children).map(function (c) { return c; });
  });

  const movedGeo = new Set();
  const movedChild = new Set();
  let prevGeo = geo1;
  let prevChild = childOrder;
  for (let round = 0; round < 8; round++) {
    await sleep(150);
    const nowGeo = all.map(geoOf);
    const nowChild = all.map(function (el) {
      return Array.from(el.children);
    });
    for (let i = 0; i < all.length; i++) {
      if (nowGeo[i] !== prevGeo[i]) movedGeo.add(i);
      const a = prevChild[i], b = nowChild[i];
      if (a.length !== b.length || a.some(function (el, k) { return el !== b[k]; })) movedChild.add(i);
    }
    prevGeo = nowGeo;
    prevChild = nowChild;
  }

  // ---- 第二步：锁几何 + 回滚子节点顺序 ----
  const rules = [];
  let tagN = 0;
  const observers = [];
  let rollbacks = 0;

  all.forEach(function (el, i) {
    const lockGeo = movedGeo.has(i);
    const lockChild = movedChild.has(i);
    if (!lockGeo && !lockChild) return;

    const key = "k" + (++tagN);
    el.setAttribute("data-kage-freeze", key);

    if (lockGeo) {
      const cs = getComputedStyle(el);
      const decls = ["transition:none !important", "animation:none !important"];
      if (cs.transform !== "none") decls.push("transform:" + cs.transform + " !important");
      // left/top 只在定位元素上有意义，static 元素锁了会改变布局
      if (cs.position !== "static") {
        if (cs.left !== "auto") decls.push("left:" + cs.left + " !important");
        if (cs.top !== "auto") decls.push("top:" + cs.top + " !important");
      }
      rules.push('[data-kage-freeze="' + key + '"]{' + decls.join(";") + '}');
    }

    if (lockChild) {
      const order = Array.from(el.children);
      const mo = new MutationObserver(function () {
        const cur = Array.from(el.children);
        const same = cur.length === order.length && cur.every(function (c, k) { return c === order[k]; });
        if (same) return;
        // 先断开再回滚，否则回滚动作本身会再次触发观察器，形成递归
        mo.disconnect();
        order.forEach(function (c) { el.appendChild(c); });
        mo.observe(el, { childList: true });
        rollbacks++;
      });
      mo.observe(el, { childList: true });
      observers.push(mo);
    }
  });

  if (rules.length) {
    const st = document.createElement("style");
    st.id = "kage-freeze-autoplay";
    st.textContent = rules.join("\\n");
    document.head.appendChild(st);
  }

  // 给观察器一个工作窗口，把冻结前已排队的换帧吃掉
  await sleep(400);
  const settled = rollbacks;

  return {
    frozenGeo: movedGeo.size,
    frozenChild: movedChild.size,
    rules: rules.length,
    observers: observers.length,
    rollbacks: settled,
  };
})()`;

export interface FreezeAutoplayResult {
  /** 被锁定几何的元素数 */
  frozenGeo: number;
  /** 被回滚子节点顺序的容器数 */
  frozenChild: number;
  /** 注入的 CSS 规则条数 */
  rules: number;
  /** 已生效的观察器数 */
  observers: number;
  /** 冻结窗口内回滚了几次（>0 证明轮播确实在跑且被拦下） */
  rollbacks: number;
}

/**
 * 冻结页面上的 JS 轮播/跑马灯。
 *
 * 调用时机：**settle 之后、截图之前**。反了会把懒加载冻在半途。
 *
 * 返回 null 表示冻结脚本执行失败（页面可能已导航、或 getComputedStyle 被限制）——
 * 调用方应记一条告警而不是静默继续，否则跨帧会悄悄污染分数。
 */
export async function freezeAutoplay(page: {
  evaluate: (fn: string) => Promise<unknown>;
}): Promise<FreezeAutoplayResult | null> {
  try {
    const r = (await page.evaluate(FREEZE_AUTOPLAY_SCRIPT)) as FreezeAutoplayResult;
    if (!r || typeof r.rules !== "number") return null;
    return r;
  } catch {
    return null;
  }
}

/**
 * 判定冻结结果是否值得记录一条告警。
 *
 * 纯函数，便于单测。
 *
 * 判据：**发现过运动元素**（frozenGeo + frozenChild > 0）却一条规则都没注入，
 * 或者根本没发现任何运动 —— 前者说明注入失败，后者可能只是这个页面本来就没有轮播。
 * 两种情况都不是错误，但都该让人知道「这次没有冻到东西」。
 */
export function freezeVerdict(r: FreezeAutoplayResult | null): {
  ok: boolean;
  reason: string;
} {
  if (!r) return { ok: false, reason: "冻结脚本执行失败（页面可能已导航）" };
  const found = r.frozenGeo + r.frozenChild;
  if (found === 0) return { ok: true, reason: "未发现持续运动的元素（页面可能没有轮播）" };
  if (r.rules === 0 && r.observers === 0) {
    return { ok: false, reason: `发现 ${found} 个运动元素但一条规则都没生效` };
  }
  return {
    ok: true,
    reason:
      `锁定几何 ${r.frozenGeo} 个、回滚子节点顺序 ${r.frozenChild} 个` +
      `（冻结窗口内已拦截 ${r.rollbacks} 次换帧）`,
  };
}
