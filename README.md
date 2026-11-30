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

常用参数：`--css file|inline`、`--css-dir css`、`--name aboutus.html`、`--channel chrome|msedge`、`--viewport 1440x900`、`--out <dir>`。

## 测试

```bash
npm test                    # 77 个单测（路由/schema/直译/路径前缀/XSS/控制字符/剪枝/引用校验/参数解析）
npm run e2e                 # 6 站全链路回归，出对照表（基线 ±5 容差）
npm run e2e -- apple        # 只跑一站
npm run check-output        # 真实浏览器打开每个产物，查 console 错误/失败请求/破图
node scripts/verify-mobile.mjs   # 375 视口产物比对
```

**回归基线（2026-11-30）**：example 97.6 / vuejs 98.6 / vuejs 内页 96.8 / apple 95.4 / people 94.4 / element-plus 97.3，平均 **96.7**，移动端 vuejs **97.1**。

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
    src/codegen/prune.ts      剪掉不产生像素的空壳节点（产物 591→150 条规则）
    src/verify/verify.ts      渲染分身 + pixelmatch 比对 + 评分
    src/verify/refs.ts        产物引用完整性校验（返回 checked 计数证明真的查了）
    src/util/jobdir.ts        解析任务目录（latest 会跳过采集失败的空壳）
    src/util/args.ts          命令行参数解析（布尔开关不吞位置参数）
    src/cli.ts              命令行入口（capture / build / build-mobile / all）
jobs/                       运行时产物（gitignore）
fixtures/                   测试站点快照 + 基线分（D9）
docs/                       规划与落地记录
```

## 当前状态

**D1 + D3 + D7(剪枝) 完成**：

- 采集器跑通 4 个真实站点（252~1106 节点，素材 51~87 个，单页 10~18 秒）
- 直译产出 `index.html` + `css/style.css` + `assets/`（自包含，可直接双击打开）
- 还原度实测：**vuejs 首页 98.6**、**example 97.6**、**element-plus 97.3**、**vuejs 内页 96.8**、**apple 95.4**、**people 94.4**
- DOM 剪枝：不产生像素的空壳节点被剪掉，产物 CSS 规则 **591 → 150（−74.6%）**，差异像素逐位相同
- 移动端产物素材已本地化（此前全为远程 URL，断网即破图）
- 产物健康检查全绿（0 console 错误 / 0 失败请求 / 0 破图）：`npm run check-output`
- 页面命名按路由推断，`--name` 可覆盖

下一步 **D4 布局推断**（把绝对定位还原成 flex row/column，减层提可读性）→ **D2 令牌提取** → D5 评分升级。详见 [docs/11-D8-对齐记录与剪枝.md](docs/11-D8-对齐记录与剪枝.md)。

## 边界

仅面向自有项目迁移、学习研究与竞品设计系统分析。导出物会强制写入来源声明，不提供「一键复制他人站点上线」的能力。
