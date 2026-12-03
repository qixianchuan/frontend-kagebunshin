import { describe, expect, it } from "vitest";
import { summarizeHealthRows, type HealthRow } from "../src/verify/health";

/** 汇总口径：未测量不能当成 0 分（审计 R39） */
const row = (id: string, fidelity: number, error?: string): HealthRow => ({
  id,
  url: `https://${id}.example.com`,
  text: fidelity,
  charCoverage: fidelity,
  svg: null,
  img: null,
  interactive: null,
  fidelity,
  deficits: [],
  ...(error ? { error } : {}),
});

describe("summarizeHealthRows", () => {
  it("全部成功：平均值 + 成功/失败计数", () => {
    const s = summarizeHealthRows([row("a", 90), row("b", 100)], 0.8);
    expect(s).toEqual({ avgFidelity: 95, belowThreshold: 0, tested: 2, failed: 0 });
  });

  it("部分失败：平均值只算成功样本，失败单列", () => {
    const s = summarizeHealthRows([row("a", 90), row("b", 0, "采集失败"), row("c", 70)], 0.8);
    expect(s.avgFidelity).toBe(80);
    expect(s.tested).toBe(2);
    expect(s.failed).toBe(1);
    expect(s.belowThreshold).toBe(1); // c=70 < 80
  });

  it("全部失败：avgFidelity=null（不是 0），tested=0", () => {
    const s = summarizeHealthRows([row("a", 0, "不可达"), row("b", 0, "超时")], 0.8);
    expect(s.avgFidelity).toBeNull();
    expect(s.tested).toBe(0);
    expect(s.failed).toBe(2);
    expect(s.belowThreshold).toBe(0);
  });

  it("空列表：null + 0/0", () => {
    expect(summarizeHealthRows([], 0.8)).toEqual({ avgFidelity: null, belowThreshold: 0, tested: 0, failed: 0 });
  });
});

describe("health 行的 feasibility 字段（R52）", () => {
  it("row 可携带 feasibility，汇总不受影响", () => {
    const rows: HealthRow[] = [
      { id: "a", url: "u", text: 90, charCoverage: 90, svg: null, img: null, interactive: null, fidelity: 90, deficits: [], feasibility: "good" },
      { id: "b", url: "u", text: 0, charCoverage: 0, svg: null, img: null, interactive: null, fidelity: 0, deficits: [], error: "采集失败" },
      { id: "c", url: "u", text: 95, charCoverage: 95, svg: null, img: null, interactive: null, fidelity: 95, deficits: [], feasibility: "poor" },
    ];
    const s = summarizeHealthRows(rows, 0.8);
    expect(s.tested).toBe(2);
    expect(s.failed).toBe(1);
    expect(s.avgFidelity).toBe(92.5); // (90+95)/2 = 92.5，保留一位小数不取整
  });
});
