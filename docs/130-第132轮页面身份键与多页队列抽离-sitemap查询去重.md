# 第 132 轮：统一页面身份键 + 多页 BFS 队列抽离 + sitemap 查询去重

> 轮次：第 132 轮（2026-12-18） · 代码基线：提交 `82900c5`（第 131 轮） · 前置：[docs/128](128-第130轮查询参数规范化与忽略规则.md)、[docs/129](129-第131轮代码评审修复.md)、[docs/116](116-第117轮架构总览与模块地图.md)

## 一、背景

`docs/116` 的架构后续项列出「sitemap 候选在 `keepQuery` 下的去重联动」未做；同时第 131 轮评审指出 `capture/archive.ts`（1054 行）仍是最大文件，多页 BFS 的去重、过滤与深度计数全部内联在 `archive()` 里，难以单测。

第 132 轮把这两点合并处理：

1. 新增统一的页面身份键 `pageIdentityKey`，归档多页 BFS 与 sitemap 候选发现共用同一套 `keepQuery` / `ignoreQueryParams` 规则；
2. 把多页 BFS 队列/去重/过滤/深度计数抽到独立模块 `capture/page-frontier.ts`，行为与第 121/130 轮保持一致；
3. `discoverSitemapUrls` 支持 `keepQuery` / `ignoreQueryParams`，在发现阶段就按页面身份键合并等价 query 候选。

## 二、源码修改

1. **统一页面身份键**（第 132 轮）
   - `packages/core/src/util/query.ts`（72 → 83 行）：新增
     `pageIdentityKey(u: URL, keepQuery: boolean, ignoreParams: readonly string[] = []): string`
     - `keepQuery=false`：返回 `origin + pathname`（默认忽略 query，保持旧行为）；
     - `keepQuery=true`：返回 `origin + pathname + normalizeQuerySearch(u.search, ignoreParams)`（参数按名排序、丢弃忽略参数、空 query 为空串；不含 hash）。
   - `packages/core/src/index.ts`（78 → 79 行）：公共入口新增导出 `pageIdentityKey`，与 `normalizeQuerySearch` / `canonicalUrlWithNormalizedQuery` / `normalizeQueryParamPatterns` / `isIgnoredQueryParam` 并列。
2. **多页 BFS 抽离为 `page-frontier.ts`**
   - 新增 `packages/core/src/capture/page-frontier.ts`（99 行）：导出 `createPageFrontier(options)`、`PageFrontier`、`PageFrontierOptions`、`PageConsiderStatus`、`PageFrontierItem`。
   - 语义严格保留旧实现：`initialUrls`（入口 requested/final）先登记为已见；`consider(raw, depth)` 依次返回 `invalid` / `cross-origin` / `duplicate` / `filtered` / `too-deep` / `queued`；先登记 seen 再做 pathname include/exclude 过滤与深度检查（同一链接不会重复计 `filterSkipped` / `depthSkipped`）；队列 FIFO；暴露 `size`、`filterSkipped`、`depthSkipped`。
   - `packages/core/src/capture/archive.ts`（1054 → 1016 行）：删除内联的 `seenKeys` / `dedupKeyOf` / `addKey` / `matchesRules` / `considerUrl` / 手写队列与 `pageKey`，改用 `createPageFrontier`；`crawlSummary.filterSkipped/depthSkipped/remaining` 从 frontier 回填，告警与日志文案保持不变；调用 `discoverSitemapUrls` 时透传 `keepQuery` 与 `ignoreQueryParams`。
3. **sitemap 候选按同一身份键去重**
   - `packages/core/src/capture/sitemap.ts`（192 → 205 行）：`SitemapDiscoveryOptions` 新增 `keepQuery?: boolean`、`ignoreQueryParams?: readonly string[]`。
   - 开始发现前用 `normalizeQueryParamPatterns` 校验忽略模式；`!keepQuery && ignorePatterns.length > 0` 时抛 `ignoreQueryParams 需要 keepQuery=true 才生效（与 archive 页面身份规则一致）`，与库层页面身份约束一致。
   - 新增 `addPageUrl(u)` 统一主循环与 robots 回退分支：去 hash、`looksLikeHtmlPageUrl` 过滤后，`keepQuery=true` 用 `pageIdentityKey(u, true, ignorePatterns)` 去重，否则保持旧的 `u.href` 去重语义（不改变默认候选行为）；等价候选保留首次出现的原始 URL。
   - 效果示例：sitemap 同时列出 `list?b=2&a=1`、`list?a=1&b=2`、`list?a=1&b=3`、`list?a=1&b=2&utm_source=x`，在 `keepQuery: true, ignoreQueryParams: ["utm_*"]` 下发现结果从 4 条收敛为 2 条（首次出现项 + `?a=1&b=3`）；归档入口/sitemap 候选入队计数与页面身份完全一致。

