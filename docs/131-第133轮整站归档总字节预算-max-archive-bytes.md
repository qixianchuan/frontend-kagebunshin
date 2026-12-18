# 第 133 轮：整站归档总字节预算（maxArchiveBytes / --max-archive-bytes）

> 轮次：第 133 轮（2026-12-18） · 代码基线：提交 `3f8f0d2`（第 132 轮） · 前置：[docs/122](122-第124轮归档资源总字节预算-max-bytes.md)、[docs/116](116-第117轮架构总览与模块地图.md)、[docs/130](130-第132轮页面身份键与多页队列抽离-sitemap查询去重.md)

## 一、背景

第 124 轮的 `--max-bytes` / `maxTotalBytes` 只限制 `downloadArchiveResources` 下载的 CSS + 资源写盘大小，**不覆盖** `shots/` 截图、`content/` 内容快照与 `site/` 页面 HTML；多页归档时截图与页面文件仍可能把磁盘撑大。`docs/116` 的架构后续项因此一直列着「整站（含页面 HTML/截图）总字节预算」。

第 133 轮新增独立的整站预算参数，与资源预算并存：

- 资源预算 `--max-bytes`（第 124 轮）：只保留给 `site/` 下的 CSS + 资源下载；
- 整站预算 `--max-archive-bytes`（本轮）：覆盖 `shots/` + `content/` + `site/`（页面 HTML + 下载资源），**不含** `archive.meta.json` 与镜像校验报告等元数据文件。

## 二、源码修改

1. **新增纯函数字节预算追踪器 `util/bytes.ts`**（76 行）
   - 导出 `createByteBudget(limit?)` 与 `ByteBudget`：`limit`（未设置 = 不限，`remaining = Infinity`）、`used`、`remaining`、`overLimit`、`tryReserve(bytes)`（超限返回 false 且不改变 used）、`reserveForced(bytes)`（入口页必需字节强制计入，可超限）、`settle(reserved, actual)`、`release(reserved)`、`add(actual)`、`adjust(delta)`。
   - 边界校验：预算上限必须是 ≥1 的有限数字；字节数必须是非负有限数字；`adjust` 拒绝非有限 delta，结果下限为 0。
2. **归档选项、请求与元数据契约**
   - `capture/archive.ts`（1016 → 1134 行）：`ArchiveOptions` 新增 `maxArchiveBytes?: number`；入口先校验必须为 ≥1 的安全整数（非法直接抛 `maxArchiveBytes 必须是 ≥1 的安全整数（字节）`，且校验发生在创建任务目录之前，保持第 131 轮「校验先于副作用」）。
   - `pipeline/index.ts`（234 → 237 行）：`ArchiveRequest` 新增 `maxArchiveBytes?: number` 并透传给 `archive()`。
   - `artifacts/types.ts`（272 → 288 行）：新增 `ArchiveByteBudgetSummary { limit, usedBytes, skippedShots, skippedPages, skippedResources }`；`ArchiveMetaFile` 新增可选 `byteBudget`；`ArchiveResult` 新增可选 `byteBudget`。
3. **归档写盘预算语义（`capture/archive.ts`）**
   - **入口页必需字节优先**：每页拿到 `outer` 与内容快照后先预占 `outer UTF-8 字节 + JSON.stringify(content) 字节`；入口页用 `reserveForced` 强制保留，保证即使预算极小也能打开入口页；其他页用 `tryReserve`，失败则置 `pageBudgetExceeded` 并停止 BFS，不写该页截图/HTML/内容。
   - **截图改为内存 Buffer 后按预算写盘**：主视口与额外视口截图先 `page.screenshot({ fullPage: true })` 拿 Buffer，`tryReserve(buf.length)` 成功才 `writeFile`；预算不足跳过并告警 `${label}截图跳过：达到归档总字节预算（N B）`，计入 `skippedShots`；写盘失败 `release` 释放预占。入口截图 `entryShot` 未写时保持 `null`。
   - **资源使用剩余预算**：设了整站预算时，传给 `downloadArchiveResources` 的 `maxTotalBytes = min(已有 options.maxTotalBytes, floor(budget.remaining()))`；下载完成后 `budget.add(resourceResult.totalBytes)`；external CSS 重写写盘后按 `新文本字节 - 旧文本字节` 调整预算。
   - **HTML/内容快照按实际落盘结算**：页面 HTML 与 `content/page-N.json` 写盘后，把原始大小预占 `settle` 为实际 HTML + JSON 字节。
   - **多页 BFS**：循环前若 `budget.remaining <= 0` 直接停止；若子页预占失败也停止；`crawl.remaining = frontier.size + 本次预占失败页(0/1)`；预算停止时 `byteBudget.skippedPages = leftoverLinks`（与 `crawl.remaining` 中因预算未归档的链接一致），并告警 `达到归档总字节预算 N B，停止继续抓取子页（M 个站内链接因预算未归档）…`；预算停止不再误报「达到页数上限」。
   - **汇总与告警**：`byteBudget.skippedResources` 统计 `assets` 中 `status === "skipped"` 且 `error === "超过总字节预算"` 的数量（包含 `--max-bytes` 与整站预算导致的跳过）；有跳过资源时告警 `总字节预算不足：K 个资源未下载`；最终 `usedBytes > limit` 时告警 `归档总字节预算 N B 已超出：实际 U B（入口页必需内容优先保证）`。未设置整站预算时不写 `byteBudget` 字段，行为完全不变。
