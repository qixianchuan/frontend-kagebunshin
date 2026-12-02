# 第 42 轮：SSE 断线续传 —— 已最新的客户端不该再收一遍

> 日期：2026-12-03 · 轮次：42
> 范围：`packages/web/src/server.ts` 的 `/api/jobs/:id/events`
> 方法：读实现 → 起服务注入假任务 → 用不同 `Last-Event-ID` 实测 → 修条件 → 5 条契约测试 → 变异

---

## 一、承诺与实现

前端注释写着：

> **断线能续**：SSE 用 Last-Event-ID 增量拉取（浏览器 EventSource 自动带）。

服务端补发逻辑：

```ts
const lastId = Number(req.headers["last-event-id"] ?? "-1");
let sentLatest = false;
for (const ev of job.events) {
  if (ev.seq > lastId) {
    writeSse(res, ev.seq, ev.payload);
    if (ev.seq === job.seq) sentLatest = true;
  }
}
// 只有「补发里没包含当前最新状态」时才补推一次
if (!sentLatest) writeSse(res, job.seq, snapshot(job));
```

注释还说：

> 实测问题：无脑再推一次当前快照会导致同一个 seq 出现两遍。

但条件里**漏了 `lastId` 判断**：客户端已经收到 `seq=3` 时，循环不发任何事件，
`sentLatest` 仍是 `false`，于是又推一遍 `seq=3` —— 正是注释声称已经修掉的问题。

---

## 二、实测

注入一个 `seq=3`、缓冲 `[1,2,3]` 的任务，分别用三种 `Last-Event-ID` 读流：

| 客户端状态 | 收到 | 期望 |
|---|---|---|
| 全新订阅 | `[1,2,3]` | `[1,2,3]` ✓ |
| `Last-Event-ID: 2` | `[3]` | `[3]` ✓ |
| `Last-Event-ID: 3`（已最新）| `[3]` | `[]` ✗ **重复** |

重复渲染本身幂等，但会浪费一次事件、让前端 `seq` 计数出现重复，
并让「增量续传」的语义不可信。

---

## 三、修复

```ts
if (!sentLatest && lastId < job.seq) writeSse(res, job.seq, snapshot(job));
```

- `lastId >= seq`：客户端已是最新（或更新），不推
- `lastId < seq` 且补发里没有最新事件（例如缓冲被裁剪）：补一次当前快照
- 全新订阅：循环里已经包含最新事件，不再额外推

同步更新注释，把「为什么需要 `lastId` 判断」写清楚。

---

## 四、测试

新增 `packages/web/test/sse.test.ts`：

| 用例 | 断言 |
|---|---|
| 全新订阅 | `[1,2,3]` |
| `Last-Event-ID=2` | `[3]` |
| `Last-Event-ID=3` | `[]` |
| 无事件缓冲、`seq=0` | `[0]`（新订阅者立刻有数据）|
| 缓冲被裁剪（只有 seq 9，job.seq=10，客户端 8）| `[9,10]` |

### 测试实现的两个注意点

1. **必须用终态任务**（`S4`）：服务端 1 秒后主动 `end()`，读取能自然结束。
   非终态且无数据可发时，流会一直挂着，测试会卡到 30 秒超时。
2. 保留 5 秒安全阀（`reader.cancel()` + `abort`），只防实现退化，正常路径不触发。

### 变异

| 变异 | 结果 |
|---|---|
| 条件改回 `if (!sentLatest)` | **`Last-Event-ID=3` 用例变红** |

---

## 五、总账

| 项 | 结果 |
|---|---|
| 新增测试 | **5 条** |
| 单测总数 | 639 → **644**（44 文件）|
| typecheck / check-docs | 全绿 / 9 项 |

---

## 六、教训

1. **注释写「已修复」不等于代码已修**。这条注释描述的是同一个 bug，条件却漏了判断 —— 读代码时要拿注释当断言去核对。
2. **`Last-Event-ID` 有三种状态**：落后、正好、超前。只处理「落后」会让「正好」重复、「超前」白白等待。
3. **测流式接口要先想好怎么结束**。SSE 是长连接，测试必须用终态任务或显式 cancel，否则失败会伪装成超时。
