# 第 143 轮：重建路线采集接入 AbortSignal（取消细化）

> 轮次：第 143 轮（2026-12-23） · 代码基线：提交 `9bbcf61`（第 142 轮代码） · 前置：[docs/119](119-第121轮多页发现增强-任务队列取消-挑战页识别.md)（Web 协作取消）、[docs/116](116-第117轮架构总览与模块地图.md) §7 item 3（取消细化）

## 一、这轮在解决什么

第 121 轮给 Web 任务队列加了协作取消：`POST /api/jobs/:id/cancel` 会让运行中任务共享的 `AbortController` 触发，`job-runner.ts` 在 preflight / 归档 / 校验之间检查 `signal`。但当时只接通了**镜像归档路线**（`runArchive` 与 `archive-resources.ts` 的资源队列都收 `signal`）；**重建路线**（Web `mode=rebuild`：`runCapture` → `runBuild` → `verifyJob`）的采集函数压根没有 `signal` 参数：

- `capture()` 内部启动浏览器后要跑多轮 `goto` / 自动滚动 / 稳定性等待 / 双视口截图 / `downloadAssets` 素材下载，期间完全不看取消信号——在 Web 上点「取消任务」后，重建任务会继续采集到自然结束，直到回到 `job-runner` 的下一个检查点才被记为 `CANCELLED`；
- `downloadAssets()` 的每次 fetch 只带 `AbortSignal.timeout(...)`，取消时在途请求（尤其是慢响应）不会被中止，要等各自超时或重试完才返回；
- 取消后 `capture()` 里「打开页面失败」的 catch 分支还可能把 `AbortError` 当作导航失败抛出普通错误，而不是取消。

本轮把 `signal` 贯穿重建路线的采集段：**`CaptureRequest.signal` → `runCapture` → `capture()` 关键边界检查 + `downloadAssets()` 用 `AbortSignal.any` 合并取消与单次超时 → Web `job-runner` 重建分支传入共享 `signal`**。归档路线的取消语义不变。

## 二、实现

### 1. `packages/core/src/capture/capture.ts`（362 → 400 行）

- `CaptureOptions` 新增可选 `signal?: AbortSignal`；
- 从 `../util/abort` 导入 `throwIfAborted`；函数开头在 `checkCaptureUrl` 之后、校验 `jobId` 与 `await mkdir(shotsDir…)` **之前**执行第一次 `throwIfAborted(signal)`——已取消的调用不会创建任务目录；
- 共 23 处 `throwIfAborted(signal)`，覆盖采集全链路的边界：
  - `launchBrowser` 之后、`goto` 每次尝试**之前**、重试等待 `sleep` 之后、导航失败的 `catch` 内（取消后不再重试，也不会误报「打开页面失败」）；
  - `goto` 完成后的 300ms 等待之后、`document.fonts.ready` 之前；
  - `autoScrollFully` 之后、settle / freeze 之后；
  - `extract`（页面内容提取）前后、主视口（1440）截图之前、`setViewportSize`（375）之后与移动端截图之前、移动端 `extract` 之后；
  - 首次 `downloadAssets(...)` 之前与之后、移动端补下（`downloadAssets`）之前与之后、写 `capture-mobile.json` 之前、写 `capture.json` 之前；
- 两处 `downloadAssets(...)` 调用以条件展开 `...(signal ? { signal } : {})` 透传 `signal`（不传时不改变调用签名）。

### 2. `packages/core/src/capture/assets.ts`（180 → 199 行）

- `DownloadOptions` 新增可选 `signal?: AbortSignal`；从 `../util/abort` 导入 `abortError` 与 `throwIfAborted`；
- **外部取消与单次超时合并**：每次 fetch 的 signal 改为 `opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout`（`timeout` 仍是 `AbortSignal.timeout(timeoutFor(...))`）——任一方触发都会中止在途请求；
- **取消不重试、不记 fail**：
  - worker 循环起始、重试循环每次起始与 800ms 重试等待之后、重试循环结束后、`arrayBuffer()` 读完响应体之后、外层 per-task `catch` 首行、`Promise.all` 之后——共 6 处 `throwIfAborted(opts.signal)`；
  - fetch 内层 `catch` 与 per-task 外层 `catch` 均先判 `if (opts.signal?.aborted) throw abortError();`——外部取消抛 `AbortError`（`name === "AbortError"`，默认消息「任务已取消」），不会进入瞬时重试，也不会把该任务记成 `status=fail` 写进结果；
  - **只有外部 `signal` 取消才算取消**：本机单次超时（`timeout` 命中而外部未取消）仍按第 134 轮口径走普通瞬时失败——重试一次后返回 `status=fail`。

### 3. 管线与 Web 透传（`pipeline/index.ts` 241 → 245 行、`job-runner.ts` 355 → 357 行）

- `pipeline/index.ts`：`CaptureRequest` 新增 `signal?: AbortSignal`；`runCapture` 构造 `capture()` 选项时加 `...(req.signal === undefined ? {} : { signal: req.signal })`（与同文件 `ArchiveRequest.signal` 的写法一致）；
- `web/src/job-runner.ts`：重建分支 `runCapture({ ... })` 新增 `signal,`（与归档分支 `runArchive({ ..., signal })` 一致），并加注释「第 143 轮：重建路线采集接入协作取消」。`runPipeline` 顶部 `const signal = abort.signal;` 不变，取消后仍由 job-runner 的 `isAbortError(err) || signal.aborted` 记为 `FAILED / CANCELLED`。

