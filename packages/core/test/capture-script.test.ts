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

describe("EXTRACT_SCRIPT · flow 流式容器识别（R19 / docs/23 §3.5 T1）", () => {
  /** 从采集结果里找指定 tag 的节点，看有没有 flow */
  const findFlow = (nodes: Array<Record<string, unknown>>, tag: string) =>
    nodes.find((n) => n.tag === tag);

  it("纯文本段 + 行内元素混排 → 识别为 flow 容器", async () => {
    const nodes = await extract(
      `<body><p style="width:400px">前面的文字<a href="/x">链接</a>后面的文字</p></body>`,
    );
    const p = findFlow(nodes, "p");
    expect(p).toBeDefined();
    expect(p!.flow).toBeDefined();
    const flow = p!.flow as { runs: Array<{ k: string }>; lines?: unknown[] };
    // runs 应该是 t/n/t 三段
    expect(flow.runs.map((r) => r.k)).toEqual(["t", "n", "t"]);
  });

  it("含 absolute 子元素的容器 → 不是 flow（打断流）", async () => {
    const nodes = await extract(
      `<body><div style="width:400px;position:relative">文字<span style="position:absolute;left:0">绝对定位</span></div></body>`,
    );
    const div = nodes.find((n) => n.tag === "div" && (n.flow as unknown));
    expect(div).toBeUndefined();
  });

  it("overflow:hidden 的容器 → 不是 flow（会裁掉重排溢出）", async () => {
    const nodes = await extract(
      `<body><div style="width:400px;overflow:hidden">文字<a href="/x">链接</a>文字</div></body>`,
    );
    const div = nodes.find((n) => n.tag === "div" && (n.flow as unknown));
    expect(div).toBeUndefined();
  });

  it("display:flex 的容器 → 不是 flow（有自己的排版模型）", async () => {
    const nodes = await extract(
      `<body><div style="width:400px;display:flex">文字<a href="/x">链接</a></div></body>`,
    );
    const div = nodes.find((n) => n.tag === "div" && (n.flow as unknown));
    expect(div).toBeUndefined();
  });

  it("行内子元素被引用为 k:'n' 且 id 指向真实节点", async () => {
    const nodes = await extract(
      `<body><p style="width:400px">这是一段足够长的说明文字<a href="/x">链接</a>后面还有更多内容</p></body>`,
    );
    const p = findFlow(nodes, "p")!;
    const flow = p.flow as { runs: Array<{ k: string; id?: string }> };
    const nRun = flow.runs.find((r) => r.k === "n");
    expect(nRun?.id).toBeDefined();
    // 该 id 必须在 nodes 里存在
    expect(nodes.some((n) => n.id === nRun!.id)).toBe(true);
  });

  it("lines 下标语义 = 「第几个 k:t 段」（不是 runs 下标）——回归", async () => {
    // 这条钉住实测踩过的 bug：t/n/t 三个 runs，lines 只有 2 项（对应两个 t 段）。
    // 若有人误用 runs 下标取 lines，会越界并把后续段全判成无行盒。
    const nodes = await extract(
      `<body><p style="width:600px">第一段文字<a href="/x">链接</a>第三段文字</p></body>`,
    );
    const p = findFlow(nodes, "p")!;
    const flow = p.flow as { runs: Array<{ k: string }>; lines?: number[][][] };
    const tCount = flow.runs.filter((r) => r.k === "t").length;
    expect(flow.lines).toBeDefined();
    expect(flow.lines!.length).toBe(tCount);
  });

  it("单段纯文本（无行内元素）→ 不建 flow（走原 text 路径）", async () => {
    const nodes = await extract(`<body><p>只有一段纯文字</p></body>`);
    const p = findFlow(nodes, "p")!;
    expect(p.flow).toBeUndefined();
    expect(p.text).toBe("只有一段纯文字");
  });
});

