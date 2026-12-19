# 第 139 轮：Web 任务级采集上限（maxPages / assetLimit）

> 轮次：第 139 轮（2026-12-19） · 代码基线：提交 `382e726`（第 138 轮文档） · 前置：[docs/135](135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md)、[docs/136](136-第138轮并发在途读取预算账本.md)

## 一、这轮在解决什么

第 137 轮把两档**字节预算**做成了任务级参数（`maxArchiveBytes` / `maxTotalBytes`），但镜像抓取的另外两个上限仍然只能改环境变量并重启服务：

| 来源 | 问题 | 本轮处置 |
|---|---|---|
| 第 137 轮边界（「任务级预算只在 Web 生效」的同族缺口） | 「抓几页」「最多下多少资源」只有部署级环境变量 `KAGE_ARCHIVE_MAX_PAGES`（默认 6，1~50）与 `KAGE_ARCHIVE_ASSET_LIMIT`（默认 800，1~5000）；CLI 早有 `--pages N`，Web 上临时只想抓 1 页、或对资源特别多的站收紧上限，都做不到 | **任务级 `maxPages`（1~50）/ `assetLimit`（1~5000）**：`POST /api/jobs` 两个可选字段 + 工作台「高级选项」两个输入 |

与预算字段同口径：`0`/缺省/`null` = 不覆盖服务端配置；非法值（越界/负数/小数/非数字/布尔）在**建任务之前** 400。

## 二、实现

### 1. 路由（`web/src/http-routes.ts`，296→332 行）

- 新增 `parseLimitField(raw, name, max)`：
  - 接受整数或数字字符串（`"12"`、`" 600 "`），与 `parseBudgetField` 同一套写法；
  - `0` / `null` / 缺省 → `{ ok: true }`（不覆盖服务端配置，任务对象不留字段）；
  - `1..max` 的整数 → `{ ok: true, value }`；
  - 负数 / 小数 / 非数字 / 布尔 / 空字符串 / 超过上界 → `{ ok: false, error: "<name> 必须是 0（用服务端配置）或 1~<max> 的整数" }`。
- `POST /api/jobs` 请求体新增可选 `maxPages`（`max=50`，与 CLI `--pages` 1~50 和 core `Math.min(50, …)` 一致）与 `assetLimit`（`max=5000`，与 `KAGE_ARCHIVE_ASSET_LIMIT` 上限一致）；
- 两个上限与两档预算一起在 `makeJobId` / `jobs.set` / `emit` / `startPipeline` **之前**校验：任一非法立即 400，不建任务、不 emit、不启动运行器；
- 201 响应按需回显 `maxPages` / `assetLimit`（未设置为不出现该字段）。

### 2. 任务状态与运行器（`web/src/job-state.ts` 235→242 行、`web/src/job-runner.ts` 308→326 行）

- `JobState` 新增可选 `maxPages?` / `assetLimit?`（随 `snapshot()` 对外可见；`server.ts` 的 snapshot 是「剔除内部字段后其余透传」，无需改动）；
- 新增导出纯函数 `resolveArchiveLimits(job, cfg)`：
  ```ts
  return {
    maxPages: job.maxPages ?? cfg.archiveMaxPages,
    assetLimit: job.assetLimit ?? cfg.archiveAssetLimit,
  };
  ```
  优先级「任务级 > 服务端配置」（服务端配置本身带默认 6 / 800，所以返回值一定是数字，不像预算那样可能「不限」）；
- `runPipeline` 里 `runArchive({ maxPages: limits.maxPages, assetLimit: limits.assetLimit, … })`，不再直接读 `cfg.archiveMaxPages` / `cfg.archiveAssetLimit`。

### 3. 工作台「高级选项」（`web/public/index.html` 334→345 行、`web/public/app.js` 829→848 行）

- `details#adv-box` 的 summary 从「高级选项（预算，可选）」改为「高级选项（预算与上限，可选）」，新增两个 `number` 输入：
  - `#limit-pages`「最多页数」：`min=0 max=50`，placeholder「服务端默认」，说明「同域最多抓几页（1~50），留空或 0 用服务端配置」；
  - `#limit-assets`「资源上限」：`min=0 max=5000`，说明「最多下载多少个资源（1~5000），超出记 skipped」。
- `app.js` 新增 `limitInt(id, max)`：空 / `0` / 非数字 / 非整数 / 越界 → `undefined`（不发字段）；否则返回该整数；
- `submitJob` 的 payload 只在有效时附带 `maxPages` / `assetLimit`；`setSubmitting()` 在提交期间禁用这两个输入（与两个预算输入一致）。

## 三、测试

新增 `packages/web/test/job-limits-r139.test.ts` **19 条**：

- 路由 12 条：
  1. 正整数写进任务并在 201 响应回显（`maxPages: 3` / `assetLimit: 200`）；
  2. 数字字符串（`"12"` / `" 600 "`）与边界值（1 / 50、1 / 5000）都通过；
  3~11. `it.each` 9 类非法值（maxPages 51 / assetLimit 5001 / 负数 / 小数 ×2 / 非数字 / 布尔 ×2 / 空字符串）逐一 400、错误信息带字段名、不建任务也不启动；
  12. `0` / `null` / 缺省三态：任务与响应里都不留字段。
- 运行器 4 条：任务级覆盖服务端配置；未设时回落到 `archiveMaxPages` / `archiveAssetLimit`；只设一侧时另一侧仍回落；结构守卫（`resolveArchiveLimits` 导出 + `runPipeline` 把 `limits.maxPages` / `limits.assetLimit` 传给 `runArchive`）。
- 前端 3 条结构守卫：`limitInt` 与 payload 只在有效时附带；提交中禁用 `limit-pages` / `limit-assets`；`index.html` 存在两个输入且 `max="50"` / `max="5000"`。

定向回归：新测试 19 + `job-budget-r137` 15 + `http-routes` 7 + `config` 4 + `job-runner` 5 + `archive-total-bytes-r136` 2 = 52 条通过；`typecheck:all` 通过。全量为 **1201 条 / 118 文件**。

## 四、边界

- 任务级采集上限只在 **Web** 生效；CLI 仍用 `--pages N`（1~50），没有 `--asset-limit` 旗标（资源上限在 CLI 侧仍是默认 400，本轮没有新增 CLI 参数）。
- `maxPages` 只约束**同域多页 BFS**（与 core `maxPages` 语义一致）：`maxPages: 1` 等价于只抓入口页；`sitemap` 候选也受它约束（`maxPages > 1` 才启用）。
- `assetLimit` 是**资源总数**上限（含 external CSS 与递归发现的 `@import`/JS 依赖），超出记 `skipped/超过资源上限` 并使资源门禁判红 —— 这是「副本不完整」的如实信号，不是静默截断。
- 两个字段都只接受整数；工作台输入框的空/0/越界/小数在 `limitInt` 里被折成「不发送」，即退化为用服务端配置（不会弹出错误）；直接调 API 传非法值则得到 400。
- 任务级上限不落盘进 `archive.meta.json`（与第 137 轮任务级预算一致：预算摘要里的 `byteBudget.limit` 是生效额度，页数上限可从 `pages` 数量与 `crawl` 摘要间接核对）。
- `resolveArchiveLimits` 不做范围校验（校验在路由层）；绕过 HTTP 直接构造 `Job` 的调用方需自行保证是 1~50 / 1~5000 的整数（core 的 `archive()` 会再夹一次 `maxPages` 到 1~50）。