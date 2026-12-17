# 第 120 轮：镜像内容完整性门、多视口校验与 Shadow DOM 采集

> 对应提交：`feat(第120轮): 镜像内容一致性+多视口校验+ShadowDOM采集`（提交哈希见 `git log`）
> 上一轮：[docs/117](117-第119轮文档提升二-双语文档门禁与英文补全.md)

## 1. 为什么做这一轮

第 116 轮百度实测证明镜像路线可以落地（资源 142/0、画面 100%），但当时镜像校验的硬门只有：

- 资源下载失败 / 超限跳过；
- 原站 vs 本地像素相似度（默认阈值 90）；
- 破图 / 字体失败 / 本地请求失败。

这留下三个真实盲区：

1. **像素像 ≠ 文字全**：小字号文本、缺失的一段文字在整页像素里占比很低，90% 阈值仍可能通过；`verifyMirror` 也没有逐字比对原站与镜像。
2. **离线副本可能偷偷联网**：重写后仍保留远程 URL 的引用此前只记 warning，不阻断门禁。
3. **单视口与 light DOM 盲区**：只验证主视口（默认 1440），移动端响应式样式/资源问题可能漏检；`outerHTML` 不含 open Shadow DOM，而 Lit/Shoelace 类站点大量内容与样式在 `shadowRoot` / `adoptedStyleSheets` 里。

本轮一次性补齐这三块（P0），均为向后兼容扩展：旧任务没有新字段时自动跳过对应新门，不倒退破坏既有报告。

## 2. 改了什么

### 2.1 内容一致性门（文字/DOM 快照）

- 归档抓页时用新增的 `capture/page-content.ts` 提取原站内容快照：
  - 归一化可见文字（`document.body.innerText` + open Shadow DOM 子元素文本）；
  - DOM 统计（元素数 / 图片数 / 链接数 / shadowRoots 数）。
- 每页快照落盘为 `content/page-N.json`，并在 `archive.meta.json` 的 `pages[].content` 记录相对路径（只保存路径，不把大段文字塞进 meta）。
- `verifyMirror` 打开本地镜像后提取同口径快照，用纯函数 `util/content.ts` 计算：
  - **字符二元组 Dice 相似度** `content.textSimilarity`（0~100，保留 1 位小数）；
  - 原站有、镜像缺失的分句示例 `missingSamples`（最多 5 条，截断 80 字）；
  - 对比阈值 `contentThreshold` 默认 **95**（`MirrorVerifyOptions.contentThreshold` / CLI `--content-threshold`）。
- 低于阈值直接进入 `failures`：`文字内容相似度 X% 低于阈值 95（原站 N 字 / 镜像 M 字；缺失示例：…）`；原站快照缺失的旧任务跳过内容门。
- `mirror-report.json` 顶层与 `pages[]` 新增 `content?: MirrorContentReport`；`ArchiveMirrorSummary` 新增 `contentSimilarity` / `contentThreshold`。

### 2.2 离线依赖审计

- 归档重写完成后，把「保留远程 URL 且未计入 failedDownload」的未本地化引用去重写入 `archive.meta.json` 的 `remoteDeps: { count, urls }`（urls 最多 50 条）。
- `verifyMirror` 读取 `meta.remoteDeps`（旧任务回退 `rewrite.htmlKeptRemote`），`count > 0` 时判失败并列出前 3 个 URL：
  `离线依赖未本地化 N 个（仍保留远程 URL，离线打开将缺失）：…`。
- `mirror-report.json` 新增 `remoteDeps?: { count, urls }`；`ArchiveMirrorSummary` 新增 `remoteDeps`。

### 2.3 多视口截图与逐视口校验

- `ArchiveOptions.verifyViewports?: number[]`：额外校验视口宽度，**默认 `[375]`**（主视口仍由 `options.viewport` 决定，默认 1440）；传 `[]` 或 CLI `--verify-viewports off/none` 可关闭；`--no-verify` 自动不抓额外视口。
- 归档每页在主视口截图后，逐个额外视口 `setViewportSize` → 等网络/冻结图片 + 两帧 rAF → 全页截图，落盘：
  - 入口页：`shots/<width>.png`（主视口仍是 `shots/<viewportWidth>.png`，如 `shots/1440.png`）；
  - 子页：`shots/pages/page-<n>-<width>.png`（主视口仍是 `shots/pages/page-<n>.png`）。
- `archive.meta.json` 的 `pages[].extraShots?: Array<{ width, shot }>` 记录额外视口截图。
- `verifyMirror` 对每页的每个 `extraShots` 用对应视口宽高重新打开本地镜像并比对：
  - 产物：`mirror/viewports/<width>/page-<pageNo>/render.png` 与 `diff.png`；
  - 结果写入 `pages[].extraViewports?: MirrorViewportReport[]`（含 `width`、像素指标、破图/字体/本地请求失败、`failures`、`pass`）；
  - 任一子视口失败即该页与顶层 `fail`，失败原因以 `子视口 375px：…` 标出；
  - `ArchiveMirrorSummary` 新增 `viewportsChecked` / `viewportsPassed`（页 × 视口总数）。
- 像素/破图/本地请求诊断与主视口同口径；旧任务无 `extraShots` 时只校验主视口。

### 2.4 open Shadow DOM 与 adoptedStyleSheets 静态采集

- 新增 `capture/shadow-dom.ts`：序列化文档时克隆 DOM 树，遇到 open `shadowRoot` 就在宿主内生成
  `<template shadowrootmode="open">`（Declarative Shadow DOM，支持嵌套 shadowRoot、`delegatesFocus`），
  并把该 shadowRoot 的 `adoptedStyleSheets` 的 `cssRules` 文本写成模板内 `<style>`；
  `document.adoptedStyleSheets` 也注入到克隆的 `<head>` 中。