## 三、测试

新增 `packages/core/test/page-frontier-r132.test.ts` 5 条（测试文件 105 → **106 个**，全量 1121 → **1126 条**）：

1. `pageIdentityKey` 公共入口与内部实现同一引用；默认按 `origin+pathname`，`keepQuery` 按名排序、`ignoreQueryParams` 生效、仅跟踪参数时归一为无 query，且与 `normalizeQuerySearch` 结果一致。
2. `createPageFrontier`：入口已见判重、乱序 query/忽略参数判重、跨源与非法 URL、过滤与超深度各计一次、同一被过滤链接二次判重不重复计数、FIFO 出队顺序与 `size`；另测 `keepQuery=false` 时按 pathname 去重。
3. `discoverSitemapUrls`：同一份含 6 个原始 URL 的 sitemap，`keepQuery: true + ignoreQueryParams: ["utm_*"]` 返回 3 条（`list?b=2&a=1`、`list?a=1&b=3`、`noquery`）；不传选项保持原行为返回 6 条。
4. `discoverSitemapUrls` 校验：单独传 `ignoreQueryParams` 报配对错误；`keepQuery: true` 传单独 `*` 报「不能是单独 *」。
5. 本地 `serve` 真实归档集成：入口页无链接、sitemap 只提供查询变体；`archive({ maxPages: 4, keepQuery: true, ignoreQueryParams: ["utm_*"], ... })` 归档 3 页（入口 + 2 个不同身份页），`archive.meta.json` 的 `crawl` 为 `keepQuery: true`、`ignoredQueryParams: ["utm_*"]`、`sitemapSeeds: 2`、`remaining: 0`，进度日志输出「sitemap 发现 2 个同源候选」。

定向回归：`sitemap-crawl-r121` 6 条、`keep-query-r122` 2 条、`query-normalize-r130` 5 条、`archive-multipage` 2 条、`core-public-api` 3 条全部通过（合计 18 条）；`npm run typecheck:all` 绿；全量 `npm test` **1126 条 / 106 文件**；`npm run check-docs` **18/18**。

## 四、文档同步与口径校正

- 新增本篇 `docs/130`（编号文档 129 → **130 篇**）。
- 同步当前口径文档：`README.md`（新增源文件 `page-frontier.ts` 目录登记、特性/边界/测试数）、`README.en.md`、`docs/README.md`（篇数/最新一轮/接手清单/索引）、`docs/22`、`docs/115`、`docs/116`（模块地图/行数/测试列表/后续项）、`CHANGELOG.md`（第 132 轮章节 + 轮次表第 133 行 + 口径变更表）及 `docs/en/` 对应页（README/usage/cli-reference/limitations/architecture/development/real-site-test/release-history/troubleshooting）。
- 关键口径变化：
  - 源文件 82 → **83 个**（新增 `packages/core/src/capture/page-frontier.ts`）；`archive.ts` 1054 → **1016 行**、`sitemap.ts` 192 → **205 行**、`query.ts` 72 → **83 行**、`index.ts` 78 → **79 行**；
  - 单测 1121 → **1126 条**、105 → **106 文件**；编号文档 129 → **130 篇**；
  - `sitemap 候选在 keepQuery 下的去重联动` 从「未做」改为「第 132 轮已完成」；剩余后续项保留参数值级白名单/黑名单、整站总字节预算、按资源类型配额与流式中止等。

## 五、边界

- 默认 `discoverSitemapUrls` 行为不变：不传 `keepQuery` 时仍按原始 URL 字符串去重并保留 query 变体，最终是否抓取仍由 archive 的 `maxPages` / 过滤 / 深度与队列去重决定。
- 入口页与 sitemap 候选现在共享同一页面身份键；抓取仍使用首次入队的原始 URL（不因规范化改写请求地址），页面别名与导航本地化逻辑未变。
- 本轮仅抽离多页 BFS 队列逻辑，`archive.ts` 仍保留浏览器生命周期、页面快照、资源下载协调与引用重写（1016 行，后续可继续按职责拆分）；未新增 CLI 参数，`--keep-query` / `--ignore-query-params` 用法与约束不变。
