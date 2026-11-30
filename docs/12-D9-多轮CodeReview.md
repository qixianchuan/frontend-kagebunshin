# D9 多轮 Code Review 记录

> 日期：2026-11-30
> 触发：D8 对齐与剪枝落地后要求「看看是否需要几轮 code review」。
> 方法：**不读代码猜，先写一次性脚本把可疑行为跑出来**——能跑出问题才算真问题。
> 结论：**发现并修掉 5 个业务缺陷（2 个「假绿」判据缺陷、2 个路径前缀错误）与 1 个环境缺陷（测试随机丢用例，导致绿色结果不可信）**。单测 56 → 77，12 次采样稳定。

---

## 1. 复核方法

三轮，每轮换一个切入角度，避免只盯着自己刚写的代码：

| 轮次 | 角度 | 手段 |
| --- | --- | --- |
| 第一轮 | 对外接口与参数 | 拿各种畸形参数实跑 CLI，看报错是否指向真实原因 |
| 第二轮 | 路径与基准目录 | 造最小快照，用不同 `cssDir`/`fileName` 组合验证引用能否真实解析到文件 |
| 第三轮 | 判据本身是否可信 | 故意弄坏产物，看检查脚本会不会照样报 PASS |

---

## 2. 修掉的 5 个业务缺陷

### 缺陷 5（假绿，最严重）：E2E 的 CSS 引用校验被静默跳过

**现象**：`scripts/e2e.ts` 里把 css 路径硬编码成 `out/css/style.css`。一旦 `--css-dir` 改了目录名，`existsSync` 返回 false，整段 CSS 引用校验**直接跳过**，`missing` 返回空数组。

**为什么这是最严重的一类**：空数组既可能是「全部引用都正确」，也可能是「根本没检查」。调用方无法区分，于是**坏引用也能拿 PASS**。

**实测证据**：产物 css 实际在 `out/styles/style.css`，里面故意写 `url("../assets/MISSING.png")`，旧逻辑检查的是 `out/css/style.css`（不存在）→ 返回空 missing → 报 PASS。

**修复**（`verify/refs.ts` 抽成纯函数 + 单测）：
- css 位置从 `kage.manifest.json` 读，不再硬编码；
- 返回值增加 `checked: {html, css}` 计数，让调用方能断言「确实查了」而不是「没查所以没报错」；
- **清单声明有 css 但文件不存在**时明确报错，不再当作「没有 css 可查」；
- 入口文件不存在时报 `entry:xxx 不存在`。

### 缺陷 6（断图）：inline 模式用了 CSS 的前缀

**现象**：`--css inline` 时产物 html 里有 `background-image:url("../assets/bg1.png")`，但 html 在 `out/` 根，`../assets` 指向 `out/../assets`（即任务根目录的 assets），产物单独拷走后必然断图。

**根因**：`declsOf()` 无条件用 `cssAssetMap`。但 inline 模式下样式落在 **html 的 style 属性**里，`url()` 按 html 基准解析，必须用 `htmlAssetMap`。

**修复**：引入 `assetMapForStyles`，按 `cssMode` 选映射表；伪元素渲染同步改用它（此前也只有 css 映射）。

### 缺陷 7（404）：`--css-dir` 配多级目录时前缀少一层

**现象**：`--css-dir a/b` 时 css 落在 `out/a/b/style.css`，里面还是 `url("../assets/...")`，实际解析到 `out/a/assets`（不存在）。正确应为 `../../assets`。

**根因**：`cssAssetPrefix` 固定写 `"../assets"`，只对单级目录成立。

**修复**：按 `cssDir` 的段数算前缀：`"../".repeat(cssBaseDepth) + assetsDirFromOut`。

### 缺陷 8（参数被吞，报错误导）：`--no-verify` 把 URL 当成了自己的值

**现象**：`kage capture --no-verify https://example.com` 报 `✖ 缺少 URL`。用户看到的信息（缺 URL）与真实原因（参数解析吞了位置参数）完全无关。

**根因**：`parseArgs` 对所有 `--xxx` 一律尝试吞下一个参数当值。

**修复**：抽出 `util/args.ts`，维护 `BOOLEAN_FLAGS` 集合（`no-verify` / `help`），这些开关出现即生效、不取值。

### 缺陷 9（静默产出脏数据）：0×0 视口能跑通但数据全错

**现象**：`--viewport 0x0` 不报错，采集「成功」，但 `meta.viewport = {0,0}` 而 `scrollWidth = 758`，节点 rect 按浏览器最小宽度布局算出 480px 宽的盒子。这种快照进了流水线，后续所有坐标都不可信。

**同类**：`--settle abc` 静默变成 `Number("abc") = NaN`，`waitForTimeout(NaN)` 立即返回，稳定等待形同不存在。

**修复**：`parseViewport` 拒绝非正尺寸；新增 `parseMs()` 拒绝非数字/负数，且开关不带值时给出「需要一个毫秒值」的明确提示。

### 附带修：文本里的裸控制字符写进 HTML

**现象**：节点文本含 `\u0000` / `\u0001` 时（编码嗅探失败的站点可能出现），这些字符被原样写进产物 HTML。

**为什么算缺陷**：HTML 规范里 NUL 是解析错误，浏览器会自行替换成 U+FFFD，导致产物文本与原站不一致；且产物不再是合法文档。

