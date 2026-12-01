# 前端影分身之术 · frontend-kagebunshin

> 把任意前端项目「蒸馏」成结构化资产，再分化出多个可运行的分身。

输入一个网址（或仓库、截图），系统会：

1. **采集**——用无头浏览器把页面在 4 种视口、亮/暗模式下完整录下来（DOM + computedStyle + 伪元素 + 资源 + 交互状态）；
2. **蒸馏**——抽取四层与框架无关的资产：设计令牌（感官）、组件树（骨架）、内容素材（血肉）、交互状态机（魂魄）；
3. **结印**——从统一的 `Kage IR` 生成多份分身：H5 / React / Vue3 / 微信小程序 / 设计稿 / 提示词包；
4. **验收**——同视口像素比对 + 结构比对，出还原度评分卡，差异自动修正最多 3 轮；
5. **增量**——本体改版后只重算变了的页面和组件。

## 文档

| 文档 | 说明 | 状态 |
| --- | --- | --- |
| [docs/01-产品与技术规划.md](docs/01-产品与技术规划.md) | 定位、场景、功能、交互、架构、IR、路线图、风险、待决策项 | v0.1 待评审 |
| [docs/02-参考拆解-仿站小工具V11.1.md](docs/02-参考拆解-仿站小工具V11.1.md) | 参考产品的实物勘验、5 个可吸收设计、4 个必须绕开的坑、结构层逆向笔记 | v1 |
| [docs/03-交互规范-从仿站小工具学什么.md](docs/03-交互规范-从仿站小工具学什么.md) | 交互基因 7 条、坏交互 5 条、界面状态机、控件细则、错误文案规范 | v1 |
| [docs/04-MVP规划.md](docs/04-MVP规划.md) | 15 天单页闭环：范围裁剪、最小架构、排期、验收线、止损 Gate | v1 |
| [docs/05-技术选型.md](docs/05-技术选型.md) | **v2：Node 24 + TS + Fastify + React 19**（含 v1 Java 方案的决策记录） | v2 |
| [docs/06-架构形态-Web还是桌面.md](docs/06-架构形态-Web还是桌面.md) | Web vs Electron 四种形态、采集契约、决策树（v2 备注：桌面成本降至 12~15 天） | v1 |
| [docs/07-D1-采集落地记录.md](docs/07-D1-采集落地记录.md) | 采集器实测数据（4 个真实站点）、踩到的 5 个坑与修法、已知限制 | v1 |
| [docs/08-D3-直译与评分.md](docs/08-D3-直译与评分.md) | 直译 HTML/CSS、命名规则、还原度口径 | v1 |
| [docs/09-D6-端到端测试记录.md](docs/09-D6-端到端测试记录.md) | 三个真 bug（伪元素素材/css 相对路径/无重试）与产物健康检查 | v1 |
| [docs/10-D7-端到端测试体系.md](docs/10-D7-端到端测试体系.md) | 33 单测 + 6 站 E2E 回归 + 移动端验证，命名/404 两个 bug | v1 |
| [docs/11-D8-对齐记录与剪枝.md](docs/11-D8-对齐记录与剪枝.md) | 文档与代码逐条对齐，修 4 个缺陷（2 个静默型），DOM 剪枝降 74.6% 节点零像素代价 | v1 |
| [docs/12-D9-多轮CodeReview.md](docs/12-D9-多轮CodeReview.md) | 三轮 review，修 5 个缺陷（含 2 个「假绿」判据缺陷），单测 56→77 | v1 |
| [docs/13-D4-布局推断.md](docs/13-D4-布局推断.md) | D4 布局推断：判据 R1~R12、收益归因（flex 净贡献≈0）、验收指标 | v1 |
| [docs/14-D2-令牌提取.md](docs/14-D2-令牌提取.md) | D2 令牌提取：OKLCH 颜色聚类、间距栅格判据、字阶规范化 | v1 |
| [docs/15-D10-移动端回归集.md](docs/15-D10-移动端回归集.md) | 移动端并入 e2e 回归、双表基线、宽度口径修复 | v1 |
| [docs/16-CodeReview与分期整改.md](docs/16-CodeReview与分期整改.md) | Code Review 体检 + R1~R4 分期整改（转义/协议白名单/静默吞错/pipeline/令牌接入） | v1 |
| [docs/17-D5-评分升级.md](docs/17-D5-评分升级.md) | D5 分区域评分、结构相似度（几何口径）、report.json | v1 |
| [docs/18-iframe采集与不可还原区剔除.md](docs/18-iframe采集与不可还原区剔除.md) | iframe src 采集、不可还原区从评分剔除（修 2 处错误归因） | v1 |
| [docs/19-内容保真度审计.md](docs/19-内容保真度审计.md) | 保真度审计：交互全丢/SVG 不可逆丢失等 5 个像素分掩盖的缺陷 | v1 |
| [docs/20-D6-模板与可读类名.md](docs/20-D6-模板与可读类名.md) | D6 五类模板识别 + 可读类名 + 判定注释（像素零变化） | v1 |
| [docs/21-D10-D12-Web工作台.md](docs/21-D10-D12-Web工作台.md) | D10~D12 Web 工作台 5 屏 + SSE 断线续传 + 失败两出路 + zip 下载 | v1 |
| [references/README.md](references/README.md) | 外部参考物清单与校验值（二进制本身不入库） | - |

