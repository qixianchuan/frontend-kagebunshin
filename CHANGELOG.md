# CHANGELOG

### 2026-12-26 · 三站回放与资源识别（基线 34d5acd）

- 采集与重写共享资源关系词表，导航、预连接和 DNS 提示不作为素材下载。修复 href 在 rel 前时漏改写。
- 冻结脚本读取独立 type 属性，不把 URL 参数、data-type 或其他属性值当成类型。保留 JSON-LD。
- 回归：rewrite.test.ts、mirror-r120.test.ts；Vue 的空 CSS 仍按失败处理。

### 2026-12-26 · 清单与恢复一致性（基线 e05fea0）

- CR-16～18：共享唯一页数、重复项、额外视口声明校验；按页面和宽度检查历史报告及截图，移动截图缺失不抹掉独立主视口通过记录。
- 恢复保留资源 URL 与失败原因，自动站点图标 404 和普通图片 404 按实时规则区分。新增清单异常、截图丢失、报告错位及兼容测试。
- 本机回环单次采样：10 页、1000 张 1×1 PNG、每页 500 个文本块、仅主视口，归档 67.07 秒，图片逐字节一致，Node 进程采样峰值 166.3 MiB（不含浏览器）。
- 下载专项：1200 条输入去重为 1024 项，单项 128 KiB、服务端延迟 8 ms、并发峰值 5；128 MiB 写入约 35.48 MiB/s；16 MiB 限额时 129 次请求、128 份落盘，跳过 896 项。不是公网性能承诺。

### 2026-12-26 · 多页镜像校验（基线 6f9cfc8）

- CR-15：校验计划与浏览器执行分离。已声明截图的子页缺少 HTML、截图缺失或无法解码时，保留失败明细，不再误通过。
- 恢复时按路径核对历史报告和子页文件，改用异步文件状态检查；结果页列出未完成校验的路径。旧清单未声明子页截图仍兼容。
- 回归：mirror-r120 双页对照、archive-artifact-contract 恢复、frontend-result-split-r140 结果切换。

### 2026-12-26 · 镜像采集、校验与工作台（基线 bd353af）

- CR-08～12：外部 CSS 共享资源上限、按 URL 去重；写盘后再发布依赖；保护二进制资源；重写和产物写出阶段响应取消。
- 已声明的子视口截图缺失时校验失败；新增可选 primaryPass，恢复时保留主视口独立结论。工作台区分入口画面与视口通过数。
- 回归：archive-integrity、mirror-r120、mirror-summary、frontend-result-split-r140。

### 2026-12-26 · 采集引擎评审记录（仅文档，基线 13350b2）

- P2，未修复：外部 CSS 未计入镜像资源总数上限。复现条件与验收规则见[已知限制清单](docs/22-已知限制清单.md)。不改变运行行为及测试基线。

### 2026-12-26 · Web 生命周期专项复核（基线 0388cf5）

- CR-01：重建任务恢复保留完整性结论和失败原因；拒绝损坏的结论，兼容无此字段的历史报告。
- CR-02/05：取消请求异常时恢复操作入口；报告读取后复查取消信号，避免错误发布完成状态。
- CR-03/04：重试复用任务覆盖参数，采集失败回填表单，镜像参数提交前校验。
- CR-06/07：正常出队刷新等待位置；创建任务拒绝非法请求体及非字符串地址，返回 400。

> 提交 ↔ 文档轮次 ↔ 口径变更。**口径变更记录是这份文件最有价值的部分**——
> 它回答"为什么文档里这个数字/说法变了"，避免后来人把旧值当错误修回去。

---

## 第 144 轮：CLI 资源上限旗标 `--max-assets`

- 背景：归档的资源限制有三条入口，但「总资源上限」这一档只有库层（`ArchiveOptions.assetLimit`，默认 400）与 Web（`KAGE_ARCHIVE_ASSET_LIMIT`、第 139 轮任务级 `assetLimit`）有，CLI `archive` 一直没有旗标——图片几百张的大站想把名额从 400 收紧到 100（省带宽、缩短归档）只能改代码或绕到 Web 跑；第 141 轮补的是「按类型」配额，总量这一维仍是洞。
- 源码（解析）：`core/src/cli.ts`（1094→1119 行）新增 `parseAssetLimit(value)`：`undefined` → 不覆盖默认值；裸开关缺值/空白、`0`/`5001`/`-1`/`1.5`/`abc` 一律报错并带区间与原值；合法值限定 1~5000 的整数（与 Web 任务级 `assetLimit` 同区间，避免三条入口两套边界）。`archive` 命令里的解析位置在 `await preflight(url, 15_000)` **之前**（与 `--pages`/`--max-bytes`/`--max-type-assets` 同一段「先校验后触网」），并以 `...(maxAssetsArg === undefined ? {} : { assetLimit: maxAssetsArg })` 透传给 `archive()`；`--help` 新增 `--max-assets <n>` 一行。
- 源码（旗标登记与 `=` 写法）：`core/src/util/args.ts`（131 行）把 `max-assets` 同时登记进 `VALUE_FLAGS`（能取值，不会把数字当位置参数）与 `KNOWN_FLAGS`（不被第 65 轮「未知旗标必须 FATAL」误拦，并保留 did-you-mean 建议）；顺带修掉既有缺口——第 65 轮只让 `findUnknownFlags` 认 `--flag=value`，`parseArgs` 一直不拆 `=`，于是 `--max-assets=300` 会被存成没人读的 `"max-assets=300"` 键、命令静默跑回默认 400 且不报错；本轮让 `parseArgs` 把 `--flag=value` 与 `--flag value` 等价处理（布尔/有值/未知开关一致），`--max-assets=abc` 因此也会快速失败。
- 语义：库层未改（`options.assetLimit ?? 400` 仍是唯一默认值来源）；超限资源仍记 `skipped` / `超过资源上限`、不写盘、不占字节预算，门禁失败原因仍是「超过资源上限被跳过：N 个，副本不完整」；与第 141 轮类型配额的关系不变（总上限先判，被类型配额拒绝的不占总名额）。
- 测试：新增 `packages/core/test/cli-max-assets-r144.test.ts` 5 条（非法值 6 例真实 CLI 子进程快速失败 + 不触网 + 不留目录；缺值与 `--max-assets=abc` 内联写法报错；`--help` 含旗标与区间；`args.ts` 登记与 `parseArgs` 取值/`=` 等价；`cli.ts` 解析先于 `preflight()` 且透传 `assetLimit` 的结构守卫；本地站 + 真实浏览器 `assetLimit=2` → 2 ok / 4 skipped=超过资源上限 / 跳过项不落盘 / 门禁判「副本不完整」）。定向：新 5 条 + `args`/`review-r131`/`gate-independence` 28 条全过；`typecheck:all` 绿；全量 **1293 条 / 126 文件**（1286 通过 + 4 跳过 + 3 条环境相关失败：`trial-r84` 缺 `.gitignore` 的本地 `jobs/` 固件、`transpile` R82 子像素断言随 Chrome 版本差异、`http.test.ts` 并发跑偶发 `ECONNRESET` 单跑通过）；`check-docs` **17/18**（第 5 项要求全量全绿才能解析单测数，其余 17 项 PASS，实际 1293 与文档口径一致）。
- 文档：新增 `docs/142-第144轮CLI资源上限-max-assets.md`（编号文档 141→142 篇，源文件仍 85 个：本轮无新增源码文件）；同步 README/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 的 README/usage/cli-reference/architecture/limitations/release-history；顺手修复 docs/115 第 143 轮条目里被吞掉的换行（`` `n- 第 142 轮``）与 docs/en/release-history 的两处控制字符（`	hrowIfAborted` / `unCapture`）。
## 第 143 轮：重建路线采集接入 AbortSignal（取消细化）

- 背景：第 121 轮的 Web 协作取消（`POST /api/jobs/:id/cancel` → 共享 `AbortController`）只接通了镜像归档路线；重建路线（Web `mode=rebuild`：`runCapture` → `runBuild` → `verifyJob`）的采集函数 `capture()` 没有 `signal` 参数，`downloadAssets()` 的 fetch 只带单次超时 `AbortSignal.timeout`——取消后重建任务仍会跑完整轮采集直到下一个检查点，在途素材请求也不会中止。本轮把 `signal` 贯穿重建路线的采集段（docs/116 §7 item 3 取消细化的收尾）。
- 源码（采集编排）：`core/src/capture/capture.ts`（362→400 行）新增 `CaptureOptions.signal?: AbortSignal`，导入 `throwIfAborted`，在 `checkCaptureUrl` 之后、校验 `jobId`/`mkdir(shotsDir)` 之前做首次取消检查（已取消不建目录），全函数共 23 处 `throwIfAborted(signal)`：`launchBrowser` 后、`goto` 每次尝试前/重试 `sleep` 后/失败 `catch` 内（取消后不重试不误报导航失败）、goto 后 300ms 后、fonts 前、`autoScrollFully` 后、settle/freeze 后、extract 前后、1440 截图前、`setViewportSize` 后、375 截图前、移动端 extract 后、两处 `downloadAssets` 前后、写 `capture-mobile.json` 前、写 `capture.json` 前；两处 `downloadAssets(...)` 以 `...(signal ? { signal } : {})` 透传。
- 源码（素材下载）：`core/src/capture/assets.ts`（180→199 行）新增 `DownloadOptions.signal?: AbortSignal`；每次 fetch 的 `signal` 改为 `opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout`（外部取消与单次超时任一触发即中止在途请求）；重试循环内层 `catch` 与 per-task 外层 `catch` 首行均判 `if (opts.signal?.aborted) throw abortError();`——外部取消抛 `AbortError`、不重试、不记 `status=fail`；本机单次超时（外部未取消）仍按第 134 轮口径重试一次记失败；worker 循环/重试前后/`arrayBuffer()` 后/`Promise.all` 后共 6 处 `throwIfAborted(opts.signal)`。
- 源码（透传）：`core/src/pipeline/index.ts`（241→245 行）`CaptureRequest.signal?: AbortSignal`，`runCapture` 以 `...(req.signal === undefined ? {} : { signal: req.signal })` 传给 `capture()`；`web/src/job-runner.ts`（355→357 行）重建分支 `runCapture({...})` 新增 `signal,`（与归档分支 `runArchive` 一致），取消仍由 `isAbortError(err) || signal.aborted` 记为 `FAILED/CANCELLED`。
- 测试：新增 `packages/core/test/capture-abort-r143.test.ts` 12 条（`downloadAssets` 5：已取消不 fetch、等响应头阶段取消 <3s 且不重试不写文件、读响应体阶段取消、单次超时仍重试一次返回 fail、无 signal 正常下载；`capture`/`runCapture` 3：已取消不建目录、`runCapture` 透传、真实 Chrome 端到端——本地站按 `sec-fetch-dest` 分流让素材请求挂起→abort→`capture()` <8s 以 AbortError 结束且无 `capture.json`；结构守卫 4：capture.ts 23 处检查/首次早于建目录、assets.ts `AbortSignal.any` 与两处 `throw abortError()`、pipeline 透传、job-runner 重建分支传 signal）+ `packages/web/test/capture-abort-r143.test.ts` 1 条（真实服务集成：`POST /api/jobs {mode:"rebuild"}` → 素材请求挂起 → `POST /api/jobs/:id/cancel` → `FAILED/CANCELLED`、`message="已取消"`、<8000ms、无 `capture.json`）。定向回归 6 文件 56 条全过；`typecheck:all` 绿；全量 **1266 条 / 123 文件**；`check-docs` 18/18。
- 文档：新增 `docs/141-第143轮重建路线采集接入AbortSignal.md`（编号文档 140→141 篇，源文件仍 85 个）；同步 README/docs/README/CHANGELOG/docs/22/docs/115/docs/116 及 `docs/en/` 的 README/usage/architecture/development/limitations/web-workbench/real-site-test/release-history；顺手修复 README 第 207 行 2 个孤立 CR 字符与 docs/README「或略」错字。
## 第 142 轮：Web 任务级按类型资源配额（maxAssetsByType）

- 背景：第 141 轮在 core 与 CLI 落地了按类型资源配额（`ArchiveOptions.maxAssetsByType` / `--max-type-assets image=20,font=4`），但 Web 工作台只有总数 `assetLimit` 与两档字节预算——「只下前 20 张图，字体照常」在 Web 上做不到。本轮把 `maxAssetsByType` 接通 Web：API 校验 → 任务状态 → 运行器 → 工作台高级选项 → 结果屏回显。
- 源码（API）：`web/src/http-routes.ts`（332→372 行）新增 `parseTypeQuotaField(raw)`：`POST /api/jobs` 接受 `maxAssetsByType` 对象，键必须是 `RESOURCE_TYPES`（image/font/style/script/media/other），值 1~5000 整数或数字字符串；`{}`/null/缺省不启用；未知类型（含 `__proto__`）、数组/字符串/数字、0/负数/小数/超 5000/布尔/null/空串 400 `maxAssetsByType …`；校验与第 137/139 轮参数同处、先于 URL 准入与建任务；合法值只含白名单键，写进任务并在 201 回显。
- 源码（状态/运行器）：`web/src/job-state.ts`（242→248 行）`JobState.maxAssetsByType?: Partial<Record<ResourceType, number>>`（`ResourceType` 从 `@kage/core` 导入）；`web/src/job-runner.ts`（326→355 行）新增 `resolveArchiveTypeQuotas(job)`（无服务端默认值；未设/空对象/仅 undefined → `{}`；按 `RESOURCE_TYPES` 固定顺序重建新对象），`runPipeline` 以条件展开 `...(typeQuotas.maxAssetsByType === undefined ? {} : { maxAssetsByType: typeQuotas.maxAssetsByType })` 传给 `runArchive`。
- 源码（前端）：`public/index.html`（347→361 行）高级选项 `.adv-grid` 里新增整行 `.adv-quota` / `.quota-grid` 的 6 个 `type=number` 输入（`quota-image`/`quota-font`/`quota-style`/`quota-script`/`quota-media`/`quota-other`，`min=0 max=5000`，placeholder 不限）；`public/style.css`（1467→1486 行）新增 `.adv-quota` / `.quota-grid` 样式；`public/app.js`（539→566 行）新增 `TYPE_QUOTA_FIELDS`、`typeQuotas()`（复用 `limitInt("quota-" + t, 5000)`，全空返回 undefined 不发字段）、`submitJob` 按需附带 `payload.maxAssetsByType`、`setSubmitting` 禁用 6 个输入；`public/result.js`（342→352 行）`renderArchiveSummary` 在任务带 `maxAssetsByType` 时回显「类型配额：图片 20 · 字体 4」（未设/空对象不显示）。
- 测试：新增 `packages/web/test/job-type-quota-r142.test.ts` 31 条（路由校验与回显 21、`resolveArchiveTypeQuotas` 4、前端结构守卫 4、结果屏 VM 假 DOM 2）；定向 10 个 web 文件 106 条 + `ui.test.ts` 真实 Chrome 18 条全过；`typecheck:all` 绿；全量 **1253 条 / 121 文件**；`check-docs` 18/18。
- 文档：新增 `docs/140-第142轮Web任务级按类型资源配额-maxAssetsByType.md`（编号文档 139→140 篇，源文件仍 85 个）；同步 README/docs/README/CHANGELOG/docs/22/docs/115/docs/116 及 `docs/en/` 的 README/usage/cli-reference/architecture/development/limitations/web-workbench/real-site-test/release-history。
## 第 141 轮：按资源类型独立配额（maxAssetsByType / --max-type-assets）

- 背景：镜像归档的资源限制只有「总数」（`assetLimit`）与「字节」（`--max-bytes` / `--max-archive-bytes`），都不区分资源类型：图片几百张的站会把总名额吃光，想「只砍图片」做不到。
- 源码（类型归一）：新增 `core/src/util/resource-type.ts`（109 行）：`RESOURCE_TYPES`（image/font/style/script/media/other）、`classifyResourceType(kind, url)`（URL 扩展名优先——`css-ref`/`js-dep`/`style-or-font` 这类来源 kind 不携带真实类型；认不出再按 kind 兜底，`js-dep`→script，其余→other）、`normalizeMaxAssetsByType`（undefined/null/空对象→undefined；未知类型/非 ≥1 整数/非对象抛错）、`countTypeQuotaSkipped` / `formatTypeQuotaLimits`；`core/src/index.ts`（79→85 行）公共导出。
- 源码（配额执行）：`core/src/capture/archive-resources.ts`（665→701 行）新增 `ArchiveResourceInput.maxAssetsByType`；worker 在 `processed >= assetLimit` 之后、字节预算检查之前判类型配额，超出记 `skipped`/`超过类型配额（type）` 且不执行 `processed++`（不占总上限名额）；通过后 `processed++` 与类型计数 +1（尝试下载即计数，与 assetLimit 同口径）；external CSS 计入 style 配额（超出 `warnings` 记 `CSS 跳过（超过类型配额（style））：<href>`，不写盘不进 `cssLocalMap`）。
- 源码（校验/透传/摘要）：`capture/archive.ts`（1139→1152 行）`ArchiveOptions.maxAssetsByType` + 校验先于 mkdir；`pipeline/index.ts`（237→241 行）`ArchiveRequest.maxAssetsByType`；`cli.ts`（1033→1094 行）`parseTypeAssets` 解析 `--max-type-assets image=20,font=4`（未知类型/重复类型/非 ≥1 整数/空列表/缺值报错，预检前校验），归档摘要打印 `类型配额 image=1：跳过 3 个（image 3）`；`util/args.ts` 登记旗标；`artifacts/summary.ts`（163→174 行）门禁 skipped 拆分「超过资源上限被跳过：X 个」与「超过类型配额被跳过：Y 个」两段。
- 测试：新增 `packages/core/test/archive-type-quota-r141.test.ts` 17 条（类型归一 3、normalize/摘要工具 3、worker/CSS 配额 6、门禁 2、库层与 CLI 参数校验 2、本地站+真实浏览器集成 1）；定向：新 17 + 既有 10 个 core 文件 46 + 3 个预算文件 9 + 4 个 web 文件 41 全过；`typecheck:all` 绿；全量 **1222 条 / 120 文件**；`check-docs` 18/18。
- 文档：新增 `docs/139-第141轮按资源类型独立配额-max-type-assets.md`（编号文档 138→139 篇，源文件 84→85 个：新增 `util/resource-type.ts`）；同步 README/docs/README/CHANGELOG/docs/115/docs/116 及 `docs/en/` 的 README/usage/cli-reference/architecture/development/limitations/real-site-test/release-history。
## 第 140 轮：前端按屏拆分——结果屏 / 交付屏独立 `result.js`

- 背景：第 128 轮拆出对比面板后，`public/app.js` 又长回 848 行（第 135 轮归档预算卡片、第 137/139 轮高级选项）；S4 结果屏/交付屏渲染与截图对照（review）、页内静态检查也挤在同一个闭包里，改一个小功能要在一千行级的单文件里来回翻。
- 源码（新文件）：`web/public/result.js`（新增 342 行，原生 JS IIFE、`"use strict"`、无构建）承接 S4 结果屏/交付屏渲染：`PAGE_CHECK_KEYS`、`fmtBytes`、`gradeClass`、`renderScore`、`renderGate`、`renderArchiveSummary`（含第 135 轮「归档预算」「预算跳过」卡片）、`renderArtifacts`、review 块（`wipe`/`wipeRange`/`viewButtons`/`shots`/`viewHints`/`chosenView`/`updateReview`/`checkNumbers`/`showPageChecks`/`setupReview` + 监听）与自带 `$`/`el` 辅助；只暴露 `window.KageResult = { render: renderResult }`：`renderResult(job)` 设 `currentJob`（模块内变量，替代原 `state.current` 防串任务判断）、`#result-title`（「镜像影分身」/「分身评分」）、非镜像调 `renderScore(job)`、总调 `renderArtifacts(job)`；所有服务端文本仍走 `textContent`。
- 源码（减重）：`web/public/app.js`（848→539 行）删除已迁移区块，原 S4 内联 4 行改为 `if (job.status === "S4" && window.KageResult) window.KageResult.render(job);`（`result.js` 未加载时静默跳过，与 `KageCompare` 同策略）；`web/public/index.html`（345→347 行）脚本顺序 `compare.js → result.js → app.js`；`style.css` 1467 行不变；纯搬迁，行为/DOM/样式不变。
- 测试：新增 `packages/web/test/frontend-result-split-r140.test.ts` 4 条（结构守卫 1：脚本顺序、app.js 不再定义 10 个已迁移函数、S4 调用 `window.KageResult.render(job)`、`{ render: renderResult }` 导出、无 `state.current` 比较、无 `innerHTML`、两文件 `node --check`；`node:vm` 假 DOM 渲染 3：镜像任务的预算卡片/产物链接/交付文案/标题与门禁，重建任务门禁未通过徽章/失败原因/静态检查读取报告 6 条/截图加载态，重建任务产物为空的占位与入口收起）；`packages/web/test/budget-summary-r135.test.ts` 改读 `result.js` 并断言 `app.js` 不再内联预算卡片。定向 `frontend-result-split-r140` 4 + `budget-summary-r135` 1 + `frontend-compare-split` 2 + `ui.test.ts` 18（真实 Chrome）= 25 条通过；`typecheck:all` 绿；全量 **1205 条 / 119 文件**（首轮全量 1204 通过 + 1 条 `serve.test.ts`「bad port」偶发失败，单跑 7/7 通过，属随机端口撞 Node fetch 屏蔽端口的既有 flake，与本轮前端改动无关）；`check-docs` 18/18。
- 文档：新增 `docs/138-第140轮前端按屏拆分-结果屏独立result.js.md`（编号文档 137→138 篇，源文件 84 个不变）；同步 README/docs/README/CHANGELOG/docs/115/docs/116 及 `docs/en/` 的 README/architecture/development/limitations/web-workbench/real-site-test/release-history。
## 第 139 轮：Web 任务级采集上限（maxPages / assetLimit）

- 背景：第 137 轮把两档字节预算做成了任务级参数，但「抓几页」「最多下多少资源」仍只能改环境变量 `KAGE_ARCHIVE_MAX_PAGES`（默认 6，1~50）/ `KAGE_ARCHIVE_ASSET_LIMIT`（默认 800，1~5000）并重启服务；CLI 早有 `--pages N`，Web 上临时只抓 1 页或给资源多的站收紧上限都做不到。
- 源码（路由）：`web/src/http-routes.ts`（296→332 行）新增 `parseLimitField(raw, name, max)`（整数或数字字符串；`0`/`null`/缺省 = 不覆盖；`1..max` 通过；负数/小数/非数字/布尔/空串/越界 400），`POST /api/jobs` 新增可选 `maxPages`（max=50）与 `assetLimit`（max=5000），与两档预算一起在建任务之前校验，201 响应按需回显。
- 源码（状态与运行器）：`web/src/job-state.ts`（235→242 行）`JobState` 新增可选 `maxPages` / `assetLimit`（随 snapshot 透传）；`web/src/job-runner.ts`（308→326 行）新增导出 `resolveArchiveLimits(job, cfg)`（`job.maxPages ?? cfg.archiveMaxPages`、`job.assetLimit ?? cfg.archiveAssetLimit`），`runPipeline` 用它算出的 `limits.maxPages` / `limits.assetLimit` 传给 `runArchive`，不再直接读 `cfg.archiveMaxPages` / `cfg.archiveAssetLimit`。
- 源码（工作台）：`web/public/index.html`（334→345 行）`details#adv-box` 的 summary 改为「高级选项（预算与上限，可选）」，新增 `#limit-pages`（最多页数，min=0 max=50）与 `#limit-assets`（资源上限，min=0 max=5000）；`web/public/app.js`（829→848 行）新增 `limitInt(id, max)`（空/0/非法/越界 → undefined，不发字段），`submitJob` 按需附带 `maxPages` / `assetLimit`，`setSubmitting()` 提交期间禁用两个输入。
- 测试：新增 `packages/web/test/job-limits-r139.test.ts` 19 条（路由 12：正整数回显、数字字符串与边界 1/50/1/5000、`it.each` 9 类非法值 400 不建任务、0/null/缺省三态；运行器 4：覆盖/回落/单侧回落/结构守卫；前端 3：`limitInt` 与 payload 只在有效时附带、提交中禁用、index.html 两个输入含 max 属性）。定向 52 条通过（6 文件）；`typecheck:all` 绿；全量 **1201 条 / 118 文件**；`check-docs` 18/18。
- 文档：新增 `docs/137-第139轮Web任务级采集上限-maxPages与assetLimit.md`（编号文档 136→137 篇，源文件 84 个不变）；同步 README/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 的 README/architecture/development/limitations/real-site-test/release-history。
## 第 138 轮：并发在途读取预算账本（收尾 R134-4）

- 背景：第 136 轮评审把 R134-4 记为「可接受、写进文档」的边界 —— 第 134 轮起每个资源 worker 都拿自己开始时的 `remaining` 当单次读取上限，5 个并发 worker 各自能读到 ≤ remaining，合计可以超过剩余预算（写盘前同步预占兜底、结果不超写，但白下载、白占内存）。本轮把「正在读、还没写盘」的字节记进共享账本，任一时刻 `已提交 + 在途 ≤ 预算`。
- 源码（账本）：`core/src/util/bytes.ts`（76→127 行）新增 `InFlightLedger` 接口与 `createInFlightLedger(committed, limit)`：`available()` = `max(0, limit - committed() - inFlight)`、`tryAcquire(n)` 超限返回 false 且不记账、`release(n)` 归还（夹 0）；`committed` 由调用方计数器提供，不复制状态；`limit` 允许 0（整站预算耗尽时传下来的「剩余额度 0」，此时任何预占都被拒），负数/NaN 抛错。
- 源码（读取）：`core/src/capture/archive-resources.ts`（622→665 行）`readResponseWithLimit(res, maxBytes?, ledger?)` 新增可选共享账本：Content-Length 预判看 `ledger.available()`（命中仍 cancel 响应体）；逐块 `tryAcquire`，失败先同步 `releaseAcquired()` 再 `await reader.cancel()`（若等 finally 归还，await cancel 期间别的 worker 会被这笔已失败的在途连带拒绝 —— 实测 CSS 预算用例两个 10KB 文件会双双 skipped）；成功/失败/catch 三路径都在 finally 归还并 `releaseLock`。
- 源码（worker）：`downloadArchiveResources` 在 CSS 之后创建 `readLedger = createInFlightLedger(() => totalBytes, maxTotalBytes)`（committed 直接读总计数，含已写盘 CSS），worker 不再算 `remaining` 快照，`fetchOne(..., undefined, readLedger)`；写盘前的同步检查不变，继续兜底「读完才被挤掉」；external CSS 仍串行用数值 remaining，不经过账本。
- 测试：新增 `packages/core/test/archive-inflight-budget-r138.test.ts` 8 条（账本纯逻辑；Content-Length 预判看 available 并 cancel；A 在途 60/100 时 B 100 字节流只拿到 4 块即 cancel 且归还；手工流集成 A 在途 40 时 B 的 70 字节块被取消记 skipped；5×100KB 大文件/50KB 预算全部 skipped 且总拉取 < 280KB；CSS 字节计入 committed 时两个 10KB 只能成一个；失败重试不泄漏在途额度；Content-Length 恰好等于可用额度可落盘）。基准（`.test-tmp/dbg-r138b.ts`，未入库）：5 个 100KB 文件、8KB 分块、预算 50KB，旧实现总拉取 280KB → 本轮 184KB（6 次一致）。定向 40 条通过；`typecheck:all` 绿；全量 **1182 条 / 117 文件**；`check-docs` 18/18。
- 文档：新增 `docs/136-第138轮并发在途读取预算账本.md`（编号文档 135→136 篇，源文件 84 个不变）；同步 README/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 的 README/limitations/architecture/development/release-history/real-site-test。
## 第 137 轮：任务级预算参数 + CSS 瞬时重试 + favicon 门禁校准

- 背景：第 136 轮把整站预算接到了环境变量，但工作台每条任务只能用同一部署级额度；CSS 抓取自第 134 轮起计时覆盖「响应头 + 响应体」却没有瞬时重试（R134-3 遗留）；本轮 Web 冒烟还发现一个更普遍的问题 —— 没有 favicon 的站点（浏览器自动请求 `/favicon.ico` 得到 404）会让整站判成「完整性未通过」。
- 源码（任务级预算）：`web/src/http-routes.ts`（259→296 行）`POST /api/jobs` 新增可选 `maxArchiveBytes` / `maxTotalBytes`，`parseBudgetField` 只接受整数或数字字符串（`0..MAX_SAFE_INTEGER`），负数/小数/非数字/布尔/超范围一律 400 且先校验后建任务；`0`/`null`/缺省 = 不覆盖服务端配置（任务对象不留字段），响应回显已生效额度。`web/src/job-runner.ts`（288→308 行）新增导出 `resolveArchiveBudgets(job, cfg)`（任务级 > 服务端配置 > 不限，用 `??` 区分「显式 0」与「未设」），`runPipeline` 改用它计算 `maxArchiveBytes`/`maxTotalBytes`。`web/src/job-state.ts`（215→235 行）`JobState` 新增两个可选预算字段，随快照对外可见。
- 源码（工作台）：`web/public/index.html`（322→334 行）输入页新增可折叠 `details#adv-box`（整站预算 MB / 资源预算 MB，各带一行说明）；`web/public/app.js`（808→829 行）新增 `budgetBytes(id)`（MB×1048576，空/0/非法 → 不发字段），提交体按需附带 `maxArchiveBytes`/`maxTotalBytes`，提交期间禁用两个输入；`web/public/style.css`（1450→1467 行）新增 `.adv/.adv-grid/.adv-field` 样式。
- 源码（CSS 重试）：`core/src/capture/archive-resources.ts`（578→622 行）把内联 CSS 抓取块抽成 `fetchCssAttempt()`（计时器仍在 `finally` 清理、外部取消抛 `abortError()`、预算不足返回 `skipped`），调用侧最多 2 次尝试并复用 `isRetryableAssetError()`：超时/连接失败/5xx/408/429 重试，4xx、策略拒绝、预算跳过不重试；告警文案保持 `CSS 抓取失败 HTTP 404：href` / `CSS 抓取异常（href）：…` / `CSS 空响应，跳过：href` 旧格式；写盘失败单独 try/catch，不中断后续 CSS。
- 源码（门禁校准）：`core/src/artifacts/summary.ts`（140→163 行）新增 `isAutoFaviconFailure()`：仅当 `status=fail` + URL 路径为 `/favicon.ico`（大小写不敏感）+ 错误分类是 `external`（4xx，除 408/429）时不计入门禁失败数；`archive.assetsFail` 仍如实计数，摘要 `warnings` 追加「源站缺少 favicon（N 个 4xx），未计入完整性门禁」；favicon 5xx/超时、页面引用失败、其它资源失败照旧判红。
- 测试：新增 `packages/core/test/archive-css-retry-r137.test.ts` 4 条（本地 HTTP：500→200 重试成功只留 1 条 ok；404 只打一次并记 fail；`fetch failed` 重试；预算耗尽不发请求直接 skipped）+ `packages/core/test/archive-gate-favicon-r137.test.ts` 5 条（favicon 404 豁免且计数保留/503 仍红/页面图片 404 仍红/混合时失败数为 1/超时不豁免）+ `packages/web/test/job-budget-r137.test.ts` 15 条（路由 9：正整数与字符串回显、5 类非法值 400 不建任务、0/null/缺省三态；运行器 4：覆盖/回落/都不设不产生字段/单侧；前端 3：`budgetBytes` 与提交体、提交中禁用、三个新元素）；`archive-total-bytes-r136.test.ts` 结构守卫改为断言「请求参数来自 `resolveArchiveBudgets()`」。真实冒烟（本地静态站 + Web + Chrome，`maxArchiveBytes=120000`）：`S4`、`byteBudget.limit=120000`、`usedBytes=50269`、无跳过、`gate.pass=true`（校准前同站点唯一失败项是 `favicon.ico` 404）。定向 61 条通过；`typecheck:all` 绿；全量 **1174 条 / 116 文件**；`check-docs` 18/18。
- 文档：新增 `docs/135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md`（编号文档 134→135 篇，源文件 84 个不变）；同步 README/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 的 README/usage/web-workbench/limitations/architecture/development/release-history/real-site-test。

## 第 136 轮：并行评审修复（预算预占对齐实际写出 HTML + Web 整站预算配置）

- 背景：并行子 Agent 以 `869c31b` 为快照评审第 133–134 轮，给出 R133-1~R133-4、R134-1~R134-6。R134-1（未消费响应体不 cancel）已在第 135 轮修复；本轮处理其余项。
- R133-1（中高）：`capture/archive.ts`（1134→1139 行）页面预占改按「实际会写出的 HTML」计算 —— `const reserveHtml = options.keepScripts ? outer : stripExecutableScripts(outer)`，再 `+ 内容快照字节`。旧实现按未裁剪 `outer` 预占，默认冻结脚本时会把内联脚本体积也算进预算，含大段内联脚本的页面会虚占几百 KB，把截图/资源误判成超预算。`keepScripts: true` 时仍按原始 `outer` 预占（因为真的会写出脚本）。
- R134-2：`capture/archive-resources.ts`（565→578 行）新增可选输入 `budgetTotalBytes`（由 `archive()` 用 `options.maxTotalBytes` 下传），计算 `budgetNote`：未设预算为空串、`budgetTotalBytes` 与本次 `maxTotalBytes` 不同时为「剩余额度 X B / 资源总预算 N B」、相同则保持「总字节预算 N B」；三处 CSS 跳过告警改用 `超出${budgetNote}`，不再出现「超出总字节预算 0 B」这种像用户把预算设成 0 的文案。
- R133-2：`web/src/config.ts`（78→86 行）新增 `WebConfig.archiveTotalBytes` 与环境变量 `KAGE_ARCHIVE_TOTAL_BYTES`（0~MAX_SAFE_INTEGER，默认 0），`runnerConfigFor()` 在 >0 时下发 `archiveMaxArchiveBytes`；`web/src/job-runner.ts`（286→288 行）`JobRunnerConfig` 新增该字段并在 `runArchive()` 透传为 `maxArchiveBytes` —— Web 任务因此能产出 `byteBudget`（第 135 轮结果屏卡片才真正可用）。
- R133-3/R133-4：`artifacts/types.ts`（290 行）`ArchiveCrawlSummary.remaining` 注释改为「达到 maxPages / 整站总字节预算时未能归档的站内链接数」；`util/bytes.ts`（76 行）补末尾换行；`archive.ts` 超出判断改用 `budget.overLimit`。
- R134-3/R134-6：CSS 抓取计时器覆盖「响应头 + 响应体」且不做瞬时重试的语义**保留**，代码补注释、`docs/en/troubleshooting.md` 与 `docs/134` 边界写明；`docs/en/usage.md` 删掉第 124 轮旧句「先读完响应体再决定是否写盘」；第 134/135 轮新测试文件补齐末尾换行。
- 测试：新增 `packages/core/test/archive-budget-reserve-r136.test.ts` 4 条（300KB 内联脚本 + 200KB 预算下截图/资源全部成功；`keepScripts: true` 同预算强制超出并跳过截图；整站预算耗尽 + `--max-bytes` 时告警含「剩余额度 0 B / 资源总预算 1000 B」；资源层文案三分支）+ `packages/web/test/archive-total-bytes-r136.test.ts` 2 条结构守卫（job-runner 透传、config 读取并在 0 时不下发）；`config.test.ts` 扩到 4 条（默认含 `archiveTotalBytes`、环境变量覆盖、非法回落）。定向 33 条通过；`typecheck:all` 绿；全量 **1150 条 / 113 文件**；`check-docs` 18/18。
- 文档：新增 `docs/134-第136轮评审修复-预算预占对齐与Web整站预算配置.md`（编号文档 133→134 篇，源文件 84 个不变）；同步 README/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 的 README/usage/web-workbench/limitations/troubleshooting/architecture/development/release-history。

## 第 135 轮：Web 工作台展示归档预算摘要（byteBudget）

