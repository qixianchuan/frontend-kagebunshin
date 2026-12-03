# 外部资料评估：website-rebuild.zip 与 `frontend-kagebunshin` 的关系

> 日期：2026-12-03 · 轮次：51（外部资料评估）
> 输入：`C:\Users\ASUS\Desktop\code\website-rebuild.zip`（929,809 字节 / 138 文件 / 解压 1.98 MB）
> 结论：**不是可直接复用的代码,是「同题目、反解法」的方法论资产。建议按 4 项立即吸收、2 项进路线图、其余不碰。**
> 定位：本篇只做评估与取舍,不改动任何生产代码。

---

## 一、它是什么（先定性,避免误判为「现成组件」）

`website-rebuild` 是一个 **Agent Skill 包**（`SKILL.md` + `references/` + `scripts/` + `tools/`），
主题是「**获奖创意类网站（Awwwards 风格 WebGL / 滚动叙事 / 作品集站）的 1:1 保真复刻**」。

| 组成 | 体量 | 性质 |
|---|---|---|
| `SKILL.md` | 293 行 | 门面：适用范围判级、六条「宪法级」纪律、M0~M(n+1) 工作流 |
| `references/` | 23 篇 / 6,115 行 | 方法论主体。每篇一个专题 + `case-studies/` 逐事故复盘（23 篇案例）|
| `scripts/` | 76 个 `.mjs` / 15,909 行 | 可执行管线：镜像爬虫、CDP 补录、像素对拍、flight 解码、各类 `verify-*` 门 |
| `tools/` | 15 个 `.mjs` / 2,189 行 | 后处理：反混淆美化、模块命名、静态装配 |
| `assets/templates/` | 2 篇 | `engine-notes.md` / `rebuild-plan.md` 模板 |

**关键定性**：这是一套**方法论 + 工具链**,不是库。它的价值不在「能 import 什么」,
而在**它把「怎么证明复刻是对的」这件事做到了工程级**——而这恰好是咱们项目最缺的部分。

### 1.1 它的工作流（与咱们的对照）

| 它的阶段 | 做什么 | 咱们的对应物 |
|---|---|---|
| Step 0 指纹侦察与范围门 | 判 A/B/C/D/X 类,**判不出来不许开工** | 无（直接 try capture,失败才报错）|
| M0 镜像取证 | BFS 全量镜像 + CDP 补录 + manifest 账本,**GAP=0** | `archive`（抓 outerHTML + 资源）|
| M0.5 断网跑通 | 零 404 / 零控制台错误 / 零外联 | `check-output`（部分覆盖）|
| M1 逆向建坐标系 | `_pretty` 展开 + 行号可循 + `engine-notes` 先于任何代码 | 无（咱们不做逆向,走「几何反推重建」）|
| M2+ 严格溯源移植 | 逐行移植,**每步有源行号** | `transpile`（按 computed style 重建,不读源码语义）|
| M(n-1) 对拍验收 | 五类门（字节/像素/数值探针/CLEAN/零外联）| `verifyJob`（像素）+ `health`（内容保真）|
| M(n) 收口 | 冷头评审 + 版权取证 + **呈交用户决定** | 无版权流程 |

**一句话**：**同一个题目,两种解法。** 它走「读源码 → 逐行移植 → 字节级对拍」,咱们走「读渲染结果 → 几何重建 → 像素对拍」。
它的解法重（6 周→1 天收敛,但仍是重武器）,咱们的解法轻（任何静态站几十秒出一份）。

---

## 二、它对咱们项目的 6 条直接价值（按可落地性排序）

### ① ⭐⭐ 「门的十种失效模式」——这是全包最有价值的一篇

`references/gate-failure-modes.md` 系统总结了「**门全绿但产物确实坏了**」的十种形态。逐条对照咱们的 `verifyJob`：

