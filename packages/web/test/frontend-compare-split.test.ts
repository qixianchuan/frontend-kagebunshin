import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

const PUBLIC = path.resolve(__dirname, "../public");
const read = (name: string): string => readFileSync(path.join(PUBLIC, name), "utf8");

interface FakeEl {
  id: string;
  tag: string;
  hidden: boolean;
  value: string;
  textContent: string;
  className: string;
  children: FakeEl[];
  listeners: Record<string, (() => void)[]>;
  replaceChildren: () => void;
  appendChild: (c: FakeEl) => void;
  addEventListener: (ev: string, fn: () => void) => void;
  contains: () => boolean;
}

function fakeEl(tag: string, id = ""): FakeEl {
  const node: FakeEl = {
    id,
    tag,
    hidden: false,
    value: "",
    textContent: "",
    className: "",
    children: [],
    listeners: {},
    replaceChildren() {
      this.children = [];
    },
    appendChild(c: FakeEl) {
      this.children.push(c);
    },
    addEventListener(ev: string, fn: () => void) {
      (this.listeners[ev] ??= []).push(fn);
    },
    contains() {
      return false;
    },
  };
  return node;
}

function loadCompareScript(ids: string[], storedIgnore = "") {
  const elements: Record<string, FakeEl> = {};
  for (const id of ids) elements[id] = fakeEl("div", id);
  const created: FakeEl[] = [];
  const document = {
    activeElement: null as unknown,
    getElementById: (id: string) => elements[id] ?? null,
    createElement: (tag: string) => {
      const node = fakeEl(tag);
      created.push(node);
      return node;
    },
  };
  const store = new Map<string, string>();
  if (storedIgnore) store.set("kage.compare.ignore", storedIgnore);
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  const window: Record<string, unknown> = {};
  const ctx = vm.createContext({ window, document, localStorage, fetch: () => Promise.reject(new Error("no fetch")), Date, String, encodeURIComponent, Error, console });
  vm.runInContext(read("compare.js"), ctx, { filename: "compare.js" });
  return { window, elements, created, store };
}

describe("第 128 轮：前端对比面板拆分为 compare.js（无构建）", () => {
  it("结构守卫：index.html 先加载 compare.js 再加载 app.js；app.js 不再内联对比面板，仅调用 window.KageCompare；compare.js 不拼 innerHTML", () => {
    const html = read("index.html");
    const app = read("app.js");
    const compare = read("compare.js");
    const iCompare = html.indexOf('<script src="/compare.js"></script>');
    const iApp = html.indexOf('<script src="/app.js"></script>');
    expect(iCompare).toBeGreaterThan(-1);
    expect(iApp).toBeGreaterThan(iCompare);
    expect(app).toContain("window.KageCompare");
    expect(app).toContain("KageCompare.render(d.jobs || [])");
    expect(app).not.toMatch(/function\s+renderCompareResult\b/);
    expect(app).not.toMatch(/function\s+runCompare\b/);
    expect(app).not.toContain("kage.compare.ignore");
    expect(compare).toMatch(/window\.KageCompare\s*=\s*\{\s*render:\s*renderCompare,\s*init:\s*init\s*\}/);
    expect(compare).toContain('fetch("/api/compare?a="');
    expect(compare).toContain("&ignore=");
    expect(compare).not.toMatch(/\.innerHTML\s*=/);
  });

  it("compare.js 独立运行：暴露 render/init，init 绑定按钮并恢复 localStorage，render 仅保留 S4 镜像任务且至少两个才显示", () => {
    const { window, elements, store } = loadCompareScript(
      ["compare", "compare-a", "compare-b", "compare-run", "compare-ignore", "compare-error", "compare-result"],
      "hm\\.gif|cdnversion=",
    );
    const api = window.KageCompare as { render: (jobs: unknown[]) => void; init: () => void };
    expect(typeof api.render).toBe("function");
    expect(typeof api.init).toBe("function");
    expect(elements["compare-run"]!.listeners.click).toHaveLength(1);
    expect(elements["compare-ignore"]!.value).toBe("hm\\.gif|cdnversion=");
    // 再次 init 幂等，不重复绑监听
    api.init();
    expect(elements["compare-run"]!.listeners.click).toHaveLength(1);

    const jobs = [
      { id: "job-new", status: "S4", mode: "archive", url: "https://site.test/", updatedAt: "2026-12-17T02:00:00Z" },
      { id: "job-old", status: "S4", mode: "archive", url: "https://site.test/", updatedAt: "2026-12-17T01:00:00Z" },
      { id: "job-fail", status: "FAILED", mode: "archive", url: "https://site.test/x", updatedAt: "2026-12-17T03:00:00Z" },
      { id: "job-rebuild", status: "S4", mode: "rebuild", url: "https://site.test/r", updatedAt: "2026-12-17T04:00:00Z" },
      { id: "job-running", status: "S2", mode: "archive", url: "https://site.test/y", updatedAt: "2026-12-17T05:00:00Z" },
    ];
    api.render(jobs);
    expect(elements["compare"]!.hidden).toBe(false);
    const a = elements["compare-a"]!;
    const b = elements["compare-b"]!;
    expect(a.children.map((o) => o.value)).toEqual(["job-new", "job-old"]);
    expect(a.value).toBe("job-old"); // 默认旧任务 A
    expect(b.value).toBe("job-new"); // 默认最新任务 B

    // 用户已选值保留
    a.value = "job-old";
    b.value = "job-new";
    const rerender = loadCompareScript(
      ["compare", "compare-a", "compare-b", "compare-run", "compare-ignore", "compare-error", "compare-result"],
    );
    const api2 = rerender.window.KageCompare as { render: (jobs: unknown[]) => void };
    api2.render(jobs);
    expect(rerender.elements["compare"]!.hidden).toBe(false);

    api.render([jobs[0], jobs[2]]);
    expect(elements["compare"]!.hidden).toBe(true); // 只有 1 个 S4 镜像任务 → 隐藏
    void store;
  });
});