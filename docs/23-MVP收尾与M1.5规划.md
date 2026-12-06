# MVP 收尾与 M1.5 规划 · 混排文字攻坚

> ## ⚠️ 状态：已归档（2026-12-06 · 第 75 轮）
>
> 本文的 **R18~R24 已全部执行完毕并超出**：R19 落 IR 0.2 + 行盒采集（[24](24-R19-IR0.2与行盒采集.md)）、
> R20 flow 渲染（[25](25-R20-flow渲染与GB闸门.md)，文字 60.7%→89.2%）、R21 补代码块（[29](29-补代码块文字.md)，→97%）、
> R22 报告口径清理（[30](30-SVG碎化是误报.md)/[32](32-差距口径清理.md)）、R23 flow 翻默认（[31](31-flow翻默认.md)）。
> **混排文字不再是缺口**，当前能力边界见 [22](22-已知限制清单.md)。
>
> 保留本文的价值：当初的 Gate 怎么设计的、数据结构和四级渐进怎么定的——这是「为什么走 flow 而不是继续打补丁」的决策留痕。
> **不要再按本文排期。** 未做项以 [CHANGELOG](../CHANGELOG.md) §四 为准。

> 版本：v2（2026-12-01，代码级深化版）
> 日期：2026-12-01
> 前置：[04-MVP规划](04-MVP规划.md)（D1~D15 排期与 Gate）、[19-内容保真度审计](19-内容保真度审计.md)（三方案失败数据）、[22-已知限制清单](22-已知限制清单.md)（限制 A）
> 一句话（当时）：**补上 MVP 最后一块验收（D13 真人试用），然后攻坚「当时的最大缺口」——混排文字：把 vuejs 内页 60%~67% 的文字保留率抬到 ≥90%，且 6 站像素分任何一站降幅 ≤1 分。**

---

## v2 改了什么（相对 v1）

| 项 | v1 | v2 | 依据 |
|---|---|---|---|
| 规划粒度 | 排期 + 方案概述 | 每项任务下沉到**文件 / 函数 / 字段级**（§3.8 代码锚点总表） | 实读 9 个核心源文件后锚定 |
| R23 性能轮手段 | 「资源下载并发化（当前串行）」 | **删除该条**——下载已是并发池（assets.ts:176 的 worker pool）；改为「先画像后优化」（meta.timings 分相耗时） | `capture/assets.ts` 实读 |
| 混排文字数据结构 | 文字描述 | 落成具体 zod schema diff + runs/lines 字段草图（§3.4） | `ir/schema.ts` 实读 |
| IR 版本策略 | 未提 | 明确 0.1→0.2 + 读侧迁移（`irVersion` 是 `z.literal`，旧快照不过新 schema，必须走 migrate） | `ir/schema.ts:132` |
| A/B 闸门 | 未提 | 复用 D4 的 `scripts/ab-layout.ts` 模式，新增 ab-flow 判据（像素不退 + 文字净增双指标） | `scripts/ab-layout.ts` 实读 |
| 并行度 | 串行轮次 | R19 与 R18 可并行：flow 采集不依赖试用结论，D13 反馈只影响「是否加塞一轮」 | §8 |

---

## 0. 基线盘点（本规划的全部证据，2026-12-01 当天实测）

| 检查项 | 命令 | 结果 |
|---|---|---|
| 单元测试 | `npm test` | **868 / 868 通过**（72 个文件） |
| 类型检查 | `npm run typecheck:all` | core + web 均 0 错误 |
| 文档一致性 | `npm run check-docs` | 6 / 6 通过 |
| MVP 验收 | 对照 [04](04-MVP规划.md) §4 | D1~D12 ✅、D14 ✅、**D13 ⏳（唯一未完成）** |
| e2e 基线 | `npm run e2e` | 6 站桌面 baseline：example 99.6 / vuejs-doc 97.4 / vuejs-inner 98.4 / apple 98.9 / people 95.9 / element-plus 98.0（`fixtures/regression.json`） |
| 内容保真度 | `npm run fidelity` | vuejs 内页**文字保留率 60%~67%**（限制 A） |

**结论：基线全绿，MVP 技术侧已收官。剩余两件事：真人验收（D13，产品假设的最后验证）与最大缺口（限制 A，用户最容易感知的缺陷）。**

---

## 1. 排序原则（为什么这么排，先说死避免拉扯）

四条原则，全部从既有文档继承：

