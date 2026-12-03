# 第 49 轮（批次 7/7）：cli + capture/script + index code review

> 日期：2026-12-03 · 轮次：49
> 范围：`cli.ts`（565）+ `capture/script.ts`（606）+ `pipeline` 已在上批、`index.ts`（导出层）
> 补漏说明：批次 1 只审了 capture 下 7 个文件中的 6 个（**漏了 script.ts**），cli 也一直没审。
> 本轮补齐，并完成全部源码覆盖。

---

## 一、P2：有值开关会吞掉位置参数，错误信息误导

### 复现

```bash
kage capture --settle https://example.com
→ ✖ 缺少 URL。用法：kage capture <url>
```

`parseArgs` 的旧逻辑：`--settle` 的下一个词不是 `--` 开头，就当它的值。

```json
{"cmd":"capture","rest":[],"flags":{"settle":"https://example.com"}}
```

URL 被吃成 `settle` 的值 → `rest` 为空 → 报「缺少 URL」。

### 影响

错误信息与真实原因（参数解析）**完全无关**。这正是 `args.ts` 文件头注释声称修过的
问题（「`--no-verify` 把 URL 吃成它的值」），但当时只给 `--no-verify` / `--help`
打了布尔标记，**「有值开关」这一侧没处理**。

### 修复

引入 `VALUE_FLAGS` 表（out / channel / viewport / mobile / settle / name / port / …）：

- 有值开关**只接受**「不像开关、也不像 URL」的下一个词
- 缺值（或下一个是 URL/其它开关）时记为 `"true"`，交给命令层的
  `parseMs` / `parseViewport` / `requireUrl` 报**可行动**的错误
- 未知开关保持旧行为（向后兼容）
- `--tokens` / `--flow` 加入布尔表（它们本就接受可选 `true/false`）

修复后：

```
kage capture --settle https://example.com
→ ✖ --settle 需要一个毫秒值，例如 --settle 700
```

错误直接指向真正的问题。

---

## 二、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `args.test.ts` +5（URL 不被吞 / 正常取值 / port+name / 布尔开关 / 未知开关兼容）|
| 变异 1：移除 `VALUE_FLAGS` 分支 | **`--settle <URL>` 用例红** |
| 变异 2：`VALUE_FLAGS` 也接受 URL | **同上用例红** |
| 真实 CLI 复核 | 报错从「缺少 URL」变为「`--settle` 需要一个毫秒值」|
| 单测总数 | 681 → **686**（49 文件）|

### 一次自己的失误

我用 `cat >>` 追加测试时，在**不存在的路径**上创建了一个空 `cli.test.ts`，
导致 vitest 报 `No test suite found`。已删除（HEAD 里本无该文件），并核对
`git show HEAD` 与工作区的 `it()` 数量，确认没有覆盖既有测试（只有 `args.test.ts` 从 7 增到 12）。

---

## 三、审过无问题（附实测）

### `capture/script.ts`（注入浏览器，606 行）

| 检查 | 结论 |
|---|---|
| 一次性返回整棵树 | 注释明确「绝不在 Node 侧 for 循环 evaluate」（3000 次跨进程往返会让单页跑到 5 分钟）|
| `text-decoration-line` | **已在 PROPS 白名单内**；实测 apple 247 个 `<a>` 中 3 个采集到 `underline` —— 说明字段确实生效，`transpile` 的 `resetDeclsFor` 注释里「白名单里没有」已过时（`<a>` 的无条件下划线归零仍安全，因为真实值会覆盖）|
| 直接文本 vs textContent | 用直接文本子节点（`textContent` 会让文字量膨胀 4.3 倍：109523 vs 25603 字）|
| 伪元素/行内流 | `PSEUDO_PROPS` 独立白名单；flow runs 保留原始空白（尾随空格决定间距）|

> 说明：`transpile.ts` 里那句过时注释本轮**未改** —— 它描述的机制（无条件 `text-decoration:none`
> 再由真实值覆盖）仍然正确，只是「白名单里没有」这半句不准。改动它属于纯文档微调，
> 会牵动 3 处既有注释的一致性，留作下次一并处理；不影响行为。

### `cli.ts`（565 行）

| 检查 | 结论 |
|---|---|
| `parseViewport` | 拒绝 `0x0`（实测 0 宽时页面按最小宽度布局，rect 与 scrollWidth 不一致）；格式错给示例 |
| `parseMs` | 拒绝 `NaN`/负数；`--settle` 缺值给出示例 |
| `parseTokens` / `parseFlow` | 只接受 true/false，其它值报错（不静默回落）|
| `--layout` | 非法值报错而非静默回落（A/B 对照结论依赖它，静默会得到假对照）|
| `requireUrl` | 走 `checkCaptureUrl`（只放行 http/https）|
| `serve` | 站点根不存在时报错而非白起服务；端口范围校验 |
| `summarizeCapture` | 用 `CaptureResultSchema.safeParse` 而非裸 parse，且逐条打印 issue |

### `core/index.ts`（导出层）

汇总导出无重复、无遗漏关键 API（`planRegions` / `computeScore` / `compareToIR` / `extractDesignSystem` 等）。

---

## 四、七批总账（全部源码已覆盖）

| 批次 | 范围 | 缺陷 |
|---|---|---|
| 1 | capture（除 script）| MIME 双份维护 → 单一来源 |
| 2 | codegen | 产物 `href/src` 无协议白名单（`javascript:` 可执行）|
| 3 | verify | 移动端 WARN 降级桌面 FAIL（假绿）+ refs 查询串假红 |
| 4 | util + ir | 生成器共用正则串扰 + `parent` 环致爆栈 |
| 5 | web + scripts | `/api/jobs` 泄漏绝对路径 |
| 6 | distill + pipeline | 圆角/阴影令牌重名致丢令牌 + 编排字段缺口 |
| 7 | cli + script + index | 有值开关吞位置参数（错误信息误导）|

**合计 8 个实质缺陷**，单测 **644 → 686**（49 文件）。

---

## 五、教训

1. **「修过同类问题」不代表修干净**。`args.ts` 注释写着修了「开关吞 URL」，但只修了布尔开关一侧。
   修一类问题时，要把「同类」穷举完（布尔 / 有值 / 未知三类）。
2. **参数错误必须指向参数**。报「缺少 URL」而真实原因是「`--settle` 吃掉了 URL」，
   排查成本远高于直接说「`--settle` 需要毫秒值」。
3. **写测试前先确认目标文件是否存在**。`cat >> 不存在的路径` 会静默创建空文件，
   vitest 报的 `No test suite found` 反而掩盖了真正的问题。
