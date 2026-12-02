import { describe, expect, it } from "vitest";
import { EXTRACT_SCRIPT } from "../src/capture/script";

/**
 * EXTRACT_SCRIPT 是 TS 模板字符串，注入浏览器执行。
 *
 * ⚠️ 一个真实踩过的巨坑：模板字符串里的 `\s` 会退化成字母 `s`，
 * 于是 `/\s+/g` 变成 `/s+/g`（匹配字母 s，不是空白）——
 * 所有 `'   '.replace(/\s+/g,'')` 失效，空白没被去掉，判据全线失灵。
 *
 * 实测后果：中国政府网 12 个「无文字」容器全被当 flow 容器，像素降 7.8 分。
 * 这条测试直接检查**最终字符串**，能抓住这类转义退化（普通单测测功能抓不到，
 * 因为测试里的 `\s` 是 TS 源码级写的，不走模板字符串）。
 */
describe("EXTRACT_SCRIPT 模板字符串转义守卫", () => {
  it("不含退化的 replace(/s+/g)（应为 replace(/\\s+/g)）", () => {
    // 坏写法：单反斜杠被吃掉，只剩 s
    expect(EXTRACT_SCRIPT).not.toMatch(/\.replace\(\/s\+/);
  });

  it("空白正则仍是正确的 \\s", () => {
    expect(EXTRACT_SCRIPT).toMatch(/\.replace\(\/\\s\+/);
  });
});