1. **先闭环再扩展**——MVP 验收里唯一没过的 D13 是 G3 的一半（「3 人走通 2 人」），它不闭环，后面所有扩展都建立在未验证的假设上。
2. **最大用户价值缺口优先**——限制 A 是用户拿到产物后**最容易看见的缺陷**（字丢了），比交互、深色、多端都靠前。
3. **诚实降级哲学**（[22](22-已知限制清单.md) §二）——任何布局模型改动必须有像素分护航，「宁可不改，也不引入更差的渲染」。
4. **纯算法基线原则**（[04](04-MVP规划.md) §1.3）——LLM 相关项继续后置：命名质量基线还没打，模型增量无法量化。

由此得到的轮次顺序（R18 与 R19 可并行，见 §8）：

```
R18  D13 真人试用（1 轮，非编码）—— MVP 收官
R19  混排文字 T1：采集端行盒记录（可与 R18 并行）
R20  混排文字 T2+T3：IR flow 节点 + 生成端流式渲染（渐进白名单）
R21  混排文字 T4：行盒对账 + 收官 Gate GC
R22  评分节点级归因（style/structure 两类 null → 有值）
R23  性能轮（先画像：SPA 采集 97.8s 的分相耗时）
R24  自动修正「建议卡」单轮（依赖 R22）
M1   React 分身 + 设计系统面板（届时单独出规划文档）
```

### 1.1 明确后置 / 不做（防评审反复拉扯）

| 项 | 决定 | 理由 |
|---|---|---|
| LLM 命名（04 §7.1 原列 M1.5） | **挪到 M1 评估** | 纯算法基线原则继续有效：可读类名（D6）的算法基线刚落地，先用真人试用收集「命名够不够用」的反馈，再量化模型增量 |
| 组件化语义重构（模板→组件合并） | **排在混排文字之后** | 它与混排文字**同动 codegen**，两件大事不同时做。且它是 React 分身的前置（组件边界 = React 组件边界），放 M1 前最稳 |
| 深色模式 / 多视口 / 交互蒸馏 / 多页 | 维持 M2 | 口径不变（[22](22-已知限制清单.md) §四） |
| Web 认证 / 多租户 / 并发控制 | 维持「本地工具」定位 | [21](21-D10-D12-Web工作台.md) 已写明：对外部署自行加反代与鉴权 |
| 任务状态重启恢复 | 不做 | 刻意取舍（[22](22-已知限制清单.md) §四），产物文件本来就在磁盘上 |

---

## 2. R18 · D13 真人试用（MVP 收官，1 轮）

### 2.1 目标

3 个真实用户，**≥2 人不看文档独立走通**「粘 URL → 下载 zip → 双击打开」全流程。这是 [04](04-MVP规划.md) G3 Gate 的另一半（中位 ≥85 已远超）。

### 2.2 试用包

| 项 | 做法 |
|---|---|
| 分发形态 | 本机 `npm run web` 起服务，给 `http://127.0.0.1:5173`（同网段）；或打包 `jobs/` 示例产物 zip 发过去 |
| 环境前提 | 试用机需 Chrome/Edge；无 node 环境的用户只发 zip 走「双击体验」路径 |
| 站点建议 | 让用户**自己粘一个他们熟悉的站**（比指定站点更能暴露问题），另备 1 个兜底站（example.com） |

### 2.3 任务卡（发给试用者的唯一材料，5 步）

```
1. 打开 http://127.0.0.1:5173，粘一个你想克隆的网页地址，点开始
2. 等进度条走完（可能要 1~2 分钟），中间不许刷新页面
3. 看评分卡：三个数字分别是什么意思，你能看懂吗？
4. 下载 zip，解压，双击 index.html
5. 打开产物，改一处文字（比如把标题改成你的名字），保存刷新
```

### 2.4 记录表（每试用者一份）

| 栏 | 记什么 |
|---|---|
| 卡点 | 哪一步停下来超过 2 分钟 / 需要求助 |
| 误解 | 哪个文案/数字被读错了意思（重点盯评分卡三数字） |
| 期望 | 「我本以为会有……」 |
| 走通 | 是否独立完成 5 步（是/否 + 卡在哪步） |

### 2.5 产出与影响

- 新文档 `docs/24-D13-试用记录`（届时创建）：3 份记录表 + 问题分级（P0 阻断 / P1 别扭 / P2 建议）
- **反馈回路**：若 ≥2 人抱怨「文字丢了」→ 确认 R19~R21 优先级；若卡在别处（如评分卡看不懂）→ R20 前先插一轮文案修复
- 试用发现的 P0 问题按 [04](04-MVP规划.md) 提交规范修，CHANGELOG 记口径

