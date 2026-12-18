# 第 134 轮：归档资源预算流式早停与 Content-Length 预判

> 轮次：第 134 轮（2026-12-18） · 代码基线：提交 `a7a9c70`（第 133 轮） · 前置：[docs/122](122-第124轮归档资源总字节预算-max-bytes.md)、[docs/131](131-第133轮整站归档总字节预算-max-archive-bytes.md)、[docs/116](116-第117轮架构总览与模块地图.md)

## 一、本轮解决什么问题

第 124 轮 `--max-bytes` 与第 133 轮 `--max-archive-bytes` 已经能限制资源/整站写盘字节，但 `capture/archive-resources.ts` 在判断单个资源是否超预算前，仍然先调用 `res.arrayBuffer()` 把整个响应体读进内存：

1. 预算只剩几 KB 时，遇到几十 MB 的图片/字体/脚本仍会先把整包下载并读入内存，再丢弃并记 `skipped=超过总字节预算`；
2. external CSS 也直接 `res.text()` 整包读取，且原实现在拿到响应头后就 `clearTimeout`，读取 body 期间没有超时保护；
3. `fetchAttempt`/CSS 抓取的 catch 里只要 `isAbortError(e)` 就 `throw abortError()`，本机 15s 超时触发的 `AbortError` 会被误判为「任务被协作取消」，可能中断整次归档，而不是按普通瞬时失败记 `fail` 并重试一次。

对应 `docs/116` 架构后续中「按资源类型独立配额与流式中止」的流式中止部分，本轮先把「单个响应体不超预算读取」落地。

## 二、实现

### 1. `readResponseWithLimit(res, maxBytes?)`（`capture/archive-resources.ts`）

- 新增导出 `LimitedReadResult` 与 `readResponseWithLimit`（供同模块 `fetchAttempt`、external CSS 抓取与单测复用）：
  - **Content-Length 预检**：响应头声明长度可解析且 `declared > maxBytes` 时，不触碰 body，立即返回 `{ ok: false, budgetExceeded: true, declaredBytes }`；
  - **流式累计**：使用 `res.body.getReader()` 逐块读取；累计字节一旦 `> maxBytes`，立即 `await reader.cancel()` 并返回 `{ ok: false, budgetExceeded: true }`；恰好等于预算允许通过；
  - **兼容无 body**：极少数测试 mock 没有 `res.body` 时退回 `res.arrayBuffer()` 并做长度判定；
  - **未设预算**（`maxBytes === undefined`）：完整读取，行为与旧实现一致；
  - 读取/取消的异常转成 `{ ok:false, error }`，`finally` 里 `releaseLock()`。

### 2. 接入资源队列

- `fetchAttempt` 新增 `maxBytes?` 参数：调用 `readResponseWithLimit(res, maxBytes)`；`budgetExceeded` 映射为 `{ ok:false, skipped:true, error:"超过总字节预算" }`。
- `fetchOne` 新增 `maxBytes?`：`skipped` 结果直接返回、不进入重试（预算不足不是瞬时网络故障）；普通 `AbortError`/超时仍按 `isRetryableAssetError` 规则最多重试 1 次。
- 资源 worker 在每次 `fetchOne` 前按当前共享预算计算 `remaining = max(0, maxTotalBytes - totalBytes)` 传入；`r.skipped` 直接记 `assets[] = { status:"skipped", error:"超过总字节预算" }`，不进入写盘流程。并发场景下写盘前仍保留同步预占，其他 worker 已占用额度时第二个资源仍会被后置检查拦下。
- `archive.ts` 传入的 `maxTotalBytes` 仍是 `min(options.maxTotalBytes, floor(budget.remaining()))`（第 133 轮逻辑），所以 `--max-archive-bytes` 也会自动享受流式早停。

### 3. external CSS 抓取同步接入

- CSS 抓取前计算剩余预算 `remaining`；`remaining <= 0` 直接记 `skipped` + 原口径 warning `CSS 跳过（超出总字节预算 N B）：href`，不再发请求。
- 响应体改用 `readResponseWithLimit(res, remaining)`：`budgetExceeded` 同样记 `skipped` + warning，不写盘、不进入 `cssLocalMap`；解码后的 `Buffer.byteLength(text, "utf8")` 后置检查仍保留（处理 UTF-8 替换后文本略增的边界）。
- 超时计时器延后到 `finally` 才清理，覆盖 body 读取阶段。

### 4. 修复超时 AbortError 误当协作取消

- `fetchAttempt` 与 CSS 抓取的 catch 只在外部 `signal?.aborted` 为真时 `throw abortError()`；本机超时/流读取抛出的 `AbortError` 按普通错误返回（`fetchOne` 走可重试分类）。外部取消在读取前后仍会检查 `signal?.aborted` 并立即抛出取消。

## 三、测试

新增 `packages/core/test/archive-stream-abort-r134.test.ts`（4 条）：

1. `readResponseWithLimit`：`Content-Length: 100` 对预算 10 不读 body（`bodyUsed=false`）且返回 `declaredBytes=100`；无长度分块流超预算时 cancel 被调用并返回 `budgetExceeded`；恰好等于预算通过；无预算完整读取；
2. 本地 `serve` 集成：`maxTotalBytes=4`，64KB `big.png` 记 `skipped=超过总字节预算` 且不写盘，4B `small.png` 用剩余预算成功写入，`totalBytes=4`；
3. external CSS 超大：预算 10 时 520B `big.css` 记 `skipped` + warning，`cssDownloaded=0`、`totalBytes=0`、不写盘；
4. mock `fetch`：无 `Content-Length` 的 40B 流在预算 8 下被取消且 `fetch` 只调用 1 次（不重试）；持续抛 `AbortError` 的 `fetch` 记 `fail`（重试 2 次）而不是抛出取消错误。

定向结果：新测试 4 + `archive-resources.test.ts` 7 = 11 条通过；`npm run typecheck:all` 通过。完成后全量为 **1135 条 / 108 文件**。

## 四、边界

- 流式早停按**单次请求开始时的剩余预算**限制响应体；并发 worker 仍可能同时读到小于等于各自 remaining 的字节，最终写盘前共享预占会兜底，因此多 worker 场景下总下载量可能大于剩余预算，但写盘总量仍不会超出预算。
- 未做按资源类型独立配额（如 CSS/图片/字体分项预算）、未做服务端流式写入（仍先缓冲到内存再写盘）。
- 超时错误返回原始错误文本（含 abort/timeout），由 `util/asset-error.ts` 既有规则按瞬时失败重试一次；未新增超时可配置项。