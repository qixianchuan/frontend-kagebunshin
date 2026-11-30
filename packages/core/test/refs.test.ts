import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkRefs } from "../src/verify/refs";

/**
 * 这一组测试锁的是「假绿」：检查被跳过后返回空 missing，
 * 与「全部引用都正确」的返回值完全相同，调用方无法区分。
 * 所以每个用例都同时断言 checked 计数，确保检查真的执行了。
 */
describe("checkRefs", () => {
  let outDir: string;

  beforeAll(async () => {
    outDir = await mkdtemp(path.join(os.tmpdir(), "kage-refs-"));
    await mkdir(path.join(outDir, "assets"), { recursive: true });
    await mkdir(path.join(outDir, "css"), { recursive: true });
    await writeFile(path.join(outDir, "assets", "a.png"), "x");
  });

  afterAll(async () => {
    await rm(outDir, { recursive: true, force: true });
  });

  it("HTML 与 CSS 引用都存在 → missing 为空，且 checked 计数证明确实查了", async () => {
    await writeFile(
      path.join(outDir, "index.html"),
      '<img src="assets/a.png"><link rel="stylesheet" href="css/style.css">',
    );
    await writeFile(path.join(outDir, "css", "style.css"), '.k1{background-image:url("../assets/a.png")}');

    const r = checkRefs(outDir, "index.html", "css/style.css");
    expect(r.missing).toEqual([]);
    expect(r.checked).toEqual({ html: 1, css: 1 });
  });

  it("CSS 里的 url() 按 css 自身目录解析，不是按 out/ 解析", async () => {
    // ../assets/a.png 从 out/css/ 出发才是 out/assets/；
    // 若错误地按 out/ 基准解析，会把 out/../assets/a.png 判成缺失（假阳性）。
    await writeFile(path.join(outDir, "index.html"), '<link rel="stylesheet" href="css/style.css">');
    await writeFile(path.join(outDir, "css", "style.css"), '.k1{background-image:url("../assets/a.png")}');
    expect(checkRefs(outDir, "index.html", "css/style.css").missing).toEqual([]);
  });

  it("自定义 cssDir 时仍能查到坏引用（硬编码 css/style.css 会整段跳过 → 假绿）", async () => {
    await mkdir(path.join(outDir, "styles"), { recursive: true });
    await writeFile(path.join(outDir, "index.html"), '<link rel="stylesheet" href="styles/style.css">');
    await writeFile(path.join(outDir, "styles", "style.css"), '.k1{background-image:url("../assets/MISSING.png")}');

    const r = checkRefs(outDir, "index.html", "styles/style.css");
    expect(r.missing).toContain("css:../assets/MISSING.png");
    expect(r.checked.css).toBe(1);
  });

  it("清单声明有 css 但文件不存在 → 必须报错，不能当「没有 css 可查」", async () => {
    await writeFile(path.join(outDir, "index.html"), "<div></div>");
    const r = checkRefs(outDir, "index.html", "css/ghost.css");
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toContain("css/ghost.css 不存在");
  });

  it("入口文件不存在 → 明确报 entry 缺失", async () => {
    const r = checkRefs(outDir, "nope.html", null);
    expect(r.missing[0]).toContain("entry:nope.html");
    expect(r.checked.html).toBe(0);
  });

  it("子目录产物（zh-CN/index.html）的 html 引用按它自己所在目录解析", async () => {
    await mkdir(path.join(outDir, "zh-CN"), { recursive: true });
    await writeFile(path.join(outDir, "zh-CN", "index.html"), '<img src="../assets/a.png">');
    const r = checkRefs(outDir, "zh-CN/index.html", null);
    expect(r.missing).toEqual([]);
    expect(r.checked.html).toBe(1);
  });

  it("远程引用、data:、锚点、mailto 不参与本地存在性检查", async () => {
    await writeFile(
      path.join(outDir, "ext.html"),
      '<img src="https://x.com/a.png"><img src="data:image/png;base64,AA"><a href="#top">t</a><a href="mailto:a@b.c">m</a>',
    );
    const r = checkRefs(outDir, "ext.html", null);
    expect(r.missing).toEqual([]);
  });

  it("html 坏引用被检出", async () => {
    await writeFile(path.join(outDir, "bad.html"), '<img src="assets/nope.png">');
    expect(checkRefs(outDir, "bad.html", null).missing).toContain("html:assets/nope.png");
  });
});