### 2.6 降级口径（凑不齐 3 个真人）

接受「2 真人 + 1 次自用深度走查」，但必须在 `docs/24` 文首写明降级口径与原因（沿用 [22](22-已知限制清单.md) 的诚实原则）。

---

## 3. R19~R21 · 混排文字攻坚（方案 D，M1.5 头号任务）

### 3.1 失败复盘：为什么三方案都败（[19](19-内容保真度审计.md) §6.1 / [22](22-已知限制清单.md) 限制 A）

| 方案 | 实测 | 失败原因 |
|---|---|---|
| ① 记父节点 `textContent` | 文字量 +6.6% | 父输出整句 + 子元素原位定位 → 同句渲染两遍、视觉重叠 |
| ② Range 逐段记矩形 + 绝对定位 | 差异像素 +16%（239763→277882） | 多行段落只渲染第一行，末字被裁 |
| ③ ② + `pre-wrap` 允许换行 | 仍 +16% | 断行点与原站不一致，`overflow:hidden` 裁掉溢出 |

**共同根因：试图用「若干个固定矩形」表达行内流式布局。矩形模型天然丢失断行、基线、行内对齐信息——补不回来。**

### 3.2 现状代码事实（2026-12-01 逐行实查，v2 新增）

这些事实决定了方案 D 的具体形态，全部标注了锚点：

| # | 事实 | 锚点 | 对方案 D 的含义 |
|---|---|---|---|
| F1 | 文字记录策略是「子元素不含文字才记直接文字」，混排节点 `node.text` 恒为空 | `capture/script.ts:208-225`（含三条踩坑注释） | 丢字的确切位置；flow 数据从此处切入 |
| F2 | 排版参数**已经在采**：font-family/size/weight/style、line-height、letter-spacing、text-align、white-space 全在 PROPS 白名单里 | `capture/script.ts:23-24` | flow 渲染不需要新增样式采集，直接消费 `node.style` |
| F3 | `SKIP_STYLE` 丢 position/top/left/display；`emitStyle` 恒定写 width/height；`declsOf` 会补 overflow:hidden | `codegen/transpile.ts:16,387,529-591` | flow 容器需要**新的发射路径**：width 保留、height 不发、overflow 不补 |
| F4 | 嵌套判定 `isNested` 与 flex 计划 `LayoutPlan.flex` 决定子节点进谁的 DOM 子树 | `codegen/transpile.ts:668-682`、`codegen/layout.ts:70-74` | flow 容器的行内子元素必须被认作 nested，否则会被拍平成 root 兄弟 |
| F5 | `layout:"absolute"` 路径（renderFlat）**必须与 D3 逐字节一致**——A/B 像素闸门的对照基线 | `codegen/transpile.ts:860-918`、`109-114` | flow 只在 flex 模式生效，absolute 模式零改动 |
| F6 | D4 已有 A/B 闸门脚本：同 job 出 out-abs/out-flex 各跑 verify 比 diffPixels | `scripts/ab-layout.ts` | flow 复用同一模式（§3.6），判据再加文字列 |
| F7 | `KAGE_IR_VERSION = "0.1"`，`irVersion: z.literal(...)`——**字面量校验**，改结构必须升版本 | `ir/schema.ts:3-4,132` | 加 flow 字段 = 升 0.2；旧 capture.json（jobs/ 与重放基线）会直接过不了新 schema，**读侧必须迁移**（§3.4） |
| F8 | `tokens` 开关当初只同步了 3 处调用点中的 2 处，`build-mobile` 被漏掉成了隐性限制 | `pipeline/index.ts:11-17`（教训原文）、`toTranspileOptions` | 新增 `flow` 选项同样穿过 3 处调用点，测试必须覆盖 build-mobile |
| F9 | 剪枝保文本节点（`node.text` 非空即不剪）；素材下载已是并发池 | `codegen/prune.ts:24-25`、`capture/assets.ts:83-176` | flow 子树不会被误剪；v1 的「下载串行」说法有误，R23 已改写 |
| F10 | 6 站回归集带 baseline 与容差，`npm run e2e <id>` 可单站跑 | `fixtures/regression.json` | GB 闸门的主判据跑法 |

### 3.3 方案 D：流式容器白名单（flow + absolute 混合模型）