| 它的失效模式 | 咱们是否中招 | 证据 / 说明 |
|---|---|---|
| §1.1 门只断言想到的字段 | **部分** | 咱们按 `report` 的固定字段比,没有「并集全量比对」|
| §1.2 门对「驱动没生效」是盲的 | **中招** | 见下方 ①-A |
| §1.7 冻结使子系统对门隐身 | **中招** | `NO_ANIM_CSS` 注入 `animation:none` + `transition:none` → **所有动画/过渡驱动的效果两侧同时消失,差分为 0,以「通过」呈现**。咱们的克隆**永远不含滚动动画的中间态** |
| §1.8 全部的门拍在同一状态 | **中招** | 咱们只测「settle 后的静态首屏」,页面若有菜单展开/标签切换等状态,**零覆盖**,且报告不写这句 |
| §1.10 门把差异所在区域扣掉了 | **⚠ 需警惕** | 咱们有 `unrecoverable` 蒙版机制（`verify.ts:263-275` + `score.ts` 的 `judgeable`）,把 canvas/iframe 等区域从分母剔除。**机制本身合理（注释有实测依据）,但它必须遵守它的纪律：扣掉多少面积要如实报告,且被扣区域要有独立的存在性断言**。当前 `report` 里有 `judgeable` 比例,方向是对的 |

**①-A 具体到咱们的代码**：`scripts/check-output.mjs` 与 `verifyJob` 都没有验证「页面确实处于被测状态」。它的 `§1.8.3` 给了一条极低成本的对策：**门必须报出「它在哪里测的」**。咱们的 `report.json` 现在有 `docHeight`/`regions`,但没有明确的「measured at（滚动位置 + 视口 + 等待条件）」一行。

### ② ⭐⭐ 「确定性协议」——咱们几乎完全缺失

`references/determinism.md` 的核心：**byte-equal 对拍的前置条件是「单侧连续两次必须一致」**,否则后面所有比较都是噪声。

**咱们的现状（实测）**：

```
同一克隆产物渲染两次：
第一次: score=98.9  diffPixels=49538  total=4425120
第二次: score=98.9  diffPixels=49538  total=4425120
→ 同侧两次完全一致 ✓
```

**好消息**：在「静态产物」这一侧,确定性是成立的（因为产物已是纯静态 HTML+CSS,无 JS 运行时）。
**坏消息**：这个结论**没有任何自动化守门**。任何人改一次 `verify.ts` 的截图参数,都没人会发现确定性被破坏。它的做法是把这个自检写成门（`verify-fresh.mjs` 同理）。

### ③ ⭐⭐ 「检查者不能是生产者」——咱们有一处违反

它的 `§2.1.2` 是硬纪律：**门永远不许 import 生产它所审计之物的模块**。

实测咱们的代码：

```
packages/core/src/verify/health.ts:2  import { transpile } from "../codegen/transpile";
```

`health` 是「门」,却直接 import 了生产模块。它的论点是：这样门会用「生产者的实现」去验证「生产者的产物」,一旦实现有系统性偏差,门跟着一起偏——**门失去独立性**。
这是**真的、可修的一处架构问题**（`health` 应该调 CLI/pipeline 层,而不是内部 import 生产函数）。

### ④ ⭐ 站点判级与「拒绝要解释」

它的 Step 0 判级体系（A/B/C/D/X + 二维判定表 + 三判据防误判）解决了一个咱们**完全没有**的问题：**开工前先判断「这站能不能做」**。

咱们现在是「先 try,失败再说」。代价是：用户贴一个需登录的站、或纯 Canvas 站,咱们跑到一半才发现,然后给一个技术性报错。
它的做法是**先分类,再决定**：D 类（服务端行为为主体）直接拒绝并解释原因；C 类（声明式框架）明确说「这是另一门手艺」。

**这条对咱们产品化很有用**——「能不能做」的判断应该前置,并给出**可解释的拒绝理由**,而不是跑完才知道。

### ⑤ ⭐ 「陈旧产物的绿灯是过期的」——咱们有一处真实风险

它的 `§1.9`：**链条上只要有一步没重跑,整条链的绿灯就可能是过期的**。

实测咱们：

```
jobs/ 下有 460 个任务目录,其中 371 个带 out/ 产物
scripts/check-output.mjs 会遍历「全部」371 个
```

