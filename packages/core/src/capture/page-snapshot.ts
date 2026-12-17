import type { Page } from "playwright-core";
import { NO_ANIM_CSS } from "./no-anim-css";

/**
 * 页面「冻结快照」准备原语（第 111 轮抽取）。
 *
 * ## 为什么需要统一
 *
 * 归档截图（`capture/archive.ts`）、镜像校验（`verify/mirror-verify.ts`）与重建校验
 * （`verify/verify.ts`）此前各自手写同一套准备动作：注入 `NO_ANIM_CSS` 冻动画/过渡、
 * 等 `<img>.decode()` 完成（防截到半张图）、等若干帧 `requestAnimationFrame` 让样式与
 * 解码结果完成绘制。任何一处顺序或步数漂移，都会把「实现差异」算成「像素差异」。
 *
 * 这里只收敛**画前准备**，不改页面导航/滚动/settle/截图；采集侧的 `NO_ANIM_CSS`
 * 注入仍保留在 `capture.ts`（它需要捕获失败并产生可见告警，不能静默吞掉）。
 */

/** 注入动画冻结样式（失败静默：截图准备不能因注入失败中断，调用方另有截图兜底） */
export async function injectFreezeStyle(page: Page): Promise<void> {
  await page.addStyleTag({ content: NO_ANIM_CSS }).catch(() => {});
}

/** 等页面内所有 `<img>` 解码完成（data:/失败的图片忽略，避免单个坏图卡住整页） */
export async function waitForImagesDecoded(page: Page): Promise<void> {
  await page
    .evaluate(() => Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => {}))))
    .catch(() => {});
}

/** 等 N 帧 requestAnimationFrame（默认 2 帧：样式/图片解码结果完成一次绘制提交） */
export async function waitForPaintFrames(page: Page, frames = 2): Promise<void> {
  if (frames <= 0) return;
  await page
    .evaluate(
      (count) =>
        new Promise<void>((resolve) => {
          const step = (left: number): void => {
            if (left <= 0) {
              resolve();
              return;
            }
            requestAnimationFrame(() => step(left - 1));
          };
          step(count);
        }),
      frames,
    )
    .catch(() => {});
}

/**
 * 截图前的统一冻结序列：注入冻结样式（可关）→ 等图片 decode → 等 2 帧绘制。
 *
 * 归档截图：`freezePageForScreenshot(page)`；
 * 镜像校验：已在滚动/settle 前注入冻结样式，调用时传 `{ injectStyle: false }`；
 * 重建校验：按原节奏只调用 `injectFreezeStyle` + `waitForImagesDecoded`（后接 settle）。
 */
export async function freezePageForScreenshot(
  page: Page,
  options: { injectStyle?: boolean; frames?: number } = {},
): Promise<void> {
  if (options.injectStyle !== false) await injectFreezeStyle(page);
  await waitForImagesDecoded(page);
  await waitForPaintFrames(page, options.frames ?? 2);
}