describe("EXTRACT_SCRIPT · 代码块进 flow（R21 / 补 470 字缺失）", () => {
  it("pre>code>span 结构被识别为 flow，且文字不丢", async () => {
    // 模拟 vuejs 代码块：pre(overflow:auto) > code(white-space:pre) > span 高亮 token
    const html = `<body>
      <pre style="overflow:auto;width:600px"><code style="white-space:pre;display:block">运行下面命令创建项目：<span>npm create vue@latest</span>
然后进入目录：<span>cd my-vue-app</span></code></pre>
    </body>`;
    const nodes = await extract(html);
    const code = nodes.find((n) => n.tag === "code");
    expect(code).toBeDefined();
    expect(code!.flow).toBeDefined();
    const flow = code!.flow as { runs: Array<{ k: string; s?: string; t?: string }> };
    // 至少有两个 run（否则 slots.length>1 不成立）
    expect(flow.runs.length).toBeGreaterThan(1);
    // 关键：文字必须能拿到（要么在 k:'t' 的 s，要么在 k:'n' 的 t）
    const allText = flow.runs.map((r) => r.s ?? r.t ?? "").join("");
    expect(allText).toContain("npm create vue@latest");
    expect(allText).toContain("cd my-vue-app");
  });

  it("k:'n' 子元素带完整文字（含嵌套 span），避免内联渲染丢字", async () => {
    const html = `<body><p style="width:400px">这是一段比较长的前缀文字<span>外层<span>内层文字</span></span>后面还有后缀文字</p></body>`;
    const nodes = await extract(html);
    const p = nodes.find((n) => n.tag === "p");
    const flow = p!.flow as { runs: Array<{ k: string; id?: string; t?: string }> };
    const nRun = flow.runs.find((r) => r.k === "n");
    expect(nRun).toBeDefined();
    // t 必须包含嵌套的文字（因为内联渲染不递归）
    expect(nRun!.t).toContain("内层文字");
  });

  it("多段容器即使无行盒也建 flow（lines 不是前提）", async () => {
    // 代码块的文本段常是空白/换行，Range 无行盒。早期版本要求 anyLines 才建 flow，
    // 导致代码块全丢 —— 这条钉住「lines 不是前提，有 2 段以上就建」。
    // 用 code>span+文本 结构（至少 2 个 slot，且文本段是空白）
    const html = `<body><pre style="width:400px;overflow:auto"><code style="white-space:pre">这是一段代码文字 <span>token</span> 中间还有更多文字 <span>token2</span> 结尾文字</code></pre></body>`;
    const nodes = await extract(html);
    const code = nodes.find((n) => n.tag === "code");
    expect(code).toBeDefined();
    expect(code!.flow).toBeDefined(); // 必须有 flow
  });
});

describe("EXTRACT_SCRIPT · visibility:hidden 节点标记（R22）", () => {
  it("visibility:hidden 的节点带 visHidden 标记", async () => {
    const nodes = await extract(
      `<body><div style="width:400px;visibility:hidden">隐藏菜单内容<span>图标</span></div>
       <div style="width:400px">正常内容</div></body>`,
    );
    const hidden = nodes.filter((n) => n.visHidden);
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden[0]!.tag).toBe("div");
    // 正常内容的 div 不带标记
    const normal = nodes.find((n) => n.tag === "div" && !n.visHidden && (n.text === "正常内容"));
    expect(normal?.visHidden).toBeUndefined();
  });

  it("display:none 的节点仍被整体剪掉（不进 nodes）", async () => {
    const nodes = await extract(
      `<body><div style="display:none">完全不显示</div><div>可见</div></body>`,
    );
    const texts = nodes.map((n) => n.text).filter(Boolean);
    expect(texts.join("")).not.toContain("完全不显示");
  });
});

describe("EXTRACT_SCRIPT · flow 容器高度门槛（R23）", () => {
  it("高度为 0 的隐藏折叠菜单不当 flow 容器（否则会被内容撑开、布局崩）", async () => {
    // 模拟 people.com.cn：hover 展开的二级菜单，初始 height:0
    const nodes = await extract(
      `<body><div style="width:200px;height:0;overflow:hidden">二级菜单<a href="/a">项1</a>项2</div></body>`,
    );
    const div = nodes.find((n) => n.tag === "div" && n.flow);
    expect(div).toBeUndefined(); // 高度 0 → 不建 flow
  });

  it("正常高度的混排容器仍建 flow", async () => {
    const nodes = await extract(
      `<body><p style="width:400px">这是一段足够长的正文文字<a href="/a">中间链接</a>后面还有更多的文字内容</p></body>`,
    );
    const p = nodes.find((n) => n.tag === "p");
    expect(p!.flow).toBeDefined();
  });
});

