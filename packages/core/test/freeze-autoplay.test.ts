import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { PNG } from "pngjs";
import {
  freezeAutoplay,
  freezeVerdict,
  type FreezeAutoplayResult,
} from "../src/capture/freeze-autoplay";

/**
 * R79：`freeze-autoplay` 的判据与实效。
 *
 * ## 为什么必须有实测用例
 *
 * 这个模块的第一版是用「内联 `!important` 锁 transform」实现的，
 * 看着完全合理，实测**一点用都没有**：页面 JS 随后写
 * `el.style.transform = ...` 会把内联值连 `!important` 一起改掉。
 * 换成样式表 `!important` 才生效。
 *
 * 第二版漏了「DOM 重排型」轮播：people 的 Swiper 换帧不是改 src、也不是改 transform，
 * 而是把 slide 节点重新 append 并重写 class 编号。按类名找实例、按属性找变化，
 * 全部抓不到——实测连拍差异仍是 491,000px。加 MutationObserver 回滚才降到 0。
 *
 * 所以本文件不测「函数返回了什么」，而是测**页面真的冻住了没有**：
 * 同一个夹具，不冻结时连拍必然大幅抖动，冻结后必须完全一致。
 */

const DTD = "<!DOCTYPE html>";
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true, channel: "chrome" });
}, 60_000);
afterAll(async () => {
  await browser?.close().catch(() => {});
});

function diffPixels(a: PNG, b: PNG): number {
  if (a.width !== b.width || a.height !== b.height) return -1;
  let d = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) d++;
  }
  return d;
}

/**
 * 夹具：三块独立的大色块轮播，用**三种不同机制**轮换。
 *
 * 三种都要有 —— 只测其中一种会让「漏掉另外两种」的实现通过：
 *   M1 transform 位移（跑马灯同构）
 *   M2 left 位移（老式轮播同构）
 *   M3 子节点重排 + class 重写（people 的 Swiper 同构，也是最难冻的一种）
 *
 * 每块宽高都够大（400x150），只要换了一帧就产生数万像素差，判据不会被噪声干扰。
 */
function fixtureHtml(): string {
  const COLORS = [
    ["220,40,40", "40,180,70", "40,80,220"],
    ["240,180,30", "30,200,200", "180,40,200"],
    ["20,20,20", "120,120,120", "240,240,240"],
  ];
  const rail = (id: number, mechanism: "transform" | "left" | "reorder") => {
    const cs = COLORS[id];
    const frames = cs
      .map(
        (c, i) =>
          `<div class="f f${i}" style="background:rgb(${c})">${mechanism}-${i}</div>`,
      )
      .join("");
    return `<div class="rail" id="r${id}"><div class="rail-inner" id="ri${id}">${frames}</div></div>`;
  };

  return (
    DTD +
    `<html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:#fff}
    .rail{position:relative;width:400px;height:150px;overflow:hidden;margin:10px}
    .rail-inner{position:relative;width:400px;height:150px}
    .f{position:absolute;top:0;left:0;width:400px;height:150px;
       font:700 28px/150px sans-serif;color:#fff;text-align:center}
    #r1 .rail-inner{overflow:hidden}
    </style></head><body>
    ${rail(0, "transform")}
    ${rail(1, "left")}
    ${rail(2, "reorder")}
    <script>
      var COLORS = ${JSON.stringify(COLORS)};
      var step = 0;

      // M1：transform 连续位移（每帧 5px）
      var ri0 = document.getElementById('ri0');
      setInterval(function () {
        step += 5;
        ri0.style.transform = 'translateX(' + (-(step % 1200)) + 'px)';
      }, 16);

      // M2：left 跳变（每 300ms 换一格）
      var ri1 = document.getElementById('ri1');
      var k1 = 0;
      setInterval(function () {
        k1 = (k1 + 1) % 3;
        ri1.style.left = (-k1 * 400) + 'px';
        var fs = ri1.children;
        for (var i = 0; i < fs.length; i++) fs[i].style.left = (i * 400) + 'px';
      }, 300);

      // M3：子节点重排 + class 重写（people Swiper 同构）
      var ri2 = document.getElementById('ri2');
      setInterval(function () {
        var first = ri2.firstElementChild;
        ri2.appendChild(first);
        var fs = ri2.children;
        for (var i = 0; i < fs.length; i++) {
          fs[i].className = 'f f' + i;
          fs[i].style.left = (i * 400) + 'px';
          fs[i].style.background = 'rgb(' + COLORS[2][i % 3] + ')';
        }
      }, 300);
    </script></body></html>`
  );
}