**核心思想：不再用矩形拼行内排版，让浏览器自己排版。** 产物里「流式容器」自身仍是绝对定位的盒子（几何照旧精确），但其**内部**回归正常文档流：直译器把排版输入参数（字号/行高/字重/字距/对齐/宽度）写准，文字与行内子元素按原 DOM 顺序内联输出，断行交给浏览器。核心赌注：**同引擎 + 同字体（素材已本地化）+ 同宽度 + 同排版参数 ⇒ 断行与原站一致**。GA 闸门就是量这个赌注的胜率。

这与 D4 flex 收拢同一条思路：绝对定位是兜底形态，不是唯一形态。

### 3.4 数据结构（落成 schema，v2 新增）

#### capture.json / IR 新字段（`NodeSchema` 增量）

```ts
// ir/schema.ts · 0.2 新增（全部 optional：旧快照无此字段 = 不是 flow 容器）
const FlowRunSchema = z.union([
  z.object({ k: z.literal("t"), s: z.string().max(600) }),  // 文本段（保留原始空白，不 trim）
  z.object({ k: z.literal("n"), id: z.string() }),           // 行内子元素引用（指向 nodes 数组里的 id）
]);
const LineBox = z.tuple([z.number(), z.number(), z.number(), z.number()]); // x,y,w,h 文档坐标 1 位小数

// NodeSchema 增加：
flow: z.object({
  runs: z.array(FlowRunSchema),          // 有序 inline 序列（文档顺序）
  lines: z.array(z.array(LineBox))       // 参考数据：与 k:'t' 段一一对应的行盒（验证对账用，不驱动渲染）
    .optional(),
}).optional()
```

**设计取舍（写死避免实现时犹豫）**：

1. **runs 引用节点 id 而非复制子节点**——行内子元素（`a/code/span`）本来就各自是 nodes 数组里的节点（computedStyle 已采集），引用即复用，零冗余。F2+F9 保证样式与剪枝天然接上。
2. **lines 只做验证不做渲染**——渲染靠浏览器重排；行盒数据只供 T4 对账「行数是否一致」。这是与失败方案②的本质区别：矩形是**证据**，不是**布局指令**。
3. **文本段保留原始空白**——`"前面的文字 "` 的尾随空格决定与后随行内元素的间距，trim 会改变断行（方案③的教训之一）。
4. **每段行盒上限 50 行**——防一个变态长段落把 capture.json 撑爆（体积硬指标 ≤15%）。

#### IR 版本与迁移（F7 的落地）

```
KAGE_IR_VERSION: "0.1" → "0.2"
```

- schema 侧：`irVersion: z.union([z.literal("0.1"), z.literal("0.2")])`（读侧宽容）；
- 新增 `loadCapture(path)`：读 → 看版本 → 0.1 直接透传（flow 全 absent，语义等价）→ 按 0.2 校验。`transpile.ts:185` 的裸 `JSON.parse + as` 替换为它；
- 单测：`schema.test.ts` 加「0.1 旧快照可读可跑」「0.2 无 flow 字段节点合法」「flow runs 引用不存在的 id 报错」三组；
- e2e 的离线重放（旧 capture.json）迁移后必须原样通过——这就是回归护栏。

### 3.5 四步实施（每步含文件锚点与测试）

#### T1 采集端（1.5 天）

**改 `capture/script.ts`（注意：注入脚本必须是自包含字符串，这是文件头的硬规则）**：

1. **流式容器判定**（walk 内、拿到 cs 后）：
   - 自身 display 为 block / list-item，且 `overflow-x/y` 均为 visible；
   - 子孙全为文本节点或 computed `display` 以 `inline` 开头的元素（不用标签白名单）；
   - 子孙无 `position:absolute|fixed`、无 transform、无 float、无 columns；
   - 自身 rect 宽 > 0 且有直接文本。
2. **runs 构建**：walk 主循环里只做占位（`<元素, 顺序>`），**walk 结束后第二遍**用 `Map<Element, number>`（walk 时顺手记录 element→下标）回填 `{k:'n', id:'n'+idx}`——行内子元素的 idx 在其被 walk 时才分配，主循环内拿不到。
3. **lines 采集**：对每个文本段 `document.createRange().selectNodeContents(textNode)` → `getClientRects()` → 过滤零面积 → 加 scrollX/Y 转文档坐标 → 保留 1 位小数 → 截到 50 行。
4. **不动 F1 的保守策略**：`node.text` 的记录条件不变（flow 容器通常 `childHasText=true`，天然不重复记录）。

