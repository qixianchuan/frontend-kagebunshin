# 第 135 轮：Web 工作台展示归档预算摘要（byteBudget）

> 轮次：第 135 轮（2026-12-18） · 代码基线：提交 `0a3f081` / `869c31b`（第 134 轮） · 前置：[docs/131](131-第133轮整站归档总字节预算-max-archive-bytes.md)、[docs/132](132-第134轮归档资源预算流式早停与Content-Length预判.md)、[docs/22](22-已知限制清单.md)

## 一、本轮解决什么问题

第 133 轮把整站归档总字节预算摘要写进了 `archive.meta.json` 与 CLI 返回值（`byteBudget: { limit, usedBytes, skippedShots, skippedPages, skippedResources }`），但 Web 工作台看不到：

1. `ArchiveSummary` 没有 `byteBudget` 字段，`summarizeArchive()` 只聚合资源/画面/文字指标，Web 任务详情里的 `job.archive` 不带预算信息；
2. Web 从磁盘恢复已完成镜像任务时，`readArchiveArtifact()` 也没有读取/校验 meta 中的 `byteBudget`，恢复后的任务同样没有预算展示；
3. `public/app.js` 的「镜像副本信息」结果屏没有预算卡片，用户只能手翻 `archive.meta.json` 才能知道本次归档是否触发预算跳过。

对应 `docs/22` 中「未做 Web UI 显式展示」这一条，本轮先把整站预算 `byteBudget` 在 Web 结果屏与任务 JSON 摘要中打通。

## 二、实现

### 1. 摘要类型与聚合（core artifacts 层）

- `artifacts/types.ts`（288→290 行）：`ArchiveSummary` 新增可选 `byteBudget?: ArchiveByteBudgetSummary`（复用第 133 轮预算摘要类型）。
- `artifacts/summary.ts`（137→140 行）：`summarizeArchive()` 输入新增可选 `byteBudget`，仅当传入时原样写入 `summary.archive.byteBudget`；未设置预算的归档不写该字段，门禁判定逻辑完全不变（预算跳过资源仍通过既有 `assets[].status="skipped"` 触发资源门禁）。
- 运行中任务：`job-runner.ts` 直接把 `archive()` 的返回值（已带 `byteBudget?`）交给 `summarizeArchive`，无需额外字段搬运。

### 2. 恢复读取校验（store.ts）

- 新增导出纯函数 `parseArchiveByteBudget(v)`（`artifacts/store.ts` 267→291 行）：要求 `limit` 为有限数字且 ≥1，`usedBytes` / `skippedShots` / `skippedPages` / `skippedResources` 均为非负有限数字；不合法形状返回 `undefined`。
- `readArchiveArtifact()` 在恢复已完成镜像任务时调用该校验并把合法预算摘要传入 `summarizeArchive()`；旧任务没有 `byteBudget` 或字段损坏时仅丢弃该字段，不影响任务恢复与门禁结果。

### 3. 结果屏展示（`public/app.js`，788→808 行）

- 新增 `fmtBytes(n)`：非负有限数字按 B/KB/MB/GB（1024 进制）格式化为 1 位小数（0 字节保持 `0 B`）。
- `renderArchiveSummary(job)` 保持原有卡片不变；仅当 `job.archive.byteBudget` 存在时追加两张卡片：
  - **归档预算**：`usedBytes / limit`（格式化字节），`usedBytes > limit` 时追加「（已超出）」；
  - **预算跳过**：`截图 X · 子页 Y · 资源 Z`（对应 `skippedShots` / `skippedPages` / `skippedResources`）。
- 仍保持原生 JS 无构建，所有文本走 `textContent`/`el()`，不新增接口、环境变量或 CLI 参数。

### 4. 并行 code review 顺带修复（`capture/archive-resources.ts`，542→565 行）

- 并行子 Agent 对第 133-134 轮做只读评审时发现：第 134 轮 `readResponseWithLimit` 在 `Content-Length` 预检命中直接返回、以及非 2xx 资源/CSS 响应直接返回时未消费响应体，Node/undici 可能保留未消费响应体占用连接。
- 修复：预检返回前 `await res.body?.cancel()`；`fetchAttempt` 与 external CSS 的 `!res.ok` 分支同样 cancel 响应体；流读取异常分支对 reader 再 `cancel()` 兜底。取消失败用 try/catch 吞掉，不影响预算判定或失败记录。

## 三、测试

新增 3 个测试文件共 8 条：

- `packages/core/test/budget-summary-r135.test.ts`（4 条）：
  1. `summarizeArchive` 传入 `byteBudget` 时摘要原样带出且门禁仍通过；未传入时不写字段；
  2. `parseArchiveByteBudget` 合法形状通过，`limit=0`、负数、字符串、缺字段、null 均丢弃；
  3. 临时归档目录写入合法 `byteBudget` 的 `archive.meta.json`，`readArchiveArtifact` 恢复的摘要含相同预算字段；
  4. `byteBudget` 损坏（负 `skippedResources`）时旧任务仍可恢复且预算字段被丢弃。
- `packages/web/test/budget-summary-r135.test.ts`（1 条结构守卫）：`app.js` 含 `fmtBytes`、`a.byteBudget` 条件渲染、预算/跳过文案与三种跳过计数，不写 `.innerHTML =`，并通过 `node --check` 语法检查。
- `packages/core/test/archive-response-cancel-r135.test.ts`（3 条，并行 code review 修复）：`readResponseWithLimit` 的 `Content-Length` 预检直接返回时调用 `body.cancel()` 且不触碰 `arrayBuffer`；404 资源响应与 external CSS 404 响应都显式 cancel 响应体并如实记 `fail`。

定向回归：上述 8 条 + `archive-artifact-contract.test.ts` 6 条 + `mirror-summary.test.ts` 4 条 + `archive-byte-budget-r133.test.ts` 5 条 + `archive-stream-abort-r134.test.ts` 4 条 + `archive-resources.test.ts` 7 条，共 34 条通过；`typecheck:all` 通过。全量为 **1143 条 / 111 文件**。

## 四、边界

- Web 只展示整站预算摘要；未做按资源类型独立配额、资源字节明细列表与预算历史趋势图。
- 旧任务/未设置 `maxArchiveBytes` 的归档没有 `byteBudget`，结果屏不出现预算卡片。
- 前端验证以结构守卫 + `node --check` 为主，不启动浏览器截图；预算卡片在静态 DOM 上按条件追加，不新增第三方依赖。
- 并行 code review 发现的「未消费响应体可能占用 undici 连接」问题在本轮一并修复：第 134 轮 `archive-stream-abort-r134.test.ts` 中 `declared.bodyUsed` 断言相应改为 `true`（cancel 会扰动 body，但仍不读取内容，由新测试断言 `arrayBuffer` 未被调用）。