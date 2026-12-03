# 第 57 轮：归档产物从未被健康检查 —— 一查就是 MIME 真错

> 日期：2026-12-03 · 轮次：57
> 起手问题：`archive` 的引用链刚修完，那它的产物**在真实浏览器里能正常跑吗**？
> 结论：**不能完全跑。** 某个 module script 的 MIME 错了，浏览器拒绝执行；而 `check-output` 从来没检查过 `site/`。

---

## 一、先澄清一个我自己造成的误判

验证时我 `serve` 了 `site/` 却用 `entry: "zh-CN/index.html"` 去访问 `/`，浏览器 `document.title` 显示「**404 | Element Plus**」。

一度以为「archive 抓到了 404 页」。核对 `archive.meta.json`：`httpStatus: 200`、`title` 正确 —— **采集没问题，是我的验证方式错了**（VitePress 是 SPA，从 `/` 访问路由匹配不上）。

按正确路径 `/zh-CN/` 访问后：`h1=Element Plus`、文字 415（与原站**完全一致**）、破图 0。

> 教训先记一条：**验证产物时要按它自己的入口路径访问**，否则你会把「访问方式错」当成「产物错」。

---

## 二、真缺陷 1：`check-output` 从不检查 `site/`

```js
// 修改前
const allJobDirs = readdirSync("jobs")
  .filter((d) => existsSync(path.join("jobs", d, "out")))   // ← 只认 out/
```

实测：`out/` 377 个、**`site/` 14 个**。也就是说 **archive 这条产品线的全部产物，从来没进过健康检查**。

### 修法

按 `kind` 区分两种产物：

| kind | 产物 | 入口 |
|---|---|---|
| `out/` | capture + transpile（几何重建）| `kage.manifest.json` 的 `file` |
| `site/` | archive（扒源码）| `archive.meta.json` 的 `htmlRel` |

**关键：`site/` 必须走 http，不能用 `file://`。**

我第一版直接用 `file://` 打开 `site/`，得到满屏 BAD：
`Access to script at 'file:///...' has been blocked` —— 那是浏览器对 `file://` 下 ES Module 的 **CORS 策略**（`serve.ts` 文件头早就写明了），**跟产物质量无关**。改成用 `serve()` 起临时 http 服务后才看到真实情况。

> 这又是一次「检查方法本身制造假红」。**假红的代价是让人不再相信这个检查。**

---

## 三、真缺陷 2：末段无扩展名 → MIME 变 `application/octet-stream`

走 http 后，真实错误浮出来了：

```
Failed to load module script: Expected a JavaScript-or-Wasm module script
but the server responded with a MIME type of "application/octet-stream"
```

定位到具体文件：

```
/_ext/static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e0729...
```

**URL 的末段是 hash（无扩展名），而 `.js` 在中间那一段。**

`urlToSitePath` 把路径逐段清洗后落盘 → 得到裸文件名 `vce7018...` →
本地服务按扩展名推断 Content-Type → 没有扩展名 → `application/octet-stream` →
浏览器对 `type="module"` 强制 MIME 校验 → **拒绝执行**。

### 修法

落盘时：**末段无扩展名、但路径中间的某段带已知扩展名 → 补上该扩展名**。

```js
// beacon.min.js/v<hash>  →  beacon.min.js/v<hash>.js
```

三条边界都用测试锁住：
- `v1.2.3/api` → **不补**（版本号不是扩展名）
- `a/b/c` → **不补**（没有任何已知扩展名）
- `lib.foo/bar` → **不补**（`.foo` 不在白名单）

修复后重新归档：**MIME 错误消失**，文字 415 与原站一致。

---

## 四、两个假阳性（顺带修掉）

| 假阳性 | 真相 | 修法 |
|---|---|---|
| `Hydration completed but contains mismatches` | archive 存的是**渲染后 DOM**，SPA 再 hydration 必然不匹配。不影响可见内容 | 仅对 `site/` 归入不可判定（`out/` 出现即真问题）|
| 「破图 1」 | 那个 `<img>` 的 `src` 属性是**空字符串** —— 懒加载占位，JS 稍后才填，浏览器根本不会请求 | 抽 `isBrokenImage()`：无 `src` 属性不算破图 |

`isBrokenImage` 抽成纯函数 + 5 条单测，因为「假阳性比漏报更伤」——
它让真的破图淹没在噪音里，几次之后没人再看这个检查。

---

## 五、收尾效果

```
$ npm run check-output -- --recent 3
OK  site/20261203082105-b559c7ed | console 0 | 失败请求 0 | 破图 0
OK  out/20261203084531-b559c7ed | console 0 | 失败请求 0 | 破图 0
OK  site/20261203084541-930a63df | console 0 | 失败请求 0 | 破图 0
OK  site/20261203090221-930a63df | console 0 | 失败请求 0 | 破图 0   ← 修复后重新归档
BAD site/20261203080205-63a117be | console 1 | 失败请求 0 | 破图 0   ← 修复前的旧产物，MIME 错，判 BAD 正确
```

**旧产物仍判 BAD 是对的** —— 它们确实带着那个 MIME 缺陷。检查能抓出来，才说明它有效。

`check-output` 的 npm script 也从 `node` 改成 `tsx`（因为它现在 import `.ts` 的 `serve`）。

---

## 六、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `rewrite.test.ts` +4（扩展名三条边界）+ `img-health.test.ts` 5 条 |
| 变异 1：不补扩展名 | **扩展名用例红** |
| 变异 2：无 src 也算破图 | **`isBrokenImage` 用例红** |
| 单测 | 727 → **736**（57 文件）|
| 实跑 | 重新归档后 MIME 错误消失、文字 415 与原站一致 |
| `npm run check` | 全绿（含 check-docs 单测数校验）|

### 又一次自己的错

改完代码后 `npm run check` 报 21 个失败，我一度以为是测试坏了 —— 实际是
**`check-docs` 在核对「文档里写的单测数」与实际不符**（文档写 727、实际 736）。
更新文档计数后即恢复。**这个校验器正是为了防止「文档数字过时」，它拦得对。**

---

## 七、教训

1. **`check-output` 只扫一半产物，等于「有一半产品线没有健康检查」** —— 按 `out/` 硬编码目录，是最容易漏的地方。
2. **ES Module 产物必须走 http 验证**。用 `file://` 会把浏览器的 CORS 策略误读成产物缺陷（我踩了）。
3. **MIME 依赖扩展名，扩展名丢在「末段无扩展名」的 URL 上**。Cloudflare beacon 这类「路径段是 hash」的 URL 是典型。
4. **假阳性会摧毁检查的可信度**。懒加载占位 img、SPA hydration mismatch —— 都要显式排除，并且**排除条件本身要有测试**。
5. **验证产物要按它自己的入口访问**。用错路径会把「访问方式错」当成「产物错」（本轮开头就踩了）。
