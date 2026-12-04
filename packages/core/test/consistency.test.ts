import { describe, expect, it } from "vitest";
import { compareCaptures } from "../src/verify/consistency";
import type { CaptureResult, KageNode } from "../src/ir/schema";

/**
 * 双抓一致性（R68）。
 * 依据 scope-and-fingerprint §2 步骤 2：判级树把「双抓内容级差异」列为 D 类信号。
 * 本仓原先所有可做性信号都来自一次采集，这个问题从来没被问过。
 */

const node = (o: Partial<KageNode> & { rect?: [number, number, number, number] }): KageNode =>
  ({ id: "n", parent: null, depth: 0, tag: "div", style: {}, rect: [0, 0, 100, 20], ...o }) as KageNode;

const cap = (nodes: KageNode[]): CaptureResult =>
  ({ nodes, risks: [], meta: {}, stats: {} } as unknown as CaptureResult);

describe("compareCaptures · 双抓一致性（R68）", () => {
  it("完全一致 → identical", () => {
    const nodes = [
      node({ id: "1", tag: "h1", depth: 0, text: "Title" }),
      node({ id: "2", tag: "p", depth: 1, parent: 0, text: "Body text" }),
    ];
    const r = compareCaptures(cap(nodes), cap(nodes));
    expect(r.verdict).toBe("identical");
    expect(r.textDriftRatio).toBe(0);
    expect(r.sameStructure).toBe(true);
  });

  it("结构变了 → content（D 类信号）", () => {
    const a = [node({ id: "1", tag: "div", depth: 0, text: "A" })];
    const b = [
      node({ id: "1", tag: "div", depth: 0, text: "A" }),
      node({ id: "2", tag: "section", depth: 1, parent: 0, text: "B" }),
    ];
    const r = compareCaptures(cap(a), cap(b));
    expect(r.sameStructure).toBe(false);
    expect(r.verdict).toBe("content");
    expect(r.reason).toContain("结构签名变了");
  });

  it("结构变了但文本没变 → 仍判 content（M1 变异实测：只看文本会漏）", () => {
    // A/B 也可能只换结构不换文案（比如版式实验）；只看文本会放过这一类
    const a = [node({ id: "1", tag: "div", depth: 0, text: "同样的文案" })];
    const b = [
      node({ id: "1", tag: "div", depth: 0, text: "同样的文案" }),
      node({ id: "2", tag: "aside", depth: 1, parent: 0, text: "" }),
    ];
    const r = compareCaptures(cap(a), cap(b));
    expect(r.textDriftRatio).toBe(0); // 文本确实没变
    expect(r.sameStructure).toBe(false); // 但结构变了
    expect(r.verdict).toBe("content"); // 仍必须判 content
  });

  it("小样本（<50 段）不该用比例判据（M3 变异实测：50% 也放过）", () => {
    // 只有 3 个文本段，其中 2 个变了（66%）—— 比例判据会放过，绝对条数不会
    const mk = (t1: string, t2: string) => [
      node({ id: "1", tag: "h1", depth: 0, text: "固定标题" }),
      node({ id: "2", tag: "p", depth: 1, parent: 0, text: t1 }),
      node({ id: "3", tag: "p", depth: 2, parent: 0, text: t2 }),
    ];
    const r = compareCaptures(cap(mk("正文甲", "正文乙")), cap(mk("正文丙", "正文丁")));
    expect(r.verdict).toBe("content"); // 2 条真实内容变化，不能当噪声
  });

  it("小页面（3 段）里 1 处 token 变化 → token（比例是 33%，但绝对条数判据要放过）", () => {
    // 这条专门锁「小样本用绝对条数」：若退回纯比例（33% > 2%）会被误判 content。
    const mk = (t: string) => [
      node({ id: "1", tag: "h1", depth: 0, text: "标题" }),
      node({ id: "2", tag: "p", depth: 1, parent: 0, text: "正文保持不变" }),
      node({ id: "3", tag: "span", depth: 2, parent: 0, text: t }),
    ];
    const r = compareCaptures(cap(mk("abc123def456")), cap(mk("789fed654cba")));
    expect(r.textDriftRatio).toBeGreaterThan(0.3); // 比例很大
    expect(r.verdict).toBe("token"); // 但只有 1 条且像 token → 不判 D
  });

  it("文案大改（同一结构）→ content（A/B 分桶型）", () => {
    const mk = (t: string) => [node({ id: "1", tag: "h1", depth: 0, text: t })];
    const r = compareCaptures(cap(mk("限时优惠 立即购买")), cap(mk("欢迎回来 会员专享")));
    expect(r.verdict).toBe("content");
    expect(r.textDriftRatio).toBe(1);
  });

  it("少量 token 形态差异 → token（不是内容级，不该判 D）", () => {
    const mk = (t: string) => [
      node({ id: "1", tag: "h1", depth: 0, text: "欢迎" }),
      node({ id: "2", tag: "span", depth: 1, parent: 0, text: t }),
    ];
    // 两次只有 nonce 不同（纯十六进制）
    const r = compareCaptures(cap(mk("a1b2c3d4e5f6")), cap(mk("9f8e7d6c5b4a")));
    expect(r.sameStructure).toBe(true);
    expect(r.verdict).toBe("token");
    expect(r.samples.some((s: string) => s.includes("[疑似 token]"))).toBe(true);
  });

  it("差异比例超阈值即使都像 token → content（样本足够多时不能当噪声）", () => {
    const mk = (seed: string) =>
      Array.from({ length: 40 }, (_, i) => node({ id: `${i}`, tag: "span", depth: 0, text: `${seed}${i.toString(16)}` }));
    const r = compareCaptures(cap(mk("aaaa")), cap(mk("bbbb")));
    expect(r.verdict).toBe("content"); // 40 处全变 → 不是 token 级
  });

  it("content 的 advice 明确说「还原度分数对它没有意义」", () => {
    const r = compareCaptures(
      cap([node({ id: "1", tag: "p", depth: 0, text: "A" })]),
      cap([node({ id: "1", tag: "p", depth: 0, text: "B" })]),
    );
    expect(r.advice).toContain("没有意义");
  });

  it("节点数/文字数都记在结果里（便于人核对）", () => {
    const r = compareCaptures(
      cap([node({ id: "1", text: "ab" })]),
      cap([node({ id: "1", text: "abc" }), node({ id: "2", text: "d" })]),
    );
    expect(r.nodes).toEqual([1, 2]);
    expect(r.textChars[0]).toBeGreaterThan(0);
    expect(r.textChars[1]).toBeGreaterThan(0);
  });
});
