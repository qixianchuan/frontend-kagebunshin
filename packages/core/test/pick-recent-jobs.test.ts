import { describe, expect, it } from "vitest";
// @ts-expect-error -- 纯 JS 的 .mjs 工具，无类型声明
import { pickRecentJobs } from "../../../scripts/lib/pick-recent-jobs.mjs";

/**
 * 产物新鲜度筛选（R52）。
 * 源自外部方法论 gate-failure-modes §1.9：链条上少跑一步，绿灯就是过期的。
 * 实测本仓库 371 个历史产物横跨多版本，全扫的 OK 不代表当前代码。
 */
const HOUR = 3600_000;
const T0 = 1_700_000_000_000;

describe("pickRecentJobs", () => {
  it("全量模式返回全部（旧行为）", () => {
    const r = pickRecentJobs(
      [{ id: "a", mtimeMs: T0 }, { id: "b", mtimeMs: T0 - 100 * HOUR }],
      { all: true },
    );
    expect(r.picked).toEqual(["a", "b"]);
    expect(r.skipped).toBe(0);
  });

  it("默认模式：最新一代 + 最近 N 个取并集，跳过陈旧", () => {
    const jobs = [
      { id: "old1", mtimeMs: T0 - 200 * HOUR },
      { id: "old2", mtimeMs: T0 - 150 * HOUR },
      { id: "same1", mtimeMs: T0 - 10 * 60_000 },
      { id: "same2", mtimeMs: T0 - 5 * 60_000 },
      { id: "newest", mtimeMs: T0 },
    ];
    const r = pickRecentJobs(jobs, { recentCount: 3 });
    // 最新一代（1 小时内）= same1, same2, newest；最近 3 个也是它们
    expect(r.picked.sort()).toEqual(["newest", "same1", "same2"]);
    expect(r.skipped).toBe(2);
    expect(r.reason).toContain("跳过 2 个陈旧产物");
  });

  it("跨代时仍补最近 N 个（不会只看最新一次）", () => {
    // 只有 1 个新产物，但另外 4 个是 2 小时前的上一轮——都要带上
    const jobs = [
      { id: "prev1", mtimeMs: T0 - 2 * HOUR },
      { id: "prev2", mtimeMs: T0 - 2 * HOUR },
      { id: "fresh", mtimeMs: T0 },
      { id: "ancient", mtimeMs: T0 - 500 * HOUR },
    ];
    const r = pickRecentJobs(jobs, { recentCount: 3 });
    expect(r.picked).toContain("fresh");
    expect(r.picked).toContain("prev1");
    expect(r.picked).toContain("prev2");
    expect(r.picked).not.toContain("ancient");
  });

  it("全部近期时全扫（不无故缩小范围）", () => {
    const r = pickRecentJobs(
      [{ id: "a", mtimeMs: T0 }, { id: "b", mtimeMs: T0 - HOUR }],
      { recentCount: 5 },
    );
    expect(r.picked.sort()).toEqual(["a", "b"]);
    expect(r.skipped).toBe(0);
    expect(r.reason).toContain("都是近期");
  });

  it("空列表与非法项不崩", () => {
    expect(pickRecentJobs([]).picked).toEqual([]);
    const r = pickRecentJobs([
      { id: "ok", mtimeMs: T0 },
      { id: "", mtimeMs: T0 },
      { id: "nan", mtimeMs: NaN },
      null,
    ] as never);
    expect(r.picked).toEqual(["ok"]);
  });
});
