import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

/**
 * 第 140 轮：前端按屏拆分 —— 结果屏 / 交付屏渲染独立为 result.js（无构建）。
 *
 * 背景：app.js 在拆出 compare.js（第 128 轮）后又长回 848 行（第 135 轮预算卡片、
 * 第 137/139 轮高级选项），其中结果屏/交付屏渲染（评分徽章、门禁、镜像摘要、
 * 产物清单、截图对照、页内静态检查）与状态机/SSE/提交逻辑混在一起。
 *
 * 本测试锁住：
 * 1. index.html 加载顺序 compare.js → result.js → app.js；
 * 2. app.js 不再内联结果屏渲染函数，S4 只调 `window.KageResult.render(job)`；
 * 3. result.js 暴露 `window.KageResult = { render: renderResult }`，不拼 innerHTML，两个文件 `node --check` 通过；
 * 4. 在 VM 假 DOM 里真跑 `KageResult.render()`：
 *    - 镜像任务（archive）：标题「镜像影分身」、门禁通过文案、镜像摘要含「归档预算 / 预算跳过」卡片、
 *      产物清单有 site/index.html 链接、交付屏「镜像副本 · 完整性通过」、不显示像素评分；
 *    - 重建任务（rebuild）+ 门禁未通过：标题「分身评分」、综合评分徽章显示「未通过」、
 *      门禁失败原因列出、页内静态检查占位文案、截图对照进入「正在加载截图…」。
 */

const PUBLIC = path.resolve(__dirname, "../public");
const read = (name: string): string => readFileSync(path.join(PUBLIC, name), "utf8");

interface FakeEl {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  title: string;
  hidden: boolean;
  value: string;
  href: string;
  src: string;
  disabled: boolean;
  complete: boolean;
  naturalWidth: number;
  scrollTop: number;
  children: FakeEl[];
  listeners: Record<string, Array<(e?: unknown) => void>>;
  attrs: Record<string, string>;
  dataset: Record<string, string>;
  style: { props: Record<string, string>; setProperty: (k: string, v: string) => void };
  classList: {
    add: (k: string) => void;
    remove: (k: string) => void;
    toggle: (k: string) => boolean;
    contains: (k: string) => boolean;
  };
  onload: unknown;
  onerror: unknown;
  replaceChildren: () => void;
  appendChild: (c: FakeEl) => void;
  append: (...c: FakeEl[]) => void;
  addEventListener: (ev: string, fn: (e?: unknown) => void) => void;
  hasAttribute: (n: string) => boolean;
  setAttribute: (n: string, v: string) => void;
  removeAttribute: (n: string) => void;
  getAttribute: (n: string) => string | null;
  closest: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  querySelector: (sel: string) => FakeEl | null;
  contains: () => boolean;
}

function fakeEl(tag: string, id = ""): FakeEl {
  const attrs: Record<string, string> = {};
  const classes = new Set<string>();
  const closestCache: Record<string, FakeEl> = {};
  const el: FakeEl = {
    tag,
    id,
    className: "",
    textContent: "",
    title: "",
    hidden: false,
    value: "",
    href: "",
    src: "",
    disabled: false,
    complete: false,
    naturalWidth: 0,
    scrollTop: 0,
    children: [],
    listeners: {},
    attrs,
    dataset: {},
    style: { props: {}, setProperty(k: string, v: string) { this.props[k] = v; } },
    classList: {
      add: (k: string) => void classes.add(k),
      remove: (k: string) => void classes.delete(k),
      toggle(k: string) {
        if (classes.has(k)) {
          classes.delete(k);
          return false;
        }
        classes.add(k);
        return true;
      },
      contains: (k: string) => classes.has(k),
    },
    onload: null,
    onerror: null,
    replaceChildren() {
      this.children = [];
    },
    appendChild(c: FakeEl) {
      this.children.push(c);
    },
    append(...c: FakeEl[]) {
      this.children.push(...c);
    },
    addEventListener(ev: string, fn: (e?: unknown) => void) {
      (this.listeners[ev] ??= []).push(fn);
    },
    hasAttribute: (n: string) => Object.prototype.hasOwnProperty.call(attrs, n),
    setAttribute(n: string, v: string) {
      attrs[n] = String(v);
    },
    removeAttribute(n: string) {
      delete attrs[n];
    },
    getAttribute: (n: string) => (Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n]! : null),
    closest(sel: string) {
      if (!closestCache[sel]) closestCache[sel] = fakeEl("figure");
      return closestCache[sel]!;
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    contains: () => false,
  };
  // 真实 DOM 里 img.src / a.href 是属性，hasAttribute("src") 要能反映出来
  Object.defineProperty(el, "src", {
    get: () => attrs["src"] ?? "",
    set: (v: string) => {
      attrs["src"] = String(v);
    },
  });
  Object.defineProperty(el, "href", {
    get: () => attrs["href"] ?? "",
    set: (v: string) => {
      attrs["href"] = String(v);
    },
  });
  return el;
}

