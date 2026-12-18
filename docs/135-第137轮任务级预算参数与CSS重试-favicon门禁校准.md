# 第 137 轮：任务级预算参数 + CSS 瞬时重试 + favicon 门禁校准

> 轮次：第 137 轮（2026-12-18） · 代码基线：提交 `c8243a1`（第 136 轮） · 前置：[docs/131](131-第133轮整站归档总字节预算-max-archive-bytes.md)、[docs/132](132-第134轮归档资源预算流式早停与Content-Length预判.md)、[docs/134](134-第136轮评审修复-预算预占对齐与Web整站预算配置.md)

## 一、这轮在解决什么

三件事都来自「真实用起来才发现」的缺口：

| 来源 | 问题 | 本轮处置 |
|---|---|---|
| 第 136 轮边界（R134-3 收尾） | CSS 抓取自第 134 轮起计时覆盖「响应头 + 响应体」，但 CSS 路径没有瞬时重试；慢链路一次抖动就把「整站样式」固化成失败 | **补一次瞬时重试**（只对超时/连接重置/5xx/408/429） |
| 第 136 轮边界 | 整站/资源预算只有部署级环境变量（`KAGE_ARCHIVE_TOTAL_BYTES`、`KAGE_ARCHIVE_MAX_BYTES`），工作台上每条任务都是同一额度，临时给大站放额度只能重启服务 | **新增任务级预算参数**（API + 工作台「高级选项」） |
| 本轮 Web 冒烟实测 | 最小静态站（h1 + 一段文字 + 一个 CSS）画面、资源全部正常，门禁却红在浏览器自动请求的 `GET /favicon.ico → 404` 上 | **门禁校准**：只放行「自动请求的 favicon + 外部 4xx」，其余照旧判红 |

第 3 条是这轮最有价值的发现：`docs/134` 的边界里写着「无 favicon 的站点会因 404 判红」，但直到本轮真跑 Web 任务才确认它会命中**绝大多数没有站点图标的内网/老站点**。

## 二、实现

### 1. CSS 抓取补一次瞬时重试（`core/src/capture/archive-resources.ts`，578→622 行）

- 把原先内联在 `downloadArchiveResources()` 里的 CSS 抓取块抽成 `fetchCssAttempt()`：
  - 计时器仍在 `finally` 清理，覆盖「响应头 + 响应体」（第 134 轮语义不变）；
  - 外部 `signal` 取消时抛 `abortError()`，不被当成可重试失败；
  - 预算不足返回 `{ skipped: true }`，与失败区分（跳过不是失败）。
- 调用侧改成最多 2 次尝试，复用资源下载同一套分类 `isRetryableAssetError()`：
  - 重试：超时/`fetch failed`/连接重置/5xx/408/429；
  - 不重试：4xx（除 408/429）、SSRF 策略拒绝、预算跳过。
- 告警文案保持旧格式，避免测试与文档检索口径漂移：
  - HTTP 失败仍是 `CSS 抓取失败 HTTP 404：href`；
  - 其它异常仍是 `CSS 抓取异常（href）：…`；
  - 空响应仍记 `CSS 空响应，跳过：href`。
- 写盘失败（`mkdir`/`writeFile` 抛错）单独 try/catch，记 fail 并继续下一个 CSS —— 不因为一个 CSS 写不进去就中断整轮资源图。

### 2. Web 任务级预算（`web/src/http-routes.ts` 259→296 行、`job-runner.ts` 288→308 行、`job-state.ts` 215→235 行）

- `POST /api/jobs` 新增两个可选字段（字节）：
  - `maxArchiveBytes`：整站预算（页面 HTML/截图/内容快照/资源）；
  - `maxTotalBytes`：资源预算（CSS/图片/字体写盘体积）。
- 校验（`parseBudgetField`）：
  - 接受整数或数字字符串（`"2048"`），范围 `0..Number.MAX_SAFE_INTEGER`；
  - 负数/小数/非数字/布尔/超范围一律 **400**，且**先校验后建任务**（不 emit、不启动运行器）；
  - `0` / `null` / 缺省等价于「不覆盖服务端配置」，任务对象上不留字段。
- 任务状态 `JobState` 新增同名可选字段，对外快照直接可见（工作台/调用方可核对本次额度）。
- 运行器新增纯函数 `resolveArchiveBudgets(job, cfg)`：**任务级 > 服务端配置 > 不限**；用 `??` 而不是 `||`，避免把「配置明确写 0」和「没写」混为一谈。
- 优先级链路：任务参数 → `runArchive({ maxArchiveBytes, maxTotalBytes })` → `archive.meta.json` 的 `byteBudget` → 第 135 轮的结果屏卡片。

### 3. 工作台「高级选项」（`web/public/index.html` 322→334 行、`app.js` 808→829 行、`style.css` 1450→1467 行）

- 输入页新增可折叠 `details#adv-box`，两个 `number` 输入：
  - 「整站预算（MB）」「资源预算（MB）」，空 = 不限/用服务端配置；
  - 每个输入带一行说明，避免把「整站」和「资源」两套预算搞混。
