import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import JSZip from "jszip";
import { zipDir } from "../src/zip";

/**
 * zip 打包的回归测试。
 *
 * 这里钉住一个真 bug（用户实测路径发现的）：
 * 说明文件「如何查看.txt」原本写死「双击 index.html」，但产物按路由命名
 * （quick-start.html / about.html），用户照着说明找不到文件，卡在第一步。
 */
describe("zipDir", () => {
  it("说明文件写真实入口 HTML 名（不是写死的 index.html）", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-zip-"));
    const out = path.join(dir, "out");
    await mkdir(out, { recursive: true });
    await mkdir(path.join(out, "css"), { recursive: true });
    await writeFile(path.join(out, "quick-start.html"), "<html>hi</html>");
    await writeFile(path.join(out, "css", "style.css"), "body{}");
    // 带 manifest 指向 quick-start.html
    await writeFile(
      path.join(out, "kage.manifest.json"),
      JSON.stringify({ file: "quick-start.html" }),
    );

    const buf = await zipDir(out);
    const z = await JSZip.loadAsync(buf);
    const txt = await z.file("如何查看.txt")!.async("string");
    expect(txt).toContain("双击 quick-start.html");
    expect(txt).not.toContain("双击 index.html");

    await rm(dir, { recursive: true, force: true });
  });

  it("manifest 指向子目录入口时，说明文件必须写子路径（兜底扫描会错，能区分实现）", async () => {
    // ⚠ 这条是补的（R64）：原第一条用例的产物里只有 quick-start.html，
    // 即使实现完全忽略 manifest、靠「扫第一个 html」兜底，也会得到 quick-start.html ——
    // 断言于是**空转**（变异验证实测：忽略 manifest 照样绿）。
    // 这里让「manifest 指向的子目录文件」与「顶层唯一的 html」不同，才能区分。
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-zip3-"));
    const out = path.join(dir, "out");
    await mkdir(path.join(out, "zh-CN"), { recursive: true });
    // 顶层有一个 html（兜底会选它），真正的入口在子目录（只有读 manifest 才知道）
    await writeFile(path.join(out, "decoy.html"), "<html>decoy</html>");
    await writeFile(path.join(out, "zh-CN", "index.html"), "<html>real</html>");
    await writeFile(
      path.join(out, "kage.manifest.json"),
      JSON.stringify({ file: "zh-CN/index.html" }),
    );
    const z = await JSZip.loadAsync(await zipDir(out));
    const txt = await z.file("如何查看.txt")!.async("string");
    expect(txt).toContain("zh-CN/index.html");
    expect(txt).not.toContain("双击 decoy.html");
    await rm(dir, { recursive: true, force: true });
  });

  it("无 manifest 时退化为扫到的第一个 html 名", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-zip2-"));
    const out = path.join(dir, "out");
    await mkdir(out, { recursive: true });
    await writeFile(path.join(out, "aboutus.html"), "<html>x</html>");

    const buf = await zipDir(out);
    const z = await JSZip.loadAsync(buf);
    const txt = await z.file("如何查看.txt")!.async("string");
    expect(txt).toContain("双击 aboutus.html");

    await rm(dir, { recursive: true, force: true });
  });

  it("index.html 产物仍写 index.html", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kage-zip3-"));
    const out = path.join(dir, "out");
    await mkdir(out, { recursive: true });
    await writeFile(path.join(out, "index.html"), "<html>x</html>");
    const buf = await zipDir(out);
    const z = await JSZip.loadAsync(buf);
    const txt = await z.file("如何查看.txt")!.async("string");
    expect(txt).toContain("双击 index.html");
    await rm(dir, { recursive: true, force: true });
  });
});