**修复**：`esc()` 除五个结构性字符外，把 C0 控制字符（保留 `\t \n \r`）替换为 U+FFFD。

---

## 3. 验证

### 3.1 单测：56 → 77（+21）

| 文件 | 数量 | 覆盖 |
| --- | --- | --- |
| `prune.test.ts` | 16 | 空壳判定（含 outline-style 联动） |
| `transpile.test.ts` | 17 | 原 11 + 路径前缀 4 + 控制字符 2 |
| `route.test.ts` | 15 | 路由命名 |
| `refs.test.ts` | 8 | **新增**：假绿防护（checked 计数、自定义 cssDir、缺 css 必报） |
| `assetrefs-jobdir.test.ts` | 7 | 素材收集 + latest 空壳 |
| `args.test.ts` | 7 | **新增**：布尔开关不吞位置参数 |
| `schema.test.ts` | 7 | IR 契约 |

### 3.2 变异验证（5 轮，全部按预期变红）

只加测试不改实现是自欺，所以逐条回退实现，确认对应测试会红：

| 变异 | 回退内容 | 变红的测试 |
| --- | --- | --- |
| M1 | `collectNodeAssetRefs` 去掉 `data:` 过滤 | 内联 data URI 不算外部素材 |
| M2 | `resolveJobDir` 的 latest 直接取最后一个目录 | latest 跳过空壳任务 |
| M3 | inline 模式改回 `cssAssetMap` | inline 模式引用必须是 assets/ |
| M4 | `cssAssetPrefix` 固定 `../assets` | cssDir 多级前缀 |
| M5 | refs 按 `outDir` 解析 css url | HTML/CSS 引用都存在 + css 基准解析 |
| M6 | `esc` 去掉控制字符替换 | 裸控制字符被替换 |
| M7 | `parseArgs` 去掉布尔开关特判 | 布尔开关不吃掉位置参数 |

全部还原后 77/77 全绿。

### 3.3 全链路

```
typecheck  : 通过
单测       : 77/77（7 文件）
E2E        : 6/6 PASS，平均 96.6
产物健康    : 全绿（console 0 / 失败请求 0 / 破图 0）
```

> `vuejs-inner` 一次跑出 96.3（基线 96.8，Δ-0.5），单独复跑得 96.8。判定为外部站点素材加载时序波动（字体/懒加载），不是代码退化——同一份代码两次跑分数可复现即排除。

---

## 4. 环境类缺陷：测试结果随机「变绿」

这一条不是业务代码缺陷，但它让**绿色的测试结果失去可信度**，必须一并修掉。

**现象**：`npm test` 的用例数在 54 / 60 / 62 / 70 / 77 之间随机跳动，每次缺的是**不同**的测试文件，且输出里带 `Errors 1`。

**排查过程**（关键在「不要把它当噪音放过」）：

1. 先怀疑是 `test.skip` 漏写 → 检查全部测试文件，无 skip。
2. 抓完整错误：`EPERM: operation not permitted, open '...\ssr\40b9f1f37d5bd759c353e90078138580f67eb091'`。
3. 发现文件名哈希**每次都是同一个** → 不是「路径没权限」，而是多个 fork 进程**并发写同一个 SSR 缓存文件**，Windows 上并发 open 返回 EPERM。
4. 该 EPERM 被 vitest 记为「未处理错误」，然后**静默丢弃该文件的全部用例**——不报失败，只是少了。

**危害**：分不清「77 条全跑全过」和「只跑了 60 条所以看起来全过」。这与 docs/11 里修的两个「静默缺陷」是同一类问题，只是发生在验证工具自身。

**修复**（`vitest.config.ts`）：
- `cacheDir` 钉到仓库内 `node_modules/.vite`，同时覆盖 `TMPDIR/TMP/TEMP`（本机这三个变量被重定向到受管目录）；
- `poolOptions.forks.singleFork: true` 串行执行，消除并发写竞争。代价只有几十毫秒。

**验证**：连续 12 次运行，用例数**全部 77**，`Unhandled Error` 归零。

---

## 5. 一个仍然存在的覆盖缺口

`scripts/e2e.ts`、`scripts/check-output.mjs` 不在任何 `tsconfig` 的 include 里，`npm run typecheck` 不覆盖它们。本轮改动 e2e 时只能手工 `npx tsc --noEmit scripts/e2e.ts` 单独校验。

这是真实缺口：脚本改错类型不会有任何 CI 拦下来。修法是把 `scripts/` 加进一个独立的 `tsconfig.scripts.json` 并挂到 `npm run check`。本轮没做，因为它会牵出 `--noEmit` 与 `tsx` 运行时的差异，属独立改动；已列入下一轮。

---

## 6. 三轮 review 后的判断

**可以停在这里。** 依据：

- 外部接口（参数解析、路径前缀、错误信息）已覆盖，畸形输入不再静默产出脏数据；
- 判据本身已加「是否真的检查了」的证明（`checked` 计数），假绿这条路被堵住；
- 测试工具自身的随机丢用例已根除，12 次采样稳定 77 条——绿色结果重新可信；
- 每个修复都有变异验证过的回归测试，二次退化会被拦下；
- 剩余已知缺口（脚本未纳入 typecheck、GBK 样本、超长页分块、D4 布局推断、D2 令牌提取）都是**功能未做**，不是**已做但有错**——属于需求排期问题，不是 code review 能解决的。

继续第四轮 review 的边际收益已经低于去做 D4 布局推断。
