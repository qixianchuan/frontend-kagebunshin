# 第 128 轮：前端拆分——对比面板独立为 `compare.js`（仍无构建）

> 轮次：第 128 轮（2026-12-17） · 前置：[docs/124](124-第126轮Web任务对比-API与工作台对比面板.md)、[docs/125](125-第127轮Web配置集中化与对比忽略规则.md)

## 一、背景

第 126/127 轮把「对比两次镜像」面板连续塞进 `public/app.js`，该文件从 788 行涨到 945 行：既包含 5 屏状态机、SSE、评分/对照/下载逻辑，又包含对比面板的下拉/请求/结果渲染/localStorage。继续往 `app.js` 塞功能会让单文件越来越难维护。本轮把对比面板整块拆成独立脚本，同时保持原生 JS、无构建、零依赖。

## 二、拆分结果

### 文件与加载顺序

| 文件 | 行数（前→后） | 职责 |
|---|---|---|
| `public/compare.js` | 新增 198 | 仅负责「对比两次镜像」面板：`window.KageCompare = { render, init }`，自带最小 `$`/`el`/`recentTime` 副本，所有服务端文本走 `textContent` |
| `public/app.js` | 945→788 | 其余 5 屏工作台逻辑不变；`renderRecent()` 的 `/api/jobs` 回调改为 `if (window.KageCompare) window.KageCompare.render(d.jobs || [])`；删除 compare 相关 5 个函数/变量与按钮绑定/localStorage 恢复代码 |
| `public/index.html` | 316→317 | 末尾脚本顺序：`<script src="/compare.js"></script>` 在前、`<script src="/app.js"></script>` 在后（DOM 元素已在前面，compare.js 加载时即可 `init()`） |
| `public/style.css` | 1448（不变） | `.compare*` 样式不变 |

### `compare.js` 接口与行为

- 立即执行的 IIFE 内不再依赖 app.js 的闭包变量：
  - 本地 `$`、`el`（`textContent`，不拼 `innerHTML`）、`recentTime`（与 app.js 同口径的独立副本，避免跨文件全局耦合）；
  - `renderCompare(jobs)`：仅保留 `status==="S4" && (mode||"archive")==="archive"`，按 `updatedAt` 降序，≥2 个才显示面板；默认 A=较旧一条、B=最新一条，保留用户已选值；焦点在下拉内不重建 option；与第 126 轮行为一致；
  - `renderCompareResult(r)` / `runCompare()`：与第 126/127 轮一致（摘要条、入口文字/画面相似度、页面状态与额外视口、`htmlChange` 折叠片段、资源变化列表、`ignore` 输入值为空不传、非空带 `&ignore=` 并写 `localStorage["kage.compare.ignore"]`）；
  - `init()`：幂等（`initialized` 标志）绑定 `#compare-run` 点击、恢复 `#compare-ignore` 上次输入；脚本加载时自动调用一次；
  - 暴露 `window.KageCompare = { render: renderCompare, init: init }`；`render` 通过点号调用（不丢失 `this` 依赖，函数内部不依赖 `this`）。
- `app.js` 中 `window.KageCompare` 调用带存在性判断：万一 `/compare.js` 未加载/被拦截，工作台其余功能不受影响，只是对比面板不渲染（不抛错）。

## 三、测试与验收

- 新增 `packages/web/test/frontend-compare-split.test.ts`（2 条）：
  1. **结构守卫**：`index.html` 中 `compare.js` 的 `<script>` 位于 `app.js` 之前；`app.js` 含 `window.KageCompare.render(d.jobs || [])` 且不再定义 `renderCompareResult`/`runCompare`/`kage.compare.ignore`；`compare.js` 暴露 `{ render: renderCompare, init: init }`、含 `fetch("/api/compare?a="` 与 `&ignore=`、不出现 `.innerHTML =`；
  2. **VM 独立运行**：用 `node:vm` + 最小假 DOM/localStorage 执行 `compare.js`——`init()` 绑定点击且二次调用幂等、恢复 `kage.compare.ignore` 输入；`render(jobs)` 过滤非 S4/重建/失败/运行中任务，仅剩 2 个 S4 镜像任务时显示面板、下拉含两任务、默认 A=旧/B=新；仅剩 1 个时隐藏面板。
- 定向：`frontend-compare-split.test.ts` 2 条通过；`node --check packages/web/public/compare.js`、`node --check packages/web/public/app.js` 通过；`typecheck:all` 绿。
- 全量单测：**1114 条 / 103 文件**（新增测试文件 1 个）全部通过；`npm run check-docs` **18/18**。
- 文档同步：新增本文（`docs/126`，编号文档 125→126 篇）；同步 README（目录新增 `public/compare.js`、变更特性）/README.en/docs/README/docs/116/docs/en/CHANGELOG。

## 四、边界与后续

- 仅拆出对比面板一块；`app.js` 仍有 788 行（5 屏状态机、SSE、评分对照、下载），后续可按屏继续拆（如 `screen-review.js`），但仍保持「普通 script + 全局命名空间」无构建模式，不引入 ES module/打包器以免破坏 `kage serve`/静态托管。
- `compare.js` 与 `app.js` 之间有少量重复小工具（`$`、`el`、`recentTime`），这是刻意的零共享设计：避免为 3 个小函数新增全局工具文件与加载顺序耦合；如后续拆分更多文件可再抽 `public/shared.js`。
- `window.KageCompare` 是全局约定；加载顺序由 `index.html` 保证（compare.js 在 app.js 前），脚本缺失时 app.js 静默跳过对比面板（无报错提示）。
- 行为/接口/样式与第 127 轮完全一致，无新增功能；未改动后端、产物契约或归档逻辑。
- 其余未做：完整 HTML 行/节点 diff、忽略规则服务端持久化配置、sitemap/query 进阶策略、重建路线深色/OCR/交互、独立命令/容器交付。