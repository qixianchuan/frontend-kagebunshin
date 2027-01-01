# 第 144 轮：CLI 资源上限旗标 `--max-assets`

> 轮次：第 144 轮（2027-01-01） · 代码基线：提交 `9bbcf61` 之后（第 143 轮代码） · 前置：[docs/137](137-第139轮Web任务级采集上限-maxPages与assetLimit.md)（Web 任务级 `assetLimit`）、[docs/139](139-第141轮按资源类型独立配额-max-type-assets.md)（`--max-type-assets` 与「预检前校验」纪律）、[docs/131](131-第133轮整站归档总字节预算-max-archive-bytes.md)（字节预算旗标的同级写法）

## 一、这轮在解决什么

归档的资源限制有三条入口，但**只有 CLI 缺了「总数」这一档**：

| 入口 | 总资源上限 | 按类型配额 | 字节预算 |
|---|---|---|---|
| 库层 | `ArchiveOptions.assetLimit`（默认 400） | `maxAssetsByType` | `maxTotalBytes` / `maxArchiveBytes` |
| Web | 环境变量 `KAGE_ARCHIVE_ASSET_LIMIT`（默认 800）+ 第 139 轮任务级 `assetLimit`（1~5000）+ 工作台「高级选项」输入 | 第 142 轮任务级 `maxAssetsByType` + 6 个输入 | 任务级 / 部署级两档 |
| CLI | **没有旗标（固定 400）** | `--max-type-assets`（第 141 轮） | `--max-bytes` / `--max-archive-bytes` |

后果很具体：一个图片几百张的站，用户想把总名额从 400 收紧到 100（省带宽、缩短归档时间），CLI 上做不到——只能改代码、或绕到 Web 上跑。第 141 轮给 CLI 补了「按类型」配额，但「总量」这一维仍然是洞。

本轮补上旗标 `--max-assets <n>`，区间与 Web 任务级 `assetLimit` 对齐（**1~5000 的整数**，缺省仍取库层默认 400），并按第 131 轮定下的纪律——**所有本地参数校验都必须早于 `preflight()`**：写错立即失败，不发请求、不创建任务目录。

## 二、实现

### 1. 解析（`core/src/cli.ts`，1094 → 1119 行）

- 新增 `parseAssetLimit(value: string | undefined): number | undefined`（与 `parsePages` / `parseDepth` 同款纯函数）：
  - `undefined` → `undefined`（不传 = 不覆盖库层默认 400）；
  - `"true"`（裸开关缺值）或空白 → 报错「需要 1~5000 的整数，例如 --max-assets 200（默认 400）」；
  - 只接受 `^\d+$` 的十进制字面量，再校验 `Number.isSafeInteger(n) && 1 <= n <= 5000`；`0` / `5001` / `-1` / `1.5` / `abc` / 空串全部报错，错误信息带旗标名、区间与收到的原值。
  - 为什么与 Web 同区间（1~5000）而不是「任意正整数」：同一份上限在 CLI / Web / API 三条入口上语义一致，用户不必记两套边界；上限 5000 也挡住了「手滑多敲两个 0」把大站整站拉一遍的情况。
- `archive` 命令里 `const maxAssetsArg = parseAssetLimit(flags["max-assets"]);` 的位置在 `parseTypeAssets` 之前、**`await preflight(url, 15_000)` 之前**——与 `--pages` / `--include` / `--max-bytes` / `--max-type-assets` 同一段「先校验后触网」。
- 透传：`archive({ ... })` 里 `...(maxAssetsArg === undefined ? {} : { assetLimit: maxAssetsArg })`，放在 `maxTotalBytes` 之前（资源数量上限先于字节预算声明，读起来与外层语义顺序一致）。
- `--help` 在 `--max-bytes` 之上新增一行：`--max-assets <n>   archive 资源下载上限（1~5000 的整数，默认 400；超出记 skipped=超过资源上限）`。

### 2. 旗标登记与 `--flag=value`（`core/src/util/args.ts`，131 行）

`max-assets` 同时进 `VALUE_FLAGS` 与 `KNOWN_FLAGS`：

- 进 `VALUE_FLAGS` 才会「取值」，否则 `kage archive <url> --max-assets 200` 会把 `200` 当位置参数、旗标被记成 `"true"`；
- 进 `KNOWN_FLAGS` 才不会被第 65 轮的「未知旗标必须 FATAL」拦下（并保证 `--max-asset` 这种拼写错误能拿到 did-you-mean 建议）。

顺带修掉一个会让新旗标「静默失效」的既有缺口：第 65 轮只让 `findUnknownFlags` 认 `--flag=value`（按 `=` 之前取名字判未知），而 `parseArgs` 一直不拆 `=`——于是 `kage archive <url> --max-assets=300` 会被存成 `"max-assets=300"` 这个没人读的键，命令照旧跑默认 400，且**不报错**。这与本文件开头那张「参数被静默忽略」的表同形，属于典型的假绿来源。本轮让 `parseArgs` 把 `--flag=value` 与 `--flag value` 等价处理（布尔开关与有值开关都适用，未知开关的行为随之对齐），因此 `--max-assets=abc` 也会照常快速失败而不是被忽略。

### 3. 语义不变的部分

- 库层 `archive()` 未改：`const assetLimit = options.assetLimit ?? 400;` 仍是唯一默认值来源，CLI 只是把值传进去；
- 超限资源仍记 `skipped` / `超过资源上限`（不写盘、不占字节预算），门禁失败原因仍是「超过资源上限被跳过：N 个，副本不完整」；
- 与第 141 轮的类型配额关系不变：**总上限先判**，超出记「超过资源上限」；类型配额在其后判，且被类型配额拒绝的不占总名额。

