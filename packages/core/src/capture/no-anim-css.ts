/**
 * 冻结 CSS 动画/过渡的样式（采集与渲染两侧**共用同一份**）。
 *
 * ## 为什么抽成共享模块（R73）
 *
 * 原先这段常量只在 `capture.ts` 里。R73 给 `verify.ts` 补冻结时，如果各写一份，
 * 就成了本会话第 6 次「同一判断两处实现」—— 而这次的后果特别隐蔽：
 * 两侧冻结规则不一致会**让差异里混进「冻结不一致」的成分**，而门报的是「还原度」。
 *
 * ## 与 `freeze-autoplay.ts` 的分工（两者必须一起用）
 *
 * - 本文件：冻 **CSS 驱动的**动画（`animation` / `transition`）—— 浏览器时间线上的
 * - `freeze-autoplay.ts`：冻 **JS 定时器驱动的**（Swiper autoplay 等）—— 页面 JS 时间线上的
 *
 * ⛔ 只做前者会漏 JS 轮播（实测 people 双峰 92.3↔96.5 的根因）；
 * ⛔ 只做后者会漏 CSS 动画。两者是同一件事的两半。
 */
export const NO_ANIM_CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}`;