**产出物**：`scripts/flow-coverage.ts`（新）——输入 job 目录，统计「混排容器数 / 完整采到 runs+lines 的占比 / 行盒总行数 / capture.json 体积增幅」，输出一张表。**这就是 GA 闸门的量尺。**

**单测**：`flow-capture.test.ts`（新）——判定规则的表驱动用例（纯段落 ✓ / 含行内 ✓ / 含 absolute 子 ✗ / 含 float ✗ / overflow:hidden ✗ / display:flex 自身 ✗）；用现有 fixtures 跑第二遍回归。

#### T2 IR（0.5 天）

- `ir/schema.ts`：§3.4 的字段 + 版本迁移（上节已列）；
- `codegen/layout.ts`：`LayoutPlan` 增加 `flow: Map<number, FlowPlan>` 与 `flowRejects`、stats 增加 `flowContainers / flowRuns / flowChars`；新增 `planFlow(nodes, opts: { maxLevel })`，判定复用 T1 同一套规则（抽成共享函数放 `util`，采集脚本内联字符串版与 TS 版**语义同步**——用同一组表驱动用例钉住，防两份判定漂移）；
- **互斥规则**：被选为 flow 的容器从 flex 候选里剔除；flow 容器的子节点**不进** flex items 判定（叶子形态）；剪枝照旧（F9 文本节点天然保留）。

#### T3 生成端（2~3 天，渐进四级）

**改 `codegen/transpile.ts`**：

1. `TranspileOptions` 增加 `flow?: boolean`（**默认 false**——沿用 `tokens` 的上线纪律：先 A/B + e2e 双验证，再翻默认值）；
2. `renderNode` 新分支（`layoutPlan.flow.get(i) && options.flow`）：
   - 容器：`position:absolute` + left/top（照旧）+ `width: w` + **height 不发** + typography decls（`declsOf` 走 `injectOverflow:false / dropMargin:true / dropFlowProps:true`——F3 的三个坑全绕开）；
   - runs 渲染：`{k:'t'}` → `esc(s)` 原样输出；`{k:'n'}` → 渲染该子节点为行内元素：`resetDeclsFor` + 子自身 decls（无 position/无 width/height——新 `emitInlineStyle`），`renderExtraAttrs` 照用（`a` 的 href 保住）；
   - `data-flow` 属性盖章（id 透传），T4 对账与 fidelity 靠它定位产物段落。
3. `isNested` 扩展：flow 容器的行内子元素视为 nested（F4）；
4. `renderFlat` / `layout:"absolute"` **零改动**（F5 逐字节承诺）；
5. `pipeline/index.ts` 的 `toTranspileOptions` 透传 `flow`——**三处调用点全测**（build / build-mobile / all，F8 的教训写进测试名）。

**渐进四级，每级跑 A/B + e2e，像素分降 >1 分即停在该级不升级：**

| 级 | 范围 | 放开条件 | 风险 |
|---|---|---|---|
| L1 | 纯文本段落（runs 全是 `k:'t'`） | A/B 通过 | 低 |
| L2 | + 行内元素混排（`<p>文字<code>文字</code>文字</p>`） | L1 稳 | 中——限制 A 主场景 |
| L3 | + 嵌套行内（span 套 span） | L2 稳 | 中 |
| L4 | + 标题与锚点（`<h1>文字<a class=anchor/></h1>`） | L3 稳 + 锚点无定位 | 高 |

#### T4 验证端（1 天）

- `verify/fidelity.ts`：`ContentStats` 增加每 flow 容器的 `lineCount`（原站来自 capture.lines；产物来自对 `[data-flow]` 元素重跑 Range.getClientRects）；
- `scripts/fidelity.ts`：文字维度输出增加「行数一致率」列；`report.json` 文字口径注明「含行盒」（防口径假象，[19](19-内容保真度审计.md) 的分母教训）。

### 3.6 A/B 像素闸门（复用 D4 模式，F6）

新增 `scripts/ab-flow.ts`（克隆 `ab-layout.ts` 结构）：

```
用法：npx tsx scripts/ab-flow.ts jobs/xxx [...]
产物：out-flex（flow 关）vs out-flow（flow 开）
判据（三条全过才算这一级放开）：
  ① flow.diffPixels ≤ flex.diffPixels        —— 像素不退（D4 同款）
  ② flow.score   ≥ flex.score
  ③ 产物 textChars ≥ 原 textChars 的 90%      —— 文字净增（flow 特有，D4 没有）
表格加两列：textChars / linesMatch
```

