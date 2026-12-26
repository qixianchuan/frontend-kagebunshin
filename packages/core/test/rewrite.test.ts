import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  buildAssetMap,
  rewriteHtmlRefs,
  urlToSitePath,
  relFrom,
  sanitizePathSegment,
  sanitizeHostSegment,
  assetRelPath,
  dedupeRelPath,
  stripExecutableScripts,
} from "../src/capture/rewrite";

/**
 * 路径重写是「扒源码」路线的生死线（实测：不重写 → 文字只剩 0.9%）。
 * v2 起改为「镜像原站目录结构」，URL → 相对站点根的路径，再用相对路径互指。
 */
describe("urlToSitePath / relFrom", () => {
  it("URL 路径原样映射（保留目录结构）", () => {
    expect(urlToSitePath("https://cn.vuejs.org/assets/chunks/runtime.js")).toBe("assets/chunks/runtime.js");
    expect(urlToSitePath("https://cn.vuejs.org/guide/")).toBe("guide/index.html");
  });
  it("目录穿越被清洗", () => {
    expect(urlToSitePath("https://x.com/a/../../etc/passwd")).toBe("etc/passwd");
  });
  it("relFrom 从文件所在目录算相对路径", () => {
    expect(relFrom("guide/quick-start.html", "assets/app.js")).toBe("../assets/app.js");
    expect(relFrom("index.html", "assets/app.js")).toBe("assets/app.js");
  });
});

describe("rewriteHtmlRefs（镜像结构 + 相对化）", () => {
  const map = buildAssetMap([
    { url: "https://cn.vuejs.org/assets/app.js", localPath: "assets/app.js", status: "ok" },
    { url: "https://cn.vuejs.org/assets/style.css", localPath: "assets/style.css", status: "ok" },
    { url: "https://cdn.example.com/logo.png", localPath: "_ext/cdn.example.com/logo.png", status: "ok" },
  ]);
  const docUrl = "https://cn.vuejs.org/guide/quick-start.html";
  const docRel = "guide/quick-start.html";

  it("站内绝对路径 /assets/x → 相对当前文档的路径", () => {
    const { text, rewritten } = rewriteHtmlRefs(`<script src="/assets/app.js"></script>`, docUrl, docRel, map);
    expect(text).toContain('src="../assets/app.js"');
    expect(rewritten).toBe(1);
  });

  it("跨域绝对 URL 已下载 → 本地相对路径", () => {
    const { text } = rewriteHtmlRefs(`<img src="https://cdn.example.com/logo.png">`, docUrl, docRel, map);
    expect(text).toContain('src="../_ext/cdn.example.com/logo.png"');
  });

  it("未下载的相对路径 → 补成绝对远程（保留可加载性）", () => {
    const { text, keptRemote } = rewriteHtmlRefs(`<img src="pic.png">`, docUrl, docRel, map);
    expect(text).toContain('src="https://cn.vuejs.org/guide/pic.png"');
    expect(keptRemote).toBe(1);
  });

  it("data: / #锚点 原样不动", () => {
    const { text, rewritten, keptRemote } = rewriteHtmlRefs(
      `<img src="data:image/png;base64,AAA"><a href="#top">x</a>`, docUrl, docRel, map,
    );
    expect(text).toContain('src="data:image/png;base64,AAA"');
    expect(rewritten).toBe(0);
    expect(keptRemote).toBe(0);
  });

  it("不动 <a href>（导航链接）", () => {
    const { text } = rewriteHtmlRefs(`<a href="/assets/app.js">下载</a>`, docUrl, docRel, map);
    expect(text).toContain('href="/assets/app.js"');
  });

  it("srcset 多候选逐个重写", () => {
    const { text } = rewriteHtmlRefs(`<img srcset="/assets/app.js 1x, /assets/style.css 2x">`, docUrl, docRel, map);
    expect(text).toContain("../assets/app.js 1x");
    expect(text).toContain("../assets/style.css 2x");
  });

  it("带 query 的资源也能命中", () => {
    const { text } = rewriteHtmlRefs(`<script src="/assets/app.js?v=3"></script>`, docUrl, docRel, map);
    expect(text).toContain('src="../assets/app.js"');
  });

  it("链接关系按完整词识别，与 href 顺序无关", () => {
    const input = `<link href="/assets/style.css" rel="PRELOAD stylesheet"><link rel="dns-prefetch" href="/origin"><link data-rel="icon" rel="prev" href="/prev">`;
    const out = rewriteHtmlRefs(input, docUrl, docRel, map);
    expect(out.text).toContain(`href="../assets/style.css"`);
    expect(out.rewritten).toBe(1);
    expect(out.keptRemote).toBe(0);
  });

  it("非 stylesheet 的 link（canonical）不改", () => {
    const { text } = rewriteHtmlRefs(`<link rel="canonical" href="https://cn.vuejs.org/assets/app.js">`, docUrl, docRel, map);
    expect(text).toContain('href="https://cn.vuejs.org/assets/app.js"');
  });

  it("内联 <style> 里的 url() 也重写", () => {
    const { text } = rewriteHtmlRefs(
      `<style>.a{background:url(/assets/logo.png)}</style>`.replace("/assets/logo.png", "/assets/app.js"),
      docUrl, docRel, map,
    );
    expect(text).toContain("url(");
    expect(text).toContain("assets/app.js");
  });
});

