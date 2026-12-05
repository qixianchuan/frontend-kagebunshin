import { chromium, type Browser } from "playwright-core";

/**
 * 采集/归档共用的无头浏览器启动参数。
 *
 * ## 为什么集中在这里（R61）
 *
 * 这份参数表原本在 `capture.ts` 与 `archive.ts` 各有一份（逐项相同）。
 * 本项目已经三次踩「同一判断两处实现 → 只改一处」的坑
 * （MIME 表、autoScroll、错误页判定），这是第四处。
 *
 * ## 为什么**不加** `--disable-background-timer-throttling`（R53 实测结论）
 *
 * 外部方法论建议加反节流旗标防「后台标签假死」。实测对本链路**无效**：
 *
 * | 场景 | 现状参数 | 加反节流旗标 |
 * |---|---|---|
 * | headless 前台页（rAF 推进 40 步）| 40/40 | 40/40 |
 * | 页面变成后台标签 | **5/40** | **5/40**（完全没救）|
 *
 * 那组旗标只关 **timer** 节流；rAF 在后台页被浏览器**直接停掉**（不是变慢，是不执行），
 * Chromium 没有「让后台页跑 rAF」的旗标。加了只会在注释里留一条不成立的理由。
 *
 * 风险敞口：当前是**前台单页**采集，不受影响；若将来同 context 多页并发采集会踩到。
 */
export const DEFAULT_LAUNCH_ARGS = [
  "--hide-scrollbars",
  "--font-render-hinting=none",
  "--disable-lcd-text",
  "--force-device-scale-factor=1",
  "--disable-dev-shm-usage",
  "--disable-blink-features=AutomationControlled",
  // ⛔ 确定性必需（R74）：GPU 光栅化路径会让文字抗锯齿在不同运行间微差。
  // 实测 people 9588px 页面：不加此参数时「同一产物渲染两次」差异 875 像素（3/5 次复现），
  // 加上后 3 次全部 0 差异。确定性自检（R67）会因此把分数判为不可信。
  // 代价：软件光栅略慢；但「可复现」优先于「快」。
  "--disable-gpu",
] as const;

/**
 * 启动浏览器，按 `channel` → 内置 的顺序回退。
 *
 * 回退的意义：用户机器上可能只装了 Chrome 或 Edge，也可能两者都没有（用 Playwright 自带内核）。
 * 全部失败时把每一档的错误都带上，便于定位（「无法启动浏览器」后面跟着三条具体原因）。
 */
export async function launchBrowser(channel?: string): Promise<Browser> {
  const candidates = channel ? [channel] : ["chrome", "msedge", ""];
  const errors: string[] = [];
  for (const c of candidates) {
    try {
      return await chromium.launch({
        headless: true,
        args: [...DEFAULT_LAUNCH_ARGS],
        ...(c ? { channel: c } : {}),
      });
    } catch (err) {
      errors.push(`${c || "bundled"}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
  }
  throw new Error(
    `无法启动浏览器：\n  ${errors.join("\n  ")}\n提示：装一个 Chrome，或用 --channel 指定，或执行 npx playwright install chromium`,
  );
}