这意味着：`npm run check-output` 的绿灯里,混着**几个月前用旧版 `transpile` 生成的产物**。
好消息是 `npm run e2e` 是每次真采集（不扫旧目录）,所以**回归门是新鲜的**;
风险在 `check-output` 这个「产物健康检查」——它的结论对**当前代码**的证明力被旧产物稀释了。

### ⑥ ⭐ 「有意偏差必须登记」——咱们有这个文化,但没有载体

它的宪法第 5 条：**没登记的差异一律视为 bug**。咱们的实证都在注释里（如「实测 vuejs 191/1003 个节点中招」）,但没有一张**偏离台账**。
它的 `beyond-the-rebuild.md` 更进一步：把「变红的门」当台账用,逐条记「源站怎么做 / 我改成什么 / 为什么」。

---

## 三、不能直接用的部分（必须说清楚,免得误期待）

| 项 | 为什么用不了 |
|---|---|
| `scripts/` 全部 76 个（15,909 行）| 依赖 **CDP + POSIX 进程组 + `ps`**,自述「Step 0 之后全部 POSIX-only（macOS/Linux/WSL）」。咱们是 Windows + Playwright,而且**解法不同**（它读源码,咱们读渲染）|
| `mirror-site.mjs` / `wayback-mirror.mjs` | 镜像级全站爬取,与咱们的「单页几何重建」是两条路线;**但 X 类「死站抢救」思路值得单独评估**（见 §五）|
| `flight-decode.mjs` / `rsc-reconstruction.md` | Next.js RSC flight 流逆向,**完全超出咱们的能力边界**（咱们不做 RSC 重写）|
| `lib/tokens.mjs`（acorn token 流比对）| 用于「美化后字节仍等价」的校验;咱们不美化源码,无用 |
| `tools/` 15 个 | 反混淆/模块命名,服务于「源码化」阶段;咱们不产出源码 |
| `legal-and-deploy.md` 的具体条款 | 面向「公开部署别人的获奖站」,法务框架比咱们所需的重得多;**但它的「呈交原则」值得抄**（见 §四-3）|

---

## 四、建议：4 项立即吸收,2 项进路线图,其余不碰

### 立即吸收（已在第 51 轮全部落地 ✅）

> 下面是评估时列的 4 项。**这 4 项已在本轮全部实施并验证**（不是建议清单,是完成记录）。
> 改动：`verify/report.ts`（加 `measuredAt` 类型）、`verify/verify.ts`（抽 `doRender` + 确定性自检）、
> `verify/health.ts`（改走 `pipeline.runBuild`）、`scripts/e2e.ts`（开确定性门）、
> 新增 2 个测试文件（`verify-measuredat.test.ts` / `gate-independence.test.ts`）。

**1. ✅ 给 `verifyJob` 的报告加 `measuredAt`**（已实施）
   - 落了什么：`report.json` 新增 `measuredAt: { viewport, docHeight, settleMs, fullPage, unrecoverableRatio }`
   - settle 抽成常量 `RENDER_SETTLE_MS`,由「实际等待」与「报告自报」共用一个值,杜绝两处不一致
   - `unrecoverableRatio` = 不可还原蒙版剔除的面积占比（「扣了多少必须如实报」,§1.10）
   - 测试：`verify-measuredat.test.ts` 断言四个字段都是有效数,且 `docHeight > 0`（变异：改恒 0 → 红）

**2. ✅ 给 `verifyJob` 加 `determinismCheck`**（已实施）
   - 抽 `doRender()`：主比对与自检走**完全相同**的视口/等待/截图参数,否则测的不是同一件事
   - 做法：同一产物渲染两次,**两张渲染图直接互比**(不是各自与原站比),差异必须为 0
   - `VerifyResult.determinism` 回传 `{ pass, firstDiffPixels, secondDiffPixels }`
   - `scripts/e2e.ts` 已开启：`pass=false` 时**直接 throw 让 e2e 红**,而不是当成一个好看的分数
   - 实测：`example` 站 e2e 全绿（两次渲染 0 像素差）;变异：`pass` 恒 false → 测试红

