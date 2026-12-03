import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { autoScrollFully as autoScroll } from "../src/util/scroll";

/**
 * 自动滚动的「找对滚动容器」（R53）。
 *
 * R54：capture 与 archive 曾各持一份 autoScroll，两份都只滚 window（同一缺陷两处）。
 * 现已收敛到 util/scroll.ts 唯一实现，本测试锁的就是它。
 *
 * 实测缺陷（复现自 environment-traps §1.8.2）：站点把滚动锁在
 * `html,body{overflow:hidden}` + 内层 `overflow-y:auto` 容器上时，
 * 旧实现只用 `window.scrollTo` —— window 滚不动（scrollY 恒 0），
 * `documentElement.scrollHeight === clientHeight`，循环一次都不进，
 * **懒加载内容 100% 丢失且无任何报错**。
 *
 * ⚠ 用例必须带 `<!DOCTYPE html>`：无 DTD 会进 quirks mode，
 * documentElement.clientHeight 被撑成整页高，此时「文档不可滚」是假象（实测踩到）。
 */

const DTD = "<!DOCTYPE html>";
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true, channel: "chrome" });
}, 60_000);
afterAll(async () => {
  await browser?.close().catch(() => {});
});

async function scrollAndCount(html: string, sel: string): Promise<{ before: number; after: number; target: string; scrollable: boolean }> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.setContent(html);
  const before = (await page.evaluate(`document.querySelectorAll('${sel}').length`)) as number;
  const res = await autoScroll(page);
  const after = (await page.evaluate(`document.querySelectorAll('${sel}').length`)) as number;
  await ctx.close();
  return { before, after, target: res.target, scrollable: res.scrollable };
}

describe("autoScroll · 找对滚动容器（R53）", () => {
  it("内层容器滚动 + 懒加载：能滚到底并触发追加（旧实现 0 增长）", async () => {
    const html =
      DTD +
      "<html><head><meta charset='utf-8'><style>html,body{margin:0;height:100%;overflow:hidden}" +
      "#s{height:100vh;overflow-y:auto}.i{height:60px;border-bottom:1px solid #ddd}</style></head>" +
      "<body><div id='s'><div id='r'></div></div><script>" +
      "var r=document.getElementById('r'),n=0;" +
      "function add(k){for(var i=0;i<k;i++){var dd=document.createElement('div');dd.className='i';dd.textContent='Item '+(n++);r.appendChild(dd);}}" +
      "add(20);var s=document.getElementById('s');" +
      "s.addEventListener('scroll',function(){if(s.scrollTop+s.clientHeight>=s.scrollHeight-100&&n<100)add(10);});" +
      "</script></body></html>";
    const r = await scrollAndCount(html, ".i");
    expect(r.target).toBe("element");
    expect(r.scrollable).toBe(true);
    expect(r.after).toBeGreaterThan(r.before); // 关键：懒加载被触发
  }, 60_000);

  it("普通长文档：走 document 分支", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `<div style='height:200px'>B${i}</div>`).join("");
    const r = await scrollAndCount(DTD + `<html><body>${rows}</body></html>`, "div");
    expect(r.target).toBe("document");
    expect(r.scrollable).toBe(true);
  }, 60_000);

  it("单屏页：如实报「无可滚对象」，不假装滚过了", async () => {
    const r = await scrollAndCount(DTD + "<html><body><p>hi</p></body></html>", "p");
    expect(r.target).toBe("none");
    expect(r.scrollable).toBe(false);
  }, 60_000);
});
