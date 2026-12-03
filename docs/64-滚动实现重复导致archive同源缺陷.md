# 第 54 轮：同一个 bug 在另一个模块里还活着

> 日期：2026-12-03 · 轮次：54
> 起因：上一轮（R53）修了 `capture` 的滚动容器识别；本轮按「同类实现是否还有第二份」去查
> 结论：**`archive` 里有一份**，而且是完全相同的缺陷。已收敛成唯一实现并加结构断言。

---

## 一、怎么发现的

R53 的教训写在文档里：*「同一个能力两处实现必然漂移」*。
于是本轮直接拿这句话去搜自己的代码 —— **`autoScroll` 出现了两次**：

```
packages/core/src/capture/capture.ts   async function autoScroll(page)   ← R53 修过
packages/core/src/capture/archive.ts   async function autoScroll(page)   ← 没修
```

`archive.ts` 里那份和修之前的一模一样：

```ts
const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
for (let y = 0; y < height; y += step) { window.scrollTo(0, y); ... }
```

### 实测确认它也是坏的

```
archive autoScroll 内层站: 滚前 20 项 → 滚后 20 项（应增长）
```

**同一个缺陷，两个产品线各中一次。** R53 只修了 capture，archive 依旧丢内容。

---

## 二、修法：不是复制粘贴，是消除重复

最省事的做法是把修好的实现复制到 archive。**但那正是这个 bug 的成因** ——
它就是在「另一处也有一份」的状态下活到了现在。

所以改成**抽出唯一实现** `packages/core/src/util/scroll.ts`：

```ts
export async function autoScrollFully(page: Page): Promise<ScrollResult>
```

| 模块 | 改动 |
|---|---|
| `capture.ts` | 删除本地 `autoScroll`，改为 `import { autoScrollFully as autoScroll }` |
| `archive.ts` | 删除本地 `autoScroll`，改为直接调用 `autoScrollFully` |
| `util/scroll.ts` | 新增（含完整的「找滚动容器」三段逻辑 + 字符串 evaluate）|

顺带把 archive 的「无滚动对象」也接进它的 `warnings`，与 capture 的 alert 行为对齐。

实际输出效果（archive 单屏页）：

```
⚠ 提示 1 条：
  · 页面没有可滚动区域：若是单屏页属正常；若原站需滚动才出内容，归档可能只含首屏
```

---

## 三、加一条「防复发」的结构断言

修好之后最重要的事不是相信它，而是**让「再长出一份」这件事被测出来**。
`gate-independence.test.ts` 新增 2 条：

| 断言 | 内容 |
|---|---|
| 不得各自定义 | `capture/capture.ts` 与 `capture/archive.ts` 里不得出现顶层 `async function autoScroll` |
| 唯一实现合规 | `util/scroll.ts` 必须导出 `autoScrollFully`，且必须用**字符串形式** evaluate（传函数会踩 `__name` 坑）|

这类断言属于「架构约束」——行为测试测不出来（复制一份也能跑通），只能扫源码。

---

## 四、验证

| 项 | 结果 |
|---|---|
| 单测 | 713 → **716**（54 文件）|
| 变异 1：让 archive 重新定义 `autoScroll` | **结构断言红** |
| 变异 2：把 `util/scroll.ts` 改成传函数 evaluate | **唯一实现断言红** |
| 实跑 archive | 正常产出 + 正确上报「无可滚区域」|
| e2e | vuejs-inner PASS（Δ=0）|
| `npm run check` | 全绿 |

---

## 五、教训

1. **修完 bug 要问「这行代码还有没有第二个副本」**。本轮就是靠上一轮自己写下的那条教训去搜，
   十分钟就找到了 —— **上一轮的知识直接变成了这一轮的工具**。
2. **复制修复 ≠ 修复**。复制只是在两份之间同步一次，下一次改动又漂移。唯一解是收敛。
3. **结构断言是「防止退化」最便宜的武器**。行为测试不可能枚举「代码结构可以有几种坏写法」，
   但一条 grep 式断言可以。
4. **两处实现在「都坏」时最难发现**：因为两者行为一致，任何对比测试都会通过。
   只有逐处单独验证才会暴露 —— 本轮就是单独测 archive 那份才发现的。
