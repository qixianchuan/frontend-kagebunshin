import { describe, expect, it } from "vitest";
import {
  stepSettle,
  signatureKey,
  waitForSettle,
  INITIAL_SETTLE_STATE,
  type PageSignature,
} from "../src/util/settle";

/**
 * 状态化 settle（R72，verification-gates §2.2）。
 * 「等多久」是未登记的熵源；判据必须是页面状态。
 *
 * ⛔ 实测发现的根本限制：纯签名稳定会 settle 太早（600ms 懒加载在 349ms 就判稳定）。
 * 因此实现 = 墙钟地板 + 签名稳定，且偏差必须显式登记（§0.2.1）。
 */

const sig = (over: Partial<PageSignature> = {}): PageSignature => ({
  docHeight: 900,
  imagesReady: 0,
  imagesTotal: 0,
  fonts: "loaded",
  ...over,
});

describe("signatureKey（R72）", () => {
  it("编码文档高 / 图片就绪 / 字体状态", () => {
    expect(signatureKey(sig())).toBe("h900|img0/0|fonts:loaded");
    expect(signatureKey(sig({ docHeight: 4627, imagesReady: 14, imagesTotal: 14 }))).toBe("h4627|img14/14|fonts:loaded");
  });
});

describe("stepSettle 纯函数（R72）", () => {
  it("连续相同 key 累加，达到 stableCount 时 done", () => {
    let st = INITIAL_SETTLE_STATE;
    let r = stepSettle(st, "A", 3);
    expect(r.done).toBe(false);
    st = r.state;
    r = stepSettle(st, "A", 3);
    expect(r.done).toBe(false);
    st = r.state;
    r = stepSettle(st, "A", 3);
    expect(r.done).toBe(true); // 第 3 次相同
    expect(r.state.stableStreak).toBe(3);
  });

  it("key 变了就重置（不累加）", () => {
    let r = stepSettle(INITIAL_SETTLE_STATE, "A", 5);
    r = stepSettle(r.state, "A", 5);
    expect(r.state.stableStreak).toBe(2);
    r = stepSettle(r.state, "B", 5); // 变了
    expect(r.state.stableStreak).toBe(1);
    expect(r.done).toBe(false);
  });

  it("stableCount=1 时首次即 done", () => {
    expect(stepSettle(INITIAL_SETTLE_STATE, "A", 1).done).toBe(true);
  });
});

describe("waitForSettle 集成（R72）", () => {
  /** 造一个按脚本变化签名的假页面 */
  const fakePage = (sequence: PageSignature[]) => {
    let i = 0;
    return {
      evaluate: async (): Promise<unknown> => {
        const s = sequence[Math.min(i, sequence.length - 1)]!;
        i++;
        return s;
      },
    };
  };

  it("页面稳定后返回 settled=true，且带签名与偏离登记", async () => {
    const page = fakePage([sig({ imagesTotal: 1, imagesReady: 0 }), sig({ imagesTotal: 1, imagesReady: 1 }), sig({ imagesTotal: 1, imagesReady: 1 }), sig({ imagesTotal: 1, imagesReady: 1 }), sig({ imagesTotal: 1, imagesReady: 1 })]);
    const r = await waitForSettle(page as never, { intervalMs: 0, stableCount: 3, floorMs: 0, capMs: 1000 }, async () => {});
    expect(r.settled).toBe(true);
    expect(r.signature).toBe("h900|img1/1|fonts:loaded");
    expect(r.wallClockFloorMs).toBe(0);
    expect(r.deviation).toContain("墙钟地板"); // 偏差必须登记
  });

  it("⛔ 一直不稳定时返回 settled=false（不许拿中间态去比对）", async () => {
    let n = 0;
    const page = { evaluate: async (): Promise<unknown> => sig({ docHeight: 900 + n++ }) }; // 每次都不同
    const r = await waitForSettle(page as never, { intervalMs: 0, stableCount: 3, floorMs: 0, capMs: 50 }, async () => {});
    expect(r.settled).toBe(false);
    expect(r.reason).toContain("超出上限");
  });

  it("未 settle 的 deviation 也要写明", async () => {
    let n = 0;
    const page = { evaluate: async (): Promise<unknown> => sig({ docHeight: 900 + n++ }) };
    const r = await waitForSettle(page as never, { intervalMs: 0, stableCount: 3, floorMs: 0, capMs: 20 }, async () => {});
    expect(r.deviation).toContain("未 settle");
  });

  it("地板时长生效：即使立刻稳定也要等过地板", async () => {
    const page = fakePage([sig(), sig(), sig(), sig()]);
    const r = await waitForSettle(page as never, { intervalMs: 5, stableCount: 2, floorMs: 30, capMs: 2000 }, (ms) => new Promise((res) => setTimeout(res, ms)));
    expect(r.settled).toBe(true);
    expect(r.waitedMs).toBeGreaterThanOrEqual(30);
  });
});
