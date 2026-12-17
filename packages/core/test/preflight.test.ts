import { afterEach, describe, expect, it, vi } from "vitest";
import { judgePreflight, visibleTextOf, crossCheck, preflight } from "../src/capture/preflight";
import type { CaptureResult, KageNode } from "../src/ir/schema";

/**
 * 采集前预检（R70）。
 * 依据 scope-and-fingerprint：判级在动手之前。本仓原先唯一的前置校验只查协议，
 * 可做性判断全在 3.7~20s 的完整采集之后。
 */

const J = (o: Parameters<typeof judgePreflight>[0]) => judgePreflight(o);

afterEach(() => {
  vi.restoreAllMocks();
});

/** 造一段「正常内容页」的 HTML */
const richHtml = `<!DOCTYPE html><html><body>
  <header><nav><a href="/">首页</a><a href="/a">产品</a></nav></header>
  <main><h1>这是一个正常的页面标题</h1>
  <p>这里有一段足够长的正文内容，用来通过可见文字量的检查门槛。</p>
  <img src="a.png"><img src="b.png"></main>
  <footer>版权信息</footer></body></html>`;

describe("preflight · 出站守卫（R84）", () => {
  it("默认模式在 fetch 前拒绝环回地址", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await preflight("http://127.0.0.1:5184/");
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("私有/保留网段");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("显式试用模式允许环回预检，但仍拒绝元数据别名且不发请求", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(richHtml, { status: 200, headers: { "content-type": "text/html" } }),
    );
    const allowed = await preflight("http://127.0.0.1:5184/", 15_000, { allowLoopback: true });
    expect(allowed.ok).toBe(true);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();
    const metadataFetch = vi.spyOn(globalThis, "fetch");
    const blocked = await preflight("http://metadata.google.internal/", 15_000, { allowLoopback: true });
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toContain("云元数据地址");
    expect(metadataFetch).not.toHaveBeenCalled();
  });
});

describe("visibleTextOf（R70）", () => {
  it("剥离 script / style / 注释 / 标签", () => {
    const html = `<div>文字<script>var x="不该算"</script><style>.a{color:red}</style><!-- 注释也不该算 --></div>`;
    const t = visibleTextOf(html);
    expect(t).toContain("文字");
    expect(t).not.toContain("不该算");
    expect(t).not.toContain("color");
    expect(t).not.toContain("注释");
  });
});

describe("judgePreflight · 硬拦截（R70）", () => {
  it("HTTP 404 → 拦截 http-error", () => {
    const r = J({ requestedUrl: "https://x.com/a", status: 404, finalUrl: "https://x.com/a", html: "<h1>404</h1>" });
    expect(r.ok).toBe(false);
    expect(r.blockedBy).toBe("http-error");
  });

  it("网络失败（status=null）→ 拦截 http-error，并带上错误信息", () => {
    const r = J({ requestedUrl: "https://x.com", status: null, finalUrl: null, html: "", fetchError: "ENOTFOUND" });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("ENOTFOUND");
  });

  it("跨域重定向 → 拦截 cross-domain（域名易主/迁移）", () => {
    const r = J({ requestedUrl: "https://old.com/p", status: 200, finalUrl: "https://new-domain.com/p", html: richHtml });
    expect(r.ok).toBe(false);
    expect(r.blockedBy).toBe("cross-domain");
  });

  it("www 与裸域之间不算跨域（同一站）", () => {
    const r = J({ requestedUrl: "https://example.com/", status: 200, finalUrl: "https://www.example.com/", html: richHtml });
    expect(r.ok).toBe(true);
  });

  it("空壳页（无内容、无脚本）→ 拦截 empty-shell", () => {
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html: "<html><body></body></html>" });
    expect(r.ok).toBe(false);
    expect(r.blockedBy).toBe("empty-shell");
  });

  it("纯 canvas 站 → 拦截 canvas-only（本仓不擅长）", () => {
    const html = `<html><body><canvas id="gl"></canvas><canvas id="gl2"></canvas></body></html>`;
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html });
    expect(r.ok).toBe(false);
    expect(r.blockedBy).toBe("canvas-only");
  });

  it("反爬挑战页（Cloudflare 强特征）→ 拦截 challenge 并给出不绕过提示", () => {
    const html = `<html><head><title>Just a moment...</title></head><body><div id="challenge-platform"></div><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>`;
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html });
    expect(r.ok).toBe(false);
    expect(r.blockedBy).toBe("challenge");
    expect(r.reason).toContain("反爬/人机验证");
    expect(r.advice).toContain("不绕过");
    expect(r.facts.challengeMarkers).toContain("cloudflare-challenge");
  });

  it("百度安全验证薄页 → 拦截 challenge；正常登录页出现“验证码”但有正文 → 放行不误拦", () => {
    const baidu = `<html><head><title>百度安全验证</title></head><body>百度安全验证<script>window._risk=1</script></body></html>`;
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html: baidu });
    expect(r.ok).toBe(false);
    expect(r.blockedBy).toBe("challenge");
    expect(r.facts.challengeMarkers).toContain("baidu-security");

    const normalLogin = richHtml.replace("</body>", `<form><p>登录后查看订单，请输入手机验证码：</p><input name="code"></form></body>`);
    const ok = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html: normalLogin });
    expect(ok.ok).toBe(true);
    expect(ok.blockedBy).toBeNull();
  });

  it("薄页 + 弱挑战特征 或 403/429 + 挑战特征 → 拦截 challenge", () => {
    const weakThin = `<html><body><p>请完成验证</p><script>var a=1</script></body></html>`;
    const r1 = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html: weakThin });
    expect(r1.ok).toBe(false);
    expect(r1.blockedBy).toBe("challenge");
    expect(r1.facts.challengeMarkers).toContain("generic-challenge");

    const statusThin = `<html><body><script>document.title="Just a moment..."</script></body></html>`;
    const r2 = J({ requestedUrl: "https://x.com", status: 403, finalUrl: "https://x.com", html: statusThin });
    expect(r2.ok).toBe(false);
    expect(r2.blockedBy).toBe("challenge");
  });
});