**注意**：D4 的闸门只有像素判据；flow 的全部意义就是文字，所以 ③ 是主判据、①② 是护栏。两列都进 e2e 表。

### 3.7 硬指标（验收）

| 指标 | 现状 | 目标 | 测法 |
|---|---|---|---|
| vuejs 内页文字保留率 | 60%~67% | **≥90%** | `npm run fidelity -- vuejs-inner` |
| 6 站像素分 | 上表 baseline | **任何一站降幅 ≤1 分** | `npm run e2e` |
| 多行段落渲染 | 只渲染第一行 | **行数一致率 ≥90%** | ab-flow 的 linesMatch 列 |
| `capture.json` 体积 | — | **增幅 ≤15%** | flow-coverage 报表 |
| 旧快照重放 | — | **逐站原样通过** | 迁移后 `npm run e2e`（离线重放） |

### 3.8 止损 Gate（仿 [04](04-MVP规划.md) G1~G3，比验收线更重要）

| Gate | 时点 | 判据 | 不达标怎么办 |
|---|---|---|---|
| **GA** | T1 后 | 6 站流式容器覆盖率（完整采到 runs+lines 的混排段落占比）≥80%（`flow-coverage` 报表） | **停**。查采集：Range 在复杂容器下的盲区。同 G1 性质：数据不全别改算法 |
| **GB** | T3 每级后 | 任一站像素分降 >2 分 | 白名单回退一级；L1/L2 两级都不过 → 只保留 L1 |
| **GC** | R21 收官 | 文字保留率 ≥90% 且像素分不降 | ≥90% 过；75%~90% → flow 局限在正文段落（L1~L2），如实写进 [22](22-已知限制清单.md)；<75% → 回退整个方案，限制 A 改标「不计划」，按 [04](04-MVP规划.md) §7.2 评估窄形态 |

**GA 不达标还硬推，是这个方案最可能的死法（同 G1 教训）。**

### 3.9 风险与对策

| 风险 | 概率 | 对策 |
|---|---|---|
| 同引擎同字体断行仍不一致（字距亚像素累计） | 中 | lines 对账定位偏差段；必要时对疑似段回退 absolute（**逐段降级**，不是全有全无——这是三方案都没试过的中间态） |
| `Range.getClientRects` 在 transform/缩放容器下坐标失真 | 中 | 判定白名单直接排除（T1 条件已含） |
| 行盒数据膨胀 `capture.json` | 中 | 每段 50 行上限 + 只记矩形；硬指标盯 ≤15% |
| 外站 e2e 波动（±1~4 分，广告/懒加载）干扰 GB 判定 | 高 | **主判据用 fixtures 离线重放**（capture.json 落盘重放），外站为辅 |
| flow 与 flex 收拢 / 剪枝的交互踩踏 | 中 | 互斥规则进 `planFlow` 单测（T2）；flow 是叶子形态 |
| `flow` 选项漏传某调用点（F8 复发） | 中 | 三调用点 + build-mobile 各一条测试，测试名写明「tokens 教训」 |
| 行内元素含白名单外属性（行内 `position:relative` 锚点） | 中 | 判定阶段即排除（L4 之前不开） |

### 3.10 工作量

T1 采集 1.5 天 + T2 IR 0.5 天 + T3 生成 2~3 天（含四级渐进调阈）+ T4 验证 1 天 ≈ **5~6 天 + buffer 1 天**。

---

## 4. R22 · 评分节点级归因（1 轮）

**现状**：`report.json` 里 `style` / `structure` 恒为 null（`verify/report.ts:48-58` 注释原文：「属于下一轮」），热块（4×4 聚合）已有（`report.ts:31-39`）但没接到节点。

**做法（v2 具体化）**：

1. **归因计算**：对每个 hotspot（有 x/y/w/h/ratio），与 IR 节点 rect 求交——重叠面积 ≥ hotspot 面积 30% 的节点记为「嫌疑节点」，diff 像素按重叠比例分摊；
2. **三分类启发式**（可测、不猜）：
   - hotspot 中心**落在某个 kept 节点 rect 内** → `style`（盒子摆对了，里面画得不对）；
   - hotspot 中心**不在任何** kept 节点 rect 内 → `structure`（盒子缺了/挪了）；
   - 落在 risk 节点（iframe/canvas…）内 → `content`（不可还原，已有剔除逻辑，复用其判定）；
