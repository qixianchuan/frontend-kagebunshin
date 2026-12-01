import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { EXTRACT_SCRIPT } from "../src/capture/script";

/**
 * 采集脚本（注入页面的那段）的独立测试。
 *
 * 为什么单独建：`EXTRACT_SCRIPT` 是注入到浏览器里执行的字符串，
 * 之前完全没有单测——所有问题都只能靠跑真实站点才发现。
 * 这轮就因此踩到「采了 visibility:hidden 的折叠菜单文字」，
 * 直到保真度审计报「产物文字 1024/原站 697」才暴露。
 *
 * 这里用 `page.setContent` 构造最小 DOM，直接验证采集结果。
 */

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true, channel: "chrome" });
}, 60_000);

afterAll(async () => {
  await browser?.close().catch(() => {});
});

async function extract(html: string): Promise<Array<Record<string, unknown>>> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setContent(html);
  const r = (await page.evaluate(EXTRACT_SCRIPT)) as { nodes: Array<Record<string, unknown>> };
  await ctx.close();
  return r.nodes;
}

const textsOf = (nodes: Array<Record<string, unknown>>): string[] =>
  nodes.map((n) => n.text).filter((t): t is string => typeof t === "string" && t.length > 0);

describe("EXTRACT_SCRIPT · 不可见文字不采集", () => {
  it("visibility:hidden 自身的文字不采集（实测 vuejs 折叠菜单 308 字的来源）", async () => {
    const nodes = await extract(`<body>
      <div>可见文字</div>
      <div style="visibility:hidden">隐藏文字</div>
    </body>`);
    const t = textsOf(nodes);
    expect(t.join("")).toContain("可见文字");
    expect(t.join("")).not.toContain("隐藏文字");
  });

  it("继承父级 hidden 的子元素文字不采集", async () => {
    const nodes = await extract(`<body>
      <div style="visibility:hidden"><span>继承隐藏</span></div>
      <div>正常</div>
    </body>`);
    const t = textsOf(nodes);
    expect(t.join("")).not.toContain("继承隐藏");
    expect(t.join("")).toContain("正常");
  });

  it("父 hidden 但子显式 visibility:visible —— 必须采集（不能误杀）", async () => {
    // 这是第一版修复引入的 bug：额外查祖先导致把这种合法覆盖误判成隐藏。
    // computed visibility 已含继承结果，只需看本节点的值。
    const nodes = await extract(`<body>
      <div style="visibility:hidden">
        <span style="visibility:visible">显式可见</span>
        <span>继承隐藏</span>
      </div>
    </body>`);
    const t = textsOf(nodes).join("");
    expect(t).toContain("显式可见");
    expect(t).not.toContain("继承隐藏");
  });

  it("display:none 的子树整棵不采集", async () => {
    const nodes = await extract(`<body>
      <div style="display:none">disp-none</div>
      <div>可见</div>
    </body>`);
    const t = textsOf(nodes).join("");
    expect(t).not.toContain("disp-none");
    expect(t).toContain("可见");
  });
});

describe("EXTRACT_SCRIPT · 文字提取规则", () => {
  it("叶子节点的文字被采集", async () => {
    const nodes = await extract(`<body><p>段落文字</p></body>`);
    expect(textsOf(nodes).join("")).toContain("段落文字");
  });

  it("文字 + 纯图标子元素 —— 文字要采集（子元素无文字）", async () => {
    const nodes = await extract(`<body><a href="/x">文档<svg><path d="M0,0"/></svg></a></body>`);
    expect(textsOf(nodes).join("")).toContain("文档");
  });

  it("文字 + 含文字的子元素 —— 父节点不重复记（避免同一句两遍）", async () => {
    const nodes = await extract(`<body><p>外层<em>内层</em></p></body>`);
    const t = textsOf(nodes);
    // 父 p 不应把「外层内层」整体记下来（那会和 em 的文字重复）
    expect(t.filter((x) => x.includes("内层")).length).toBeLessThanOrEqual(1);
    expect(t.join("")).toContain("内层");
  });
});

describe("EXTRACT_SCRIPT · SVG 路径", () => {
  it("path 的 d 属性被采集（大写/小写 tagName 都要覆盖）", async () => {
    const nodes = await extract(`<body><svg viewBox="0 0 10 10" width="10" height="10"><path d="M0,0 L10,10"/></svg></body>`);
    const pathNode = nodes.find((n) => n.tag === "path");
    expect(pathNode).toBeDefined();
    expect(pathNode!.d).toBe("M0,0 L10,10");
  });

  it("svg 的 viewBox 被采集", async () => {
    const nodes = await extract(`<body><svg viewBox="0 0 24 24" width="24" height="24"><path d="M0,0"/></svg></body>`);
    const svgNode = nodes.find((n) => n.tag === "svg");
    expect(svgNode!.viewBox).toBe("0 0 24 24");
  });

  it("实心 path 的 fill 被采集（实测 logo：rgb(33,53,71)）", async () => {
    const nodes = await extract(`<body><svg width="10" height="10"><path d="M0,0 L1,1" fill="rgb(33, 53, 71)"/></svg></body>`);
    const p = nodes.find((n) => n.tag === "path");
    expect(p!.svgFill).toBe("rgb(33, 53, 71)");
  });

  it("描边 path 的 fill:none 与 stroke 被采集（实测搜索放大镜）", async () => {
    // 这个必须采对：写死 fill=currentColor 会把放大镜填成实心圆点
    const nodes = await extract(
      `<body><svg width="10" height="10"><path d="M0,0 L1,1" fill="none" stroke="rgb(60, 60, 60)" stroke-width="1.6"/></svg></body>`,
    );
    const p = nodes.find((n) => n.tag === "path");
    expect(p!.svgFill).toBe("none");
    expect(p!.svgStroke).toBe("rgb(60, 60, 60)");
    expect(p!.svgStrokeWidth).toBe("1.6px");
  });

  it("无 stroke 时不应记录 svgStroke（避免无谓属性）", async () => {
    const nodes = await extract(`<body><svg width="10" height="10"><path d="M0,0 L1,1" fill="red"/></svg></body>`);
    const p = nodes.find((n) => n.tag === "path");
    expect(p!.svgStroke).toBeUndefined();
  });
});

describe("EXTRACT_SCRIPT · SVG 长路径不该被截断（实测 element-plus 2974 字符）", () => {
  it("长度 2900 的 d 完整保留（旧上限 2000 会切断 → 浏览器报 Unexpected end of attribute）", async () => {
    // 造一个 2900 字符的合法 d
    const seg = "M0,0L1,1";
    const d = seg.repeat(Math.ceil(2900 / seg.length)).slice(0, 2900);
    const nodes = await extract(
      `<body><svg width="100" height="100"><path d="${d}"/></svg></body>`,
    );
    const p = nodes.find((n) => n.tag === "path");
    expect(p).toBeDefined();
    expect((p!.d as string).length).toBe(2900);
  });

  it("极端超长（10000 字符）截到 8000，但保留明确上限而非静默切断", async () => {
    const d = "M0,0L1,1".repeat(1100).slice(0, 10000);
    const nodes = await extract(
      `<body><svg width="100" height="100"><path d="${d}"/></svg></body>`,
    );
    const p = nodes.find((n) => n.tag === "path");
    expect((p!.d as string).length).toBe(8000);
  });
});
