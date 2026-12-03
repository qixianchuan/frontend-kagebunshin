# 第 46 轮（批次 4/5）：util + ir code review

> 日期：2026-12-03 · 轮次：46
> 范围：`packages/core/src/util/`（13 文件 955 行）+ `ir/schema.ts`（253 行）
> 方法：纯函数逐条构造边界输入实测 → 修 → 测试 → 变异
> 结论：**2 个真实缺陷**（1 并发串扰、1 递归爆栈入口）。

---

## 一、P1：`iterCssUrls` 生成器共用模块级正则，交错迭代互相踩游标

### 复现

```ts
const g1 = iterCssUrls("url(a.png) url(b.png) url(c.png) url(d.png)");
const g2 = iterCssUrls("url(x.png) url(y.png)");
// 交错消费
```

实测输出：

```
g1: a.png  g2: x.png  g1: b.png  g1: a.png  g1: b.png  g1: c.png  g1: d.png
```

- `g1` 产出 `a, b, a, b, c, d`（**重复且乱序**）
- `g2` **一个都没产出**

### 根因

生成器是**惰性**的：`yield` 把控制权交还调用方。原实现：

```ts
URL_RE.lastIndex = 0;
while ((m = URL_RE.exec(value)) !== null) { ... yield inner; }
```

`URL_RE` 是模块级共享实例。`yield` 期间另一个迭代器重置并推进了同一个 `lastIndex`，
两个迭代器就互相踩。注释里写了「每次遍历前必须重置」，但那只防住了**串行**调用，
防不住交错。

### 影响

- `checkRefs` 之类「先收集再用」的调用方不受影响（一次性消费）
- 但任何**嵌套/交错**用法（例如 A 的 url 解析过程中又解析 B 的 url）会静默出错：
  引用检查漏项 → 假绿。这正是 `cssurl.ts` 文件头声称要消灭的那类问题。

### 修复

每个生成器各自 `new RegExp(URL_RE.source, URL_RE.flags)`。正则实例很便宜，
换来彻底无共享状态。

---

## 二、P2：`loadCapture` 不校验 `parent` 环 → `transpile` 递归爆栈

### 复现

手改 IR 造一个 `parent` 自环（`node.parent === 自己的下标`），跑真实 `transpile`：

```
抛错: RangeError: Maximum call stack size exceeded
```

报错**完全看不出是「数据有环」**。而 `parent` 是「数组下标」的松约束，
IR 又是可手改、可跨进程传的中间产物。

### 影响

真实采集永远产出树，所以这不是日常路径；但它属于「**错误信息与真实原因无关**」的
一类问题 —— 与 `util/jobdir.ts`、`web/server.ts` 里已经修过的几次同类。

### 修复

在**读入口** `loadCapture` 加一次迭代式环检测（`assertNoParentCycle`）：

- 三色标记（未访问 / 在栈上 / 已完成），迭代而非递归，大图也不爆栈
- 出错时打印完整环路径：`节点 parent 存在环：0 → 0`
- 越界下标视为「无父」，不误报

---

## 三、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `cssurl.test.ts` 6 条（交错迭代 / 完整遍历 / 三种引号 / 重写 / 空 url / 外部判定）+ `schema-cycle.test.ts` 5 条 |
| 变异 1：`iterCssUrls` 改回共享正则 | **交错迭代用例红** |
| 变异 2：去掉环检测调用 | **3 条环用例红** |
| 变异 3：环检测只查一步（漏长环）| **3 节点环用例红** |
| 单测总数 | 663 → **674**（48 文件）|

---

## 四、审过无问题（附实测）

| 文件 | 结论 |
|---|---|
| `args.ts` | `--no-verify` / `--help` 列入布尔开关，不会吞掉下一个位置参数；`--flag --flag2` 时前者取 `"true"`。**已知限制**：不支持 `--key=value` 语法（仓库内无此用法，文档里也没有），失败模式是「解析成奇怪的键」，不静默、可诊断，本轮不改 |
| `url.ts` | 只放行 http/https；`file://` 给专门解释文案 |
| `urlguard.ts` | SSRF 白名单覆盖私有 IPv4/IPv6、localhost、映射地址；在 fetch **之前**拦截（有实测依据） |
| `cssguard.ts` | 拒绝 `{ } ; < > @` 与控制字符——这些本来就不是合法 CSS 值；实测 `16px}body{display:none}` 会被拦；inline 模式另有 `esc()` 转义引号，双层防护 |
| `border.ts` | 缺 style 字段时返回 0（与浏览器「style:none ⇒ width 计算值 0」一致），绝不 fail-open |
| `asset-error.ts` | 分类边界实测正确：404/403→external、408/429/5xx→transient、`指向本机已拒绝`→policy；`写盘失败`/`空响应`→unknown（按我方问题算，保守） |
| `alerts.ts` | 上限 200 但 **error 会挤掉最旧的 warn** 保留可观测性；`all` 返回副本 |
| `hash.ts` / `route.ts` / `jobdir.ts` / `pathsafe.ts` / `mime.ts` / `serve-target.ts` | 路径与哈希逻辑此前多轮已覆盖；`route.ts` 对 `..` / `%2F` 的产物名由 `safeRelPath` 二次兜底 |

---

## 五、教训

1. **生成器 + 模块级状态 = 隐形共享**。`lastIndex` 这类可变状态必须属于「每次迭代」，不能属于模块。
2. **注释写「必须重置」只能防串行**。并发/交错场景要的是「不共享」而不是「记得重置」。
3. **递归爆栈的错误信息毫无诊断价值**。能递归的数据结构，读入口就该查环。