3. **落盘**：`VerifyReport` 增加 `attribution`（top20：`{ nodePath, tag, diffPx, category }`），nodePath 用 tag+domId/短类名链（`body>div#app>p.hero`）；`IssueCounts.style/structure` 从 null 换成真计数；
4. **单测**：合成 fixture——已知节点已知差异位置，归因必须精确到该节点（变异验证：挪 1px 判据必须变红）。

**验收**：example.com 与 vuejs-inner 的 report top5 归因，人工核对 3 处与肉眼判断一致。

**价值**：R24 建议卡的前置——不知道差在哪个节点，就给不出微调建议。

---

## 5. R23 · 性能轮（1 轮，v2 已修正手段）

**v1 勘误**：v1 写「资源下载并发化（当前串行）」——实读 `capture/assets.ts:83-176` 发现**下载已是 worker 并发池**。删除该手段，改为「先画像后优化」。

### 5.1 先画像（半天）

`meta.timings` 已存在（`ir/schema.ts:118`，capture.ts 各阶段回填）。R23 第一步把它拆细并打进 e2e 表：

| 分相 | 预期嫌疑（待数据证实） |
|---|---|
| navigate×2 | 双视口各自完整导航（1440 + 375），SPA 每次都要重放懒加载 |
| networkidle×2 | `capture.ts:178` 等待上限 12s，SPA 常等满 |
| autoScroll | people.com.cn 9318px 长页滚底触发懒加载 |
| fonts.ready + settle | 700ms 固定 settle ×2 视口 |
| extract×2 | 3000 节点级 evaluate ×2 |
| download | 并发池（已优化，预计不是主因） |
| screenshot×2 | 整页截图 |

**产出**：`npm run e2e` 表格加 timings 列 + 一篇分析记录。**没有这张表不开工优化**（同 GA 的逻辑：先量再改）。

### 5.2 再优化（按画像排序，候选手段）

| 嫌疑 | 手段 | 风险护栏 |
|---|---|---|
| networkidle 等满 | SPA 检测（资源数 > N）时上限 12s→5s，settle 加长补偿 | e2e 六站分数波动 ≤1 分 |
| 双视口重复导航 | 采集先做 DOM/资源 diff：两次导航间资源清单无变化时，第二次复用首次的资产下载 | 只省 download，不省渲染 |
| autoScroll 慢 | 步长自适应（视口×3 一跳）+ 懒加载触发后就停 | 破图数必须为 0（check-output） |
| 长页整页截图 | >16384px 时分块截图（视口高切片）+ pngjs 垂直拼接（依赖已有） | 差异像素为 0 |
| 跨域 `@font-face` | `capture/script.ts:331-352` 的 walkSheets 跨域抛错即跳过 → 改为 Node 侧抓 CSS 文本（urlguard 校验后）正则抽字体 URL，进 assets 管线 | 字体补抓后 diff 不升 |

**验收**：vitejs.dev 采集 ≤45s；构造 >16384px 本地长页 fixture 分块完整；字体补抓后重渲染 diff 不升；**所有口径数字（分数/保留率）不变**，变了必须记 CHANGELOG。

---

## 6. R24 · 自动修正「建议卡」（单轮，非自动改码）

[04](04-MVP规划.md) 砍掉清单里「自动修正循环 → M1.5 先做单轮样式微调」的兑现，但**第一版不做自动改代码**，做「建议」：

1. 消费 R22 归因 top5：对 `style` 类差异给参数化建议，数据来源 = 原站 computedStyle（capture.json 里有）vs 产物渲染实测（verify 时重测）：

```json
// out/suggestions.json（草案）
{
  "top": [{
    "nodePath": "body>div#app>p.hero",
    "diffPx": 1840,
    "category": "style",
    "suggestion": { "prop": "font-size", "current": "38px", "expected": "37px" },
    "howTo": "编辑 out/index.html 中 .text-hero 的 font-size"
  }]
}
```

2. 人在产物上确认后手工改（产物本来就是给人改的，[22](22-已知限制清单.md) §一·能做的）；
3. **验收**：差异最大的 2 站 top5 建议人工核对有效率 ≥60%；按建议改后该节点 diffPx 实测下降（闭环验证建议本身是对的）。

**自动应用（改代码）留到 M1.5 之后评估**——先证明建议是对的，再谈自动化。

---

