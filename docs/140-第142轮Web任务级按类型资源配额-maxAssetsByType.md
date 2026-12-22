# 第 142 轮：Web 任务级按类型资源配额（maxAssetsByType）

> 轮次：第 142 轮（2026-12-22） · 代码基线：提交 `3ec1c47`（第 141 轮文档） · 前置：[docs/139](139-第141轮按资源类型独立配额-max-type-assets.md)、[docs/137](137-第139轮Web任务级采集上限-maxPages与assetLimit.md)、[docs/135](135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md)

## 一、这轮在解决什么

第 141 轮在 core 与 CLI 落地了按类型资源配额（`ArchiveOptions.maxAssetsByType` / `--max-type-assets image=20,font=4`，6 类资源各自计数、超出记 `skipped/超过类型配额（type）` 且不占总上限名额）。但 Web 工作台仍然只有第 139 轮的任务级 `assetLimit`（总数）与两档字节预算：

| 入口 | 按类型配额 | 说明 |
|---|---|---|
| CLI | ✅ `--max-type-assets image=20,font=4` | 第 141 轮 |
| 库层 | ✅ `ArchiveOptions.maxAssetsByType` / `ArchiveRequest.maxAssetsByType` | 第 141 轮 |
| Web `POST /api/jobs` | ❌ 只能传总数 `assetLimit` | 第 142 轮补上 |
| Web 工作台「高级选项」 | ❌ 没有对应输入框 | 第 142 轮补上（6 类输入） |
| Web 结果屏 | ❌ 看不到任务用了什么类型配额 | 第 142 轮补上（镜像副本信息里回显「类型配额」卡片） |

本轮把 `maxAssetsByType` 接通 Web 全链路：**API 校验 → 任务状态 → 运行器透传 `runArchive` → 工作台高级选项 6 类输入 → 结果屏回显**，并保持与第 139 轮任务级参数一致的「校验先于建任务 / 只存白名单有效值」口径。

## 二、实现

### 1. API 校验（`packages/web/src/http-routes.ts`，332 → 372 行）

- `POST /api/jobs` 新增可选字段 `maxAssetsByType`（对象）：键必须是 core 公共入口导出的 6 个 `RESOURCE_TYPES` 之一（`image` / `font` / `style` / `script` / `media` / `other`），值必须是 `1~5000` 的整数，也接受数字字符串（`"12"`、`" 5 "`，与 `maxPages`/`assetLimit` 接受数字字符串同口径，方便调用方从表单透传）；
- 新增 `parseTypeQuotaField(raw)` 纯函数（模块内，不导出）：
  - `undefined` / `null` → 不启用（响应与任务里都不留字段）；
  - `{}`（空对象）→ 不启用（与 core `normalizeMaxAssetsByType` 把空对象折成 `undefined` 保持一致）；
  - 非对象（数组、字符串、数字、布尔）→ 400 `maxAssetsByType 必须是「资源类型 → 正整数」对象（可选类型：image/font/style/script/media/other）`；
  - 未知类型键（含 `__proto__` 这类非白名单键）→ 400 `maxAssetsByType 含未知资源类型：<key>（可选：…）`——循环用 `Object.keys` 只枚举自有键，返回的新对象只写白名单键，不会把请求体里的原型链带进任务状态；
  - 值非法（`0`、负数、小数、`>5000`、非数字字符串、空串/空白串、布尔、`null`、数组）→ 400 `maxAssetsByType.<key> 必须是 1~5000 的整数`；
- 校验位置：与 `maxArchiveBytes`/`maxTotalBytes`（第 137 轮）、`maxPages`/`assetLimit`（第 139 轮）同处——**先于 URL 准入校验（`checkCaptureUrl`）、任务表写入、`mkdir` 与 `startPipeline`**；非法请求不建任务、不启动运行器；
- 合法时写进任务 `job.maxAssetsByType` 并在 `201` 响应里回显（与 `maxPages`/`assetLimit` 一致）；
- 注意与 `maxPages`/`assetLimit` 的差异：那两个标量字段的 `0` 表示「用服务端配置」；`maxAssetsByType` 是对象，**省略某键**即表示该类不限，所以值 `0` 直接 400（与 core 口径一致，不静默忽略）。

### 2. 任务状态与运行器（`job-state.ts` 242 → 248 行、`job-runner.ts` 326 → 355 行）

