# 第 141 轮：按资源类型独立配额（maxAssetsByType / --max-type-assets）

> 轮次：第 141 轮（2026-12-20） · 代码基线：提交 `e40d266`（第 140 轮文档） · 前置：[docs/122](122-第124轮归档资源总字节预算-max-bytes.md)、[docs/131](131-第133轮整站归档总字节预算-max-archive-bytes.md)、[docs/132](132-第134轮归档资源预算流式早停与Content-Length预判.md)、[docs/136](136-第138轮并发在途读取预算账本.md)

## 一、这轮在解决什么

镜像归档的资源限制此前只有「总数」与「字节」两类旋钮，都不区分资源类型：

| 现有旋钮 | 语义 | 局限 |
|---|---|---|
| `assetLimit`（默认 400）/ Web `KAGE_ARCHIVE_ASSET_LIMIT` | 最多处理 N 个资源 | 不知道类型：图片几百张的大站会把总名额吃光，字体/样式跟着被「超过资源上限」跳过 |
| `--max-bytes <size>` / `maxTotalBytes` | CSS + 资源写盘总字节封顶 | 超一点就整站丢资源，想「只砍图片」做不到 |
| `--max-archive-bytes <size>` / `maxArchiveBytes` | 整站（截图+快照+HTML+资源）总字节封顶 | 同上，不区分类型 |

真实诉求是「这个站图片太多，只想下前 20 张，字体和样式照常下」。第 141 轮新增 **按资源类型独立配额**：

- 库层：`ArchiveOptions.maxAssetsByType` / `ArchiveRequest.maxAssetsByType`（`{ image: 20, font: 4 }`，未列出的类型不限）；
- CLI：`--max-type-assets image=20,font=4`；
- 6 个稳定类型：`image` / `font` / `style` / `script` / `media` / `other`；
- 超出某类配额的资源记 `skipped` / `超过类型配额（<type>）`，**不占 assetLimit 的总名额**，门禁如实判「副本不完整」并单独写明「超过类型配额被跳过：N 个」。

## 二、实现

### 1. 资源类型归一（`core/src/util/resource-type.ts`，新增 109 行）

- `RESOURCE_TYPES = ["image", "font", "style", "script", "media", "other"] as const` 与 `type ResourceType`；
- `classifyResourceType(kind, url)`：
  - **先看 URL `pathname` 扩展名**（忽略大小写，query 不参与）：`.css` → style；`.js/.mjs/.cjs` → script；`.png/.jpg/.jpeg/.gif/.webp/.svg/.avif/.ico/.bmp` → image；`.woff/.woff2/.ttf/.otf/.eot` → font；`.mp4/.webm/.ogv/.ogg/.mp3/.wav/.m4a/.flac/.aac/.mov` → media；
  - 扩展名认不出时**按采集 `kind` 兜底**：`image`/`font`/`media`/`style`/`script` 各归本类，`js-dep` → script；其余（`css-ref`、`style-or-font`、`iframe`、`wasm`、`json`、`html`、未知）一律 `other`；非法 URL 不抛错，退化为只看 `kind`。
  - 为什么扩展名优先：归档里的 `kind` 是采集时的「来源标记」——CSS `url()` 引出的字体也是 `css-ref`，JS 动态 import 的 chunk 是 `js-dep`，`<link href>` 统一记 `style-or-font`，它们不携带真实类型；
- `normalizeMaxAssetsByType(raw)`：`undefined` / `null` / `{}` → `undefined`（不启用）；key 必须是 `RESOURCE_TYPES` 之一（未知类型报错并列出可选类型，不静默忽略）；value 必须是 ≥1 的安全整数（0 / 负数 / 小数 / 非数字 / 非对象都抛错）；返回新对象、不改入参；
- `countTypeQuotaSkipped(assets)`：只统计 `status === "skipped"` 且 `error` 形如 `超过类型配额（type）` 的条目（CLI 摘要用）；`formatTypeQuotaLimits(limits)`：`{ image: 20, font: 4 }` → `"image=20,font=4"`；
- `core/src/index.ts`（79→85 行）公共导出 `RESOURCE_TYPES` / `classifyResourceType` / `normalizeMaxAssetsByType` / `type ResourceType`。

### 2. 配额执行（`core/src/capture/archive-resources.ts`，665→701 行）

- `ArchiveResourceInput` 新增 `maxAssetsByType?: Partial<Record<ResourceType, number>>`（函数入口再做一次 `normalizeMaxAssetsByType`：`downloadArchiveResources` 可被直接调用，非法配置同样抛错且不发任何请求）；
- 资源 worker 内的判定顺序：
  1. `processed >= assetLimit` → `skipped` / `超过资源上限`（总上限先判）；
  2. 类型配额：`classifyResourceType(t.kind, t.url)` 归到 `rtype`，若该类型设了限且已用满 → `skipped` / `超过类型配额（rtype）`，**不执行 `processed++`、不占 assetLimit 名额**（否则「限制图片 N 张」会连带把字体/样式的总名额挤掉）；
  3. 剩余字节预算为 0 → `skipped` / `超过总字节预算`；
  4. 进入尝试：`processed++`、`typeUsed[rtype]++`（与 `assetLimit` 同口径——**尝试下载即计数，失败也计**）；
