import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright-core";
import { serve } from "../../core/src/capture/serve";

/**
 * Web 工作台前端 UI 测试（真实浏览器，不依赖外网/真实采集）。
 *
 * 做法：静态托管 public/，用 addInitScript 把 EventSource 与 /api/jobs 的 fetch 换成桩，
 * 直接向页面推一个 JobState，验证「渲染 + 交互」。
 *
 * 覆盖三类真实缺陷（R41）：
 * 1. 失败页「重试」原来只重连 SSE，不重新提交任务（点完毫无变化）
 * 2. 服务端文本用 innerHTML 拼接（XSS 面）
 * 3. 终态不关闭 EventSource（重连风暴风险）
 */

type Job = Record<string, unknown>;

const BASE_JOB: Job = {
  id: "J1",
  url: "https://bad.test/path",
  status: "FAILED",
  seq: 1,
  message: "失败",
  steps: [],
  singlePage: false,
  failure: {
    code: "CAPTURE_FAILED",
    reason: "页面打不开",
    actionRetry: "检查 URL 是否可公开访问，确认后重新提交",
    actionFallback: "换一个静态页面试试",
  },
};

let browser: Browser | null = null;
let server: { url: string; close: () => Promise<void> } | null = null;
let skipReason = "";

beforeAll(async () => {
  server = await serve(path.resolve(__dirname, "../public"), { port: 0, entry: "index.html" });
  try {
    browser = await chromium.launch({ headless: true, channel: "chrome" });
  } catch (e) {
    skipReason = `环境缺浏览器：${(e as Error).message.slice(0, 60)}`;
  }
});

afterAll(async () => {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
});

/** 打开页面并注入桩；job 会由 FakeES 在订阅时立刻推送 */
async function openWithJob(job: Job): Promise<import("playwright-core").Page> {
  const page = await browser!.newPage();
  await page.addInitScript((payload: Job) => {
    const w = window as unknown as Record<string, unknown>;
    w.__fetchCalls = [] as Array<{ url: string }>;
    w.__esClosed = false;

    const realFetch = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/jobs" && init?.method === "POST") {
        (w.__fetchCalls as Array<{ url: string }>).push(JSON.parse(String(init.body)) as { url: string });
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () => Promise.resolve({ id: "J1", status: "S0" }),
        } as Response);
      }
      return realFetch(input, init);
    }) as typeof window.fetch;

    class FakeES {
      private listeners: Record<string, (ev: { data: string }) => void> = {};
      constructor(public url: string) {
        w.__es = this;
        setTimeout(() => this.emit(payload), 0);
      }
      addEventListener(type: string, cb: (ev: { data: string }) => void): void {
        this.listeners[type] = cb;
      }
      emit(j: Job): void {
        this.listeners.job?.({ data: JSON.stringify(j) });
      }
      close(): void {
        w.__esClosed = true;
      }
    }
    w.EventSource = FakeES as unknown;
  }, job);
  await page.goto(server!.url, { waitUntil: "domcontentloaded" });
  await page.fill("#url-input", "https://bad.test/path");
  await page.click("#start-btn");
  return page;
}