## 三、测试

新增 `packages/core/test/capture-abort-r143.test.ts` **12 条**：

- **A 组 `downloadAssets` 协作取消 5 条**：① 已取消 signal 不发起任何 fetch、直接以 `AbortError` 拒绝；② 在途 fetch（等响应头阶段）被取消：< 3s 内以 `AbortError` 拒绝、请求数 = 1（不重试）、不写文件；③ 响应体读取阶段被取消：`arrayBuffer()` 立刻中断并以 `AbortError` 拒绝；④ 单次超时（`timeoutMs=120`）仍按瞬时失败重试一次并返回 `status=fail`（请求数 = 2，不被误判成取消）；⑤ 不传 signal 时正常下载成功（`status=ok`、字节数正确）；
- **B 组 `capture` / `runCapture` 3 条**：⑥ `capture()` 传已取消 signal：在启动浏览器与建目录之前以 `AbortError` 拒绝且不建目录；⑦ `runCapture()` 把 `signal` 透传到 `capture()`（已取消同样不建目录）；⑧ **真实浏览器端到端**：本地 HTTP 站点按 `sec-fetch-dest` 区分——浏览器取 `/slow.png` 返回小 SVG，`downloadAssets` 发起的请求被服务端挂起 → 触发 `abort()` → `capture()` 在 8s 内以 `AbortError` 结束，`shots/1440.png` 已写出，`capture.json` 不存在；
- **C 组信号透传结构守卫 4 条**：`capture.ts`（`signal?: AbortSignal`、`throwIfAborted(signal);` ≥ 20 处、两处 `...(signal ? { signal } : {})`、首次取消检查早于 `await mkdir(shotsDir`）；`assets.ts`（`AbortSignal.any([timeout, opts.signal])`、两处 `if (opts.signal?.aborted) throw abortError();`、`throwIfAborted(opts.signal);` ≥ 6 处）；`pipeline/index.ts`（`CaptureRequest` 含 `signal` 且 `runCapture` 条件展开透传）；`web/src/job-runner.ts`（`runCapture` 与 `runArchive` 两个分支都含 `signal,`）。

新增 `packages/web/test/capture-abort-r143.test.ts` **1 条**（真实服务集成）：`mkdtemp` 临时任务根 + 本地慢素材站点（同上 `sec-fetch-dest` 分流）+ 环境变量 `KAGE_JOBS_ROOT` / `KAGE_TRIAL_ALLOW_LOOPBACK=1` / `KAGE_WEB_MAX_CONCURRENCY=2`（保存并在 `afterAll` 还原）+ `createWebServer` + `startTestListener`；`POST /api/jobs { url, mode: "rebuild" }` 返回 201 → 等素材请求挂起 → `POST /api/jobs/:id/cancel` 返回 200 → 等任务进入 `FAILED`，断言 `failure.code === "CANCELLED"`、`message === "已取消"`、从取消到终态耗时 < 8000ms、`root/<jobId>/capture.json` 不存在。

定向回归：`job-runner.test.ts` 5、`jobs-queue-r121.test.ts` 1、`core-public-api.test.ts` 3、`gate-independence.test.ts` 9、`settle-single-source.test.ts` 7、`job-type-quota-r142.test.ts` 31 —— 6 文件 56 条全部通过；新测试 2 文件 13 条通过；`typecheck:all` 通过。

全量单测：**1266 条 / 123 文件** 全部通过；`npm run check-docs` **18/18**。

文档同步：新增本文（`docs/141`，编号文档 140→141 篇；源文件仍 85 个）；同步 README、docs/README、CHANGELOG、docs/22、docs/115、docs/116 及 `docs/en/` 的 README、usage、architecture、development、limitations、web-workbench、real-site-test、release-history。

## 四、边界

- **单次长调用内不会瞬间中断**：`page.goto`、自动滚动、稳定性等待、`page.screenshot`、`page.setViewportSize` 等浏览器操作本身不接收 `signal`，取消只在相邻检查点生效——最坏情况要等当前那一步（含 15s 级导航超时）结束；本轮真正可即时中止的是「素材下载在途 fetch」（`AbortSignal.any`）。
- **重建路线后续阶段仍是检查点级取消**：`runBuild` 与 `verifyJob`（含 `verifyJob` 无 `signal` 参数）不改，取消发生在 `capture()` 返回之后时，由 `job-runner` 在下一次 `throwIfAborted(signal)` 拦截；取消后已写出的 `shots/` 等半成品目录不清理（与第 121 轮口径一致）。
- **不记 fail 是「外部取消」专属**：`downloadAssets` 里本机单次超时的 `AbortError`（`AbortSignal.timeout`）仍按第 134 轮口径重试一次并记 `status=fail`；只有外部 `signal.aborted` 为真时抛取消错误、不重试、不写失败资产。
- **只影响带 `signal` 的调用方**：CLI `kage capture` 不传 `signal`，行为完全不变（结构守卫里「不传 signal 正常下载成功」即回归）。
- **不改 API / CLI / 产物契约**：无新增环境变量、无新增请求参数、不改 `capture.json` / `archive.meta.json` 字段；Web 取消任务的外部表现不变（`FAILED / failure.code="CANCELLED"`、`message="已取消"`），只是重建路线响应更快。
- **不处理重试等待期之外的定时器**：`downloadAssets` 的 800ms 重试等待 `sleep` 不可被提前唤醒，取消最迟在该等待结束后生效（≤ 800ms）。