- Chrome 解析镜像本地 HTML 时原生还原 shadow 树，**不需要重新执行脚本**，与默认「冻结可执行脚本」兼容。
- 资源收集/多页链接收集/内容快照全部改为遍历 `document + open Shadow DOM` 各 root：
  - shadow 内的 `<img>`/`<link>`/内联 `style`/`data-src` 等引用会进入资源下载队列并被重写；
  - shadow 内 `adoptedStyleSheets` 的 `url()` 也参与下载与相对化；
  - shadow 内的同源 `<a href>` 参与多页 BFS；
  - `verifyMirror` 的破图统计也不再只看 `document.images`，而是逐 root 统计 shadow 内图片。
- 明确边界：closed shadowRoot 浏览器不暴露，无法采集；跨域样式表的 `cssRules` 读不到，跳过并留原文（已知限制）。

## 3. 产物与接口变化一览

| 位置 | 新字段/参数 | 兼容性 |
|---|---|---|
| `ArchiveOptions` | `verifyViewports?: number[]`（默认 `[375]`） | 可选 |
| `archive.meta.json` → `pages[]` | `extraShots?: { width, shot }[]`、`content?: "content/page-N.json"` | 旧任务缺失自动跳过 |
| `archive.meta.json` 顶层 | `remoteDeps?: { count, urls }` | 旧任务回退 `rewrite.htmlKeptRemote` |
| `content/page-N.json` | `{ version: 1, text, stats: { elements, images, links, shadowRoots } }` | 新增文件 |
| `MirrorVerifyOptions` | `contentThreshold?: number`（默认 95） | 可选 |
| `mirror-report.json` | `contentThreshold`、`content`、`remoteDeps`、`pages[].content`、`pages[].extraViewports` | 可选字段 |
| `ArchiveMirrorSummary` | `contentSimilarity`、`contentThreshold`、`remoteDeps`、`viewportsChecked`、`viewportsPassed` | 可选字段 |
| CLI | `--verify-viewports <list|off>`、`--content-threshold <0~100>` | 新增合法旗标 |
| Web 前端 | 摘要卡新增「文字内容相似度 / 视口校验 / 未本地化依赖」 | 旧任务显示 — |

## 4. 验收

- `npm run typecheck:all`：通过。
- 新增纯函数测试 `packages/core/test/content-similarity.test.ts`（5 条）：
  - 空白归一化；相同/空/单边空/部分相似/低相似；缺失分句示例与长片段截断；报告字段与长度；快照解析容错。
- 新增集成测试 `packages/core/test/mirror-r120.test.ts`（4 条，真实浏览器 + 本地 HTTP 夹具）：
  1. 归档产出 `extraShots`（375）、`content/page-1.json`、`remoteDeps`、声明式 shadow 模板；
     shadow 内图片与 adoptedStyleSheets 背景图均下载本地化；`verifyMirror` 通过，
     文字相似度 100%、`shadowRoots >= 1`、子视口 375 通过且产出 `mirror/viewports/375/page-1/render.png`。
  2. 删除镜像页一段文字：即使像素阈值设为 0，内容门仍单独判失败，并给出缺失示例「第二段文字也不应该丢失」。
  3. 只改坏 `@media (max-width:500px)` 样式：主视口通过，375 子视口单独失败，`failures` 含 `子视口 375px`。
  4. `archive.meta.json` 写入 2 个未本地化远程依赖：`verifyMirror` 判失败、报告 `remoteDeps` 原样回传并列出 URL。
- 回归既有契约测试：`archive-artifact-contract.test.ts` 扩展解析断言覆盖 `content`/`remoteDeps`/`extraViewports`；
  `web/test/mirror-summary.test.ts` 扩展摘要断言覆盖 `contentSimilarity`/`viewportsChecked` 等。
- 真实站点回归（百度首页，命令 `npm run kage -- archive www.baidu.com --out .test-tmp/r120-baidu --channel chrome --pages 1`）：
  - 标题「百度一下，你就知道」、HTTP 200、HTML 15KB；
  - 资源 142 成功 / 0 失败、引用 564 处全部本地化、导航 17 处（本地 1 / 指回原站 4）；
  - 镜像校验通过：**画面相似度 100%、文字相似度 100%、视口 2/2、破图 0/1、字体失败 0、本地请求失败 0**；
  - 唯一提示仍是「页面没有可滚动区域（单屏页正常）」。
- 全量单测：`npm test` **1114 条 / 103 文件** 全部通过；`check-docs` 18/18（见 CHANGELOG 第 120 轮口径记录）。

## 5. 已知边界（保留如实说明）

- 只采集 **open** Shadow DOM；closed shadowRoot 无法访问。采用 Declarative Shadow DOM 还原，需要 Chromium/现代浏览器解析器（项目默认 Chrome/Edge）。
- 内容相似度基于归一化可见文字 + 字符二元组 Dice；动态时间/随机数字/轮播若原站与镜像快照有变化会影响相似度（与像素门同类抖动，阈值可用 `--content-threshold` 调整）。
- 多视口默认只增加 375 移动视口；更宽/更多视口用 `--verify-viewports 375,768` 扩展；额外截图只校验主视口的文字内容一致性（移动视口本身只做像素/破图/请求校验）。
- 远程依赖门以「重写后仍保留远程 URL 且未计入 failedDownload 的引用」为准；旧任务只有 `rewrite.htmlKeptRemote` 计数没有 URL 列表时按计数判失败、不伪造 URL。
- 额外视口截图保存在 meta 的 `extraShots`，旧任务没有时仍只校验主视口，不把「缺少截图」误判成失败。