describe("EXTRACT_SCRIPT · 只有行内子元素的容器也进 flow（R24 / docs/87）", () => {
  it("p 里只有 a + em（引用署名）→ 建 flow，子元素引用为 k:'n'", async () => {
    const nodes = await extract(
      `<body><p style="width:420px"><a href="/x">Using Python to build a solution for instant tokenized real estate redemptions</a> <em>by Brian Whippo, Head of Developer Relations, Algorand Foundation</em></p></body>`,
    );
    const p = nodes.find((n) => n.tag === "p")!;
    expect(p.flow).toBeDefined();
    const flow = p.flow as { runs: Array<{ k: string; t?: string }> };
    expect(flow.runs.filter((r) => r.k === "n").length).toBe(2);
    const all = flow.runs.map((r) => r.t ?? "").join("");
    expect(all).toContain("Using Python");
    expect(all).toContain("Brian Whippo");
  });

  it("inline-block 的按钮组不走 flow（靠间距排，不是行内流）", async () => {
    const nodes = await extract(
      `<body><p style="width:420px"><a href="/a" style="display:inline-block">快速上手</a><a href="/b" style="display:inline-block">安装</a><a href="/c" style="display:inline-block">Vue2 安全更新</a></p></body>`,
    );
    const p = nodes.find((n) => n.tag === "p")!;
    expect(p.flow).toBeUndefined();
  });

  it("行内子元素文字太短（<8 字）不建 flow", async () => {
    const nodes = await extract(`<body><p style="width:420px"><a href="/x">短</a></p></body>`);
    const p = nodes.find((n) => n.tag === "p")!;
    expect(p.flow).toBeUndefined();
  });

  it("行内子元素里夹 <br> 也进 flow（换行交给浏览器）", async () => {
    const nodes = await extract(
      `<body><p style="width:420px"><a href="/x">这是一行足够长的标题文字</a><br><em>这是署名行</em></p></body>`,
    );
    const p = nodes.find((n) => n.tag === "p")!;
    expect(p.flow).toBeDefined();
  });
});

describe("EXTRACT_SCRIPT · 折叠受控面板补采", () => {
  it("显式折叠按钮控制的 display:none 面板被采集并带 toggleHidden", async () => {
    const nodes = await extract(`<body>
      <button id="b" aria-controls="p" aria-expanded="false">开</button>
      <div id="p" style="display:none"><span>面板内容</span></div>
      <div style="display:none">普通隐藏</div>
    </body>`);
    const panel = nodes.find((n) => n === nodes.find((m) => m.domId === "p"))!;
    expect(panel.toggleHidden).toBe(true);
    const inside = nodes.find((n) => n.text === "面板内容");
    expect(inside).toBeDefined();
    const ordinary = nodes.find((n) => n.text === "普通隐藏");
    expect(ordinary).toBeUndefined();
  });

  it("无 id / 无 aria-expanded 的按钮不触发补采，面板仍被跳过", async () => {
    const nodes = await extract(`<body>
      <button aria-controls="p">开</button>
      <div id="p" style="display:none"><span>面板内容</span></div>
    </body>`);
    expect(nodes.find((n) => n.text === "面板内容")).toBeUndefined();
  });

  it("采集后原有 display 恢复，不把面板永久显示", async () => {
    const ctx = await browser!.newContext();
    const page = await ctx.newPage();
    await page.setContent(`<body>
      <button id="b" aria-controls="p" aria-expanded="false">开</button>
      <div id="p" style="display:none"><span>面板内容</span></div>
    </body>`);
    await page.evaluate(EXTRACT_SCRIPT);
    // 采集后页面状态必须恢复原样（display:none），避免影响后续截图/其他采集
    expect(await page.locator("#p").evaluate((e) => getComputedStyle(e).display)).toBe("none");
    await ctx.close();
  });
});