describe("judgePreflight · 放行与提示（R70）", () => {
  it("正常内容页 → 放行", () => {
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html: richHtml });
    expect(r.ok).toBe(true);
    expect(r.blockedBy).toBeNull();
  });

  it("⚠ CSR 空壳（无可见内容但有框架标记）→ **放行但提示风险**，不硬拦", () => {
    // 本仓会等 JS 渲染，所以不能硬拦；但必须提示「可能只有首屏骨架」
    const html = `<html><body><div id="app"></div><script>window.__NUXT__={}</script></body></html>`;
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html });
    expect(r.ok).toBe(true);
    expect(r.facts.shellMarkers.length).toBeGreaterThan(0);
    expect(r.advice).toContain("骨架");
  });

  it("空壳 + 框架标记必须放行（M2 变异实测：无条件硬拦会误杀所有 Vue/React 站）", () => {
    // 这条锁住「放行条件里必须有 visible<20」：
    // 若改成「有框架标记就拦」，纯 CSR 站会被全部拦掉 —— 而它们恰恰是本仓能靠等 JS 渲染吃下的
    const html = `<html><body><div id="app"></div></body>` + `<script>window.__NUXT__={}</script></body></html>`;
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html });
    expect(r.facts.shellMarkers.length).toBeGreaterThan(0);
    expect(r.ok).toBe(true); // 空壳且有框架 → 仍放行（提示风险，不硬拦）
    expect(r.blockedBy).toBeNull();
  });

  it("有内容 + 有框架标记 → 正常放行，不因为框架名就判死", () => {
    // ⚠ 防误拦：Vue/React 站很常见，有实际内容就不该拦
    const html = richHtml.replace("</body>", `<script>window.__NUXT__={}</script></body>`);
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html });
    expect(r.ok).toBe(true);
    expect(r.blockedBy).toBeNull();
  });

  it("facts 记录客观数据（便于核对判据是否合理）", () => {
    const r = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html: richHtml });
    expect(r.facts.status).toBe(200);
    expect(r.facts.htmlBytes).toBeGreaterThan(0);
    expect(r.facts.visibleTextChars).toBeGreaterThan(20);
    expect(r.facts.tagCount).toBeGreaterThan(10);
  });
});

describe("crossCheck · 预检与真实采集是否口径一致（R70）", () => {
  const cap = (n: number, textLen: number): CaptureResult =>
    ({
      nodes: Array.from({ length: n }, (_, i) => ({ id: `${i}`, parent: null, depth: 0, tag: "div", style: {}, rect: [0, 0, 1, 1], text: "x".repeat(Math.ceil(textLen / n)) })) as KageNode[],
      risks: [],
      meta: {},
      stats: {},
    }) as unknown as CaptureResult;

  it("预检放行 + 真实采集有内容 → 不冲突", () => {
    const pre = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html: richHtml });
    expect(crossCheck(pre, cap(50, 500)).diverged).toBe(false);
  });

  it("预检放行 + 真实采集几乎为空 → 冲突（预检过于乐观）", () => {
    const pre = J({ requestedUrl: "https://x.com", status: 200, finalUrl: "https://x.com", html: richHtml });
    const r = crossCheck(pre, cap(3, 5));
    expect(r.diverged).toBe(true);
    expect(r.note).toContain("过于乐观");
  });

  it("预检拦截 + 真实采集有内容 → 冲突（预检过于悲观/误拦）", () => {
    const pre = J({ requestedUrl: "https://x.com", status: 404, finalUrl: "https://x.com", html: "" });
    const r = crossCheck(pre, cap(100, 1000));
    expect(r.diverged).toBe(true);
    expect(r.note).toContain("过于悲观");
  });
});
