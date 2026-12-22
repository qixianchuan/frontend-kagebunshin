import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import vm from "node:vm";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleRequest, type HttpRouteDeps } from "../src/http-routes";
import { resolveArchiveTypeQuotas, type Job } from "../src/job-runner";

/**
 * 第 142 轮：Web 任务级按类型资源配额（`maxAssetsByType`）。
 *
 * 背景：第 141 轮在 core 与 CLI（`--max-type-assets image=20,font=4`）落地了按类型配额，
 * 但 Web 仍只能改总数 `assetLimit`（第 139 轮）——「只下前 20 张图，字体照常」在 Web 上做不到。
 * 本轮把 `maxAssetsByType` 接通 Web：API 校验 → 任务状态 → 运行器透传 runArchive → 工作台高级选项 6 个输入 → 结果屏回显。
 *
 * 这里锁住：
 * 1. `POST /api/jobs` 接受 `maxAssetsByType` 对象（6 个类型键，值 1~5000 整数或数字字符串），写进任务并在 201 回显；
 * 2. `{}` / null / 缺省都不启用；非法（未知类型、__proto__、0/负数/小数/超界/布尔/空串、数组/字符串/数字）一律 400，
 *    且不建任务、不启动运行器（校验先于 URL 准入检查）；
 * 3. `resolveArchiveTypeQuotas`：无默认值、未设/空对象返回 {}、按 RESOURCE_TYPES 固定顺序重建新对象、不修改入参；
 * 4. `runPipeline` 把结果以条件展开传给 `runArchive`（结构守卫）；
 * 5. 工作台高级选项有 6 个输入（quota-image…quota-other，max=5000），app.js 用 limitInt 读取、全空不发字段、提交期间禁用；
 * 6. 结果屏（result.js 的 VM 假 DOM）在任务带 maxAssetsByType 时于「镜像副本信息」里回显「类型配额：图片 20 · 字体 4」，未设时不出现。
 */

const PUBLIC_DIR = path.join(import.meta.dirname, "..", "public");

function fakeReq(method: string, url: string, body?: string): IncomingMessage {
  const stream = body === undefined ? Readable.from([]) : Readable.from([Buffer.from(body, "utf8")]);
  return Object.assign(stream, { method, url, headers: { host: "localhost" } }) as unknown as IncomingMessage;
}

function fakeRes(): { res: ServerResponse; read: () => { status: number; body: string } } {
  let status = 0;
  let body = "";
  const res = {
    writeHead(code: number) {
      status = code;
    },
    write() {
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) body += chunk.toString();
    },
  } as unknown as ServerResponse;
  return { res, read: () => ({ status, body }) };
}

function makeDeps(): { deps: HttpRouteDeps; started: Job[] } {
  const started: Job[] = [];
  const deps: HttpRouteDeps = {
    jobs: new Map(),
    subscribers: new Map(),
    jobsRoot: path.join(process.cwd(), "jobs-routes-r142-test"),
    outDirName: "out",
    emit: () => {},
    snapshot: (job) => ({ ...job }),
    makeJobId: () => "20261222090000-ef000001",
    resolveJobDir: () => null,
    evictOldJobs: () => {},
    startPipeline: (job) => started.push(job),
    writeSse: () => {},
  };
  return { deps, started };
}

