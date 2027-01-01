<!-- HERO -->
<p align="center">
  <img src="assets/banner.svg" alt="KAGE BUNSHIN · 前端影分身之术" width="100%" />
</p>

<div align="center">

### 🥷 前端影分身之术

> 给一个公开网址，把页面的**样式与内容外衣**原样扒下来，在本机落地运行；再用双视口像素 + 文字相似度验收。

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-729B1B?style=flat-square&logo=vitest&logoColor=white)
![Docs](https://img.shields.io/badge/Docs-141%20篇-22D3EE?style=flat-square&logo=readthedocs&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)

[⚡ 30 秒上手](#-30-秒上手) · [🧭 能力一览](#-能力一览) · [📌 先读边界](#-先读边界) · [📖 完整文档](#-完整文档原样保留) · [English](README.en.md)

</div>

## ⚡ 30 秒上手（镜像路线，默认）

```powershell
npm install
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1
npm run kage -- serve <任务号> --port 8123      # 浏览器打开 http://127.0.0.1:8123/
npm run web                                     # 或启动 Web 工作台
```

## 🧭 能力一览

| 路线 / 能力 | 做什么 | 可核对的指标 |
|---|---|---|
| 🪞 **镜像影分身**（默认） | `kage archive` 采集同域多页，样式/图片/字体/内容全部本地化 | 百度首页实测：142 资源 0 失败、564 处引用本地化、双视口画面与文字相似度 **100%** |
| 🛠️ **可编辑重建** | `kage build` 几何反推干净可读的 `index.html` + `css/` | flow 流式容器把 vuejs 内页文字保留率 **60% → 97%**，文字可改 |
| 🔍 **双视口硬门** | `verifyMirror` 逐页逐视口校验 | 1440 + 375 双视口；像素阈值 90、文字相似度 95、破图/字体/`remoteDeps=0` |
| 🆚 **改版对比** | `kage compare <jobA> <jobB>` | 页面增删、正文/画面相似度、资源变化、首个 HTML 差异片段 |

## 📌 先读边界

- 当前只采 **2 种视口**（1440 桌面 / 375 移动）、只采亮色；只生成静态 HTML 或原样镜像副本，不生成 React / Vue3 / 小程序。
- **默认冻结原站脚本**（避免二次注入）；需要原站交互时显式 `--keep-scripts`。反爬挑战页不绕过。
- 遇到问题先查 [已知限制清单](docs/22-已知限制清单.md)、[使用指南](docs/115-第117轮使用指南-从URL到落地镜像.md)、[架构总览](docs/116-第117轮架构总览与模块地图.md)。

---

<details>
<summary>📖 完整文档（原样保留：产品愿景、142 篇文档索引、命令手册、实测数据与边界）</summary>

# 前端影分身之术 · frontend-kagebunshin

> **简体中文** | [English](README.en.md)

> 把任意公开网页的「样式与内容外衣」原样扒下来，并在本机落地运行。

> **实站回放**：本次三个样本均达到双视口画面相似度 100%，但仅两个通过完整性检查。静态镜像不保证脚本交互和外链离线可用。[实测与限制](docs/114-第116轮真实站点落地实测与百度修复.md)

> **清单与恢复**：声明页数必须匹配唯一页面记录；额外视口须有有效宽度和截图路径。恢复按页面及宽度核对证据，不覆盖历史报告。

> **多页校验**：已声明截图的子页若缺少 HTML 或对照截图，不再跳过；结果页列出未完成校验的路径。

> **镜像资源限制**：外部 CSS 优先，与队列共享 `assetLimit`。按资源计数，不按请求次数计数。详见[限制清单](docs/22-已知限制清单.md)。

## 工作台任务恢复与重试（2026-12-26）

- 重建任务重启后保留报告中的完整性结论与失败原因。旧报告没有结论时不补造通过；结论格式错误或通过却有失败原因时不登记为已完成。
- 直接重试复用原任务显式设置的预算、页数、资源上限和类型配额；采集失败则回填表单，修改后再提交。未指定的参数由当前服务端默认值决定。
- 高级选项仅用于镜像。预算以 MB 输入（1 MB = 1,048,576 字节），越界或正值换算后不足半字节会被拦截。页数、资源上限及类型配额必须为整数；留空或 0 不覆盖默认值。取消请求失败可重试，已受理不代表立刻停机。

## 30 秒上手（镜像路线，默认）

```powershell
npm install
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1
npm run kage -- serve <任务号> --port 8123      # 浏览器打开 http://127.0.0.1:8123/
# 或者用 Web 工作台（输入框可直接填 www.baidu.com）：npm run web
```

> 裸域名会自动补 `https://`；`file://`、`javascript:`、`ftp:` 等仍会被协议白名单拒绝。详细用法、参数、产物结构、门禁读法与 FAQ 见 **[docs/115 使用指南](docs/115-第117轮使用指南-从URL到落地镜像.md)**；模块与架构见 **[docs/116 架构总览](docs/116-第117轮架构总览与模块地图.md)**。

实测百度首页（Chrome 1440×900 + 移动 375×812 双视口）：**142 个资源成功 / 0 失败、564 处引用全部本地化、画面相似度 100%、文字内容相似度 100%、视口 2/2 通过**（证据见 [docs/114](docs/114-第116轮真实站点落地实测与百度修复.md) 与 [docs/118](docs/118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md)）。

## ⚠️ 当前实现范围（先读这个）

下面是**产品愿景**，但**当前代码只实现了其中很小一部分**。别被愿景误导：

| 愿景里的能力 | 当前状态 |
|---|---|
| 采集 4 种视口 + 亮/暗模式 | ❌ 只采 2 种视口（1440 桌面 / 375 移动）、只采亮色 |
| 采集交互状态 | 镜像路线：随原站脚本保留（依赖远程接口/登录的仍不可用）；重建路线：仅显式 `aria-controls` 折叠面板（隐藏面板补采 + 点击切换），hover / Tab / 表单等不采 |
| 生成 H5 / React / Vue3 / 小程序 / 设计稿 / 提示词包 | ⚠️ **只生成静态 HTML 或原样镜像副本**（`out/` 或 `site/`） |
| 差异自动修正最多 3 轮 | ❌ 未做（只出评分与完整性门禁，不自动修） |
| 增量重算 | ❌ 未做 |

**两条路线（互补，Web 端默认镜像）**：

| 路线 | 命令 / Web 模式 | 产物 | 文字完整度 | 可改性 |
|---|---|---|---|---|
| **镜像影分身**（样式与内容快照，默认）| `kage archive` / `mode=archive` | `site/` 镜像副本 + 本地化资源（默认冻结脚本，避免二次注入）| **100%**（不重建）| 低（产物是压缩后的镜像快照；改样式可直接改 CSS）|
| **可编辑重建**（几何反推）| `kage build` / `mode=rebuild` | 干净可读的 `index.html` + `css/` | 约 **97%**（flow 默认开）| **高**（可直接改）|

**当前实际能做的**：给一个公开网页 URL →
- 镜像路线（Web 默认）：保存渲染后的入口页 + 同域多页（Web 默认最多 6 页，CLI `--pages N`，1~50；第 121 轮支持 `--include/--exclude/--depth` 过滤与深度控制，并从同源 `robots.txt`/`sitemap.xml` 补充候选页，`--no-sitemap` 可关闭；`archive.meta.json` 记 `crawl` 摘要），样式/图片/字体/内容资源本地化（第 107 轮补全懒加载 data-src、内联 style url()、SVG image、Performance 资源兜底，递归下载并重写省略的 `@import` CSS 链；第 120 轮采集 open Shadow DOM 与 adoptedStyleSheets 的声明式模板）；**默认冻结可执行脚本与内联事件处理器**（快照已执行过，避免本地二次注入导致内容重复），需要原站交互时 CLI `--keep-scripts` / `ArchiveOptions.keepScripts: true` 显式开启；`kage serve` 或 Web 预览本地 HTTP 托管，已抓页面互链本地化、能点静态导航；**硬门 = 资源完整落盘 + `verifyMirror` 逐页逐视口校验**：原站 vs 本地镜像像素相似度（默认 90）、破图/字体/本地请求失败、**文字内容相似度（默认 95）**、**未本地化远程依赖审计（remoteDeps 必须为 0）**；默认校验 1440 主视口 + 375 移动视口（CLI `--verify-viewports` 可调/关闭，`--content-threshold` 调内容阈值）；超页数/资源上限的链接指回原站并如实提示；第 122 轮新增 `kage compare <jobA> <jobB> [--json]`，只读本地归档对比两次归档的页面增删/正文相似度/资源变化/画面相似度，做改版监控（不改动产物）；第 123 轮补逐页截图视觉对比与 `--ignore-asset <regex>` 资源忽略规则（抑制埋点/版本参数噪声）；第 124 轮新增资源总字节预算 `--max-bytes <size>` / `ArchiveOptions.maxTotalBytes` / Web `KAGE_ARCHIVE_MAX_BYTES`（CSS+资源写盘总大小，超出记 `skipped`/`超过总字节预算`）；第 125 轮 `compare` 补共同页 `extraShots` 额外视口逐个视觉对比与 `htmlChange` 首个差异片段摘要；第 126 轮新增 Web API `GET /api/compare?a=&b=` 与工作台首屏「对比两次镜像」面板（选择两个已完成镜像任务查看摘要/页面/资源/HTML 片段）；第 127 轮 Web 环境变量解析集中到 `web/config.ts`，并给 `/api/compare`（可重复 `ignore` 参数，≤20 条、单条 ≤500 字符、非法 400）与工作台对比面板（可选忽略资源正则输入，localStorage 记忆）补上资源忽略规则；第 128 轮把工作台对比面板从 `app.js` 拆成独立 `public/compare.js`（`window.KageCompare={render,init}`，仍原生 JS 无构建，app.js 945→788 行、index 先加载 compare.js 再加载 app.js）；第 130 轮 `--keep-query` 下查询参数按名排序规范化，并新增 `--ignore-query-params <names>` 忽略规则（精确名或末尾 `*` 通配，如 `utm_*,spm`；`archive.meta.json` 的 `crawl.ignoredQueryParams` 记录）；同时修复 HTML 属性中 `&amp;` 实体导致多参数链接/资源无法命中资源表与页面表的问题；第 131 轮收紧参数边界：`--ignore-query-params` 必须与 `--keep-query` 同用（否则 CLI 与 `archive()` 库层直接报错），CLI archive 先完成全部本地参数校验再发起网络预检，`archive()` 参数校验通过后才创建任务目录；第 132 轮将多页 BFS 队列/去重/过滤/深度计数抽到 `capture/page-frontier.ts`，sitemap 候选与页面 BFS 共用 `pageIdentityKey`（`keepQuery` 下按规范化 query 去重、`ignoreQueryParams` 生效）；第 133 轮新增整站归档总字节预算 `--max-archive-bytes <size>` / `ArchiveOptions.maxArchiveBytes` / `ArchiveRequest.maxArchiveBytes`（覆盖截图、内容快照、页面 HTML 与下载资源，入口页必需内容优先保证，超出跳过可选内容并在 `archive.meta.json` 的 `byteBudget` 记录 limit/usedBytes/skippedShots/skippedPages/skippedResources）
- 重建路线：采成静态 HTML 克隆（结构保真、类名可读、链接可点、文字可改）+ 还原度评分 + **内容完整性硬门**（缺字/缺图/缺 SVG/缺伪元素图标/缺引用 → 判未通过，像素分不能单独作为可交付依据）

**当前主要边界**（不再有「最大缺口」，见 [已知限制清单](docs/22-已知限制清单.md)）：
- 混排文字已用 **flow（流式容器）** 解决：vuejs 内页文字保留率 **60% → 97%**，全站平均内容保真 **96.8%**
- 重建路线边界：图片内文字抓不到（位图，apple 保真 90%）、仅显式 `aria-controls` 折叠面板可切换、动态表单不保留；**第 105 轮用当前代码重新直译后，apple（99.7/95.2）、element-plus（99.4/86.1）、vuejs（99.1/98.0）、runoob（99.0/96.7）内容完整性门禁（version 2）全部通过；第 104 轮曾误用早于嵌套修复的旧 `out/` 产物得出 apple 页脚缺失/element-plus 空壳的结论，已更正（见 docs/103）**；第 106 轮补齐 SVG 图形原语（rect/circle/polygon/use/defs/clipPath/渐变/stop，见 docs/104），仍不支持 SVG 文本、滤镜原语与 CSS transform
- 镜像路线边界：同域多页按页面 `<a href>` 做 BFS（Web 默认 6 页 / 800 资源，可用 `KAGE_ARCHIVE_MAX_PAGES` / `KAGE_ARCHIVE_ASSET_LIMIT` 调整；CLI 默认 1 页，`--pages N` 开启），第 121 轮加 `--include/--exclude`（匹配 pathname）、`--depth`（入口链接 depth=1）与同源 sitemap 候选（`--no-sitemap` 关闭；最多 5 个 sitemap/一层 index），默认仍按 `origin+pathname` 去重忽略 query，可用 `--keep-query` 按 `origin+pathname+search` 区分 query 变体；第 130 轮起 `--keep-query` 会把参数按名排序规范化（同名保持原顺序，不再因顺序不同重复归档），并可用 `--ignore-query-params <names>`（`ArchiveOptions.ignoreQueryParams`，精确名或末尾 `*` 通配，单条 ≤100 字符、最多 50 条）忽略 `utm_*`/`spm` 等跟踪参数，`crawl.ignoredQueryParams` 记录忽略模式；第 131 轮起 `--ignore-query-params` 必须与 `--keep-query` 同用（否则直接报错，不再静默无效），且 CLI archive 的参数错误会在网络预检前快速失败、库层非法参数不会创建任务目录；第 132 轮起 sitemap 候选也与页面 BFS 共用同一页面身份键（`keepQuery` 下乱序/带忽略参数的查询候选在发现阶段即合并，默认行为不变）；第 133 轮整站总字节预算 `--max-archive-bytes <size>`（`ArchiveOptions.maxArchiveBytes`）在 `--max-bytes` 资源预算之外进一步限制 `shots/ + content/ + site/` 总写盘大小：入口页 HTML/内容快照强制保留，截图/子页/资源按剩余预算写入，不足则跳过并告警（meta 记 `byteBudget`；`--max-archive-bytes` 与 `--max-bytes` 同时设置取更严格者）；未归档 query 链接不会误指到已归档页；不做无限全站爬取；第 122/123 轮 `kage compare` 只读已完成归档，旧归档缺内容快照时文字相似度显示“不可比”，资源按完整 URL 比对（随机埋点 query URL 默认表现为增删噪声，可用 `--ignore-asset <regex>` 过滤并计入 `assetsIgnored`）；共同页两侧都有主视口截图时做逐页视觉对比（`pages[].visual`/`pagesVisualChanged`），两侧同一 width 都有 `extraShots` 时逐个额外视口视觉对比（`pages[].extraVisuals`，任一视口不达标即 `visualChanged`）；HTML 哈希变化时给首个差异片段摘要 `pages[].htmlChange`（非完整 diff，仅首个窗口/长度，≤260 字符/侧并 `…` 折叠）；第 126/127 轮 Web 工作台在最近任务下方提供「对比两次镜像」面板（仅列已完成 S4 镜像任务，至少 2 个时显示；API `GET /api/compare?a=&b=` 缺参 400/未知 404/缺归档 409/对比错误 422；可选 `ignore` 参数最多 20 条、单条 ≤500 字符、非法正则 400，面板用单个输入框发一条正则，需多条时用 `|` 组合并记忆在 localStorage）——面板暂不支持完整 HTML diff；第 124 轮资源总字节预算 `--max-bytes`（也支持 `ArchiveOptions.maxTotalBytes` / Web `KAGE_ARCHIVE_MAX_BYTES`）统计 CSS+资源实际写盘字节，超出记 `skipped`/`超过总字节预算` 并按资源门禁判不完整（预算紧张时并发 worker 谁先完成谁占额度，保留集合可能非确定；当前仍先读完响应再决定是否写盘）；Web 任务默认串行排队（`KAGE_WEB_MAX_CONCURRENCY` 1~8 可调），支持 `POST /api/jobs/:id/cancel` 取消排队/运行中任务（协作取消，最迟在当前步骤结束后的检查点停止）；反爬/挑战页（Cloudflare/百度安全验证/Akamai/PerimeterX/DataDome 等）在预检阶段识别并明确报 `challenge`，不绕过；依赖原站远程接口/登录的功能本地不可用；**默认冻结脚本**（不执行脚本、不下载脚本资源，需要交互用 `--keep-scripts`，可能重复注入）；仍建议通过 HTTP 访问（相对路径/字体 CORS 在 `file://` 下不稳定）；第 108 轮起镜像画面校验逐页比对所有带原站截图的归档页（`pages[]`、子页 render/diff；旧任务无子页截图仍只校验入口页），第 120 轮起额外默认校验 375 移动视口、文字内容相似度（原站 content/page-N.json 快照 vs 镜像，默认阈值 95）与离线远程依赖（`remoteDeps` 必须 0）；只采集 **open** Shadow DOM（closed shadowRoot 浏览器不暴露，无法采集）；像素阈值默认 90（动态时间/轮播可能小幅抖动），埋点/xhr/fetch 不纳入资源门禁

> **完整限制清单见 [docs/22-已知限制清单.md](docs/22-已知限制清单.md)** ——
> 遇到问题先查它，那里按「用户最容易踩坑的顺序」排好了。

---

完整的产品设计（规划中的形态）如下。输入一个网址（或仓库、截图），系统会：

1. **采集**——用无头浏览器把页面在 4 种视口、亮/暗模式下完整录下来（DOM + computedStyle + 伪元素 + 资源 + 交互状态）；
2. **蒸馏**——抽取四层与框架无关的资产：设计令牌（感官）、组件树（骨架）、内容素材（血肉）、交互状态机（魂魄）；
3. **结印**——从统一的 `Kage IR` 生成多份分身：H5 / React / Vue3 / 微信小程序 / 设计稿 / 提示词包；
4. **验收**——同视口像素比对 + 结构比对，出还原度评分卡，差异自动修正最多 3 轮；
5. **增量**——本体改版后只重算变了的页面和组件。

## 文档

| 文档 | 说明 | 状态 |
| --- | --- | --- |
| **[docs/README.md](docs/README.md)** | **📖 文档索引 + 按角色的阅读路径**（142 篇怎么读）| v1 |
| [README.en.md](README.en.md) | English README + [English docs hub](docs/en/README.md)（hub + 13 篇英文维护文档：quickstart/usage/cli-reference/web-workbench/artifacts/verification/troubleshooting/limitations/security/development/architecture/real-site-test/release-history；与中文主文档同步维护）| v1 |
| **[docs/22-已知限制清单.md](docs/22-已知限制清单.md)** | **⚠️ 能力边界**：能做什么/不能做什么、评分怎么读、排障入口 | v1 |
| **[CHANGELOG.md](CHANGELOG.md)** | 提交 ↔ 文档轮次对照 + **口径变更记录**（旧值→新值+依据）| v1 |
| [docs/01-产品与技术规划.md](docs/01-产品与技术规划.md) | 定位、场景、功能、交互、架构、IR、路线图、风险、待决策项 | v0.1 待评审 |
| [docs/02-参考拆解-仿站小工具V11.1.md](docs/02-参考拆解-仿站小工具V11.1.md) | 参考产品的实物勘验、5 个可吸收设计、4 个必须绕开的坑、结构层逆向笔记 | v1 |
| [docs/03-交互规范-从仿站小工具学什么.md](docs/03-交互规范-从仿站小工具学什么.md) | 交互基因 7 条、坏交互 5 条、界面状态机、控件细则、错误文案规范 | v1 |
| [docs/04-MVP规划.md](docs/04-MVP规划.md) | 15 天单页闭环：范围裁剪、最小架构、排期、验收线、止损 Gate | v1 |
| [docs/05-技术选型.md](docs/05-技术选型.md) | **v2：Node 24 + TS + Fastify + React 19**（含 v1 Java 方案的决策记录） | v2 |
| [docs/06-架构形态-Web还是桌面.md](docs/06-架构形态-Web还是桌面.md) | Web vs Electron 四种形态、采集契约、决策树（v2 备注：桌面成本降至 12~15 天） | v1 |
| [docs/07-D1-采集落地记录.md](docs/07-D1-采集落地记录.md) | 采集器实测数据（4 个真实站点）、踩到的 5 个坑与修法、已知限制 | v1 |
| [docs/08-D3-直译与评分.md](docs/08-D3-直译与评分.md) | 直译 HTML/CSS、命名规则、还原度口径 | v1 |
| [docs/09-D6-端到端测试记录.md](docs/09-D6-端到端测试记录.md) | 三个真 bug（伪元素素材/css 相对路径/无重试）与产物健康检查 | v1 |
| [docs/10-D7-端到端测试体系.md](docs/10-D7-端到端测试体系.md) | 端到端测试体系建立（当时 33 单测，**现 1293**）+ 6 站 E2E + 移动端 | v1 |
| [docs/11-D8-对齐记录与剪枝.md](docs/11-D8-对齐记录与剪枝.md) | 文档与代码逐条对齐，修 4 个缺陷（2 个静默型），DOM 剪枝降 74.6% 节点零像素代价 | v1 |
| [docs/12-D9-多轮CodeReview.md](docs/12-D9-多轮CodeReview.md) | 三轮 review，修 5 个缺陷（含 2 个「假绿」判据缺陷），单测 56→77（**当时**）| v1 |
| [docs/13-D4-布局推断.md](docs/13-D4-布局推断.md) | D4 布局推断：判据 R1~R12、收益归因（flex 净贡献≈0）、验收指标 | v1 |
| [docs/14-D2-令牌提取.md](docs/14-D2-令牌提取.md) | D2 令牌提取：OKLCH 颜色聚类、间距栅格判据、字阶规范化 | v1 |
| [docs/15-D10-移动端回归集.md](docs/15-D10-移动端回归集.md) | 移动端并入 e2e 回归、双表基线、宽度口径修复 | v1 |
| [docs/16-CodeReview与分期整改.md](docs/16-CodeReview与分期整改.md) | Code Review 体检 + R1~R4 分期整改（转义/协议白名单/静默吞错/pipeline/令牌接入） | v1 |
| [docs/17-D5-评分升级.md](docs/17-D5-评分升级.md) | D5 分区域评分、结构相似度（几何口径）、report.json | v1 |
| [docs/18-iframe采集与不可还原区剔除.md](docs/18-iframe采集与不可还原区剔除.md) | iframe src 采集、不可还原区从评分剔除（修 2 处错误归因） | v1 |
| [docs/19-内容保真度审计.md](docs/19-内容保真度审计.md) | 保真度审计：交互全丢/SVG 不可逆丢失等 5 个像素分掩盖的缺陷 | v1 |
| [docs/20-D6-模板与可读类名.md](docs/20-D6-模板与可读类名.md) | D6 五类模板识别 + 可读类名 + 判定注释（像素零变化） | v1 |
| [docs/21-D10-D12-Web工作台.md](docs/21-D10-D12-Web工作台.md) | D10~D12 Web 工作台 5 屏 + SSE 断线续传 + 失败两出路 + zip 下载 | v1 |
| [docs/23-MVP收尾与M1.5规划.md](docs/23-MVP收尾与M1.5规划.md) | **已归档**：R18~R24 全部落地（混排文字 60%→97%），仅供追溯当时的 Gate 设计 | v2 归档 |
| [docs/24-R19-IR0.2与行盒采集.md](docs/24-R19-IR0.2与行盒采集.md) | R19：IR 0.2 flow 字段 + 采集端行盒，GA 闸门通过（49 容器 100%）| v1 |
| [docs/25-R20-flow渲染与GB闸门.md](docs/25-R20-flow渲染与GB闸门.md) | R20：flow 渲染路径，GB 通过（文字 60.7%→89.2%、差异像素 −49%）| v1 |
| [docs/26-扒源码路线.md](docs/26-扒源码路线.md) | `kage archive`：扒渲染后源码 + 资源 + 路径重写（文字 100%）| v1 |
| [docs/27-扒源码v2-保结构与交互.md](docs/27-扒源码v2-保结构与交互.md) | 扒源码 v2：保目录结构 + 网络监听 + `kage serve`，JS 从全废到 0 缺失 | v1 |
| [docs/28-内化差距报告.md](docs/28-内化差距报告.md) | `kage diff`：基准 vs 重建六维量化（文字缺 543 / SVG 碎化 3.8 倍）| v1 |
| [docs/29-补代码块文字.md](docs/29-补代码块文字.md) | R21：代码块进 flow，文字 89%→97%，完成度 90.7%→95.8% | v1 |
| [docs/30-SVG碎化是误报.md](docs/30-SVG碎化是误报.md) | R22：「SVG 碎化 3.8 倍」实为①隐藏菜单泄漏②报告口径 bug | v1 |
| [docs/31-flow翻默认.md](docs/31-flow翻默认.md) | R23：flow 判据收敛（7 条）→ 全 6 站零降分 → flow 默认改 true | v1 |
| [docs/32-差距口径清理.md](docs/32-差距口径清理.md) | R24：path「缺18」是假象（真可见 25:25）→ 完成度 96% | v1 |
| [docs/33-判据普适性验证.md](docs/33-判据普适性验证.md) | R25：7 个新类型站点验证，抓出 `\s` 模板串转义 bug（gov −7.8 分）| v1 |
| [docs/34-转义审计与默认值兜底.md](docs/34-转义审计与默认值兜底.md) | R26：全项目转义审计 2 处 + 库层 flow 默认值兜底（fidelity 61%→90%）| v1 |
| [docs/35-health体检与apple探路.md](docs/35-health体检与apple探路.md) | R27：`kage health` 全站体检（平均保真 96.8%）；apple 探路失败如实回退 | v1 |
| [docs/36-CodeReview-R28.md](docs/36-CodeReview-R28.md) | R28：本会话 9 提交全审，修 6 类问题 | v1 |
| [docs/37-第26轮文档提升.md](docs/37-第26轮文档提升.md) | 第26轮文档提升：修 docs/README 16513 行污染 + 4 处过时 + 校验器加 2 项 | v1 |
| [docs/38-判据稳健性二次验证.md](docs/38-判据稳健性二次验证.md) | 第27轮：再验 6 新站，flow 最大降幅 −0.3、平均保真 98.5%（累计 18 站）| v1 |
| [docs/39-清理死代码与固化严格检查.md](docs/39-清理死代码与固化严格检查.md) | 第28轮：清 8 处死代码 + 固化 noUnusedLocals/Parameters 进 tsconfig | v1 |
| [docs/40-CLI坏输入健壮性.md](docs/40-CLI坏输入健壮性.md) | 第29轮：CLI 坏输入健壮性，`resolveJobDir` 一处修复全局受益 | v1 |
| [docs/41-e2e基线与容差.md](docs/41-e2e基线与容差.md) | 第30轮：e2e 基线更中位 + 容差收紧（1.5/4.0）+ 退化判 FAIL | v1 |
| [docs/42-素材失败分类与重试.md](docs/42-素材失败分类与重试.md) | 第31轮：素材失败分外部/我方，瞬时失败重试 1 次，我方失败纳入门禁 | v1 |
| [docs/43-归档路径安全与写盘容错.md](docs/43-归档路径安全与写盘容错.md) | 第32轮：URL→路径清洗 + 撞名去重 + 单素材写盘失败不中断 | v1 |
| [docs/44-Web工作台HTTP层加固.md](docs/44-Web工作台HTTP层加固.md) | 第34轮：Web HTTP 层 12 条测试；修坏编码 500 / 跨任务读文件 / 坏 JSON 500 | v1 |
| [docs/45-构建产物路径安全.md](docs/45-构建产物路径安全.md) | 第35轮：构建产物路径清洗 + 越界守卫（`--name ../../x` 不再写出 out/）| v1 |
| [docs/46-转义守卫自动发现.md](docs/46-转义守卫自动发现.md) | 第36轮：转义守卫自动发现注入脚本 + 防空转断言（补出 health.ts 盲区）| v1 |
| [docs/47-serve产物选择.md](docs/47-serve产物选择.md) | 第37轮：`kage serve` 支持构建产物（入口读 manifest），不再要求 archive.meta.json | v1 |
| [docs/48-产物head元信息.md](docs/48-产物head元信息.md) | 第38轮：产物 `lang` 照搬源站 + viewport 按采集宽度（e2e 零回归）| v1 |
| [docs/49-全仓审计-R39.md](docs/49-全仓审计-R39.md) | 第39轮全仓审计：4 个实质缺陷（快照污染/读取越界/测量口径/请求体上限）| v1 |
| [docs/50-工作台前端交互与安全.md](docs/50-工作台前端交互与安全.md) | 第41轮：失败按钮真正重跑 + 前端文本安全渲染 + 终态关 SSE（5 条 UI 测试）| v1 |
| [docs/51-SSE断线续传口径.md](docs/51-SSE断线续传口径.md) | 第42轮：修 `Last-Event-ID` 重复推快照（已最新客户端不再收重复事件）| v1 |
| [docs/52-批次1-capture-code-review.md](docs/52-批次1-capture-code-review.md) | 批次1/5：capture 审查；MIME 收敛到单一来源（Web 预览字体/图片/视频失效）| v1 |
| [docs/53-批次2-codegen-code-review.md](docs/53-批次2-codegen-code-review.md) | 批次2/5：codegen 审查；产物 URL 协议白名单（`javascript:`/`data:text/html` 拦截）| v1 |
| [docs/54-批次3-verify-code-review.md](docs/54-批次3-verify-code-review.md) | 批次3/5：verify 审查；修移动端降级桌面 FAIL（假绿）+ refs 查询串假红 | v1 |
| [docs/55-批次4-util-ir-code-review.md](docs/55-批次4-util-ir-code-review.md) | 批次4/5：util+ir 审查；修 `iterCssUrls` 并发串扰 + `parent` 环检测 | v1 |
| [docs/56-批次5-web-scripts-code-review.md](docs/56-批次5-web-scripts-code-review.md) | 批次5/5：web+scripts 审查；修 `/api/jobs` 泄漏 `jobDir`；五批共修 6 个缺陷 | v1 |
| [docs/57-批次6-distill-pipeline-code-review.md](docs/57-批次6-distill-pipeline-code-review.md) | 批次6/7：distill+pipeline 审查；修圆角/阴影令牌重名 + 编排层字段缺口 | v1 |
| [docs/58-批次7-cli-script-code-review.md](docs/58-批次7-cli-script-code-review.md) | 批次7/7：cli+script 审查；修有值开关吞参数；七批共 8 个缺陷 | v1 |
| [docs/59-UI组件库选型调研.md](docs/59-UI组件库选型调研.md) | 第50轮调研：Ant Design / HeroUI 概念、事实卡片、本项目匹配分析与决策路线 | v1 |
| [docs/60-website-rebuild资产评估.md](docs/60-website-rebuild资产评估.md) | 第51轮：website-rebuild.zip 评估；门的失效模式对照、4 项吸收建议 | v1 |
| [docs/61-保真度口径边界.md](docs/61-保真度口径边界.md) | 第51轮：保真度口径登记——分数覆盖与三类盲区（动画/交互/不可还原）| v1 |
| [docs/62-吸收绿灯新鲜度与可做性预判.md](docs/62-吸收绿灯新鲜度与可做性预判.md) | 第52轮：绿灯新鲜度筛选 + 采集后可做性预判（18 条测试，4 组变异）| v1 |
| [docs/63-滚动驱动内容丢失修复.md](docs/63-滚动驱动内容丢失修复.md) | 第53轮：修滚动容器识别（内层 overflow 站懒加载全丢）；否掉反节流旗标与 quirks 误判 | v1 |
| [docs/64-滚动实现重复导致archive同源缺陷.md](docs/64-滚动实现重复导致archive同源缺陷.md) | 第54轮：同一 bug 在 archive 复现；收敛 util/scroll.ts + 防重复结构断言 | v1 |
| [docs/65-引用重写必须报总数.md](docs/65-引用重写必须报总数.md) | 第55轮：引用重写报「共扫多少」+ 单列下载失败；分项之和必须等于总数 | v1 |
| [docs/66-导航链接死链修复.md](docs/66-导航链接死链修复.md) | 第56轮：修 `<a href>` 全死链（149/154）；同源未归档指回原站并如实统计 | v1 |
| [docs/67-归档产物健康检查与MIME修复.md](docs/67-归档产物健康检查与MIME修复.md) | 第57轮：`check-output` 覆盖 `site/`；修 MIME 扩展名丢失 + 空 src 假破图 | v1 |
| [docs/68-错误页判定共享化.md](docs/68-错误页判定共享化.md) | 第58轮：archive 404 页不告警；错误页判定收敛 `util/page-status.ts` + 防漂移断言 | v1 |
| [docs/69-任务表上限与磁盘回退.md](docs/69-任务表上限与磁盘回退.md) | 第59轮：任务表 LRU + 重启后磁盘回退（产物不再 404）| v1 |
| [docs/70-kage-plan改造蓝图.md](docs/70-kage-plan改造蓝图.md) | 第60轮：`kage plan` 生成改造蓝图（骨架/组件/令牌/局限），纯本地 | v1 |
| [docs/71-浏览器启动参数收敛.md](docs/71-浏览器启动参数收敛.md) | 第61轮：启动参数收敛（第 4 处同类）；反节流旗标结论写成断言 | v1 |
| [docs/72-serve子目录入口302.md](docs/72-serve子目录入口302.md) | 第62轮：修 serve 子目录入口（打印的 URL 打开是 404）；更正 R57 误判 | v1 |
| [docs/73-diff入口硬编码修复.md](docs/73-diff入口硬编码修复.md) | 第63轮：修 `kage diff` 入口硬编码（非根路由站必然失败）| v1 |
| [docs/74-Web主链路端到端测试.md](docs/74-Web主链路端到端测试.md) | 第64轮：Web 主链路真实端到端测试；修跳过伪装 + 2 个空转断言 | v1 |
| [docs/75-未知旗标必须FATAL.md](docs/75-未知旗标必须FATAL.md) | 第65轮：补读 skill 全包；修未知旗标静默忽略（§2.1.3 同型事故）| v1 |
| [docs/76-零外联门.md](docs/76-零外联门.md) | 第66轮：建零外联门 verify-offline（覆盖 §1.6 四类漏判）| v1 |
| [docs/77-确定性自检默认开.md](docs/77-确定性自检默认开.md) | 第67轮：确定性自检默认开 + 打印结论（此前主路径从未开）| v1 |
| [docs/78-双抓一致性.md](docs/78-双抓一致性.md) | 第68轮：双抓一致性（判 D 类：A/B 分桶/个性化注水）| v1 |
| [docs/79-自比带宽.md](docs/79-自比带宽.md) | 第69轮：自比带宽实测（真带宽 0.002%；首次 36% 是仪器缺陷）| v1 |
| [docs/80-采集前预检.md](docs/80-采集前预检.md) | 第70轮：采集前预检（404 从 20s→2.6s；零误拦）| v1 |
| [docs/81-非空帧前置条件.md](docs/81-非空帧前置条件.md) | 第71轮：非空帧前置条件（白屏产物曾拿 98.7 分）| v1 |
| [docs/82-状态化settle.md](docs/82-状态化settle.md) | 第72轮：状态化 settle（墙钟地板+签名稳定+偏差登记）| v1 |
| [docs/83-settle收敛与假归因纠正.md](docs/83-settle收敛与假归因纠正.md) | 第73轮：settle 收敛 + 纠正两次假归因（回退无效代码）| v1 |
| [docs/84-自比带宽接入门限.md](docs/84-自比带宽接入门限.md) | 第74轮：带宽接门限 + 状态化基线 + GPU 光栅化确定性修复 | v1 |
| [docs/85-第75轮文档对齐.md](docs/85-第75轮文档对齐.md) | 第75轮：文档与实况对齐（索引 28 行重复 / 两张基线表合一 / 未销账清单重写 / 校验器加第 10 项）| v1 |
| [docs/86-第76轮模拟试用.md](docs/86-第76轮模拟试用.md) | 第76轮：模拟试用替代真人（2 个 P0 + 8 个 P1，全部带证据；D13 只部分销账）| v1 |
| [docs/87-字体与伪元素与行内混排.md](docs/87-字体与伪元素与行内混排.md) | 第77轮：上一轮留的四条视觉 P1 → 三处系统缺陷（字体 404 / 伪元素定位 / flow 通道 5）；IR 0.3 | v1 |
| [docs/88-轮播跨帧与冻结.md](docs/88-轮播跨帧与冻结.md) | 第79轮：people 移动端 96.1/92.9/93.1 抖动的根因是截图与 DOM 跨轮播帧；冻结 JS 轮播后极差 0.0（基线未动）| v1 |
| [docs/89-裁剪父节点与嵌套判定.md](docs/89-裁剪父节点与嵌套判定.md) | 第80轮：首屏 234,345px 差异的根因是裁剪父节点的越界子节点被拍平；六站零退化，people 首屏 80.3→96.2 | v1 |
| [docs/90-z-index遮挡与行内盒高度.md](docs/90-z-index遮挡与行内盒高度.md) | 第81轮：跑马灯文字整行消失的两个独立原因——父 z-index 盖住拍平子节点、行内盒高度装不下 line-height；四站提升 | v1 |
| [docs/91-单行标题舍入与换行.md](docs/91-单行标题舍入与换行.md) | 第82轮：0.0375px舍入损失让末字换行；单行宽度预算与反向盒高修正，people首屏97.4→99.3 | v1 |
| [docs/92-进流行内盒保持捕获几何.md](docs/92-进流行内盒保持捕获几何.md) | 第83轮：R81 盒高修正误用于 flex 进流链接；保留捕获盒高，people 98.4→98.5，六站无退化 | v1 |
| [docs/93-R84固定试用与冻结复测.md](docs/93-R84固定试用与冻结复测.md) | 第84轮：固定授权样例、任务卡、六站冻结复测与显式环回试用模式；自用走查完成，真人验收待执行 | v1 |
| [docs/94-R85静态产物浏览器验收.md](docs/94-R85静态产物浏览器验收.md) | 第85轮：吸收多视口浏览器验收思想，补页内锚点、字体稳定与横向溢出诊断；克隆忠实度优先 | v1 |
| [docs/95-R86重启恢复已完成任务.md](docs/95-R86重启恢复已完成任务.md) | 第86轮：启动从完整磁盘产物恢复最近任务；重启后可查看、预览和下载，不伪造未知指标 | v1 |
| [docs/96-第87轮文档与实况对齐.md](docs/96-第87轮文档与实况对齐.md) | 第87轮：文档与实况对账——目录补全 25 个源文件、清掉 3 处停在旧轮的结论、校验器加第 12 项 | v1 |
| [docs/97-第88轮工作台视觉重做.md](docs/97-第88轮工作台视觉重做.md) | 第88轮：工作台视觉重做——深色仪器台 + 铸造台/扫描台/灯箱擦除；只改 public 三件套 | v1 |
| [docs/98-第91轮折叠组件与静态检查.md](docs/98-第91轮折叠组件与静态检查.md) | 第91轮：折叠触发器只认显式 aria-controls；评分页静态检查只下能判定结论，不作为交互可用证据 | v1 |
| [docs/99-第101轮文档与实况对齐.md](docs/99-第101轮文档与实况对齐.md) | 第101轮：文档与实况对齐——折叠面板能力回写当前口径、修失效行号锚点与旧页脚、校验器补轮次逐轮对应 | v1 |
| [docs/100-第102轮镜像主路线与内容完整性门禁.md](docs/100-第102轮镜像主路线与内容完整性门禁.md) | 第102轮：Web 默认改走镜像影分身（archive），重建退为可编辑备选；新增内容完整性硬门（第一版伪元素/遮挡文字/空壳 SVG 口径已由 docs/102 校准为 version 2） | v1 |
| [docs/101-第103轮同域多页镜像抓取.md](docs/101-第103轮同域多页镜像抓取.md) | 第103轮：镜像模式支持同域多页 BFS，已抓页面互链本地化；CLI `--pages`、Web 默认 6 页 / 800 资源；修复 CSS 重复下载与未入 assetMap 两个旧问题 | v1 |
| [docs/102-第104轮内容完整性门禁校准.md](docs/102-第104轮内容完整性门禁校准.md) | 第104轮：门禁升 version 2——遮挡感知的可见文字、data-pseudo 落地节点计入伪元素、SVG 空壳检测；旧产物复测结论已由 docs/103 更正 | v1 |
| [docs/103-第105轮子目录入口校验与旧产物误归因更正.md](docs/103-第105轮子目录入口校验与旧产物误归因更正.md) | 第105轮：用当前代码重跑基线，更正旧 `out/` 误归因；修复子目录路由入口传 basename 给 checkRefs 导致资源缺失假红 | v1 |
| [docs/104-第106轮SVG图形原语与定义元素还原.md](docs/104-第106轮SVG图形原语与定义元素还原.md) | 第106轮：采集并直译 rect/circle/polygon/use/defs/clipPath/渐变/stop 真标签（含白名单属性校验与剪枝保留）；顺带修子目录路由 .prev 备份 ENOENT | v1 |
| [docs/105-第107轮镜像资源补全与画面校验.md](docs/105-第107轮镜像资源补全与画面校验.md) | 第107轮：补采懒加载/内联 style/SVG image/Performance 资源；递归 @import；verifyMirror 原站截图 vs 本地 HTTP 镜像像素比对并接入 CLI/Web 门禁；排除埋点假红 | v1 |
| [docs/106-第108轮镜像多页逐页画面校验.md](docs/106-第108轮镜像多页逐页画面校验.md) | 第108轮：每页保存原站截图，verifyMirror 逐页比对并输出 pages[]/子页 render+diff；CLI/Web 显示画面校验页 x/x | v1 |
| [docs/107-第109轮镜像产物契约与架构边界收敛.md](docs/107-第109轮镜像产物契约与架构边界收敛.md) | 第109轮架构收敛：镜像产物类型/门禁摘要/读写恢复校验归 core `artifacts` 层，Web server 不再手写解析；补契约与架构守卫测试 | v1 |
| [docs/108-第110轮归档资源图下载模块抽取.md](docs/108-第110轮归档资源图下载模块抽取.md) | 第110轮架构收敛：资源图下载（CSS @import / JS import 递归闭包、并发 worker、冻结脚本/上限/写盘容错）从 archive.ts 抽到 archive-resources.ts；archive.ts 1071→812 行 | v1 |
| [docs/109-第111轮页面冻结快照原语统一.md](docs/109-第111轮页面冻结快照原语统一.md) | 第111轮架构收敛：注入 NO_ANIM_CSS / 图片 decode / 两帧 rAF 统一到 page-snapshot.ts；归档截图、镜像校验、重建校验共用，镜像校验补齐两帧绘制等待 | v1 |
| [docs/110-第112轮Web任务运行器抽取.md](docs/110-第112轮Web任务运行器抽取.md) | 第112轮架构收敛：Web 任务运行器 runPipeline/artifactRel/readFidelity 抽到 job-runner.ts，配置由 JobRunnerConfig 注入；server.ts 837→646 行，兼容导出不变 | v1 |
| [docs/111-第113轮WebHTTP原语抽取.md](docs/111-第113轮WebHTTP原语抽取.md) | 第113轮架构收敛：HTTP I/O 原语（JSON 响应/请求体上限/路径越界/URL 解码/静态文件）抽到 http-io.ts；server.ts 646→575 行，安全边界可独立测试 | v1 |
| [docs/112-第114轮Web路由处理抽取.md](docs/112-第114轮Web路由处理抽取.md) | 第114轮架构收敛：路由处理 handle 抽到 http-routes.ts（HttpRouteDeps 注入任务表/emit/snapshot/运行器启动）；Job 类型归 job-runner；server.ts 575→406 行 | v1 |
| [docs/113-第115轮core公共入口与Web消费边界.md](docs/113-第115轮core公共入口与Web消费边界.md) | 第115轮架构收敛：core index 补齐 archive/verifyMirror/artifacts/preflight/url/path/mime 公共导出；Web src 全部改从 `@kage/core` 导入，禁止深层跨包引用，补公共入口契约测试 | v1 |
| [docs/114-第116轮真实站点落地实测与百度修复.md](docs/114-第116轮真实站点落地实测与百度修复.md) | 第116轮真实落地：裸域名 `www.baidu.com` 自动补 `https://` 可直接归档；跳过 2xx 空响应统计像素（Content-Length:0/204）防资源门禁假红；百度实测 142 资源 0 失败、564 引用全本地化、镜像画面 100% | v1 |
| [docs/115-第117轮使用指南-从URL到落地镜像.md](docs/115-第117轮使用指南-从URL到落地镜像.md) | 第117轮文档提升：使用指南（30 秒上手、CLI/Web、参数、产物目录、门禁读法、FAQ、边界） | v1 |
| [docs/116-第117轮架构总览与模块地图.md](docs/116-第117轮架构总览与模块地图.md) | 第117轮文档提升：架构总览（模块地图、镜像数据流、Web 请求流、契约归属、测试地图、扩展规则、架构后续） | v1 |
| [docs/117-第119轮文档提升二-双语文档门禁与英文补全.md](docs/117-第119轮文档提升二-双语文档门禁与英文补全.md) | 第119轮文档提升二：check-docs 15→18 项（英文内链、语言切换互链、docs/en 无孤儿）；补 docs/en/real-site-test.md 与 docs/114 英文切换 | v1 |
| [docs/118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md](docs/118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md) | 第120轮：镜像文字内容相似度门（默认 95）、离线依赖审计（remoteDeps）、默认 1440/375 多视口校验、open Shadow DOM/adoptedStyleSheets 声明式采集 | v1 |
| [docs/119-第121轮多页发现增强-任务队列取消-挑战页识别.md](docs/119-第121轮多页发现增强-任务队列取消-挑战页识别.md) | 第121轮：sitemap/include-exclude/maxDepth 多页发现、Web 任务队列/并发上限/取消（AbortSignal）、反爬挑战页预检识别 | v1 |
| [docs/120-第122轮两次归档差异对比与查询参数多页.md](docs/120-第122轮两次归档差异对比与查询参数多页.md) | 第122轮：`kage compare` 两次归档差异对比（页面/文字/资源/入口画面改版监控，`--json`）与 `--keep-query` 查询参数多页策略 | v1 |
| [docs/121-第123轮归档对比增强-逐页截图视觉与资源忽略规则.md](docs/121-第123轮归档对比增强-逐页截图视觉与资源忽略规则.md) | 第123轮：`kage compare` 逐页截图视觉对比（`pages[].visual`/`pagesVisualChanged`）与 `--ignore-asset` 资源忽略规则（抑制埋点噪声，`assetsIgnored`） | v1 |
| [docs/122-第124轮归档资源总字节预算-max-bytes.md](docs/122-第124轮归档资源总字节预算-max-bytes.md) | 第124轮：`--max-bytes` / `maxTotalBytes` / `KAGE_ARCHIVE_MAX_BYTES` 资源总字节预算（CSS+资源写盘上限，超出 `skipped`/`超过总字节预算`，`totalBytes` 汇报） | v1 |
| [docs/123-第125轮归档对比增强二-额外视口视觉与HTML差异摘要.md](docs/123-第125轮归档对比增强二-额外视口视觉与HTML差异摘要.md) | 第125轮：`kage compare` 共同页 `extraShots` 额外视口逐个视觉对比（`extraVisuals`）与 `htmlChange` 首个差异片段摘要（`htmlChangePreview`） | v1 |
| [docs/124-第126轮Web任务对比-API与工作台对比面板.md](docs/124-第126轮Web任务对比-API与工作台对比面板.md) | 第126轮：Web API `GET /api/compare?a=&b=` 与工作台首屏「对比两次镜像」面板（仅已完成 S4 镜像任务，摘要/页面/额外视口/HTML 片段/资源变化） | v1 |
| [docs/125-第127轮Web配置集中化与对比忽略规则.md](docs/125-第127轮Web配置集中化与对比忽略规则.md) | 第127轮：Web 环境变量解析集中 `web/config.ts`（parseWebConfig/envInt/runnerConfigFor，默认口径与非法回落）与 `/api/compare` + 面板的 `ignore` 资源忽略规则（≤20 条/单条 ≤500 字符/非法 400/localStorage 记忆） | v1 |
| [docs/126-第128轮前端拆分-对比面板独立compare.js.md](docs/126-第128轮前端拆分-对比面板独立compare.js.md) | 第128轮：对比面板从 `app.js` 拆出为 `public/compare.js`（`window.KageCompare={render,init}`，app.js 945→788 行，index 先 compare.js 后 app.js，VM 假 DOM 测试） | v1 |
| [docs/127-第129轮英文文档体系提升.md](docs/127-第129轮英文文档体系提升.md) | 第129轮（文档轮）：英文文档从 5 篇扩到 14 篇（新增 quickstart/cli-reference/web-workbench/artifacts/verification/security/development/troubleshooting/release-history，重写 README 中心并校正 usage/architecture/limitations/real-site-test 过期内容） | v1 |
| [docs/128-第130轮查询参数规范化与忽略规则.md](docs/128-第130轮查询参数规范化与忽略规则.md) | 第130轮：keepQuery 查询参数按名排序规范化 + `--ignore-query-params` 精确名/末尾 `*` 通配忽略规则 + `crawl.ignoredQueryParams`；修复 HTML 属性 `&amp;` 导致多参数链接/资源匹配失败 | v1 |
| [docs/129-第131轮代码评审修复.md](docs/129-第131轮代码评审修复.md) | 第131轮：代码评审修复——删除死类型 `NormalizeQueryOptions`、`archive()` 参数校验先于建目录、`ignoreQueryParams` 必须配合 `keepQuery` 否则报错、CLI archive 本地参数校验提前到预检之前 | v1 |
| [docs/130-第132轮页面身份键与多页队列抽离-sitemap查询去重.md](docs/130-第132轮页面身份键与多页队列抽离-sitemap查询去重.md) | 第132轮：统一页面身份键 `pageIdentityKey`（公共入口）、多页 BFS 队列/去重/过滤/深度计数抽离 `capture/page-frontier.ts`、`discoverSitemapUrls` 支持 `keepQuery`/`ignoreQueryParams` 查询规范化去重 | v1 |
| [docs/131-第133轮整站归档总字节预算-max-archive-bytes.md](docs/131-第133轮整站归档总字节预算-max-archive-bytes.md) | 第133轮：整站归档总字节预算 `--max-archive-bytes` / `maxArchiveBytes` —— `util/bytes.ts` 预算追踪器、截图/HTML/内容快照/资源统一预算与 `byteBudget` 元数据摘要 | v1 |
| [docs/132-第134轮归档资源预算流式早停与Content-Length预判.md](docs/132-第134轮归档资源预算流式早停与Content-Length预判.md) | 第134轮：归档资源预算流式早停 —— `readResponseWithLimit` 按 `Content-Length` 预判与分块累计提前 `cancel`，接入资源队列/external CSS；修复超时 `AbortError` 被误当协作取消 | v1 |
| [docs/133-第135轮Web工作台展示归档预算摘要-byteBudget.md](docs/133-第135轮Web工作台展示归档预算摘要-byteBudget.md) | 第135轮：Web 工作台展示归档预算摘要 —— `ArchiveSummary.byteBudget` 透传、恢复读取 `parseArchiveByteBudget` 校验、结果屏「归档预算/预算跳过」卡片 | v1 |
| [docs/134-第136轮评审修复-预算预占对齐与Web整站预算配置.md](docs/134-第136轮评审修复-预算预占对齐与Web整站预算配置.md) | 第136轮：并行评审修复 —— 预占按实际写出 HTML（strip 后）计算、告警区分剩余额度/总预算、Web 新增 `KAGE_ARCHIVE_TOTAL_BYTES`、注释/换行/文档旧句清理 | v1 |
| [docs/135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md](docs/135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md) | 第137轮：任务级预算参数（`POST /api/jobs` 的 `maxArchiveBytes`/`maxTotalBytes` + 工作台「高级选项」）、CSS 抓取瞬时重试、favicon 4xx 不再判红 | v1 |
| [docs/136-第138轮并发在途读取预算账本.md](docs/136-第138轮并发在途读取预算账本.md) | 第138轮：并发在途读取预算账本（收尾 R134-4）—— `InFlightLedger` / `createInFlightLedger`、`readResponseWithLimit` 逐块 `tryAcquire`、并发 worker 共用账本、被拒立即归还 | v1 |
| [docs/137-第139轮Web任务级采集上限-maxPages与assetLimit.md](docs/137-第139轮Web任务级采集上限-maxPages与assetLimit.md) | 第139轮：Web 任务级采集上限 —— `POST /api/jobs` 的 `maxPages`（1~50）/ `assetLimit`（1~5000，先校验后建任务）、`resolveArchiveLimits`（任务级 > 服务端配置）、工作台「高级选项」新增两个输入 | v1 |
| [docs/138-第140轮前端按屏拆分-结果屏独立result.js.md](docs/138-第140轮前端按屏拆分-结果屏独立result.js.md) | 第140轮：前端按屏拆分 —— 结果屏/交付屏渲染从 `app.js`（848→539 行）整块拆到 `public/result.js`（342 行，`window.KageResult={render}`），`index.html` 按 `compare.js → result.js → app.js` 加载，仍原生 JS 无构建 | v1 |
| [docs/139-第141轮按资源类型独立配额-max-type-assets.md](docs/139-第141轮按资源类型独立配额-max-type-assets.md) | 第141轮：按资源类型独立配额 —— `ArchiveOptions.maxAssetsByType` / CLI `--max-type-assets image=20,font=4`；`util/resource-type.ts` 把资源归一到 6 类（image/font/style/script/media/other），worker 与 external CSS 各自计数，超出记 `skipped`/`超过类型配额（type）` 且不占总上限名额，门禁失败原因单独列「超过类型配额被跳过」 | v1 |
| [docs/140-第142轮Web任务级按类型资源配额-maxAssetsByType.md](docs/140-第142轮Web任务级按类型资源配额-maxAssetsByType.md) | 第142轮：Web 任务级按类型资源配额 —— POST /api/jobs 接受 maxAssetsByType（6 类资源各 1~5000 或省略，白名单校验先于建任务/启动，非法 400）；JobState.maxAssetsByType + resolveArchiveTypeQuotas 透传 runArchive；工作台高级选项加 6 个输入（quota-image…quota-other），结果屏镜像摘要回显「类型配额」 | v1 |
| [docs/141-第143轮重建路线采集接入AbortSignal.md](docs/141-第143轮重建路线采集接入AbortSignal.md) | 第143轮：重建路线采集接入 AbortSignal —— `CaptureRequest.signal` 经 `runCapture` 透传到 `capture()`（23 处关键边界 `throwIfAborted(signal)`，首次在建目录前），`downloadAssets` 用 `AbortSignal.any([timeout, opts.signal])` 中止在途 fetch（外部取消不重试不记 fail，本机单次超时仍重试一次记 fail），Web `job-runner` 重建分支传入共享 `signal`；新增 core 12 + web 1 条测试（真实浏览器双视口 + 真实服务取消集成） | v1 |
| [docs/142-第144轮CLI资源上限-max-assets.md](docs/142-第144轮CLI资源上限-max-assets.md) | 第144轮：CLI 新增 `archive --max-assets <n>`（1~5000 的整数，默认 400，与 Web 任务级 `assetLimit` 同区间）——`parseAssetLimit` 在 `preflight()` 之前校验（非法值/缺值立即失败、不触网不留目录）、透传 `ArchiveOptions.assetLimit`，超限资源照旧记 `skipped`/`超过资源上限` 并让镜像门禁判「副本不完整」 | v1 |
| [references/README.md](references/README.md) | 外部参考物清单与校验值（二进制本身不入库） | - |

## 快速开始

```bash
npm install

# 【推荐：镜像路线】扒公开网站样式与内容（裸域名可省略 https://）
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1
npm run kage -- serve <任务号> --port 8123    # 浏览器打开 http://127.0.0.1:8123/

# 工作台可填入示例地址，按「开始生成」后才会提交。评分只反映画面与结构。
# 在长截图中滚动，切换原站、分身和差异图可保留位置。下载解压后按交付页提示打开实际入口。
npm run web            # 打开 http://127.0.0.1:5173；默认拒绝环回与私网目标

# 【R84 固定试用】先启动两个项目自有样例，再用显式试用工作台采集
npm run trial:r84      # 简单页 http://127.0.0.1:5184/；长正文 http://127.0.0.1:5185/
npm run web:trial      # 仅额外放行环回地址；仍拒绝其他私网与元数据地址
npm run replay:mobile  # 重放六个 R83 冻结移动快照，检查分数/确定性/白屏

# 【命令行】一条龙：采集 → 直译 → 像素比对
npm run kage -- all https://cn.vuejs.org/

# 【命令行】分步
npm run kage -- capture https://cn.vuejs.org/
npm run kage -- build latest

# 【扒源码 → 内化】原样扒取拿完整基准（文字 100%），再量化重建差距
npm run kage -- archive https://cn.vuejs.org/      # 扒源码：完整副本（引用已本地化）
npm run kage -- serve latest --port 8080           # 本地托管（ES Module 必须走 HTTP）
npm run kage -- diff <基准job> <重建job>            # 内化差距：重建相对完整基准丢了什么
npm run kage -- compare <jobA> <jobB> [--json]      # 两次镜像归档差异对比（改版监控：页面/文字/资源/入口画面）
npm run kage -- archive https://x.com --pages 10 --keep-query   # 多页按 query 区分 list?page=1/2（参数按名排序）
npm run kage -- archive https://x.com --pages 10 --keep-query --ignore-query-params "utm_*,spm"  # 忽略跟踪参数
npm run kage -- health                              # 全站体检：原站 vs 产物内容保真度
npm run kage -- health --url https://x.com          # 单站体检

# 【校验】内容保真度审计（文字/SVG/图片/交互）
npm run fidelity
```

> 需要本机装了 Chrome（或 Edge）。首次跑若提示缺浏览器内核：
> `npx playwright install chromium`。

产物落在 `jobs/<时间戳>-<url哈希>/`：

```
out/index.html       直译产物（结构 + 引用）
out/css/style.css    样式（--css inline 则内联）
out/render.png       分身渲染截图
out/diff.png         与原站的差异热力图
assets/              已下载素材（hash 命名）
shots/1440.png       原站首屏整页截图
shots/375.png        移动端整页截图
capture.json         采集快照（IR 的唯一输入，可落盘、可重放）
```

常用参数：`--css file|inline`、`--css-dir css`、`--name aboutus.html`、`--channel chrome|msedge`、`--viewport 1440x900`、`--out <dir>`、`--layout flex|absolute`。

`--layout absolute` 是 A/B 对照臂（平铺产物），**不是回到 D3 的安全网**——剪枝判据已变，回不到旧产物。

镜像任务（`archive`，默认主路线）落在 `<out>/<时间戳>-<url哈希>/`：

```
site/index.html              渲染后的入口页（默认冻结可执行脚本，引用已本地化）
site/...                     镜像原站目录结构的 CSS/JS/图片/字体（跨域在 _ext/<host>/）
archive.meta.json            契约：源/最终 URL、页列表、资源清单、重写统计、warnings
shots/1440.png               入口页原站整页截图（多页另有 shots/pages/page-N.png）
mirror/render.png            本地镜像渲染截图；mirror/diff.png 为逐像素差异图
mirror/mirror-report.json    画面校验报告（入口页 + pages[] 逐页明细，默认阈值 90）
```

完整说明、参数、门禁读法与 FAQ 见 [docs/115 使用指南](docs/115-第117轮使用指南-从URL到落地镜像.md)。

## 测试

```bash
npm test                    # 1293 个单测（126 文件：CLI 资源上限 max-assets/重建路线采集取消 AbortSignal/Web 任务级按类型配额 maxAssetsByType/前端按屏拆分 result.js/资源类型配额/schema/直译/剪枝/布局推断/令牌提取/颜色科学/边框/告警通道/SSRF 防护/CSS 值校验/编排层/保真度/内容完整性门禁/SVG 原语/镜像资源与画面校验/镜像文字内容与多视口/Shadow DOM 采集/sitemap 多页发现/keep-query 查询参数规范化与忽略规则/页面身份键与多页队列/整站总字节预算/参数边界与评审修复/归档差异对比/Web 任务对比 API/Web 配置集中解析/前端拆分 compare.js/资源总字节预算/Web 队列取消/挑战页预检/镜像产物契约/归档资源图/页面快照/Web任务运行器/HTTP IO/路由处理/公共入口/模板识别/引用校验/参数解析/移动端/flow识别/serve/zip/gap完成度/e2e判定/素材失败分类/固定试用与冻结复测/静态产物页面健康判定）
npm run e2e                 # 6 站全链路回归（桌面 1440 + 移动端 375 双表，容差按 regression.json 匹配布局）
npm run fidelity            # 内容保真度对账（文字/SVG/图片/交互，像素分看不出的丢失）
npm run web                 # Web 工作台（默认拒绝环回/私网目标）http://127.0.0.1:5173
npm run trial:r84           # 启动两个固定授权样例（5184/5185）
npm run web:trial           # 显式试用工作台：仅额外放行环回地址
npm run replay:mobile       # 六站 R83 冻结移动快照复测
npm run e2e -- apple        # 只跑一站
npm run kage -- tokens latest    # 提取设计令牌 → jobs/<id>/design-system.json
npm run check-output        # 最近产物真实浏览器验收：console/请求/破图/页内锚点；溢出仅诊断
npm run check-output -- --kind out-mobile --recent 1  # 移动 375 + 窄屏 320
npm run check-output -- --kind site --recent 1        # archive 最近产物：桌面/平板/移动/窄屏
npm run check-docs          # 文档一致性校验（断链/索引/旧值残留/单测数/目录覆盖）
npm run verify-offline      # 零外联门：产物与脚本不得依赖外部域名
npm run check               # 一条命令跑全部：typecheck + 单测 + 文档校验
```

**回归基线**（单一来源：`fixtures/regression.json` —— 它就是 e2e 门禁本身）

> 分站数字不在这里重复抄一遍，见下方「当前状态 → 实测数据」一节（与 `fixtures/regression.json` 逐项一致）。
> 这里原本还挂着第二张「2026-12-01」表，两张表各自维护，结果一张停在旧值（平均 98.3 / 97.5，
> vuejs-inner 98.4、people 95.9），另一张才是门禁值（98.5 / 97.8、99.2、96.4）。
> 同一件事写两遍必然漂移 —— 第 75 轮删掉旧表，只留一处。

> 若某站显示 `SKIP`，说明**外部站点当时不可达**（超时/DNS），不是产物问题。
> 实测 element-plus.org 连续 3 次采集是「超时/超时/13.9s 成功」——这类站点要重跑。

> people 的移动端截图实际宽 1320px（页面 `min-width` 撑开），比对按截图实际宽度进行。

> 基线是**当前代码**的实测值，不是历史最好分。改代码后若某站回落，先跑 `npm run e2e -- <站>` 单独复跑确认是退化还是外部站点波动，再动基线。

> ⚠️ **vuejs 两站历史上出现过 ±4 分的整页分波动**：页头有一条跨域广告 iframe，广告商投不投放
> 会让原图横幅区在「纯白」与「深黑」之间变化（实测亮度 255 vs 32.3），这块我们永远还原不了。
> 综合分（`report.json` 的 `total`）已用「不可还原区剔除」把波动压到 ±0.4 分，但 **e2e 用的仍是整页分**
> （保 A/B 对照的连续性）。详见 [docs/18](docs/18-iframe采集与不可还原区剔除.md) §4。
> **2026-12-02 连续 3 次实测该波动未复现**（vuejs-doc 98.7/98.8/98.8，vuejs-inner 99.2×3，探针未加载到该 iframe），
> 基线因此按 ≤0.1 波动定容差 1.5。若某次突然出现 ±4 分跳动，先查这个 iframe，别改代码。

页面命名默认按路由推断，需要改名用 `--name` 覆盖：

| 路由 | 默认文件名 |
| --- | --- |
| `/` | `index.html` |
| `/about` · `/about/` | `about.html` |
| `/news/list` | `list.html`（取最后一段，同织梦「栏目/文档命名」习惯） |
| 任意 | `--name aboutus.html` 强制指定 |

## 目录

```
packages/
  core/
    src/ir/schema.ts        Kage IR 的 zod schema（唯一契约）
    src/capture/script.ts   注入页面的采集脚本（一次 evaluate 拿全量）
    src/capture/capture.ts  浏览器生命周期、多视口、截图、编排（第143轮 CaptureOptions.signal + 23 处关键边界取消检查）
    src/capture/assets.ts   素材下载（并发 + 失败降级；第143轮 DownloadOptions.signal + AbortSignal.any 中止在途 fetch，取消不重试不记 fail）
    src/capture/assetrefs.ts  从节点树收集素材引用（桌面/移动端共用）
    src/capture/launch.ts     采集/归档共用的浏览器启动参数（含 --disable-gpu）
    src/capture/preflight.ts  采集前预检：一条 GET 先判掉 404/错误页/不可做
    src/capture/freeze-autoplay.ts  冻结 JS 轮播/跑马灯（行为发现 + !important 锁值）
    src/capture/no-anim-css.ts     冻结 CSS 动画的样式（采集与渲染共用同一份）
    src/capture/archive.ts    扒源码：渲染后 HTML + 全部资源原样存档
    src/capture/archive-resources.ts 归档资源图下载：external CSS、@import/JS import 递归闭包、并发 worker/重试/写盘容错；第134轮预算流式早停（Content-Length 预检+分块 cancel）；第138轮并发在途账本（读块先 tryAcquire，被拒立即归还）
    src/capture/page-frontier.ts 多页 BFS 页面队列：去重/过滤/深度计数与页面身份键（第132轮抽出，与 sitemap 候选共用）
    src/capture/page-snapshot.ts 页面冻结快照原语：注入 NO_ANIM_CSS、图片 decode、两帧 rAF（第111轮，归档/镜像校验/重建校验共用）
    src/capture/page-content.ts 页面内容快照：可见文字（含 open Shadow DOM）+ DOM 统计（第120轮，归档/镜像校验共用）
    src/capture/shadow-dom.ts  带 open Shadow DOM/adoptedStyleSheets 的声明式文档序列化（第120轮）
    src/capture/sitemap.ts     同源 robots.txt/sitemap.xml 候选发现与解析（第121轮，多页 BFS 补充）
    src/capture/rewrite.ts    扒源码的引用重写（镜像原站目录结构）
    src/artifacts/types.ts    镜像归档产物契约：archive.meta/mirror-report/摘要/恢复结果类型（第109轮）
    src/artifacts/summary.ts  镜像门禁与界面摘要唯一实现：资源完整 + 逐页画面校验（core/Web 共用，第109轮）
    src/artifacts/store.ts    archive.meta/mirror-report 读写与已完成镜像任务的恢复校验（第109轮）
    src/capture/serve.ts      本地静态服务（ES module 必须走 HTTP）
    src/codegen/transpile.ts  直译：capture.json → index.html + css/style.css
    src/codegen/prune.ts      剪枝：只剪叶子空壳，保留承载布局的结构容器
    src/codegen/layout.ts     布局推断：兄弟节点几何反推 flex row/column（纯函数）
    src/codegen/clip-nesting.ts  「父裁剪 ∧ 子越界」保持嵌套（轮播不被拍平）
    src/codegen/toggle.ts     折叠区切换：只认显式 aria-controls，委托点击切可见性与隐藏面板补采（R91/R96/R100）
    src/verify/page-checks.ts 静态功能检查：判定页内目标/图片/控件数量，纯函数（R91）
    src/verify/key-text.ts   关键文字存在性检查：h1/h2 是否仍在产物可见文字中（R98）
    src/verify/content-gate.ts 内容完整性硬门（第102轮新增，第104轮校准 version 2）：可见未遮挡文字/图片/SVG（含空壳检测）/伪元素落地计数/引用缺失即判未通过
    src/verify/mirror-plan.ts 多页与子视口校验计划（实时校验和历史恢复共用）
    src/verify/mirror-verify.ts 镜像画面/内容校验（第107轮起；第120轮补文字相似度+离线依赖+逐页逐视口 375 校验）
    src/verify/archive-diff.ts  两次镜像归档差异对比：页面/文字/资源/入口画面（第122轮 kage compare）
    src/codegen/templates.ts  五类模板识别 + 可读类名（btn-docsearch 之类）
    src/codegen/tokenvars.ts  令牌接入：padding-top:16px → var(--space-4)（R4）
    src/distill/color.ts      颜色科学：sRGB↔OKLCH、ΔE 感知距离、色阶生成
    src/distill/tokens.ts     令牌提取：颜色/字体/间距/圆角/阴影（纯函数）
    src/plan/rebuild-plan.ts  改造蓝图 kage plan：产物 → AI 可读的组件清单
    src/verify/verify.ts      渲染分身 + pixelmatch 比对 + 评分
    src/verify/regions.ts     分区域划分（内容块 + 视口权重带）
    src/verify/score.ts       分项加权评分（权重重新归一化）
    src/verify/structure.ts   结构相似度（节点保留率 + 结构组织度）
    src/verify/report.ts      report.json：区域明细 / 差异热点 / 未达标项
    src/verify/fidelity.ts    内容保真度（文字/SVG/图片/交互），补像素分的盲区
    src/verify/verdict.ts     e2e 单站判定（纯函数：FAIL/WARN/SKIP 与容差）
    src/verify/health.ts      全站体检 kage health：现场原站 vs 产物保真度
    src/verify/gap.ts         内化差距 kage diff：扒源码基准 vs 重建产物
    src/verify/bandwidth.ts   自比带宽：这道门本身能分辨多小的差异
    src/verify/consistency.ts 双抓一致性：这一页两次访问是不是同一页
    src/verify/feasibility.ts 采集后可做性预判（poor / caution / good）
    src/verify/frame-census.ts 帧普查：颜色种类 <8 判白屏，堵「两白屏差异 0」
    src/verify/refs.ts        产物引用完整性校验（返回 checked 计数证明真的查了）
    src/util/border.ts        边框可见性判定（style 缺失时 width 不占位）
    src/util/mime.ts          扩展名 → Content-Type（CLI 与 Web 预览唯一来源）
    src/util/page-status.ts   「这是不是错误页」的统一判定与告警文案
    src/util/entry-file.ts    从产物目录/manifest 推断入口文件名
    src/util/serve-target.ts  kage serve 托管哪个目录、入口是谁
    src/util/pathsafe.ts      用户传入的名字 → 只能落在目标目录内的相对路径
    src/util/hash.ts          内容哈希（素材文件名、jobId 后缀）
    src/util/route.ts         从 URL 路径推断产物文件名（/about → about.html）
    src/util/jobdir.ts        解析任务目录（latest 会跳过采集失败的空壳）
    src/util/args.ts          命令行参数解析（布尔开关不吞位置参数）
    src/util/query.ts         查询参数规范化（按名排序、同名稳定；忽略精确名或末尾 * 通配，校验长度/条数）
    src/util/bytes.ts         整站归档总字节预算追踪器（tryReserve 超限拒绝、reserveForced 保证入口页、settle/release/adjust）；第138轮并发在途账本 InFlightLedger / createInFlightLedger
    src/util/url.ts           协议白名单（拒绝 file:// 等非 http(s) 协议）
    src/util/cssurl.ts        url() 解析统一实现（此前有 3 份不一致的正则）
    src/util/urlattr.ts       产物 href/src 协议白名单（拦 javascript: 等）
    src/util/alerts.ts        非致命问题收集器（素材失败/样式注入失败不再静默吞掉）
    src/util/urlguard.ts      SSRF 防护：拒绝内网/元数据端点/非 http(s) 协议
    src/util/cssguard.ts      CSS 值校验：拦截可闭合规则的注入字符
    src/util/asset-error.ts   素材失败分类：外部 404 vs 我方瞬时（决定是否重试）
    src/util/scroll.ts        滚动触发懒加载（先找「真正在滚的那个容器」）
    src/util/settle.ts        状态化 settle：墙钟地板 + 页面状态签名稳定
    src/util/content.ts       镜像内容一致性纯函数：文字归一化/Dice 相似度/缺失示例/内容快照解析（第120轮）
    src/util/abort.ts         协作取消原语：abortError/throwIfAborted/isAbortError（第121轮，core/Web 共用）
    src/util/resource-type.ts 第141轮：资源类型归一（classifyResourceType，扩展名优先/kind 兜底）与按类型独立配额校验（normalizeMaxAssetsByType / countTypeQuotaSkipped）
    src/pipeline/index.ts     编排层：采集→直译→比对，参数归一化唯一入口（第143轮 CaptureRequest.signal 透传 runCapture）
    src/index.ts              公共库入口（供 Web/脚本通过 `@kage/core` 直接 import：管线/归档/镜像校验/产物契约/预检/安全工具）
    src/cli.ts              命令行入口（capture/archive/compare/serve/diff/health/build/build-mobile/tokens/plan/all 共 11 条）
  web/                      D10~D12 Web 工作台（无构建步骤，裸 http）
    src/server.ts           启动/恢复/内存任务表/SSE 订阅与依赖注入（第127轮起 446 行；配置解析在 config.ts，路由处理在 http-routes.ts）
    src/config.ts           Web 配置集中解析（第127轮）：parseWebConfig/envInt/runnerConfigFor（端口/主机/任务根/试用开关/镜像上限/字节预算/并发，非法回落默认）
    src/http-routes.ts      8 条路由处理：/api/jobs 新建/列表/详情/SSE 事件流/files 产物/download zip/compare 对比/静态前端（第114轮抽出，第126/127轮加 compare + ignore，第137/139/142轮加任务级预算/上限/按类型配额校验）
    src/http-io.ts          HTTP I/O 原语：sendJson/readBody（1MB 上限）/safeResolve/decodePathComponent/serveFile（第113轮抽出）
    src/job-runner.ts       任务运行器：runPipeline（采集/镜像抓取→直译/资源校验→比对→S4/FAILED，第121轮支持 AbortSignal 协作取消；第143轮重建路线 runCapture 也传 signal）+ artifactRel + Job 形状（第112轮抽出；第137/139/142轮起按任务级预算/采集上限/按类型配额解析并透传）
    src/job-queue.ts        任务队列：并发上限/FIFO 等待/位置回调/取消排队任务（第121轮）
    src/job-state.ts        S0~S4 状态机（纯函数，转移白名单）；JobState 携带第137/139/142轮任务级预算/上限/按类型配额字段
    src/zip.ts              产物打包（jszip，保留目录结构）
    public/index.html       5 屏前端（原生 JS，无框架；第140轮按 compare.js → result.js → app.js 顺序加载；第142轮高级选项加按类型配额 6 输入，361 行）
    public/app.js           主前端逻辑（输入屏/扫描台/SSE 状态机/提交/高级选项/最近任务/历史；第140轮按屏拆分后 539 行，第142轮加 typeQuotas 后 566 行）
    public/result.js        第140轮拆出：S4 结果屏/交付屏渲染（window.KageResult={render}，含评分徽章/门禁/镜像摘要+预算卡片+第142轮类型配额/产物/截图对照/静态检查，352 行）
    public/compare.js       第128轮拆出：「对比两次镜像」面板（window.KageCompare={render,init}，含忽略输入与 localStorage 记忆，198 行）
    public/style.css        样式
jobs/                       运行时产物（gitignore）
scripts/lib/                可同时被脚本与测试加载的纯函数（page-health / recent-summary …）
fixtures/                   测试站点快照 + 基线分（D9）
docs/                       规划与落地记录
```

## 当前状态（MVP 完成 + M1.5 混排文字攻坚 + 内化闭环）

| 阶段 | 状态 | 交付物 |
|---|---|---|
| **D1 采集** | ✅ | `capture.json` + 双视口截图 + 素材；6 站跑通 |
| **D2 令牌提取** | ✅ | `design-system.json`（色/字/距/圆角/阴影 5 类）|
| **D3 绝对定位直译** | ✅ | `out/index.html`（自包含，可双击打开）|
| **D4 布局推断** | ✅ | flex + gap 收拢（vuejs 内页 root 子元素 1063→38）|
| **D5 评分** | ✅ | `report.json`（像素 + 分区域 + 结构 + 保真度）|
| **D6 模板** | ✅ | 五类模板 + 可读类名（`btn-docsearch`）+ 判定注释 |
| **D7 剪枝** | ✅ | 节点数 −74.6%，像素零变化 |
| **D8/D9 回归集** | ✅ | 6 站双表基线，`npm run e2e` 一条命令出表 |
| **D10~D12 Web 工作台** | ✅ | 5 屏 + SSE 断线续传 + 失败两出路 + zip 下载 |
| **D13 真实用户试用** | ⏳ 待做 | 需要真人，无法自动化 |
| **D14 打磨+文档** | ✅ | 本 README + [已知限制清单](docs/22-已知限制清单.md) |
| **R19~R21 混排文字 flow** | ✅ | IR 0.2 + 流式容器渲染，文字 60%→97%（[24](docs/24-R19-IR0.2与行盒采集.md)/[25](docs/25-R20-flow渲染与GB闸门.md)/[29](docs/29-补代码块文字.md)）|
| **R22~R24 报告口径清理** | ✅ | 修 3 类假象（SVG 碎化/path 缺失/DOM 丢失），内化完成度 96% |
| **R23 flow 默认开** | ✅ | 判据收敛 7 条，全 6 站零降分（[31](docs/31-flow翻默认.md)）|
| **R25~R26 判据普适性** | ✅ | 7 个新类型站点，抓出 `\s` 转义 + 默认值兜底 bug |
| **R27 扒源码 + 体检** | ✅ | `kage archive` / `serve` / `diff` / `health` 四条新命令 |

### 实测数据（6 站，`npm run e2e`）

基线（flow 默认开启后 **3 次实测的中位数**，同时写入 `fixtures/regression.json` 作为门禁；
people 取 9453px 主布局 —— 该站有 3 个真实布局，其它文档高会报 SKIP 而非 FAIL）：

| 站点 | 桌面 | 移动 | 内容保真 |
|---|---|---|---|
| example | 99.6 | 98.9 | 100% |
| vuejs-doc | 98.8 | 98.3 | 99% |
| **vuejs-inner** | **99.2** | 97.9 | 94% |
| apple | 98.9 | 97.1 | 90% |
| people | 96.4 | 95.7 | 98% |
| element-plus | 98.2 | 98.9 | 100% |
| **平均** | **98.5** | **97.8** | **96.8%** |

> 门禁规则：桌面退化超出有效容差 → **FAIL 且退出码 1**；移动端超出有效容差 → **WARN**；高于基线超容差 → WARN（提示基线过期）。
> 各站基线与阈值以 `fixtures/regression.json` 为准；people 按文档高度匹配布局后使用该布局的容差（当前 9453/9588px 为 1.5，9318px 为 2.0），移动端沿用匹配到的有效容差。
> 规则实现见 `packages/core/src/verify/verdict.ts`，历史制定过程见 [docs/41](docs/41-e2e基线与容差.md)。

> 内容保真来自 `kage health`（全站体检），像素分来自 `npm run e2e`。
> 两个口径不同（像素看「像不像」，保真看「全不全」），都看才对。

> ⚠️ **已解决（第 79 轮）**：2026-12-06 的 people 移动端 92.9/93.1 曾相对基线 95.7 触发 WARN。
> 根因是「截图与 DOM 跨轮播帧」——采集先截图、后提取移动端 DOM，CSS 冻结不覆盖 JS 定时轮播。
> R79 用 `capture/freeze-autoplay.ts` 按行为发现运动元素（样式表 `!important` 锁几何 + MutationObserver 回滚子序），
> 三次独立采集全部 95.8、极差 **0.0**，轮播帧三次一致，冻结告警 0/3；**数值基线与容差未改**。
> 详见 [docs/88](docs/88-轮播跨帧与冻结.md)。本条留作「同一页面两次采集不可比」的判例，不再是待办。

### 质量保障

- **1293 个单测**（126 文件），覆盖 CLI 资源上限 --max-assets/重建路线采集取消 AbortSignal/Web 任务级按类型配额 maxAssetsByType/前端按屏拆分 result.js/资源类型独立配额/采集/直译/剪枝/布局/令牌/评分/保真度/内容完整性门禁/SVG 原语/镜像资源与画面校验/镜像内容与多视口/Shadow DOM 采集/sitemap 多页发现/keep-query 查询参数规范化与忽略规则/页面身份键与多页队列/整站总字节预算/预算预占对齐/资源预算流式早停/并发在途预算账本/Web 归档预算摘要与整站预算配置/任务级采集上限 maxPages·assetLimit/参数边界与评审修复/归档差异对比/Web 任务对比 API/Web 配置集中解析/前端拆分 compare.js/资源总字节预算/Web 队列与取消/挑战页预检/镜像产物契约/归档资源图/页面快照/Web任务运行器/HTTP IO/路由处理/公共入口/模板/状态机/flow/路径重写/serve 安全/内化差距/固定试用与冻结复测/静态产物页面健康
- **6 站 e2e 回归**：像素分 + 命名 + 引用完整性 + 产物健康（0 console 错误 / 0 破图）
- **内容保真度审计**（`npm run fidelity`）：文字/SVG/图片/交互四维对账，
  抓像素分看不出的丢失（历史上靠它抓到「SVG 全丢」「描边图标被填实心」等真缺陷）
- **变异验证**：每个修复都做过「回退实现 → 断言必须变红」的验证，确保测试有约束力

### 关键设计取舍（都踩过坑才定下来）

- **两条路线定位不同**：Web 默认「镜像影分身」原样保留原站 DOM/脚本/资源（能交互，但远程接口/登录不可用）；「可编辑重建」是静态像素克隆，只还原"长什么样"（唯一例外是显式 `aria-controls` 折叠面板），且**缺字/缺图/缺 SVG/缺伪元素图标/缺引用会被内容完整性门禁直接判未通过**，像素分不能单独当交付依据
- **评分三个数会不一致是正常的**（像素分 / 综合分 / 保真度），各有各的盲区，别只看一个
- **不可还原区从评分剔除**——跨域广告条会让同一页面两次采集分数跳 4 分，不剔除就是抛硬币
- **镜像产物契约归 core `artifacts` 层**（第109轮）——`archive.meta.json` / `mirror-report.json` 的类型、读写、恢复校验与门禁摘要只维护一份，Web server 只做状态编排与接口展示，避免下次加字段时 writer/reader 再次漂移（见 [docs/107](docs/107-第109轮镜像产物契约与架构边界收敛.md)）
- **归档资源图下载独立成模块**（第110轮）——`capture/archive-resources.ts` 负责 external CSS、`@import`/JS `import()` 递归闭包、并发 worker、脚本冻结/资源上限/写盘容错；`archive.ts` 只保留浏览器抓页、重写与产物落盘，可不开浏览器直接测试资源图（见 [docs/108](docs/108-第110轮归档资源图下载模块抽取.md)）
- **页面冻结快照准备原语统一**（第111轮）——注入 `NO_ANIM_CSS`、等图片 decode、等两帧 rAF 收敛到 `capture/page-snapshot.ts`；归档截图、镜像校验、重建校验共用同一序列，镜像校验补上两帧绘制等待，避免各写一套造成「准备差异」被算成像素差异（见 [docs/109](docs/109-第111轮页面冻结快照原语统一.md)）
- **Web 任务运行器独立成模块**（第112轮）——`runPipeline`/`artifactRel`/`readFidelity` 抽到 `web/job-runner.ts`，配置经 `JobRunnerConfig` 由 server 注入；`server.ts` 837→646 行，只保留 HTTP 路由/SSE/任务表/静态文件，旧导入路径保留兼容（见 [docs/110](docs/110-第112轮Web任务运行器抽取.md)）
- **Web HTTP I/O 原语独立成模块**（第113轮）——`sendJson`/`readBody`（1MB 上限）/`safeResolve`（任务目录越界检查）/`decodePathComponent`/`serveFile` 抽到 `web/http-io.ts`；`server.ts` 646→575 行，路由仍留在 server，安全边界可独立单测（见 [docs/111](docs/111-第113轮WebHTTP原语抽取.md)）
- **Web 路由处理独立成模块**（第114轮）——`handleRequest` 与 6 条路由（新建/列表/详情/SSE/产物文件/zip/静态前端）抽到 `web/http-routes.ts`，依赖经 `HttpRouteDeps` 注入（任务表/订阅者/emit/snapshot/运行器启动）；`Job` 完整形状归 `job-runner.ts`；`server.ts` 575→406 行，只做启动/恢复/任务表/SSE 与依赖装配（见 [docs/112](docs/112-第114轮Web路由处理抽取.md)）
- **core 公共入口与 Web 消费边界收敛**（第115轮）——`packages/core/src/index.ts` 补齐归档/镜像校验/产物契约/预检/URL 与路径工具/MIME 的公共导出；Web `src/` 全部改为从 `@kage/core` 导入，禁止 `../../core/src/*` 深层跨包引用；新增公共入口契约与结构守卫测试（见 [docs/113](docs/113-第115轮core公共入口与Web消费边界.md)）
- **真实站点可直接落地 · 裸域名 + 空响应埋点修复**（第116轮）——输入 `www.baidu.com` 自动补 `https://` 可直接归档；网络监听跳过 2xx 且 `Content-Length: 0` / 204 的统计像素，避免资源门禁假红。实测百度首页：资源 142 成功 / 0 失败、564 处引用全部本地化、本地镜像画面相似度 **100%**（见 [docs/114](docs/114-第116轮真实站点落地实测与百度修复.md)）
- **镜像内容/多视口/Shadow DOM 三道硬门**（第120轮）——归档每页写 `content/page-N.json`（可见文字+DOM 统计）、额外 375 视口截图（`extraShots`）与未本地化远程依赖（`remoteDeps`）；`verifyMirror` 比对文字 Dice 相似度（默认 95）、远程依赖必须 0，并对 1440/375 逐页逐视口像素/破图/本地请求校验；open Shadow DOM 与 adoptedStyleSheets 以 Declarative Shadow DOM 写入镜像，冻结脚本后仍可还原。百度实测：画面 100%、文字 100%、视口 2/2（见 [docs/118](docs/118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md)）
- **多页发现/任务队列取消/挑战页识别**（第121轮）——多页归档支持 `--include/--exclude/--depth` 与同源 robots/sitemap 候选（`archive.meta.json` 记 `crawl` 计数）；Web 默认串行排队（`KAGE_WEB_MAX_CONCURRENCY` 1~8）、`POST /api/jobs/:id/cancel` 取消排队/运行中任务（协作 `AbortSignal`，`failure.code=CANCELLED`）、前端屏 2 加「取消任务」；预检新增 `challenge` 类别识别 Cloudflare/百度安全验证/Akamai/PerimeterX/DataDome 等挑战页并明确不绕过（见 [docs/119](docs/119-第121轮多页发现增强-任务队列取消-挑战页识别.md)）
- **归档改版对比与查询参数多页**（第122轮）——新增 `kage compare <jobA> <jobB> [--json]`：只读本地归档对比页面增删/正文相似度/HTML 哈希/标题、资源 URL 增删与内容哈希、入口截图像素相似度，输出 `summary.changed` 供改版监控；`kage archive --keep-query` 让多页 BFS 与导航本地化按 `origin+pathname+search` 精确区分 query 变体（默认仍按 pathname 去重忽略 query），未归档 query 链接不会误指到已归档页（见 [docs/120](docs/120-第122轮两次归档差异对比与查询参数多页.md)）
- **归档对比增强**（第123轮）——`kage compare` 对共同页逐页做截图视觉对比（`pages[].visual` / `visualChanged` / `summary.pagesVisualChanged`，截图变化即使文字/HTML 未变也判页面变化）；新增 `--ignore-asset <regex>` / `ignoreAssetPatterns` 忽略埋点/版本参数等动态资源 URL（`summary.assetsIgnored` 计数），百度两次归档用 4 条规则滤掉 38 条动态资源后 `summary.changed=false`（见 [docs/121](docs/121-第123轮归档对比增强-逐页截图视觉与资源忽略规则.md)）
- **归档资源总字节预算**（第124轮）——新增 `--max-bytes <size>`（如 `10MB`/`512KB`）、`ArchiveOptions.maxTotalBytes`、`ArchiveRequest.maxTotalBytes` 与 Web 环境变量 `KAGE_ARCHIVE_MAX_BYTES`；CSS 与资源写盘均计入预算，超出记 `skipped`/`超过总字节预算` 并如实触发资源门禁失败；`downloadArchiveResources` 输出 `totalBytes`（见 [docs/122](docs/122-第124轮归档资源总字节预算-max-bytes.md)）
- **归档对比增强（二）**（第125轮）——`kage compare` 共同页 `extraShots` 额外视口逐个视觉对比（`pages[].extraVisuals`，任一视口 <99.9 即 `visualChanged`/`changed`）；HTML 哈希变化时输出 `pages[].htmlChange` 首个差异片段摘要（`offset`/`removedLength`/`addedLength`/`before`/`after`，每侧 ≤260 字符并 `…` 折叠），并导出纯函数 `htmlChangePreview`（见 [docs/123](docs/123-第125轮归档对比增强二-额外视口视觉与HTML差异摘要.md)）
- **Web 任务对比**（第126轮）——新增 `GET /api/compare?a=<jobA>&b=<jobB>`（缺参 400 / 任务不存在 404 / 缺镜像归档 409 / 对比错误 422，正常返回 `diffArchives` 报告）与首屏「对比两次镜像」面板：仅列出已完成（S4）镜像任务，至少两个时显示，默认旧→新，展示摘要条、入口文字/画面相似度、页面状态与额外视口、`htmlChange` 折叠片段、资源变化列表（见 [docs/124](docs/124-第126轮Web任务对比-API与工作台对比面板.md)）
- **Web 配置集中化与对比忽略规则**（第127轮）——新增 `packages/web/src/config.ts`：`parseWebConfig(env)`/`envInt`/`runnerConfigFor` 统一解析端口/主机/任务根/试用开关/镜像页数/资源数/总字节预算/并发上限，非法值安全回落默认（端口不再可能 NaN），`server.ts` 460→446 行；`GET /api/compare` 支持可重复 `ignore=<regex>`（≤20 条、单条 ≤500 字符、非法 400）透传 `ignoreAssetPatterns`，工作台面板新增可选忽略资源正则输入并记忆在 localStorage（见 [docs/125](docs/125-第127轮Web配置集中化与对比忽略规则.md)）
- **CLI 资源上限旗标 `--max-assets`**（第144轮）——库层 `ArchiveOptions.assetLimit`（默认 400）与 Web 任务级 `assetLimit`（1~5000）早就有，CLI `archive` 却一直没有对应旗标。新增 `--max-assets <n>`（1~5000 的整数，缺省仍 400，与 Web 同区间）：`parseAssetLimit` 在 `preflight()` 之前校验（`0`/负数/小数/非数字/缺值立即报错，不发请求、不创建任务目录），值以 `assetLimit` 透传给 `archive()`；超限资源照旧记 `skipped`/`超过资源上限`，门禁如实判「副本不完整」（见 [docs/142](docs/142-第144轮CLI资源上限-max-assets.md)）。
- **重建路线采集接入协作取消**（第143轮）——把第 121 轮的 Web 任务协作取消接通重建路线采集：`CaptureRequest.signal` → `runCapture` → `capture()` 23 处 `throwIfAborted(signal)` 关键边界检查（首次在建目录之前，已取消不建目录；导航重试/滚动/稳定性等待/双视口截图/素材下载前后均检查），`downloadAssets` 用 `AbortSignal.any([timeout, opts.signal])` 中止在途 fetch（外部取消抛 `AbortError`、不重试、不记 `status=fail`；本机单次超时仍重试一次记失败），`web/src/job-runner.ts` 重建分支向 `runCapture` 传入共享 `signal`（见 [docs/141](docs/141-第143轮重建路线采集接入AbortSignal.md)）。
- **Web 任务级按类型资源配额**（第142轮）——把第 141 轮的 `maxAssetsByType` 接通 Web 全链路：`POST /api/jobs` 接受 `maxAssetsByType` 对象（6 个 `RESOURCE_TYPES` 键，值 `1~5000` 整数或数字字符串；未知类型/`__proto__`/0/负数/小数/超界/非对象一律 400 且不建任务不启动，`{}`/null/缺省不启用），`JobState.maxAssetsByType` 随任务快照透传，`resolveArchiveTypeQuotas(job)` 条件展开传给 `runArchive`（无服务端默认值）；工作台「高级选项」新增 6 个按类型配额输入（`typeQuotas()` 复用 `limitInt`，全空不发字段，提交期间禁用）；结果屏镜像摘要回显「类型配额：图片 20 · 字体 4」（见 [docs/140](docs/140-第142轮Web任务级按类型资源配额-maxAssetsByType.md)）
- **按资源类型独立配额**（第141轮）——新增 `util/resource-type.ts`（109 行）：`RESOURCE_TYPES`（image/font/style/script/media/other）与 `classifyResourceType(kind, url)`（URL 扩展名优先——`css-ref`/`js-dep` 这类来源 kind 不携带真实类型；认不出再按 kind 兜底）、`normalizeMaxAssetsByType`；`ArchiveOptions.maxAssetsByType` / `ArchiveRequest.maxAssetsByType` / CLI `--max-type-assets image=20,font=4`（未知类型/重复类型/非 ≥1 整数在预检前报错，库层校验先于建目录）；worker 在总上限之后判类型配额，超出记 `skipped`/`超过类型配额（type）` 且**不占 assetLimit 名额**；external CSS 计入 style 配额并告警；门禁失败原因单独写「超过类型配额被跳过：N 个」（见 [docs/139](docs/139-第141轮按资源类型独立配额-max-type-assets.md)）
- **前端按屏拆分：结果屏/交付屏独立 `result.js`**（第140轮）——S4 结果屏/交付屏渲染（`fmtBytes`/`gradeClass`/`renderScore`/`renderGate`/`renderArchiveSummary`/`renderArtifacts` + 截图对照 review 与页内静态检查）从 `public/app.js` 整块搬到 `public/result.js`（新增 342 行，`window.KageResult={render}`），`app.js` 848→539 行、S4 只调 `if (job.status === "S4" && window.KageResult) window.KageResult.render(job)`；`index.html`（345→347 行）按 `compare.js → result.js → app.js` 加载；`showPageChecks` 的回包判断由 `state.current` 改为模块内 `currentJob`；仍原生 JS 无构建、样式行为不变；结构守卫 + VM 假 DOM 渲染 4 条测试（见 [docs/138](docs/138-第140轮前端按屏拆分-结果屏独立result.js.md)）
- **前端拆分：对比面板独立**（第128轮）——「对比两次镜像」面板从 `public/app.js` 整块拆到 `public/compare.js`（新增 198 行），通过 `window.KageCompare={render,init}` 暴露给 app.js 调用；`app.js` 945→788 行只保留 `if (window.KageCompare) window.KageCompare.render(d.jobs || [])`；`index.html` 先加载 compare.js 再加载 app.js；仍为原生 JS 无构建、样式与行为不变（见 [docs/126](docs/126-第128轮前端拆分-对比面板独立compare.js.md)）
- **英文文档体系提升**（第129轮，文档轮）——`docs/en/` 从 5 个文件扩到 14 个（英文中心 `README.md` + 13 篇指南：quickstart、usage、cli-reference、web-workbench、artifacts、verification、troubleshooting、limitations、security、development、architecture、real-site-test、release-history）；按当前代码逐项校正 CLI 参数/默认值/退出码、Web API/状态码/环境变量、产物/校验字段与文件行数，删除过期描述；英文文档中心按目标/角色给出阅读路径与中英文权威映射（见 [docs/127](docs/127-第129轮英文文档体系提升.md)）
- **查询参数规范化与忽略规则**（第130轮）——`keepQuery` 下新增 `util/query.ts` 纯函数（`normalizeQuerySearch` / `canonicalUrlWithNormalizedQuery` / `normalizeQueryParamPatterns` / `isIgnoredQueryParam`，公共入口导出）：参数按名排序（同名保持原顺序）后再去重与导航本地化；新增 `--ignore-query-params <names>` / `ArchiveOptions.ignoreQueryParams`（精确名或末尾 `*` 通配，单条 ≤100 字符、最多 50 条），`crawl.ignoredQueryParams` 记入 meta；修复 DOM 序列化 `&amp;` 实体导致多参数链接/资源无法匹配的问题（见 [docs/128](docs/128-第130轮查询参数规范化与忽略规则.md)）
- **代码评审修复**（第131轮）——删除无调用方的死类型 `NormalizeQueryOptions`；`archive()` 的参数校验全部先于任务目录创建（非法参数不再留空目录）；`ignoreQueryParams` / `--ignore-query-params` 必须配合 `keepQuery` / `--keep-query`（否则库层与 CLI 直接报错，不再静默无效）；CLI archive 的 `--viewport/--pages/--include/--exclude/--depth/--ignore-query-params/--max-bytes/--verify-viewports` 本地校验提前到网络预检之前，参数写错立即失败不触网（见 [docs/129](docs/129-第131轮代码评审修复.md)）
- **页面身份键与多页队列抽离**（第132轮）——`util/query.ts` 新增并公共导出 `pageIdentityKey`，归档多页 BFS 与 `discoverSitemapUrls` 共用 `keepQuery`/`ignoreQueryParams` 身份规则；多页队列/去重/过滤/深度计数抽到 `capture/page-frontier.ts`（`archive.ts` 1054→1016 行）；`discoverSitemapUrls` 支持 `keepQuery`/`ignoreQueryParams`，sitemap 中乱序/带忽略参数的等价 query 候选在发现阶段即合并，默认候选行为不变（见 [docs/130](docs/130-第132轮页面身份键与多页队列抽离-sitemap查询去重.md)）
- **整站归档总字节预算**（第133轮）——新增 `util/bytes.ts`（76 行，`createByteBudget` 纯函数追踪器）；`ArchiveOptions.maxArchiveBytes` / `ArchiveRequest.maxArchiveBytes` / CLI `--max-archive-bytes <size>` 统一限制 `shots/ + content/ + site/` 总写盘字节（不含 `archive.meta.json` 等报告）：入口页 HTML/内容快照强制保留，主/额外视口截图改为 Buffer 后按预算写盘、子页预占不足停止 BFS、资源使用 `min(maxTotalBytes, 剩余额度)` 并在 CSS 重写后修正字节；`archive.meta.json` 与返回值新增 `byteBudget` 摘要（`limit/usedBytes/skippedShots/skippedPages/skippedResources`）；`--max-archive-bytes` 非法值与缺值在预检前快速报错、库层非法值不创建任务目录（见 [docs/131](docs/131-第133轮整站归档总字节预算-max-archive-bytes.md)）
- **归档资源预算流式早停**（第134轮）——新增导出 `readResponseWithLimit(res, maxBytes?)`：`Content-Length` 声明超剩余预算时不读 body 直接判超预算，未声明或偏小时按块累计并在超限时立即 `reader.cancel()`；资源队列与 external CSS 抓取均按当前剩余预算传入单次上限，`skipped=超过总字节预算` 不重试、不写盘；CSS 超时计时器覆盖 body 读取；修复本机超时 `AbortError` 被误当协作取消而抛出任务取消的问题（改为普通瞬时失败并重试一次）（见 [docs/132](docs/132-第134轮归档资源预算流式早停与Content-Length预判.md)）
- **Web 任务级采集上限**（第139轮）——`POST /api/jobs` 新增可选 `maxPages`（1~50）/ `assetLimit`（1~5000），`parseLimitField` 接受整数或数字字符串，`0`/缺省/`null` = 用服务端配置，越界/负数/小数/非数字/布尔一律 400 且不建任务；`resolveArchiveLimits(job, cfg)` 实现「任务级 > 服务端配置」并传给 `runArchive`；工作台「高级选项」加「最多页数」「资源上限」两个输入（`limitInt` 只发有效值、提交期间禁用）（见 [docs/137](docs/137-第139轮Web任务级采集上限-maxPages与assetLimit.md)）
- **预算预占对齐与 Web 整站预算**（第136轮）——页面预算预占改按「实际会写出的 HTML」（默认剔除内联脚本）计算，含大段内联脚本的页面不再虚占几百 KB 把截图/资源误判成超预算；预算告警区分「剩余额度 / 资源总预算」；Web 新增 `KAGE_ARCHIVE_TOTAL_BYTES`（= CLI `--max-archive-bytes`），Web 任务也能看到 `byteBudget`（见 [docs/134](docs/134-第136轮评审修复-预算预占对齐与Web整站预算配置.md)）
- **并发在途读取预算账本**（第138轮）——`util/bytes.ts` 新增 `InFlightLedger` / `createInFlightLedger(committed, limit)`：`tryAcquire` 按「已提交 + 在途 + 本块 ≤ 上限」判定，`release` 归还；`readResponseWithLimit(res, maxBytes?, ledger?)` 传账本时 Content-Length 预判看 `available()`、逐块 `tryAcquire` 超限即 cancel，被拒时先同步归还再从 `finally` 兜底；`downloadArchiveResources` 的 5 个并发 worker 共用同一本账（external CSS 仍串行用数值剩余额度）。收尾第 136 轮评审 R134-4：任一时刻「已提交 + 在途」不超过预算，实测 5×100KB 文件 / 50KB 预算总拉取 280KB→184KB（见 [docs/136](docs/136-第138轮并发在途读取预算账本.md)）
- **任务级预算参数、CSS 重试与 favicon 门禁校准**（第137轮）——`POST /api/jobs` 新增 `maxArchiveBytes` / `maxTotalBytes`（正整数或数字字符串，`0`/缺省 = 用服务端配置；负数/小数/非数字/超范围 400 且不建任务），运行器按「任务级 > 服务端配置 > 不限」回落（`resolveArchiveBudgets`）；工作台输入页新增「高级选项」两个 MB 输入；external CSS 抓取补一次瞬时重试（5xx/超时/连接失败重试，404 与预算跳过不重试）；门禁不再因浏览器自动请求的 `/favicon.ico` 4xx 判红（资源计数仍如实保留并给出告警）（见 [docs/135](docs/135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md)）
- **Web 工作台展示归档预算摘要**（第135轮）——`ArchiveSummary` 新增可选 `byteBudget`，`summarizeArchive` 原样透传（未设置预算不写字段、不改变门禁）；恢复读取新增 `parseArchiveByteBudget` 校验 `archive.meta.json` 中预算字段（损坏/旧任务丢弃该字段不影响恢复）；`public/app.js` 结果屏新增 `fmtBytes` 与「归档预算（已用/上限，超出标注）」「预算跳过（截图/子页/资源）」两张卡片（见 [docs/133](docs/133-第135轮Web工作台展示归档预算摘要-byteBudget.md)）
- ~~**混排文字不修**~~ —— **已被 R19~R23 推翻**：改用「流式容器（flow）」，容器绝对定位、内部交还浏览器排版，文字从 60%→97%。见 [docs/25](docs/25-R20-flow渲染与GB闸门.md)

## 下一步

| 优先级 | 任务 | 说明 |
|---|---|---|
| 1 | **D13 真实用户试用** | 需 3 人独立走通 ≥2 人。这一步无法自动化，是 MVP 之后唯一没做的验收 |
| 2 | ~~**混排文字**~~ | ✅ **已完成**（R19~R23，文字 60%→97%，flow 默认开）|
| 3 | **图片内文字识别** | apple 类站点保真 **90%**（R27 时 84%）的剩余缺口是位图文字，需 OCR，非克隆范畴 |
| 4 | **重建路线 SPA 采集提速 / 深色** | M2 范围（镜像路线第 120 轮已支持 1440/375 双视口校验） |
| 5 | **镜像路线后续** | 参数值级 query 白名单/黑名单、重建路线深色/OCR、剩余前端按屏拆分（第 144 轮已完成 CLI 资源上限旗标 `archive --max-assets`（1~5000，`parseAssetLimit` 在 preflight 之前校验、透传 `assetLimit`，超限记 `skipped`/`超过资源上限`）；第 143 轮已完成重建路线采集接入 AbortSignal（capture 关键边界 23 处取消检查 + downloadAssets AbortSignal.any 中止在途 fetch 且取消不重试不记 fail + pipeline/runCapture/web job-runner 透传 signal；Web 真实服务重建取消集成测试）；第 142 轮已完成 Web 任务级按类型资源配额 `maxAssetsByType`（`POST /api/jobs` 校验 + `resolveArchiveTypeQuotas` + 工作台高级选项 6 类输入 + 结果屏「类型配额」回显）；第 141 轮已完成按资源类型独立配额 `maxAssetsByType` / `--max-type-assets`（6 类资源各自名额、超出记 `超过类型配额（type）`、不占总上限名额、门禁单独失败原因）；第 140 轮已完成结果屏/交付屏渲染拆出 `public/result.js`（`window.KageResult={render}`，342 行），`app.js` 848→539 行，`index.html` 按 compare.js → result.js → app.js 加载；第 139 轮已完成 Web 任务级采集上限 `maxPages`/`assetLimit`（API + 工作台高级选项）；第 138 轮已完成并发在途读取预算账本 `createInFlightLedger` 收尾 R134-4；第 137 轮已完成任务级预算参数 / CSS 重试 / favicon 门禁校准；第 135 轮已完成 Web 工作台归档预算摘要 `byteBudget` 展示与恢复校验；第 134 轮已完成归档资源预算流式早停 `readResponseWithLimit`：Content-Length 预检+分块 cancel 与超时 AbortError 语义修复；第 133 轮已完成整站归档总字节预算 `--max-archive-bytes` / `maxArchiveBytes` 与 `byteBudget` 摘要、`util/bytes.ts` 预算追踪器；第 132 轮已完成 `pageIdentityKey` 统一页面身份键、多页 BFS 抽离 `page-frontier.ts` 与 sitemap 查询候选去重联动；第 131 轮已完成 code review 修复：参数边界、死类型清理、校验先于 mkdir/preflight；第 130 轮已完成 keepQuery 参数排序规范化与 `--ignore-query-params` 忽略规则；第 128 轮已完成对比面板拆出为 `public/compare.js`；第 127 轮已完成 Web 配置集中化与 Web 对比忽略规则；第 126 轮已完成 Web 任务对比 API 与工作台面板；第 125 轮已完成 compare 额外视口视觉与 HTML 变化摘要；第 124 轮已完成归档资源总字节预算 `--max-bytes`；第 123 轮已完成归档对比逐页视觉与 `--ignore-asset`；第 122 轮已完成两次归档差异对比与 `--keep-query`；第 121 轮已完成多页过滤深度、Web 队列取消、挑战页识别） |

完整的分期整改记录见 [docs/16](docs/16-CodeReview与分期整改.md)。

## 边界

仅面向自有项目迁移、学习研究与竞品设计系统分析。导出物会强制写入来源声明，不提供「一键复制他人站点上线」的能力。
</details>

<p align="center">🥷 一页一影，逐像素验证 · CAPTURE · DISTILL · VERIFY</p>