## 快速开始

```bash
npm install

# 一条龙：采集 → 直译 → 像素比对
npm run kage -- all https://cn.vuejs.org/

# 分步
npm run kage -- capture https://cn.vuejs.org/
npm run kage -- build latest
```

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

## 测试

```bash
npm test                    # 455 个单测（28 文件：schema/直译/剪枝/布局推断/令牌提取/颜色科学/边框/告警通道/SSRF 防护/CSS 值校验/编排层/保真度/模板识别/引用校验/参数解析/移动端口径）
npm run e2e                 # 6 站全链路回归（桌面 1440 + 移动端 375 双表，基线 ±5 容差）
npm run fidelity            # 内容保真度对账（文字/SVG/图片/交互，像素分看不出的丢失）
npm run web                 # Web 工作台（粘 URL → 采集 → 生成 → 评分 → 下载 zip）http://127.0.0.1:5173
npm run e2e -- apple        # 只跑一站
npm run kage -- tokens latest    # 提取设计令牌 → jobs/<id>/design-system.json
npm run check-output        # 真实浏览器打开每个产物，查 console 错误/失败请求/破图
```

**回归基线（2026-12-01）**

| 站点 | 桌面 1440 | 移动端 375 |
| --- | --- | --- |
| example | 99.6 | 98.9 |
| vuejs-doc | 97.4 | 98.4 |
| vuejs-inner | 98.4 | 95.7 |
| apple | 98.9 | 97.0 |
| people | 95.9 | 95.9 |
| element-plus | 98.0 | 98.3 |
| **平均** | **98.0** | **97.4** |

> people 的移动端截图实际宽 1320px（页面 `min-width` 撑开），比对按截图实际宽度进行。

> 基线是**当前代码**的实测值，不是历史最好分。改代码后若某站回落，先跑 `npm run e2e -- <站>` 单独复跑确认是退化还是外部站点波动，再动基线。

> ⚠️ **vuejs 两站的整页分有 ±4 分的天然波动**（实测）。原因：页头有一条跨域广告
> iframe，广告商投不投放会让原图横幅区在「纯白」与「深黑」之间变化
> （实测亮度 255 vs 32.3），而这块我们永远还原不了。
> 综合分（`report.json` 的 `total`）已用「不可还原区剔除」把波动压到 ±0.4 分，
> 但 **e2e 用的仍是整页分**（保 A/B 对照的连续性），所以会看到 ±4 分的跳动。
> 详见 [docs/18](docs/18-iframe采集与不可还原区剔除.md) §4。

> ⚠️ **vuejs 两站的整页分有 ±4 分的天然波动**（实测）。原因：页头有一条跨域广告
> iframe，广告商投不投放会让原图横幅区在「纯白」与「深黑」之间变化
> （实测亮度 255 vs 32.3），而这块我们永远还原不了。
> 综合分（`report.json` 的 `total`）已用「不可还原区剔除」把波动压到 ±0.4 分，
> 但 **e2e 用的仍是整页分**（保 A/B 对照的连续性），所以会看到 ±4 分的跳动。
> 详见 [docs/18](docs/18-iframe采集与不可还原区剔除.md) §4。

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
    src/capture/capture.ts  浏览器生命周期、多视口、截图、编排
    src/capture/assets.ts   素材下载（并发 + 失败降级）
    src/capture/assetrefs.ts  从节点树收集素材引用（桌面/移动端共用）
    src/codegen/transpile.ts  直译：capture.json → index.html + css/style.css
    src/codegen/prune.ts      剪枝：只剪叶子空壳，保留承载布局的结构容器
    src/codegen/layout.ts     布局推断：兄弟节点几何反推 flex row/column（纯函数）
    src/distill/color.ts      颜色科学：sRGB↔OKLCH、ΔE 感知距离、色阶生成
    src/distill/tokens.ts     令牌提取：颜色/字体/间距/圆角/阴影（纯函数）
    src/verify/verify.ts      渲染分身 + pixelmatch 比对 + 评分
    src/verify/regions.ts     分区域划分（内容块 + 视口权重带）
    src/verify/score.ts       分项加权评分（权重重新归一化）
    src/verify/structure.ts   结构相似度（节点保留率 + 结构组织度）
    src/verify/report.ts      report.json：区域明细 / 差异热点 / 未达标项
    src/verify/fidelity.ts    内容保真度（文字/SVG/图片/交互），补像素分的盲区
    src/codegen/templates.ts  五类模板识别 + 可读类名（btn-docsearch 之类）
    src/util/border.ts        边框可见性判定（style 缺失时 width 不占位）
    src/verify/refs.ts        产物引用完整性校验（返回 checked 计数证明真的查了）
    src/util/jobdir.ts        解析任务目录（latest 会跳过采集失败的空壳）
    src/util/args.ts          命令行参数解析（布尔开关不吞位置参数）
    src/util/url.ts           协议白名单（拒绝 file:// 等非 http(s) 协议）
    src/util/cssurl.ts        url() 解析统一实现（此前有 3 份不一致的正则）
    src/util/alerts.ts        非致命问题收集器（素材失败/样式注入失败不再静默吞掉）
    src/util/urlguard.ts      SSRF 防护：拒绝内网/元数据端点/非 http(s) 协议
    src/util/cssguard.ts      CSS 值校验：拦截可闭合规则的注入字符
    src/pipeline/index.ts     编排层：采集→直译→比对，参数归一化唯一入口
    src/cli.ts              命令行入口（capture / build / build-mobile / tokens / all）
