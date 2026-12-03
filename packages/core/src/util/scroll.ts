import type { Page } from "playwright-core";

/**
 * 滚动触发懒加载 —— **必须先在页面里找到「真正在滚的那个容器」**。
 *
 * ## 为什么这是 util 而不是某个模块的私有函数
 *
 * `capture`（几何重建）与 `archive`（扒源码）两条路线都需要「滚到底把懒加载内容逼出来」。
 * 它们曾经各自持有一份实现，而两份都只调 `window.scrollTo` —— 于是同一个缺陷在两个
 * 模块里同时存在（R53 在 capture 侧修掉，R54 发现 archive 侧仍是坏的）。
 * 同一个能力两处实现必然漂移，因此收敛成这份唯一实现。
 *
 * ## 为什么必须找内层容器（environment-traps §1.8.2）
 *
 * 很多站点把滚动锁在 `html,body{overflow:hidden}` + 一个内层 `overflow-y:auto` 容器上。
 * 此时 `window.scrollTo` 完全无效（window.scrollY 恒为 0），而 `documentElement.scrollHeight`
 * 等于视口高 —— 循环连一次都不进，**懒加载内容 100% 丢失，且没有任何报错**（静默失效）。
 *
 * ## ⚠ 实现约束
 *
 * 必须用**字符串形式**的 evaluate，不能传函数：tsx 的 keepNames 会给具名函数注入
 * `__name` 包装，序列化进浏览器后抛 `ReferenceError: __name is not defined`（项目已多次踩到）。
 */
export interface ScrollResult {
  scrollable: boolean;
  target: "document" | "element" | "none";
}

/**
 * 滚动触发懒加载 —— **必须先在页面里找到「真正在滚的那个容器」**。
 *
 * 实测缺陷（R53，复现自 environment-traps §1.8.2）：很多站点把滚动锁在
 * `html,body{overflow:hidden}` + 一个内层 `overflow-y:auto` 的容器上。
 * 此时 `window.scrollTo` 完全无效（window.scrollY 恒为 0），
 * 而 `documentElement.scrollHeight` 等于视口高 —— 循环连一次都不进，
 * **懒加载内容 100% 丢失，且没有任何报错**（静默失效）。
 *
 * 实测：构造「内层容器滚动才追加条目」的页面，旧实现滚完仍是 10 项（应到 100 项）。
 *
 * 修法：文档能滚就滚文档；否则找 `overflow-y` 为 auto/scroll 且
 * `scrollHeight - clientHeight` 最大的元素来滚。并把「到底有没有可滚对象」
 * 作为返回值上报，让上层能把它变成可见的事实，而不是一个静默的 0。
 */
export async function autoScrollFully(page: Page): Promise<ScrollResult> {
  // ⚠ 这里必须用**字符串形式**的 evaluate，不能传函数：
  // tsx 的 keepNames 会给具名函数（含具名箭头赋值）注入 `__name` 包装，
  // 序列化进浏览器后抛 `ReferenceError: __name is not defined`（本项目已踩过，见 verify.ts）。
  const PROBE = `(function(){
    var docEl = document.documentElement;
    var docScrollable = docEl.scrollHeight - docEl.clientHeight > 4;
    if (docScrollable) {
      return { target: "document", maxH: Math.max(docEl.scrollHeight, document.body ? document.body.scrollHeight : 0) };
    }
    var best = null, bestRange = 0;
    var all = document.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var cs = getComputedStyle(el);
      if (cs.overflowY !== "auto" && cs.overflowY !== "scroll") continue;
      var range = el.scrollHeight - el.clientHeight;
      if (range > bestRange && range > 4) { bestRange = range; best = el; }
    }
    if (!best) return { target: "none", maxH: 0 };
    return { target: "element", maxH: best.scrollHeight };
  })()`;

  const SCROLL_TO = (target: string, y: number): string =>
    target === "document"
      ? `(function(){ window.scrollTo(0, ${y}); return Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0); })()`
      : `(function(){ var all=document.querySelectorAll("*"); var best=null,br=0; for(var i=0;i<all.length;i++){var e=all[i];var cs=getComputedStyle(e);if(cs.overflowY!=="auto"&&cs.overflowY!=="scroll")continue;var r=e.scrollHeight-e.clientHeight;if(r>br&&r>4){br=r;best=e;}} if(best){best.scrollTop=${y};return best.scrollHeight;} return 0; })()`;

  const probe = (await page.evaluate(PROBE)) as { target: "document" | "element" | "none"; maxH: number };
  if (probe.target === "none") return { scrollable: false, target: "none" };

  const stepPx = Math.max(900 * 0.9, 400); // 用固定步长，视口高度在 Node 侧拿不到时也安全
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  let maxH: number = probe.maxH;
  let y = 0;
  let guard = 0;
  // 逐段滚动：每一步都读回新的 scrollHeight —— 懒加载会把内容越滚越多
  while (y < maxH && guard < 200) {
    guard++;
    const newMax = (await page.evaluate(SCROLL_TO(probe.target, y))) as number;
    if (newMax > maxH) maxH = newMax;
    y += stepPx;
    await sleep(120);
  }
  // 到底后再停一会儿，给最后的懒加载批次时间
  await page.evaluate(SCROLL_TO(probe.target, maxH)).catch(() => 0);
  await sleep(350);
  // 回到顶部（截图与提取都从顶部开始）
  await page.evaluate(SCROLL_TO(probe.target, 0)).catch(() => 0);
  await sleep(250);

  return { scrollable: true, target: probe.target };
}