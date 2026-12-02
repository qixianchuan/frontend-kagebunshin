import { describe, expect, it } from "vitest";
import {
  STATUS_LABEL,
  createJob,
  failureFor,
  isTerminal,
  transition,
  type JobState,
} from "../src/job-state";

describe("createJob", () => {
  it("初始为 S0、seq=0、无 steps", () => {
    const j = createJob("id1", "https://x.test");
    expect(j.status).toBe("S0");
    expect(j.seq).toBe(0);
    expect(j.steps).toEqual([]);
    expect(j.id).toBe("id1");
    expect(j.url).toBe("https://x.test");
  });
});

describe("transition · 合法路径", () => {
  it("S0→S1→S2→S3→S4 全通，seq 单调递增", () => {
    let j = createJob("x", "https://a.test");
    const seqs: number[] = [j.seq];
    for (const to of ["S1", "S2", "S3", "S4"] as const) {
      const r = transition(j, to, { message: `到 ${to}` });
      expect(r.ok, `${j.status}→${to}`).toBe(true);
      j = r.state;
      seqs.push(j.seq);
    }
    expect(seqs).toEqual([0, 1, 2, 3, 4]);
    expect(j.status).toBe("S4");
  });

  it("任意阶段都能转 FAILED", () => {
    for (const start of ["S0", "S1", "S2", "S3"] as const) {
      const j = transition(createJob("x", "https://a.test"), start === "S0" ? "FAILED" : start).state;
      // 从 start（若非 S0 需先构造到该状态）
      const base: JobState = { ...createJob("x", "https://a.test"), status: start };
      const r = transition(base, "FAILED");
      expect(r.ok, `${start}→FAILED`).toBe(true);
      expect(r.state.status).toBe("FAILED");
      void j;
    }
  });
});

describe("transition · 非法路径必须被拒（防止状态撕裂）", () => {
  it("跳级（S0→S3）被拒", () => {
    const r = transition(createJob("x", "https://a.test"), "S3");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("非法转移");
    expect(r.state.status).toBe("S0"); // 原状态不变
  });

  it("回退（S2→S1）被拒", () => {
    const base: JobState = { ...createJob("x", "https://a.test"), status: "S2" };
    const r = transition(base, "S1");
    expect(r.ok).toBe(false);
  });

  it("终态后任何转移都被拒（S4→S1）", () => {
    const base: JobState = { ...createJob("x", "https://a.test"), status: "S4" };
    const r = transition(base, "S1");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("终态");
  });

  it("FAILED 是终态，不能再转", () => {
    const base: JobState = { ...createJob("x", "https://a.test"), status: "FAILED" };
    expect(transition(base, "S1").ok).toBe(false);
    expect(isTerminal("FAILED")).toBe(true);
  });
});

describe("transition · 纯函数性", () => {
  it("不修改入参", () => {
    const j = createJob("x", "https://a.test");
    const before = JSON.stringify(j);
    transition(j, "S1", { message: "改" });
    expect(JSON.stringify(j)).toBe(before);
  });

  it("patch 被合并进新状态", () => {
    const r = transition(createJob("x", "https://a.test"), "S1", {
      message: "采集中",
      singlePage: true,
    });
    expect(r.state.message).toBe("采集中");
    expect(r.state.singlePage).toBe(true);
  });

  it("id 与 url 不会被 patch 覆盖", () => {
    const r = transition(createJob("fixed-id", "https://a.test"), "S1", {
      // @ts-expect-error 故意传非法字段，验证被 Omit 排除后仍不生效
      id: "hacked",
    });
    expect(r.state.id).toBe("fixed-id");
  });
});

describe("STATUS_LABEL", () => {
  it("每个状态都有中文标签", () => {
    for (const s of ["S0", "S1", "S2", "S3", "S4", "FAILED"] as const) {
      expect(STATUS_LABEL[s]).toBeTruthy();
    }
    expect(STATUS_LABEL.S4).toBe("已完成");
  });
});

describe("failureFor · 每条出路必须具体（不能笼统「请重试」）", () => {
  it("采集失败给出「换静态页」降级出路", () => {
    const f = failureFor("capture", "CAPTURE_FAILED", "页面打不开")!;
    expect(f.reason).toBe("页面打不开");
    expect(f.actionRetry).toBeTruthy();
    expect(f.actionFallback).toContain("静态页面");
  });

  it("生成失败的重试说明「会重新采集」（前端确实会重新提交）", () => {
    const f = failureFor("build", "BUILD_FAILED", "直译异常")!;
    expect(f.actionRetry).toContain("重新采集");
    expect(f.actionFallback).toContain("换一个页面");
  });

  it("比对失败的兜底是「回输入页换更简单的页面」（前端不会假装能跳过评分）", () => {
    const f = failureFor("verify", "VERIFY_FAILED", "比对超时")!;
    expect(f.actionFallback).toContain("更简单");
  });

  it("三种阶段的出路互不相同", () => {
    const a = failureFor("capture", "a", "x")!.actionFallback;
    const b = failureFor("build", "b", "x")!.actionFallback;
    const c = failureFor("verify", "c", "x")!.actionFallback;
    expect(new Set([a, b, c]).size).toBe(3);
  });
});

describe("transition · 同状态更新（SSE 需要）", () => {
  it("S3→S3 只刷消息，不判非法（实测吞掉「生成完成」消息的 bug）", () => {
    const base: JobState = { ...createJob("x", "https://a.test"), status: "S3" };
    const r = transition(base, "S3", { message: "比对中…" });
    expect(r.ok).toBe(true);
    expect(r.state.status).toBe("S3");
    expect(r.state.message).toBe("比对中…");
  });

  it("同状态更新时 seq 仍递增（SSE 靠它推增量）", () => {
    const base: JobState = { ...createJob("x", "https://a.test"), status: "S3", seq: 5 };
    expect(transition(base, "S3", { message: "x" }).state.seq).toBe(6);
  });

  it("终态不允许同状态更新（S4→S4 仍拒绝）", () => {
    const base: JobState = { ...createJob("x", "https://a.test"), status: "S4" };
    expect(transition(base, "S4", { message: "x" }).ok).toBe(false);
  });
});