- 背景：第 133 轮已把整站总字节预算摘要写入 `archive.meta.json` 与 CLI 返回值，但 Web 的 `ArchiveSummary` 没有 `byteBudget`，运行中任务详情与磁盘恢复任务都看不到预算使用/跳过情况；`docs/22` 仍记为「Web UI 未显式展示」。
- 源码：`artifacts/types.ts`（288→290 行）`ArchiveSummary` 新增可选 `byteBudget?: ArchiveByteBudgetSummary`；`artifacts/summary.ts`（137→140 行）`summarizeArchive()` 接收可选 `byteBudget` 并仅在有值时写入摘要（门禁逻辑不变）；`artifacts/store.ts`（267→291 行）新增导出 `parseArchiveByteBudget(v)`（`limit` 有限且 ≥1，`usedBytes/skippedShots/skippedPages/skippedResources` 非负有限，缺失/损坏返回 undefined），`readArchiveArtifact()` 恢复已完成镜像任务时校验 meta 的 `byteBudget` 并传入摘要；`web/public/app.js`（788→808 行）新增 `fmtBytes`（B/KB/MB/GB 1 位小数），`renderArchiveSummary` 在 `job.archive.byteBudget` 存在时追加「归档预算（已用 / 上限，超出标注）」「预算跳过（截图/子页/资源）」两张卡片，仍全走 `textContent` 无构建。
- 测试：新增 `packages/core/test/budget-summary-r135.test.ts` 4 条（`summarizeArchive` 透传/省略 `byteBudget` 且门禁不变；`parseArchiveByteBudget` 合法/limit=0/负数/字符串/缺字段/null；`readArchiveArtifact` 从 meta 读取合法预算到摘要；损坏预算丢弃且不影响恢复）+ `packages/web/test/budget-summary-r135.test.ts` 1 条（`app.js` 结构守卫 + `node --check`）+ 并行 code review 修复的 `packages/core/test/archive-response-cancel-r135.test.ts` 3 条（Content-Length 预检返回时 `body.cancel()` 且不触碰 `arrayBuffer`；404 资源响应 cancel；external CSS 404 响应 cancel）；`archive-stream-abort-r134.test.ts` 第 1 条断言随 cancel 语义更新（`declared.bodyUsed=true`）；定向 8 + 回归 26 共 34 条通过；`typecheck:all` 绿；全量 **1143 条 / 111 文件**；`check-docs` 18/18。
- code review 修复（并行子 Agent 评审第 133-134 轮发现）：`capture/archive-resources.ts`（542→565 行）在 `readResponseWithLimit` 的 `Content-Length` 预检提前返回、`fetchAttempt`/external CSS 的 `!res.ok` 分支、流读取异常分支均显式 `body.cancel()`/`reader.cancel()`，避免 undici 保留未消费响应体占用连接；取消失败忽略不影响预算与失败记录。
- 文档：新增 `docs/133-第135轮Web工作台展示归档预算摘要-byteBudget.md`（编号文档 132→133 篇，源文件 84 个不变）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 对应页（README/architecture/artifacts/development/release-history/troubleshooting/web-workbench/usage）。

## 第 134 轮：归档资源预算流式早停与 Content-Length 预判

- 背景：第 124 轮 `--max-bytes` 与第 133 轮 `--max-archive-bytes` 虽限制了写盘字节，但 `capture/archive-resources.ts` 在判断单资源是否超预算前仍先 `res.arrayBuffer()`/`res.text()` 读完整个响应体，预算剩几 KB 时遇到大文件也会整包下载进内存；external CSS 在拿到响应头后即清理超时定时器；`fetchAttempt`/CSS catch 把 `isAbortError(e)` 一律 `throw abortError()`，本机 15s 超时触发的 AbortError 会误当协作取消中断整次归档。
- 源码：`capture/archive-resources.ts`（451→542 行）新增导出 `LimitedReadResult` 与 `readResponseWithLimit(res, maxBytes?)`：`Content-Length` 声明超预算时不触碰 body 返回 `{ ok:false, budgetExceeded:true, declaredBytes }`；无长度或偏小时用 `res.body.getReader()` 分块累计，超限立即 `await reader.cancel()`；恰好等于预算允许，未设预算退回完整读取，无 body 时兼容 arrayBuffer；`fetchAttempt`/`fetchOne` 新增 `maxBytes?`，预算不足映射为 `skipped:true`/`超过总字节预算` 且不重试；资源 worker 每次按 `max(0, maxTotalBytes - totalBytes)` 传单次上限，`r.skipped` 直接记 skipped 不写盘；external CSS 抓取前计算剩余预算（≤0 直接跳过不发请求），响应体改走 `readResponseWithLimit`，超时定时器延后到 `finally` 覆盖 body 读取；catch 只在外部 `signal?.aborted` 时 `throw abortError()`，本机超时/流 AbortError 按普通错误记录并继续既有瞬时重试规则。
- 测试：新增 `packages/core/test/archive-stream-abort-r134.test.ts` 4 条（`readResponseWithLimit` Content-Length 预检不读 body / 分块超限 cancel / 恰好等于预算 / 无预算；本地 serve 64KB `big.png` 在预算 4 下 skipped 不写盘而 4B `small.png` 成功；external CSS 超预算 skipped+warning 不写盘；无 Content-Length mock 40B 流预算 8 下 cancel 且不重试、持续 AbortError 记 fail 不抛取消）；定向 `archive-stream-abort-r134.test.ts` 4 + `archive-resources.test.ts` 7 通过；`typecheck:all` 绿；全量 **1135 条 / 108 文件**；`check-docs` 18/18。
- 文档：新增 `docs/132-第134轮归档资源预算流式早停与Content-Length预判.md`（编号文档 131→132 篇，源文件 84 个不变）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 对应页（README/usage/cli-reference/artifacts/limitations/architecture/development/real-site-test/release-history/troubleshooting）。

## 第 133 轮：整站归档总字节预算（maxArchiveBytes / --max-archive-bytes）

- 背景：第 124 轮 `--max-bytes` / `maxTotalBytes` 只限制 CSS + 资源写盘，不覆盖截图、内容快照和页面 HTML；`docs/116` 后续项列着「整站（含页面 HTML/截图）总字节预算」。
- 源码：新增 `util/bytes.ts`（76 行，`createByteBudget` / `ByteBudget`：`tryReserve` 超限拒绝、`reserveForced` 入口必需字节可超限、`settle/release/add/adjust` 与非负有限校验）；`capture/archive.ts`（1016→1134 行）新增 `ArchiveOptions.maxArchiveBytes`（≥1 安全整数，先于 mkdir 校验）、`ArchiveResult.byteBudget`：每页先预占 outer+content JSON 字节（入口页强制保留、子页不足停止 BFS），主/额外视口截图改 Buffer 后按预算写盘跳过并告警，资源额度取 `min(maxTotalBytes, 剩余)` 并 `add(resourceResult.totalBytes)`，CSS 重写按字节差调整，HTML/内容快照写盘后 settle 实际字节；`archive.meta.json` 写可选 `byteBudget:{limit,usedBytes,skippedShots,skippedPages,skippedResources}`；`pipeline/index.ts`（234→237 行）`ArchiveRequest.maxArchiveBytes` 透传；`artifacts/types.ts`（272→288 行）新增 `ArchiveByteBudgetSummary`；`util/args.ts` 登记 `max-archive-bytes`；`cli.ts`（1021→1033 行）新增 `--max-archive-bytes <size>`（复用字节解析，先于网络预检）与成功输出摘要行、帮助说明。
- 测试：新增 `packages/core/test/archive-byte-budget-r133.test.ts` 5 条（`createByteBudget` 纯单测；非法 `maxArchiveBytes` 不创建目录 + CLI 非法/缺值快速失败/帮助含参数；预算 1 字节时入口页仍写出、截图跳过、资源 skipped、`byteBudget` 与 warning；多页预算不足停止 BFS 且 `crawl.remaining=skippedPages=1`；预算充足时 `usedBytes` 与 `shots/ + content/ + site/` 实际文件字节总和逐字节相等）；定向回归 `args` 17 + 6 个归档/入口测试文件 21 条通过；全量 **1131 条 / 107 文件**；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/131-第133轮整站归档总字节预算-max-archive-bytes.md`（编号文档 130→131 篇，源文件 83→84 个，README 目录新增 `util/bytes.ts`）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 对应页（README/usage/cli-reference/artifacts/limitations/architecture/development/real-site-test/release-history/troubleshooting）。

## 第 132 轮：统一页面身份键 + 多页 BFS 队列抽离 + sitemap 查询去重

- 背景：`docs/116` 架构后续项列出「sitemap 候选在 `keepQuery` 下的去重联动」未做；同时第 131 轮指出 `capture/archive.ts`（1054 行）仍最大、多页 BFS 去重/过滤/深度计数内联难单测。本轮合并处理：统一页面身份键、抽离多页队列模块，并让 sitemap 发现阶段支持同键查询去重。
- 源码：`util/query.ts`（72→83 行）新增 `pageIdentityKey(u, keepQuery, ignoreParams)`（默认 `origin+pathname`；keepQuery 时拼 `normalizeQuerySearch` 结果），`index.ts`（78→79 行）公共导出；新增 `capture/page-frontier.ts`（99 行，`createPageFrontier`：`initialUrls` 预登记已见、`consider` 返回 `queued/duplicate/filtered/too-deep/invalid/cross-origin`、FIFO 队列、`size/filterSkipped/depthSkipped`，语义保持第 121/130 轮先 seen 后过滤/深度）；`capture/archive.ts`（1054→1016 行）删内联 BFS 队列与 `pageKey` 改用 `createPageFrontier`，并向 sitemap 透传 `keepQuery`/`ignoreQueryParams`；`capture/sitemap.ts`（192→205 行）新增 `keepQuery`/`ignoreQueryParams` 选项（校验模式与配对，发现阶段用 `pageIdentityKey` 合并等价 query 候选，默认仍按原始 href 去重）。
- 测试：新增 `packages/core/test/page-frontier-r132.test.ts` 5 条（`pageIdentityKey` 公共导出与规范化；`createPageFrontier` 去重/过滤/深度/出队计数与默认 pathname 去重；`discoverSitemapUrls` keepQuery 6→3 候选与默认 6 条；配对/单独 `*` 报错；本地 `serve` sitemap-only 查询变体真实归档：3 页、`sitemapSeeds=2`、`remaining=0`、进度日志「sitemap 发现 2 个同源候选」）；定向回归 `sitemap-crawl-r121` 6、`keep-query-r122` 2、`query-normalize-r130` 5、`archive-multipage` 2、`core-public-api` 3（18 条）通过；全量 **1126 条 / 106 文件**；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/130-第132轮页面身份键与多页队列抽离-sitemap查询去重.md`（编号文档 129→130 篇，源文件 82→83 个，README 目录新增 `page-frontier.ts`）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 对应页（README/usage/cli-reference/limitations/architecture/development/real-site-test/release-history/troubleshooting）。

## 第 131 轮：代码评审修复（参数边界 + 校验先于副作用）

- 背景：用户问「还需要做 code review 么」后，本轮对第 130 轮新增/改动的参数边界与副作用顺序做聚焦评审：第 130 轮核心逻辑无误，但发现 4 个问题——`NormalizeQueryOptions` 是死类型导出、`archive()` 在参数校验前就创建任务目录、`ignoreQueryParams` 未开 `keepQuery` 时静默无效、CLI archive 参数写错却先发 `preflight` 网络请求。
- 源码：`util/query.ts` 删除 `NormalizeQueryOptions`（77→72 行），`index.ts` 同步删除类型导出（79→78 行）；`capture/archive.ts`（1048→1054 行）把 `mkdir(site/shots/shots/pages)` 移到全部参数校验之后、启动浏览器之前，并新增守卫 `!keepQuery && ignoreQueryParams.length > 0` 直接报错「ignoreQueryParams 需要 keepQuery=true 才生效（未启用 keepQuery 时所有 query 均被忽略）」；`cli.ts`（1010→1021 行）把 archive 全部本地参数解析/校验（viewport/pages/include/exclude/depth/ignore-query-params/max-bytes/verify-viewports）提前到 `preflight(url, 15_000)` 之前，且 `--ignore-query-params` 未配 `--keep-query` 时直接报「--ignore-query-params 需要与 --keep-query 一起使用」。
- 测试：新增 `packages/core/test/review-r131.test.ts` 2 条——`archive()` 无 `keepQuery` 传 `ignoreQueryParams` 立即报错且不留下空任务目录；CLI 子进程对不可达地址 `http://127.0.0.1:9/` 验证缺 `keepQuery`/非法通配 `*`/缺值三种参数错误都在预检前快速报错（退出码 1、中文提示）。全量 **1121 条 / 105 文件**；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/129-第131轮代码评审修复.md`（编号文档 128→129 篇）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 对应页（README/usage/cli-reference/limitations/architecture/development/real-site-test/release-history/troubleshooting）；校正第 130 轮历史记录中已删除的 `NormalizeQueryOptions` 口径。

## 第 130 轮：查询参数规范化与忽略规则（keepQuery + `--ignore-query-params` + HTML `&amp;` 修复）

- 背景：第 122 轮 `--keep-query` 按 `origin+pathname+search` 精确区分 query，导致同参数不同顺序（`?a=1&b=2` vs `?b=2&a=1`）或带 `utm_*`/`spm` 跟踪参数的链接被当作不同页面重复归档、导航无法本地化；同时发现 DOM 序列化把属性里的 `&` 写成 `&amp;`，`rewriteAnchorHrefs`/`rewriteHtmlRefs` 未解码就解析 URL，多参数链接与资源匹配不到资源表/页面表。
- 新增 `packages/core/src/util/query.ts`（77 行，纯函数，公共入口导出）：`normalizeQueryParamPatterns`（trim/去空/去重、单条 ≤100 字符、最多 50 条、只允许精确名或末尾 `*` 通配，禁止中间星号与单独 `*`，中文报错）、`isIgnoredQueryParam`、`normalizeQuerySearch`（丢弃忽略参数、按参数名升序稳定排序、重新序列化；空结果返回 `""`）、`canonicalUrlWithNormalizedQuery`（去 hash + 规范化 query；非法 URL 返回 null）、`NormalizeQueryOptions`。
- `archive.ts`：`ArchiveOptions.ignoreQueryParams?: string[]` 经 `normalizeQueryParamPatterns` 规范化；`keepQuery=true` 时 BFS 去重键改为 `origin+pathname+normalizeQuerySearch(search, ignoreQueryParams)`；`registerPageAliases(..., ignoreQueryParams)` 额外登记规范化 query 的 URL 变体（保留原始 query 别名，不登记去 query 别名）；`crawl.ignoredQueryParams` 仅当 `keepQuery && patterns.length>0` 写入 meta。抓取仍用首次遇到的原 URL。
- `rewrite.ts`：`rewriteAnchorHrefs(..., keepQuery, ignoreQueryParams)` 的 `lookupPage` 在 keepQuery 下先精确查、未命中再按规范化 URL 查别名（不降级到无 query）；新增 `decodeHtmlUrlEntities`（解码 `&amp;`/`&#38;`/`&#x26;` 后再解析）与 `escapeHtmlAttrUrl`（写回属性时 `&`→`&amp;`），`rewriteHtmlRefs.make` 与锚点回调共用解码，修复多参数资源/链接匹配。
- 透传与 CLI：`ArchiveRequest.ignoreQueryParams`、`VALUE_FLAGS`/`KNOWN_FLAGS` 新增 `ignore-query-params`；`cli.ts` 新增 `parseIgnoreQueryParams`（缺值/空列表报「需要参数名列表，例如 utm_*,spm,from」，校验异常包成「--ignore-query-params 非法：…」）；`--help` 更新 `--keep-query` 说明（参数按名排序比较）并新增 `--ignore-query-params <names>`。
- 测试：新增 `packages/core/test/query-normalize-r130.test.ts` 5 条（查询规范化单测含公共入口、模式校验单测、锚点重写单测、资源属性 `&amp;` 重写单测、本地 `serve` 真实归档集成：3 页、等价链接同一文件、不同参数不同页、未归档指原站、`crawl.ignoredQueryParams`）；定向回归 `keep-query-r122` 2 条、`anchor-rewrite` 6 条、`rewrite` 32 条、`archive-resources` 7 条、`args` 17 条通过；全量 **1119 条 / 104 文件**；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/128-第130轮查询参数规范化与忽略规则.md`（编号文档 127→128 篇）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/CHANGELOG 及 `docs/en/` 全套（usage/cli-reference/limitations/artifacts/architecture/troubleshooting/development/real-site-test/release-history/README）；README 目录登记 `packages/core/src/util/query.ts`。

## 第 129 轮：英文文档体系提升（`docs/en/` 5→14 篇，按当前代码校正）

- 背景：用户指出英文文档较少、文档不准确会让程序用不起来。当时 `docs/en/` 仅 5 个文件，且第 120~128 轮改动后 `architecture.md`/`usage.md`/`limitations.md`/`real-site-test.md` 多处过期（错误行数、重复 Frontend 行、Web 请求流缺 cancel/compare、后续项仍写「配置未集中/前端单文件」、缺 CLI 退出码说明、百度实测缺第 120 轮文字/视口证据）。
- 新增 9 篇英文文档：`quickstart.md`（首次使用全流程）、`cli-reference.md`（11 个命令 + archive/compare/serve/重建全选项/默认值/退出码/示例）、`web-workbench.md`（8 个环境变量、五屏流程、状态/取消、9 条 HTTP API 状态码、恢复/内存/安全边界）、`artifacts.md`（任务目录树、archive.meta/content/mirror-report 字段、ArchiveDiffReport 结构与判定）、`verification.md`（镜像门禁清单/实现/阈值/失败读法/调参、重建校验差异）、`security.md`（授权、协议白名单/SSRF/环回试用、路径安全、Web 模型、资源上限与残余风险）、`development.md`（仓库布局、脚本、测试地图/结构守卫、文档治理与 check-docs 18 项、约定）、`troubleshooting.md`（CLI/compare/Web/重建现象→原因→处理表与诊断命令）、`release-history.md`（当前基线、120~128 提交与摘要、103~119 里程碑）。
- 重写/校正 5 篇已有英文文档：`docs/en/README.md` 重写为英文文档中心（目标索引、角色阅读路径、13 篇索引、双语策略、中英映射、维护清单）；`usage.md` 加 companion 入口与「CLI archive 校验失败仍 exit 0」说明；`architecture.md` 版本基线改为第129轮/`f0aed92`/docs 01–127，补 `preflight.ts` 行、修正 server 446/job-runner 285/job-state 228/mirror-verify 664 等行数、删重复旧 Frontend 行、补公共 API 与镜像/Web 数据流、修正后续项 5/6；`limitations.md` 增加 Web 配置与前端现状行；`real-site-test.md` 补第 120 轮文字 100%/视口 2/2 证据与 keep-query 口径。
- 根 `README.en.md` 同步：顶部增加全部新英文文档入口；特性补充第129轮文档轮；`docs/en/` 说明改为 hub + 13 guides；双语策略列出 14 个英文文档。
- 准确性核对：逐项对照 `cli.ts` HELP/分支、`util/args.ts` 标志表、`ArchiveOptions`、`http-routes.ts`/`job-state.ts`/`server.ts`/`config.ts`、`artifacts/types.ts`/`mirror-verify.ts`/`archive-diff.ts` 与 `git log` 最近提交；`npm run check-docs` 18/18（英文内链 15 文件有效、语言切换 12 对完整、13 篇非 README 英文文档全部登记无孤儿）；`npm test` 1114 条/103 文件；`typecheck:all` 绿。
- 文档：新增 `docs/127-第129轮英文文档体系提升.md`（编号文档 126→127 篇）；同步 README/docs/README/docs/116/docs/en 全套/CHANGELOG。英文文档总数 14（README 中心 + 13 篇指南）。

## 第 128 轮：前端拆分——对比面板独立为 `public/compare.js`

- 背景：第 126/127 轮连续把「对比两次镜像」面板加进 `public/app.js`，文件从 788 涨到 945 行；本轮把对比面板整块拆出，保持原生 JS 无构建。用户说「继续」后实施。
- 新增 `packages/web/public/compare.js`（198 行）：IIFE + 本地 `$`/`el`/`recentTime` 副本；包含 `renderCompare`/`renderCompareResult`/`runCompare`/`init`，暴露 `window.KageCompare = { render: renderCompare, init: init }`；`init()` 幂等（`initialized` 标志）绑定 `#compare-run` 点击、恢复 `localStorage["kage.compare.ignore"]`；脚本加载时自动 `init()`；全部服务端文本仍 `textContent` 不拼 `innerHTML`。
- `public/app.js`（945→788 行）：删除 compare 相关 5 个函数/变量（`compareBusy`/`renderCompare`/`comparePct`/`renderCompareResult`/`runCompare`）与按钮绑定/localStorage 恢复；`renderRecent()` 改为 `if (window.KageCompare) window.KageCompare.render(d.jobs || [])`；其余逻辑不变。
- `public/index.html`（316→317 行）：末尾脚本顺序 `<script src="/compare.js"></script>` 在 `<script src="/app.js"></script>` 之前；`style.css` 1448 行不变。
- 测试：新增 `packages/web/test/frontend-compare-split.test.ts` 2 条——结构守卫（index 加载顺序、app.js 不再内联对比面板且调用 KageCompare、compare.js 暴露接口/含 `fetch("/api/compare?a="` 与 `&ignore=`/无 `.innerHTML =`）与 `node:vm` 最小假 DOM/localStorage 独立运行（init 幂等/恢复忽略输入；render 过滤非 S4/重建/失败/运行中，≥2 个 S4 镜像才显示，默认 A=旧/B=新，1 个时隐藏）；`node --check` 两个前端脚本通过；全量 **1114 条 / 103 文件**（新增测试文件 1 个）全部通过；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/126-第128轮前端拆分-对比面板独立compare.js.md`（编号文档 125→126 篇）；同步 README（目录新增 `public/compare.js`）/README.en/docs/README/docs/116/docs/en/CHANGELOG。

## 第 127 轮：Web 配置集中化（config.ts）与对比忽略规则（`ignore` 参数 + 面板输入）

- 背景：`server.ts` 顶部散落 10 个环境变量读取/校验（端口非法会 NaN、空白 host 变空串、无独立单测）；Web 对比 API/面板仍不支持 `--ignore-asset` 等价能力。用户说「继续」后本轮收口。
- Web 配置集中化：新增 `packages/web/src/config.ts`（79 行）——`WebConfig`、`WEB_CONFIG_DEFAULTS`、`envInt(env,name,fallback,min,max)`（空白/非整数/小数/越界回落）、`parseWebConfig(env=process.env)`（端口 0~65535、host 去空白回落 127.0.0.1、jobsRoot `path.resolve`、allowLoopback 仅 `"1"`、页数 1~50 默认 6、资源数 1~5000 默认 800、字节预算 0~MAX_SAFE_INTEGER 默认 0、并发 1~8 默认 1）、`runnerConfigFor(cfg)`（`archiveMaxBytes>0` 才下发 `archiveMaxTotalBytes`）；`server.ts` 460→446 行改由 `CONFIG`/`runnerConfigFor(CONFIG)` 派生常量；新增 `packages/web/test/config.test.ts` 3 条（默认值/合法覆盖/非法回落与 envInt 拒绝小数）。
- Web 对比忽略规则：`GET /api/compare?a=&b=[&ignore=<regex>...]` 支持可重复 `ignore` 参数（trim/去空；>20 条 400 `ignore 规则最多 20 条`；单条 >500 字符 400 `单条 ignore 规则不能超过 500 字符`；`new RegExp(p,"i")` 失败 400 `ignore 正则非法：…`），透传 `diffArchives(dirA,dirB,{ignoreAssetPatterns})`，`summary.assetsIgnored` 如实计数；`http-routes.ts` 245→259 行。工作台 `#compare` 面板新增 `#compare-ignore` 文本框（占位 `如 hm\.gif|cdnversion=`），`runCompare` 非空时带 `&ignore=` 并把输入写入 `localStorage["kage.compare.ignore"]`（加载时恢复，隐私模式 try/catch）；`index.html` 314→316、`app.js` 935→945、`style.css` 1435→1448。
- 测试：`config.test.ts` +3、`http-routes.test.ts` 6→7（忽略规则用例：原始 changed=true 资源+1/-1 → `ignore=hm\.gif` 后 assetsIgnored=2/资源增删为空/changed=false；非法正则与 501 字符规则 400）；定向 11 条通过；`node --check app.js` 通过；全量 **1112 条 / 102 文件**（新增 config.test.ts 测试文件）全部通过；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/125-第127轮Web配置集中化与对比忽略规则.md`（编号文档 124→125 篇）；同步 README（目录新增 `src/config.ts`）/README.en/docs/README/docs/22/docs/115/docs/116/docs/en/CHANGELOG。

## 第 126 轮：Web 任务对比——`GET /api/compare` 与工作台「对比两次镜像」面板

- 背景：第 122/123/125 轮 `kage compare` 已覆盖页面/正文/资源/主视口与额外视口视觉/HTML 首个差异片段，但只能在命令行 + 手抄任务目录使用；本轮把两次归档对比接到 Web API 与工作台首屏。
- Web API：`packages/web/src/http-routes.ts` 路由匹配前保留 `URL` 对象以读查询参数；新增 `GET /api/compare?a=<jobA>&b=<jobB>`：缺参 400 `缺少 a/b 任务 id`；`resolveJobDir` 为空 404 `任务不存在`（复用内存表 + `JOB_ID_RE`/目录检查的防穿越解析）；任一侧缺 `archive.meta.json` 409 `任务缺少镜像归档，无法对比`；正常调用 `@kage/core` `diffArchives(dirA, dirB)` 返回完整报告（默认不传忽略规则）；对比抛错 422 中文 error。`http-routes.ts` 224→245。
- 工作台前端：`public/index.html`（297→314）在「最近任务」与 flow-strip 之间新增 `#compare` 区块（A/B 下拉 + 开始对比 + 错误框 + 结果区）；`public/app.js`（788→935）新增 `renderCompare`/`renderCompareResult`/`runCompare`——从 `GET /api/jobs` 取 `status==="S4" && (mode||"archive")==="archive"` 任务，按 `updatedAt` 降序，少于 2 个隐藏面板；默认 A=较旧一条、B=最新一条并保留用户选择，焦点在下拉内不重建 option，A===B 前端拦截提示；结果用 `textContent` 构建：摘要条（检测到/未检测到变化 + 页面增删改/视觉变化数）、入口文字/画面相似度、资源增删改/状态变化数与已忽略数、页面列表（状态标签、URL、标题变化、文字相似度、主画面、额外视口逐 width 相似度、`htmlChange` 折叠改前/改后片段）、资源变化折叠列表（前 30 项）、缺失示例；`public/style.css`（1345→1435）追加 `.compare*` 样式，保持原生 JS 无构建。
- 测试：`packages/web/test/http-routes.test.ts` 4→6 条（新增 `GET /api/compare` 缺参 400/未知 404/缺归档 409 与两个最小镜像归档 200 返回 `summary.changed=true`/`pagesChanged`/`htmlChange` 长度断言）；`node --check packages/web/public/app.js` 通过；`typecheck:all` 绿；全量 **1108 条 / 101 文件** 全部通过；`check-docs` 18/18。
- 文档：新增 `docs/124-第126轮Web任务对比-API与工作台对比面板.md`（编号文档 123→124 篇）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/docs/en/CHANGELOG。

## 第 125 轮：归档对比增强（二）——额外视口逐一视觉对比与 HTML 变化摘要

- 背景：第 123 轮已对共同页主视口做视觉对比，但（1）归档已有的 `pages[].extraShots`（如 375 移动端）未纳入 `compare`，移动端样式变化可能漏报；（2）`htmlChanged=true` 时只给哈希结论不给“哪里变了”的线索。用户说「继续」后本轮补齐。
- 额外视口视觉对比：`verify/archive-diff.ts` 对共同页把两侧 `extraShots` 建 `width → shot` 映射，取双方共有 width 升序逐个复用 `visualDiff`；新增 `ArchiveExtraViewportVisual {width, visual, visualChanged}` 与 `pages[].extraVisuals`；`visualChanged` 语义扩展为主视口 <99.9 **或任一额外视口 <99.9**，任一不达标均使页面 `status=changed` 并进 `summary.pagesChanged`/`pagesVisualChanged`/`summary.changed`；入口 `entryVisual` 仍只取主视口。
- HTML 变化摘要：新增 `ArchiveHtmlChangePreview {offset, removedLength, addedLength, before, after}` 与 `pages[].htmlChange`；仅在 `htmlChanged=true` 且两侧 `site/<htmlRel>` 可读（路径在归档目录内）时计算；纯函数 `htmlChangePreview(a,b,context=40,maxLen=260)` 计算公共前缀/后缀得到首个差异区，前后各 40 字符上下文、窗口超 260 字符时保留首尾并用 `…` 折叠；不是完整行/节点级 diff，但足以快速定位改版位置和量级。
- 公共入口：`core/src/index.ts` 导出 `htmlChangePreview` 及类型 `ArchiveExtraViewportVisual`、`ArchiveHtmlChangePreview`（并补全导出既有的 `ArchiveDiffOptions`/`ArchiveVisualDiff`/`ArchiveEntryVisualDiff`）。
- 测试：`archive-diff-r122.test.ts` 6→8 条（新增 extraShots 375/768 跨视口视觉变化判定；htmlChange 摘要 offset/长度/片段/截断与自对比无 htmlChange）；定向 8 条通过；全量 **1106 条 / 101 文件** 全部通过；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/123-第125轮归档对比增强二-额外视口视觉与HTML差异摘要.md`（编号文档 122→123 篇）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/docs/en/CHANGELOG。

## 第 124 轮：归档资源总字节预算（--max-bytes / maxTotalBytes / KAGE_ARCHIVE_MAX_BYTES）

- 背景：此前只有资源数量上限（`assetLimit`），没有总字节预算；大站/CDN 高清图/字体可能让单次归档写掉数百 MB。用户说「继续」后补齐写盘总字节硬边界。
- 资源图：`ArchiveResourceInput.maxTotalBytes?: number`（不传=不限）；`ArchiveResourceOutput.totalBytes: number`；external CSS 文本按 UTF-8 字节计入预算，超限记 `skipped`/`超过总字节预算` + warning `CSS 跳过（超出总字节预算 N B）：<url>`，不写盘/不进 `cssLocalMap`/不解析内部引用；队列任务预算耗尽时直接 `skipped`，下载完成后再次校验 `totalBytes + len > maxTotalBytes` 则 `skipped`，通过后在 `await writeAssetSafely` 前同步预占 `totalBytes`（防并发 worker 合计超额），写盘失败回滚并记 `fail`；与 `assetLimit` 独立，错误文案分别为 `超过资源上限` / `超过总字节预算`，`skipped` 触发既有资源门禁失败。
- 编排/管线/CLI：`ArchiveOptions.maxTotalBytes` → `archive-resources`；`ArchiveRequest.maxTotalBytes` 透传；CLI 新增 `--max-bytes <size>`（`B/KB/MB/GB`、1024 进制、小数向下取整、纯数字字节数；非法/零值/缺值报中文错误）；`args.ts` `VALUE_FLAGS`/`KNOWN_FLAGS` 增 `max-bytes`。
- Web：`server.ts` 新增 `KAGE_ARCHIVE_MAX_BYTES`（字节数，默认 0=不限）；`JobRunnerConfig.archiveMaxTotalBytes?: number` 可选；`job-runner.ts` 透传 `maxTotalBytes`。
- 测试：`archive-resources.test.ts` 5→7 条（`maxTotalBytes=4` 两个 4B 图片只写一个、另一个 `skipped` 且不落地，`totalBytes=4`；`maxTotalBytes=1` 下 CSS 与图片均 `skipped`/`超过总字节预算`、`cssDownloaded=0`、无文件落地、warning 含 `CSS 跳过（超出总字节预算`）；定向 29 条通过；全量 **1104 条 / 101 文件** 全部通过；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/122-第124轮归档资源总字节预算-max-bytes.md`（编号文档 121→122 篇）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/docs/en/CHANGELOG。

## 第 123 轮：归档对比增强——逐页截图视觉对比与资源忽略规则（--ignore-asset）

- 背景：第 122 轮 `kage compare` 上线后，真实百度两次归档对比暴露两处不足：只比入口截图（子页画面变化可能漏报）；`hm.gif?rnd=`、`passport.baidu.com/v2/api/?tt=`、`base.css?cdnversion=`、`mkd.css?_=` 等动态埋点/版本参数 URL 制造资源增删噪声，`summary.changed` 长期为 true。用户说「继续」后本轮针对这两点增强。
- 逐页截图视觉对比：`packages/core/src/verify/archive-diff.ts` 对共同页（finalUrl 对齐）取 `pages[].shot`（入口页可回退 `entryShot`）两侧都有文件时复用 pixelmatch（裁剪最小宽高 + 宽高比例惩罚）；新增 `ArchiveVisualDiff`（原 `ArchiveEntryVisualDiff` 保留为别名）、`ArchiveDiffOptions`、`pages[].visual`/`visualChanged`、`summary.pagesVisualChanged`；`visualChanged`（相似度 <99.9）会使页面 `status=changed` 并计入 `summary.changed`；入口 URL 改变未命中共同页时仍回退直接比较两侧 `entryShot`；`@kage/core` 公共入口导出新类型。
- 资源忽略规则：`diffArchives(dirA, dirB, { ignoreAssetPatterns })` + CLI `kage compare ... --ignore-asset <regex>`（不区分大小写，完整资源 URL 匹配，可用 `a|b` 组合）；命中资源不参与 `assetsAdded/Removed/Changed/StatusChanged` 也不读文件哈希；`summary.assetsIgnored` 记两侧并集命中去重数；非法正则库层/CLI 均抛中文错误；`args.ts` `VALUE_FLAGS`/`KNOWN_FLAGS` 增 `ignore-asset`；CLI 摘要新增“视觉变化”“已忽略资源”行。
- 真实百度归档验证（r116-baidu2 vs r120-baidu）：原始 changed=true（资源 +19/-19）；`hm\.gif` 忽略 8 项、剩 +15/-15；加 `passport\.baidu\.com/v2/api` 忽略 20 项、剩 +9/-9；加 `cdnversion=` 忽略 32 项、剩 +3/-3；加 `[?&]_=` 忽略 **38 项**、资源 0/0、`changed=false`；页面 1→1、入口画面始终 100%（0/1296000 像素），r116 无内容快照文字仍显示“不可比”。
- 测试：`archive-diff-r122.test.ts` 4→6 条（新增子页截图变化、资源忽略规则+非法正则）；全量 **1102 条 / 101 文件** 全部通过；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/121-第123轮归档对比增强-逐页截图视觉与资源忽略规则.md`（编号文档 120→121 篇）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/docs/en/CHANGELOG。

## 第 122 轮：两次归档差异对比（改版监控）与查询参数多页（--keep-query）

- 背景：第 121 轮补齐 P1 后，用户说「继续」。P2 里最高频的是「同一 URL 两次归档之间哪里变了」和「带 query 的列表/详情页只能抓到第一条」；本轮两项一起做，默认行为保持兼容。
- 归档差异对比：新增 `packages/core/src/verify/archive-diff.ts`（`diffArchives(dirA, dirB)`，公共入口 `@kage/core` 导出）；只读本地归档任务目录（`archive.meta.json` + `site/` + `content/` + `shots/`），不联网/不开浏览器。按 `finalUrl` key 对比页面新增/删除/共同页，共同页用第 120 轮内容快照算文字 Dice 相似度与缺失示例、标题、HTML SHA1；资源按 URL 对比新增/删除/状态变化，共同成功资源比对本地文件 SHA1；入口截图用 pixelmatch（裁剪最小宽高 + 宽高惩罚）算视觉相似度；输出 `ArchiveDiffReport`（`summary.changed`、`entryTextSimilarity`、`entryMissingSamples`、`entryVisual`、资源增删改列表与逐页 `pages[]`）。
- CLI `compare`：`kage compare <jobA> <jobB> [--out <dir>] [--json]`；支持 `latest` 或任务名/目录；人可读摘要或 JSON；退出码保持 0（监控脚本读 `summary.changed`）；`args.ts` 的 `BOOLEAN_FLAGS`/`KNOWN_FLAGS` 增加 `json`。
- 真实归档验证：`compare r116-baidu2 r120-baidu` 检出画面 100%（0/1296000 像素差）、页面 1→1 未变、资源 +19/-19 为 `hm.gif?...` 随机埋点 URL 噪声、旧归档无内容快照时文字显示“不可比”；`r120-baidu` 自对比 `--json`：`changed=false`、文字 100、画面 100。
- 查询参数多页：`ArchiveOptions.keepQuery?: boolean`（默认 false）+ `ArchiveRequest` 透传 + CLI `--keep-query`；`ArchiveCrawlSummary` 增 `keepQuery?: boolean`（meta `crawl.keepQuery`）。true 时 BFS 去重键改为 `origin+pathname+search`；`registerPageAliases(..., keepQuery=true)` 只登记带 query 的 URL/路径变体，不登记去 query 别名；`rewriteAnchorHrefs(..., keepQuery=true)` 只做精确查询、不降级剥 query——未归档的 `list?page=3` 保持指回原站，不会误指到已归档的 `page=1`；本地文件名继续走既有 `dedupeRelPath`。
- 测试：新增 `packages/core/test/keep-query-r122.test.ts`（2：默认去重 vs keepQuery 精确成页/未归档 query 不误指）、`packages/core/test/archive-diff-r122.test.ts`（4：自对比无变化、改版增删改/资源/视觉、跨站+公共入口导出、缺 meta 中文报错）；全量 **1100 条 / 101 文件** 全部通过；`typecheck:all` 绿；`check-docs` 18/18。
- 文档：新增 `docs/120-第122轮两次归档差异对比与查询参数多页.md`（编号文档 119→120 篇）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/docs/en/CHANGELOG。

## 第 121 轮：多页发现增强、Web 任务队列/取消与挑战页识别

- 背景：第 120 轮完成 P0 质量门后，路线图 P1 三项仍缺：多页只跟 `<a href>` 无法 include/exclude/深度/sitemap；Web 无队列/并发上限/取消；反爬挑战页被归为普通 http-error 或直接归档；用户说「继续」按 P1 推进。
- 多页发现：新增 `packages/core/src/capture/sitemap.ts`（`parseSitemapXml`/`looksLikeHtmlPageUrl`/`discoverSitemapUrls`，robots.txt → sitemap.xml，一层 sitemapindex 最多 5 个 sitemap、2MB/5s、SSRF 守卫、仅同源 HTML 页面）；`ArchiveOptions` 新增 `includePaths/excludePaths`（pathname 不区分大小写正则，非法即报错）、`maxDepth`（入口链接 depth=1）、`useSitemap`（默认 true，仅 maxPages>1；入口链接优先、sitemap 候选追加）与 `signal`；`archive.meta.json` 新增 `crawl: ArchiveCrawlSummary`；warnings 报过滤/深度跳过数量；CLI 新增 `--include/--exclude/--depth/--no-sitemap`。
- Web 队列/并发/取消：新增 `packages/web/src/job-queue.ts`（`JobQueue`：并发上限、FIFO、位置回调、取消排队、start 抛错释放槽位）；server 读 `KAGE_WEB_MAX_CONCURRENCY`（1~8，默认 1）并通过 JobQueue 启动任务；排队任务 S0 message `排队中：前面还有 N 个任务（并发上限 M）`；`GET /api/jobs` 附带 `queue` 统计；新增 `POST /api/jobs/:id/cancel`（排队立即 FAILED/CANCELLED；运行中 abort 协作取消；终态 409）；server snapshot 剔除内部 `cancelRequested/abort`。
- 协作取消：新增 `packages/core/src/util/abort.ts`（abortError/throwIfAborted/isAbortError）；`archive`、`downloadArchiveResources`（CSS/资源 fetch 监听 abort）、`preflight`、`verifyMirror`、`runArchive`/`ArchiveRequest` 支持 `signal`；`job-runner` 在 preflight/归档/校验关键点 `throwIfAborted`，取消时 `FAILED` + `failure.code="CANCELLED"` + `message="已取消"` + 取消专用两出路；`runPipeline` 对 cancelRequested/终态竞态直接返回；前端屏 2 新增「取消任务」按钮（`#act-cancel`）。
- 挑战页识别：`PreflightBlock` 新增 `"challenge"`，`facts.challengeMarkers`；导出 `detectChallenge`/`CHALLENGE_MARKERS`：Cloudflare/Akamai/PerimeterX/DataDome/Imperva/Google sorry/百度安全验证/阿里云滑块等强特征直接拦；`Just a moment...` 等弱特征仅在薄页面（<500 字且 <80 标签）或 HTTP 403/429/503 时拦；正常登录页含「验证码」不误拦；在 HTTP 错误判定前识别 403/429/503 挑战页；Web 走 preflight，CLI archive 只对 `challenge` 提前抛错。
- 测试：新增 `sitemap-crawl-r121.test.ts`（6：sitemap 解析/过滤/发现纯函数 4 + 过滤深度/sitemap 集成 2）、`preflight.test.ts` +3、`job-queue.test.ts`（3）、`jobs-queue-r121.test.ts`（1 真实服务集成）、`http-routes.test.ts` +1、`job-runner.test.ts` +2；全量 **1094 条 / 99 文件** 全部通过；Web 100 条通过；typecheck:all 绿；check-docs 18/18。
- 文档：新增 `docs/119-第121轮多页发现增强-任务队列取消-挑战页识别.md`（编号文档 118→119 篇）；同步 README/docs/README/docs/22/docs/115/docs/116/docs/en/CHANGELOG。