jobs/                       运行时产物（gitignore）
fixtures/                   测试站点快照 + 基线分（D9）
docs/                       规划与落地记录
```

## 当前状态

**D1 + D3 + D4(布局推断) + D2(令牌提取) + D7(剪枝) + D9(回归修复) + R1/R2(代码健壮性) 完成**：

- 采集器跑通 6 个真实站点（252~1118 节点，单页 15~60 秒）
- 直译产出 `index.html` + `css/style.css` + `assets/`（自包含，可直接双击打开）
- 还原度实测：**example 99.6**、**apple 98.9**、**vuejs 内页 98.4**、**element-plus 98.0**、**people 95.9**、**vuejs 首页 97.4**，平均 **98.0**
- **D4 布局推断**：严格对齐且间距均匀的兄弟节点还原成 `flex + gap`，产物 root 直接子元素
  vuejs 内页 **1063 → 38**、apple **985 → 99**。产物从「一堆平铺的绝对定位 div」
  变成有真实父子结构的页面，改一处间距从动 16 条声明变成动 1 条
- 产物健康检查全绿（0 console 错误 / 0 失败请求 / 0 破图）：`npm run check-output`
- 页面命名按路由推断，`--name` 可覆盖

`--layout flex`（默认）| `--layout absolute`（平铺对照臂）可切换。

> **D4 的收益要正确理解**：QA 做五级消融实测后发现，flex 布局推断对像素分的净贡献是
> −11 ~ +15 px（等于零）。三站分数提升来自另外两件事：修 `margin` 双重计算（D3 遗留 bug）、
> 还原父子嵌套修正 z 序。**D4 的价值是产物结构可读、人改得动代码，不是分数变高。**
> 详见 [docs/13-D4-布局推断.md](docs/13-D4-布局推断.md) §8b。

- **R4 令牌接入**：`kage build --tokens` 把 `padding-top:16px` 换成
  `var(--space-4)`，产物头部注入只含实际用到的 `:root`（vuejs 内页 547 处替换 /
  22 个变量）。四站验证差异像素**逐位相同**，分数完全一致
- **D2 令牌提取**：`kage tokens` 产出 `design-system.json`，5 类令牌（颜色含 10 档色阶 /
  语义字阶 / 间距 / 圆角 / 阴影）。颜色用 OKLCH + ΔE 感知距离聚类，间距自动判定栅格体系
  （有栅格的走 4px 刻度，没有的保留原始值不吸附）

- **R1/R2 健壮性整改**（[docs/16](docs/16-CodeReview与分期整改.md)）：修 3 个实测缺陷 ——
  inline 模式 style 属性被双引号截断（apple 100 处，**D4 重构时丢的回归**，已实测 985 个
  style 全无截断）、`file://` 可读本地任意文件（已加协议白名单）、`url()` 解析有 3 份
  不一致的正则（已收敛为一份，`refs.ts` 此前只认双引号会静默漏检）；19 处无差别
  `.catch(() => {})` 分级为「可忽略」与「进 alerts 通道」

## 下一步（按依赖排序）

1. **修两个还原缺陷**（D5 一上线就抓到，[docs/17](docs/17-D5-评分升级.md) §6）：
   `position:fixed` 在直译时丢失（页头 47% 差异的主因）、`iframe` 内容未渲染
2. **D6 模板**：5 个模板（按钮/输入/卡片/导航/列表），产物可读性的下一档
3. **D10~D14**：Web 工作台 5 屏 / 进度 SSE / 交付闭环 / 真实用户试用

R1~R4 的分期整改已全部收尾，详见 [docs/16-CodeReview与分期整改.md](docs/16-CodeReview与分期整改.md)。

## 边界

仅面向自有项目迁移、学习研究与竞品设计系统分析。导出物会强制写入来源声明，不提供「一键复制他人站点上线」的能力。
