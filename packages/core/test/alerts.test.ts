import { describe, expect, it } from "vitest";
import { AlertCollector } from "../src/util/alerts";

describe("AlertCollector", () => {
  it("按级别与 code 收集", () => {
    const box = new AlertCollector();
    box.warn("a", "警告一");
    box.error("b", "错误一", "detail");
    expect(box.size).toBe(2);
    expect(box.all[0]).toMatchObject({ level: "warn", code: "a", message: "警告一" });
    expect(box.all[1]).toMatchObject({ level: "error", code: "b", detail: "detail" });
  });

  it("detail 未传时不产生该字段（避免 undefined 混进 JSON）", () => {
    const box = new AlertCollector();
    box.warn("a", "无 detail");
    expect("detail" in box.all[0]!).toBe(false);
  });

  it("按 code 聚合，error 优先作为代表级别", () => {
    const box = new AlertCollector();
    box.warn("x", "w1");
    box.warn("x", "w2");
    box.error("x", "e1");
    const groups = box.byCode();
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ code: "x", count: 3, level: "error" });
  });

  it("聚合结果里 error 组排在 warn 组之前", () => {
    const box = new AlertCollector();
    box.warn("w-only", "w");
    box.error("e-only", "e");
    expect(box.byCode()[0]!.code).toBe("e-only");
  });

  it("达到上限后只累加计数，不无限增长", () => {
    const box = new AlertCollector();
    for (let i = 0; i < 350; i++) box.warn("flood", `第 ${i} 条`);
    expect(box.all.length).toBe(200);
    expect(box.size).toBe(350);
    expect(box.droppedCount).toBe(150);
  });

  it("上限丢弃本身是一个信号，且不影响 hasError", () => {
    const box = new AlertCollector();
    for (let i = 0; i < 250; i++) box.warn("flood", "x");
    expect(box.droppedCount).toBeGreaterThan(0);
    expect(box.hasError).toBe(false);
    box.error("real", "真错误");
    expect(box.hasError).toBe(true);
  });

  it("空 collector 的 size/hasError/byCode 都安全", () => {
    const box = new AlertCollector();
    expect(box.size).toBe(0);
    expect(box.hasError).toBe(false);
    expect(box.byCode()).toEqual([]);
    expect(box.droppedCount).toBe(0);
  });

  it("all 是只读视图，外部拿不到内部数组引用去改", () => {
    const box = new AlertCollector();
    box.warn("a", "x");
    const snapshot = box.all;
    expect(snapshot).toHaveLength(1);
    // 再 push 不会改变已取出的快照长度之外的内容语义，但内部仍可继续增长
    box.warn("a", "y");
    expect(box.all).toHaveLength(2);
    expect(snapshot).toHaveLength(1);
  });
});