## 第 120 轮：镜像内容完整性门、多视口校验与 Shadow DOM 采集

- 背景：第 119 轮后对「程序还需提升么」的评估确认三处直接盲区：像素相似度不证明文字完整、离线副本仍可能保留远程依赖、单视口 + light DOM 覆盖不足；用户要求「按你的思路推进，可以一次性弄完么」，本轮一次性完成 P0 三项。
- 内容一致性门：新增 `packages/core/src/util/content.ts`（归一化可见文字、字符二元组 Dice 相似度、缺失分句示例、内容快照解析）与 `packages/core/src/capture/page-content.ts`（浏览器内提取文字 + DOM 统计，含 open Shadow DOM 文本）；归档每页写 `content/page-N.json` 并在 `archive.meta.json` 的 `pages[].content` 记录路径；`verifyMirror` 对每页主视口做内容比对，`contentThreshold` 默认 95（`--content-threshold` 可调），低于阈值判失败并列出缺失示例；`mirror-report.json` 新增 `contentThreshold` / `content` / `pages[].content`。
- 离线依赖审计：归档把重写后仍保留远程 URL 且未计入 failedDownload 的去重引用写入 `archive.meta.json` 的 `remoteDeps: { count, urls }`；`verifyMirror` 对 `remoteDeps.count > 0` 判失败并列出前 3 个 URL（旧任务回退 `rewrite.htmlKeptRemote`）；报告新增 `remoteDeps`。
- 多视口：`ArchiveOptions.verifyViewports` 默认 `[375]`（`--verify-viewports 375,768|off` 可调/关闭，`--no-verify` 自动关闭）；归档每页额外抓 `shots/<width>.png` / `shots/pages/page-N-<width>.png` 并记入 `pages[].extraShots`；`verifyMirror` 逐页逐视口比对并输出 `pages[].extraViewports[]` 与 `mirror/viewports/<width>/page-N/render.png`/`diff.png`；子视口失败以 `子视口 375px：…` 进入失败列表。
- Shadow DOM：新增 `packages/core/src/capture/shadow-dom.ts`，序列化克隆树时把 open `shadowRoot` 写成 `<template shadowrootmode="open">`（支持嵌套/`delegatesFocus`），`adoptedStyleSheets` 的 `cssRules` 注入模板内 `<style>`，`document.adoptedStyleSheets` 注入克隆 `<head>`；资源/链接/内容快照遍历 `document + open shadow roots`，破图统计也逐 root 计数；closed shadowRoot 无法采集（保留在 docs/22 限制）。
- 契约/摘要/UI：`artifacts/types.ts` 扩展 `MirrorContentReport`/`MirrorRemoteDepsReport`/`MirrorViewportReport` 及 `ArchiveMetaPage.extraShots/content`、`ArchiveMetaFile.remoteDeps`、`MirrorVerifyReport.content/remoteDeps/contentThreshold`、`MirrorPageReport.extraViewports`；`artifacts/store.ts` 解析器与 `artifacts/summary.ts` 摘要同步；`web/public/app.js` 摘要卡新增「文字内容相似度 / 视口校验 / 未本地化依赖」。
- 兼容/导出：`packages/core/src/index.ts` 公共入口保持稳定（内部新模块无需 Web 深层导入）；旧任务无 `content`/`extraShots`/`remoteDeps` 时自动跳过对应新门；旧报告无新字段解析为 undefined。
- 测试：新增 `packages/core/test/content-similarity.test.ts` 5 条（归一化/相似度/缺失示例/报告字段/快照解析容错）与 `packages/core/test/mirror-r120.test.ts` 4 条（归档 extraShots+content+remoteDeps+声明式 Shadow DOM 模板与镜像校验通过；删文字即使像素阈值 0 内容门仍失败；只改坏移动端媒体查询 → 375 子视口单独失败；meta.remoteDeps 判失败并列出 URL）；扩展 `archive-artifact-contract.test.ts` 解析断言与 `web/test/mirror-summary.test.ts` 摘要字段断言；全量 **1078 条 / 96 文件**，typecheck:all 绿，check-docs **18/18**。
- 真实站点回归：`npm run kage -- archive www.baidu.com --out .test-tmp/r120-baidu --channel chrome --pages 1` → 资源 142 成功/0 失败、引用 564 全本地化、**画面 100% / 文字 100% / 视口 2/2**、破图 0/1、字体失败 0、本地请求失败 0。
- 新增文档 `docs/118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md`（编号文档 117→118 篇）；同步 README/docs/README/docs/22/docs/115/docs/116/docs/en（中英文口径与测试数）。

## 第 119 轮：文档提升二（双语文档门禁与英文补全）