- `JobState` 新增可选字段 `maxAssetsByType?: Partial<Record<ResourceType, number>>`（类型从 `@kage/core` 导入，不在 Web 侧复制类型清单）；`server.ts` 的 `snapshot()` 是剔除内部字段后透传，因此任务详情 / SSE 快照 / `GET /api/jobs` 列表都会带上该字段，无需改动；
- 新增导出 `resolveArchiveTypeQuotas(job)`（`job-runner.ts`）：
  - **没有服务端默认值**（不像 `assetLimit` 有 `KAGE_ARCHIVE_ASSET_LIMIT`）：只在任务显式设置时下发；
  - 未设 / `{}` / 只含 `undefined` 值 → 返回 `{}`（`runPipeline` 不向 `runArchive` 传该字段）；
  - 按 `RESOURCE_TYPES` 固定顺序重建新对象（不把任务对象引用直接交给 core，也顺带剔除显式 `undefined` 值）；core 的 `runArchive` 入口还会再校验一次；
- `runPipeline` 采集段：`const typeQuotas = resolveArchiveTypeQuotas(job);` 后以条件展开 `...(typeQuotas.maxAssetsByType === undefined ? {} : { maxAssetsByType: typeQuotas.maxAssetsByType })` 传给 `runArchive`（与 `maxTotalBytes`/`maxArchiveBytes` 的写法一致）。

### 3. 工作台前端（`index.html` 347 → 361 行、`app.js` 539 → 566 行、`style.css` 1467 → 1486 行、`result.js` 342 → 352 行）

- **`index.html`**：高级选项 `details#adv-box` 的 `.adv-grid` 里新增整行块 `.adv-quota`（`grid-column: 1 / -1`），内含 `.quota-grid` 的 6 个 `label + input[type=number]`：`#quota-image`（图片）/ `#quota-font`（字体）/ `#quota-style`（样式）/ `#quota-script`（脚本）/ `#quota-media`（媒体）/ `#quota-other`（其他），全部 `min="0" max="5000" step="1"`、placeholder「不限」，并附一行说明「每类最多下载几个资源（1~5000）……留空不限，超出记 skipped 且不占总资源上限」；
- **`style.css`**：新增 `.adv-quota` / `.quota-grid` 样式（`repeat(auto-fit, minmax(96px, 1fr))` 窄屏自动折列，输入框沿用 `.adv-field > input` 同款边框/焦点/禁用态）；
- **`app.js`**：
  - 顶部新增 `TYPE_QUOTA_FIELDS = ["image", "font", "style", "script", "media", "other"]`（与 core `RESOURCE_TYPES` 一致，对应 `#quota-<type>`）；
  - 新增 `typeQuotas()`：复用第 139 轮的 `limitInt("quota-" + t, 5000)` 读取 6 个输入框（空 / 0 / 非法 / 越界一律忽略 = 该类不限），**一个有效值都没有时返回 `undefined`**——`submitJob` 据此不发 `maxAssetsByType` 字段（而不是发空对象）；
  - `submitJob` 在 payload 里按需附带 `if (typeQuota !== undefined) payload.maxAssetsByType = typeQuota;`；
  - `setSubmitting(pending)` 提交期间禁用这 6 个输入（`$("quota-" + t).disabled = pending`）；
  - 注意 UI 比 API 宽容：输入框里填 `0` 或不合法数字等同「不限该类」（不发送该键），只有真正发送到 `POST /api/jobs` 的值才会按 API 口径严格校验为 `1~5000`；
- **`result.js`**（第 140 轮拆出的结果屏）：`renderArchiveSummary(job)` 在「镜像副本信息」卡片里按需追加一行 `类型配额`，把任务生效的配置按固定顺序用中文类型名回显（如 `图片 20 · 字体 4 · 其他 2`）；未设或空对象不显示该卡片。全部走 `textContent` / `el()`，不拼 `innerHTML`。

## 三、测试

新增 `packages/web/test/job-type-quota-r142.test.ts` **31 条**：

- `POST /api/jobs` 任务级按类型配额 **21 条**：
  1. 接受 `{ image: 20, font: 4 }` 并写进任务、在 201 响应里回显（可与 `maxPages` 并用）；
  2. 接受数字字符串（`"12"`、`" 5 "`）、边界值 `1` / `5000`、全部 6 个类型键，任务里只存数字；
  3. `{}` / `null` / 缺省都不启用（任务与 201 响应里都没有 `maxAssetsByType` 字段）；
  4. `it.each` 17 类非法值全部 400、不建任务、不启动运行器，错误信息含 `maxAssetsByType` 与原因：未知类型 `video`、合法/未知混用、`__proto__` 非白名单键、值 `0`、负数、小数、`5001`、`"abc"`、空串、空白串、布尔、`null`、数组值；整体为数组 / 字符串 / 数字 / 布尔；覆盖 `parseTypeQuotaField` 的每一条分支；
  5. 校验先于 URL 准入：`file:///etc/passwd` 配 `{ video: 1 }` 时报错是「未知资源类型：video」而不是 URL 错误；