describe("EXTRACT_SCRIPT · SVG 图形与定义属性（第 106 轮）", () => {
  it("rect/circle/polygon/use 与 defs 内 gradient/stop 都被采集，几何与引用属性保留", async () => {
    const nodes = await extract(`<body>
      <svg width="120" height="60" viewBox="0 0 120 60" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="g1" x1="0" x2="1">
            <stop offset="0" stop-color="#ff0000"></stop>
            <stop offset="1" style="stop-color:#0000ff"></stop>
          </linearGradient>
          <clipPath id="c1"><rect x="0" y="0" width="10" height="10"></rect></clipPath>
        </defs>
        <g transform="translate(4 5)">
          <rect x="2" y="3" width="20" height="10" rx="2" fill="url(#g1)"></rect>
          <circle cx="50" cy="20" r="8" fill="rgb(1, 2, 3)"></circle>
          <polygon points="70,10 90,10 80,30"></polygon>
          <use href="#shape" x="5"></use>
        </g>
      </svg>
    </body>`);
    const rect = nodes.find((n) => n.tag === "rect" && (n.svgAttrs as Record<string, string> | undefined)?.width === "20");
    expect(rect?.svgAttrs).toMatchObject({ x: "2", y: "3", width: "20", height: "10", rx: "2" });
    expect(String(rect?.svgFill)).toContain("url");
    const circle = nodes.find((n) => n.tag === "circle");
    expect(circle?.svgAttrs).toMatchObject({ cx: "50", cy: "20", r: "8" });
    expect(circle?.svgFill).toMatch(/rgb\(1, 2, 3\)/);
    const polygon = nodes.find((n) => n.tag === "polygon");
    expect(polygon?.svgAttrs).toMatchObject({ points: "70,10 90,10 80,30" });
    const g = nodes.find((n) => n.tag === "g");
    expect(g?.svgAttrs).toMatchObject({ transform: "translate(4 5)" });
    const use = nodes.find((n) => n.tag === "use");
    expect(use?.svgAttrs).toMatchObject({ href: "#shape", x: "5" });
    // defs 内的零尺寸定义元素不能被「无尺寸无文字」剪掉
    const grad = nodes.find((n) => n.tag === "lineargradient" && (n.svgAttrs as Record<string, string> | undefined)?.id === "g1");
    expect(grad?.svgAttrs).toMatchObject({ x1: "0", x2: "1" });
    const stops = nodes.filter((n) => n.tag === "stop");
    expect(stops.length).toBe(2);
    expect((stops[0]?.svgAttrs as Record<string, string>).offset).toBe("0");
    expect((stops[1]?.svgAttrs as Record<string, string>)["stop-color"]).toMatch(/rgb\(0, 0, 255\)/);
    expect(nodes.some((n) => n.tag === "clippath" && (n.svgAttrs as Record<string, string> | undefined)?.id === "c1")).toBe(true);
  });
});

describe("EXTRACT_SCRIPT · 伪元素的字距与右外边距（R24 / docs/87）", () => {
  it("::before 的 letter-spacing 与 margin-right 都要采到（否则 `>>>` 挤字+被裁）", async () => {
    // python.org 原样式：.readmore:before{content:">>>";margin-right:.25em}
    //                    .prompt{letter-spacing:-.0625em}
    const nodes = await extract(`<body><style>
      .rm::before{content:">>>";margin-right:0.25em;letter-spacing:-0.0625em;font-size:18px}
    </style><p style="width:300px"><a class="rm" href="/x">More news</a></p></body>`);
    const a = nodes.find((n) => n.tag === "a")!;
    const pse = a.pse as { before?: { style: Record<string, string> } };
    expect(pse.before).toBeDefined();
    expect(pse.before!.style["margin-right"]).toMatch(/^[\d.]+px$/);
    expect(pse.before!.style["letter-spacing"]).toMatch(/^-?[\d.]+px$/);
  });
});
