import { describe, expect, it } from "vitest";
import {
  mobileBuildRequest,
  toTranspileOptions,
  type BuildRequest,
} from "../src/pipeline";

/**
 * pipeline 层的测试重点不是「函数能跑」，而是**参数归一化的语义被钉住**。
 *
 * 这层存在的理由就是「三处调用点的差异收敛到一处」，
 * 所以测试要证明：默认值正确、差异只有声明的那两处、空值不会被写成 undefined。
 */
describe("toTranspileOptions", () => {
  it("全空请求得到正确默认值：file / flex / 不令牌化", () => {
    const opts = toTranspileOptions({ jobDir: "jobs/x" });
    expect(opts.css).toBe("file");
    expect(opts.layout).toBe("flex");
    expect(opts.tokens).toBe(false);
  });

  it("不把 undefined 显式写进选项对象", () => {
    // 关键：`{ cssDir: undefined }` 与「不传 cssDir」在下游行为可能不同
    // （`??` 与 `in` 判断的区别），所以归一化时必须省略而不是置 undefined
    const opts = toTranspileOptions({ jobDir: "jobs/x" });
    expect("cssDir" in opts).toBe(false);
    expect("fileName" in opts).toBe(false);
    expect("snapshot" in opts).toBe(false);
    expect("outSuffix" in opts).toBe(false);
  });

  it("传入的值被原样保留", () => {
    const opts = toTranspileOptions({
      jobDir: "jobs/x",
      css: "inline",
      cssDir: "styles",
      fileName: "a.html",
      layout: "absolute",
      tokens: true,
      flow: true,
      snapshot: "capture-mobile.json",
      outSuffix: "-mobile",
    });
    expect(opts).toEqual({
      css: "inline",
      cssDir: "styles",
      fileName: "a.html",
      layout: "absolute",
      tokens: true,
      flow: true,
      snapshot: "capture-mobile.json",
      outSuffix: "-mobile",
    });
  });

  it("显式传 tokens: false 与不传等价（都是关）", () => {
    expect(toTranspileOptions({ jobDir: "x", tokens: false }).tokens).toBe(false);
    expect(toTranspileOptions({ jobDir: "x" }).tokens).toBe(false);
  });
});

describe("mobileBuildRequest", () => {
  it("移动端与桌面的差异只有 snapshot 与 outSuffix", () => {
    const desktop = toTranspileOptions({ jobDir: "jobs/x", css: "inline", tokens: true });
    const mobile = toTranspileOptions(mobileBuildRequest("jobs/x", { css: "inline", tokens: true }));

    // 其余字段必须完全一致 —— 这正是「移动端不能令牌化」那个漏改 bug 的防线
    expect(mobile.css).toBe(desktop.css);
    expect(mobile.tokens).toBe(desktop.tokens);
    expect(mobile.layout).toBe(desktop.layout);
    expect(mobile.snapshot).toBe("capture-mobile.json");
    expect(mobile.outSuffix).toBe("-mobile");
    expect(desktop.snapshot).toBeUndefined();
    expect(desktop.outSuffix).toBeUndefined();
  });

  it("tokens 开关能透传到移动端（修复漏改的那条）", () => {
    const req = mobileBuildRequest("jobs/x", { tokens: true });
    expect(toTranspileOptions(req).tokens).toBe(true);
  });

  it("不传基础参数时用默认值", () => {
    const req = mobileBuildRequest("jobs/x");
    const opts = toTranspileOptions(req);
    expect(opts.css).toBe("file");
    expect(opts.tokens).toBe(false);
    expect(opts.snapshot).toBe("capture-mobile.json");
  });

  it("jobDir 被正确带上", () => {
    expect(mobileBuildRequest("jobs/abc").jobDir).toBe("jobs/abc");
  });
});

describe("BuildRequest 类型契约", () => {
  it("layout 只接受 flex / absolute（编译期约束，这里跑通即证明类型可用）", () => {
    const a: BuildRequest = { jobDir: "x", layout: "flex" };
    const b: BuildRequest = { jobDir: "x", layout: "absolute" };
    expect(toTranspileOptions(a).layout).toBe("flex");
    expect(toTranspileOptions(b).layout).toBe("absolute");
  });
});

describe("toTranspileOptions · flow 默认值（R23）", () => {
  it("不传 flow 时默认为 true（R23 起默认开启）", () => {
    const opts = toTranspileOptions({ jobDir: "jobs/x" });
    expect(opts.flow).toBe(true);
  });
  it("显式传 flow:false 仍能关闭（A/B 对照用）", () => {
    const opts = toTranspileOptions({ jobDir: "jobs/x", flow: false });
    expect(opts.flow).toBe(false);
  });
});

describe("toTranspileOptions · 补齐的转发字段（R48）", () => {
  it("selfContained / rules / tokenDomains 会被转发（原先静默丢弃）", () => {
    const o = toTranspileOptions({
      jobDir: "j",
      selfContained: false,
      rules: { "/about": "aboutus.html" },
      tokenDomains: ["spacing", "radius"],
    });
    expect(o.selfContained).toBe(false);
    expect(o.rules).toEqual({ "/about": "aboutus.html" });
    expect(o.tokenDomains).toEqual(["spacing", "radius"]);
  });

  it("不传时不写进选项对象（不产生 undefined 键）", () => {
    const o = toTranspileOptions({ jobDir: "j" });
    expect("selfContained" in o).toBe(false);
    expect("rules" in o).toBe(false);
    expect("tokenDomains" in o).toBe(false);
  });
});