## 7. M1 展望（占位，不展开）

React 分身 + 设计系统面板 + 多视口。三个前置：

1. M1.5 的 flow 模型稳定（否则 React 版同样丢字）；
2. 组件化语义重构完成（组件边界 = React 组件边界）；
3. D13 反馈闭环（用户确认「可改的 HTML」就是他们要的东西）。

届时按本篇格式单独出 `docs/NN-M1规划`。

---

## 8. 排期总表（v2：标注并行与依赖）

| 轮 | 任务 | 产出 | 验收 / Gate | 依赖 |
|---|---|---|---|---|
| R18 | D13 真人试用 | `docs/24-D13-试用记录`（届时创建） | 3 人 ≥2 人独立走通（降级口径见 2.6） | 无（**等真人期间可并行 R19**） |
| R19 | 混排文字 T1 采集 + `flow-coverage` 量尺 | `capture.json` flow 字段 + 行盒 | **GA**：覆盖率 ≥80% | 只依赖代码，不等试用结论 |
| R20 | T2 IR 迁移 + T3 生成（四级渐进）+ ab-flow | `mode:'flow'` + `scripts/ab-flow.ts` | **GB**：每级像素降幅 ≤2 分 | R19 |
| R21 | T4 行盒对账 + 文字口径升级 | fidelity 升级 + report 口径 | **GC**：文字保留率 ≥90% | R20 |
| R22 | 节点级归因 | report top20 归因 + style/structure 真计数 | 人工核对 3 处一致 | R21（report 结构一起动） |
| R23 | 性能轮 | timings 画像 + SPA ≤45s + 长页分块 + 字体补抓 | e2e 耗时减半，口径不变 | 无硬依赖，**人力富余可与 R22 并行** |
| R24 | 建议卡 | `suggestions.json` | top5 有效率 ≥60% | R22（归因是输入） |
| — | M1 规划 | `docs/NN-M1规划`（届时创建） | 三前置齐备 | 全部 |

每轮照旧：代码 + 单测 + 落地文档 + CHANGELOG 记笔（提交规范见 [CHANGELOG](../CHANGELOG.md) §五）。

### 8.1 开工清单（下一个人拿到就能干，v2 新增）

```
R19 第一天：
  1. ir/schema.ts     —— FlowRunSchema / LineBox / flow 字段 + KAGE_IR_VERSION 0.2 + loadCapture
  2. capture/script.ts —— walk 内判定 + runs 占位 + walk 后回填 + lines（Range.getClientRects）
  3. schema.test.ts    —— 0.1 可读 / 0.2 合法 / 引用悬空报错 三组用例
  4. scripts/flow-coverage.ts —— 覆盖率量尺（GA 的尺子）
  5. 跑 6 站 e2e（离线重放优先）—— 旧快照迁移后必须原样通过
```

---

## 9. 待确认决策（3 条）

| # | 决策 | 选项 | 推荐 |
|---|---|---|---|
| P1 | D13 凑不齐 3 人时 | A. 无限期等 / B. 2 真人 + 1 次自用深度走查 | **B**，docs/24 写明降级口径 |
| P2 | flow 白名单初版范围 | A. 只开 L1 / B. L1+L2 起步 | **B**——L2 正是限制 A 主场景，只开 L1 等于没修 |
| P3 | 建议卡形态 | A. Web 工作台屏内 / B. 先 JSON 落 report | **B** 先行，Web 屏 M1 再加（避免本轮范围膨胀） |

---

## 10. 交付清单

```
📦 本阶段交付物
- [ ] docs/24：D13 试用记录（3 份记录表 + 问题分级）
- [ ] IR 0.2：flow 字段（runs/lines）+ loadCapture 迁移 + 版本单测
- [ ] capture：流式容器判定 + 行盒采集 + flow-coverage 量尺（GA）
- [ ] layout：planFlow + 互斥规则 + flow stats
- [ ] transpile：flow 渲染路径（四级渐进）+ emitInlineStyle + data-flow 盖章
- [ ] scripts/ab-flow.ts：A/B 闸门（像素不退 + 文字净增双判据）
- [ ] fidelity：行数一致率 + report 文字口径升级
- [ ] report：节点级归因 top20 + style/structure 真计数
- [ ] R23：timings 画像 + SPA ≤45s + 长页分块截图 + 跨域字体补抓
- [ ] suggestions.json 建议卡
- [ ] docs/22 限制清单同步（限制 A 状态更新 / GB 回退结果）
```