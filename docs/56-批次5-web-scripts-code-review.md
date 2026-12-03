# 第 47 轮（批次 5/5）：web + scripts code review

> 日期：2026-12-03 · 轮次：47
> 范围：`packages/web/src/`（3 文件 750 行）+ `scripts/`（6 文件 1130 行）
> 方法：读实现 → 起真实服务打请求 → 修 → 测试 → 定向变异

---

## 一、P2：`/api/jobs` 泄漏服务器绝对路径 `jobDir`

### 复现

给任务表塞一个带 `jobDir` 的任务，请求 `/api/jobs`：

```json
{"jobs":[{"id":"J","status":"S4","jobDir":"C://Users//ASUS//Desktop//code//secret-job-dir"}]}
```

`snapshot()` 只剔除了 `events` 与 `running`：

```ts
const { events: _e, running: _r, ...rest } = job;
```

`jobDir` 是 `Job` 接口上的**内部字段**（服务器上的绝对路径），既不属于对外契约
`JobState`，也把磁盘布局暴露给了任何能访问页面的页面/进程。`/api/jobs/:id` 同样泄漏。

### 修复

`snapshot()` 显式剔除 `jobDir`（保留原有 `events` / `running` 剔除），并加注释说明
「为什么这类字段必须显式列举」——`...rest` 会把**将来新增的内部字段**默认带出去。

---

## 二、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `/api/jobs` 与 `/api/jobs/:id` 两个接口都断言响应不含 `jobDir` 与路径片段 |
| 变异：`snapshot` 精确回退到原始实现 | **泄漏用例变红**（其余 15 条仍绿，证明测试针对的就是泄漏本身）|
| 单测总数 | 674 → **675** |

---

## 三、审过无问题（附实测）

| 文件 | 结论 |
|---|---|
| `job-state.ts` | 状态转移是**显式白名单**（`S0→S1→S2→S3→S4`，任意状态可 `FAILED`）；终态拒绝一切转移；允许「同状态更新」但 `seq` 仍前进（SSE 需要）；`transition` 显式剔除 `id/status/seq/createdAt`，运行时防 patch 覆盖；`createJob` 从 `seq: 0` 起 |
| `server.ts` 路由层 | 坏编码→400、坏 JSON→400、请求行坏→400、请求体 >1MiB→413（前几轮已修）；`safeResolve` 根收紧到 `jobDir`；SSE 补发 `lastId >= seq` 时不重复（R42） |
| `zip.ts` | 入口 HTML 名从 manifest 读（实测过「说明写死 index.html 而实际 quick-start.html」的坑）；保留相对目录结构（打平会断引用）；跳过体积大的 `render.png`；`dirSize` 对不存在目录返回 0 |
| `scripts/*.ts` | 6 个诊断脚本（ab-flow / ab-layout / e2e / fidelity / flow-coverage / layout-stats）均为**开发者本地工具**：只读 `jobs/`、裸 `JSON.parse` 失败会直接抛错（可诊断）、不写生产产物。`e2e.ts` 的判定逻辑已抽成纯函数 `judgeRow` 并可单测。本轮不改 |

### 关于 `--key=value`

`args.ts` 不支持 `--key=value`（会解析成键 `key=value`）。仓库内无此写法、文档也未宣传，
失败模式是「参数没生效」而非静默错值 —— 属已知限制，不属缺陷，未改。

---

## 四、五批总账

| 批次 | 范围 | 修复 | 单测增量 |
|---|---|---|---|
| 1 | capture | MIME 双份维护 → 单一来源（Web 预览缺 15 项）| 644→649 |
| 2 | codegen | 产物 `href/src` 无协议白名单（`javascript:` 可执行）| 649→659 |
| 3 | verify | 移动端 WARN 降级桌面 FAIL（假绿）+ refs 查询串假红 | 659→663 |
| 4 | util+ir | 生成器共用正则串扰 + `parent` 环致爆栈 | 663→674 |
| 5 | web+scripts | `/api/jobs` 泄漏绝对路径 | 674→675 |

**合计：6 个实质缺陷（3 个涉及安全/隔离，2 个涉及门禁可信度），单测 644 → 675。**

---

## 五、教训

1. **`...rest` 会把新字段默认带出去**。内部字段必须**显式列举剔除**，否则每次加字段都要回想「这个能不能外发」。
2. **诊断脚本与产品代码适用不同标准**。脚本只读、失败直抛、不进产物链 —— 给它加「防护」反而掩盖问题。
3. **分批审查的价值在于「收口」**：每个模块都要跑一遍「这条数据可信吗？这个错误能被看见吗？这个检查真的在跑吗？」——五批里 6 个缺陷全部来自这三个问题。