## 三、测试

新增 `packages/core/test/cli-max-assets-r144.test.ts` **5 条**：

- **非法值快速失败 2 条**：
  1. `0` / `5001` / `-1` / `1.5` / `abc` / 空串六种非法值逐一跑真实 CLI 子进程（URL 用必然拒连的 `http://127.0.0.1:9/`，`--out` 指向临时目录）：exit 1、错误信息同时含 `--max-assets` 与「需要 1~5000 的整数」、**不含「预检」**（证明错误来自解析层而不是网络层，即没有触网）、临时目录仍为空；裸开关缺值同样 exit 1 且不再静默当默认值；`--max-assets=abc` 内联写法也被读到并快速失败；
  2. `--help` 输出含 `--max-assets` 且匹配 `--max-assets <n>.*1~5000.*默认 400`。
- **旗标登记与透传（结构守卫）2 条**：
  1. `KNOWN_FLAGS.has("max-assets")`、`findUnknownFlags(["--max-assets","200"])` 为空、`parseArgs` 能取出 `"200"` 且不吞位置参数、裸开关记 `"true"`、`--max-assets=300` 与空格写法等价且不吞位置参数；
  2. `cli.ts` 里 `parseAssetLimit(flags["max-assets"])` 的下标 **小于** `await preflight(url, 15_000)` 的下标（顺序即约束），并含 `...(maxAssetsArg === undefined ? {} : { assetLimit: maxAssetsArg })`；`archive.ts` 仍保留 `options.assetLimit ?? 400`（默认值只有一处）。
- **超限记 skipped（真实浏览器 + 本地站）1 条**：本地静态站（入口页 4 张 `<img>` + `<link rel="icon">` + `style.css` = 6 个资源任务，用 icon 链接避免浏览器自动请求不存在的 `/favicon.ico`，保证任务集合确定）以 `assetLimit: 2` 归档：`assets` 共 6 条，2 条 `ok`、4 条 `skipped` 且 `error === "超过资源上限"`、被跳过的 `localPath` 为空且 `site/` 下没有对应文件、成功的都能在盘上找到；`summarizeArchive(out).gate.pass === false` 且失败原因含「超过资源上限被跳过：4 个，副本不完整」。

定向回归：新测试 5 条 + `args`/`review-r131`/`gate-independence` 3 文件 28 条全部通过；`npm run typecheck:all` 通过。

全量单测：**1293 条 / 126 文件**（1286 通过 + 4 跳过 + 3 条环境相关失败，见下）；`npm run check-docs` **17/18**。

关于两条门禁的如实说明（本轮没有改它们的判定逻辑，也不应为了让它们变绿而放宽断言）：

- 全量 1293 条里有 2 条与本轮改动无关的**环境失败**：`trial-r84.test.ts` 断言 `jobs/<id>/capture.json` 等冻结固件存在，而 `jobs/` 是 `.gitignore` 的本地产物，本沙箱里没有；`transpile.test.ts` 的 R82「单行标题舍入」在本机 Chrome 上量到 890.3 vs 890.28125 的子像素差（字体/排版度量随浏览器版本变化）。
- 第 3 条 `http.test.ts`「`/api/jobs` 不泄漏 jobDir」在整轮并发跑时偶发 `ECONNRESET`，单独跑 19 条全过（既有 flake）。
- 因此 `check-docs` 的第 5 项「文档单测数与实际一致」无法解析出 `Tests N passed`（它要求全量全绿），其余 17 项全 PASS；实际总数 1293 与 README / docs/README / docs/22 的口径一致。

文档同步：新增本文（`docs/142`，编号文档 141→142 篇，源文件仍 85 个）；同步 README（文档索引、篇数、单测数、特性与下一步）、docs/README（索引/最新一轮/接手路径重排）、docs/22（资源上限行）、docs/115（CLI 参数表与分轮记录）、docs/116（`cli.ts` 行数与 CLI 职责）、CHANGELOG（轮次表/本轮章节/口径变更）及 `docs/en/` 的 README、usage、cli-reference、architecture、limitations、release-history。

## 四、边界

- **只作用于 CLI `archive`**：`capture` / `build` / `all`（重建路线）没有资源数量上限这一维，传了也不会生效；Web 任务级上限仍是第 139 轮的 `assetLimit`，未改。
- **不写 `archive.meta.json` 新字段**：与任务级 `maxTotalBytes` 一致，被跳过条目在 `assets[].error` 里可核对，CLI 摘要按既有口径打印「资源 成功 X / 失败 Y」；本轮没有新增「上限 N，跳过 M」的摘要行（保持改动最小；需要逐条看时读 `archive.meta.json`）。
- **校验只做整数区间，不猜用户意图**：`--max-assets 0` 不会被解释成「不限」，而是报错——0 与「不传」在语义上完全相反，静默兜底会得到「以为收紧了、其实照旧 400」或「以为不限、其实一个都不下」的假结论。
- **库层仍未校验 `assetLimit`**：`archive({ assetLimit: 0 })` 不经 CLI 时不在本轮范围内（CLI 已挡住非法值），如需库层同等严格可另起一轮，避免与 Web 任务级 0=不覆盖的语义冲突。
- 资源上限**不区分类型**（那是第 141 轮的 `--max-type-assets`），也**不影响字节预算**（第 124/133 轮）：三者可同时给，先判总数量、再判类型配额、再判剩余字节。