- `resolveArchiveTypeQuotas` **4 条**：返回新对象（不是入参引用）且键顺序固定为 `RESOURCE_TYPES` 顺序；未设 / 空对象 / 仅 `undefined` 值都返回 `{}`（且不含 `maxAssetsByType` 键）；不修改入参；结构守卫（`runPipeline` 用 `resolveArchiveTypeQuotas(job)` 结果条件展开传给 `runArchive`，`job-runner.ts` 从 `@kage/core` 公共入口导入、无深层路径）；
- 工作台前端结构守卫 **4 条**：`app.js` 的 `TYPE_QUOTA_FIELDS` / `typeQuotas()`（复用 `limitInt("quota-" + t, 5000)`、全空返回 `undefined`）/ payload 附带 / `setSubmitting` 禁用 6 个输入；`index.html` 6 个 `id="quota-<type>"` 输入（`type="number" min="0" max="5000"`）位于 `#adv-box` 折叠区内且挂在 `.adv-quota` / `.quota-grid` 下；`style.css` 有对应样式；`result.js` 回显「类型配额」且 `app.js`/`result.js` 均无 `.innerHTML =`；
- 结果屏 VM 假 DOM（与 `frontend-result-split-r140.test.ts` 同款夹具）**2 条**：任务带 `maxAssetsByType: { font: 4, image: 20, other: 2 }` 时镜像副本信息含「类型配额」与「图片 20 · 字体 4 · 其他 2」（按固定顺序）；未设 / `{}` / 仅 `undefined` 值时不出现「类型配额」。

定向回归：新测试 31 条 + 既有 9 个 web 文件 75 条（`job-limits-r139` 19、`job-budget-r137` 15、`budget-summary-r135` 1、`frontend-result-split-r140` 4、`frontend-compare-split` 2、`job-runner` 5、`job-state` 18、`http-routes` 7、`config` 4）= 106 条全部通过；`ui.test.ts`（真实 Chrome）18 条通过；`typecheck:all` 通过。

全量单测：**1253 条 / 121 文件** 全部通过；`npm run check-docs` **18/18**。

文档同步：新增本文（`docs/140`，编号文档 139→140 篇）；同步 README（篇数/单测数/文档索引/特性/下一步/目录行数）、docs/README、CHANGELOG、docs/22、docs/115、docs/116 及 `docs/en/` 的 README、usage、cli-reference、architecture、development、limitations、web-workbench、real-site-test、release-history。

## 四、边界

- **没有服务端默认值 / 环境变量**：`maxAssetsByType` 只在任务显式设置时生效（不像 `assetLimit` 有 `KAGE_ARCHIVE_ASSET_LIMIT`）；`resolveArchiveTypeQuotas` 没有配置回落分支。
- **API 严格、表单宽容**：`POST /api/jobs` 对 `{"image": 0}` 直接 400（省略该键 = 不限）；工作台输入框填 `0`、小数、超界或非数字时被 `limitInt` 忽略 = 该类不限、不发该键。调用方可从 201 响应的 `maxAssetsByType` 判断哪些配额真正生效。
- **类型判定沿用 core**：`classifyResourceType(kind, url)` 先看 URL 扩展名、再按采集 `kind` 兜底，无扩展名的 `css-ref` / `style-or-font` 归 `other`；Web 侧不复制分类逻辑（只在原生 JS 里有一份 6 类型字面量 `TYPE_QUOTA_FIELDS` 用于读输入框）。
- **结果屏只回显配置，不显示按类型跳过计数**：`ArchiveSummary` 未含按类型跳过明细；跳过总数在「超过上限跳过」卡片与门禁失败原因「超过类型配额被跳过：N 个」里可见。
- **磁盘恢复的已完成任务不回显**：`maxAssetsByType` 未写入 `archive.meta.json`（与 `maxPages`/`assetLimit`/两档预算相同口径），服务重启后从磁盘恢复的 archive 任务没有请求参数，摘要里不会出现「类型配额」卡片。
- **不改 `archive.meta.json` 字段、不新增环境变量、暂不支持按类型字节配额**；Web 任务仍只有 archive 路线使用该参数（rebuild 路线忽略）。