describe("工作台前端 · 失败交互与安全（R41）", () => {
  it("历史任务重试沿用原任务参数，不读取当前输入框", async () => {
    const limits = { maxArchiveBytes: 12345, maxTotalBytes: 5000, maxPages: 2, assetLimit: 80, maxAssetsByType: { image: 3 } };
    const page = await openWithJob({ ...BASE_JOB, ...limits, mode: "archive", failure: { code: "VERIFY_FAILED", reason: "失败" } });
    try {
      await page.click("#act-retry");
      const calls = await page.evaluate(() => Reflect.get(window, "__fetchCalls"));
      expect(calls[1]).toEqual({ ...limits, mode: "archive", url: BASE_JOB.url });
    } finally { await page.close(); }
  });

  it("取消请求失败可以再次点击", async () => {
    const page = await openWithJob({ id: "J1", status: "S1", steps: [] });
    try {
      await page.route("**/cancel", route => route.fulfill({ status: 503 }));
      await page.click("#act-cancel");
      await page.waitForFunction(() => document.querySelector("#act-cancel:enabled"), null, { timeout: 2000 });
      expect(await page.textContent("#progress-msg")).toContain("取消请求失败");
    } finally { await page.close(); }
  });

  it("高级选项越界时不发送任务，展开并定位出错字段", async () => {
    const page = await browser!.newPage();
    try {
      let submitted = false;
      await page.route("**/api/jobs", route => {
        if (route.request().method() === "POST") submitted = true;
        return route.fulfill({ json: { jobs: [] } });
      });
      await page.goto(server!.url);
      await page.fill("#url-input", "https://example.com");
      await page.click("#adv-box summary");
      await page.fill("#budget-total", "0.00000001");
      await page.click("#start-btn");
      expect(await page.locator("#budget-total").evaluate(el => document.activeElement === el)).toBe(true);
      await page.fill("#budget-total", "1");
      await page.fill("#quota-image", "5001");
      await page.click("#adv-box summary");
      await page.click("#start-btn");
      expect(await page.locator("#quota-image").evaluate(el => document.activeElement === el)).toBe(true);
      expect(submitted).toBe(false);
    } finally { await page.close(); }
  });

  it("比对失败不能显示完成100%，包括无效的超额步骤", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await openWithJob({
      ...BASE_JOB,
      steps: [
        { step: "capture", ok: true }, { step: "build", ok: true },
        { step: "verify", ok: false }, { step: "verify", ok: false },
      ],
    });
    try {
      await page.waitForSelector("#failure-box:not([hidden])");
      const value = Number(await page.locator("#progress-track").getAttribute("aria-valuenow"));
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(100);
      expect(Number(await page.locator("#progress-pct").innerText())).toBe(value);
      await page.evaluate(() => {
        const w = window as unknown as { __es: { emit: (job: unknown) => void } };
        w.__es.emit({ id: "J1", status: "FAILED", steps: [
          { step: "capture", ok: true }, { step: "build", ok: true }, { step: "verify", ok: false },
        ] });
      });
      expect(await page.locator("#progress-track").getAttribute("aria-valuenow")).toBe("67");
      for (const [steps, expected] of [
        [[{ step: "capture", ok: false }], "8"],
        [[{ step: "capture", ok: true }, { step: "build", ok: false }], "33"],
        [[{ step: "capture", ok: true }, { step: "build", ok: true }, { step: "verify", ok: true }], "99"],
      ] as const) {
        await page.evaluate((records) => {
          const w = window as unknown as { __es: { emit: (job: unknown) => void } };
          w.__es.emit({ id: "J1", status: "FAILED", steps: records });
        }, steps);
        expect(await page.locator("#progress-track").getAttribute("aria-valuenow")).toBe(expected);
        expect(await page.locator("#progress-pct").innerText()).toBe(expected);
      }
    } finally { await page.close(); }
  });

  it("可用等级不标记为低分失败色", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await openWithJob({
      ...BASE_JOB, status: "S4", failure: undefined,
      score: { total: 85, grade: "可用", pixel: 90, visual: 0.9, structure: 0.8, fidelity: null },
    });
    try {
      await page.waitForSelector("#screen-4:not([hidden])");
      expect(await page.locator(".score-badge").first().getAttribute("class")).toContain("mid");
      expect(await page.locator(".score-badge").first().getAttribute("class")).not.toContain("lo");
    } finally { await page.close(); }
  });

  it("切换到多屏任务时清除上一任务跳过报告的标记", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await openWithJob({ ...BASE_JOB, status: "S2", failure: undefined, singlePage: true });
    try {
      await page.waitForSelector('.step.skipped[data-step="3"]');
      await page.evaluate(() => {
        const w = window as unknown as { __es: { emit: (job: unknown) => void } };
        w.__es.emit({ id: "J2", url: "https://multi.test", status: "S2", seq: 2,
          singlePage: false, message: "多屏采集完成", steps: [] });
      });
      await page.waitForSelector("#screen-3:not([hidden])");
      expect(await page.locator('.step[data-step="3"]').getAttribute("class")).not.toContain("skipped");
    } finally { await page.close(); }
  });
  it("磁盘恢复的任务不把未知像素分显示成零，仍可预览下载", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await openWithJob({
      ...BASE_JOB, status: "S4", failure: undefined,
      score: { total: 97.5, grade: "优秀", pixel: null, visual: 0.98, structure: 0.94, fidelity: null },
      artifacts: { html: "out/page.html" },
    });
    try {
      await page.waitForSelector("#screen-4:not([hidden])");
      expect(await page.locator("#score-row").innerText()).toContain("97.5");
      expect(await page.locator("#score-row").innerText()).not.toContain("整页像素一致度");
      await page.click("#to-download");
      expect(await page.locator("#preview-btn").getAttribute("href")).toBe("/files/J1/out/page.html");
      expect(await page.locator("#download-btn").getAttribute("href")).toBe("/api/jobs/J1/download");
    } finally { await page.close(); }
  });
  it("CAPTURE_FAILED 点「重试」回输入页、保留 URL、不重复提交", async () => {
    if (!browser) return void expect(skipReason).toBeTruthy();
    const page = await openWithJob({ ...BASE_JOB, mode: "archive", maxPages: 3, maxArchiveBytes: 524288, maxAssetsByType: { font: 2 } });
    await page.waitForSelector("#failure-box:not([hidden])");
    await page.click("#act-retry");
    expect(await page.inputValue("#limit-pages")).toBe("3");
    expect(await page.inputValue("#budget-total")).toBe("0.5");
    expect(await page.inputValue("#quota-font")).toBe("2");
    await page.waitForTimeout(100);
    expect(await page.locator("#screen-1").isVisible()).toBe(true);
    expect(await page.inputValue("#url-input")).toBe("https://bad.test/path");
    expect(await page.evaluate(`window.__fetchCalls.length`)).toBe(1);
    await page.close();
  });

  it("BUILD_FAILED 点「重试」会用同一 URL 重新提交", async () => {
    if (!browser) return void expect(skipReason).toBeTruthy();
    const job = { ...BASE_JOB, failure: { ...(BASE_JOB.failure as object), code: "BUILD_FAILED" } };
    const page = await openWithJob(job);
    await page.waitForSelector("#failure-box:not([hidden])");
    await page.click("#act-retry");
    await page.waitForTimeout(200);
    const calls = (await page.evaluate(`window.__fetchCalls`)) as Array<{ url: string }>;
    expect(calls.length).toBe(2);
    expect(calls[1]!.url).toBe("https://bad.test/path");
    await page.close();
  });

  it("终态关闭 EventSource（不留重连）", async () => {
    if (!browser) return void expect(skipReason).toBeTruthy();
    const page = await openWithJob(BASE_JOB);
    await page.waitForSelector("#failure-box:not([hidden])");
    expect(await page.evaluate(`window.__esClosed`)).toBe(true);
    await page.close();
  });

  it("服务端文本按纯文本渲染（不产生 img/script 节点）", async () => {
    if (!browser) return void expect(skipReason).toBeTruthy();
    const evil = `<img src=x onerror="window.__xss=1"><script>window.__xss=2<\/script>`;
    const job = {
      ...BASE_JOB,
      status: "S2",
      failure: undefined,
      message: evil,
      steps: [{ step: "capture", ok: false, detail: evil }],
    };
    const page = await openWithJob(job);
    await page.waitForSelector("#screen-3:not([hidden])");
    const r = (await page.evaluate(`(function(){
      return {
        xss: window.__xss === undefined ? null : window.__xss,
        img: document.querySelectorAll('#step-log img, #capture-cards img').length,
        script: document.querySelectorAll('#step-log script, #capture-cards script').length,
        text: document.getElementById('step-log').textContent,
      };
    })()`)) as { xss: unknown; img: number; script: number; text: string };
    expect(r.xss).toBeNull();
    expect(r.img).toBe(0);
    expect(r.script).toBe(0);
    expect(r.text).toContain("<img");
    await page.close();
  });

  it("兜底按钮回输入页并清空 URL", async () => {
    if (!browser) return void expect(skipReason).toBeTruthy();
    const page = await openWithJob(BASE_JOB);
    await page.waitForSelector("#failure-box:not([hidden])");
    await page.click("#act-fallback");
    await page.waitForTimeout(100);
    expect(await page.locator("#screen-1").isVisible()).toBe(true);
    expect(await page.inputValue("#url-input")).toBe("");
    await page.close();
  });

  it("灯箱拖动改变擦除位置（只改 CSS 变量，不重排图片）", async () => {
    if (!browser) return void expect(skipReason).toBeTruthy();
    const page = await openWithJob({
      ...BASE_JOB,
      status: "S4",
      failure: undefined,
      score: { total: 97.5, grade: "优秀", pixel: 98.8, visual: 0.98, structure: 0.94, fidelity: null },
      artifacts: { html: "out/page.html" },
    });
    try {
      await page.waitForSelector("#screen-4:not([hidden])");
      const r = (await page.evaluate(`(function(){
        var range = document.getElementById("wipe-range");
        var wipe = document.getElementById("wipe");
        var before = wipe.style.getPropertyValue("--x");
        range.value = "24";
        range.dispatchEvent(new Event("input", { bubbles: true }));
        return {
          before: before,
          after: wipe.style.getPropertyValue("--x"),
          touched: wipe.classList.contains("is-touched"),
        };
      })()`)) as { before: string; after: string; touched: boolean };
      expect(r.before).toBe("50%");
      expect(r.after).toBe("24%");
      expect(r.touched).toBe(true);
    } finally { await page.close(); }
  });

  it("示例地址只填入不提交，截图支持切换，窄屏输入无横向溢出", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await browser!.newPage();
    try {
      let posts = 0;
      await page.route("**/api/jobs", (route) => {
        if (route.request().method() === "POST") posts++;
        return route.fulfill({ json: { jobs: [] } });
      });
      await page.goto(server!.url);
      await page.click("#flip-stage");
      expect(await page.locator("#stage-name").innerText()).toBe("原站");
      await page.click("#flip-stage");
      expect(await page.locator("#stage-name").innerText()).toBe("静态分身");
      await page.setViewportSize({width: 320, height: 640});
      await page.click("#use-example");
      expect(await page.getByLabel("网页地址").inputValue()).toBe("https://example.com");
      expect(posts).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    } finally { await page.close(); }
  });

  it("长截图可滚到末尾，切换差异图、进交付再返回均保留位置和嵌套入口", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await browser!.newPage({viewport:{width:390,height:844}, reducedMotion:"reduce"});
    const job = { ...BASE_JOB, status: "S4", failure: undefined,
      score: {total:100, grade:"优秀", visual:1, structure:1, pixel:100},
      artifacts: { html:"out/guide/page.html", shots:["shots/1440.png"], diffPng:"out/diff.png", report:"out/report.json" } };
    try {
      await page.route("**/api/jobs", r => r.fulfill({json:{jobs:[job]}}));
      await page.route("**/api/jobs/J1", r => r.fulfill({json:job}));
      await page.route("**/files/J1/**", r => r.fulfill({contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="2000"><rect width="400" height="2000" fill="white"/></svg>'}));
      await page.route("**/files/J1/out/report.json", r => r.fulfill({json:{pageChecks:{
        anchors:3, missing:1, otherLinks:2, images:4, broken:0, sourceForms:1, forms:0, sourceButtons:2, buttons:2
      }}}));
      await page.goto(server!.url);
      await page.click(".recent-item");
      await page.waitForSelector('#wipe[data-view="split"]:visible');
      await page.getByText("页内链接 3 个，缺少目标 1 个").waitFor();
      expect(await page.locator("#page-checks .attention").allTextContents()).toEqual([
        "页内链接 3 个，缺少目标 1 个", "表单（采集 → 产物）1 → 0"
      ]);
      expect(await page.locator(".short-mark").count()).toBe(0);
      const pos = await page.locator("#wipe").evaluate(e => { e.scrollTop = e.scrollHeight; return e.scrollTop; });
      expect(pos).toBeGreaterThan(500);
      await page.click('button[data-view="diff"]');
      expect(await page.locator("#img-diff").isVisible()).toBe(true);
      expect(await page.locator("#img-render").isVisible()).toBe(false);
      expect(await page.locator("#wipe").evaluate(e => e.scrollTop)).toBe(pos);
      await page.click("#to-download");
      expect(await page.locator("#entry-file").innerText()).toBe("guide/page.html");
      expect(await page.locator("#preview-btn").getAttribute("href")).toBe("/files/J1/out/guide/page.html");
      await page.click("#back-score");
      expect(await page.locator("#wipe").evaluate(e => e.scrollTop)).toBe(pos);
      expect(await page.locator("#wipe").getAttribute("data-view")).toBe("diff");
      await page.click("#reset-view");
      expect(await page.locator("#wipe").evaluate(e => e.scrollTop)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    } finally { await page.close(); }
  });

  it("历史任务缺图会明确提示，仍能进入交付页", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await openWithJob({ ...BASE_JOB, status:"S4", failure:undefined, artifacts:{html:"out/entry.html"} });
    try {
      await page.getByText("截图不可用，可继续查看交付文件。", {exact:true}).waitFor();
      expect(await page.locator("#page-checks").innerText()).toContain("暂无检查记录");
      expect(await page.locator(".view-modes button:disabled").count()).toBe(4);
      expect(await page.locator("#wipe").isHidden()).toBe(true);
      await page.click("#to-download");
      expect(await page.locator("#download-btn").getAttribute("href")).toBe("/api/jobs/J1/download");
    } finally { await page.close(); }
  });

  it("最近任务行直接显示失败原因，可重跑的才标「可重试」", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await browser!.newPage();
    const buildFail = { ...BASE_JOB, id: "F1", status: "FAILED",
      failure: { code: "BUILD_FAILED", reason: "生成阶段遇到不支持的样式\n请重试", actionRetry: "x", actionFallback: "y" } };
    const captureFail = { ...BASE_JOB, id: "F2", status: "FAILED",
      failure: { code: "CAPTURE_FAILED", reason: "页面打不开", actionRetry: "x", actionFallback: "y" } };
    try {
      await page.route("**/api/jobs", r => r.fulfill({ json: { jobs: [buildFail, captureFail] } }));
      await page.goto(server!.url);
      await page.locator(".recent-item").first().waitFor();
      const rows = await page.locator(".recent-item").evaluateAll((els) => els.map((e) => ({
        reason: e.querySelector(".recent-reason")?.textContent ?? "",
        retry: !!e.querySelector(".recent-retry"),
      })));
      // 原因要展示，且换行被压平（行高不被撑开）
      expect(rows.some((r) => r.reason === "生成阶段遇到不支持的样式 请重试")).toBe(true);
      // 构建失败可重跑，采集失败必须先改地址
      expect(rows.find((r) => r.reason.startsWith("生成阶段"))!.retry).toBe(true);
      expect(rows.find((r) => r.reason === "页面打不开")!.retry).toBe(false);
    } finally { await page.close(); }
  });

  it("关键标题缺失时评分页单独提醒，包含缺失的标题文字", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await browser!.newPage();
    const job = { ...BASE_JOB, status: "S4", failure: undefined,
      score: { total:100, grade:"优秀", visual:1, structure:1, pixel:100 },
      artifacts: { html:"out/index.html", shots:["shots/1440.png"], diffPng:"out/diff.png", report:"out/report.json" } };
    try {
      await page.route("**/api/jobs", r => r.fulfill({json:{jobs:[job]}}));
      await page.route("**/api/jobs/J1", r => r.fulfill({json:job}));
      await page.route("**/files/J1/**", r => r.fulfill({contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="900"><rect width="400" height="900" fill="white"/></svg>'}));
      await page.route("**/files/J1/out/report.json", r => r.fulfill({json: {
        pageChecks: { anchors:3, missing:0, otherLinks:0, images:4, broken:0, sourceForms:0, forms:0, sourceButtons:0, buttons:0 },
        keyText: { total: 2, missing: 1, missingItems: [{ text: "一条旧街", tag: "h1" }] }
      }}));
      await page.goto(server!.url);
      await page.click(".recent-item");
      await page.waitForSelector('#wipe[data-view="split"]:visible');
      await page.getByText("关键标题 2 处，产物缺少 1 处：「一条旧街」").waitFor();
      expect(await page.locator("#page-checks .attention").allTextContents()).toContain("关键标题 2 处，产物缺少 1 处：「一条旧街」");
    } finally { await page.close(); }
  });

  it("失败时收起扫描台，不让它看起来还在跑", async () => {
    if (!browser) return void expect(skipReason).toBeTruthy();
    const page = await openWithJob(BASE_JOB);
    await page.waitForSelector("#failure-box:not([hidden])");
    expect(await page.locator("#scanner").isHidden()).toBe(true);
    await page.close();
  });

  it("镜像任务（mode=archive）：显示完整性通过、镜像摘要与 HTTP 打开指引，不显示像素评分与截图对照", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await openWithJob({
      ...BASE_JOB,
      id: "JA1",
      mode: "archive",
      status: "S4",
      failure: undefined,
      singlePage: true,
      gate: { pass: true, failures: [] },
      archive: { htmlRel: "index.html", assetsOk: 12, assetsFail: 0, assetsSkipped: 0, totalRefs: 18, failedDownload: 0, anchors: 6, anchorsLocalized: 4, anchorsToOrigin: 2, warnings: [] },
      artifacts: { html: "site/index.html", meta: "archive.meta.json", shots: [] },
    });
    try {
      await page.waitForSelector("#gate-box:not([hidden])");
      expect(await page.locator("#result-title").innerText()).toBe("镜像影分身");
      expect(await page.locator("#gate-box").getAttribute("class")).toContain("pass");
      expect(await page.locator("#gate-box").innerText()).toContain("内容完整性门禁：通过");
      expect(await page.locator("#score-row").isHidden()).toBe(true);
      expect(await page.locator("#review-sec").isHidden()).toBe(true);
      expect(await page.locator("#page-checks-sec").isHidden()).toBe(true);
      expect(await page.locator("#archive-summary").isVisible()).toBe(true);
      expect(await page.locator("#archive-summary").innerText()).toContain("资源成功");
      expect(await page.locator("#archive-summary").innerText()).toContain("12");
      expect(await page.locator("#entry-guide-text").innerText()).toContain("HTTP");
      expect(await page.locator("#entry-file").innerText()).toBe("site/index.html");
      expect(await page.locator("#preview-btn").getAttribute("href")).toBe("/files/JA1/site/index.html");
      expect(await page.locator("#handoff-score").innerText()).toContain("完整性通过");
    } finally { await page.close(); }
  });

  it("重建任务 gate 未通过：置顶红条列缺字缺图，原「优秀」角标改为「未通过」，不让人误当可交付", async () => {
    expect(browser, skipReason).not.toBeNull();
    const page = await openWithJob({
      ...BASE_JOB,
      id: "JG1",
      mode: "rebuild",
      status: "S4",
      failure: undefined,
      gate: { pass: false, failures: ["文字缺失 2/10 段（页尾 2）：如「商店」", "SVG 缺失：源站 3 个，产物渲染 0 个"] },
      score: { total: 90.6, grade: "优秀", visual: 0.98, structure: 0.79, pixel: 99.3, fidelity: null },
      artifacts: { html: "out/index.html", shots: ["shots/1440.png"], diffPng: "out/diff.png", report: "out/report.json" },
    });
    try {
      await page.waitForSelector("#gate-box:not([hidden])");
      expect(await page.locator("#gate-box").getAttribute("class")).toContain("fail");
      expect(await page.locator("#gate-box").innerText()).toContain("内容完整性门禁：未通过");
      expect(await page.locator("#gate-box").innerText()).toContain("文字缺失 2/10 段");
      const badge = page.locator(".score-badge").first();
      expect(await badge.getAttribute("class")).toContain("lo");
      expect(await badge.innerText()).toContain("未通过");
      expect(await badge.innerText()).not.toContain("优秀");
    } finally { await page.close(); }
  });
});