**3. ✅ 修 `health.ts` 的门-生产者耦合**（已实施）
   - `import { transpile }` → `import { runBuild } from "../pipeline"`,走与 CLI/Web 同一条编排路径
   - 新增 `gate-independence.test.ts`：**结构断言**扫描 `verify/` 下所有文件的 import,
     出现 `from "...codegen/..."` 即红（这是架构约束,行为测不出来,只能扫源码）
   - 变异：把 health 改回 import 生产者 → 2 条断言红

**4. ✅ 登记「冻结盲区」与保真度口径边界**（已实施,见 `docs/61`）
   - 新增 `docs/61-保真度口径边界.md`：明确写清「**98.5 分只证明静态首屏像,不证明动画/交互状态像**」
   - 根因：`NO_ANIM_CSS` 注入 `animation:none` + `transition:none`,把动画/过渡两侧同时冻掉 ——
     对称缺席,差分恒 0,以「通过」呈现（§1.7）
   - 该文档同时是「口径登记」：以后谁拿分数做承诺,先读这一篇

### 进路线图（有价值但不是现在）

**5. Step 0 式「可做性预判 + 可解释拒绝」**
   把「需登录 / 纯 Canvas / 服务端渲染为主体」的判定前置,给出分类与理由,而不是跑完报错。

**6. X 类「死站抢救」（走 Internet Archive）**
   它的 `wayback-mirror.mjs` 思路（CDX 索引 + 时间窗 + `id_` 原始字节）对咱们有参考价值——咱们的 `archive` 现在只能抓活站。**但这是新产品能力,不是 code review 级别的事。**

### 不碰

`scripts/` 与 `tools/` 的代码（平台与路线都不匹配）、`flight`/`RSC` 路线（超边界）、
`legal-and-deploy.md` 的具体条款（咱们已有自己的 `docs/01 §11 风险与合规`）。

---

## 五、它和咱们是「互补」还是「竞争」

| 维度 | website-rebuild | frontend-kagebunshin |
|---|---|---|
| 目标站 | 获奖创意站（WebGL/滚动叙事）| 通用静态站（文档站/企业官网）|
| 方法 | 读源码 → 逐行移植 | 读渲染 → 几何重建 |
| 工期 | 6.5 周 → 1 天（收敛后仍是重武器）| 几十秒 |
| 产物 | 可读源码工程（L3）| 纯静态 HTML+CSS |
| 保真证明 | 五类门 + 字节级对拍 | 像素分 + 内容保真 |
| 平台 | POSIX（macOS/Linux/WSL）| Windows + Playwright |
| 法务 | 一整套（逐资产取证 + 呈交）| 一句「仅供学习/自有迁移」|

**判断：互补,不是竞争。** 它覆盖咱们做不到的「重站」,咱们覆盖它做不了的「快、轻、Windows」。
**但它真正该被吸收的不是工具,是「怎么证明自己对」的这套纪律。**

---

## 六、一句话结论

> 这份 zip 不是能直接装的零件,而是一份**把「复刻的正确性如何被证明」写到工程级的方法论文献**。
> 咱们项目的产物质量已经不错（98.5 分、686 个单测）,但**「证明」的严谨度比它低一个档次**——
> 它十种门的失效模式里,咱们至少中了 **3 条**（驱动无效盲区 / 冻结盲区 / 状态零覆盖）,另有 1 条架构违反（门 import 生产者）。
> **最划算的动作是按 §四 的 4 项做掉,成本约 1 个工作日,能补上「门可信度」这块最短板。**

---

## 七、参考

- 解压位置（临时）：`<临时目录>/wr/website-rebuild/`
- 关键篇目（按价值排序）：`references/gate-failure-modes.md`（493 行）、`references/determinism.md`（424 行）、`references/verification-gates.md`（493 行）、`references/scope-and-fingerprint.md`（263 行）、`references/beyond-the-rebuild.md`（64 行）
- 它的版本：`metadata.version: 0.3.22`
- 本篇所有「咱们现状」结论都附了取证命令或文件行号,可复现核对