describe("第 142 轮：POST /api/jobs 任务级按类型配额", () => {
  it("接受 maxAssetsByType 对象并写进任务、在 201 响应里回显（可与 maxPages/assetLimit 并用）", async () => {
    const { deps, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(
      fakeReq(
        "POST",
        "/api/jobs",
        JSON.stringify({ url: "https://example.com/page", maxPages: 3, maxAssetsByType: { image: 20, font: 4 } }),
      ),
      res,
      deps,
    );
    expect(read().status).toBe(201);
    const payload = JSON.parse(read().body) as Record<string, unknown>;
    expect(payload.maxAssetsByType).toEqual({ image: 20, font: 4 });
    expect(payload.maxPages).toBe(3);
    const job = deps.jobs.get("20261222090000-ef000001")!;
    expect(job.maxAssetsByType).toEqual({ image: 20, font: 4 });
    expect(job.maxPages).toBe(3);
    expect(started).toHaveLength(1);
  });

  it("接受数字字符串与边界值（1 / 5000）以及全部 6 个类型键，返回对象只含数字", async () => {
    const cases: Array<[Record<string, unknown>, Record<string, number>]> = [
      [{ image: "12", font: " 5 " }, { image: 12, font: 5 }],
      [{ image: 1 }, { image: 1 }],
      [{ image: 5000, other: 5000 }, { image: 5000, other: 5000 }],
      [
        { image: 1, font: 2, style: 3, script: 4, media: 5, other: 6 },
        { image: 1, font: 2, style: 3, script: 4, media: 5, other: 6 },
      ],
    ];
    for (const [quota, want] of cases) {
      const { deps } = makeDeps();
      const { res, read } = fakeRes();
      await handleRequest(
        fakeReq("POST", "/api/jobs", JSON.stringify({ url: "https://example.com/", maxAssetsByType: quota })),
        res,
        deps,
      );
      expect(read().status, JSON.stringify(quota)).toBe(201);
      const job = deps.jobs.get("20261222090000-ef000001")!;
      expect(job.maxAssetsByType).toEqual(want);
      for (const v of Object.values(job.maxAssetsByType!)) expect(typeof v).toBe("number");
    }
  });

  it("{} / null / 缺省都不启用按类型配额（任务与 201 响应里都不留字段）", async () => {
    for (const body of [
      { url: "https://example.com/", maxAssetsByType: {} },
      { url: "https://example.com/", maxAssetsByType: null },
      { url: "https://example.com/" },
    ]) {
      const { deps } = makeDeps();
      const { res, read } = fakeRes();
      await handleRequest(fakeReq("POST", "/api/jobs", JSON.stringify(body)), res, deps);
      expect(read().status).toBe(201);
      const payload = JSON.parse(read().body) as Record<string, unknown>;
      expect(payload.maxAssetsByType).toBeUndefined();
      const job = deps.jobs.get("20261222090000-ef000001")!;
      expect(job.maxAssetsByType).toBeUndefined();
      expect("maxAssetsByType" in job).toBe(false);
    }
  });

  it.each([
    ["未知资源类型", { maxAssetsByType: { video: 2 } }, /未知资源类型：video/],
    ["未知类型与合法类型混用", { maxAssetsByType: { image: 3, audio: 1 } }, /未知资源类型：audio/],
    ["__proto__ 非白名单键", JSON.parse('{"maxAssetsByType":{"__proto__":1}}') as Record<string, unknown>, /未知资源类型：__proto__/],
    ["值为 0", { maxAssetsByType: { image: 0 } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["值为负数", { maxAssetsByType: { image: -1 } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["值为小数", { maxAssetsByType: { font: 1.5 } }, /maxAssetsByType\.font 必须是 1~5000 的整数/],
    ["值超上界 5000", { maxAssetsByType: { image: 5001 } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["值非数字字符串", { maxAssetsByType: { image: "abc" } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["值为空串", { maxAssetsByType: { image: "" } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["值为空白串", { maxAssetsByType: { image: "  " } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["值为布尔", { maxAssetsByType: { image: true } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["值为 null", { maxAssetsByType: { image: null } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["值为数组", { maxAssetsByType: { image: [1] } }, /maxAssetsByType\.image 必须是 1~5000 的整数/],
    ["整体是数组", { maxAssetsByType: [1, 2] }, /maxAssetsByType 必须是「资源类型 → 正整数」对象/],
    ["整体是字符串", { maxAssetsByType: "image=3" }, /maxAssetsByType 必须是「资源类型 → 正整数」对象/],
    ["整体是数字", { maxAssetsByType: 3 }, /maxAssetsByType 必须是「资源类型 → 正整数」对象/],
    ["整体是布尔", { maxAssetsByType: true }, /maxAssetsByType 必须是「资源类型 → 正整数」对象/],
  ])("非法值（%s）返回 400，不建任务也不启动运行器", async (_label, extra, pattern) => {
    const { deps, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(
      fakeReq("POST", "/api/jobs", JSON.stringify({ url: "https://example.com/", ...extra })),
      res,
      deps,
    );
    expect(read().status).toBe(400);
    const error = JSON.parse(read().body).error as string;
    expect(error).toContain("maxAssetsByType");
    expect(error).toMatch(pattern);
    expect(deps.jobs.size).toBe(0);
    expect(started).toHaveLength(0);
  });

  it("校验先于 URL 准入：非法配额的报错不会被 URL 检查覆盖（也先于 mkdir/启动）", async () => {
    const { deps, started } = makeDeps();
    const { res, read } = fakeRes();
    await handleRequest(
      fakeReq("POST", "/api/jobs", JSON.stringify({ url: "file:///etc/passwd", maxAssetsByType: { video: 1 } })),
      res,
      deps,
    );
    expect(read().status).toBe(400);
    expect(JSON.parse(read().body).error).toContain("未知资源类型：video");
    expect(deps.jobs.size).toBe(0);
    expect(started).toHaveLength(0);
  });
});

describe("第 142 轮：运行器按类型配额解析（resolveArchiveTypeQuotas）", () => {
  it("任务设置了配额：返回新对象（不把任务对象引用交给 core），键顺序固定为 RESOURCE_TYPES 顺序", () => {
    const src = { other: 1, image: 20 } as const;
    const out = resolveArchiveTypeQuotas({ maxAssetsByType: { ...src } });
    expect(out.maxAssetsByType).toEqual({ image: 20, other: 1 });
    expect(out.maxAssetsByType).not.toBe(src);
    expect(Object.keys(out.maxAssetsByType!)).toEqual(["image", "other"]);
  });

  it("未设 / 空对象 / 只有 undefined 值都返回 {}（不向 runArchive 传 maxAssetsByType）", () => {
    expect(resolveArchiveTypeQuotas({})).toEqual({});
    expect(resolveArchiveTypeQuotas({ maxAssetsByType: undefined })).toEqual({});
    expect(resolveArchiveTypeQuotas({ maxAssetsByType: {} })).toEqual({});
    expect(resolveArchiveTypeQuotas({ maxAssetsByType: { image: undefined } })).toEqual({});
    expect("maxAssetsByType" in resolveArchiveTypeQuotas({ maxAssetsByType: {} })).toBe(false);
  });

  it("不修改入参对象", () => {
    const input = { image: 2, font: 1 };
    resolveArchiveTypeQuotas({ maxAssetsByType: input });
    expect(input).toEqual({ image: 2, font: 1 });
  });

  it("结构守卫：runPipeline 用 resolveArchiveTypeQuotas 的结果条件展开传给 runArchive", () => {
    const src = readFileSync(path.join(import.meta.dirname, "..", "src", "job-runner.ts"), "utf8");
    expect(src).toContain("export function resolveArchiveTypeQuotas(");
    expect(src).toContain("const typeQuotas = resolveArchiveTypeQuotas(job);");
    expect(src).toContain("...(typeQuotas.maxAssetsByType === undefined ? {} : { maxAssetsByType: typeQuotas.maxAssetsByType }),");
    // Web 只从 @kage/core 公共入口拿类型清单与类型（不再深层导入 core 内部路径）
    expect(src).toMatch(/from "@kage\/core"/);
    expect(src).not.toMatch(/@kage\/core\/src/);
  });
});

describe("第 142 轮：工作台前端（高级选项 6 类配额 + 结果屏回显）", () => {
  const publicDir = PUBLIC_DIR;
  const read = (name: string): string => readFileSync(path.join(publicDir, name), "utf8");
  const app = read("app.js");
  const html = read("index.html");
  const css = read("style.css");
  const result = read("result.js");

  it("app.js：TYPE_QUOTA_FIELDS 六类 + typeQuotas() 复用 limitInt 读 6 个框 + 只在有值时附带字段", () => {
    expect(app).toContain('var TYPE_QUOTA_FIELDS = ["image", "font", "style", "script", "media", "other"];');
    expect(app).toContain("function typeQuotas()");
    expect(app).toContain('var n = limitInt("quota-" + t, 5000);');
    expect(app).toContain("var typeQuota = typeQuotas();");
    expect(app).toContain("if (typeQuota !== undefined) payload.maxAssetsByType = typeQuota;");
    // 全空返回 undefined（不是空对象）
    expect(app).toContain("return out === null ? undefined : out;");
  });

  it("app.js：提交期间禁用 6 个按类型配额输入", () => {
    expect(app).toContain('var q = $("quota-" + t);');
    expect(app).toContain("if (q) q.disabled = pending;");
  });

  it("index.html：高级选项里有 6 个 type=number 输入（max=5000），并挂在 .adv-quota / .quota-grid 结构下", () => {
    expect(html).toContain('class="adv-quota"');
    expect(html).toContain('class="quota-grid"');
    for (const t of ["image", "font", "style", "script", "media", "other"]) {
      expect(html).toMatch(new RegExp(`id="quota-${t}"[^>]*type="number"[^>]*min="0" max="5000"`));
    }
    // 仍在高级选项折叠区里
    const advStart = html.indexOf('id="adv-box"');
    const advEnd = html.indexOf("</details>", advStart);
    const quotaAt = html.indexOf('id="quota-image"');
    expect(advStart).toBeGreaterThan(-1);
    expect(quotaAt).toBeGreaterThan(advStart);
    expect(quotaAt).toBeLessThan(advEnd);
  });

  it("style.css 有 .adv-quota / .quota-grid 样式；result.js 用 textContent 回显「类型配额」且不拼 innerHTML", () => {
    expect(css).toContain(".adv-quota {");
    expect(css).toContain(".quota-grid {");
    expect(result).toContain("job.maxAssetsByType");
    expect(result).toContain('rows.push(["类型配额", quotaParts.join(" · ")])');
    expect(result).toContain("图片");
    expect(result).not.toMatch(/\.innerHTML\s*=/);
    expect(app).not.toMatch(/\.innerHTML\s*=/);
  });
});

// ---------------------------------------------------------------------------
// VM 假 DOM：验证 result.js 的「类型配额」卡片（假 DOM 夹具与 frontend-result-split-r140.test.ts 同款）
// ---------------------------------------------------------------------------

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
  classList: { add: (k: string) => void; remove: (k: string) => void; toggle: (k: string) => boolean; contains: (k: string) => boolean };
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

function loadResultScript(): { window: Record<string, unknown>; elements: Record<string, FakeEl> } {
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
    fetch: () => Promise.reject(new Error("no fetch")),
    AbortSignal,
    console,
    setTimeout,
  });
  vm.runInContext(readFileSync(path.join(PUBLIC_DIR, "result.js"), "utf8"), ctx, { filename: "result.js" });
  return { window, elements };
}

function textOf(node: FakeEl): string {
  return [node.textContent, ...node.children.map(textOf)].filter((s) => s !== "").join(" ");
}

function archiveJob(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "J12",
    url: "https://site.test/",
    mode: "archive",
    status: "S4",
    gate: { pass: true, failures: [] },
    archive: {
      htmlRel: "site/index.html",
      pages: 1,
      assetsOk: 3,
      assetsFail: 0,
      assetsSkipped: 2,
      totalRefs: 5,
      failedDownload: 0,
      anchors: 1,
      anchorsLocalized: 1,
      anchorsToOrigin: 0,
      warnings: [],
      mirror: {
        verified: true,
        pass: true,
        pixelSimilarity: 99,
        contentSimilarity: 99,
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
    ...extra,
  };
}

describe("第 142 轮：结果屏（result.js VM 假 DOM）回显类型配额", () => {
  it("任务带 maxAssetsByType：镜像副本信息里出现「类型配额」卡片，按固定顺序显示中文类型名与值", () => {
    const { window, elements } = loadResultScript();
    const api = window.KageResult as { render: (job: unknown) => void };
    api.render(archiveJob({ maxAssetsByType: { font: 4, image: 20, other: 2 } }));
    const summary = textOf(elements["archive-summary"]!);
    expect(summary).toContain("镜像副本信息");
    expect(summary).toContain("类型配额");
    expect(summary).toContain("图片 20 · 字体 4 · 其他 2");
  });

  it("任务未设 / 空对象时不出现「类型配额」卡片（老任务与未设置任务不受影响）", () => {
    for (const extra of [{}, { maxAssetsByType: {} }, { maxAssetsByType: { image: undefined } }]) {
      const { window, elements } = loadResultScript();
      const api = window.KageResult as { render: (job: unknown) => void };
      api.render(archiveJob(extra));
      expect(textOf(elements["archive-summary"]!)).not.toContain("类型配额");
    }
  });
});