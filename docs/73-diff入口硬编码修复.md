# 第 63 轮：`kage diff` 必然报「重建入口不存在」

> 日期：2026-12-03 · 轮次：63
> 起手：上一轮的 302 修复只验了 archive 产物，这轮验证 **build 产物是否同病**，并实跑唯一还没跑过的 `kage diff`
> 结论：build 产物走同一条 serve，**302 同样生效**；但 `kage diff` 有一个**必然触发**的入口 bug。

---

## 一、先确认 302 对 build 产物也生效

`build` 产物入口是 `kage.manifest.json` 的 `file` 字段，element-plus 是 `zh-CN/index.html`。
走 `pickServeTarget` → `serve` 之后实测：

```
pickServeTarget: out  entry = zh-CN/index.html
访问根 → 最终=/zh-CN/index.html  title="... · kage clone"  文字=415  失败=0
```

**同一个 302 修复覆盖了两条产品线**（archive 的 `site/` 与 build 的 `out/`），因为它们共用 `serve`。
这正是把逻辑放在 `serve` 而不是各调用点的价值。

## 二、真缺陷：`kage diff` 的重建入口被硬编码

实跑（archive 基准 vs 同站 build 产物）：

```bash
kage diff 20261203090221-930a63df 20261203110007-930a63df
→ ✖ 重建入口不存在：jobs/.../out/index.html（先跑 kage build，或检查 --rebuilt-sub / --rebuilt-entry）
```

**但这个产物明明存在** —— 它的入口是 `zh-CN/index.html`：

```ts
const rebuiltEntry = flags["rebuilt-entry"] ?? "index.html";   // ← 硬编码
```

而 `build` 产物**按路由命名**：

| 路由 | 产物入口 |
|---|---|
| `/` | `index.html` |
| `/zh-CN/` | **`zh-CN/index.html`** |
| `/guide/x` | `quick-start.html`（按末段）|

所以 `kage diff` 在**任何非根路由的站点上都必然失败**，用户还得自己去翻 manifest、再手敲 `--rebuilt-entry`。

### 修法：默认从 manifest 读

新增纯函数 `util/entry-file.ts`：

```ts
pickEntryFile(manifestJson, fallback = "index.html")
```

- 权威来源是产物自带的 `kage.manifest.json` 的 `file` 字段
- 无 manifest（老产物）/ `file` 为空 / manifest 损坏 → 回落 `index.html`，**不抛错**
  （入口猜错最多报「入口不存在」；抛 JSON 解析错会让人以为 diff 本身坏了）
- `--rebuilt-entry` 仍可显式覆盖

修复后（不带任何参数）：

```
重建 jobs/.../out :: zh-CN/index.html

维度                基准      重建   判定
文字               415     415   ✓ 对齐  100%
图文                 6       6   ✓ 对齐  100%
矢量SVG             12      12   ✓ 对齐  100%
矢量path            79      79   ✓ 对齐  100%
交互                28      28   ✓ 对齐  100%
DOM节点            304     223   — 不适用
文字字符覆盖率 100.0%   内化完成度 100%
```

## 三、顺手扫了「同类硬编码」

全仓 grep `"index.html"`，逐个判断：

| 位置 | 语义 | 是否要改 |
|---|---|---|
| `serve.ts` 的 `opts.entry ?? "index.html"` | **默认值**（调用方传真实入口）| 否 |
| `serve-target.ts` 的 `?? "index.html"` | 回落 | 否 |
| `route.ts` 的 `return "index.html"` | 路由映射结果（根路由就该是这个）| 否 |
| `rewrite.ts` 的 `p += "index.html"` | URL 以 `/` 结尾时补目录首页 | 否 |
| `check-output.mjs` 的 site 分支 | 已读 `archive.meta.htmlRel` | 否 |
| **`cli.ts` diff 的 `?? "index.html"`** | **硬编码入口** | **是（本轮已修）** |

只有一处是真的错。其余都是合理的 fallback —— **「字符串相同」不等于「语义相同」**。

---

## 四、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `entry-file.test.ts` **5 条**（正常/无 manifest/空 file/损坏 JSON/自定义 fallback）|
| 变异 | 恒返回 fallback → 红；损坏时抛错 → 红 |
| 单测 | 770 → **775**（61 文件）|
| 实跑 | 不带参数 `kage diff` 现在能跑通，5 维度全 100% |
| build 产物 | 302 生效，文字 415、失败资源 0 |
| `npm run check` | 全绿 |

---

## 五、教训

1. **「按路由命名」是 build 产物的既定设计，任何消费方都不能假设 `index.html`**。
   凡是「找产物入口」的地方，唯一权威是 `kage.manifest.json`。
2. **修一处要顺手扫同类**，但**不要盲目统一** —— 「字符串都是 `index.html`」的 6 处里
   只有 1 处是真 bug，其余是 fallback。判据是**语义**，不是字面。
3. **同一个修复覆盖两条产品线**，是因为逻辑放在了共用层（`serve`）而不是各调用点。
   这是把 R53/R54/R58/R61 那些「两份实现」教训的正面应用。
4. **没跑过的命令就是没验证过的命令**。`kage diff` 在仓库里存在了很久，
   一跑就报必然失败 —— 说明它此前**从未被真实使用过**。