- external CSS 同样计入 `style` 配额：进入循环先判 `typeUsed.style >= typeLimits.style` → `warnings.push("CSS 跳过（超过类型配额（style））：<href>")` + `skipped` / `超过类型配额（style）`；通过 URL 守卫与剩余额度预检、真正进入抓取前计数 `typeUsed.style++`（失败也计）；被跳过的 CSS 不写盘、不进 `cssLocalMap`；
- 队列顺序确定（`qi` 同步递增），并发 5 个 worker 下仍按队列顺序录取每类前 N 个；
- 只看 URL/kind 判定、不预取 content-type：被拒的资源零请求、零流量。

### 3. 参数校验、透传与摘要

- `core/src/capture/archive.ts`（1139→1152 行）：`ArchiveOptions.maxAssetsByType` 带说明注释；`normalizeMaxAssetsByType(options.maxAssetsByType)` 在 `mkdir` 之前执行（与 `maxArchiveBytes` 同处：非法值不创建任务目录）；`downloadArchiveResources({... maxAssetsByType })` 透传；
- `core/src/pipeline/index.ts`（237→241 行）：`ArchiveRequest.maxAssetsByType` 透传（`runArchive`）；
- `core/src/cli.ts`（1033→1094 行）：
  - 新增 `parseTypeAssets(value)`：逗号分隔「类型=数量」；容忍两侧空格与空段；空列表 / `true`（缺值）报错；未知类型报错并列出 `image/font/style/script/media/other`；重复类型报错（不允许后者静默覆盖前者）；数量要求 ≥1 的安全整数（`0` / 小数 / 负数 / 非数字 / 空值报错）；
  - `archive` 命令在网络预检之前解析该参数（写错立即失败不触网、不留目录），并透传 `maxAssetsByType`；
  - 归档摘要新增一行：`类型配额 image=1：跳过 3 个（image 3）`（用 `countTypeQuotaSkipped` / `formatTypeQuotaLimits`），未设置该参数时不打印；
  - `--help` 新增 `--max-type-assets <type=n,...>` 说明；
- `core/src/util/args.ts`（131 行）：`VALUE_FLAGS` 与 `KNOWN_FLAGS` 均登记 `max-type-assets`（未知旗标仍直接报错）；
- 门禁摘要（`core/src/artifacts/summary.ts`，163→174 行）：`assetsSkipped > 0` 时拆成两段——`超过资源上限被跳过：X 个`（含总上限与字节预算跳过，文案与旧版一致）与 `超过类型配额被跳过：Y 个`；两段都存在时以「；」并列在同一条失败原因里，后缀「，副本不完整」不变；`assetsSkipped` 计数口径不变（仍统计全部 skipped）。

## 三、测试

新增 `packages/core/test/archive-type-quota-r141.test.ts` **17 条**：

- 资源类型归一 3 条：
  1. `RESOURCE_TYPES` 为 6 个稳定类型，`@kage/core` 公共入口同引用导出；
  2. URL 扩展名优先于 kind（`css-ref` 的 `.woff2` → font、`.png` → image、`.mp4` → media；`js-dep` 的 `.js` → script；`style-or-font` 的 `.css`/`.woff2`；忽略大小写与 query）；
  3. 扩展名认不出时按 kind 兜底（`image`/`font`/`media`/`style`/`script`/`js-dep`），`css-ref`/`style-or-font`/`iframe`/`wasm`/未知 → `other`，非法 URL 不抛错；
- 校验与摘要工具 3 条：`normalizeMaxAssetsByType` 合法/空对象/不改入参；未知类型（`video`）、`0`、负数、小数、`NaN`、`Infinity`、字符串、数组、字符串入参抛错；`countTypeQuotaSkipped` 只数 `超过类型配额（type）` 的 skipped（不把失败/总上限/预算跳过算进去）与 `formatTypeQuotaLimits`；
- `downloadArchiveResources` 按类型配额 6 条：
  1. 图片配额 1、`assetLimit=2`：3 张图只下第一张（被拒的根本不发请求，`fetch` 调用序列只有 `/a.png`、`/f.woff2`），被拒的 2 张不占 `assetLimit` 名额 → 字体成功；
  2. external CSS 计入 `style` 配额（第 2 个 CSS skipped / 不写盘 / 不进 `cssLocalMap` / `warnings` 含 `CSS 跳过（超过类型配额（style））：…`）；CSS 里 `url()` 引出的字体按扩展名归 font 并受 `font: 1` 约束（x 成功、y skipped）；
  3. 总上限优先于类型配额：`assetLimit=1`、`image: 5` → 第 2/3 张图仍记「超过资源上限」；
  4. 未列出的类型不限、空对象等于不启用；`kind` 兜底（无扩展名 `kind=image` 计入 image）、`css-ref` 无扩展名归 other 不占 image 配额、`.png` 的 `css-ref` 计入 image；
  5. `script` 配额（`keepScripts=true`）：`script` 与 `js-dep` 同归 script 类（`script: 2` 时 `/c.js` skipped）；
  6. 直接调用 `downloadArchiveResources` 传 `{ video: 1 }` 抛「未知资源类型：video」且不发请求；