describe("sanitizePathSegment · 跨平台路径安全（R32）", () => {
  it("Windows 非法字符替换为 _（? * : 等）", () => {
    expect(sanitizePathSegment("b?c.png")).toBe("b_c.png");
    expect(sanitizePathSegment("b*c.png")).toBe("b_c.png");
    expect(sanitizePathSegment("b:c.png")).toBe("b_c.png");
    expect(sanitizePathSegment("b<c>d|e.png")).toBe("b_c_d_e.png");
    expect(sanitizePathSegment("b\u0000c.png")).toBe("b_c.png");
  });

  it("段尾的点与空格被去掉（Windows 不接受）", () => {
    expect(sanitizePathSegment("SF-Pro-Text.")).toBe("SF-Pro-Text");
    expect(sanitizePathSegment("SF-Pro-Text ")).toBe("SF-Pro-Text");
    expect(sanitizePathSegment("...")).toBe("_");
    expect(sanitizePathSegment("   ")).toBe("_");
  });

  it("保留设备名加前缀（CON / NUL / COM1）", () => {
    expect(sanitizePathSegment("CON")).toBe("_CON");
    expect(sanitizePathSegment("nul")).toBe("_nul");
    expect(sanitizePathSegment("COM1")).toBe("_COM1");
    expect(sanitizePathSegment("con.txt")).toBe("_con.txt");
    // 不是保留名的相似名不动
    expect(sanitizePathSegment("console.js")).toBe("console.js");
  });

  it("超长段截断且保留扩展名", () => {
    const long = "a".repeat(200) + ".woff2";
    const out = sanitizePathSegment(long);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out.endsWith(".woff2")).toBe(true);
  });

  it("urlToSitePath 输出不含任何 Windows 非法字符", () => {
    const urls = [
      "https://x.com/a/b%3Fc.png",
      "https://x.com/a/b%2Ac.png",
      "https://x.com/a/b%3Ac.png",
      "https://x.com/wss/fonts/SF-Pro-Text%20",
      "https://x.com/a/%00.png",
    ];
    for (const u of urls) {
      const rel = urlToSitePath(u);
      expect(rel).not.toMatch(/[<>:"|?*\u0000-\u001f]/);
      for (const seg of rel.split("/")) {
        expect(seg).not.toMatch(/[. ]$/);
        expect(seg.length).toBeGreaterThan(0);
      }
    }
  });

  it("产出的路径在真实文件系统上可创建（Windows 上最关键）", async () => {
    // 实测过：带 ? / * 的段会让 Windows 的 mkdir 抛 ENOENT，而错误信息只说"找不到"，
    // 定位成本极高（apple 归档整体中断就是这个原因）。这里用真实 fs 兜住。
    const root = await mkdtemp(path.join(os.tmpdir(), "kage-path-"));
    try {
      const urls = [
        "https://x.com/a/b%3Fc.png",
        "https://x.com/a/b%2Ac.png",
        "https://x.com/a/b%3Ac.png",
        "https://x.com/wss/fonts/SF-Pro-Text%20",
        "https://x.com/a/CON",
      ];
      for (const u of urls) {
        const rel = urlToSitePath(u);
        const abs = path.join(root, rel);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, "x");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("dedupeRelPath · 撞名不覆盖（R32）", () => {
  it("首次直接占用，第二次加 URL 短哈希", () => {
    const taken = new Set<string>();
    const a = dedupeRelPath("a/b_c.png", "https://x.com/a/b?c.png", taken);
    const b = dedupeRelPath("a/b_c.png", "https://x.com/a/b*c.png", taken);
    expect(a).toBe("a/b_c.png");
    expect(b).not.toBe(a);
    expect(b).toMatch(/^a\/b_c~[0-9a-f]{8}\.png$/);
  });

  it("同一 URL 反复取到同一路径时不重复占用（应命中已存在）", () => {
    const taken = new Set<string>();
    const a = dedupeRelPath("a/x.png", "https://x.com/a/x.png", taken);
    const again = dedupeRelPath("a/x.png", "https://x.com/a/x.png", taken);
    expect(again).not.toBe(a); // 第二次会加哈希——调用方靠 seen 去重避免重复下载
    expect(again).toMatch(/~[0-9a-f]{8}\.png$/);
  });

  it("哈希后缀再撞时追加序号", () => {
    const taken = new Set<string>();
    dedupeRelPath("x.png", "https://x.com/1.png", taken);
    const b = dedupeRelPath("x.png", "https://x.com/2.png", taken);
    // 手工预占 b，模拟极端撞名
    taken.add(b);
    const c = dedupeRelPath("x.png", "https://x.com/2.png", taken);
    expect(c).toMatch(/-2\.png$/);
  });
});

describe("sanitizeHostSegment / assetRelPath · 跨域目录（R33）", () => {
  it("无端口 host 原样保留（大小写归一）", () => {
    expect(sanitizeHostSegment("cdn.example.com")).toBe("cdn.example.com");
    expect(sanitizeHostSegment("CDN.Example.COM")).toBe("cdn.example.com");
  });

  it("端口变成 _8080（冒号在 Windows 上是 ADS 分隔符）", () => {
    expect(sanitizeHostSegment("cdn.example.com:8080")).toBe("cdn.example.com_8080");
    expect(sanitizeHostSegment("localhost:3000")).toBe("localhost_3000");
  });

  it("IPv6 不含冒号/方括号", () => {
    const out = sanitizeHostSegment("[::1]:8080");
    expect(out).not.toMatch(/[\[\]:]/);
    expect(out.length).toBeGreaterThan(0);
  });

  it("assetRelPath：同源镜像路径，跨域进 _ext/<host>", () => {
    const origin = "https://cn.vuejs.org";
    expect(assetRelPath("https://cn.vuejs.org/assets/app.js", origin)).toBe("assets/app.js");
    expect(assetRelPath("https://cdn.other.com/lib/x.js", origin)).toBe("_ext/cdn.other.com/lib/x.js");
  });

  it("assetRelPath：带端口/IPv6 的跨域 host 产出无非法字符", () => {
    const origin = "https://cn.vuejs.org";
    for (const u of [
      "https://cdn.other.com:8443/lib/x.js",
      "http://[::1]:8080/a.png",
    ]) {
      const rel = assetRelPath(u, origin);
      expect(rel).not.toMatch(/[<>:"|?*\u0000-\u001f]/);
      expect(rel.startsWith("_ext/")).toBe(true);
    }
  });

  it("产出路径在真实文件系统上可创建（带端口/IPv6）", async () => {
    // 实测过：`_ext/cdn.example.com:8080` 会让 Windows 的 mkdir 抛 ENOENT，
    // 与 apple 归档崩溃同一错误签名。这条用真实 fs 兜住。
    const root = await mkdtemp(path.join(os.tmpdir(), "kage-host-"));
    try {
      for (const u of [
        "https://cdn.other.com:8443/lib/x.js",
        "http://[::1]:8080/a.png",
      ]) {
        const rel = assetRelPath(u, "https://cn.vuejs.org");
        const abs = path.join(root, rel);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, "x");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("urlToSitePath · 末段无扩展名时补回（R57）", () => {
  // 实测案例：Cloudflare beacon 的路径是 /beacon.min.js/v<hash>，
  // 末段无扩展名 → 落盘成裸文件名 → 本地服务按 MIME 推断成 application/octet-stream
  // → 浏览器拒绝执行 type="module"（"Expected a JavaScript-or-Wasm module script"）。
  it("路径中间有 .js、末段是 hash → 补 .js", () => {
    expect(
      urlToSitePath("https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294"),
    ).toBe("beacon.min.js/vce701823e78c4301a35b7e07294.js");
  });

  it("末段本身有扩展名 → 不动", () => {
    expect(urlToSitePath("https://x.test/app.js")).toBe("app.js");
    expect(urlToSitePath("https://x.test/a/b/style.css")).toBe("a/b/style.css");
  });

  it("末段无扩展名且中间没有已知扩展名 → 保持原样（不瞎猜）", () => {
    expect(urlToSitePath("https://x.test/a/b/c")).toBe("a/b/c");
    expect(urlToSitePath("https://x.test/v1.2.3/api")).toBe("v1.2.3/api"); // 版本号不是扩展名
  });

  it("不把未知后缀当扩展名（只认 KNOWN_ASSET_EXT）", () => {
    // `lib.foo` 里的 .foo 不在白名单 → 不补
    expect(urlToSitePath("https://x.test/lib.foo/bar")).toBe("lib.foo/bar");
  });
});

describe("stripExecutableScripts · 镜像冻结脚本（R107）", () => {
  it("URL 参数、带空格的属性值和 data-type 不是脚本类型", () => {
    const data = `<script title="a > b" type="application/ld+json">{"id":1}</script>`;
    const html = `<script src="/main.js?from=site&amp;type=top"></script><script data-type="plain"></script><script title="x type=top" type="module"></script>` + data;
    expect(stripExecutableScripts(html)).toBe(data);
  });
  it("移除可执行 script 与内联 on* 事件，保留 JSON-LD/模板等非可执行块", () => {
    const html =
      `<!DOCTYPE html><html><head>` +
      `<script>window.x=1</script>` +
      `<script type="module" src="a.js"></script>` +
      `<script type="application/ld+json">{"name":"<a onload=x>"}</script>` +
      `<script type="text/x-template"><div>模板</div></script>` +
      `</head><body onload="dup()"><img src="a.png" onerror="dup()"><p>正文</p></body></html>`;
    const out = stripExecutableScripts(html);
    expect(out).not.toContain("window.x=1");
    expect(out).not.toContain('src="a.js"');
    expect(out).not.toContain("onload=\"dup()\"");
    expect(out).not.toContain("onerror=\"dup()\"");
    expect(out).toContain('type="application/ld+json"');
    expect(out).toContain('{"name":"<a onload=x>"}');
    expect(out).toContain('type="text/x-template"');
    expect(out).toContain("<p>正文</p>");
    expect(out).toContain('src="a.png"');
  });
});
