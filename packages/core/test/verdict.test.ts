import { describe, expect, it } from "vitest";
import { GATE1_MIN_SCORE, judgeRow, type VerdictInput } from "../src/verify/verdict";

/**
 * e2e 判定规则单测。
 *
 * 这些规则原先内联在 scripts/e2e.ts 的 if-else 链里，只能靠「跑 6 个真站点 1.5 分钟」
 * 验证，且受网络波动干扰 —— 等于没有回归保护。抽成纯函数后在这里精确锁住。
 *
 * 最关键的一条：**退化超过容差必须 FAIL**。
 * 旧实现是 `Math.abs(delta) > tol → WARN`，一个 99.2 → 96.0 的退化会让门禁通过。
 */

const base: VerdictInput = {
  delta: 0,
  tolerance: 1.5,
  nameOk: true,
  missingCount: 0,
  score: 98,
  mobileStatus: "PASS",
  mobileDelta: 0,
  mobileTolerance: 1.5,
};

const run = (patch: Partial<VerdictInput>) => judgeRow({ ...base, ...patch });

describe("judgeRow · 基线比对", () => {
  it("容差内（含边界）→ PASS", () => {
    expect(run({ delta: -1.5 }).status).toBe("PASS");
    expect(run({ delta: 1.5 }).status).toBe("PASS");
    expect(run({ delta: 0.3 }).status).toBe("PASS");
  });

  it("退化超容差 → FAIL（旧实现只 WARN，真退化会被放行）", () => {
    const v = run({ delta: -1.6 });
    expect(v.status).toBe("FAIL");
    expect(v.note).toContain("退化");
    expect(v.note).toContain("-1.6");
  });

  it("高于基线超容差 → WARN 而不是 FAIL（提升不是缺陷，只是基线过期）", () => {
    const v = run({ delta: 2.0 });
    expect(v.status).toBe("WARN");
    expect(v.note).toContain("高于基线");
    expect(v.note).toContain("基线过期");
  });

  it("无基线（delta=null）→ PASS（只做绝对 Gate 判定）", () => {
    expect(run({ delta: null }).status).toBe("PASS");
  });

  it("逐站容差生效：people 容差 3.5 时 -3.0 仍 PASS", () => {
    expect(run({ delta: -3.0, tolerance: 3.5 }).status).toBe("PASS");
    expect(run({ delta: -3.6, tolerance: 3.5 }).status).toBe("FAIL");
  });
});

describe("judgeRow · 结构性失败优先于分数", () => {
  it("命名不符 → FAIL，且备注带期望/实际", () => {
    const v = run({ nameOk: false, nameDetail: "期望 index.html，实际 guide.html" });
    expect(v.status).toBe("FAIL");
    expect(v.note).toContain("期望 index.html");
  });

  it("引用缺失 → FAIL，且备注带样例（最多 3 个）", () => {
    const v = run({ missingCount: 5, missingSamples: ["a.css", "b.js", "c.png", "d.woff"] });
    expect(v.status).toBe("FAIL");
    expect(v.note).toContain("引用缺失 5");
    expect(v.note).toContain("a.css");
    expect(v.note).not.toContain("d.woff"); // 只拼前 3 个
  });

  it("结构问题与退化同时存在时，报结构问题（更能解释原因）", () => {
    const v = run({ nameOk: false, nameDetail: "期望 x.html，实际 y.html", delta: -9 });
    expect(v.status).toBe("FAIL");
    expect(v.note).toContain("文件名不符");
  });

  it("低于 Gate 1 判 FAIL（与基线无关的绝对底线）", () => {
    expect(run({ score: GATE1_MIN_SCORE - 0.1, delta: 0 }).status).toBe("FAIL");
    expect(run({ score: GATE1_MIN_SCORE, delta: 0 }).status).toBe("PASS");
  });
});

describe("judgeRow · 移动端（次要口径）", () => {
  it("移动端 ERROR：记 mobileNote，桌面正常时整行 WARN", () => {
    const v = run({ mobileStatus: "ERROR", mobileNote: "移动端失败：timeout" });
    expect(v.status).toBe("WARN");
    expect(v.note).toContain("timeout");
  });

  it("移动端退化超容差：记 mobileNote，桌面正常时整行 WARN", () => {
    const v = run({ mobileDelta: -4, mobileTolerance: 1.5 });
    expect(v.status).toBe("WARN");
    expect(v.mobileStatus).toBe("WARN");
    expect(v.note).toContain("移动端退化");
  });

  it("移动端高于基线超容差：记 mobileNote", () => {
    const v = run({ mobileDelta: 3, mobileTolerance: 1.5 });
    expect(v.status).toBe("WARN");
    expect(v.note).toContain("基线过期");
  });

  // ⚠️ 假绿回归（R45）：移动端是次要口径，绝不能把桌面的 FAIL 降级成 WARN
  it("桌面低于 Gate1 + 移动端退化 → 仍是 FAIL（移动端不降级）", () => {
    const v = run({ score: 50, mobileDelta: -4, mobileTolerance: 1.5 });
    expect(v.status).toBe("FAIL");
    expect(v.note).toContain("Gate 1");
    expect(v.mobileStatus).toBe("WARN");
    expect(v.mobileNote).toContain("移动端退化");
  });

  it("桌面退化超容差 + 移动端 ERROR → 仍是 FAIL", () => {
    const v = run({ delta: -5, tolerance: 1.5, mobileStatus: "ERROR" });
    expect(v.status).toBe("FAIL");
    expect(v.note).toContain("退化");
  });

  it("桌面健康 + 移动端退化 → WARN（主因为移动端）", () => {
    const v = run({ score: 99, mobileDelta: -3, mobileTolerance: 1.5 });
    expect(v.status).toBe("WARN");
    expect(v.note).toContain("移动端退化");
  });

  it("移动端正常 → mobileStatus 保持 PASS", () => {
    const v = run({ mobileDelta: -0.2 });
    expect(v.status).toBe("PASS");
    expect(v.mobileStatus).toBe("PASS");
    expect(v.mobileNote).toBe("");
  });
});

describe("judgeRow · 素材我方失败（外部 404 不算）", () => {
  it("我方失败 1/14 → WARN（少量，可能是瞬时抖动）", () => {
    const v = run({ assetOurs: 1, assetTotal: 14 });
    expect(v.status).toBe("WARN");
    expect(v.note).toContain("素材我方失败 1/14");
  });

  it("我方失败占比 >20% 且 ≥3 个 → FAIL（大面积下载故障）", () => {
    const v = run({ assetOurs: 5, assetTotal: 10 });
    expect(v.status).toBe("FAIL");
    expect(v.note).toContain("50%");
  });

  it("只有 2 个我方失败即使占比高 → WARN（不误判为下载层整体故障）", () => {
    // 2/5 = 40%，但绝对数少，更可能是偶发；判 WARN 让人看一眼而不是拦住
    const v = run({ assetOurs: 2, assetTotal: 5 });
    expect(v.status).toBe("WARN");
  });

  it("我方 0 失败 → PASS（apple 的 9 个源站 404 不计入）", () => {
    const v = run({ assetOurs: 0, assetTotal: 176 });
    expect(v.status).toBe("PASS");
  });
});