const RESULT_IDS = [
  "result-title",
  "score-row",
  "score-scope",
  "page-checks-sec",
  "review-sec",
  "archive-summary",
  "entry-guide-text",
  "entry-tip",
  "preview-btn",
  "score-preview",
  "entry-file",
  "entry-guide",
  "download-btn",
  "handoff-shot",
  "handoff-score",
  "handoff-url",
  "artifacts",
  "gate-box",
  "page-checks",
  "review-msg",
  "reset-view",
  "wipe",
  "wipe-range",
  "img-orig",
  "img-render",
  "img-diff",
];

type FetchImpl = (url: string, init?: unknown) => Promise<unknown>;

function loadResultScript(fetchImpl?: FetchImpl): { window: Record<string, unknown>; elements: Record<string, FakeEl> } {
  const elements: Record<string, FakeEl> = {};
  for (const id of RESULT_IDS) elements[id] = fakeEl("div", id);
  const document = {
    activeElement: null,
    getElementById: (id: string) => elements[id] ?? null,
    createElement: (tag: string) => fakeEl(tag),
    createTextNode: (t: string) => {
      const n = fakeEl("#text");
      n.textContent = String(t);
      return n;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const window: Record<string, unknown> = {};
  const ctx = vm.createContext({
    window,
    document,
    fetch: fetchImpl ?? (() => Promise.reject(new Error("no fetch"))),
    AbortSignal,
    console,
    setTimeout,
  });
  vm.runInContext(read("result.js"), ctx, { filename: "result.js" });
  return { window, elements };
}

/** 递归收集一个假节点树里的全部文本（等价于 textContent 汇总） */
function textOf(node: FakeEl): string {
  return [node.textContent, ...node.children.map(textOf)].filter((s) => s !== "").join(" ");
}

function findLink(node: FakeEl, text: string): FakeEl | null {
  if (node.tag === "a" && node.textContent === text) return node;
  for (const c of node.children) {
    const hit = findLink(c, text);
    if (hit) return hit;
  }
  return null;
}

describe("第 140 轮：前端按屏拆分 result.js（无构建）", () => {
  it("结构守卫：index.html 先 compare.js 再 result.js 再 app.js；app.js 不再内联结果屏渲染；result.js 暴露 KageResult 且两文件语法检查通过", () => {
    const html = read("index.html");
    const app = read("app.js");
    const result = read("result.js");
    const iCompare = html.indexOf('<script src="/compare.js"></script>');
    const iResult = html.indexOf('<script src="/result.js"></script>');
    const iApp = html.indexOf('<script src="/app.js"></script>');
    expect(iCompare).toBeGreaterThan(-1);
    expect(iResult).toBeGreaterThan(iCompare);
    expect(iApp).toBeGreaterThan(iResult);

    expect(app).toContain('if (job.status === "S4" && window.KageResult) window.KageResult.render(job);');
    for (const fn of [
      "renderScore",
      "renderGate",
      "renderArchiveSummary",
      "renderArtifacts",
      "fmtBytes",
      "gradeClass",
      "updateReview",
      "setupReview",
      "showPageChecks",
      "checkNumbers",
    ]) {
      expect(app, `app.js 不应再定义 ${fn}`).not.toMatch(new RegExp(`function\\s+${fn}\\b`));
    }
    expect(app).not.toContain("byteBudget");
    expect(app).not.toMatch(/\.innerHTML\s*=/);

    expect(result).toMatch(/window\.KageResult\s*=\s*\{\s*render:\s*renderResult\s*\}/);
    expect(result).toContain("function renderResult(job)");
    expect(result).toContain("currentJob = job;");
    expect(result).not.toMatch(/\.innerHTML\s*=/);
    // 拆分后模块内用 currentJob 替代原 app.js 的 state.current（注释里提到旧名不算使用）
    expect(result).not.toMatch(/state\.current\s*[!=]==?/);

    execFileSync(process.execPath, ["--check", path.join(PUBLIC, "app.js")], { stdio: "pipe" });
    execFileSync(process.execPath, ["--check", path.join(PUBLIC, "result.js")], { stdio: "pipe" });
  });

  it("VM 渲染（archive）：标题、门禁通过、镜像摘要含预算卡片、产物链接与交付屏文案，且不显示像素评分", () => {
    const { window, elements } = loadResultScript();
    const api = window.KageResult as { render: (job: unknown) => void };
    expect(typeof api.render).toBe("function");

    const job = {
      id: "J9",
      url: "https://site.test/",
      mode: "archive",
      status: "S4",
      gate: { pass: true, failures: [] },
      archive: {
        htmlRel: "site/index.html",
        pages: 1,
        assetsOk: 3,
        assetsFail: 0,
        assetsSkipped: 0,
        totalRefs: 5,
        failedDownload: 0,
        anchors: 2,
        anchorsLocalized: 2,
        anchorsToOrigin: 0,
        byteBudget: { limit: 131072, usedBytes: 65536, skippedShots: 1, skippedPages: 0, skippedResources: 2 },
        warnings: ["源站缺少 favicon（1 个 4xx），未计入完整性门禁"],
        mirror: {
          verified: true,
          pass: true,
          pixelSimilarity: 99.1,
          contentSimilarity: 99.5,
          images: 2,
          brokenImages: 0,
          fontErrors: 0,
          localFailedRequests: 0,
          pagesChecked: 1,
          pagesPassed: 1,
          viewportsChecked: 2,
          viewportsPassed: 2,
          remoteDeps: 0,
        },
      },
      artifacts: { html: "site/index.html", meta: "archive.meta.json" },
    };
    api.render(job);

    expect(elements["result-title"]!.textContent).toBe("镜像影分身");
    expect(elements["gate-box"]!.hidden).toBe(false);
    expect(textOf(elements["gate-box"]!)).toContain("内容完整性门禁：通过");
    const summary = textOf(elements["archive-summary"]!);
    expect(summary).toContain("镜像副本信息");
    expect(summary).toContain("归档预算");
    expect(summary).toContain("64.0 KB / 128.0 KB");
    expect(summary).toContain("预算跳过");
    expect(summary).toContain("截图 1 · 子页 0 · 资源 2");
    expect(summary).toContain("入口主视口画面相似度");
    expect(summary).toContain("99.1%");
    expect(summary).toContain("视口校验（通过 / 总数）");
    expect(summary).toContain("2 / 2");
    expect(summary).toContain("文字内容相似度");
    expect(summary).toContain("99.5%");
    expect(summary).toContain("源站缺少 favicon");

    const htmlLink = findLink(elements["artifacts"]!, "site/index.html");
    expect(htmlLink?.href).toBe("/files/J9/site/index.html");

    expect(elements["score-row"]!.hidden).toBe(true);
    expect(elements["review-sec"]!.hidden).toBe(true);
    expect(elements["page-checks-sec"]!.hidden).toBe(true);
    expect(elements["archive-summary"]!.hidden).toBe(false);
    expect(elements["entry-guide-text"]!.textContent).toBe("下载 ZIP 解压后，用本地 HTTP 服务打开");
    expect(elements["download-btn"]!.href).toBe("/api/jobs/J9/download");
    expect(elements["handoff-score"]!.textContent).toBe("镜像副本 · 完整性通过");
    api.render({ ...job, gate: { pass: false, failures: ["子页 b.html 缺失"] },
      archive: { ...job.archive, pages: 2, unverifiedPages: ["b.html"] } });
    expect(textOf(elements["archive-summary"]!)).toContain("未完成校验：b.html");
    expect(elements["handoff-score"]!.textContent).toContain("未通过");
    api.render(job);
    expect(textOf(elements["archive-summary"]!)).not.toContain("未完成校验：b.html");
    expect((elements["handoff-shot"]!.closest("figure") as FakeEl).hidden).toBe(true);
  });

  it("VM 渲染（rebuild + 门禁未通过）：综合评分徽章显示未通过、失败原因列出，截图对照加载态与静态检查读取报告", async () => {
    const report = {
      pageChecks: { anchors: 5, missing: 1, otherLinks: 2, images: 4, broken: 0, forms: 0, buttons: 2, sourceForms: 1, sourceButtons: 2 },
      keyText: { total: 3, missing: 1, missingItems: [{ text: "登录" }] },
    };
    const calls: string[] = [];
    const { window, elements } = loadResultScript((url) => {
      calls.push(url);
      return Promise.resolve({ ok: true, json: async () => report });
    });
    const api = window.KageResult as { render: (job: unknown) => void };

    const job = {
      id: "J10",
      url: "https://r.test/",
      mode: "rebuild",
      status: "S4",
      gate: { pass: false, failures: ["缺字 1 处", "缺图 2 张"] },
      score: { total: 88, grade: "可用", pixel: 91.5, visual: 0.9, structure: 0.8, fidelity: null },
      artifacts: {
        html: "out/index.html",
        css: "out/css/style.css",
        report: "out/report.json",
        diffPng: "out/diff.png",
        shots: ["shots/1440.png"],
      },
    };
    api.render(job);

    expect(elements["result-title"]!.textContent).toBe("分身评分");
    expect(elements["score-row"]!.hidden).toBe(false);
    // 综合评分 + 整页像素一致度 + 分区加权分 + 结构相似度（fidelity 为 null 时不出现）
    expect(elements["score-row"]!.children).toHaveLength(4);
    const scoreText = textOf(elements["score-row"]!);
    expect(scoreText).toContain("综合评分");
    expect(scoreText).toContain("未通过");
    expect(scoreText).toContain("整页像素一致度");
    expect(scoreText).toContain("91.5");
    const gateText = textOf(elements["gate-box"]!);
    expect(gateText).toContain("内容完整性门禁：未通过");
    expect(gateText).toContain("缺字 1 处");
    expect(gateText).toContain("缺图 2 张");

    expect(elements["archive-summary"]!.hidden).toBe(true);
    expect(elements["review-sec"]!.hidden).toBe(false);
    expect(elements["page-checks-sec"]!.hidden).toBe(false);
    // setupReview 设了原站截图路径，但假 DOM 图片未 complete → updateReview 进入「正在加载截图…」
    expect(elements["img-orig"]!.src).toBe("/files/J10/shots/1440.png");
    expect(elements["img-render"]!.src).toBe("/files/J10/out/render.png");
    expect(elements["img-diff"]!.src).toBe("/files/J10/out/diff.png");
    expect(elements["review-msg"]!.textContent).toBe("正在加载截图…");
    expect(elements["handoff-score"]!.textContent).toBe("88 · 未通过完整性");
    expect(elements["entry-guide-text"]!.textContent).toBe("完整解压 ZIP 后，打开");
    expect(elements["entry-file"]!.textContent).toBe("index.html");
    expect((elements["handoff-shot"]!.closest("figure") as FakeEl).hidden).toBe(false);
    expect(elements["handoff-shot"]!.src).toBe("/files/J10/out/render.png");

    // 静态检查：先显示读取中，等 fetch 回包后按同口径校验渲染各条
    expect(elements["page-checks"]!.textContent).toBe("正在读取评分时的检查记录…");
    expect(calls).toEqual(["/files/J10/out/report.json"]);
    await new Promise((r) => setTimeout(r, 0));
    const checks = textOf(elements["page-checks"]!);
    expect(checks).toContain("关键标题 3 处，产物缺少 1 处：「登录」");
    expect(checks).toContain("页内链接 5 个，缺少目标 1 个");
    expect(checks).toContain("图片 4 张，全部加载");
    expect(checks).toContain("其他链接 2 个，未访问");
    expect(checks).toContain("表单（采集 → 产物）1 → 0");
    expect(checks).toContain("按钮（采集 → 产物）2 → 2");
  });

  it("VM 渲染（rebuild 产物为空）：静态检查占位、截图不可用提示与入口区收起", async () => {
    const { window, elements } = loadResultScript();
    const api = window.KageResult as { render: (job: unknown) => void };
    api.render({
      id: "J11",
      url: "https://r.test/",
      mode: "rebuild",
      status: "S4",
      gate: { pass: true, failures: [] },
      score: { total: 95, grade: "优秀", pixel: 98, visual: 0.95, structure: 0.9, fidelity: 0.99 },
      artifacts: {},
    });
    expect(elements["page-checks"]!.textContent).toBe("暂无检查记录，可重新生成或打开预览核对。");
    expect(elements["review-msg"]!.textContent).toBe("截图不可用，可继续查看交付文件。");
    expect(elements["img-orig"]!.hasAttribute("src")).toBe(false);
    expect(elements["img-render"]!.hasAttribute("src")).toBe(false);
    expect(elements["img-diff"]!.hasAttribute("src")).toBe(false);
    expect(elements["handoff-score"]!.textContent).toBe("95 · 优秀");
    expect((elements["handoff-shot"]!.closest("figure") as FakeEl).hidden).toBe(true);
    expect(elements["preview-btn"]!.hidden).toBe(true);
    expect(elements["entry-guide"]!.hidden).toBe(true);
    expect(elements["score-row"]!.children).toHaveLength(5);
  });
});