# Code Review 报告（R28）：本会话 R19~R27 累积改动

> 日期：2026-12-02
> 范围：`40bf519..HEAD`（9 个提交）+ 未提交的 review 修复
> 结论：**发现并修复 6 类问题（死代码 5 处 / 计分规则与注释不符 / 非法编码 500 / README 重复段 / 文档数字过期）**

---

## 1. Review 方法

| 检查项 | 手段 |
|---|---|
| 编译 / 类型 | `typecheck:all`（strict + noUncheckedIndexedAccess）|
| 死代码 | `tsc --noUnusedLocals --noUnusedParameters`（常态未开，review 时临时开）|
| 测试 | `npm test`（534 条）|
| 文档一致性 | `check-docs` + 人工核对 CLI 命令 / 硬数字 / 重复行 |
| 实质逻辑 | 逐个读 gap/transpile/archive/serve/cli 的关键函数 |
| 安全 | serve 路径穿越 + 非法编码注入 |

---

## 2. 发现的问题（按严重度）

### P1：`gap.ts` 完成度计分与注释不符（会掩盖碎化）

原代码：
```ts
const score = d.verdict === "inflated" ? 1 : Math.min(1, d.ratio); // 注释说「不奖励」
```
**注释写「不奖励」，代码给 1.0 满分** —— 这正是 R22 踩过的坑（SVG 碎化 3.8 倍被算满分 →
完成度虚高 95.8%）。当时只把那一个维度改成了 info，**根因没修**。

**修**：inflated 计 **0.9**（轻扣）。并把这段加权逻辑从 `diff()` 内部闭包**抽成纯函数
`computeCompleteness(dims)`** —— 原先是闭包，**无法单测**（这是可测性缺陷）。
补 5 条单测（含「inflated 必须 <100 分」），变异验证精确变红。

### P2：`serve.ts` 非法百分号编码返 500 而非 403

`safePath` 里 `decodeURIComponent("%")` 会抛 `URIError`，落到外层 catch → 500。
实测 `/%`、`/%E0%A4%A` 都返 500（应 403，因为这是坏请求不是服务器故障）。

**修**：`decodeURIComponent` 包 try-catch，失败返 null → 403。补测试覆盖 3 种非法编码。

### P3：README 快速开始段落严重重复 + 缺 health

`diff` 出现 **4 次**、`serve` 3 次、整段「扒源码」块重复 2 次（我前几轮用 Python 追加时
反复命中同一锚点造成的）。且 **`kage health` 命令在 help 里有、README 没有**。

**修**：整段重写为一份干净的「扒源码 → 内化」块，补齐 health 两个用法。
用脚本扫全文档连续重复行确认清零。

### P4：文档单测数过期（528 → 534，28 → 33 文件）

review 中加了 6 条测试，README / docs/23 的数字没跟上。`check-docs` 抓到了（这正是它的价值）。
**修**：README 两处 + docs/23 一处。

### P5：死代码 5 处（本会话引入）

| 文件 | 死代码 | 来源 |
|---|---|---|
| `archive.ts` | `shortHash`（import 未用）| R20 改镜像路径后遗留 |
| `archive.ts` | `extFromUrl`（整函数无调用）| 同上，镜像路径后不需要扩展名推断 |
| `cli.ts` | `transpile`（import 未用）| 早期遗留 |
| `cli.ts` | `CaptureResult`（type 未用）| R19 换 loadCapture 后遗留 |
| `health.ts` | `readFileSync`（import 未用）| R27 自写时多引 |

**修**：全部删除。`extFromUrl` 是整函数，删 20 行。

### P6：`health.ts` 死字段 `score: 0`

`HealthRow.score` 永远是 0（health 不跑像素），但字段暴露出去会让调用方误以为「像素分是 0」。
**修**：删除字段 + 注明「要看像素分用 e2e / verifyJob」。

---

## 3. 已审但判定「不改」的

| 项 | 判定 |
|---|---|
| D4 时期遗留死代码 6 处（layout/transpile 的 px、tokenvars 的 COLOR_PROPS 等）| **不在本次范围**（本会话之前），改动需谨慎，记录为技术债 |
| `emitInlineStyle` 每循环创建数组 | 微优化，不值得动 |
| `diff` 命令 JSON.parse 无 try | CLI 层异常会被顶层捕获打印，可接受 |
| `archive.ts` worker 里 `new URL` 无 try | 队列 URL 都来自真实请求，极少非法；加 try 会掩盖问题，暂不加 |

---

## 4. 本轮 review 的修复验证

| 项 | 结果 |
|---|---|
| 单测 | 528 → **534**（+5 完成度 +1 非法编码）|
| typecheck | 全绿 |
| check-docs | 6/6 |
| 死代码（本会话文件）| 清零 |
| 变实验证 | inflated 改回 1.0 → 完成度测试变红 |
| 全文档重复行 | 0 处 |

---

## 5. 一条反思

**「注释与实现不符」是最难发现的 bug 类型之一** —— 编译器不管，测试如果没覆盖到就给不出信号，
而读代码的人看到注释会放心。这次 `score = 1`（注释写「不奖励」）就是典型：
R22 我当时「以为改了」，其实只改了表面（把单个维度标 info），根因的计分规则没动。

**教训：改规则类代码时，要么补一条断言该规则的测试，要么别声称「改了」。**