4. **CLI**
   - `util/args.ts`：`max-archive-bytes` 加入 `VALUE_FLAGS` 与 `KNOWN_FLAGS`。
   - `cli.ts`（1021 → 1033 行）：`parseMaxBytes` 增加可选 `flag` 参数复用同一解析（B/KB/MB/GB，1024 进制，正整数且安全整数）；新增 `--max-archive-bytes <size>`；在 archive 分支与 `--max-bytes` 一起本地解析（先于网络预检）；传给 `archive({ maxArchiveBytes })`；成功后打印 `总字节预算 N B：已用 U B，跳过截图 X 张 / 子页 Y 页 / 资源 Z 个`；`--help` 增加参数说明。

## 三、测试

新增 `packages/core/test/archive-byte-budget-r133.test.ts` 5 条（测试文件 106 → **107 个**，全量 1126 → **1131 条**）：

1. `createByteBudget` 纯单测：不限预算 `remaining=Infinity`；`tryReserve` 超限拒绝且不改 used；`reserveForced` 允许超限并置 `overLimit/remaining=0`；`settle/release/add/adjust` 数值正确；非法预算上限、负字节与无限 delta 报错。
2. 参数校验与 CLI：`archive({ maxArchiveBytes: 0/-1/1.5/NaN })` 全部以 `maxArchiveBytes 必须是 ≥1 的安全整数` 抛错且 `outRoot` 下没有任何任务目录；CLI `--max-archive-bytes 0` 与缺值均退出码 1 并含参数名；`--help` 输出含 `--max-archive-bytes`。
3. 预算极小（`maxArchiveBytes: 1`）本地 `serve` 集成：入口页 HTML 仍写出、`entryShot` 不存在且 meta 为 `null`、外部 `style.css` 未下载、资源状态含 `skipped/超过总字节预算`；`byteBudget` 为 `limit=1`、`usedBytes>1`、`skippedShots=1`、`skippedPages=0`、`skippedResources>=1`，并产生截图跳过/预算超出/资源未下载三类告警；meta 中 `byteBudget` 与返回值一致。
4. 预算不足时多页 BFS 停止：`maxPages: 3, maxArchiveBytes: 1` 时只归档入口页，`crawl.remaining=1`、`byteBudget.skippedPages=1`，`page2.html` 不存在，告警含「停止继续抓取子页」与「因预算未归档」。
5. 预算充足（5MB）：`skippedShots/skippedPages/skippedResources` 均为 0，`usedBytes` 与 `shots/ + content/ + site/` 实际文件字节总和逐字节相等（含 CSS 重写与 SVG 资源），meta 中 `byteBudget` 与返回值一致。

定向回归：`args.test.ts` 17 条、`archive-resources` 7 条、`archive-multipage` 2 条、`keep-query-r122` 2 条、`page-frontier-r132` 5 条、`core-public-api` 3 条、`review-r131` 2 条全部通过；`npm run typecheck:all` 绿；全量 `npm test` **1131 条 / 107 文件**；`npm run check-docs` **18/18**。

## 四、文档同步与口径校正

- 新增本篇 `docs/131`（编号文档 130 → **131 篇**）。
- 同步当前口径文档：`README.md`（新增 `util/bytes.ts` 目录登记、特性/边界/测试数）、`README.en.md`、`docs/README.md`（篇数/最新一轮/接手清单/索引）、`docs/22`、`docs/115`（参数表与产物字段）、`docs/116`（模块地图/行数/测试列表/后续项）、`CHANGELOG.md`（第 133 轮章节 + 轮次表第 134 行 + 口径变更表）及 `docs/en/` 对应页（README/usage/cli-reference/artifacts/limitations/architecture/development/real-site-test/release-history/troubleshooting）。
- 关键口径变化：
  - 源文件 83 → **84 个**（新增 `packages/core/src/util/bytes.ts`）；`archive.ts` 1016 → **1134 行**、`cli.ts` 1021 → **1033 行**、`pipeline/index.ts` 234 → **237 行**、`artifacts/types.ts` 272 → **288 行**；
  - 单测 1126 → **1131 条**、106 → **107 文件**；编号文档 130 → **131 篇**；
  - 架构后续 #1 中「整站（含页面 HTML/截图）总字节预算」从「未做」改为「第 133 轮已完成 `--max-archive-bytes` / `maxArchiveBytes`」；仍未做：参数值级白名单/黑名单、按资源类型独立配额与流式中止。

## 五、边界

- 语义优先级：**入口页 HTML/内容快照 > 其余可选内容**。预算小于入口页必需字节时不会失败，而是写出入口页并在 `warnings` 说明预算已超出；此时截图与资源会被跳过，`verifyMirror` 的视觉对照可能缺少入口截图（内容/资源门禁仍按既有规则报告）。
- 整站预算与 `--max-bytes` 同时设置时取更严格者：资源既不能超过 `--max-bytes`，也不能超过整站预算剩余额度。
- `skippedResources` 统计的是 `assets` 中因「超过总字节预算」跳过的资源，包含 `--max-bytes` 与整站预算两种来源；单独看整站预算触发的跳过可结合 `warnings` 与 `byteBudget.usedBytes` 判断。
- 预算只约束 `archive()` 自己写出的 `shots/`、`content/`、`site/`；`archive.meta.json`、`mirror.report.json`、对比截图等校验/报告文件不计入，也不约束 `verifyMirror` 重新渲染时浏览器临时文件。
- 尚未实现参数值级 query 白名单/黑名单、按资源类型（图片/字体/脚本）独立配额，以及单次 `page.goto`/截图/资源下载内的流式中止。