- `budgetBytes(id)`：空/0/非法 → `undefined`（不发字段）；有效值 `MB × 1024 × 1024` 取整为字节；
- 提交体只在有效时附带字段（`payload.maxArchiveBytes` / `payload.maxTotalBytes`）；
- 提交期间禁用两个输入，避免请求飞行中被改。

### 4. favicon 门禁校准（`core/src/artifacts/summary.ts` 140→163 行）

- 新增 `isAutoFaviconFailure()`，放行条件刻意收窄：
  1. 资源状态是 `fail`；
  2. URL 路径就是 `/favicon.ico`（大小写不敏感）；
  3. 错误分类是 `external`（4xx，除 408/429）。
- `assetsFail` 与 `archive.assetsFail` **仍如实计数**（不掩盖事实）；只把它从「门禁失败数」里剔除。
- 摘要 `warnings` 追加一条 `源站缺少 favicon（N 个 4xx），未计入完整性门禁`，让人知道为什么资源里有一条 fail 却仍判通过。
- 不放行的情况：favicon 5xx/超时（我方瞬时问题，照旧红）、页面引用的图片/脚本 4xx（`rewrite.failedDownload`，照旧红）、其它任意资源的失败。

## 三、测试

新增 3 个测试文件共 24 条：

- `packages/core/test/archive-css-retry-r137.test.ts`（4 条，真实本地 HTTP 服务）：
  1. CSS 首次 500、第二次 200：请求 2 次、写出 `flaky.css`、只留 1 条 `ok` 资源、无「CSS 抓取失败」告警；
  2. CSS 404：只打 1 次请求、如实记 `fail`、告警仍是 `CSS 抓取失败 HTTP 404`；
  3. 连接层失败（`fetch failed`）→ 重试一次成功；
  4. 预算已耗尽（`maxTotalBytes: 0`）：不发请求，直接 `skipped`。
- `packages/core/test/archive-gate-favicon-r137.test.ts`（5 条）：
  1. 只有 favicon 404 → 门禁通过、`assetsFail=1` 保留、warnings 有「源站缺少 favicon」；
  2. favicon 503 → 仍判红；
  3. 页面引用图片 404 → 仍判红；
  4. favicon 404 + 真实资源失败：门禁红且失败数为 1（不重复计数）；
  5. favicon 超时（transient）→ 不适用豁免。
- `packages/web/test/job-budget-r137.test.ts`（15 条）：
  - 路由 9 条：正整数写进任务并回显、数字字符串、5 类非法值（负数/小数/非数字/布尔/超安全整数）逐一 400 且不建任务、`0`/`null`/缺省三态不覆盖配置；
  - 运行器 4 条：任务级覆盖配置、回落到配置、两边都没设时「不产生上限字段」（不是 0）、单侧设置互不影响；
  - 前端 3 条结构守卫：`budgetBytes` 的 MB→字节与「只在有效时附带字段」、提交期间禁用输入、`index.html` 三个新元素存在。
- 同步修正 `packages/web/test/archive-total-bytes-r136.test.ts` 的结构守卫：预算透传从内联三元表达式改为 `resolveArchiveBudgets()` 结果，断言随之改为「请求参数来自预算解析结果」。

真实冒烟（`.test-tmp/r137-smoke.mjs`，未入库）：本地静态站 + 真实 Web 服务 + Chrome，`POST /api/jobs { maxArchiveBytes: 120000 }` → `S4`、`archive.byteBudget.limit=120000`、`usedBytes=50269`、`skippedShots=0`、`skippedResources=0`、`gate.pass=true`；同一站点在门禁校准前 `gate.pass=false`（唯一失败项是 `favicon.ico` 404）。

定向回归：新测试 24 + `http-routes` 7 + `config` 4 + `job-runner` 5 + `archive-total-bytes-r136` 2 + `archive-response-cancel-r135` 3 + `archive-resources` 7 + `budget-summary-r135` 4 + `health-summary` 5 = 61 条通过；`typecheck:all` 通过。全量为 **1174 条 / 116 文件**。

## 四、边界

- 任务级预算只在 **Web** 生效；CLI 仍用 `--max-bytes` / `--max-archive-bytes`，两者语义一致但互不读取。
- 预算字段只接受字节整数；工作台按 MB 输入（`1 MB = 1048576 B`），小于 1 MB 的额度只能在 API 侧传字节。
- favicon 豁免只认 `/favicon.ico` 这一个路径：站点用 `<link rel="icon" href="/logo.png">` 且该文件 404，属于页面显式引用失败，仍然判红（这是正确信号，修站点或补文件即可）。
- CSS 重试只多打一次请求（失败时最多 2 次），慢链路仍可能两次都超时；没有退避上限/熔断，源站持续 5xx 时会多消耗一倍 CSS 请求量。
- `resolveArchiveBudgets` 不做范围校验（校验在路由层）；绕过 HTTP 直接构造 `Job` 的调用方需自行保证是正整数。