async function openFixture() {
  const ctx = await browser.newContext({ viewport: { width: 500, height: 500 } });
  const page = await ctx.newPage();
  await page.setContent(fixtureHtml());
  // 盖上 CSS 冻结（与采集流程一致：NO_ANIM_CSS 先注入）
  await page.addStyleTag({
    content: `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}`,
  });
  await page.waitForTimeout(600);
  return { ctx, page };
}

async function shoot(page: { screenshot: (o: object) => Promise<Buffer> }): Promise<PNG> {
  return PNG.sync.read(await page.screenshot({ fullPage: true, animations: "disabled" }));
}

describe("freezeAutoplay · 冻结 JS 轮播/跑马灯（R79）", () => {
  it("不冻结时连拍必然抖动（证明夹具真的在动）", async () => {
    const { ctx, page } = await openFixture();
    const a = await shoot(page);
    await page.waitForTimeout(700);
    const b = await shoot(page);
    await ctx.close();

    // 三种机制都在跑，差异应当是大面积的
    expect(diffPixels(a, b)).toBeGreaterThan(5000);
  }, 60_000);

  it("冻结后连拍完全一致（三种运动机制都被覆盖）", async () => {
    const { ctx, page } = await openFixture();

    const result = await freezeAutoplay(page);
    expect(result).not.toBeNull();
    // 三个容器分别动了几何或子节点顺序，至少要冻到 3 个
    expect((result as FreezeAutoplayResult).frozenGeo + (result as FreezeAutoplayResult).frozenChild).toBeGreaterThanOrEqual(3);

    const a = await shoot(page);
    await page.waitForTimeout(700);
    const b = await shoot(page);
    await page.waitForTimeout(700);
    const c = await shoot(page);
    await ctx.close();

    // 关键断言：跨两个轮播周期（共 1.4s，远超 300ms 换帧间隔）后像素仍完全一致
    expect(diffPixels(a, b)).toBe(0);
    expect(diffPixels(a, c)).toBe(0);
  }, 60_000);

  it("冻结只锁运动元素，不影响静态布局", async () => {
    const { ctx, page } = await openFixture();
    const before = await page.evaluate(`(() => {
      const r = document.querySelectorAll('.rail');
      return Array.from(r).map(function (e) {
        const b = e.getBoundingClientRect();
        return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
      });
    })()`);
    await freezeAutoplay(page);
    const after = await page.evaluate(`(() => {
      const r = document.querySelectorAll('.rail');
      return Array.from(r).map(function (e) {
        const b = e.getBoundingClientRect();
        return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
      });
    })()`);
    await ctx.close();
    expect(after).toEqual(before);
  }, 60_000);

  it("没有运动元素时如实返回 0，不假装冻过", async () => {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 300 } });
    const page = await ctx.newPage();
    await page.setContent(DTD + "<html><body><p>static page</p></body></html>");
    const result = await freezeAutoplay(page);
    await ctx.close();

    expect(result).not.toBeNull();
    expect((result as FreezeAutoplayResult).frozenGeo).toBe(0);
    expect((result as FreezeAutoplayResult).frozenChild).toBe(0);
    expect((result as FreezeAutoplayResult).rules).toBe(0);
  }, 60_000);
});

describe("freezeVerdict · 冻结结果的判定（纯函数）", () => {
  const base: FreezeAutoplayResult = {
    frozenGeo: 1,
    frozenChild: 1,
    rules: 1,
    observers: 1,
    rollbacks: 2,
  };

  it("脚本执行失败时判为不通过并说明原因", () => {
    const v = freezeVerdict(null);
    expect(v.ok).toBe(false);
    expect(v.reason).toContain("执行失败");
  });

  it("没发现运动元素时判为通过（页面可能本来就没有轮播）", () => {
    const v = freezeVerdict({ ...base, frozenGeo: 0, frozenChild: 0, rules: 0, observers: 0, rollbacks: 0 });
    expect(v.ok).toBe(true);
    expect(v.reason).toContain("未发现");
  });

  it("发现了运动元素却一条规则都没生效，判为不通过", () => {
    // 这是真实踩过的形态：内联 !important 被页面 JS 覆盖，规则「注入成功」但无效果
    const v = freezeVerdict({ ...base, rules: 0, observers: 0 });
    expect(v.ok).toBe(false);
    expect(v.reason).toContain("没生效");
  });

  it("正常冻结时把规模与拦截次数写进说明", () => {
    const v = freezeVerdict(base);
    expect(v.ok).toBe(true);
    expect(v.reason).toContain("锁定几何 1");
    expect(v.reason).toContain("回滚子节点顺序 1");
    expect(v.reason).toContain("拦截 2 次");
  });

  it("只有几何冻结、没有子节点回滚时也算通过（跑马灯型页面）", () => {
    const v = freezeVerdict({ ...base, frozenChild: 0, observers: 0, rules: 1 });
    expect(v.ok).toBe(true);
  });
});