- 背景：第 118 轮补齐中英文双语文档后，`docs/en/*` 未进入 `check-docs` 门禁，链接/语言切换/孤儿文档无人检查；英文侧也缺一份 docs/114 真实站点实测的完整记录。
- `scripts/check-docs.mjs` 15→18 项：新增「英文文档内链有效」（README.en.md + docs/en/*.md 相对链接全部存在）、「中英文文档语言切换互链完整」（12 对关键文档双向链接）、「docs/en 英文文档无孤儿」（除 README 外全部登记在 docs/en/README.md）；头部注释同步更新。
- 新增 `docs/en/real-site-test.md`（第116轮百度实测英文版：142/0 资源、564 引用全本地化、100% 画面、裸域名与空响应修复、边界与测试证据）；`docs/114` 顶部加 `简体中文 | English` 切换；`docs/en/README.md` 与 `README.en.md` 登记入口。
- 当前口径文档同步 15→18：docs/README 维护规则（18 项检查 + 英文新增文档流程）、docs/116、docs/en/architecture.md、docs/en/README.md、README.en.md、docs/en/real-site-test.md；新增文档 `docs/117-第119轮文档提升二-双语文档门禁与英文补全.md`；编号文档 116→117 篇。
- 无代码/测试变更：全量 **1067 条 / 94 文件**；`check-docs` **18/18** 通过；typecheck 绿。

## 第 118 轮：中英文双语文档（GitHub 通用做法）

- 背景：用户提出「出中文和英文文档，看看 GitHub 通用做法如何处理的」。调研后采用主流做法：默认 `README.md` 保持主语言（中文）+ 顶部语言切换；同级 `README.en.md` 作为英文入口；维护中的英文当前文档放 `docs/en/`，历史中文轮次记录不逐轮翻译；两套文档在同仓库内、同一 PR 同步维护，命令/路径/字段名保持原样。
- 新增英文文档：
  - `README.en.md`：项目英文入口（30 秒上手、当前实现范围、两条路线、真实站点实测、输出目录、测试、仓库布局、双语文档策略、边界）；
  - `docs/en/README.md`：英文文档中心 + 双语维护策略与中文权威对照表；
  - `docs/en/usage.md`：使用指南英文版（对应 docs/115）；
  - `docs/en/architecture.md`：架构总览英文版（对应 docs/116）；
  - `docs/en/limitations.md`：限制与边界英文摘要（对应 docs/22）。
- 语言切换：`README.md`、`docs/README.md`、`docs/115`、`docs/116`、`docs/22` 顶部加入「简体中文 | English」互链；根 README 文档表登记 `README.en.md`。
- 维护口径：`docs/en/*` 不计入编号文档数（当前口径仍 116 篇 01~116）；历史 `docs/01~116` 中文记录保持不改写；未来用户可见行为变化需同步更新中文口径文档与 `docs/en/` 对应页。
- 无代码/测试变更：全量 **1067 条 / 94 文件**；`check-docs` 15/15 通过。

## 第 117 轮：文档提升轮（使用指南 + 架构总览）

- 背景：用户要求做一轮「文档提升轮」。原 README 快速开始先讲 Web/重建与 R84 试用，镜像主路线（真实 URL 一键落地）不够显眼；docs/README「接手继续做」停在旧轮次、缺少「当前模块地图/数据流/扩展规则」的维护者总览，新使用者也没有一份从 URL 到落地镜像的完整使用指南。
- 新增 `docs/115-第117轮使用指南-从URL到落地镜像.md`：30 秒命令行上手（含裸域名 `www.baidu.com`）、Web 工作台用法、CLI 参数表、产物目录与关键字段（archive.meta/mirror-report）、什么算落地成功、FAQ（登录/交互/空响应/多页/相似度/二次开发）、两条路线选择、权威口径链接。
- 新增 `docs/116-第117轮架构总览与模块地图.md`：当前代码真实模块地图与行数（core capture/artifacts/verify/CLI + web server/http-routes/http-io/job-runner/job-state/public）、镜像主链路数据流（预检→capturePage→资源图→重写→meta→verifyMirror→summarizeArchive）、Web 请求流与恢复、测试/结构守卫地图、扩展规则表（改什么改哪里/不要做什么）、已知架构后续、推荐阅读顺序。
- 更新 `README.md`：标题下新增「30 秒上手（镜像路线，默认）」与百度实测 142/0、100% 画面入口；「快速开始」置顶镜像归档+serve 命令并补 archive 产物目录说明；文档表登记 docs/115、docs/116 并更新篇数 114→116。
- 更新 `docs/README.md`：顶部新增「零、三分钟上手」；重写「按角色选阅读路径」（第一次来/评估/改代码/接手交接）；按模块落地记录表补入镜像主路线与第109~116轮架构收敛记录；「我要接手继续做」重排为 1~14 条连续清单（最新在前）；§四维护规则补全新增文档 5 步流程；§五漂移表补 docs/115/116；页脚更新到第117轮。
- 无代码变更、无测试数变化：全量 **1067 条 / 94 文件**；`check-docs` 15/15 通过（116 篇登记唯一、最新文档登记、路径编号连续）。

## 第 116 轮：真实站点落地实测与百度修复

- 用户提问「输入 www.baidu.com 能否把网站外衣拔下来」。实测结论：可以，但首轮发现两个真实阻塞并修复。
- 修复 1（裸域名输入）：`packages/core/src/util/url.ts` 新增 `looksLikeBareHost`，`www.baidu.com` / `baidu.com/s?wd=test` / `localhost:3000` 自动补 `https://`；协议白名单与拒绝 `file://`/`javascript:`/`ftp:`/`ws:` 不变，`not-a-url` 仍按非法输入拒绝。
- 修复 2（统计像素假红）：首轮百度实测资源 142 成功/15 失败，失败均为页面脚本动态创建的 `nsclick.baidu.com/v.gif?...`（curl 验证 HTTP 200、image/gif、Content-Length: 0）。新增 `isIgnorableEmptyResponse(status, headers)`（204 或 2xx 且 Content-Length:0），`archive.ts` 网络监听跳过此类空响应，不进入资源清单/门禁；404/5xx 与 HTML 显式引用仍照常暴露。
- 真实复测（裸域名，Chrome 1440×900）：`npm run kage -- archive www.baidu.com --out .test-tmp/r116-baidu2 --channel chrome --pages 1` → 任务 `20261217021314-4b826844`；标题「百度一下，你就知道」HTTP 200、HTML 15KB；资源 **142 成功 / 0 失败 / 0 跳过**；引用 **564 处全本地化**、82 个 CSS 重写；本地镜像与原站画面相似度 **100%**（diff 0 像素、破图 0/1、字体失败 0、本地请求失败 0）；site/ 143 文件 1.19MB。
- 测试：`cssurl-url.test.ts` 新增 1 条裸域名补全；`archive-resources.test.ts` 新增 1 条空响应判定；定向 3 文件 27 条通过；全量 **1067 条 / 94 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/114-第116轮真实站点落地实测与百度修复.md`。
- 边界再次确认：默认冻结脚本，仅落地公开页面的样式与内容；登录/搜索等动态交互、验证码/强反爬页面不保证。

## 第 115 轮：core 公共入口与 Web 消费边界收敛

- 背景：docs/112 将「补 core 公共入口导出」列为后续项。Web `src/` 仍有 17 处深层导入 `../../core/src/*`，绕过 core 门面，core 内部改名会直接打断 Web；`packages/core/src/index.ts` 缺少本轮主路线（archive/verifyMirror/artifacts/preflight/url/path/mime）出口。
- `packages/core/src/index.ts` 补全公共 API：`archive`/`ArchiveOptions`/`ArchiveResult`、`runArchive`/`ArchiveRequest`、`verifyMirror`、`preflight`/`PreflightResult`/`PreflightBlock`、`summarizeArchive`、`ARCHIVE_META_FILE`/`MIRROR_REPORT_REL`/`parseMirrorReport`/`readArchiveArtifact`/`writeArchiveMeta`/`writeMirrorReport`、`export * from "./artifacts/types"`、`checkCaptureUrl`/`UrlCheckResult`、`strictRelPath`/`isInsideDir`、`contentTypeFor`。
- Web 消费边界收敛：`http-io.ts`、`job-runner.ts`、`http-routes.ts`、`server.ts`、`job-state.ts` 全部改从 `@kage/core` 导入；`packages/web/src/*.ts` 中 `../../core/src/` 深层导入清零（17→0），依赖保持单向 Web → core。
- 测试：新增 `packages/core/test/core-public-api.test.ts` 3 条（`@kage/core` 运行时出口与内部实现同引用；Web 禁止深层导入结构守卫；core 公共入口不引用 web 结构守卫）；同步更新 `mirror-summary.test.ts` 既有守卫为断言 `@kage/core` 导入与无 `core/src/` 深层引用；定向 core+Web 13 条通过；Web HTTP/生命周期/SSE 26 条通过（jobs-lifecycle 首跑遇随机端口 3659 bad port，重跑通过）；全量 **1065 条 / 94 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/113-第115轮core公共入口与Web消费边界.md`。
- 架构后续（可选）：评估归档/镜像 settle 参数差异（需真实站实测）；配置集中化；见 `docs/113` 第四节。

## 第 114 轮：Web 路由处理抽取

- 背景：docs/111 将「可拆 server.ts 路由 handle」列为后续项。server.ts 仍把约 170 行路由匹配（新建/列表/详情/SSE/files/download/静态）与任务表/订阅者/恢复逻辑混在一起。
- 新增 `packages/web/src/http-routes.ts`（207 行）：迁入 6 条路由与安全规则（POST /api/jobs 校验+建任务+emit+异步启动；GET 列表/详情；SSE 补发/订阅/终态关闭；/files/:id/* 经 safeResolve 收紧到 jobDir；download archive/rebuild 两种 zip；静态入口与克制 SPA 兜底）；导出 `HttpRouteDeps` + `handleRequest(req,res,deps)`，不持有全局状态、不 import createServer、不直接调 runPipeline。
- `Job` 完整形状（含 events/recovered）迁到 `packages/web/src/job-runner.ts`（242→253 行）供 server 与 http-routes 共用。
- `packages/web/src/server.ts`（575→406 行）：删除本地 handle；新增 `HTTP_ROUTE_DEPS` 注入任务表/订阅者/emit/snapshot/makeJobId/resolveJobDir/evictOldJobs/startPipeline/writeSse；createWebServer 调 `handleRequest(req,res,HTTP_ROUTE_DEPS)`，错误处理语义不变；清理 IncomingMessage import；保留全部兼容导出。
- 测试：新增 `packages/web/test/http-routes.test.ts` 3 条（非法 URL 400 不建任务；合法 URL 201 建任务+emit+启动；结构守卫）；定向 4 文件 26 条通过；Web 生命周期/SSE/zip/状态机 4 文件 33 条通过；全量 **1062 条 / 93 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/112-第114轮Web路由处理抽取.md`。
- 架构后续（可选）：补 core 公共入口导出；评估归档/镜像 settle 参数差异；配置集中化（收益有限）；见 `docs/112` 第四节。

## 第 113 轮：Web HTTP I/O 原语抽取

- 背景：docs/110 指出 server.ts 仍含 HTTP 路由与 I/O 细节；第 113 轮先抽无业务状态的安全/协议原语，不搬路由处理。
- 新增 `packages/web/src/http-io.ts`（91 行）：`JSON_HEADERS`/`sendJson`、`MAX_BODY_BYTES=1MB`/`HttpError`/`readBody`（超限 413）、`safeResolve`（严格落在 jobDir 内，拒绝目录穿越/绝对路径逃逸）、`decodePathComponent`（非法百分号编码返回 null）、`serveFile`（404/200 + MIME + no-store 流式响应）。
- `packages/web/src/server.ts`（646→575 行）：删除本地 I/O 原语并改为从 `http-io.js` 导入；保留 `export { safeResolve, decodePathComponent } from "./http-io.js"` 兼容导出；清理 `createReadStream`/`contentTypeFor` imports；`handle` 路由、SSE、任务表/恢复、启动逻辑原位不动。
- 测试：新增 `packages/web/test/http-io.test.ts` 4 条（safeResolve 越界/兼容导出、decodePathComponent 非法编码、readBody 1MB 上限 + HttpError(413)、sendJson 与结构守卫）；定向 3 文件 23 条通过；Web 生命周期/SSE/zip 3 文件 15 条通过；全量 **1059 条 / 92 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/111-第113轮WebHTTP原语抽取.md`。
- 架构后续（本轮未做）：可拆 server 路由 `handle`；评估归档/镜像 settle 参数差异；补 core 公共入口导出；见 `docs/111` 第四节。

## 第 112 轮：Web 任务运行器抽取

- 背景：docs/109 将「拆 web/src/server.ts 的 runner 与路由」列为下一优先级。server.ts 同时管 HTTP/SSE/任务表/恢复/静态文件与整条 runPipeline（预检→archive/capture→verifyMirror/verifyJob→S1~S4/FAILED），且运行器直接依赖模块级环境常量。
- 新增 `packages/web/src/job-runner.ts`（242 行）：迁入 `runPipeline` / `artifactRel` / `readFidelity`；新增 `JobRunnerConfig`（jobsRoot/outDirName/allowLoopback/archiveMaxPages/archiveAssetLimit）与 `RunnableJob` 形状；`runPipeline(job, cfg, emit)` 不再 import `node:http` 或读 server 常量（`KAGE_CHANNEL`/`KAGE_FLOW` 逻辑保持原样）。
- `packages/web/src/server.ts`（837→646 行）：新增 `RUNNER_CONFIG` 集中读取环境变量并调用 `runPipeline(job, RUNNER_CONFIG, emit)`；删除本地运行器/路径工具实现；保留 `export { artifactRel } from "./job-runner.js"` 兼容旧导入；清理未用 imports；HTTP 路由/SSE/任务表/恢复/静态服务不动。
- 测试：新增 `packages/web/test/job-runner.test.ts` 3 条（预检拦截非法地址的真实 S1→FAILED 推进；running=true 防重入；兼容导出 + 结构守卫）；定向 3 文件 10 条通过；Web HTTP/生命周期/SSE/状态机 4 文件 44 条通过；全量 **1055 条 / 91 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/110-第112轮Web任务运行器抽取.md`。
- 架构后续（本轮未做）：可继续拆 server 路由层；评估归档/镜像 settle 参数差异；补 core 公共入口导出；见 `docs/110` 第四节。

## 第 111 轮：页面冻结快照原语统一

- 背景：docs/107/108 后继续架构收敛。同一套「截图前准备」散落三处：`capture/archive.ts`（注入 NO_ANIM_CSS + 图片 decode + 两帧 rAF）、`verify/mirror-verify.ts`（注入 NO_ANIM_CSS + 图片 decode，**缺两帧 rAF**）、`verify/verify.ts`（注入 NO_ANIM_CSS + 图片 decode 接 settle）。任何一处顺序/步数漂移都会制造像素假差异。
- 新增 `packages/core/src/capture/page-snapshot.ts`（65 行）：`injectFreezeStyle`、`waitForImagesDecoded`、`waitForPaintFrames(page, frames=2)`、`freezePageForScreenshot(page, { injectStyle?, frames? })`；统一序列为「注入冻结样式（可关）→ 等图片 decode → 等两帧 rAF」。
- 调用方切换：
  - `capture/archive.ts`（约 812→807 行）：截图前 `freezePageForScreenshot(page)`，行为不变（仍在 outerHTML/引用收集后执行）。
  - `verify/mirror-verify.ts`：滚动/settle 前 `injectFreezeStyle(page)`（保持先冻再滚/settle）；settle 后 `freezePageForScreenshot(page, { injectStyle: false })`，图片 decode 后补齐两帧 rAF 绘制等待。
  - `verify/verify.ts`：改用 `injectFreezeStyle` + `waitForImagesDecoded`，动作与顺序不变（后面仍接 waitForSettle）。
  - `capture.ts` 保留自有注入 try/catch（需捕获失败并告警 `freeze-style-failed`），不静默吞掉。
- 测试：新增 `packages/core/test/page-snapshot.test.ts` 4 条（fake Page 验证顺序/帧数/失败吞掉 + 三处结构守卫）；定向 5 文件 25 条通过；浏览器回归 `mirror-r107` + `archive-multipage` 4 条通过（~48s）；全量 **1052 条 / 90 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/109-第111轮页面冻结快照原语统一.md`。
- 架构后续（本轮未做）：拆 `web/src/server.ts` runner/路由；评估归档与镜像校验的滚动/settle 参数差异；见 `docs/109` 第四节。

## 第 110 轮：归档资源图下载模块抽取

- 背景：第 109 轮架构收敛后，`docs/107` 将「拆 capture/archive.ts 资源图下载」列为下一优先级。`archive.ts` 同时承担浏览器抓页/多页 BFS/截图、资源图下载、引用重写与产物落盘，资源队列规则（CSS @import、JS import() 递归、assetLimit、脚本冻结、写盘容错、重试）只能靠完整浏览器归档测试覆盖。
- 抽取（新增 `packages/core/src/capture/archive-resources.ts`，383 行）：迁入 `cssResourceRefs` / `extractJsImportRefs` / `writeAssetSafely` / `fetchAttempt` / `fetchOne` 与资源下载主流程；新增 `downloadArchiveResources(input)`（输入 siteDir/finalUrl/userAgent/allowLoopback/assetLimit/keepScripts/cssLinks/inlineStyles/tasks/localRelFor/warnings/log，输出 assets/cssLocalMap/cssDownloaded）。行为保持不变（外部 CSS 先抓、空响应不写盘、CSS/JS 递归闭包、队列去重、并发 5、超上限 skipped、冻结脚本跳过 script、瞬时重试 1 次、写盘失败不抛）。
- `capture/archive.ts`（1071 → 812 行）：主流程改为调用 `downloadArchiveResources`，删除本地资源解析/下载/队列实现；保留 `export { writeAssetSafely, extractJsImportRefs } from "./archive-resources"` 兼容旧导入；页面抓取、多页 BFS、截图、引用重写、meta 写出留在原文件。
- 测试：新增 `packages/core/test/archive-resources.test.ts` 4 条（本地 HTTP fixture，不开浏览器：CSS/嵌套 @import/inline style/JS 递归闭包；冻结脚本 + assetLimit + 空 CSS 降级；纯函数解析边界；归档模块边界结构守卫）；定向 36 条通过；浏览器集成 `mirror-r107` + `archive-multipage` 4 条回归通过；全量 **1048 条 / 89 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/108-第110轮归档资源图下载模块抽取.md`。
- 架构后续（本轮未做）：拆 `web/src/server.ts` 路由/运行器、统一 archive 截图与 mirror 校验页面准备口径；见 `docs/108` 第四节。

## 第 109 轮：镜像产物契约与架构边界收敛

- 背景：用户提出「看看能否做下架构方面的提升」。架构体检发现：镜像产物 `archive.meta.json` / `mirror/mirror-report.json` 的 writer、Web 恢复解析、界面摘要三处各维护一份字段；`summarizeArchive` 门禁聚合写在 `web/src/server.ts`；`ArchiveSummary` / `IntegrityGate` 类型归 Web `job-state.ts`。第 108 轮加 `pages[]` 时三处人工同步，下次加字段容易再漏。
- 新增 core `artifacts/` 层（`packages/core/src/artifacts/`）：
  - `types.ts`：产物契约类型唯一来源（`IntegrityGate` / `ArchiveSummary` / `ArchiveGateSummary` / `ArchiveMetaFile` / `MirrorVerifyReport` / `MirrorPageReport` / `RestoredArchiveArtifact`）。
  - `summary.ts`：`summarizeArchive` 从 Web server 原样迁入（资源失败/跳过 + 画面校验失败合并门禁；`pagesChecked/pagesPassed` 口径不变）。
  - `store.ts`：统一 `ARCHIVE_META_FILE` / `MIRROR_REPORT_REL` 常量、`writeArchiveMeta` / `writeMirrorReport`、`parseMirrorReport`（不可信磁盘 JSON 归一化，非法版本/`pass` 返回 null，旧报告无 `pages` 不伪造）、`readArchiveArtifact`（原 Web 恢复逻辑 + realpath 越界守卫，返回与运行中任务同一个 `summarizeArchive` 结果）。
- writer 切换：`capture/archive.ts` 以 `ArchiveMetaFile` 标注 meta 并调用 `writeArchiveMeta`；`verify/mirror-verify.ts` 类型改为从 `artifacts/types.ts` 引入并 re-export，报告改由 `writeMirrorReport` 落盘。
- Web 瘦身：`web/src/server.ts` 1005 → 837 行，删除本地 `summarizeArchive` 与手写 `mirror-report` 解析/默认值，`restoreArchiveJob` 收敛为调用 `readArchiveArtifact`；`summarizeArchive` 从 core 导入并 re-export（旧测试导入路径不变）；`archive.meta.json` 字面量改用常量；`web/src/job-state.ts` 复合并 re-export core 的 `ArchiveSummary` / `IntegrityGate`。
- 测试：新增 `packages/core/test/archive-artifact-contract.test.ts` 6 条（门禁聚合/字段归一化/版本兼容/写盘恢复往返/旧任务兼容/损坏越界拒绝）；`packages/web/test/mirror-summary.test.ts` 新增 1 条架构守卫（共 4 条）；全量 **1044 条 / 88 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/107-第109轮镜像产物契约与架构边界收敛.md`。
- 架构后续（本轮未做）：拆 `capture/archive.ts` 资源图下载、拆 `web/src/server.ts` 路由/运行器、统一 archive 截图与 mirror 校验的页面准备口径；见 `docs/107` 第四节。

## 第 108 轮：镜像多页逐页画面校验

- 背景：第 107 轮 verifyMirror 只比对入口页，子页仅资源门禁兜底；同域多页已支持（第 103 轮），需要逐页证明「每页打开后样式/内容都和原站一致」。
- 抓取（`archive.ts`）：`capturePage()` 新增 `pageNo`，入口页存 `shots/<width>.png`、子页存 `shots/pages/page-N.png`；`PageCapture.shotRel` / `ArchiveResult.pages[].shot` / `archive.meta.json` 的 `pages[].shot` 记录截图路径；截图失败只告警不阻塞归档；meta note 增加「每页原站截图」。
- 校验（`mirror-verify.ts`）：新增 `MirrorPageReport` 与 `MirrorVerifyReport.pages[]`（version 仍为 1，顶层字段保持入口页兼容）；从 meta.pages[].shot 收集所有带截图的归档页（旧任务无 shot 自动跳过），每页独立 Page 与本地请求监听，逐页输出 render/diff（入口 `mirror/render.png`、`mirror/diff.png`；子页 `mirror/pages/page-N/render.png`、`diff.png`）；子页失败原因加 `子页 <htmlRel>：` 前缀；所有页 pass && verified 才 pass。
- 接入：CLI 多页时输出 `页面 x/y`；Web `summarizeArchive` 计算 `pagesChecked/pagesPassed`，`ArchiveSummary.mirror` 增加可选字段，恢复任务时从 mirror-report.json 恢复 pages；前端镜像摘要新增「画面校验页」卡片。
- 实测（element-plus，2026-12-16）：`.test-tmp/r108-ep/20261216162443-930a63df` 归档 2 页（zh-CN/en-US），资源 49/0、CSS 21、引用 98/0；截图 `shots/1440.png` + `shots/pages/page-2.png`；逐页校验通过，入口 99.4%、子页 99.1%（均 1440×2168），CLI 输出 `画面相似度 99.4% ... 页面 2/2`。
- 测试：新增 `packages/core/test/mirror-multipage-r108.test.ts` 2 条（两页截图+逐页通过/子页改动判失败）；`mirror-summary.test.ts` 扩展 pages 断言；全量 **1037 条 / 87 文件**、typecheck:all 绿、check-docs 15/15；新增 `docs/106-第108轮镜像多页逐页画面校验.md`。

## 第 107 轮：镜像资源补全与画面校验

- 背景：用户只关心样式和内容；镜像路线此前只有「资源下载统计 + 引用重写」门禁，缺懒加载/内联 style/SVG image/嵌套 @import 资源，也缺「原站 vs 本地镜像」的直接画面校验；用户确认「按你的思路继续推进」（① 资源补全 + ② 画面/内容校验）。
- 采集补全（`archive.ts`）：`COLLECT_RESOURCES_SCRIPT` 新增懒加载属性（img/source/video/audio 的 data-src/data-srcset/data-original/data-lazy-src/data-poster）、内联 `style` 属性 `url()`、`data-bg/data-background/data-background-image`、SVG `<image href|xlink:href>`；新增 `PERF_RESOURCES_SCRIPT` 从 performance resource entries 兜底；网络监听与 perf 兜底过滤 `xhr/fetch/eventsource/websocket/ping/beacon` 与 `other` 类型（修复 element-plus Google Analytics `/g/collect` 空响应导致资源门禁假红，实测失败 2 → 0）；`kindOfUrl` 增加 wasm/json；worker 对 `css-ref`/`.css`/`text/css` 递归解析 `cssResourceRefs` 并入队、写入 `cssLocalMap`，嵌套 `@import` 链会下载并被重写；入口页 outer 收集后冻结动画并保存 `shots/<width>.png`，`entryShot` 写入 ArchiveResult/meta。
- 重写补全（`rewrite.ts`）：`rewriteHtmlRefs` 重写 `data-src/data-original/data-lazy-src/data-poster`、`data-srcset`、全部 `style="..."` 属性里的 `url()`（属性内双引号转义 `&quot;`，否则会截断 HTML 属性——单测实测踩到）、`data-bg/data-background*`、SVG `<image href|xlink:href>`。
- 画面校验（新增 `packages/core/src/verify/mirror-verify.ts`）：`verifyMirror(jobDir)` 读取 meta/原站截图 → `serve(siteDir)` 本地 HTTP 打开镜像 → 同视口冻结动画/自动滚动/等图片字体 → 截 `mirror/render.png`、`pixelmatch` 生成 `mirror/diff.png`、统计破图/字体失败/本地请求失败 → 写 `mirror/mirror-report.json`；默认阈值 90；缺截图/meta 非法/浏览器异常不抛崩、返回 `verified=false` 报告。
- 接入：CLI `kage archive` 默认跑 `verifyMirror`（`--no-verify` 跳过）并打印 `镜像校验 ✔/✖ 通过 画面相似度 xx% 破图 x/y 字体失败 x 本地请求失败 x`；Web archive 流水线 S3 跑 `verifyMirror`，`summarizeArchive(arc, mirror)` 把画面失败并入 gate、`archive.mirror` 指标下发，恢复任务时读 `mirror-report.json`（旧任务无报告则不阻塞）；`ArchiveSummary` 新增 `mirror` 字段；`app.js` 摘要新增画面相似度/破图/字体失败/本地请求失败 4 卡片与「镜像差异图」链接，archive 通过态门禁文案更新。
- 冻结脚本（`archive.ts` / `rewrite.ts`）：对齐 example.com 时发现 outerHTML 已含 `s.js` 注入内容但脚本仍保留，本地再次执行导致 DOM 重复（页高 900→1303px、相似度 67.5%）。新增 `stripExecutableScripts()` 默认移除可执行 `<script>` 与内联 `on*` 处理器（保留 JSON-LD/模板块），`enqueue` 冻结模式跳过脚本资源下载；`ArchiveOptions.keepScripts`（CLI `--keep-scripts`）可保留交互。改后 example.com 100% 通过、element-plus 资源失败 0 / 镜像 99.4% 通过；同步更新 Web/CLI/zip 文案为样式与内容快照。
- 真实站点验证（element-plus，2026-12-16）：
  - 首次 `archive --pages 2`（`.test-tmp/r107-ep/20261216143723-930a63df`）：2 页、资源成功 103，但 Google Analytics `/g/collect` 2 条空响应把资源门禁判失败；镜像校验通过：1440×2168 相同、diffPixels 0/3,121,920、相似度 100%、图片 6 破图 0、字体失败 0、本地请求失败 0。
  - 过滤埋点后复测单页（`.test-tmp/r107-ep2/20261216143902-930a63df`）：资源成功 104 / 失败 0、CSS 文件 22（嵌套 CSS 链被处理）、镜像校验 100% 通过。
  - 冻结脚本后复测：example.com（`.test-tmp/r107-ex3/20261216145604-b559c7ed`）资源 0/0、镜像 100% 通过（1440×900）；element-plus（`.test-tmp/r107-ep4/20261216145615-930a63df`）资源 46/0、CSS 22、镜像 99.4% 通过（1440×2168）。
- 测试：新增 `packages/core/test/mirror-r107.test.ts` 2 条（嵌套 @import/内联 style/data-src/SVG image 补全 + 默认冻结脚本/keepScripts + 入口截图；verifyMirror 忠实副本通过、删除嵌套 CSS 后判失败）；新增 `rewrite.test.ts` 1 条 `stripExecutableScripts` 单测；新增 `packages/web/test/mirror-summary.test.ts` 3 条（mirror 通过/失败/旧任务兼容）；全量 **1035 条 / 86 文件**（上一轮旧口径 1028 实际为 1029，本轮 +6）、typecheck:all 绿、check-docs 15/15；新增 `docs/105-第107轮镜像资源补全与画面校验.md`。

## 第 106 轮：SVG 图形原语与定义元素还原

- 背景：第 105 轮更正后重建门禁已通过，但 `docs/22` 仍有真实缺口——直译器只对 `svg/path/g` 输出真标签，采集到的 `rect/circle/ellipse/polygon/use/defs/clipPath/渐变/stop` 都退化成不渲染的 `div`；用户「继续」。
- IR/采集：`NodeSchema` 新增可选 `svgAttrs`（白名单属性，points≤8000、其余≤500、id≤100）；`script.ts` 对 SVG 命名空间元素采集几何/引用/定义属性（rect/circle/ellipse/line/polyline/polygon/use/defs/clipPath/mask/symbol/pattern/filter/linearGradient/radialGradient/stop + transform/clip-path/fill-rule/stroke-linecap 等），`href` 仅接受 `#...`（含 xlink:href 回退），stop 颜色/透明度与绘制细节从 computed style 补齐；所有 SVG 图形元素（不再仅 path）采集 computed fill/stroke/strokeWidth；SVG 元素不再因「零尺寸无文字」被采集跳过。
- 剪枝/直译：`isPaintless()` 对 svgAttrs 非空节点返回 false；`renderTagOf()` 映射 SVG 规范标签并按关键几何属性判定（缺属性回退 div，use 仅安全 `#` href）；`renderExtraAttrs()` 新增读侧白名单 `renderSvgAttrs()`（拒引号/尖括号/非 # href/非 url(#id) 的 clip-path/mask/filter）；图形标签统一补 fill/stroke/stroke-width；`svg` 的 viewBox 不再与 svgAttrs 重复；非 `<svg>` 的 SVG 图形/定义标签不走 HTML 盒模型 CSS（避免 CSS width/height 覆盖 SVG 几何属性），path/g 维持原输出。
- 顺带修复：子目录路由入口（`zh-CN/index.html`）重跑 `kage build` 覆盖备份时 `.prev/out/zh-CN` 父目录未创建导致 ENOENT；改为对备份目标路径父目录递归 mkdir。
- 真实站点验证（重新采集 element-plus，2026-12-16，新任务 `.test-tmp/r106-ep/20261216112322-930a63df`）：266 节点、直译 253 元素、双抓一致通过；像素 99.5（差异 14,666/3,121,920，0.47%）、综合 89（视觉 0.988 / 结构 0.760）、内容门禁通过（文字 37/37、图片 5/5、SVG 12/12 空壳 0）；新产物含 rect 20、circle 8、defs 3、clipPath 2、path 83、svg 12，clipPath 内 rect 与 `clip-path="url(#...)"` 可用；重跑 build 备份成功且无 viewBox 重复。
- 验证：新增 `svg-primitives.test.ts` 4 条（结构/安全过滤/剪枝/子目录备份）；`capture-script.test.ts` +1 条 SVG 采集浏览器测试；全量 **1028 条 / 84 文件** 通过；typecheck:all 绿；check-docs 15/15；新增 `docs/104-第106轮SVG图形原语与定义元素还原.md`，docs/103 加第 106 轮校订补注。

## 第 105 轮：子目录入口引用校验修复与旧产物误归因更正

- 背景：继续核查第 104 轮复测结果时发现，apple / element-plus / vuejs 三个任务里的 `out/index.html` 早于 R81（`z-index` 堆叠嵌套）与第 104 轮 SVG 嵌套修复（apple `out/` 写于 12-06 12:33，`out-r81` 写于 17:38；旧 `out` 的 footer 子节点被拍平到兄弟层，才被 `box-67` 的 z-index:1 盖住）。第 104 轮 `verifyJob` 只重渲染既有 `out/`，没有重新直译 `capture.json`，因此把旧产物症状误归因给了当前直译器。
- 用当前代码重新直译（`runBuild({ flow: true, outSuffix: "-r105" })` + `verifyJob({ outDirName: "out-r105" })`）后：apple 99.7/95.2、门禁通过（文字 87/87、图片 12/12、SVG 32/32 空壳 0、伪元素缺失 0、资源缺失 0）；element-plus 99.4/86.1、文字 37/37、图片 5/5、SVG 12/12 空壳 0；vuejs 99.1/98.0、门禁通过（文字 66/66、图片 38/38、SVG 78/78 空壳 0）。
- 修复 element-plus 重跑后暴露的真实 bug：`verify.ts` 的内容门禁资源检查调用 `checkRefs(outDir, path.basename(htmlPath), cssRel)`，对路由入口在子目录的站点（`/zh-CN/` → `zh-CN/index.html`）会去查不存在的 `out/index.html`，固定误报 `entry:index.html 不存在`（「资源引用缺失 1 个」）。改为传 `path.relative(outDir, htmlPath)` 并统一 `/` 分隔的入口相对路径，复测 element-plus 门禁通过（资源缺失 0）。
- 测试：`verify-content-gate.test.ts` 新增第 4 条浏览器口径测试「子目录路由的入口 HTML 按相对 outDir 路径检查资源」（manifest 指向 `zh-CN/index.html`、引用 `../assets/logo.png`，断言 `contentGate.asset.missing === 0`、`issues.asset === 0` 且门禁通过）；该文件 4/4 通过，全量 **1023 条 / 83 文件**、`typecheck:all` 绿、`check-docs` 15/15。
- 文档：新增 `docs/103-第105轮子目录入口校验与旧产物误归因更正.md`；`docs/102` 与 `docs/100` 加第 105 轮更正补注；`docs/22`、根 `README.md`、`docs/README.md` 同步当前口径、篇数 102→103、`verify.ts:522-523` → `verify.ts:527-528`；`check-docs` 增加旧结论 STALE 规则。

## 第 104 轮：内容完整性门禁校准（version 2）

- 背景：第 102 轮内容门禁第一版实测有三处口径错位——① 直译器把伪元素落地为 `<span data-pseudo>` DOM 节点，verify 只数原生 `::before/::after` computed content，导致 runoob 35 个已渲染图标被判 0（误报）；② 文字用 `body.innerText` 比对，不判断遮挡，apple 页脚整块被不透明背景层 `box-67`（z-index:1）盖住仍判 95/95「全在」（漏报）；③ SVG 只数 `<svg>` 标签数量，element-plus 首屏 5 个主插画 SVG 存在但 0 个图形子节点被放行（漏报）。
- `content-gate.ts` 升 version 2：`RenderedSignals` 新增 `emptySvgs?`，`svg` 报告新增 `empty`，空壳失败项；`text` 定义改为可见且未被不透明层遮挡的文字；`pseudos` 定义改为可见 `[data-pseudo]` 落地节点 + 未带 data-pseudo 的原生伪元素；源站文字清单过滤 `visHidden`、visually-hidden/sr-only/skip-link 等读屏 class、≤2px 盒子、画布 `scrollWidth×scrollHeight` 之外的离屏节点（新增可选 `canvas` 输入，verify 传源站滚动尺寸）。
- `verify.ts` 新增 `VISIBLE_TEXT_SCRIPT`（字符串 evaluate）：逐文本节点查祖先 display/visibility/opacity → Range.getClientRects → 滚动到视口等一帧 → `elementsFromPoint` 命中栈找相关元素 → 只把真正会绘制内容的元素（媒体/非透明背景/背景图/边框/阴影/滤镜）当遮挡物；临时注入 `*{pointer-events:auto!important}` 后移除并恢复滚动。计数 evaluate 更新伪元素（先数可见 data-pseudo，再数原生）与 `emptySvgs`（可见且无图形子节点的 svg）。
- 实测重测（2026-12-16）：apple 99.3 → 失败（文字缺失 56/87 页尾、空壳 SVG 3）；element-plus 98.2 → 失败（空壳 SVG 5、资源引用缺失 1，文字 37/37）；runoob 99.0 → **通过**（文字 368/368、data-pseudo 35/35）；vuejs 98.9 → 通过。
- 直译器 SVG 子节点嵌套修复：新门禁让 Web e2e 的 example.com rebuild 暴露 `<svg></svg><path>` 拍平问题——`isNested()` 增加父节点为 `<svg>` 强制嵌套，`renderTagOf` 支持 `g` 输出真 `<g>`，example.com 书本 SVG 图标恢复且 rebuild 门禁通过。
- 验证：`content-gate.test.ts` 12 条（+2 空壳/读屏与离屏过滤）；新增 `verify-content-gate.test.ts` 3 条浏览器口径（遮挡文字/透明覆盖/data-pseudo、原生伪元素、空壳 SVG）；`transpile.test.ts` +1 条 SVG 嵌套；全量 **1022 条 / 83 文件**；typecheck 绿；`check-docs` 15/15；Web e2e 3 条通过（archive 7.7s / rebuild 15.8s）；新增 `docs/102-第104轮内容完整性门禁校准.md`，docs/100 加第 104 轮补注。

## 第 103 轮：同域多页镜像抓取

- 背景：第 102 轮把 archive 提为 Web 默认主路线后仍只抓入口页（站内链接指回原站），资源上限 400；用户「继续推进吧」。
- `archive()` 新增 `maxPages`（1~50，默认 1 保持 CLI 旧行为）：抽出 `capturePage()`（每页 goto→networkidle→字体→滚动→settle→outerHTML→资源引用→同源链接），入口页保留 `warmRouteChunks`，后续页按同源 `<a href>` 做 BFS；按 `origin+pathname` 去重（忽略 query/hash），子页面 4xx/异常跳过并记 warning，达到上限写 warning 报剩余未抓链接数。
- 多页链接本地化：`registerPageAliases()` 登记精确 URL / 去 query / 补去尾斜杠 / `/ ↔ /index.html` 等别名；`rewriteAnchorHrefs()` 加可选 `pageMap`，已抓页面互链改相对路径，未抓同源页面仍指回原站并计入 `anchorsToOrigin`。
- 多页资源并集处理；inline `<style>` 用所在页面 URL 作 base；修复测试暴露的两个旧问题：① `<link rel=stylesheet>` URL 同时进 CSS 单独抓取与资源队列，重复下载被去重成 `style~hash.css` 覆盖 assetMap —— 资源队列跳过 CSS 链接 URL；② CSS 抓取成功未记入 assets 导致 assetMap 查不到样式 URL —— CSS 成功/失败都记入 assets。
- 元数据与返回值：`archive.meta.json` 与 `ArchiveResult` 新增 `pages[]` / `pageCount`；入口 `htmlRel` 仍为第一页。
- CLI/Web：`kage archive --pages N`（`util/args.ts` 认领 pages 旗标；非法值报错）；Web 镜像默认 `KAGE_ARCHIVE_MAX_PAGES=6`、`KAGE_ARCHIVE_ASSET_LIMIT=800`（可环境变量覆盖），进度/摘要/结果页新增「页面数」，重启恢复读 `pageCount`。
- 验证：新增 `archive-multipage.test.ts` 2 条（本地临时多页站：`maxPages=3` 顺序 index→a→b、c 超限指回原站、`anchorsLocalized=4/anchorsToOrigin=1`、资源 ok、meta pageCount=3；默认 1 页保持旧行为）；CLI `archive example.com --pages 2` 输出「页面 1」；Web e2e archive 7.2s / rebuild 15.9s、UI 18 条通过；全量 **1016 条 / 82 文件**；core+web typecheck 绿；`check-docs` 15/15；新增 `docs/101-第103轮同域多页镜像抓取.md`。

## 第 102 轮：镜像影分身主路线与内容完整性门禁

- 背景实测（现场跑 runoob.com 并回看归档任务）：`runoob` 像素 99 / 综合 96.7 但 logo 糊、搜索框占位与 35 个图标字体丢失；apple 99.3 却缺整块页脚链接与多段说明文字；element-plus 98.2 却首屏整幅主插画空白。根因：像素分按面积算差异、Web 只走无 JS 的反推重建、`kage archive` 只在 CLI。
- 内容完整性硬门：新增 `packages/core/src/verify/content-gate.ts`（纯函数），`verifyJob` 采集产物渲染信号并写入 `report.json` 的 `contentGate`；判据五项——源站直接文字段逐段存在、产物加载成功 `<img>` 数 ≥ 源站、`<svg>` 数 ≥ 源站、伪元素 content 元素数 ≥ 源站、`checkRefs` 缺失 = 0；缺字按 regions 归因。首版漏了伪元素维度，runoob 被放行；对照截图发现 35 个图标字体（`::before`）后补上，runoob 被准确拦住。
- 门禁落地：CLI `all` 打印「内容完整性门禁 ✔/✖」，像素过 75 但门禁未通过时退出码 5；Web 结果页顶部加门禁条（未通过红色列失败项），综合评分角标由「优秀」改「未通过」并标红；`report.score` 口径不变（旧基线不动）。
- 镜像主路线接入 Web：`pipeline/index.ts` 新增 `runArchive()`；`archive.ts` 支持预分配 `jobId` 与环回试用；`POST /api/jobs` 新增 `mode: "archive" | "rebuild"`，不传默认 **archive**，非法值 400；首页加「生成方式」单选（镜像影分身推荐 / 可编辑重建）。镜像流水线 S1 实时进度 → S3 完整性检查（资源失败/超限跳过即未通过）→ S4 返回 `gate` 与 `archive` 摘要、无像素分；界面隐藏评分/对照区，展示「镜像副本信息」；入口 `site/<htmlRel>` 走 `/files/:id/site/...` HTTP 预览；下载 zip 打包 `site/` 并提示用 `python -m http.server` 打开（不能再双击）；重启磁盘恢复支持镜像任务（`archive.meta.json` + 入口校验）。
- 定位修正：`feasibility.ts` 建议与 Web 文案改为「优先镜像影分身；可编辑重建以完整性门禁为准」。
- 验证：runoob 改后 `内容完整性门禁 ✖ 伪元素/图标内容缺失：源站 35 个，产物渲染 0 个`，退出码 5；example.com 门禁通过退出码 0；Web e2e 默认 archive 7.7s 通过（含重启恢复）、显式 rebuild 17.0s 通过（带 gate）；新增 15 条测试（content-gate 纯函数 10、zip 镜像说明 1、UI 2、Web e2e 2），全量 **1014 条 / 81 文件**通过；core+web typecheck 绿；`check-docs` 15/15；新增 `docs/100-第102轮镜像主路线与内容完整性门禁.md`。
- 同时修正被本轮代码下移的行号锚点：`verify.ts:385-386` → `verify.ts:407-408`（docs/22 §四与 §四未销账清单）。
- 校验器修三位编号：`check-docs` 多处把文档编号写死 `{2}`（`docs/100` 被判不存在、最新一轮匹配不到），改为 `{2,3}` 并按 `^\d+` 取编号；`check-docs` 15/15 重新 PASS。
- **第 104 轮更正**：本轮第一版门禁的实测结论有误——runoob 的 35 个图标实际已落地为 `span[data-pseudo]`，旧版只数原生 computed pseudo 造成误报（v2 通过 35/35）；apple 页脚被不透明背景层盖住但 innerText 仍包含，旧版漏报；element-plus 首屏 5 个主插画 SVG 是 0 图形子节点空壳，旧版只看 svg 数量放行。详见第 104 轮记录与 `docs/102`。

## 第 101 轮：文档与实况对齐

- 拉取核实：`git pull --ff-only` 返回 `Already up to date`，`HEAD == origin/master == 8fdb564`（第 100 轮）；对齐对象是文档声明与代码实况，不是分支。工作区只有未跟踪的 `.test-tmp/`。
- 现状复核：98 篇文档（本轮新增 `docs/99` 后 99 篇）、63 个源文件、999 单测 / 80 文件；改前 `npm run check-docs` 14/14 PASS。
- 漂移 1：根 README「采集交互状态」仍写「❌ 未做（只采静态快照）」，`docs/22` §一/§四仍写动态交互完全不支持、不采展开状态——但 R91 起已支持显式 `aria-controls` 折叠面板（R96 补采受控隐藏面板并标 `toggleHidden`，R97 子节点随面板显隐，R100 面板内混排文字恢复，见 `docs/98` 与 `toggle.ts`）。三处改为「仅显式折叠面板部分支持」，hover / Tab / 表单等仍列为不支持。
- 漂移 2：根 README 开头「剩余边界」仍写「apple 84%」与「交互不做」——当前 apple 保真 90%（R87 已改过口径，此处漏改）；改为 90% 并收窄交互表述。
- 漂移 3：根 README「关键设计取舍」写死「不还原交互」——补上折叠面板例外（只切可见性，不重排布局）。
- 漂移 4：`docs/22` §三「评分怎么读」未登记 R91/R98/R99 新增且不参与打分的报告字段（`pageChecks`、`keyText`、`diffPixels/totalPixels`、`determinism`）——补说明，避免当评分项或把缺失字段当 0。
- 漂移 5：`docs/22` §四与 CHANGELOG §四的行号锚点 `verify.ts:381-382` 失效（R98/R99 给 `verify.ts` 加字段后下移到 **385-386**）——已改。
- 漂移 6：三处页脚停在旧轮（`docs/22` 第 87 轮，`docs/README` 与 `CHANGELOG` 第 93 轮，正文已有第 96~100 轮）——统一更新到第 101 轮。
- 漂移 7：`docs/98` 写「采集阶段跳过的 display:none 子树无法由切换脚本还原」——R96 已补采**受控**隐藏面板，仍跳过的是非受控 `display:none`；按维护规则加第 101 轮校订批注，不改写原文。
- 校验器补强：第 13 项原先拿 `## 第 n 轮` 的 n 比对轮次表**首列表序号**；第 92 轮起表序号 ≠ 轮次号（表 95=第 92 轮……表 101=第 100 轮），数字巧合让缺行/错位也能 PASS，且 `gap` 算了却从未判。第 13 项收窄为「表序号连续不重复 + 最新文档有登记」并补上 `gap` 判定；新增第 15 项「变更史章节与轮次表逐轮对应」（提交标题/阶段列须有且只有一行同轮标记）。
- 新增 `docs/99-第101轮文档与实况对齐.md`，同步根 README 文档索引、`docs/README` 索引/最新一轮/接手路径（重排 1~19）与篇数声明 98→99；`check-docs` 第 3 项加 6 条 STALE 规则防旧说法回流。

## 第 100 轮：折叠面板内混排文字恢复

- 第96/97轮遗留：折叠面板内「直接文字 + 子元素混排」时面板没有 `node.text`，直接文字丢失（复现：面板文案只剩「点我」，前文「隐藏的面板内容」消失）。
- 根因：第96轮把 `toggleHidden` 面板排除出 flow 推断，面板走普通渲染分支；普通分支对混排不记 `text`，直接文字就丢了。实测允许 `toggleHidden` 面板走 flow 后文字完整还原且子节点仍在面板内、初始仍隐藏。
- 改动：`layout.ts` 去掉 flow 推断对 `toggleHidden` 的排除（保留 flex 排除）；`transpile.ts` 的 `renderFlowNode` 补发 `toggleHidden` 面板的 `display:none`（初始隐藏不依赖脚本）。
- 新增 1 条端到端测试（混排面板走 flow、展开后文字完整、链接在面板内）；变异「重新加回 flow 排除」后该测试变红。单测 998→999（80 文件）。

## 第 99 轮：报告落盘整页差异与双渲染确定性

- 规划第五节第 2 条「让报告可解释」：报告需留存整页差异像素、视觉分、综合分、区域明细与双渲染返回值。
- 实测缺口：`report.json` 只有分数/区域/measuredAt，整页 `diffPixels`/`totalPixels` 与 `determinism` 只存在于 `VerifyResult`，未落盘。
- `verify.ts` 把确定性自检提前到写报告之前，并在 `report.json` 补 `diffPixels`、`totalPixels`、`determinism`（未开自检时为 null，不编造）。
- 新增 1 条测试校验落盘字段与 `VerifyResult` 一致；单测 997→998（80 文件）。同步 README 计数与文件数（79→80）。

## 第 98 轮：关键文字存在性检查（负例落地）

- 规划第五节第 3 条未落地项：负例「删除关键标题但全页得分仍可能很高」。
- 实测：删掉试用样例 `north` 的 h1「一条旧街，如何重新连接社区生活」后，整页像素分仍 99（几乎完美），文字保真 91.98% 高于 85% 阈值，`deficits` 仍为空——现有验收无法单独报出标题缺失。
- 新增 `verify/key-text.ts` 纯函数：从源站 IR 提取 h1/h2 标题文字，核对是否仍出现在产物渲染后的 `innerText`（已反映真实可见性），输出 `{total, missing, missingItems}`，不参与还原度打分。
- `verifyJob` 在渲染产物时取 `innerText` 并写入 `report.keyText`；评分页 `showPageChecks` 在关键标题缺失时单独提醒（含缺失文字），旧报告无该字段时不显示。
- 新增 5 条纯函数单测 + 1 条 UI 断言，单测 991→997（80 文件）。负例实测：good 0 缺失、bad 1 缺失且文字正确。

## 第 97 轮：折叠面板子节点随面板显隐

- 上轮遗留复现：受控隐藏面板内的子节点（`<a>`/`<span>`）未嵌套进面板，被平铺到 `#kage-root`——`direct-text` 场景下链接一打开就可见（`link=true`），不随面板收起隐藏。
- 生成端：`isNested` 增加判据「节点与父节点均为 `toggleHidden` → 必须嵌套在面板内」；`planLayout` 的 flex 与 flow 推断都排除 `toggleHidden` 面板，避免其子项被收拢重排（面板内几何由相对面板的绝对定位保持）。
- 新增 1 条测试（初始不可见/展开可见/收起隐藏 + DOM 在面板内），单测 990→991（79 文件）；变异 `inTogglePanel` 判据后该测试变红，证明断言有效。

## 第 96 轮：折叠面板隐藏内容补采

- 探查确认：显式折叠按钮（有 id + aria-controls + 合法 aria-expanded）控制的 `display:none` 面板在采集阶段被整棵跳过，产物里按钮在、面板节点为 0（真实采集→生成端到端复现）。
- 采集端：`walk` 遇到此类受控隐藏面板时临时设 `display:block !important` 采到内容与几何，采完恢复原 `display`；节点标 `toggleHidden`，子节点继承同名标记。非受控 `display:none` 仍整棵跳过（既有测试不变）。
- 生成端：`toggleHidden` 且为控制目标的面板初始输出 `display:none`；布局推断的 flow 集合排除 `toggleHidden`，避免临时展开态触发重排；切换脚本初始化读计算样式，展开时覆盖类规则里的 `display:none`。
- 新增 4 条测试（采集补采 3 条 + 生成端到端 1 条），单测 986→990（79 文件）。

## 第 93 轮：最近任务显式失败原因

- 起因：最近任务行只有一个「失败」标签，用户必须点进去才知道为什么失败；可重跑的任务与需要先改地址的任务在列表上无法区分。
- 前端列表新增两处：失败原因压缩空白后截断到 60 字直接显示（长原因不撑高行高），以及仅在「非采集阶段失败」时标「可重试」——判据与页内「重试」按钮一致（`CAPTURE_FAILED` 先回输入页改地址）。
- 摘要逻辑收敛为 `scripts/lib/recent-summary.mjs` 纯函数并配 6 条单测；前端仍保持零构建单文件脚本，保留一份同步实现（浏览器普通 `<script>` 不能 import 模块，首版尝试 `type="module"` 当时 14 条界面测试全失败，已回退）。
- 新增 1 条浏览器断言：原因换行被压平、构建失败标可重试、采集失败不标。全量 79 文件 986 测试通过。

## 第 92 轮：文档颗粒度对齐

- 拉取核实：`HEAD == origin/master == 5dd0a32`，无新提交；对齐对象是文档声明与代码实况，不是分支。
- 变更索引表漏登记 R89–R91 三行：本次补齐。此前索引停在 R88，而门禁 12/12 全绿 —— 校验器只查「章节是否存在、测试数是否相等」，不查「每轮是否进了索引表」，与第 75/87 轮同形（判据只覆盖已知事故形态）。
- `docs/README.md`「最新一轮」仍指向 `97-第88轮`、页脚停在 2026-12-08 第 88 轮：改为指向 `98-第91轮`，页脚更新到第 92 轮；「我要接手继续做」补回漏掉的 `96-第87轮` 并修正重复编号。
- 新增 `docs/98-第91轮折叠组件与静态检查.md`：此前 R90/R91 只有 CHANGELOG 段落、没有轮次文档，而 `docs/README` 已把它当作最新一篇。内容按 `toggle.ts` / `page-checks.ts` 源码逐条重建，不补写未记录的数字。
- `check-docs` 新增第 13 项「变更史章节与索引表一致」：`## R<n>` / `## 第<n>轮` 章节必须各有一行当前索引、序号连续不重复，「最新一轮」必须指向 docs 编号最大的一篇。
- `check-docs` 新增第 14 项「接手阅读路径编号连续」：本轮补回漏登的 96 后，后面 `11~13` 没重排，出现两个 14；该项按「第 i 条必须编号 i」判定（只看链接有效性查不出重复）。
- 两个新判据都做过负向注入：删索引末行、删索引中段行、把「最新一轮」改回 97、制造重复编号，各自 exit 1；恢复后逐字节一致并重新变绿。首版第 13 项用 `rows.length` 做末位基准，被删行一起带偏而假绿，改为以「索引末行指向的文档编号必须等于 docs 最大编号」为独立基准。
- 顺带修测试脆弱点：`sse` / `jobs-lifecycle` / `pipeline-e2e` 三条测试直接把系统随机端口拼进地址，撞上 Fetch 受限端口就整组失败（本轮全量跑曾 5 条 SSE 红、单独复跑全绿）。三条统一改用已有的 `startTestListener`（坏端口自动重新分配），与 `http.test.ts` 一致。
- 复核已成立的部分：CLI 8 个子命令在 `cli.ts` 都有分支、`package.json` 18 个脚本与 README 命令表一致、README 目录 62 个源文件全登记。

## 第 91 轮补强：静态功能检查收口

- 检查从「只跑文件源」改为文件源与 http 源都跑，跨域资源 404 能被算进图片/链接统计。
- 判定逻辑抽到 `verify/page-checks.ts`（纯函数）：只认非负整数、缺失数不超过总数、含源站对照字段；前端不再各写一套。
- 评分页把「链接齐全 / 图片全部加载」也明确写出来，只有真异常才标红，避免大幅数字被误读为告警。

## 第 91 轮：折叠组件与静态检查

- 采集端记录 `aria-controls` 与 `aria-expanded`；仅当元素同时具备 id、`aria-controls` 和合法布尔值时认定为折叠触发器，不推断 `:hover` / `:focus`。
- 产物输出最小内联脚本，用事件委托切换被控面板的可见性并同步 `aria-expanded`；无标记页面不生成脚本。被折起而判为无绘制的面板不再被剪掉。
- 用 `display` 而非 `hidden` 控制收起：产物是绝对定位复刻，容器自带 `display` 声明会覆盖 `hidden` 的 UA 样式。
- 评分页新增静态检查区：页内目标缺失、未加载图片、表单与按钮数量对比；只有静态统计，不代表交互可用。
- 验证：折叠单元 4 条、离线点击收起/展开浏览器回归、真实产物页内链接从 9 个源站地址变为 9 个本地目标。

## 2026-12-13 工作台静态检查

- 评分时记录页内目标缺失数、其他未访问链接数、未加载的 img 数，以及采集节点和产物中的 form、button 标签数。结果保存在 report.json 的可选 pageChecks 字段，不改变还原度分数。
- 评分页突出显示缺少目标、图片未加载及控件数量减少。统计包含隐藏标签，不检测脚本事件、可点击性或服务端行为。旧报告缺少记录时提示重新生成。

## 2026-12-13：工作台输入、长页对照与交付

- 首屏增加示例地址填入、原站与分身截图切换、提交反馈和就近报错。最近任务显示跨日日期，键盘浏览时避免刷新打断焦点。
- 评分页通过同一滚动区域查看原站、分身、拖动对比及差异图。分数相同时不标记较低项。部分图片不可用时停用对应视图，预览与下载仍可用。
- 下载页根据产物路径提示解压入口，返回评分页保留对照位置。新增 3 条浏览器测试，覆盖窄屏、长截图与缺图状态。

## 2026-12-10：产物功能可用性推进

- 修复同页目录链接跳回源站：只在最终页面的origin/path/query相同且目标domId存在时本地化，生成零尺寸定位锚点；跨页、不同查询、mailto保持原语义。定位锚点独立于剪枝树，避免无绘制容器目标被剪掉。
- 两实际产物共14个目录/页内链接，以离线鼠标点击和Enter逐项执行，28次跳转通过。长正文对应滚动位置952/1372/2057/2464px；mailto保留。新增真实浏览器回归，测试数966→967。
- 动态功能对照：自有源页菜单展开和表单提交可用，静态产物不保留JS事件与输入表单行为，判定不支持而非通过；本轮没有假造动态逻辑。

## 2026-12-10：模拟用户端到端复测

- 从真实工作台执行两份授权样例与 example.com：输入、生成、评分、预览、下载解压、改标题链接、异地断网打开、移动工作台、重建备份、服务生命周期重启。最终15项操作检查通过；两样例生成15.539/16.336秒，综合均99.3，example.com含下载16.582秒、综合99.7。
- 首轮12通过/3失败，定位并修复Web未传递KAGE_JOBS_ROOT、预检跨秒后采集重新生成任务ID两项缺陷。现在Web将根目录与已分配ID传至采集层；真实pipeline回归增加磁盘路径及重启恢复断言。全量76文件966测试、文档12/12通过。
- 验收边界：静态阅读和修改交付可用；目录链接仍指源站绝对地址，不代表离线导航通过；重建备份由生产构建入口验证，不是工作台一键恢复；代理模拟不替代真人接受度。修复未提交时的结果针对d2121c1加本次工作区改动。

## R89：工作台状态展示纠正

- 浏览器先红后绿复现三处缺陷：失败步骤按“已结束”计数导致比对失败仍为 100%（重复步骤甚至 133%）；合法等级“可用”错用红色低分样式；上一任务单屏跳过标记污染下一多屏任务。
- 失败进度只统计成功步骤，并限制在 8～99%；正常采集/构建成功、比对失败显示 67%，百分比与 ARIA 同步。“可用”归中等级样式；每份快照独立设置报告跳过状态。
- 新增 3 条真实浏览器回归，UI 测试 8→11，当前单测计数 963→966（76 文件）。不改 R88 布局、服务端或评分算法；未跟踪 `docs/ui/_crop/` 保持原样。
- 发现文档门禁内部 `npx vitest` 执行失败仍按 PASS 跳过计数核验：改为 Node 直接执行本地 vitest 入口，执行/解析失败一律 FAIL，不再以跳过冒充通过。
- 交叉审查补齐失败进度 8%/33%/67%/99% 边界，修正“成功步骤”注释；校正 docs/97 对未知 structure 的误述（实际显示“—”，并非隐藏）。

## R88：工作台视觉重做

- 起因：用户「帮我好好设计一下这个程序的外在」，随后「感觉还是不够惊艳」。只改 `packages/web/public/` 三个文件（index.html / style.css / app.js），不碰状态机与服务端。
- 视觉系统：深色仪器台（`#0a0d11`）+ 玉色（`#46d9a2`）+ 等宽读数；背景为极淡工程网格 + 顶部辉光；标题 `clamp(32px, 4.4vw, 52px)`；圆角 8/12/16；动效统一 `cubic-bezier(.2,.7,.2,1)`，`prefers-reduced-motion` 下全部静止。
- 三个记忆点：① 首屏「分身铸造台」——两帧同一副骨架，后帧漂移（源）、前帧扫描光带（分身）；② 运行屏「扫描台」——浏览器框 + 骨架块 + 扫描光带，失败时收起；③ 评分屏「灯箱」——原站/分身**可拖动擦除对比**（透明 range 驱动 CSS 变量 `--x`，`clip-path` 裁切），差异图移到下方横条。
- 信息补全：进度百分比 + `aria-valuenow`；失败时百分比与 eyebrow 转珊瑚色；步骤行加 running/done/fail 状态点；采集报告加「采集耗时」「任务 ID」；最近任务加时间；只在真正换屏时回到页首；`document.title` 跟随状态。
- 契约保持：`app.js` 依赖的所有 id 与 `hidden` 语义不变；服务端文本仍走 `textContent`；未知分项（pixel/structure 为 null）仍不显示、不冒充 0。
- 测试：新增 2 条（灯箱拖动改 `--x`、失败收起扫描台），`ui.test` 6 → 8；全量 **961 → 963** / 76 文件。
- 未做：浅色主题（单主题，不跟随系统）；不引入外部字体/图标/框架，`verify-offline` 门不变。

## R87：文档与实况对齐

- 起因：用户「先拉取，对齐颗粒度」。`HEAD == origin/master == 54349cc`，无新提交可拉；对齐对象是**文档口径与代码实况**，不是分支。
- 逐条核对 README 目录树、CLI 命令表、e2e 基线、单测数、`docs/22` 页脚、`fixtures/regression.json` 说明与 CHANGELOG 轮次表。实测 `npm test` 961 通过 / 76 文件（与文档一致），`check-docs` 11/11 PASS —— 但目录树漏了 25 个源文件照样全绿。
- README 目录树补全：35 → **60 个源文件全部登记**（漏的 25 个：capture 7、codegen 1、plan 1、util 9、verify 7）；`cli.ts` 命令表 5 → **10 条**（补 archive/serve/diff/health/plan）；`server.ts` 改为「6 条路由（含 SSE）」。
- 清掉三处**停在旧轮**的结论：① README 的 people 移动端告警仍写「下一轮优先验证截图与 DOM 一致性采集方案」→ R79 已修（冻结 JS 轮播，三次 95.8、极差 0.0，`docs/88`）；② `fixtures/regression.json` 的 note 仍写「跨轮播帧告警保留」→ 同步为已修；③ README「下一步」写「apple 类站点 84% 的剩余缺口」→ 当前保真 **90%**，84% 是 R27 当时值。
- `docs/22` 页脚从第 84 轮 → 第 87 轮（正文早已含 R86 内容）；限制 B 加校订批注（84% → 90%），原文保留为 R27 留痕。
- `check-docs` 加**第 12 项**：README 目录必须**覆盖** `packages/{core,web}/src` 全部 `.ts` 且每文件恰好一次（集合口径）。原第 4 项只查「列出的文件存在」，不查「该列的有没有列」——与第 75 轮「判据按已知事故形态写」同形，这次换成完整性口径。
- 文档篇数 95 → 96（新增 `docs/96`）；README 测试命令补 `verify-offline` 零外联门。

## R86：重启恢复已完成任务

- 修复 R84 实证的最近任务重启丢失：监听端口前从完整磁盘产物恢复 S4 任务，列表、详情、预览和下载继续使用既有接口。
- 校验 job ID、报告数值（含等级与综合分重算一致）、manifest 相对路径及真实路径边界，要求 HTML、声明过的 CSS、评分截图和源截图齐全。残缺、中断、损坏或越界目录跳过，扫描过程中沿用 100 个任务上限，日志只计最终保留数。
- 不伪造历史步骤/耗时/整页像素分；恢复的像素分为 null，前端隐藏该未知指标，综合分继续使用磁盘报告。
- 新增真实监听重启回归与浏览器未知指标/预览下载回归；绕过启动恢复的变异触发失败。详见 `docs/95-R86重启恢复已完成任务.md`。

## R85：静态产物浏览器验收补强

- 对照 taste-skill 2.5.1 的多视口真实浏览器验收方法，复用本仓 `check-output` 而不引入外部技能、设计模板或运行时依赖。健康检查现覆盖 `out/` 桌面、`out-mobile/` 移动与窄屏、`site/` 桌面/平板/移动/窄屏。
- 新增纯函数 `analyzePageHealth()`，检测缺失目标的页内锚点及横向溢出；页内锚点失效纳入 BAD，横向溢出仅诊断，避免为了通用规则篡改源站 `min-width`。检查等待字体加载结算，最多 5 秒，未就绪只记录诊断。
- 新增 6 条纯函数测试，覆盖锚点解析、舍入边界和三类产物的视口映射。浏览器实跑最近一代 14 个桌面产物、5 个 people 移动产物及最近 1 个 archive：均 `OK`，console/失败请求/破图/失效页内锚点为 0，字体均就绪；无 BAD / SKIP。people 1320/375 宽度只报诊断。历史 archive 全扫 22 个时有 17 个旧产物报既有资源缺失，最近代筛选的 archive 通过；六站 E2E / 像素和保真判据不变。
- 全量 core/web 类型检查通过，76 文件959测试通过，文档门禁11/11，六站移动 replay 与R83基线持平且确定性PASS；失效锚点负向变异命中2条测试。
- 未照搬 taste-skill 的每屏章节、动效、外部照片、Google Fonts 或 Stop Hook；克隆忠实度优先。全量门禁结果记录于本轮交付总结。

## R84：固定试用、冻结复测与显式环回模式

- 建立 `fixtures/trial-r84/` 两个项目自有固定样例、首次使用任务卡和观察模板；新增 `trial:r84` 启动入口。自用走查已完成，真人视觉接受度、再次使用意愿及原话仍待两名真实首次使用者执行。
- 新增 `replay:mobile`，固定重放六个 R83 移动快照并复用生产 `transpile()` / `verifyJob()`；六站分数全部持平，双渲染 `secondDiffPixels=0`，无白屏。
- 自用走查发现默认 SSRF 守卫正确拒绝本地样例。新增显式 `web:trial`：`allowLoopback` 从 Web 逐层传到 pipeline、capture、落地页和素材守卫，只放行 `localhost`、`127.0.0.0/8`、`::1`；默认 `web` 与其他私网/元数据拒绝边界不变。
- 简单样例主链路约 21 秒完成，综合 99.3；下载、解压、修改标题与链接、第二位置 `file://` 打开、破图 0、重建后 `.prev` 保留手改内容均验证通过。刷新可找回任务，但服务重启后 `/api/jobs` 仍为空，限制重新复现。
- 新增 6 条固定试用/预检/冻结复测测试并扩展 URL 守卫边界；交付审查又抓到元数据别名误随环回开关放行、预检先请求后守卫两处 SSRF 缺口，均已修复并补反向断言。全量 75 文件 953 测试、文档门禁 11/11 通过，文档篇数 92→93。

## R83：进流行内盒保持捕获几何

- R81 的 `lineHeightBoxFix()` 面向「绝对定位 inline 叶子 + overflow:hidden」裁字，却也应用到 flex 进流链接；people 导读链接捕获盒高14px、行高22px，被错误扩为22px，改变 flex item 几何与文字基线。
- `lineHeightBoxFix(node, { inFlow })` 在进流分支返回零修正；绝对定位叶子继续保留 R81/R82 的正向撑高、受限反向缩高与0.05px宽度预算。布局推断、评分基线和容差不变。
- people 同快照：整页 pixelmatch 196724→189531，视觉 score 98.4→98.5，total 80.1→80.2；首屏7753→6339、次屏49115→42011、折叠区156541→154654。
- 六站移动回归五站分数持平、people +0.1；Vue 内页分数持平且区域差异小幅下降。六站双渲染第二次差异均为0，没有跨站退化。
- 新增2条测试，覆盖纯函数边界与生成器进流/非进流定位分支；全量74文件947测试通过，既有测试未删减。文档篇数91→92。

## R82：单行标题舍入导致换行与基线偏移

- people 标题真实宽894.9375px，采集一位小数变894.9px；末字换到第二行被裁，首行少一字后居中，两端各缩进约21px。新增单行 inline 宽度0.05px舍入预算，并在生成器中实际消费。
- 单行 inline 盒高59、行高56时允许缩高3并下移1.5；排除 inline-block 和高度表明多行的节点。不限制范围的双向缩盒会令次屏差异49130→54546，已放弃。
- 最终首屏差异31275→7753px、首屏97.4→99.3；视觉 score 98.3→98.4，综合 total 79.8→80.1。次屏49130→49115、折叠区180829→156541。
- 新增8条测试（含真实浏览器换行及生成器消费）；3/3变异捕获，源码逐字节还原。六站移动快照中 people +0.1、Vue 主页 -0.1、其余四站持平，不能称零退化；六站确定性复测第二次差异均为0，见 docs/91，评分基线及容差不变。
- 修正R81祖先层叠盲区描述：普通重叠父子会经 isNested(parent) 递归覆盖；未验证的是父不与祖父重叠、孙溢出与祖父重叠的组合。
- 文档篇数90→91，测试937→945；保留背景扩缩、多行高度启发式及剩余7753px差异边界。

## R81：z-index 遮挡与行内盒高度 —— 两处文字消失

- **纠正 R80 的一处误判**：R80 结尾写「字形更淡（有墨列 32 vs 147）」。成因是判据错误——当时用「非纯白（>250）」判有无内容，而产物该区域背景是 rgb(247,247,246)、亮度 247，被当成有内容。改用墨量（亮度<200 累加）重测：跑马灯 y970~988 源站墨量 262,584，R80 产物 **0**，整行文字根本不存在。
- **缺陷一：父节点 z-index 盖住拍平的子节点**。源站 `n128 .news-wrapper` 是 `n127 .news-container{z-index:9}` 的子元素，子元素天然画在父之上；产物把 n128 拍平成兄弟后，两者同处一个层叠上下文，n127 的 z-index:9 落在最高层、n128 的 auto 在中间层 → 父盖子，整条跑马灯被压住。n128 与父矩形完全相等、不越界，所以 R80 的「越界才嵌套」判据没收它。新增 `mustNestForStacking`：父 z-index 解析为正数且与子矩形重叠 → 必须嵌套；`auto`/`0` 不算（同属 z-index:0 层，按 DOM 顺序子在父之上）。
- **缺陷二：行内盒高度装不下 line-height**。`getBoundingClientRect()` 对 inline 元素返回行内盒（em box）高度、不含 leading。实测 people 跑马灯 `a` 盒高 18、行高 36，产物得 `height:18px; line-height:36px; overflow:hidden`，行盒居中后上下各溢出 9px 被切掉。
- **两条路线对照（关键反例）**：只加 z-index 判据 → 97.6 / 墨量 188,070；再加「不注入 overflow:hidden」（让文字自然溢出，看着更贴近 inline 语义）→ **总分降到 97.3**，因为绝对定位重叠场景里溢出文字画到别人身上；改为「盒子撑到行高 + top 上移一半」（几何等价、视觉不变）→ **98.3**，墨量 262,640（源 262,584，差 56 为抗锯齿噪声）。
- 效果：people 总分 97.6→98.3，首屏 96.2→97.4，首屏差异 45,085→31,275px。
- 六站零退化、四站提升：example 98.9 / vuejs-doc 98.3→98.5 / vuejs-inner 98.3→98.5 / apple 98.2→**99.0** / people 97.6→**98.3** / element-plus 98.8。apple 的 +0.8 是同类缺陷的意外收益。
- 验证：单测 45 条（本轮 +23，含 overlapArea / mustNestForStacking / lineHeightBoxFix / parseLineHeightPx 四组）；变异 4/4 CAUGHT（恒 false / z-index 放宽到 >=0 / 盒高恒零修正 / 只加高不移位）；源码逐字节还原；全量 74 文件 937 测试通过。
- 文档同步：新增 docs/90；篇数 89→90、测试数 914→937。数值基线未改。
- 遗留：people 首屏仍有 31,275px 未逐块归因；遮挡判据只看直接父节点（祖父 z-index 遮挡孙节点的组合未实测）；盒高修正未排除「有背景色的节点」（放大后可能多出一块背景色）。

## R80：裁剪父节点的越界子节点被拍平 —— 首屏 234,345px 差异

- 首屏差异定位：横向呈「中间一致（x433~1299 逐像素相同）、两侧不同（x0~432 与 x1300~1319，源站纯白、产物彩色）」，产物整体偏暗 110~133 → 产物把本该被裁掉的相邻轮播帧画了出来。
- 根因：`transpile.ts` 的 `isNested()` 只认「父节点在 layoutPlan.flex 且本节点是 items」或「祖先已嵌套」两条路，其余一律拍平成 #kage-root 兄弟。people 的轮播用 `position:relative` + 偏移排开（不是 flex），整条被拍平；父容器 `.swiper-container{overflow:hidden}` 的裁剪关系随之消失，越界 5,202px 的相邻帧全被画出。
- 量化：全库扫「父裁剪 ∧ 子越界」共 6 处，首屏本应被裁却画出的面积 212,910px，与实测 234,345px 同量级。
- 修复：新增 `packages/core/src/codegen/clip-nesting.ts`，判据只取两个可观测事实（父 overflow 非 visible ∧ 子 rect 越界，容差 1px 避开 0.1px 舍入）；`isNested()` 加一条 `clippedByParent`。不猜布局模式、不认识具体轮播库。
- 效果：首屏 80.3→96.2（差异 234,345→45,085px），轮播带 221,733→27,170px，总分 95.8→97.6。
- 六站零退化：example 98.9 / vuejs-doc 98.3 / vuejs-inner 98.3 / apple 98.2 / element-plus 98.8 全部不变，people +1.8。对照方式为同一批快照、同一浏览器、只切 transpile.ts 一个文件。
- 验证：新增 22 条单测（判据松紧两个方向都测）；变异 3/3 CAUGHT（去掉父裁剪条件 / 容差改 0 / 恒 false 完整回退）；源码逐字节还原。全量 74 文件 914 测试通过。
- 两次误判已记入 docs/89：① 探针按驼峰读 IR 的 kebab-case 键，误得「全库 0 个节点有 overflow」；② A/B 基线不纯净（过早恢复修复版，两份都得 97.6），严格按「回退→生成→恢复」重做才拿到真基线 95.8。另记：people 必须固定用 R79 冻结修复后的采集，否则跨帧快照会让首屏显示 67.9。
- 遗留：首屏仍有 45,085px 差异，定位在跑马灯区细横线（起止位置一致、字形更淡，有墨列 32 vs 147）；两端都无 @font-face、同用系统 SimSun，差异来源未定。
- 文档同步：新增 docs/89；篇数 88→89、测试数 892→914、文件数 73→74。数值基线未改。

## R78/R79：文档门禁对齐 + 轮播跨帧修复

- 文档门禁排除已归档的 `docs/23` 测试数声明，新增 README 与 docs 索引的编号文档篇数核对；当前为 87 篇，历史测试基线保留。
- README、已知限制及回归配置说明统一为按布局匹配有效容差；people 的 9453/9588px 为 1.5、9318px 为 2.0，数值基线和容差未改。
- 固定移动快照重建分数为 96.1 / 92.9 / 93.1；旧快照重复重放的差异像素数稳定为 496125。第二份首屏较第一份新增 370482 个差异像素，2700px 以下差异像素数相同。
- 对轮播区域 `(470,470)-(1200,900)` 与本地素材做像素匹配：第一份源截图和重建图均匹配 `5a706581d5.jpg`；第二份分别匹配 `5a706581d5.jpg` / `8d6d229f3f.jpg`；第三份分别匹配 `4bf7c9f5f9.jpg` / `5a706581d5.jpg`，各自最佳匹配的缩放后 RGB 平均绝对误差均为 0。
- 已证实低分快照的截图与 DOM 跨轮播帧；`capture.ts` 移动端先截图、后提取 DOM，CSS 动画冻结未覆盖 JS 定时轮播。该证据解释轮播区域错误，不代表所有剩余像素差异都已归因。
- 采样窗口量测：全页截图约 1000ms、DOM 提取约 9ms；两次紧邻全页截图差 494,000px 以上（视口截图差 0px）。差异恒等于一个轮播带，说明窗口宽度 × 运动速度超容差，不是截图动作有副作用。

### R79 根因与修复

- 定位到 people 首页有**两个**运动源，都不走 CSS 动画：`.news-content`（rAF 每帧写内联 transform，约 30px/s）与 `.swiper-wrapper`（把 slide 节点重新 append、重写 class 编号，配合 left 位移，单次约 491,000px）。
- `.swiper-wrapper` 是 DOM 重排型：不换 `img.src`、不用 `transform`，因此监听 src/srcset、冻结 transform、只锁父容器 left 三种手段全部抓不到（实测 `imgPinned = 0`，差异仍 491,432px）。
- 冻结必须用**样式表 `!important`**：内联 `setProperty(..., "important")` 会被页面 JS 随后的 `el.style.transform = ...` 连值覆盖，实测完全无效。
- 三条死路已实测排除：CDP 虚拟时间 pause（rAF 不受控，暂停后仍增长 49 次）、`Page.setWebLifecycleState: frozen`（连拍仍差 494,567px）、覆盖 `requestAnimationFrame`（Playwright 截图 60s 超时）。
- 新增 `packages/core/src/capture/freeze-autoplay.ts`：按行为发现运动元素（8×150ms 采样覆盖一个轮播周期），几何用样式表 `!important` 锁值、子节点顺序用 `MutationObserver` 回滚。接入点在 settle 之后、截图之前；失败记 `freeze-autoplay-failed` 告警，不阻断采集。
- 冻结效果（people 移动端，跨 3.6s 连拍）：不冻结 494,464~494,731px，冻结后 0/268/268/268/321/310/310px。
- 真站验收：三次独立采集全部 95.8 分，极差 **0.0**（修复前 3.2），轮播帧三次全一致，冻结告警 0/3。**数值基线与容差未改**。
- 新增 9 条单测（三种运动机制同夹具）+ 3/3 变异 CAUGHT（漏 MutationObserver / 用内联 important / 采样窗口过短），源码逐字节还原。
- 遗留边界：首屏仍有 234,345px 差异集中在轮播带 `y430~996`，该差异在同帧的 96.1 分快照中同样存在，属渲染保真问题，不在本轮范围。详见 `docs/88`。
- 文档同步：新增 `docs/88`，README 与 docs 索引各登记一次；篇数 87→88、测试数 882→892、文件数 72→73。

## 一、轮次对照表

| 轮次 | 提交 | 阶段 | 文档 | 关键产物 |
|---|---|---|---|---|
| 1 | `feat(core): 采集器落地` | D1 | `07` | `capture.json` 双视口 + 素材 |
| 2 | `feat(codegen): 直译 HTML/CSS` | D3 | `08` | `out/index.html`，Gate 1 通过（4 站 94~98） |
| 3 | `fix(capture+codegen): 三个真 bug` | D6 早期 | `09` | 产物健康检查（0 console / 0 破图） |
| 4 | `test: 端到端验证体系` | D7 | `10` | 33 单测 + 6 站回归 + 移动端 |
| 5 | `fix+feat(D8): 对齐文档与实况` | D8 | `11` | 剪枝 −74.6%，像素逐位相同 |
| 6 | `fix(D9): 三轮 code review` | D9 | `12` | 单测 56→77，修 5 个缺陷 |
| 7 | `feat(D4): T01~T03 布局推断` | D4 | `13` | flex 收拢（vuejs 内页 1063→38） |
| 8 | `feat(D2): 令牌提取` | D2 | `14` | `design-system.json` 5 类令牌 |
| 9 | `feat(D10-移动端)` | D10 移动 | `15` | 移动端并入 e2e，双表基线 |
| 10 | `refactor(R3) + security` | R1~R4 | `16` | SSRF/CSS 注入修复 + pipeline 编排 + 令牌接入 |
| 11 | `feat(D5): 分区域评分` | D5 | `17` | `report.json`（像素+分区域+结构） |
| 12 | `fix(iframe采集)` | — | `18` | 不可还原区剔除（修 2 处错误归因） |
| 13 | `feat: 内容保真度审计` | — | `19` | 保真度四维对账（抓 5 个像素分掩盖的缺陷） |
| 14 | `feat(D6): 五类模板` | D6 | `20` | 可读类名（`btn-docsearch`）|
| 15 | `feat(D10~D12): Web 工作台` | D10~D12 | `21` | 5 屏 + SSE + zip 下载 |
| 16 | `docs(D14): README + 已知限制` | D14 | `22` | 实现范围说明 + 限制总清单 |
| 17 | `docs: 文档增强轮` | — | `README`(docs) + 本文件 | 索引 + CHANGELOG + 校验器 + **修 3 个真缺陷** |
| 18 | `docs: M1.5 规划` | — | `23` | D13 试用方案 + 混排文字方案 D（v2 代码级锚点）+ R18~R24 排期 |
| 19 | `feat(R19): IR 0.2 + 采集端行盒` | R19 | `24` | IR 0.2 flow 字段，GA 闸门通过（49 容器 100%）|
| 20 | `feat(R20): flow 渲染路径` | R20 | `25` | GB 通过（文字 60.7%→89.2%、差异像素 −49%）|
| 21 | `feat(R21): 补代码块文字` | R21 | `29` | 代码块进 flow，文字 89%→97% |
| 22 | `fix(R22): SVG碎化是误报` | R22 | `30` | 隐藏菜单泄漏 + 报告口径 bug，真可见 16:15 |
| 23 | `feat(R23): flow 翻默认` | R23 | `31` | 判据收敛（7 条）→ 全 6 站零降分 |
| 24 | `fix(R24): 差距口径清理` | R24 | `32` | path「缺18」是假象，完成度 96% |
| 25 | `fix(R25): 判据普适性验证` | R25 | `33` | 7 个新类型站点，抓出 `\s` 转义 bug（gov −7.8→−0.2）|
| 26 | `fix(R26): 转义审计 + 默认值兜底` | R26 | `34` | 2 处转义 + 库层 flow 兜底（fidelity 61%→90%）|
| 27 | `feat(R27): kage health 体检` | R27 | `35` | 全站体检平均保真 96.8%；apple 探路如实回退 |
| 28 | `review(R28): Code Review` | R28 | `36` | 本会话 9 提交全审，修 6 类问题 |
| 29 | `docs(第26轮): 文档提升` | 文档 | `37` | 修 `docs/README` 16513 行污染；校验器 6→8 项 |
| 30 | `docs(第27轮): 判据稳健性二次验证` | 验证 | `38` | 累计 18 站 / 8 类页面，最大降幅 −0.3；新浪缺口归因懒加载 |
| 31 | `chore(第28轮): 清理死代码` | 质量 | `39` | 清 8 处死代码 + `noUnusedLocals/Parameters` 固化进 tsconfig |
| 32 | `fix(第29轮): CLI 坏输入健壮性` | 质量 | `40` | `resolveJobDir` 一处修复让 4 条命令全受益 |
| 33 | `fix(第30轮): e2e 基线与容差` | 质量 | `41` | 基线按 3 次中位更新；容差 5→1.5/4.0；**退化判 FAIL（退出码 1）** |
| 34 | `fix(第31轮): 素材失败分类与重试` | 质量 | `42` | 外部 404 / 我方瞬时分开；重试 1 次救回 vuejs 字体；我方失败纳入门禁 |
| 35 | `fix(第32轮): 归档路径安全` | 质量 | `43` | URL→路径清洗 + 撞名去重 + 单素材写盘失败不中断（apple 归档崩溃）|
| 36 | `fix(第33轮): 跨域 host 目录清洗` | 质量 | `43` | `_ext/<host>` 的端口冒号致 ENOENT；新增 `sanitizeHostSegment` / `assetRelPath` |
| 37 | `fix(第34轮): Web HTTP 层加固` | 质量 | `44` | 12 条 HTTP 测试；坏编码/坏 JSON 返 400；文件服务根收紧到 jobDir |
| 38 | `fix(第35轮): 构建产物路径安全` | 质量 | `45` | `--name ../../x` 写出 out/；新增 `safeRelPath` / `isInsideDir` 库层兜底 |
| 39 | `test(第36轮): 转义守卫自动发现` | 质量 | `46` | 硬编码 4 文件 → 按标记发现 6 个 + 防空转断言（补 health.ts 盲区）|
| 40 | `feat(第37轮): serve 支持构建产物` | 功能 | `47` | `kage serve` 接受 `site/` 或 `out/`；入口读 `archive.meta` / `manifest` |
| 41 | `feat(第38轮): 产物 head 元信息` | 保真 | `48` | `<html lang>` 照搬源站（可选字段）+ viewport 按采集宽度；e2e 零回归 |
| 42 | `fix(第39轮): 全仓审计四项修复` | 质量 | `49` | 素材独立复制 / verify 读取边界 / health 无数据语义 / Web 请求体上限 |
| 43 | `fix(第40轮): Web 产物路径保留子目录` | 缺陷 | `49` | `artifacts.html` 丢 `zh-CN/` 子目录；css 反斜杠进 URL；删死变量 `relHtml` |
| 44 | `fix(第41轮): 工作台前端交互与安全` | 质量 | `50` | 失败按钮真正重跑 / innerHTML→textContent / 终态关 SSE / 5 条 UI 测试 |
| 45 | `fix(第42轮): SSE 断线续传不重复` | 缺陷 | `51` | `Last-Event-ID` 已最新时不再推重复快照；5 条 SSE 契约测试 |
| 46 | `refactor(第43轮): MIME 单一来源` | 缺陷 | `52` | Web 预览 MIME 缺 15 项（webp/gif/avif/ttf/mp4/wasm）；收敛到 `util/mime.ts` |
| 47 | `fix(第44轮): 产物 URL 协议白名单` | 安全 | `53` | `javascript:`/`vbscript:`/`data:text/html` 被原样写入产物 href；新增 `util/urlattr.ts` |
| 48 | `fix(第45轮): verify 判定口径` | 缺陷 | `54` | 移动端 WARN 降级桌面 FAIL（假绿）；checkRefs 不剥 query（假红）|
| 49 | `fix(第46轮): util 生成器与 IR 环检测` | 缺陷 | `55` | `iterCssUrls` 共用模块级正则导致交错迭代串扰；`loadCapture` 增 parent 环检测（原递归爆栈）|
| 50 | `fix(第47轮): /api/jobs 不泄漏 jobDir` | 安全 | `56` | `snapshot()` 只剔 events/running，把服务器绝对路径 jobDir 外发 |
| 51 | `fix(第48轮): 令牌命名唯一性 + 编排字段` | 缺陷 | `57` | 5 档圆角/阴影被钳成 xl 重名 → 下游丢令牌；pipeline 补 3 个转发字段 |
| 52 | `fix(第49轮): 有值开关不吞位置参数` | 缺陷 | `58` | `--settle <url>` 把 URL 吃成值后报「缺少 URL」，错误信息误导 |
| 53 | `docs(第50轮): UI 组件库选型调研` | 文档 | `59` | Ant Design / HeroUI 概念与现状、本项目匹配分析、接与不接的判据与路线 |
| 54 | `docs(第51轮): website-rebuild 资产评估` | 文档 | `60` | 外部复刻方法论对照：门的 10 种失效模式命中 3 条 + 门 import 生产者架构问题；4 项吸收建议 |
| 55 | `feat(第51轮): 门可信度三项加固 + 口径登记` | 质量 | `60`/`61` | report 加 measuredAt；verifyJob 加 determinismCheck（e2e 已开）；修 health 门-生产者耦合；新增口径边界文档 |
| 56 | `feat(第52轮): 绿灯新鲜度 + 可做性预判` | 质量 | `62` | `check-output` 只扫新鲜产物（跳过 369 陈旧）；采集后判可做性 poor/caution/good 并在 CLI 输出 |
| 57 | `fix(第53轮): 滚动容器识别` | 缺陷 | `63` | `autoScroll` 只滚 window，内层 overflow 站的懒加载内容 100% 丢失且无告警 |
| 58 | `refactor(第54轮): 滚动实现收敛为唯一` | 缺陷 | `64` | `archive` 里同一 `autoScroll` 缺陷仍在（R53 只修了 capture）；抽 `util/scroll.ts` + 结构断言 |
| 59 | `fix(第55轮): 引用重写报告口径` | 缺陷 | `65` | 报告缺「共扫多少引用」；混在 keptRemote 里的「下载失败会破图」未单列 |
| 60 | `fix(第56轮): 导航链接死链` | 缺陷 | `66` | `archive` 从不重写 `<a href>`，154 链接 149 个 file:// 死链；改为已归档→相对、同源未归档→指回原站 |
| 61 | `fix(第57轮): 归档产物健康检查与 MIME` | 缺陷 | `67` | `check-output` 从未扫 `site/`；修末段无扩展名致 MIME 错、空 src 假破图 |
| 62 | `fix(第58轮): 错误页判定共享化` | 缺陷 | `68` | `archive` 抓 404 页不告警（归档 71KB 错误页）；判定收敛 `util/page-status.ts` |
| 63 | `fix(第59轮): 任务表 LRU + 磁盘回退` | 缺陷 | `69` | `jobs` 内存表只增不删且重启即空（磁盘产物全 404）；加 LRU（只淘汰终态）+ 带 id 校验的磁盘回退 |
| 64 | `feat(第60轮): kage plan 改造蓝图` | 功能 | `70` | 把产物整理成 AI 可读的组件清单（骨架/组件/令牌/局限），纯本地；修 4 个判断错误 |
| 65 | `refactor(第61轮): 浏览器启动参数收敛` | 重构 | `71` | `DEFAULT_ARGS`+`launchBrowser` 两处重复 → `capture/launch.ts`；反节流旗标结论写成断言 |
| 66 | `fix(第62轮): serve 子目录入口 302` | 缺陷 | `72` | `kage serve` 打印的根 URL 打开是 404 页（entry 在子目录时相对路径全断）；改 302 到真实路径 |
| 67 | `fix(第63轮): kage diff 入口自动推断` | 缺陷 | `73` | 重建入口硬编码 index.html，非根路由站必然报「入口不存在」；抽 pickEntryFile 从 manifest 读 |
| 68 | `test(第64轮): Web 主链路端到端测试` | 测试 | `74` | 主链路 POST→采集→SSE→终态→下载 zip 补真实 e2e；修跳过伪装 + 2 个空转断言 |
| 69 | `fix(第65轮): 未知旗标必须 FATAL` | 缺陷 | `75` | `--tokenz` 打错一字母被静默忽略、退出码 0；加 KNOWN_FLAGS + CLI 入口校验 + did-you-mean |
| 70 | `feat(第66轮): 零外联门 verify-offline` | 功能 | `76` | 「断网可用」此前只有承诺没有门；建门覆盖 §1.6 四类漏判（preconnect/内联遥测/兜底/转义写法）|
| 71 | `fix(第67轮): 确定性自检默认开` | 缺陷 | `77` | 分数若不可复现就是随机数；determinismCheck 存在但主路径从未开，用户无从判断分数稳不稳 |
| 72 | `feat(第68轮): 双抓一致性` | 功能 | `78` | 判级树把「双抓内容级差异」列为 D 类；本仓可做性信号全来自一次采集，从未问「这站每次一样吗」|
| 73 | `feat(第69轮): 自比带宽` | 功能 | `79` | §1.3.2 落地；首次 36% 是仪器缺陷（漏 autoScroll/NO_ANIM），对齐后真带宽 0.002% |
| 74 | `feat(第70轮): 采集前预检` | 功能 | `80` | 判级应在动手前；本仓可做性判断全在 3.7~20s 采集之后，archive 更先下完资源。404 从 20s→2.6s |
| 75 | `fix(第71轮): 非空帧前置条件` | 缺陷 | `81` | 两侧白屏时差异 0 = 假绿；实测白屏产物拿 98.7 分。加帧普查（颜色种类<8 判空）|
| 76 | `feat(第72轮): 状态化 settle` | 缺陷 | `82` | 「等多久」是未登记熵源；固定 sleep 400/700ms → 墙钟地板+签名稳定。实测纯签名会 settle 太早 |
| 77 | `fix(第73轮): settle 判据收敛 + 假归因纠正` | 缺陷 | `83` | archive/移动端两处遗漏的固定 settle 收敛；纠正 people 92.3 是 IR 0.1 旧口径（非抖动），回退从不生效的 freeze-autoplay |
| 78 | `feat(第74轮): 自比带宽接入门限 + GPU 光栅化确定性` | 缺陷 | `84` | score-band 零成本测带宽；people 3 布局状态化基线 + SKIP；GPU 光栅化致同一产物渲染两次差 875 像素，--disable-gpu 解决（顺带合并两套启动参数）|
| 79 | `docs(第75轮): 文档与实况对齐` | 文档 | `85` | 修根 README 索引 28 行重复、两张基线表合一、未销账清单重写；校验器加第 10 项（根 README 索引唯一性）|
| 80 | `fix(第76轮): 模拟试用发现并修复 P0` | 缺陷 | `86` | 404 从「拿 99.7 分」变成 2.6s 内可读报错；重跑不再静默覆盖手改（备份进 `.prev/`）；另修 8 个 P1 与 Web 最近任务 |
| 81 | `fix(第77轮): 字体与伪元素与行内混排` | 保真 | `87` | python.org 97.6→98.4；字体 7 个 404 修好并重建 `@font-face`（IR 0.3）；伪元素三处收口；flow 通道 5 修掉引用块重叠 |
| 82 | `fix(第79轮): 轮播跨帧导致分数抖动 —— 冻结 JS 轮播` | R78/R79 | `88` | `freeze-autoplay` 按行为发现运动元素；people 移动端三次 95.8、极差 0.0 |
| 83 | `fix(第80轮): 裁剪父节点的越界子节点被拍平` | 保真 | `89` | 首屏 234,345→45,085px；people 95.8→97.6 |
| 84 | `fix(第81轮): z-index 遮挡与行内盒高度` | 保真 | `90` | 两处文字消失；people 97.6→98.3、apple +0.8 |
| 85 | `fix(第82轮): 单行标题舍入预算与反向盒高修正` | 保真 | `91` | people 首屏 31,275→7,753px；Vue 主页 −0.1 |
| 86 | `fix(第83轮): 进流行内盒保持捕获几何` | 保真 | `92` | people 98.4→98.5，六站无退化 |
| 87 | `feat(第84轮): 固定试用与冻结复测` | 试用 | `93` | 两个固定样例 + `replay:mobile` + `web:trial` 环回白名单 |
| 88 | `feat(第85轮): 补强静态产物浏览器验收` | 验收 | `94` | 页内锚点/字体稳定/横向溢出诊断；6 条纯函数测试 |
| 89 | `feat(第86轮): 启动恢复已完成任务` | 功能 | `95` | 重启从磁盘恢复已评分任务；未知像素分不显示为零 |
| 90 | `docs(第87轮): 文档与实况对齐` | 文档 | `96` | README 目录 60/60 覆盖；`check-docs` 第 12 项（目录完整性）|
| 91 | `feat(第88轮): 工作台视觉重做` | UI | `97` | 深色仪器台 + 铸造台/扫描台/灯箱擦除；ui 测试 6 → 8 |
| 92 | `fix(第89轮): 纠正工作台状态展示与门禁假绿` | 缺陷 | — | 失败进度只计成功步骤（8/33/67/99%）；`可用` 归中等级；跨任务跳过标记不清洗；文档门禁执行失败不再跳过 |
| 93 | `feat(第90轮): 产物功能补强与工作台对比体验重做` | 功能/UI | — | 页内链接本地化 + 定位锚点；对比视图同区滚动、缺图停用；新增 3 条浏览器测试 |
| 94 | `feat(第91轮): 折叠组件交互与评分页静态检查` | 功能 | `98` | 只认显式 `aria-controls` 的折叠触发器；静态检查区（页内目标/图片/控件数）；判定收口到 `verify/page-checks.ts` 纯函数 |
| 95 | `feat(第92轮): 文档颗粒度对齐` | 文档 | — | 变更索引补 R89~R91；补 `docs/98`；`check-docs` 第 13/14 项（索引一致性、接手编号连续），均负向注入验证 |
| 96 | `feat(第93轮): 最近任务显式失败原因` | 功能/UI | — | 最近任务行显示失败原因（压平截断60字），仅非采集阶段失败标可重试；摘要收敛为 `scripts/lib/recent-summary.mjs` 纯函数 + 6 单测 |
| 97 | `feat(第96轮): 隐藏折叠面板补采与展开修正` | 功能 | — | 受控 display:none 面板补采+初始隐藏；切换脚本读计算样式；面板内子节点随面板显隐 |
| 98 | `feat(第97轮): 折叠面板子节点随面板显隐` | 功能 | — | 隐藏面板内子节点嵌套进面板并随面板显隐；flex/flow 推断排除折叠面板，避免子项重排 |
| 99 | `feat(第98轮): 关键文字存在性检查（负例落地）` | 功能 | — | 从源站 h1/h2 提取关键文字核对产物可见文字；report.keyText + 评分页提醒；删除标题负例像素99但报缺失 |
| 100 | `feat(第99轮): 报告落盘整页差异与双渲染确定性` | 功能 | — | report.json 增加 diffPixels/totalPixels/determinism；确定性自检提前到写报告前；新增 1 条断言 |
| 101 | `feat(第100轮): 折叠面板内混排文字恢复` | 功能 | — | 允许 toggleHidden 面板走 flow（去掉排除），renderFlowNode 补 display:none；混排直接文字不再丢失；新增 1 条端到端测试 |
| 102 | `docs(第101轮): 文档与实况对齐` | 文档 | `99` | 折叠面板能力回写当前口径；修失效行号锚点与三处旧页脚；`check-docs` 第 15 项（轮次逐轮对应）与序号连续性 |
| 103 | `feat(第102轮): 镜像影分身主路线与内容完整性门禁` | 功能 | `100` | Web 默认 archive（mode 可选 rebuild）；contentGate 五项硬门写进 report/CLI/UI；镜像任务下载/恢复；1014 单测 |
| 104 | `feat(第103轮): 同域多页镜像抓取` | 功能 | `101` | archive maxPages BFS + 页面互链本地化 + pages 元数据；CLI --pages；Web 默认 6 页/800 资源；修复 CSS 重复下载/未入 assetMap；1016 单测 |
| 105 | `fix(第104轮): 内容完整性门禁校准与 SVG 嵌套` | 修复 | `102` | 门禁 version 2：遮挡感知可见文字、data-pseudo 落地计数、SVG 空壳检测；直译器 SVG 子节点强制嵌套；重测 apple/element-plus/runoob/vuejs；1022 单测 |
| 106 | `fix(第105轮): 子目录入口引用校验与旧产物误归因更正` | 修复 | `103` | 重跑当前代码更正旧 out 误归因（四站门禁通过）；checkRefs 传入口相对路径；1023 单测 |
| 107 | `feat(第106轮): SVG 图形原语与定义元素还原` | 功能 | `104` | 采集并直译 rect/circle/polygon/use/defs/clipPath/渐变/stop；白名单属性校验与剪枝保留；修子目录路由 .prev 备份；1028 单测 |
| 108 | `feat(第107轮): 镜像资源补全与画面校验` | 功能 | `105` | 懒加载/内联 style/SVG image/Performance/递归 @import 补全；verifyMirror 接入 CLI/Web 门禁；默认冻结脚本修复二次注入；1035 单测 |
| 109 | `feat(第108轮): 镜像多页逐页画面校验` | 功能 | `106` | 每页原站截图；verifyMirror 逐页比对、pages[] 明细与子页 render/diff；CLI/Web 显示画面校验页；1037 单测 |
| 110 | `refactor(第109轮): 镜像产物契约与架构边界收敛` | 重构 | `107` | core `artifacts` 层收口产物类型/门禁摘要/读写与恢复校验；Web server 1005→837 行；补契约与结构守卫测试；1044 单测 |
| 111 | `refactor(第110轮): 归档资源图下载模块抽取` | 重构 | `108` | 资源图下载（CSS @import/JS import 递归/并发/冻结/上限/写盘容错）抽到 `capture/archive-resources.ts`；archive.ts 1071→812 行；1048 单测 |
| 112 | `refactor(第111轮): 页面冻结快照原语统一` | 重构 | `109` | NO_ANIM_CSS/图片 decode/两帧 rAF 抽到 `capture/page-snapshot.ts`；归档/镜像校验/重建校验共用；镜像校验补齐两帧等待；1052 单测 |
| 113 | `refactor(第112轮): Web任务运行器抽取` | 重构 | `110` | `runPipeline`/`artifactRel`/`readFidelity` 抽到 `web/job-runner.ts`，配置经 `JobRunnerConfig` 注入；server.ts 837→646 行；1055 单测 |
| 114 | `refactor(第113轮): Web HTTP I/O原语抽取` | 重构 | `111` | `sendJson`/`readBody`/`safeResolve`/`decodePathComponent`/`serveFile` 抽到 `web/http-io.ts`；server.ts 646→575 行；1059 单测 |
| 115 | `refactor(第114轮): Web路由处理抽取` | 重构 | `112` | 6 条 HTTP 路由处理抽到 `web/http-routes.ts`（HttpRouteDeps 注入）；Job 形状归 job-runner；server.ts 575→406 行；1062 单测 |
| 116 | `refactor(第115轮): core公共入口与Web消费边界收敛` | 重构 | `113` | core index 补齐 archive/verifyMirror/artifacts/preflight/url/path/mime 出口；Web src 17 处深层导入改走 `@kage/core`（清零）；1065 单测 |
| 117 | `fix(第116轮): 真实站点落地实测与百度修复` | 修复 | `114` | 裸域名自动补 https；跳过 2xx 空响应统计像素防资源门禁假红；百度实测 142/0 资源、564 引用全本地化、镜像画面 100%；1067 单测 |
| 118 | `docs(第117轮): 文档提升轮（使用指南+架构总览）` | 文档 | `116` | 新增 docs/115 使用指南、docs/116 架构总览；README 顶部 30 秒上手+百度实测入口；docs/README 阅读路径/维护规则重写；无代码变更 |
| 119 | `docs(第118轮): 中英文双语文档（GitHub通用做法）` | 文档 | `116` | 新增 README.en.md + docs/en/{README,usage,architecture,limitations}.md；中英文顶部语言切换；历史中文记录不逐轮翻译；无代码变更 |
| 120 | `docs(第119轮): 文档提升二（双语文档门禁+英文补全）` | 文档 | `117` | check-docs 15→18 项（英文内链/语言切换互链/docs/en 无孤儿）；新增 docs/en/real-site-test.md 与 docs/114 英文切换；文档 117 篇 |
| 121 | `feat(第120轮): 镜像内容一致性+多视口校验+ShadowDOM采集` | 代码+文档 | `118` | 内容门（Dice≥95）、remoteDeps 离线审计、默认 1440/375 多视口校验、open Shadow DOM/adoptedStyleSheets 声明式采集；1078 条/96 文件；文档 118 篇 |
| 122 | `feat(第121轮): 多页发现增强+Web队列取消+挑战页识别` | 代码+文档 | `119` | sitemap/include-exclude/depth、Web JobQueue 并发上限+取消 API/AbortSignal、preflight challenge 识别；1094 条/99 文件；文档 119 篇 |
| 123 | `feat(第122轮): 两次归档差异对比+查询参数多页(--keep-query)` | 代码+文档 | `120` | `kage compare` 两次归档差异对比（页面/文字/资源/入口画面，`--json`）、`--keep-query` 按 query 精确多页与导航本地化；1100 条/101 文件；文档 120 篇 |
| 124 | `feat(第123轮): 归档对比增强（逐页截图视觉+资源忽略规则--ignore-asset）` | 代码+文档 | `121` | `kage compare` 逐页主视口截图视觉 `visual`/`pagesVisualChanged`、`--ignore-asset`/`ignoreAssetPatterns` 过滤埋点噪声与 `assetsIgnored`；1102 条/101 文件；文档 121 篇 |
| 125 | `feat(第124轮): 归档资源总字节预算（--max-bytes/maxTotalBytes/KAGE_ARCHIVE_MAX_BYTES）` | 代码+文档 | `122` | CSS+资源写盘总字节硬预算、超出 `skipped`/`超过总字节预算`、并发预占+失败回滚、`totalBytes` 输出；1104 条/101 文件；文档 122 篇 |
| 126 | `feat(第125轮): 归档对比增强二（额外视口视觉对比+HTML变化摘要）` | 代码+文档 | `123` | `kage compare` `extraShots` 逐视口 `extraVisuals`、`htmlChange` 首个差异片段与 `htmlChangePreview`；1106 条/101 文件；文档 123 篇 |
| 127 | `feat(第126轮): Web任务对比（GET /api/compare + 工作台对比两次镜像面板）` | 代码+文档 | `124` | Web 对比 API（400/404/409/422/200）、首屏 `#compare` 面板（S4 镜像任务、摘要/页面/额外视口/HTML 片段/资源列表）；1108 条/101 文件；文档 124 篇 |
| 128 | `feat(第127轮): Web配置集中化（config.ts）+对比忽略规则（ignore参数与面板输入）` | 代码+文档 | `125` | `parseWebConfig/envInt/runnerConfigFor` 纯函数配置解析（非法回落）、`GET /api/compare` 可重复 `ignore`（≤20条/≤500字符/非法400）与面板忽略输入 localStorage 记忆；1112 条/102 文件；文档 125 篇 |
| 129 | `feat(第128轮): 前端拆分（对比面板独立compare.js，window.KageCompare，无构建）` | 代码+文档 | `126` | 对比面板从 app.js 拆到 `public/compare.js`（198行，`{render,init}`），app.js 945→788 行，index 先 compare.js 后 app.js；结构守卫 + VM 假 DOM 测试；1114 条/103 文件；文档 126 篇 |
| 130 | `docs(第129轮): 英文文档体系提升（docs/en 5→14 篇，按当前代码校正）` | 文档 | `127` | 新增 quickstart/cli-reference/web-workbench/artifacts/verification/security/development/troubleshooting/release-history；重写 docs/en/README 中心；校正 usage/architecture/limitations/real-site-test 过期内容；1114 条/103 文件；文档 127 篇；英文 14 篇 |
| 131 | `feat(第130轮): 查询参数规范化+忽略规则(--ignore-query-params)+HTML属性&amp;修复` | 代码+文档 | `128` | `util/query.ts` 参数按名排序规范化与精确/末尾 `*` 通配忽略模式；`keepQuery` 去重键/别名/导航本地化联动；`crawl.ignoredQueryParams`；修复 DOM 序列化 `&amp;` 导致多参数链接/资源匹配失败；1119 条/104 文件；文档 128 篇 |
| 132 | `fix(第131轮): code review 修复（删除死类型+参数校验先于mkdir/preflight+ignoreQueryParams必须keepQuery）` | 代码+文档 | `129` | 删除未使用 `NormalizeQueryOptions`；`archive()` 参数校验先于建任务目录；`ignoreQueryParams`/`--ignore-query-params` 必须配 `keepQuery`/`--keep-query` 否则报错；CLI archive 本地参数校验提前到网络预检前；1121 条/105 文件；文档 129 篇 |
| 133 | `feat(第132轮): 统一页面身份键+多页BFS抽离page-frontier+sitemap查询去重` | 代码+文档 | `130` | 新增 `pageIdentityKey`（公共导出）；`capture/page-frontier.ts` 抽离多页队列/去重/过滤/深度计数；`discoverSitemapUrls` 支持 `keepQuery`/`ignoreQueryParams` 同键去重；`archive.ts` 1054→1016 行；1126 条/106 文件；文档 130 篇 |
| 134 | `feat(第133轮): 整站归档总字节预算(maxArchiveBytes/--max-archive-bytes)+byteBudget摘要` | 代码+文档 | `131` | 新增 `util/bytes.ts` 预算追踪器；archive 覆盖截图/内容快照/HTML/资源总预算（入口页优先）；CLI `--max-archive-bytes` 与 `archive.meta.json`/返回值 `byteBudget`；`archive.ts` 1016→1134 行；1131 条/107 文件；文档 131 篇 |
| 135 | `feat(第134轮): 归档资源预算流式早停(Content-Length预判+流式cancel)+超时AbortError语义修复` | 代码+文档 | `132` | `readResponseWithLimit` 按剩余预算 Content-Length 预检与分块 cancel，资源队列/external CSS 接入；超时 AbortError 不再误当协作取消；`archive-resources.ts` 451→542 行；1135 条/108 文件；文档 132 篇 |
| 136 | `feat(第135轮): Web工作台展示归档预算摘要(byteBudget透传+恢复校验+结果屏卡片)+响应体cancel修复` | 代码+文档 | `133` | `ArchiveSummary.byteBudget` 透传、`parseArchiveByteBudget` 恢复校验、`app.js` 结果屏「归档预算/预算跳过」卡片（788→808 行）；review 修复未消费响应体 cancel（archive-resources 542→565 行）；1143 条/111 文件；文档 133 篇 |
| 137 | `fix(第136轮): 预算预占按实际写出HTML计算+告警区分剩余额度/总预算+Web整站预算KAGE_ARCHIVE_TOTAL_BYTES` | 代码+文档 | `134` | 并行评审 R133-1/R133-2/R133-3/R133-4/R134-2/R134-3/R134-6 收口；`archive.ts` 1134→1139 行、`archive-resources.ts` 565→578 行、`config.ts` 78→86 行、`job-runner.ts` 286→288 行；1150 条/113 文件；文档 134 篇 |
| 138 | `feat(第137轮): 任务级预算参数(API+工作台)+CSS抓取瞬时重试+favicon 4xx门禁校准` | 代码+文档 | `135` | `POST /api/jobs` 支持 `maxArchiveBytes`/`maxTotalBytes`（先校验后建任务）+ `resolveArchiveBudgets` 优先级；`fetchCssAttempt` 重试一次；`isAutoFaviconFailure` 让自动请求 favicon 4xx 不判红；`archive-resources.ts` 578→622 行、`summary.ts` 140→163 行、`http-routes.ts` 259→296 行、`job-runner.ts` 288→308 行、`job-state.ts` 215→235 行、`app.js` 808→829 行；1174 条/116 文件；文档 135 篇 |
| 139 | `feat(第138轮): 并发在途读取预算账本(createInFlightLedger+readResponseWithLimit ledger+worker共用)` | 代码+文档 | `136` | 收尾 R134-4：任一时刻「已提交+在途 ≤ 预算」；`util/bytes.ts` 76→127 行、`archive-resources.ts` 622→665 行；实测 5×100KB/50KB 预算总拉取 280KB→184KB；1182 条/117 文件；文档 136 篇 |
| 140 | `feat(第139轮): Web任务级采集上限(maxPages/assetLimit + resolveArchiveLimits + 工作台高级选项)` | 代码+文档 | `137` | `POST /api/jobs` 新增 `maxPages`(1~50)/`assetLimit`(1~5000) 先校验后建任务；`resolveArchiveLimits` 任务级>服务端配置；`http-routes.ts` 296→332 行、`job-runner.ts` 308→326 行、`job-state.ts` 235→242 行、`index.html` 334→345 行、`app.js` 829→848 行；1201 条/118 文件；文档 137 篇 |
| 141 | `feat(第140轮): 前端按屏拆分（结果屏/交付屏独立 result.js，window.KageResult，无构建）` | 代码+文档 | `138` | 结果屏/交付屏渲染从 `app.js` 拆到 `public/result.js`（342 行，`{render}`），`app.js` 848→539 行，`result.js` 342 行，`index.html`（345→347）按 compare.js → result.js → app.js 加载；结构守卫 + VM 假 DOM 渲染 4 条；1205 条/119 文件；文档 138 篇 |
| 142 | `feat(第141轮): 按资源类型独立配额(maxAssetsByType/--max-type-assets + resource-type 归类 + 门禁类型跳过文案)` | 代码+文档 | `139` | 新增 `util/resource-type.ts`（109 行，6 类资源归一与 `normalizeMaxAssetsByType`）；`archive-resources.ts` 665→701、`archive.ts` 1139→1152、`cli.ts` 1033→1094、`summary.ts` 163→174、`pipeline/index.ts` 237→241、`index.ts` 79→85；worker 与 external CSS 各自计数、超出不占总上限名额；1222 条/120 文件；文档 139 篇 |
| 143 | `feat(第142轮): Web 任务级按类型资源配额(maxAssetsByType 校验/回显 + resolveArchiveTypeQuotas + 高级选项 6 输入 + 结果屏类型配额)` | 代码+文档 | `140` | `http-routes.ts` 332→372、`job-state.ts` 242→248、`job-runner.ts` 326→355、`index.html` 347→361、`app.js` 539→566、`result.js` 342→352、`style.css` 1467→1486；新增 `job-type-quota-r142.test.ts` 31 条；1253 条/121 文件；文档 140 篇 |
| 144 | `feat(第143轮): 重建路线采集接入AbortSignal(capture关键边界检查 + downloadAssets AbortSignal.any/取消不记fail + pipeline/runCapture/web job-runner透传)` | 代码+文档 | `141` | `capture.ts` 362→400、`assets.ts` 180→199、`pipeline/index.ts` 241→245、`job-runner.ts` 355→357；新增 `capture-abort-r143.test.ts`（core 12 + web 1）；1266 条/123 文件；文档 141 篇 |
| 145 | `feat(第144轮): CLI 资源上限旗标 --max-assets(解析先于preflight + args登记 + 透传assetLimit)` | 代码+文档 | `142` | `cli.ts` 1094→1119（`parseAssetLimit` 1~5000 校验、`--help` 文案、`assetLimit` 透传）、`util/args.ts` 登记 `VALUE_FLAGS`/`KNOWN_FLAGS`；新增 `cli-max-assets-r144.test.ts` 5 条（非法值快速失败/不触网/旗标透传守卫/本地站超限记 skipped）；1293 条/126 文件；文档 142 篇 |

> 「轮次」是本表的序号，**不是提交数**：一次工作轮次可能含多个提交，纯文档/校验器提交不单独占行。
> 2026-12-06 起每轮的完整口径（旧值 → 新值 → 依据）同时记在上方各轮 `R78` 起的分节，本节只留一行索引。

> 完整的提交历史可用 `git log --date=short --pretty="%ad|%s"` 查看。

---

## 二、口径变更记录（重要）

> 这里记录**文档里的数字/说法变过的地方**，以及为什么变。防止后来人"修正"回旧值。

### 2027-01-01 · 第 144 轮（CLI 资源上限旗标 --max-assets）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1288 条 / 125 文件 | **1293 条 / 126 文件** | 新增 `cli-max-assets-r144.test.ts` 5 条；全量实测 |
| 编号文档篇数 | 141 篇（01~141） | **142 篇（01~142）** | 新增 `docs/142-第144轮CLI资源上限-max-assets.md` |
| CLI 总资源上限 | 无旗标，固定 400（只有库层 `assetLimit` 与 Web 任务级 `assetLimit` 可调） | **`archive --max-assets <n>`（1~5000 的整数，缺省仍 400）**：`parseAssetLimit` 在 `preflight()` 之前校验（非法值/缺值立即失败、不触网、不留目录），透传 `ArchiveOptions.assetLimit`；`util/args.ts` 的 `VALUE_FLAGS`/`KNOWN_FLAGS` 登记 `max-assets` | `cli.ts` 1094→1119、`util/args.ts` 131 行、测试 `cli-max-assets-r144.test.ts` |
| 架构总览架构基线 | 第143轮 / 代码基线 `9bbcf61` / `docs/01–141`；cli.ts 1094、pipeline 245 | **第144轮 / 代码基线 `9bbcf61` 之后 / `docs/01–142`；cli.ts 1119、pipeline 245（其余 core/web 文件行数不变）** | 代码实测行数 + `git log` |

### 2026-12-23 · 第 143 轮（重建路线采集接入协作取消 AbortSignal）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1253 条 / 121 文件 | **1266 条 / 123 文件** | 新增 `capture-abort-r143.test.ts`（core 12 + web 1）；全量实测 |
| 编号文档篇数 | 140 篇（01~140） | **141 篇（01~141）** | 新增 `docs/141-第143轮重建路线采集接入AbortSignal.md` |
| 重建路线取消 | 采集 `capture()` / `downloadAssets()` 不接 signal，取消只在 job-runner 检查点生效 | **重建路线采集接入 `signal`**：`CaptureRequest.signal` → `runCapture` → `capture()` 23 处边界检查（首次在建目录前）+ `downloadAssets` `AbortSignal.any` 中止在途 fetch（外部取消不重试不记 fail；本机单次超时仍重试记 fail） | `capture.ts` 362→400、`assets.ts` 180→199、`pipeline/index.ts` 241→245、`job-runner.ts` 355→357、测试 `capture-abort-r143.test.ts` |
| 架构总览架构基线 | 第142轮 / 代码基线 `3ec1c47` / `docs/01–140`；capture.ts 362、assets.ts 180、pipeline 241、job-runner 355 | **第143轮 / 代码基线 `9bbcf61` / `docs/01–141`；capture.ts 400、assets.ts 199、pipeline 245、job-runner 357** | 代码实测行数 + `git log` |
### 2026-12-22 · 第 142 轮（Web 任务级按类型资源配额 maxAssetsByType）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1222 条 / 120 文件 | **1253 条 / 121 文件** | 新增 `job-type-quota-r142.test.ts` 31 条；全量实测 |
| 编号文档篇数 | 139 篇（01~139） | **140 篇（01~140）** | 新增 `docs/140-第142轮Web任务级按类型资源配额-maxAssetsByType.md` |
| Web 任务级参数 | 预算 `maxArchiveBytes`/`maxTotalBytes`（第137轮）、上限 `maxPages`/`assetLimit`（第139轮） | **新增 `maxAssetsByType` 对象**（6 类资源键、值 1~5000 或数字字符串；白名单校验先于建任务；`{}`/null/缺省不启用；0 直接 400） | `web/src/http-routes.ts` 332→372、`job-runner.ts` 326→355、`job-state.ts` 242→248、测试 `job-type-quota-r142.test.ts` |
| 工作台高级选项与结果屏 | 4 个输入（整站/资源预算、最多页数、资源上限）；镜像摘要无类型配额回显 | **新增 6 个按类型配额输入**（`quota-image`…`quota-other`，`typeQuotas()` 复用 `limitInt`）+ **结果屏镜像摘要回显「类型配额」卡片**（`图片 20 · 字体 4`） | `index.html` 347→361、`app.js` 539→566、`style.css` 1467→1486、`result.js` 342→352 |
| 架构总览架构基线 | 第141轮 / 代码基线 `e40d266` / `docs/01–139`；http-routes 332、job-state 242、job-runner 326；index.html 347 / app.js 539 / result.js 342 / style.css 1467 | **第142轮 / 代码基线 `3ec1c47` / `docs/01–140`；http-routes 372、job-state 248、job-runner 355；index.html 361 / app.js 566 / result.js 352 / style.css 1486** | 代码实测行数 + `git log` |
### 2026-12-20 · 第 141 轮（按资源类型独立配额 maxAssetsByType / --max-type-assets）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1205 条 / 119 文件 | **1222 条 / 120 文件** | 新增 `archive-type-quota-r141.test.ts` 17 条；全量实测 |
| 编号文档篇数 | 138 篇（01~138） | **139 篇（01~139）** | 新增 `docs/139-第141轮按资源类型独立配额-max-type-assets.md` |
| 源文件数 | 84 个 | **85 个** | 新增 `packages/core/src/util/resource-type.ts`（README 目录登记） |
| 资源上限口径 | 只有总数 `assetLimit` 与两档字节预算，不区分类型 | **新增按类型数量配额 `maxAssetsByType` / `--max-type-assets`（6 类）**：在总上限之后判定，超出记 `skipped`/`超过类型配额（type）` 且不占 `assetLimit` 名额；external CSS 计入 style | `util/resource-type.ts`、`archive-resources.ts` 665→701、`archive.ts` 1139→1152、`cli.ts` 1033→1094、`archive-type-quota-r141.test.ts` |
| 门禁 skipped 失败原因 | 一律「超过资源上限被跳过：N 个，副本不完整」 | **拆分两段**：「超过资源上限被跳过：X 个」（含总上限与字节预算）与「超过类型配额被跳过：Y 个」（新），并存时以「；」并列 | `artifacts/summary.ts` 163→174 |
| 架构总览架构基线 | 第140轮 / 代码基线 `53c0d79` / `docs/01–138`；archive.ts 1139、archive-resources 665、summary 163、pipeline 237、cli 1033、index 79 | **第141轮 / 代码基线 `e40d266` / `docs/01–139`；archive.ts 1152、archive-resources 701、summary 174、pipeline 241、cli 1094、index 85、util/resource-type.ts 109（新增）** | 代码实测行数 + `git log` |
### 2026-12-19 · 第 140 轮（前端按屏拆分：结果屏/交付屏独立 result.js）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1201 条 / 118 文件 | **1205 条 / 119 文件** | 新增 `frontend-result-split-r140.test.ts` 4 条；全量实测 |
| 编号文档篇数 | 137 篇（01~137） | **138 篇（01~138）** | 新增 `docs/138-第140轮前端按屏拆分-结果屏独立result.js.md` |
| 前端脚本布局 | `index.html` 按 compare.js → app.js 加载；app.js 848 行（含结果屏/交付屏渲染、review、页内静态检查） | **compare.js → result.js → app.js**；app.js 539 行 + result.js 342 行（`window.KageResult={render}`）；`result.js` 内 `currentJob` 替代 `state.current` | `web/public/result.js`、`app.js`、`index.html`（345→347）、`frontend-result-split-r140.test.ts` |
| 架构总览架构基线 | 第139轮 / 代码基线 `382e726` / `docs/01–137`；index.html 345、app.js 848 | **第140轮 / 代码基线 `53c0d79` / `docs/01–138`；index.html 347、app.js 539、result.js 342、compare.js 198、style.css 1467（core 侧行数不变）** | 代码实测行数 + `git log` |
### 2026-12-19 · 第 139 轮（Web 任务级采集上限 maxPages / assetLimit）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1182 条 / 117 文件 | **1201 条 / 118 文件** | 新增 `job-limits-r139.test.ts` 19 条；全量实测 |
| 编号文档篇数 | 136 篇（01~136） | **137 篇（01~137）** | 新增 `docs/137-第139轮Web任务级采集上限-maxPages与assetLimit.md` |
| Web 任务级上限来源 | 只能改部署级环境变量 `KAGE_ARCHIVE_MAX_PAGES` / `KAGE_ARCHIVE_ASSET_LIMIT` 并重启 | **任务级 `maxPages`（1~50）/ `assetLimit`（1~5000）> 服务端配置**（`resolveArchiveLimits`）；工作台「高级选项」新增两个输入 | `web/src/http-routes.ts` 296→332 行、`job-runner.ts` 308→326 行、`job-state.ts` 235→242 行、`job-limits-r139.test.ts` |
| 工作台高级选项 | 「高级选项（预算，可选）」两个 MB 输入 | **「高级选项（预算与上限，可选）」**：两个 MB 输入 + 最多页数 + 资源上限（`index.html` 334→345、`app.js` 829→848） | `web/public/index.html`、`app.js`、`job-limits-r139.test.ts` |
| 架构总览架构基线 | 第138轮 / 代码基线 `77e596a` / `docs/01–136`；http-routes 296、job-runner 308、job-state 235、index.html 334、app.js 829 | **第139轮 / 代码基线 `382e726` / `docs/01–137`；http-routes 332、job-runner 326、job-state 242、index.html 345、app.js 848（core 侧行数不变）** | 代码实测行数 + `git log` |
### 2026-12-19 · 第 138 轮（并发在途读取预算账本）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1174 条 / 116 文件 | **1182 条 / 117 文件** | 新增 `archive-inflight-budget-r138.test.ts` 8 条；全量实测 |
| 编号文档篇数 | 135 篇（01~135） | **136 篇（01~136）** | 新增 `docs/136-第138轮并发在途读取预算账本.md` |
| 并发读取预算口径 | 每个资源 worker 用开始时的 `remaining` 快照当单次上限（5 个 worker 合计可读 5×remaining；写盘前同步预占兜底） | **共享在途账本**：任一时刻 `committed + 在途 ≤ 上限`；`Content-Length` 预判看 `available()`，逐块 `tryAcquire` 超限即 cancel；被拒立即归还在途 | `core/src/util/bytes.ts` 76→127 行、`core/src/capture/archive-resources.ts` 622→665 行、`archive-inflight-budget-r138.test.ts` |
| 并发超预算实测（5×100KB/50KB） | 总拉取 280KB（各读 56KB） | **总拉取 184KB**（不保证下界；被拒方已拉的块仍算浪费） | `.test-tmp/dbg-r138b.ts` 6 次一致 |
| 架构总览架构基线 | 第137轮 / 代码基线 `77e596a` / `docs/01–135`；archive-resources 622、bytes 76 | **第138轮 / 代码基线 `77e596a` / `docs/01–136`；archive-resources 665、bytes 127（其余文件行数不变）** | 代码实测行数 + `git log` |
### 2026-12-18 · 第 137 轮（任务级预算参数 + CSS 重试 + favicon 门禁校准）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1150 条 / 113 文件 | **1174 条 / 116 文件** | 新增 `archive-css-retry-r137.test.ts` 4 条 + `archive-gate-favicon-r137.test.ts` 5 条 + `job-budget-r137.test.ts` 15 条；新增测试文件 3 个；全量实测 |
| 编号文档篇数 | 134 篇（01~134） | **135 篇（01~135）** | 新增 `docs/135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md` |
| Web 预算来源 | 只有部署级环境变量（`KAGE_ARCHIVE_TOTAL_BYTES` / `KAGE_ARCHIVE_MAX_BYTES`），逐任务不可调 | **任务级 `maxArchiveBytes` / `maxTotalBytes` > 服务端配置 > 不限**（`resolveArchiveBudgets`）；工作台「高级选项」按 MB 输入 | `web/src/http-routes.ts` 259→296 行、`job-runner.ts` 288→308 行、`job-state.ts` 215→235 行、`job-budget-r137.test.ts` |
| CSS 抓取失败语义 | 第 134 轮起计时覆盖「响应头 + 响应体」，但一次瞬时失败即记 fail（R134-3 遗留） | **瞬时失败最多重试 1 次**（超时/连接失败/5xx/408/429）；4xx、策略拒绝、预算跳过不重试；告警文案不变 | `core/src/capture/archive-resources.ts` 578→622 行、`archive-css-retry-r137.test.ts` |
| 完整性门禁口径 | 任何 `status=fail` 资源都判「资源下载失败」—— 无 favicon 的站点因浏览器自动请求 `/favicon.ico` 404 被整站判红 | **自动请求的 `/favicon.ico` + 外部 4xx 不计入门禁失败数**；资源计数仍如实保留并追加告警；5xx/超时/页面引用失败/其它资源失败照旧判红 | `core/src/artifacts/summary.ts` 140→163 行、`archive-gate-favicon-r137.test.ts` |
| 架构总览架构基线 | 第136轮 / 代码基线 `6b8652d` / `docs/01–134`；archive.ts 1139、archive-resources 578、summary 140、config.ts 86、job-runner 288、http-routes 259、job-state 215、app.js 808 | **第137轮 / 代码基线 `c8243a1` / `docs/01–135`；archive.ts 1139、archive-resources 622、summary 163、config.ts 86、job-runner 308、http-routes 296、job-state 235、app.js 829** | 代码实测行数 + `git log` |

### 2026-12-18 · 第 136 轮（并行评审修复：预算预占对齐 + Web 整站预算）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1143 条 / 111 文件 | **1150 条 / 113 文件** | 新增 `archive-budget-reserve-r136.test.ts` 4 条 + `archive-total-bytes-r136.test.ts` 2 条；`config.test.ts` 3→4 条；新增测试文件 2 个；定向与全量实测 |
| 编号文档篇数 | 133 篇（01~133） | **134 篇（01~134）** | 新增 `docs/134-第136轮评审修复-预算预占对齐与Web整站预算配置.md` |
| 整站预算页面预占 | 按未裁剪 `outer` 预占（默认冻结脚本时虚占内联脚本体积） | **按实际写出 HTML 预占**：`keepScripts ? outer : stripExecutableScripts(outer)` + 内容快照字节 | `capture/archive.ts` 1134→1139 行、`archive-budget-reserve-r136.test.ts` 前两条 |
| 预算告警文案 | 预算耗尽时「CSS 跳过（超出总字节预算 0 B）」 | **「剩余额度 0 B / 资源总预算 N B」**（未设整站预算时仍为旧文案） | `capture/archive-resources.ts` 565→578 行、`archive.ts` 下传 `budgetTotalBytes`、`archive-budget-reserve-r136.test.ts` 后两条 |
| Web 整站预算 | 仅 `KAGE_ARCHIVE_MAX_BYTES`（资源）；Web 任务 `byteBudget` 永远为空 | **新增 `KAGE_ARCHIVE_TOTAL_BYTES` → `archiveTotalBytes` → `archiveMaxArchiveBytes` → `maxArchiveBytes`** | `web/src/config.ts` 78→86 行、`web/src/job-runner.ts` 286→288 行、`config.test.ts`、`archive-total-bytes-r136.test.ts` |
| 架构总览架构基线 | 第135轮 / 代码基线 `0a3f081` / `docs/01–133`；archive.ts 1134、archive-resources 565、config.ts 79、job-runner 285 | **第136轮 / 代码基线 `6b8652d` / `docs/01–134`；archive.ts 1139、archive-resources 578、config.ts 86、job-runner 288** | 代码实测行数 + `git log` |

### 2026-12-18 · 第 135 轮（Web 工作台展示归档预算摘要）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1135 条 / 108 文件 | **1143 条 / 111 文件** | 新增 `budget-summary-r135.test.ts`（core 4 条 + web 1 条）与 `archive-response-cancel-r135.test.ts` 3 条；新增测试文件 3 个；定向与全量实测 |
| 编号文档篇数 | 132 篇（01~132） | **133 篇（01~133）** | 新增 `docs/133-第135轮Web工作台展示归档预算摘要-byteBudget.md`；README/docs/README 篇数声明同步 |
| Web 归档摘要预算字段 | `ArchiveSummary` 无 `byteBudget`；Web 运行中与恢复任务都看不到预算摘要 | **`ArchiveSummary.byteBudget?` 透传；`readArchiveArtifact` 经 `parseArchiveByteBudget` 校验 meta 预算（损坏/旧任务丢弃）；`public/app.js` 结果屏新增「归档预算/预算跳过」两张卡片** | `artifacts/types.ts` 288→290 行、`artifacts/summary.ts` 137→140 行、`artifacts/store.ts` 267→291 行、`public/app.js` 788→808 行、`budget-summary-r135.test.ts` |
| 架构总览架构基线 | 第134轮 / 代码基线 `68b3a55` / `docs/01–132`；types 288 行、store 267 行、summary 137 行、app.js 788 行、archive-resources 542 行 | **第135轮 / 代码基线 `0a3f081` / `docs/01–133`；types 290 行、store 291 行、summary 140 行、app.js 808 行、archive-resources 565 行** | 代码实测行数 + `git log` |
| 未消费响应体连接释放 | 第134轮 Content-Length 预检直接返回、非 2xx 资源/CSS 返回时未 cancel 响应体（并行评审 R134-1） | **预检返回前 `body.cancel()`，`!res.ok` 与流异常分支同样 cancel，避免 undici 保留连接** | `capture/archive-resources.ts`、`archive-response-cancel-r135.test.ts` 3 条 |

### 2026-12-18 · 第 134 轮（归档资源预算流式早停）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1131 条 / 107 文件 | **1135 条 / 108 文件** | 新增 `archive-stream-abort-r134.test.ts` 4 条；新增测试文件 1 个；定向与全量实测 |
| 编号文档篇数 | 131 篇（01~131） | **132 篇（01~132）** | 新增 `docs/132-第134轮归档资源预算流式早停与Content-Length预判.md`；README/docs/README 篇数声明同步 |
| 归档资源预算读取 | 判断单资源是否超预算前仍 `arrayBuffer()`/`text()` 读完整个响应体；CSS 拿头后即清超时定时器 | **`readResponseWithLimit` 按剩余预算做 `Content-Length` 预检（超限不读 body）与分块累计（超限立即 `reader.cancel()`）；资源队列与 external CSS 均按剩余预算传单次上限，超预算 skipped 不重试；CSS 超时覆盖 body 读取** | `capture/archive-resources.ts` 451→542 行、`archive-stream-abort-r134.test.ts` |
| 超时 AbortError 语义 | `fetchAttempt`/CSS catch 中 `isAbortError(e)` 一律 `throw abortError()`，本机超时会表现为任务取消 | **仅外部 `signal?.aborted` 抛 `abortError()`；本机超时/流 AbortError 按普通错误返回并走瞬时失败重试规则** | `capture/archive-resources.ts`、`archive-stream-abort-r134.test.ts` 第 4 条 |
| 架构总览架构基线 | 第133轮 / 代码基线 `3f8f0d2` / `docs/01–131`；archive-resources.ts 451 行 | **第134轮 / 代码基线 `68b3a55` / `docs/01–132`；archive-resources.ts 542 行（新增 `readResponseWithLimit`）** | 代码实测行数 + `git log` |

### 2026-12-18 · 第 133 轮（整站归档总字节预算）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1126 条 / 106 文件 | **1131 条 / 107 文件** | 新增 `archive-byte-budget-r133.test.ts` 5 条；新增测试文件 1 个；定向与全量实测 |
| 编号文档篇数 | 130 篇（01~130） | **131 篇（01~131）** | 新增 `docs/131-第133轮整站归档总字节预算-max-archive-bytes.md`；README/docs/README 篇数声明同步 |
| 源文件数 | 83 个 | **84 个** | 新增 `packages/core/src/util/bytes.ts`；README 目录登记同步 |
| 整站总字节预算 | 只有 `--max-bytes` / `maxTotalBytes` 限制资源，无整站总预算 | **新增 `--max-archive-bytes <size>` / `ArchiveOptions.maxArchiveBytes` / `ArchiveRequest.maxArchiveBytes`（≥1 安全整数）：覆盖 `shots/ + content/ + site/`，入口页 HTML/内容快照强制保留，截图/子页/资源按剩余预算跳过，meta 与返回值 `byteBudget` 汇总** | `capture/archive.ts`、`util/bytes.ts`、`archive-byte-budget-r133.test.ts` 第 2~5 条 |
| 架构总览架构基线 | 第132轮 / 代码基线 `82900c5` / `docs/01–130`；archive.ts 1016 行、cli.ts 1021 行、types.ts 272 行、pipeline 234 行 | **第133轮 / 代码基线 `3f8f0d2` / `docs/01–131`；archive.ts 1134 行、utils/bytes.ts 76 行、cli.ts 1033 行、types.ts 288 行、pipeline 237 行** | 代码实测行数 + `git log` |

### 2026-12-18 · 第 132 轮（统一页面身份键 + 多页队列抽离 + sitemap 查询去重）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1121 条 / 105 文件 | **1126 条 / 106 文件** | 新增 `page-frontier-r132.test.ts` 5 条；新增测试文件 1 个；本轮定向与 test 实测 |
| 编号文档篇数 | 129 篇（01~129） | **130 篇（01~130）** | 新增 `docs/130-第132轮页面身份键与多页队列抽离-sitemap查询去重.md`；README/docs/README 篇数声明同步 |
| 源文件数 | 82 个 | **83 个** | 新增 `packages/core/src/capture/page-frontier.ts`；README 目录登记同步 |
| sitemap 查询候选去重 | `discoverSitemapUrls` 不感知 `keepQuery`/`ignoreQueryParams`，仅按原始 href 去重；由 archive BFS 事后去重 | **`discoverSitemapUrls` 支持 `keepQuery`/`ignoreQueryParams`，按 `pageIdentityKey` 在发现阶段合并等价 query 候选（保留首次出现 URL）；默认保持原始 href 去重；单独 ignore 报配对错误** | `sitemap.ts`、`util/query.ts`、`page-frontier-r132.test.ts` 第 3/4/5 条 |
| 多页 BFS 归属 | 去重/过滤/深度计数全内联在 `archive.ts`（1054 行） | **抽到 `capture/page-frontier.ts`（99 行）；`archive.ts` 1048→1054→1016 行；页面身份键统一为 `util/query.ts` `pageIdentityKey`（公共导出）** | `archive.ts`、`page-frontier.ts`、`query.ts`、`index.ts`；代码实测行数 |
| 架构总览架构基线 | 第131轮 / 代码基线 `71eb1b1` / `docs/01–129`；archive.ts 1054 行、sitemap 192 行、query 72 行、index 78 行 | **第132轮 / 代码基线 `82900c5` / `docs/01–130`；archive.ts 1016 行、page-frontier.ts 99 行、sitemap 205 行、query 83 行、index 79 行** | 代码实测行数 + `git log` |

### 2026-12-17 · 第 131 轮（代码评审修复）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1119 条 / 104 文件 | **1121 条 / 105 文件** | 新增 `review-r131.test.ts` 2 条；新增测试文件 1 个；本轮定向与 test 实测 |
| 编号文档篇数 | 128 篇（01~128） | **129 篇（01~129）** | 新增 `docs/129-第131轮代码评审修复.md`；README/docs/README 篇数声明同步 |
| `ignoreQueryParams` 组合约束 | 未开 `keepQuery` 传 `ignoreQueryParams` 静默无效；CLI 只有 `--ignore-query-params` 不报错 | **必须配合 `keepQuery`/`--keep-query`，否则库层与 CLI 直接报错**（`ignoreQueryParams 需要 keepQuery=true 才生效…` / `--ignore-query-params 需要与 --keep-query 一起使用`） | `archive.ts`、`cli.ts`、`review-r131.test.ts` 第 1/2 条 |
| 参数校验与副作用顺序 | `archive()` 先 `mkdir` 再校验参数；CLI archive 先 `preflight` 网络请求再在构造参数时校验 | **`archive()` 全部参数校验通过后才创建任务目录；CLI archive 全部本地参数校验先于 `preflight`，参数错立即退出不触网** | `archive.ts`、`cli.ts`、`review-r131.test.ts` 第 1/2 条 |
| 公共入口死类型 | 第130轮导出 `NormalizeQueryOptions`（无任何函数使用） | **删除该类型导出，仅保留 4 个 query 纯函数** | `util/query.ts`、`index.ts` |
| 架构总览架构基线 | 第130轮 / 代码基线 `2a3d774` / `docs/01–128`；archive.ts 1048 行、cli.ts 1010 行、query.ts 77 行、index.ts 79 行 | **第131轮 / 代码基线 `71eb1b1` / `docs/01–129`；archive.ts 1054 行、cli.ts 1021 行、query.ts 72 行、index.ts 78 行** | 代码实测行数 + `git log` |

### 2026-12-17 · 第 130 轮（查询参数规范化与忽略规则）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1114 条 / 103 文件 | **1119 条 / 104 文件** | 新增 `query-normalize-r130.test.ts` 5 条；新增测试文件 1 个；本轮定向与 test 实测 |
| 编号文档篇数 | 127 篇（01~127） | **128 篇（01~128）** | 新增 `docs/128-第130轮查询参数规范化与忽略规则.md`；README/docs/README 篇数声明同步 |
| keepQuery 查询口径 | 按 `origin+pathname+search` 精确比较，不做参数排序、无忽略规则 | **参数按名升序稳定排序后比较；`--ignore-query-params` 支持精确名/末尾 `*` 通配（≤50 条/≤100 字符）；`crawl.ignoredQueryParams` 落盘；抓取仍用首次遇到原 URL** | `util/query.ts`、`archive.ts`、`rewrite.ts`、`cli.ts`；`query-normalize-r130.test.ts` |
| HTML 属性 URL 解析 | 直接使用属性原始值，`&amp;` 导致多参数资源/链接无法匹配 | **先解码 `&amp;`/`&#38;`/`&#x26;` 再解析；写回原站/外链时 `&`→`&amp;` 转义** | `capture/rewrite.ts`；`query-normalize-r130.test.ts` 第 3/4 条 |
| 架构总览架构基线 | 第129轮 / 提交 `f0aed92` / `docs/01–127` | **第130轮 / 代码基线 `2a3d774` / `docs/01–128`；archive.ts 1048 行、types.ts 272 行，新增 `util/query.ts` 77 行，修正已完成的配置集中化/前端拆分后续项口径** | 代码实测行数 + `git log` |

### 2026-12-17 · 第 129 轮（英文文档体系提升）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 编号文档篇数 | 126 篇（01~126） | **127 篇（01~127）** | 新增 `docs/127-第129轮英文文档体系提升.md`；README/docs/README 篇数声明同步 |
| 英文文档数量 | 5 个文件（README + usage/architecture/limitations/real-site-test） | **14 个文件（README 中心 + 13 篇指南）**：新增 quickstart/cli-reference/web-workbench/artifacts/verification/security/development/troubleshooting/release-history | `docs/en/` 目录；`check-docs` 英文无孤儿 13 篇全部登记 |
| 架构总览基线 | 第128轮 / 提交 `21fa078` / `docs/01–126`；server 411 行、重复旧 Frontend 行、后续项写配置未集中/前端单文件 | **第129轮（文档轮）/ 代码基线 `f0aed92` / `docs/01–127`；server 446 行、preflight 346、job-runner 285、job-state 228、mirror-verify 664；删重复行；配置/前端后续项按 127/128 轮现状改写** | 代码实测行数 + `git log` + `docs/116`/`docs/en/architecture.md` |
| 单元测试/文件数 | 1114 条 / 103 文件（未变） | **1114 条 / 103 文件** | 本轮为纯文档轮，未改代码；test 实测 |

### 2026-12-17 · 第 128 轮（前端拆分 compare.js）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1112 条 / 102 文件 | **1114 条 / 103 文件** | 新增 `frontend-compare-split.test.ts` 2 条（结构守卫 + VM 运行）；新增测试文件 1 个；本轮 test 实测 |
| 编号文档篇数 | 125 篇（01~125） | **126 篇（01~126）** | 新增 `docs/126-第128轮前端拆分-对比面板独立compare.js.md`；README/docs/README 篇数声明同步 |
| 前端文件 | `public/app.js` 945 行内联对比面板；index 加载 316 行 | **`public/compare.js` 198 行（`window.KageCompare={render,init}`）；app.js 945→788 行；index 317 行先 compare.js 后 app.js；style.css 1448 不变** | `frontend-compare-split.test.ts`；`node --check` 两个脚本 |

### 2026-12-17 · 第 127 轮（Web 配置集中化 + 对比忽略规则）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1108 条 / 101 文件 | **1112 条 / 102 文件** | 新增 `config.test.ts` 3 条 + `http-routes.test.ts` ignore 1 条；新增测试文件 1 个；本轮 test 实测 |
| 编号文档篇数 | 124 篇（01~124） | **125 篇（01~125）** | 新增 `docs/125-第127轮Web配置集中化与对比忽略规则.md`；README/docs/README 篇数声明同步 |
| Web 配置解析 | `server.ts` 内本地 `envInt`/常量块（端口非法可 NaN、空白 host 为空） | **`web/config.ts`：`parseWebConfig`/`envInt`/`runnerConfigFor` 纯函数，非法/空白/越界回落默认；server 460→446 行** | `config.ts` + `config.test.ts`；`server.ts` |
| Web 对比忽略规则 | `/api/compare` 无忽略规则、面板无输入 | **API 可重复 `ignore`（≤20 条/单条 ≤500 字符/非法 400）透传 `ignoreAssetPatterns`；面板 `#compare-ignore` 单输入（多条用 `|`）+ localStorage 记忆** | `http-routes.ts` 245→259；`http-routes.test.ts` 7 条；`index.html` 316/app.js 945/style.css 1448 |

### 2026-12-17 · 第 126 轮（Web 任务对比）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1106 条 / 101 文件 | **1108 条 / 101 文件** | `http-routes.test.ts` 新增 `GET /api/compare` 2 条；本轮 test 实测 |
| 编号文档篇数 | 123 篇（01~123） | **124 篇（01~124）** | 新增 `docs/124-第126轮Web任务对比-API与工作台对比面板.md`；README/docs/README 篇数声明同步 |
| Web 路由数 | 7 条（http-routes 224 行） | **8 条（+`GET /api/compare`，245 行）** | `http-routes.ts`；四类错误码 400/404/409/422 + 200 报告 |
| 工作台对比 | 无 Web UI 对比入口 | **首屏 `#compare`「对比两次镜像」面板（S4 镜像任务≥2 时显示；app.js 788→935，style.css 1345→1435，index.html 297→314）** | `public/{index.html,app.js,style.css}`；`renderCompare/renderCompareResult/runCompare` |

### 2026-12-17 · 第 125 轮（归档对比增强二）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1104 条 / 101 文件 | **1106 条 / 101 文件** | `archive-diff-r122.test.ts` 新增 extraShots 视觉与 htmlChange 摘要 2 条；本轮 test 实测 |
| 编号文档篇数 | 122 篇（01~122） | **123 篇（01~123）** | 新增 `docs/123-第125轮归档对比增强二-额外视口视觉与HTML差异摘要.md`；README/docs/README 篇数声明同步 |
| 归档对比视觉范围 | 主视口 `visual` + 逐页 `visualChanged` | **主视口 + 双方同 width `extraShots` 逐个 `extraVisuals`；任一视口 <99.9 即页面 `visualChanged`** | `verify/archive-diff.ts`；`archive-diff-r122.test.ts` 8 条 |
| HTML 变化信息 | 仅 `htmlChanged` 哈希布尔 | **`pages[].htmlChange` 首个差异片段摘要（offset/长度/before/after ≤260 字符）+ `htmlChangePreview` 导出** | `verify/archive-diff.ts`；`archive-diff-r122.test.ts` htmlChange 用例 |

### 2026-12-17 · 第 124 轮（归档资源总字节预算）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1102 条 / 101 文件 | **1104 条 / 101 文件** | `archive-resources.test.ts` 新增总字节预算 2 条；本轮 test 实测 |
| 编号文档篇数 | 121 篇（01~121） | **122 篇（01~122）** | 新增 `docs/122-第124轮归档资源总字节预算-max-bytes.md`；README/docs/README 篇数声明同步 |
| 归档资源预算 | 只有 `assetLimit` 数量上限，无总字节边界 | **`--max-bytes <size>` / `ArchiveOptions.maxTotalBytes` / `ArchiveRequest.maxTotalBytes` / Web `KAGE_ARCHIVE_MAX_BYTES`；CSS+资源写盘字节合计受限，超出 `skipped`/`超过总字节预算`；`ArchiveResourceOutput.totalBytes`** | `archive-resources.ts` / `archive.ts` / `pipeline` / `cli.ts` / `server.ts` / `job-runner.ts`；`archive-resources.test.ts` 7 条 |

### 2026-12-17 · 第 123 轮（归档对比增强）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1100 条 / 101 文件 | **1102 条 / 101 文件** | `archive-diff-r122.test.ts` 新增子页视觉变化、资源忽略规则+非法正则 2 条；本轮 test 实测 |
| 编号文档篇数 | 120 篇（01~120） | **121 篇（01~121）** | 新增 `docs/121-第123轮归档对比增强-逐页截图视觉与资源忽略规则.md`；README/docs/README 篇数声明同步 |
| 归档对比视觉 | 仅入口 `entryVisual` | **共同页两侧有 `pages[].shot` 时逐页 `visual`/`visualChanged`/`summary.pagesVisualChanged`；入口未命中仍回退 entryShot** | `verify/archive-diff.ts`；子页仅截图变化用例 |
| 归档对比资源噪声 | 资源按完整 URL 比对，动态 URL 产生增删噪声 | **`--ignore-asset <regex>` / `ignoreAssetPatterns` 忽略匹配资源；`summary.assetsIgnored` 计数** | 百度两次归档 4 条规则捕获 38 条动态资源后 `changed=false`；`archive-diff-r122.test.ts` |

### 2026-12-17 · 第 122 轮（归档对比 / keep-query）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1094 条 / 99 文件 | **1100 条 / 101 文件** | 新增 keep-query 2、archive-diff 4；本轮 test 实测 |
| 编号文档篇数 | 119 篇（01~119） | **120 篇（01~120）** | 新增 `docs/120-第122轮两次归档差异对比与查询参数多页.md`；README/docs/README 篇数声明同步 |
| CLI 命令数 | 10 条（capture/archive/serve/diff/health/build/build-mobile/tokens/plan/all） | **11 条（+ compare）** | `cli.ts` 新增 `kage compare <jobA> <jobB> [--json]`；README 目录同步 |
| 多页 query 策略 | 固定按 `origin+pathname` 去重，忽略 query | **默认不变；新增 `--keep-query` / `keepQuery:true` 按 `origin+pathname+search` 精确去重与导航本地化，`crawl.keepQuery` 落盘** | `archive.ts`/`rewrite.ts`/`types.ts`/`cli.ts`；`keep-query-r122.test.ts` |
| 变更对比 | 无内建对比（仅人工看两份 meta） | **新增 `diffArchives` + `kage compare`（页面/正文/资源/入口画面，`--json`）** | `verify/archive-diff.ts`；`archive-diff-r122.test.ts` 与真实百度归档验证 |

### 2026-12-17 · 第 121 轮（多页发现/队列取消/挑战页）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1078 条 / 96 文件 | **1094 条 / 99 文件** | 新增 sitemap 6、preflight 3、job-queue 3、jobs-queue 集成 1、http-routes 1、job-runner 2；本轮 test 实测 |
| 编号文档篇数 | 118 篇（01~118） | **119 篇（01~119）** | 新增 `docs/119-第121轮多页发现增强-任务队列取消-挑战页识别.md`；README/docs/README 篇数声明同步 |
| 多页发现 | `<a href>` BFS + maxPages | **+ includePaths/excludePaths（pathname 正则）+ maxDepth + 同源 sitemap 候选（默认开，maxPages>1）+ `crawl` 摘要** | `archive.ts`/`sitemap.ts`；CLI `--include/--exclude/--depth/--no-sitemap` |
| Web 任务调度 | POST 立即启动，无并发/取消 | **JobQueue 串行排队默认并发 1（`KAGE_WEB_MAX_CONCURRENCY` 1~8）；`POST /api/jobs/:id/cancel`；协作 AbortSignal；`failure.code=CANCELLED`** | `web/job-queue.ts`/`server.ts`/`http-routes.ts`/`job-runner.ts`/`util/abort.ts` |
| 预检分类 | http-error/cross-domain/empty-shell/canvas-only | **+ challenge（反爬/人机验证挑战页；403/429/503 在 http-error 前识别）** | `preflight.ts` `detectChallenge`/`CHALLENGE_MARKERS`；CLI archive 也拦 challenge |

### 2026-12-17 · 第 120 轮（镜像内容完整性/多视口/Shadow DOM）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 单测 / 文件数 | 1067 条 / 94 文件 | **1078 条 / 96 文件** | 新增 `content-similarity.test.ts`（5）与 `mirror-r120.test.ts`（4）；本轮 test 实测 |
| 编号文档篇数 | 117 篇（01~117） | **118 篇（01~118）** | 新增 `docs/118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md`；README/docs/README 篇数声明同步 |
| 镜像硬门 | 资源完整 + 逐页像素/破图/字体/本地请求 | **+ 文字内容相似度（默认 95）+ remoteDeps 必须 0 + 默认多视口（1440/375）逐页逐视口** | `verifyMirror` 第 120 轮改动；百度实测文字 100%、视口 2/2 |
| 归档每页产物 | `shot`（主视口截图） | **+ `extraShots`（默认 375）+ `content`（content/page-N.json）** | `archive.ts` 第 120 轮；旧任务缺字段跳过新门 |
| 镜像采集范围 | light DOM + 单视口 | **+ open Shadow DOM / adoptedStyleSheets 声明式模板 + 默认 375 额外视口** | `shadow-dom.ts`/`archive.ts`/`mirror-verify.ts`；closed shadowRoot 仍不可采集 |
| archive.meta 顶层 | 无远程依赖清单 | **+ `remoteDeps: { count, urls }`**；旧任务回退 `rewrite.htmlKeptRemote` | `archive.ts`/`mirror-verify.ts` |

### 2026-12-17 · 第 119 轮（文档提升二）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| check-docs 检查项 | 15 项（只覆盖中文文档与根 README/CHANGELOG 链接） | **18 项**：新增英文文档内链有效、中英文语言切换互链完整（12 对）、docs/en 英文文档无孤儿 | `scripts/check-docs.mjs` 更新；本轮输出 18/18 |
| 英文当前文档 | 4 篇（README/usage/architecture/limitations） | **5 篇**：新增 `docs/en/real-site-test.md`（第116轮百度实测英文版），`docs/114` 顶部加英文切换 | `docs/en/README.md` 登记；语言切换守卫覆盖 |
| 编号文档篇数 | 116 篇（01~116） | **117 篇（01~117）** | 新增 `docs/117-第119轮文档提升二-双语文档门禁与英文补全.md`；README/docs/README 篇数声明同步 |
| 单测 / 文件数 | 1067 条 / 94 文件 | **1067 条 / 94 文件**（无代码变更） | 文档轮不改测试 |

### 2026-12-17 · 第 118 轮（中英文双语文档）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 文档语言 | 仅中文（116 篇编号文档 + 中文 README） | 中文主入口 `README.md` + 英文入口 `README.en.md`；英文当前文档 `docs/en/{README,usage,architecture,limitations}.md`；历史中文记录不逐轮翻译 | 采用 GitHub 双语项目常见做法（默认 README 主语言+语言切换+同仓维护） |
| 导航切换 | 无语言切换链接 | `README.md` / `README.en.md` / `docs/README.md` / `docs/en/README.md` / docs/115 / docs/116 / docs/22 顶部互链 | 中文文档链接检查通过 |
| 编号文档篇数 | 116 篇（01~116） | **116 篇（01~116，不变）** | `docs/en/` 下英文文档不参与编号文档计数；README/docs/README 篇数声明不变 |
| 单测 / 文件数 | 1067 条 / 94 文件 | **1067 条 / 94 文件**（无代码变更） | 文档轮不改测试 |

### 2026-12-17 · 第 117 轮（文档提升轮）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 文档篇数 | 114 篇（01~114） | **116 篇（01~116）** | 新增 `docs/115-第117轮使用指南-从URL到落地镜像.md`、`docs/116-第117轮架构总览与模块地图.md`；README 与 docs/README 篇数声明同步 |
| 上手入口 | README 顶部直接进入「当前实现范围」，快速开始先讲 Web/R84 试用与重建 | 顶部新增「30 秒上手（镜像路线）」直接 `archive www.baidu.com` + `serve`；「快速开始」置顶镜像路线并补 archive 产物目录 | 用户真实诉求「输入 URL 把外衣拔下来」 |
| 维护者文档 | 只有分散的落地记录，无当前模块地图/扩展规则总览 | 新增 docs/116：模块地图/数据流/契约归属/测试守卫/扩展规则表/架构后续 | 与当前代码（第116轮）逐项核对 |
| docs/README 接手路径 | 21 条从 docs/100 倒序的历史条目，footer 停在第107轮 | 1~14 条最新在前（116→115→114→...→100→22→CHANGELOG→01），新增 §零三分钟上手、维护规则 5 步、漂移表 | `check-docs` 第 1/10/14 项通过 |
| 单测 / 文件数 | 1067 条 / 94 文件 | **1067 条 / 94 文件**（无代码变更） | 文档轮不改测试 |

### 2026-12-17 · 第 116 轮（真实站点落地实测与百度修复）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 裸域名输入 | `checkCaptureUrl("www.baidu.com")` 报需要带协议 | 形似域名/localhost/IP 的裸地址自动补 `https://`；非法词与敏感协议仍拒绝 | `cssurl-url.test.ts` 新增 1 条；真实 CLI 用 `www.baidu.com` 实测通过 |
| 统计像素空响应 | 2xx 且 0 字节的埋点响应记资源失败（百度首轮失败 15，画面却 100%） | 网络监听跳过 204 或 2xx + Content-Length:0；404/5xx/显式 HTML 引用仍正常暴露 | `archive-resources.test.ts` 新增 1 条；百度复测失败 15→0、资源 142/0/0 |
| 百度真实落地指标 | 无实测记录 | 142 资源成功/0 失败/0 跳过；564 引用全本地化；镜像画面 100%（1440×900 diff 0）；site 143 文件 1.19MB | 任务 `.test-tmp/r116-baidu2/20261217021314-4b826844` 的 meta / mirror-report / shots |
| 单测 / 文件数 | 1065 条 / 94 文件 | **1067 条 / 94 文件** | 既有测试文件新增 2 条（+2，无新增文件） |
| 文档篇数 | 113 篇（01~113） | **114 篇（01~114）** | 新增 `docs/114-第116轮真实站点落地实测与百度修复.md` |

### 2026-12-17 · 第 115 轮（core 公共入口与 Web 消费边界收敛）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| Web 消费 core 方式 | `packages/web/src/*.ts` 17 处深层导入 `../../core/src/*` | 全部改为从 workspace 包名 `@kage/core` 导入，深层导入 0 处 | core `index.ts` 补全出口；结构守卫遍历 web/src 断言 |
| core 公共 API 面 | 缺 archive/verifyMirror/artifacts/preflight/url/path/mime 出口 | `index.ts` 导出上述能力与类型（含 `export * from "./artifacts/types"`） | `@kage/core` 运行时契约测试通过 |
| 单测 / 文件数 | 1062 条 / 93 文件 | **1065 条 / 94 文件** | 新增 `core-public-api.test.ts` 3 条（+3） |
| 文档篇数 | 112 篇（01~112） | **113 篇（01~113）** | 新增 `docs/113-第115轮core公共入口与Web消费边界.md` |

### 2026-12-17 · 第 114 轮（Web 路由处理抽取）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 路由处理归属 | `handle`（6 条路由/SSE/静态）内联在 `web/server.ts` | 抽到 `web/http-routes.ts` 的 `handleRequest(req,res,deps)`；任务表/订阅者/运行器启动经 `HttpRouteDeps` 注入 | server.ts 575→406 行、http-routes.ts 207 行；typecheck:all 通过 |
| 任务形状类型 | `Job` 定义在 server 本地 | `Job` 定义在 `web/job-runner.ts`（job-runner 242→253 行），server/http-routes 共用 | 结构守卫通过 |
| 测试形态 | 路由校验/建任务只能经 HTTP 服务测试 | 新增 `http-routes.test.ts` 3 条直接调 handleRequest（no网络）+ 结构守卫 | 定向 26 条通过；Web 生命周期/SSE/zip/状态机 33 条回归通过 |
| 单测 / 文件数 | 1059 条 / 92 文件 | **1062 条 / 93 文件** | 新增 `http-routes.test.ts` 3 条（+3） |
| 文档篇数 | 111 篇（01~111） | **112 篇（01~112）** | 新增 `docs/112-第114轮Web路由处理抽取.md` |

### 2026-12-17 · 第 113 轮（Web HTTP I/O 原语抽取）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| HTTP I/O 归属 | `sendJson`/`readBody`/`safeResolve`/`decodePathComponent`/`serveFile`/`HttpError` 内联在 `web/server.ts` | 抽到 `web/http-io.ts`；server 保留 `safeResolve`/`decodePathComponent` 兼容导出 | server.ts 646→575 行、http-io.ts 91 行；typecheck:all 通过 |
| 测试形态 | 路径穿越/1MB 上限/非法编码只能经整条 HTTP 测试间接覆盖 | 新增 `http-io.test.ts` 4 条直接验证（无网络）+ 结构守卫 | 定向 23 条通过；Web 生命周期/SSE/zip 15 条回归通过 |
| 单测 / 文件数 | 1055 条 / 91 文件 | **1059 条 / 92 文件** | 新增 `http-io.test.ts` 4 条（+4） |
| 文档篇数 | 110 篇（01~110） | **111 篇（01~111）** | 新增 `docs/111-第113轮WebHTTP原语抽取.md` |

### 2026-12-17 · 第 112 轮（Web 任务运行器抽取）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 运行器归属 | `runPipeline` / `artifactRel` / `readFidelity` 内联在 `web/server.ts`，读取模块级常量 | 抽到 `web/job-runner.ts`；配置经 `JobRunnerConfig` 由 server 注入；server 保留 `artifactRel` 兼容导出 | server.ts 837→646 行、job-runner.ts 242 行；typecheck:all 通过 |
| 测试形态 | 运行器行为只能通过 HTTP 服务/源码断言验证 | 新增 `job-runner.test.ts` 3 条：真实走预检失败的 S1→FAILED 推进、防重入、兼容导出与结构守卫 | 定向 10 条通过；Web HTTP/生命周期/SSE/状态机 44 条回归通过 |
| 单测 / 文件数 | 1052 条 / 90 文件 | **1055 条 / 91 文件** | 新增 `job-runner.test.ts` 3 条（+3） |
| 文档篇数 | 109 篇（01~109） | **110 篇（01~110）** | 新增 `docs/110-第112轮Web任务运行器抽取.md` |

### 2026-12-17 · 第 111 轮（页面冻结快照原语统一）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 截图前冻结准备 | archive / mirror-verify / verify.ts 三处各自手写 `addStyleTag(NO_ANIM_CSS)` + 图片 decode（仅 archive 有两帧 rAF） | 抽到 `capture/page-snapshot.ts` 四个原语；三处共用；mirror-verify 补齐两帧 rAF，archive/verify.ts 动作不变 | 定向 25 条通过；mirror-r107 + archive-multipage 4 条浏览器回归通过 |
| 单测 / 文件数 | 1048 条 / 89 文件 | **1052 条 / 90 文件** | 新增 `page-snapshot.test.ts` 4 条（+4） |
| 文档篇数 | 108 篇（01~108） | **109 篇（01~109）** | 新增 `docs/109-第111轮页面冻结快照原语统一.md` |

### 2026-12-17 · 第 110 轮（归档资源图下载模块抽取）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 资源图下载归属 | CSS/JS 递归下载、并发 worker、重试/写盘容错内联在 `capture/archive.ts` | 抽到 `capture/archive-resources.ts` 的 `downloadArchiveResources`；`archive.ts` 只保留浏览器抓页/重写/落盘并 re-export 旧函数 | `archive.ts` 1071→812 行、`archive-resources.ts` 383 行；typecheck:all 通过 |
| 回归测试形态 | 资源队列边界只能靠浏览器集成测试 | 新增不开浏览器的 `archive-resources.test.ts` 4 条（HTTP fixture 约 0.5s）+ 架构守卫；浏览器测试仍回归 | `npx vitest run archive-resources/archive-write/gate-independence/...` 36 条通过；`mirror-r107` + `archive-multipage` 4 条通过 |
| 单测 / 文件数 | 1044 条 / 88 文件 | **1048 条 / 89 文件** | 新增 `archive-resources.test.ts` 4 条（+4） |
| 文档篇数 | 107 篇（01~107） | **108 篇（01~108）** | 新增 `docs/108-第110轮归档资源图下载模块抽取.md` |

### 2026-12-17 · 第 109 轮（镜像产物契约与架构边界收敛）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 产物契约归属 | `archive.meta.json` / `mirror-report.json` 字段在 archive.ts、mirror-verify.ts、web/server.ts 三处手写同步 | core `artifacts/types.ts` 定义类型，`store.ts` 统一读写与恢复解析，Web 只做 Job 映射 | 新增 `packages/core/src/artifacts/{types,summary,store}.ts`；`readArchiveArtifact` 复用 `summarizeArchive` |
| 门禁摘要归属 | `summarizeArchive` 定义在 `packages/web/src/server.ts` | 定义在 `packages/core/src/artifacts/summary.ts`，Web 导入并 re-export；门禁口径不变 | `server.ts` 1005→837 行；架构守卫断言 server 不再本地实现 summary |
| 镜像摘要/门禁类型 | `ArchiveSummary` / `IntegrityGate` 定义在 `web/src/job-state.ts` | 定义在 core `artifacts/types.ts`，`job-state.ts` 复合并 re-export | typecheck:all 两端严格检查通过 |
| 单测 / 文件数 | 1037 条 / 87 文件 | **1044 条 / 88 文件** | 新增 `archive-artifact-contract.test.ts` 6 条 + `mirror-summary.test.ts` 1 条（+7） |
| 文档篇数 | 106 篇（01~106） | **107 篇（01~107）** | 新增 `docs/107-第109轮镜像产物契约与架构边界收敛.md` |

### 2026-12-17 · 第 108 轮（镜像多页逐页画面校验）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 镜像画面校验范围 | 只比对入口页（子页只查本地请求失败） | 逐页比对所有带原站截图的归档页（`pages[]`、子页 `mirror/pages/page-N/render.png`/`diff.png`）；旧任务无 `pages[].shot` 仍只校验入口 | `archive.ts` 每页截图 + `mirror-verify.ts` 逐页循环；element-plus 2 页实测 99.4% / 99.1% |
| 归档截图产物 | 只有入口 `shots/1440.png` | 入口 `shots/1440.png` + 子页 `shots/pages/page-N.png`，meta.pages[].shot 记录 | `.test-tmp/r108-ep/20261216162443-930a63df` |
| 单测 / 文件数 | 1035 条 / 86 文件 | **1037 条 / 87 文件** | 新增 `mirror-multipage-r108.test.ts` 2 条 |
| 文档篇数 | 105 篇（01~105） | **106 篇（01~106）** | 新增 `docs/106-第108轮镜像多页逐页画面校验.md` |
| 镜像摘要字段 | `mirror` 只有像素/破图/字体/请求指标 | 新增 `pagesChecked` / `pagesPassed`（前端「画面校验页」卡片），恢复任务读回 `pages` | `server.ts` + `job-state.ts` + `app.js` |

### 2026-12-16 · 第 107 轮（镜像资源补全与画面校验）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 镜像资源采集 | 只扫 HTML 常规 src/href/srcset + 网络监听（含埋点接口） | 新增 data-src/data-srcset/data-original/data-lazy-src/data-poster、style 属性 url()、data-bg、SVG image、performance 兜底；过滤 xhr/fetch/beacon/other | 第 107 轮 `archive.ts`；本地 fixture + element-plus 实测 |
| CSS @import 链 | `@import` CSS 只下载不解析内部 url()、不重写；style 属性 url() 不重写 | worker 递归解析 css-ref 并加入 cssLocalMap；style 属性重写并转义引号 | 单测断言嵌套 theme.css 与 bg.png 下载、HTML style 属性转义 |
| 镜像门禁 | 仅资源下载成功/引用失败/超限 | 增加 `verifyMirror`：原站截图 vs 本地 HTTP 镜像像素（阈值 90）、破图、字体失败、本地请求失败；gate.failures 带画面校验原因 | `mirror-verify.ts` + server `summarizeArchive` + CLI |
| 埋点假红 | element-plus Google Analytics `/g/collect` 空响应 → 资源失败 2 → 门禁假红 | 过滤非渲染请求 → 资源成功 104 / 失败 0 | `.test-tmp/r107-ep2/20261216143902-930a63df` |
| 镜像实测 | 无画面校验数据 | element-plus 1440×2168 vs 1440×2168、diff 0/3,121,920、相似度 100%、破图 0/6、字体失败 0、本地请求失败 0 | `.test-tmp/r107-ep/20261216143723-930a63df/mirror-report.json` |
| 镜像脚本策略 | outerHTML 保留原站 `<script>`，在已执行快照上二次注入（example.com 重复段落/SVG，1440×900 vs 1303、相似度 67.5%） | **默认冻结可执行脚本/内联事件、跳过脚本下载**；`--keep-scripts` 保留交互；example.com 100%、element-plus 99.4% 通过 | `stripExecutableScripts`；`.test-tmp/r107-ex3/20261216145604-b559c7ed`、`.test-tmp/r107-ep4/20261216145615-930a63df` |
| 单测 / 文件数 | 1028 条（实际 1029）/ 84 文件 | **1035 条 / 86 文件** | 新增 `mirror-r107.test.ts` 2 条 + `mirror-summary.test.ts` 3 条 + `rewrite.test.ts` 1 条（+6） |
| 文档篇数 | 104 篇（01~104） | **105 篇（01~105）** | 新增 `docs/105-第107轮镜像资源补全与画面校验.md` |

### 2026-12-16 · 第 106 轮（SVG 图形原语与定义元素还原）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 重建路线 SVG 支持 | 只输出 `svg/path/g` 真标签；rect/circle/use/defs/clipPath/渐变/stop 退化为 div 不渲染 | **rect/circle/ellipse/line/polyline/polygon/use/defs/clipPath/mask/linearGradient/radialGradient/stop 输出真标签**（白名单属性 + 读侧过滤） | 第 106 轮 `script.ts` + `schema.ts` + `transpile.ts`；element-plus 新采集产物 rect 20 / circle 8 / defs 3 / clipPath 2 |
| IR 节点字段 | 只有 d/viewBox/svgFill/svgStroke/svgStrokeWidth | 新增可选 `svgAttrs`（白名单属性，截断保护） | 几何/引用属性（x/y/width/height/r/points/href/id/渐变 stop 等）computed style 拿不到 |
| SVG 元素采集跳过判据 | 零尺寸无文字叶子直接跳过 | SVG 命名空间元素一律保留（defs/stop/use 等零尺寸节点不丢） | 否则 gradient/stop/clipPath/use 引用断链 |
| 子目录路由重跑 build 备份 | 只建 `.prev/out`，子目录入口 copyFile ENOENT | 对备份目标父目录递归建目录 | 新采集 element-plus `/zh-CN/` 重跑 build 实测 |
| 单测 / 文件数 | 1023 条 / 83 文件 | **1028 条 / 84 文件** | 新增 `svg-primitives.test.ts` 4 条 + `capture-script.test.ts` 1 条 |
| 文档篇数 | 103 篇（01~103） | **104 篇（01~104）** | 新增 `docs/104-第106轮SVG图形原语与定义元素还原.md` |

### 2026-12-16 · 第 105 轮（子目录入口校验与旧产物误归因更正）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| apple 当前代码门禁结论 | 第 104 轮：99.3 / 90.6，false（文字缺 56/87、空壳 SVG 3） | **当前代码重跑：99.7 / 95.2，true**（文字 87/87、SVG 32/32 空壳 0） | 第 104 轮量的是早于 R81 的旧 `out/`；`out-r105` 重新直译后 footer 嵌套正常 |
| element-plus 当前代码门禁结论 | 第 104 轮：98.2 / 81.4，false（空壳 SVG 5、资源缺 1） | **当前代码重跑：99.4 / 86.1，true**（SVG 12/12 空壳 0、资源缺 0） | 同上；旧 `out/` 早于 R104 SVG 嵌套修复 |
| 子目录路由入口引用检查 | `checkRefs(outDir, path.basename(htmlPath), cssRel)`（恒传 `index.html`） | `checkRefs(outDir, entryRel, cssRel)`，`entryRel = path.relative(outDir, htmlPath)` 统一 `/` | `/zh-CN/` 站点入口在 `zh-CN/index.html`，旧实现误报 `entry:index.html 不存在` |
| `verify.ts` 行号锚点 | `verify.ts:522-523` | `verify.ts:527-528` | 资源检查新增 `entryRel` 注释与计算（4 行）后下移 |
| 单测 / 文件数 | 1022 条 / 83 文件 | **1023 条 / 83 文件** | `verify-content-gate.test.ts` 新增子目录入口浏览器测试 1 条 |
| 文档篇数 | 102 篇（01~102） | **103 篇（01~103）** | 新增 `docs/103-第105轮子目录入口校验与旧产物误归因更正.md` |

### 2026-12-16 · 第 104 轮（内容完整性门禁校准）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| contentGate 判据版本 | version 1（第 102 轮） | **version 2**（第 104 轮） | 旧版伪元素只数原生 computed pseudo 会误报落地的 data-pseudo；innerText 不判遮挡会漏报 apple 页脚；只看 svg 数量会放行空壳 |
| 文字门禁口径 | `body.innerText` 包含即算存在 | 遮挡感知可见文字（祖先可见性 + elementsFromPoint 命中栈 + 不透明遮挡物判断）；源站过滤 visually-hidden/sr-only/≤2px/画布外节点 | 实测 apple 页脚 56/87 段被背景层盖住；element-plus/vuejs 读屏文字误计 |
| 伪元素门禁口径 | 只数原生 `::before/::after` computed content | 可见 `[data-pseudo]` 落地节点 + 未带 data-pseudo 的原生伪元素 | runoob 35 个 `data-pseudo` 落地节点、apple 13 个（可见 11 个） |
| SVG 门禁口径 | 只数 `<svg>` 数量 | 数量之外新增可见空壳检测（无 path/rect/circle/… 图形子节点） | element-plus 首屏 5 个主插画 SVG 为 0 图形子节点 |
| runoob 99 分门禁结论 | 第 102 轮第一版判未通过（伪元素 0/35） | **version 2 通过**（文字 368/368、伪元素 35/35、图片 157/157） | 落地的 `span[data-pseudo]` 是已渲染内容，旧版误报 |
| apple 门禁结论 | 第一版仅伪元素 1/0 失败、文字 95/95 通过 | **version 2 失败**：文字缺失 56/87（页尾 56）、空壳 SVG 3 | 页脚被 `DIV.box-67` 不透明背景层遮挡；3 个可见空 svg |
| 单测 / 文件数 | 1016 条 / 82 文件 | **1022 条 / 83 文件** | 新增 `verify-content-gate.test.ts` 3 条 + `content-gate.test.ts` 2 条 + `transpile.test.ts` SVG 嵌套 1 条 |
| `verify.ts` 行号锚点 | `verify.ts:407-408` | `verify.ts:522-523` | 本轮新增 `VISIBLE_TEXT_SCRIPT`（约 95 行）与门禁采集代码，行号下移 |
| 文档篇数 | 101 篇（01~101） | **102 篇（01~102）** | 新增 `docs/102-第104轮内容完整性门禁校准.md` |

### 2026-12-16 · 第 103 轮（同域多页镜像抓取）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 镜像抓取页数 | 只抓入口页 + 预热 5 个站内路由 chunk | 同域多页 BFS：CLI 默认 1 页（`--pages N` 1~50），Web 默认 6 页 | 本轮 `archive.ts` `maxPages` + `registerPageAliases` + `rewriteAnchorHrefs(pageMap)` |
| 镜像资源上限 | 默认 400 | CLI 默认 400；Web 镜像默认 800（`KAGE_ARCHIVE_ASSET_LIMIT` 1~5000 可调） | 多页场景 400 容易触发 skipped 判门禁未通过 |
| 镜像元数据 | meta 只有单页 htmlRel | 新增 `pages[]` / `pageCount`；Web 摘要与恢复读取 | 多页产物需要页面清单 |
| 单测 / 文件数 | 1014 条 / 81 文件 | **1016 条 / 82 文件** | 新增 `archive-multipage.test.ts` 2 条 |
| 文档篇数 | 100 篇（01~100） | **101 篇（01~101）** | 新增 `docs/101-第103轮同域多页镜像抓取.md` |

### 2026-12-16 · 第 102 轮（镜像主路线与内容完整性门禁）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| Web 默认生成方式 | 只有重建（`runCapture → runBuild`） | 默认镜像 `archive`；`mode=rebuild` 显式可选 | 本轮 `server.ts` + 前端模式单选；旧任务无 mode 仍按 rebuild 渲染 |
| 可交付判据 | 看还原度/综合分 | **内容完整性门禁**另立硬门；缺字/缺图/SVG/伪元素/引用缺失即未通过，像素分不能单独作交付依据 | apple 99.3 / element-plus 98.2 实测缺页脚、主插画；runoob 35 个伪元素实为 data-pseudo 落地节点，第 104 轮 v2 校准通过（第 102 轮第一版曾误报，见 docs/102） |
| 重建产物定位 | 粘 URL 的默认产出 | 「可编辑重建」备选；默认产出为保留原站脚本的镜像副本 | 用户反馈任意 URL 效果不理想；参考仿站小工具/website-rebuild 均保留原站资源或源码 |
| 单测 / 文件数 | 999 条 / 80 文件 | **1014 条 / 81 文件** | 新增 content-gate 纯函数 10 + zip 1 + UI 2 + Web e2e 2 |
| 文档篇数 | 99 篇（01~99） | **100 篇（01~100）** | 新增 `docs/100-第102轮镜像主路线与内容完整性门禁.md` |
| `verify.ts` 行号锚点 | `verify.ts:385-386` | `verify.ts:407-408` | 本轮在 verify.ts 前部新增门禁采集代码，行号下移 |
| 镜像下载打开方式 | （新） | 解压后 `python -m http.server 8000` 访问；不能双击 | ES Module 在 file:// 下被浏览器拦截 |

### 2026-12-16 · 第 101 轮（文档与实况对齐）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| README「采集交互状态」 | ❌ 未做（只采静态快照） | ⚠️ 仅显式 `aria-controls` 折叠面板（隐藏面板补采 + 点击切换） | R91/R96/R97/R100 落地折叠面板采集与切换（`toggle.ts`、`capture/script.ts`）|
| README「剩余边界」apple | apple 84% | apple 90%（R27 时 84%）| 当前 README 实测数据表与 `docs/22` §一均为 90% |
| README「关键设计取舍」| 不还原交互 | 静态克隆为主，显式 `aria-controls` 折叠面板例外 | 同上，补边界不夸大 |
| `verify.ts` 行号锚点 | `verify.ts:381-382` | `verify.ts:385-386` | R98/R99 在 `verify.ts` 增加字段后下移 4 行（实读文件）|
| 页脚 | `docs/22` 第 87 轮；`docs/README` / `CHANGELOG` 第 93 轮 | 均为第 101 轮 | 正文已含第 96~100 轮内容 |

### 2026-12-01 · 第 16 轮（D14 文档）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| README 单测数 | `455 个单测` | `483 个单测` | `npm test` 实测 461（D5 修结构指标时 +6）|
| README 单测数（另一处） | `461`（与上条矛盾）| 统一为 461 | 同文件两处不一致，属笔误 |
| vuejs 内页文字保留率 | `约 67%` | `60%~67%`（范围）| 历史 5 次实测：60/66/66/66/60，波动来自页面内容变化 |
| e2e 分数表述 | 固定值（98.9/98.3…）| 「最近一次 + ±1~4 分波动」说明 | 各次实测 97.4~99.6，因外部站点广告/懒加载变化 |
| 「795 个挂在根层」归因 | 暗示原站结构 | 明确是**产物侧**数据 | 原站 IR 有 11 层深度 |

### 2026-12-01 · 第 18 轮（规划文档 v2，本轮）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 下一阶段排期 | 散落在 `04` 演进路径 + `22` 计划列 | 汇总为 `docs/23`（R18~R24 + Gate GA/GB/GC） | 本轮规划 |
| LLM 命名档期 | `04` §7.1 列在 M1.5 | 挪到 M1 评估（纯算法基线原则，`04` §1.3） | `docs/23` §1.1 |
| 基线记录 | — | 461 单测 / typecheck 双包 0 错 / check-docs 6 项通过（2026-12-01 实测） | `docs/23` §0 |
| **R23 性能轮手段** | v1 曾写「资源下载并发化（当前串行）」 | **勘误**：下载已是并发池（`capture/assets.ts` worker pool），该手段删除，改为「先 timings 画像后优化」 | `assets.ts:83-176` 实读 |
| 规划粒度 | 排期 + 方案概述 | v2 下沉到文件/函数/字段级（含 IR 0.2 迁移、ab-flow 闸门、开工清单） | 9 个核心源文件逐行实查 |

### 2026-12-01 · 第 18 轮（规划文档 v1，同日早些）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 下一阶段排期 | 散落在 `04` 演进路径 + `22` 计划列 | 汇总为 `docs/23`（R18~R24 + Gate GA/GB/GC） | 本轮规划 |
| LLM 命名档期 | `04` §7.1 列在 M1.5 | 挪到 M1 评估（纯算法基线原则，`04` §1.3） | `docs/23` §1.1 |
| 基线记录 | — | 461 单测 / typecheck 双包 0 错 / check-docs 6 项通过（2026-12-01 实测） | `docs/23` §0 |

### 2026-12-01 · 第 17 轮（文档增强）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| README「目录」章节 | 缺 `packages/web` 整层 | 补上 web 三文件 + 4 个漏列 core 文件 | 实测 `packages/web/` 有 server/job-state/zip |
| `docs/14` §6「下一步」 | 「让直译器消费令牌」（未来时）| 加校订批注：**R4 已完成**，见 `16` | `tokenvars.ts` 存在，`--tokens` 实测有效 |
| 文档索引 | 无 | 新增 `docs/README.md` | 22 篇无索引无法导航 |
| CHANGELOG | 无 | 本文件 | 22 轮提交无对照表 |

### 2026-12-01 · 第 17 轮（文档增强）—— 顺带修的 3 个真实缺陷

事实核查不只是改文档，跑命令时抓到 3 个真缺陷：

| 缺陷 | 现象 | 根因 | 修法 |
|---|---|---|---|
| `check-output` 遇超时崩溃 | 某个含跨域广告的产物 `load` 等不到，20s 超时 throw，**整个脚本退出码 1 崩掉**，后面几十个产物都没检查 | 导航无降级 | 超时降级到 `domcontentloaded` 重试，仍失败记 SKIP 不判 BAD |
| `check-output` 判据错误 | 65 个产物全判 BAD，原因都是跨域广告 CSP 报错 | 未过滤「不可还原项」 | 按 [docs/18](docs/18-iframe采集与不可还原区剔除.md) 口径过滤 CSP/广告资源失败 → BAD 65→15 |
| **SVG 长路径被截断** | 14 处 `Error: <path> attribute d: Unexpected end of attribute` | 采集侧 `d` 截断到 2000 字符，而实测 element-plus 最长 **2974** | 上限提到 8000（实测最长 2974，留 2.7 倍余量）|

> SVG 截断这条最值得记：截断 `d` 得到的不是「少画一点」，而是**语法不完整的坏路径**，
> 浏览器直接报错、图标画不出。**截断矢量路径永远不如整个不画。**

### 2026-12-01 · 第 13 轮（保真度审计）—— 三次口径假象（历史记录，保留）

这三条是**方法论级**的口径修正，值得单独记：

| 假象 | 当时结论 | 真相 | 根因 |
|---|---|---|---|
| SVG 保真度 100% | 以为 SVG 完美 | 原站 0 个 SVG，`0/0` 被算满分 | 分母口径：`source=0` 应标"不适用"而非 1 |
| 图片保留 65~86% | 以为丢了三分之一图片 | 产物图片 ≥ 原站，全本地化零破图 | 分母含 48 个零尺寸懒加载占位 |
| 交互保留 67~85% | 以为交互元素大量缺失 | 产物交互元素 ≥ 原站 | 分母含 `opacity:0` 的隐藏元素 |

> **共性教训**：算比率前先确认「分母里每个元素真的是该出现在成品里的吗」。
> 这条已写进 `docs/19` 与 `docs/22`。

### 2026-12-02 · 第 19~28 轮（M1.5 攻坚 + 内化闭环 + 文档提升）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| flow 默认值 | `false` | **`true`**（R23）| 全 6 站 flow 开 vs 关零降分，vuejs-inner +1.0 |
| vuejs 内页文字保留 | 60.7% | **97%**（flow 开）| 补代码块 + 判据收敛 |
| 内化完成度（diff）| 90.7% | **96%** | 补文字 + path/svg 口径修正 |
| fidelity 文字（vuejs-inner）| 61% | **90%** | 修 `\s` 转义 + 库层 flow 兜底 + 真可见口径 |
| 单测数 | 461 | **534** | 各轮新增测试 |
| 文档篇数 | 22 | **36** | R19~R28 落地记录 |
| 「SVG 碎化 3.8 倍」 | 误报 | 实为隐藏菜单泄漏 + 口径 bug（R22）| 真可见 SVG 16:15 |
| 「path 缺 18」 | 误报 | 真可见 25:25 = 100%（R24）| 隐藏 path 不计入 |
| DOM「61% 丢失」 | 判丢失 | 参考值（剪枝+收拢所致，R24）| 可见内容反而更全 |

> **本会话最重要的三个测量链 bug**（R24~R26）：口径不一致 → `\s` 模板串转义退化 →
> 库层默认值没兜底。三次都是「工具错了但报告看着正常」。教训：验证工具本身也要被验证。

> **共性教训**：算比率前先确认「分母里每个元素真的是该出现在成品里的吗」。
> 这条已写进 `docs/19` 与 `docs/22`。

### 2026-12-02 · 第 30 轮（e2e 门禁）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| e2e 基线（桌面）| flow 关闭时代（vuejs-doc 97.4 / vuejs-inner 98.4 / element-plus 98.0 / people 95.9）| **flow 默认开后 3 次中位**（98.8 / 99.2 / 98.2 / 95.8）| 旧基线低于实际分等于门禁放松（`docs/41`）|
| e2e 基线（移动）| 98.4 / 95.7 / 98.3 … | **98.3 / 97.9 / 98.9 …** | 同上 |
| 容差 | 全局 5 分 | **逐站：稳定站 1.5 / people 4.0** | 稳定站实测波动 ≤0.1；people 广告位双峰波动 3.3 |
| 退化判定 | `abs(delta) > tol → WARN`（退出码 0）| **退化 → FAIL（退出码 1）；提升 → WARN** | 旧实现 4.9 分退化静默 PASS，回归集无拦截力 |

### 2026-12-02 · 第 31 轮（素材失败口径）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| e2e「失败」列 | 所有失败合并一个数字 | **`外/内` 两列**（外部 404 / 我方瞬时）| apple 9 个源站 404 与 vuejs 1 个超时性质相反（`docs/42`）|
| 素材失败判定 | 不参与判定 | 我方 **≥3 且 >20% → FAIL**；1+ → WARN | 源站 404 纳入会让门禁长期红着 |
| 下载重试 | 无（一次超时永久失败）| 瞬时失败**重试 1 次** | 实测救回 `inter-italic-latin.COaG5lWR.woff2` |
### 2026-12-02 · 第 32 轮（归档路径口径）

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| URL → 落盘路径 | `decodeURIComponent` 后原样用 | **逐段清洗**：`<>:"\|?*`→`_`、去段尾点/空格、设备名加前缀、>120 字符截断+哈希 | Windows 上 `?`/`*` 让 `mkdir` 抛 ENOENT；`:` 写进 NTFS 备用数据流（`docs/43`）|
| 同路径撞名 | 后者静默覆盖前者 | **加 URL 短哈希后缀去重** | `/a/b?c.png` 与 `/a/b*c.png` 清洗后同名 |
| 单素材写盘失败 | 抛出 → 整次归档退出（已下载素材作废）| **记 fail + 继续** | apple 首页因一个路径崩溃，前 250 个素材白下载 |
| 跨域素材目录 | `_ext/<URL.host>/`（保留冒号）| **`_ext/<sanitizeHostSegment(host)>/`**（端口→`_8080`，IPv6 去冒号方括号）| `_ext/cdn:8080` 在 Windows 上 mkdir 抛 ENOENT（`docs/43` 附）|
| Web 文件服务根 | `JOBS_ROOT`（所有任务的公共根）| **`jobDir`（本任务目录）** | 编码的 `../` 可跨任务读（`docs/44`）|
| 构建产物路径 | `path.join(outDir, 调用方入参)` 零校验 | **`safeRelPath` 丢 `..` 段 + 逐段清洗 + 写盘前 `isInsideDir` 守卫** | `--name ../../x` 可覆盖项目文件（`docs/45`）|
| 转义守卫覆盖 | 硬编码 4 个文件 | **按注入标记自动发现（6 个）+ 防空转断言** | 清单式守卫静默少检查；`health.ts` 曾被漏（`docs/46`）|
| `kage serve` 产物 | 只认 `<job>/site`，要求 `archive.meta.json` | **`site/` 或 `out/` 均可**；入口读 `archive.meta.htmlRel` / `manifest.file` | build 完 serve 报「缺少 archive.meta.json」（`docs/47`）|
| 产物 head | `<html lang="zh-CN">` 硬编码、无 viewport | **lang 照搬源站（转义后拼入）+ `<meta name="viewport" content="width=采集宽度">`** | 日文/英文字体与断行偏离、手机默认 980px 挤变形（`docs/48`）|
| 产物素材 | 优先硬链接（改产物会污染采集快照）| **独立复制 `cp`** | 实测改 `out/assets/x.svg` 后源 `assets/x.svg` 同步变（`docs/49`）|
| `verifyJob` 输入 | 裸 `JSON.parse + as`；manifest/outDir/shot 直接拼路径 | **`loadCapture` + `strictRelPath` + `isInsideDir`** | manifest `../../outside.html` 被解析到任务目录外（`docs/49`）|
| `health` 汇总 | 无成功样本 → `avgFidelity=0` | **`null` + `tested`/`failed`** | 不可达 URL 被显示成「平均保真 0%」（`docs/49`）|
| Web 请求体 | 无上限全量缓冲 | **1 MiB 上限，超限 413** | 2MB 请求体被全量读入（`docs/49`）|
| Web 产物清单 | `out/${basename(html)}`（丢子目录）；css 保留反斜杠 | **`artifactRel()` 统一 `path.relative` + `/`** | element-plus `out/zh-CN/index.html` 被拼成 `out/index.html`（`docs/49` 附）|
| 失败出路 | 按钮只重连 SSE / 文案承诺「无需重采」「直接下载」 | **重试按阶段真重跑；兜底回输入；文案与动作一致** | 实测点重试 POST 不增加、失败框不动（`docs/50`）|
| 前端渲染 | `innerHTML` 拼服务端文本 | **`textContent` / DOM 构造** | 潜在 XSS 面；注入用例验证无节点产生（`docs/50`）|
| SSE 生命周期 | 终态不关闭 | **`S4`/`FAILED` 主动 `close()`** | 重连风暴/悬挂订阅风险（`docs/50`）|
| SSE 补发 | 客户端已最新也再推一次快照 | **`lastId >= seq` 时不推** | 实测 `Last-Event-ID=3` 仍收到 seq 3（`docs/51`）|
| MIME 表 | `capture/serve.ts` 24 项、`web/server.ts` 9 项 | **`util/mime.ts` 单一来源 + `contentTypeFor()`** | Web 预览下 webp/gif/avif 变 octet-stream（`docs/52`）|
| 产物 URL 属性 | `esc()` 后原样写入，不校验协议 | **`isSafeLinkHref` / `isSafeResourceSrc` 白名单 + 归一化** | `javascript:` 链接点开即执行（`docs/53`）|
| e2e 判定 | 移动端分支提前 return WARN | **移动端只记备注；status=max(桌面,移动端)** | 桌面 50 分 + 移动端退化被判 WARN（放过 FAIL，`docs/54`）|
| CSS url 解析 | 生成器共用模块级正则 | **每个迭代器各自 `new RegExp`** | 两个生成器交错消费产出重复/丢失（`docs/55`）|
| IR 读入 | 不校验 `parent` 环 | **`loadCapture` 迭代式环检测** | 自环导致 transpile `Maximum call stack`（`docs/55`）|
| 任务快照字段 | `...rest` 默认外发（含 `jobDir` 绝对路径）| **显式剔除 `jobDir`** | `/api/jobs` 暴露服务器磁盘路径（`docs/56`）|
| 圆角/阴影令牌命名 | `Math.min(idx,3)` 钳到 `xl` → 重名 | **超出预设档位用数值/序号命名** | 5 档令牌只剩 4 个变量（`docs/57`）|
| 参数解析 | 有值开关「下一个不是 `--` 就吞」 | **`VALUE_FLAGS`：不吞 `--`/URL，缺值交命令层报错** | `--settle <url>` 报「缺少 URL」（`docs/58`）|
| 报告可追溯 | 无「门在哪测的」记录 | **`report.measuredAt`（视口/文档高/settle/不可还原占比）** | 残差无法归类（`docs/61`）|
| 产物健康检查范围 | 全扫 371 个历史产物 | **只扫新鲜产物（`--all` 可全扫）** | 旧产物绿灯稀释当前代码证明力（`docs/62`）|
| 滚动驱动采集 | 只 `window.scrollTo`（内层滚动站无效）| **自动识别滚动容器 + 无对象时上报** | 平滑滚动库站点懒加载内容全丢（`docs/63`）|
| 滚动实现 | `capture`/`archive` 各一份，两份同 bug | **收敛 `util/scroll.ts` + 结构断言防重复** | archive 路线仍在丢内容（`docs/64`）|
| archive 引用报告 | 只报「本地化/远程」，无总数、失败混在远程里 | **加 `totalRefs` + 单列 `failedDownload`** | 14 个资产下载失败时报告看不出异常（`docs/65`）|
| 归档导航链接 | `<a href>` 完全不重写 → `file://` 下全死链 | **已归档→相对；同源未归档→指回原站；如实统计** | vuejs 归档 149/154 链接死链（`docs/66`）|
| 归档产物健康 | `check-output` 只扫 `out/`，14 个 `site/` 从未检查 | **覆盖 `site/`（走 http，非 file://）** | 归档 MIME 错误长期无人发现（`docs/67`）|
| 错误页判定 | capture 记风险、archive 完全不告警 | **收敛 `util/page-status.ts` + CLI 标题行醒目提示** | archive 把 404 页当成功产物（`docs/68`）|
| 任务表内存 | `jobs` 只增不删（~100KB/任务）| **LRU=100，只淘汰终态** | 长期运行内存持续增长（`docs/69`）|
| 可维护性 | 产物只有 `.box-N`，看不出复用结构 | **`kage plan` 产出骨架/组件/令牌/局限清单** | 复制后不知从哪下手改（`docs/70`）|
| 浏览器启动参数 | `DEFAULT_ARGS`+`launchBrowser` 两处 | **收敛 `capture/launch.ts` + 3 条结构断言** | 两份恰好一致纯属运气（`docs/71`）|
| serve 子目录入口 | entry=`zh-CN/index.html` 时 `/` 直接返内容 → 相对路径断 | **302 到 `/zh-CN/index.html`** | `kage serve` 打印的 URL 打开是 404 页（`docs/72`）|
| diff 入口 | 硬编码 `index.html` | **`pickEntryFile` 从 manifest 读** | 非根路由站 `kage diff` 必然失败（`docs/73`）|
| Web 主链路测试 | 只有 HTTP 层 + 桩掉 EventSource 的 UI 测试 | **真实端到端（含下载 zip 解压）** | 接线错误只能靠人点一遍才发现（`docs/74`）|
| 未知旗标 | 静默忽略、退出码 0（且有测试保护这个行为）| **KNOWN_FLAGS + CLI 入口 FATAL + did-you-mean** | 打错一字母 → 前提错 → 后续证据全在佐证幻影（`docs/75`）|
| 零外联 | 「双击即可打开」只是承诺，无门断言 | **`verify-offline` 覆盖 §1.6 四类漏判** | 产物若混入外链，断网打开即残缺（`docs/76`）|
| 分数可复现 | 确定性自检存在但主路径从未调用 | **默认开 + 打印结论** | 用户拿到 98.8 分却不知它稳不稳（`docs/77`）|
| 双抓一致性 | 可做性信号全来自一次采集 | **`compareCaptures` 三档判定（identical/token/content）** | A/B 分桶站会给出「对谁都不成立」的 98 分（`docs/78`）|
| 自比带宽 | 容差固定，不知噪声多大 | **`measure-band` 实测 0.000~0.002%** | 看到 1.82% 差异无法判断是真差异还是噪声（`docs/79`）|
| 采集前判级 | 可做性判断全在完整采集之后 | **`preflight` 一次 GET 提前拦截** | 输入 404 要白等 20s（archive 还先下完整站资源）（`docs/80`）|
| 非空帧 | 无检查，白屏产物拿 98.7 分 | **帧普查（颜色种类<8 判空）+ pass 必须 false** | 「差异 0」在两白屏时数学成立语义无意义（`docs/81`）|
| settle 判据 | 固定 sleep（400/700ms）| **墙钟地板 + 签名稳定 + 偏差登记** | 机器负载不同会截到不同状态（`docs/82`）|
| settle 覆盖 | R72 只改了 capture/verify | **archive + 移动端也收敛 + 结构断言守住** | 同一判断两处实现（本会话第 5 次）（`docs/83`）|
| 容差来源 | 拍脑袋的 1.5 / 4.0 | **score-band 实测（0.0~3.8）+ 状态化基线** | 容差 > 或 < 真实带宽都会出错（`docs/84`）|
| 渲染确定性 | 未关 GPU 光栅化 | **`--disable-gpu`（两侧统一）** | 同一产物渲染两次差 875 像素，分数不可信（`docs/84`）|
| 重启后产物 | `jobs` 内存空 → `/files`、`/download` 全 404 | **磁盘回退 + `JOB_ID_RE` 形状校验** | 磁盘产物还在却打不开（`docs/69`）|
| 可做性 | 跑完才知道能不能做 | **采集后判定 poor/caution/good + 建议** | 纯 Canvas 站跑完才发现白做（`docs/62`）|
| 确定性 | 无门守护 | **`determinismCheck`，e2e 已开，pass=false 直接红** | 一次参数改动可悄悄破坏确定性（`docs/61`）|
| 门独立性 | `verify/health.ts` import `codegen/transpile` | **改走 `pipeline.runBuild` + 结构断言守门** | 门用生产者验证生产者（`docs/61`）|

---

### 2026-12-06 · 第 75 轮（文档与实况对齐）

> 本轮没改功能代码，专门修「文档说的」和「仓库实际是的」之间的偏差。
> 起因：外部视角一句「拉取，对齐颗粒度」——仓库已到第 74 轮，而我的认知还停在第 18 轮的计划上。

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 根 `README.md` 文档索引 | 111 行（`docs/37`~`42` 交错重复 28 行，`docs/40` 单篇重复 16 次）| **85 行**（84 篇 + `docs/README.md` 各一次，按 01→84 有序）| 逐行 diff；`check-docs` 9/9 PASS 却没抓到——它只查 `docs/README.md` 的索引 |
| `README.md` 单测数（`docs/10` 那条）| 「当时 33，**现 461**」| 「当时 33，**现 868**」| `npm test` 实测 868 通过 / 72 文件 |
| `README.md` 回归基线 | 两张表各写一遍：一张平均 **98.3 / 97.5**（vuejs-inner 98.4、people 95.9），另一张 98.4 / 97.8 | **删掉旧表，只留一处**，数字与 `fixtures/regression.json` 逐项一致（**98.5 / 97.8**、99.2、96.4）| 同一事实写两遍必然漂移；门禁本体才是唯一来源 |
| `README.md` e2e 容差说明 | 「基线 ±5 容差」| 「容差按实测带宽 1.5」| `score-band` 实测 0.0~3.8，R74 已把 1.5 写进 fixture（`docs/84`）|
| `docs/23` 状态 | 「**当前执行的计划**」| 「**已归档**：R18~R24 全部落地，仅供追溯 Gate 设计」| `docs/24`/`25`/`29`/`31` 已交付，flow 早已默认开 |
| `CHANGELOG` §三 验证证据 | 「单测（483 条）」| 「单测（**868** 条 / 72 文件）」| 同上 |
| `CHANGELOG` §四 未销账清单 | 仍列「混排文字 60%~67% → M1.5」| **删除该项**；其余逐条核对代码后重写（`verify.ts:347-354` 仍 `style: null`；`grep 'tile\|16384'` 0 命中；`script.ts:547` 跨域字体仍跳过）| 修完不删行 = 后来人按错的地图排期 |
| `CHANGELOG` 页脚 | 「最后更新 2026-12-01 · 第 18 轮」| 「2026-12-06 · 第 75 轮」| 落后 57 轮 |
| 文档一致性校验器 | 9 项（不校验根 README 索引）| **10 项**：根 README 索引必须覆盖 `docs/` 全部 84 篇且每篇恰好一次 | 本轮 28 行重复就是这么漏过去的 |

---

### 2026-12-06 · 第 76 轮（模拟试用替代真人）

> 起因：用户问「你有没有办法代替我走真人试用」。结论是**只能替代一半**——摩擦可代，视觉勉强，意愿不可代。
> 用两个**看不到本会话上下文**的代理（硬禁读 `packages/`、`docs/`、`CHANGELOG`，只给 `README.md` + 界面）当新手，把「自己知道为什么这样」的污染挡在外面。
> 全程证据、未修项、可替代性边界写在 `docs/86`。

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| 构建输出计数 | `节点 12 个`（顶层块数）| `元素 12 个（顶层 12 块，剪掉无像素节点 1）` | 原口径把顶层封套数说成节点数，两数相等时看不出错；`renderedCount` 改为真实开标签数 |
| 重跑覆盖手改 | 静默覆盖 `out/index.html` | **备份到 `<job>/.prev/out/index.html` + 告警 `output-overwritten`** | 试用者手改标题后重跑，改动无声消失；备份放 job 根而非 out/，不混进下载 zip |
| Web 侧 404 | 采完才失败，20s 级，且可能给出高分 | **采集前 `preflight`，660ms 内 FAILED** | 预检（第 70 轮）只接了 CLI，Web 走另一条路径 |
| Web 任务 id | 随机 4 字节 | **CLI 同款 `UTC时间戳-urlhash8`**，冲突自动追加后缀 | 同一 URL 在 CLI 与 Web 得到同一个 id，便于对照；旧实现无法从 id 认出站点 |
| Web 输入框 | `type="url" required` | `type="text" inputmode="url"` | 原生校验气泡先弹出，把 App 自己的红字提示挡住 |
| 报告路径 | 硬编码 `jobs/<id>/out/report.json` | `path.relative(cwd, <jobDir>/out/report.json)` | `--out trial/jobs` 时打印的路径缺前缀，点不开 |
| 评分卡像素项 | 与 0~1 的分数共用 ×100 | **像素项是百分制，原样显示** | 曾显示 `9960`（`docs/86` §4 有截图前的一次自捕） |
| Web 任务列表 | 刷新即失、无历史 | 屏 1 显示「最近任务」前 5 条，可点回评分屏 | 内存 `Map`，**重启后仍为空**（未做磁盘 rehydrate，见 §四）|
| 文档篇数 / 单测数 | 85 篇 / 868 条 | **86 篇 / 870 条**（72 文件）| 本轮新增 `docs/86` 与 2 条单测 |
| D13 口径 | 未完成（3 人真人）| **模拟试用已执行，真人验收未关闭** | 摩擦类问题已覆盖，视觉与「愿不愿意用」仍需真人 |

---

### 2026-12-06 · 第 77 轮（字体与伪元素与行内混排）

> 起因：`docs/86` §5 把四条视觉 P1 明确留成「排版/行内流问题，不是顺手活」。追下去发现不是四个 bug，而是三处系统缺陷。
> 完整过程与一次错误改动的对照实验写在 `docs/87`。

| 项 | 旧值 | 新值 | 依据 |
|---|---|---|---|
| `.woff` / `@font-face` 的 `url()` 解析 base | `document.baseURI`（页面 URL）| **样式表自身 `href`**（内联 `<style>` 无 href 才回退）| python.org 样式表里的 `../fonts/x.woff` 被解析成 `/fonts/x.woff` → 7 个字体全 404；正确地址 `/static/fonts/…` 返回 `200 font/woff` |
| 产物 CSS 的 `@font-face` | **0 条**（产物 CSS 是从零生成的，从不重建 at-rule）| 按 `meta.fonts` 重建；只输出「至少一个 src 落到本地素材」的字族，`data:` 原样直通 | 旧行为下字体即使下载成功也不会被用上，页面回退 Arial，定宽盒溢出（`Success Stories` 被截成 `Success`）|
| 内联 `data:` 字体 | 全部丢弃 | **≤64KB 保留**，更大的重复 base64 丢弃 | python.org 图标字体远程只有 `.eot`，可用的 woff 内联在 CSS 里；全留会让 `capture.json` 从 263KB 涨到 472KB |
| IR 版本 | **0.2** | **0.3**（新增可选 `meta.fonts`）；可读集合 0.1 / 0.2 / 0.3 | 字体元数据必须进 IR 才能复现；旧快照无此字段，纯透传 |
| 伪元素定位 | 一律 `position:absolute;left:0;top:0` 的 `<div>` | **按原 `position`**：`absolute`/`fixed` 保持绝对（用原 left/top），其余回行内流 `<span>` | python.org 的 `a::before{content:">>>"}` 与图标字形全叠在正文左上角 |
| 伪元素 `display` | 走 `SKIP_STYLE` 被丢弃，`display:none` 的内容照旧输出 | `display:none` / `visibility:hidden` **完全不输出**；无文字无可见盒子的清浮动伪元素也不输出 | `<body>::after{content:"drawer_navigation load_supernavs";display:none}` 泄漏进产物 `innerText` |
| 伪元素顺序 | `::before` 与 `::after` 都拼在文字之后 | `::before` 在文字与子节点之前，`::after` 之后 | 行内流里位置错了 |
| flow 判据 | 4 条（含「自身有直接文本」）| **5 条**（新增并列通道，`flowTextLen >= 8` + 行内子元素全 `inline`）| `<p><a>标题</a> <em>署名</em></p>` 没有直接文本 → 两个子元素各自绝对定位 → 完全重叠 |
| flow 字数口径 | 只算直接文本 | **加上行内子元素的 `textContent`** | 不改则这类容器 `textLen` 恒为 0，通道永远不触发 |
| `PSEUDO_PROPS` | 无 `margin-right` / `letter-spacing` | 补两个 | python.org `.readmore:before{margin-right:0.25em;letter-spacing:-0.0625em}`；缺则 `>>>` 挤字并被 `overflow:hidden` 裁半截 |
| 单测数 / 文档篇数 | 870 条 / 86 篇 | **882 条 / 87 篇** | 本轮新增 13 条（capture 5 + transpile 8）；新增 `docs/87` |
| `docs/86` §5「视觉类 P1 全部没做」 | 未做 | **已销账**，见 `docs/87` | python.org 四条现象全部消失，98.4 分 |

---
## 三、验证证据索引

| 验证类型 | 命令 | 证据位置 |
|---|---|---|
| 单测（999 条 / 80 文件） | `npm test` | 终端输出 |
| 6 站像素回归 | `npm run e2e` | `fixtures/results/<时间戳>.json` |
| 内容保真度 | `npm run fidelity` | `fixtures/results/<时间戳>-fidelity.json` |
| 产物健康 | `npm run check-output` | 终端输出 |
| 文档一致性 | `npm run check-docs` | `docs/verify/check-docs.log` |

---

## 四、未销账清单（已知但未做）

> 第 75 轮重写：原表把「混排文字 60%~67%」列为未做，实际 R19~R23 已做到 97%（`docs/25`/`docs/29`）。
> 未销账清单和 README「下一步」一样是**最容易烂掉的表**——修完必须同时删行，否则后来人按它排期就是按错的地图走。
> 下表每一项都在写这一行时核对过代码（grep/read 过实现），不是抄来的。

| 项 | 现状证据 | 计划 |
|---|---|---|
| **D13 3 人真实试用** | **模拟试用与 R84 自用走查已执行**（`docs/86`、`docs/93`）；真人视觉与意愿判断仍未做 | R84 已备好固定样例、任务卡与观察模板；「像不像」「还会不会用」必须真人，不能自动化 |
| ~~Web 任务列表重启即失~~ | R86 启动恢复完整已评分产物，列表/详情/预览/下载回归通过（`docs/95`） | 已修；中断任务不续跑，未知历史指标不伪造 |
| ~~模拟试用发现的视觉类 P1~~ | **已修**（第 77 轮）：三条根因在 `docs/87` —— 字体 URL 按页面解析致 7 个 404、伪元素恒绝对定位、只有行内子元素的容器进不了 flow；python.org 四条现象全消 | 已销账 |
| 极小行内混排（`Status` 圆点压字）| `<a>Status<span/></a>` 的 `textLen`=6 低于 flow 门槛 8，文字居中 + 圆点绝对定位 | 未修：降门槛会伤 inline-block 按钮组（vuejs 首页 −0.5），需分级闸门 |
| 节点级归因 `style`/`structure` | `packages/core/src/verify/verify.ts:527-528` 仍是 `style: null, structure: null`，注释写明「属下一轮」 | 未排期（`report.json` 里明确 null，不编造）|
| 镜像模式整站爬取 | 第 103 轮已支持同域多页 BFS（Web 默认 6 页 / 800 资源；CLI `--pages N` 默认 1 页）；仍只跟随 `<a href>`，按 `origin+pathname` 去重忽略 query，无 sitemap/查询参数变体/无限爬取 | 轻量整站镜像定位；sitemap 与查询参数页面未做 |
| 镜像资源补全与画面校验 | 第 107 轮已补懒加载 data-*、style 属性 url()、data-bg、SVG image、performance 兜底、递归 @import 并重写；`verifyMirror` 原站截图 vs 本地 HTTP 镜像像素比对（90 阈值）+ 破图/字体/本地请求失败硬门；xhr/fetch/beacon 不纳入门禁；第 108 轮扩展为所有带原站截图的归档页逐页校验（pages[]/子页 render+diff） | 已接入 CLI/Web 与任务恢复；Canvas/WebGL 专项诊断未做 |
| 镜像脚本二次注入 | 第 107 轮默认冻结可执行脚本与内联事件、跳过脚本下载（`stripExecutableScripts`），`--keep-scripts` 可保留交互；example.com 镜像 100% 通过、element-plus 99.4% 通过 | 已支持；仅适合有权使用的公开页面 |
| 镜像依赖远程接口/登录 | archive 只存浏览器当时请求到的资源；Algolia 搜索弹窗、登录后数据、提交/支付后端不在副本内 | 固有限制（后续可做接口快照）|
| 重建路线 SVG 复杂图形 | 第 106 轮已支持 `rect/circle/ellipse/line/polyline/polygon/use/defs/clipPath/mask/linearGradient/radialGradient/stop` 真标签与几何/transform/clip-path 属性（element-plus 新采集 99.5/89、rect 20/circle 8 门禁通过）；仍不支持 SVG `<text>/<tspan>`、滤镜原语（feGaussianBlur 等）、pattern/foreignObject 与 CSS transform | 未做（需采集滤镜节点并处理 CSS transform 矩阵）|
| ~~重建路线堆叠遮挡/空壳~~ | 第 105 轮用当前代码重跑证实：R81 堆叠嵌套与 R104 SVG 嵌套已让 apple 页脚（文字 87/87）与 element-plus SVG（12/12 空壳 0）恢复；第 104 轮「页脚缺失/主插画空壳」结论来自旧 `out/` 产物 | 已销账（旧任务目录需重建后再验）|
| 超长页分块截图 | `grep 'tile\|16384\|MAX_HEIGHT' packages/core/src` 0 命中 | 未做（>16384px 仍可能被裁）|
| 跨域 `@font-face` | `packages/core/src/capture/script.ts` 的 `walkSheets` 跨域 CSSOM 抛错即跳过（第 77 轮只修了**同源**样式表的 `url()` base）| 未做（跨域需 Node 侧抓 CSS 文本再正则）|
| 图片内文字 | apple 类站点剩余缺口（位图文字）| 不在克隆范畴（需 OCR，非还原问题）|
| SPA 采集慢 | 历史实测 vitejs.dev 97.8s，R72 状态化 settle 后未复测 | 先复测再优化（`docs/22` §六）|
| 深色模式 / hover 交互 / 多视口 | 只采 light + 2 视口，不采交互状态 | M2 |
| 文档编号与 D 序号错乱 | 重排会断链 | 不计划（用本文件对照表代替）|
| `docs/01` 引用两个不存在的历史文档 | 规划期残留 | 已在文首标注，不删历史 |

---

## 五、提交规范

- 前缀：`feat / fix / docs / test / refactor / security / perf`
- 括号内标注 D 阶段或模块：`feat(D6): ...`
- 正文分三段：`改了什么 / 为什么 / 验证`
- 口径变更必须在**本文件**记一笔（旧值 → 新值 + 依据）

> 最后更新：2026-12-17 · 第 129 轮（英文文档体系提升：`docs/en/` 5→14 篇，hub 重写 + 新增 9 篇指南 + 校正 4 篇既有文档；代码基线 `f0aed92`）