- 门禁摘要（`summarizeArchive`）2 条：纯类型配额跳过 → `["超过类型配额被跳过：2 个，副本不完整"]`（不再混用「超过资源上限」）；混合跳过 → 一条失败原因两段并列 `超过资源上限被跳过：1 个；超过类型配额被跳过：2 个，副本不完整`；纯字节预算跳过仍是原来的「超过资源上限被跳过：1 个，副本不完整」；
- 参数校验 2 条：
  1. 库层非法 `maxAssetsByType`（`{ video: 1 }`、`{ image: 0 }`、`{ image: 1.5 }`、`{ font: -2 }`）在创建任务目录前直接报错，`outRoot` 仍为空；
  2. CLI `--max-type-assets` 6 类非法值（`image=0`、`image=1.5`、`video=2`、`image=1,image=2`、`image`、空串）全部 exit 1、错误信息带 `--max-type-assets` 与原因、不建目录不触网；缺值报错；`--help` 含 `--max-type-assets` 与类型列表；
- 本地站归档集成 1 条（真实浏览器 + 本地 `serve`）：入口页 3 张 `<img>` + `<link rel="icon">`（4 张图片任务，不触发 `/favicon.ico` 请求保证集合确定），`image: 1` → 1 张 ok、3 张 `skipped` / `超过类型配额（image）` 且不落盘（`site/` 下仅 1 个 `.svg`）；`style.css` 照常 ok、`cssCount=1`；`summarizeArchive(out).gate` 未通过且失败原因含「超过类型配额被跳过：3 个，副本不完整」、不含「超过资源上限被跳过」；`countTypeQuotaSkipped` 断言 `{ total: 3, byType: { image: 3 } }`。

定向回归：新测试 17 + 既有 10 个 core 测试文件 46 条（`archive-artifact-contract`、`archive-resources`、`archive-stream-abort-r134`、`archive-inflight-budget-r138`、`archive-gate-favicon-r137`、`budget-summary-r135`、`archive-response-cancel-r135`、`core-public-api`、`review-r131`、`archive-css-retry-r137`）+ 3 个 core 预算测试 9 条（`archive-byte-budget-r133`、`archive-budget-reserve-r136`）+ 4 个 web 测试 41 条（`archive-total-bytes-r136`、`job-runner`、`job-budget-r137`、`job-limits-r139`）全部通过；`typecheck:all` 通过。

全量单测：**1222 条 / 120 文件** 全部通过；`npm run check-docs` **18/18**。

文档同步：新增本文（`docs/139`，编号文档 138→139 篇，源文件 84→85 个）；同步 README（目录登记 `src/util/resource-type.ts`、篇数/单测数/文档索引/特性/下一步）、docs/README、CHANGELOG、docs/115、docs/116 及 `docs/en/` 的 README、usage、cli-reference、architecture、development、limitations、real-site-test、release-history。

## 四、边界

- **只在 CLI / 库层生效**：Web `POST /api/jobs` 暂未透传 `maxAssetsByType`（Web 任务仍只有 `maxPages`/`assetLimit` 与两档字节预算）；Web 侧后续轮次可加。
- **类型判定不预取 content-type**：基于 URL 扩展名 + 采集 `kind`（只看请求前可知的信息，才能做到「被拒的资源零请求」）。无扩展名且 kind 为 `css-ref` / `style-or-font` 的 URL（例如 `https://fonts.googleapis.com/css2?family=…` 这类无 `.css` 后缀的样式地址）会归 `other`，只受 `other` 配额约束；扩展名与真实 content-type 不一致的站点同样按扩展名归类。
- **external CSS 计入 `style` 配额**：页面 `<link rel=stylesheet>` 超过 style 配额时同样跳过并告警、不写盘、不进 `cssLocalMap`，不会因为「页面必需样式」而放行，门禁如实判红。
- 配额按「尝试下载」计数（失败也占名额），与 `assetLimit` 同口径；并发 worker 下按队列顺序确定性地录取每类前 N 个。
- 被类型配额拒绝的资源不消耗 `assetLimit` 名额；总上限先于类型配额判定，超出总上限记「超过资源上限」。
- 不写 `archive.meta.json` 新字段（与任务级 `maxTotalBytes` 一致）：被跳过条目在 `assets[].error` 里可核对，CLI 摘要打印 `类型配额 …：跳过 N 个（type N）`。
- 其余未做：按类型的**字节**配额（本轮是数量配额）、Web 任务级透传与界面展示、按类型忽略规则。