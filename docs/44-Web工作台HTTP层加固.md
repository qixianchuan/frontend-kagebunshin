# 第 34 轮：Web 工作台 HTTP 层加固 —— 从 0 覆盖到 12 条测试

> 日期：2026-12-02 · 轮次：34
> 起因：Web 工作台是产品主入口，但 `packages/web` 只有 `job-state` / `zip` 两个纯逻辑单测，
> **414 行的 HTTP 路由层完全没有测试**。读代码找出 3 个真实缺陷，全部修掉并补测试。

---

## 一、发现的 3 个缺陷

### 缺陷 1：`/files/:id/<编码>` 非法编码 → 500

```ts
const filePath = safeResolve(jobDir, decodeURIComponent(mFile[2]!));
```

`decodeURIComponent("/%")` 抛 `URIError`，冒到顶层 `catch` → **500**。
把「客户端发了坏请求」记成「服务器内部错误」，日志与排障都会被误导。
（同类问题在 `capture/serve.ts` 第 28 轮修过一次，这里是第二个入口。）

### 缺陷 2：编码的 `../` 可以跨任务读文件（隔离缺陷）

```ts
function safeResolve(jobDir, rel) {
  const p = path.resolve(jobDir, rel);
  const root = path.resolve(JOBS_ROOT);       // ← 根是「所有任务的根」
  if (!p.startsWith(root + path.sep)) return null;
}
```

请求 `/files/A/%2e%2e%2fB%2fsecret.txt`：

1. `new URL()` 不会归一化 `%2e%2e%2f`（斜杠是编码的，不是路径分隔符）；
2. 解码后得到 `../B/secret.txt`；
3. `path.resolve(jobDirA, "../B/secret.txt")` → `JOBS_ROOT/B/secret.txt`；
4. 检查「在 `JOBS_ROOT` 内」→ **通过**。

于是**用任意任务 id 就能读别的任务的文件**。路由语义是「该任务的产物」，根必须是 `jobDir` 自身。
影响有限（本地工具、任务都是自己创建的），但隔离边界是错的，且这类错误一旦被复制到多用户场景就是漏洞。

### 缺陷 3：POST 非法 JSON → 500

```ts
const body = JSON.parse((await readBody(req)) || "{}");
```

坏 JSON 同样冒到顶层 → 500。应为 400。

---

## 二、修复

| 位置 | 改法 |
|---|---|
| 新增 `decodePathComponent(raw)` | 解码失败返回 `null` → 路由回 **400**「路径编码不合法」|
| `safeResolve(jobDir, rel)` | 根收紧为 `path.resolve(jobDir)`，要求 `p === root \|\| p.startsWith(root + sep)` |
| POST 请求体 | `JSON.parse` 包 try → **400**「请求体不是合法 JSON」 |
| 请求行 | `new URL(req.url…)` 包 try → **400**「请求行不合法」（同源坏输入，顺手一并处理） |

两个路径函数都改成 `export`，让它们**能被单测直接引用**，不再只能靠起服务点页面。

---

## 三、测试（此前 0 覆盖）

新增 `packages/web/test/http.test.ts`，用 `createWebServer()` + `listen(0)` + `fetch` 打真实 HTTP：

| 分组 | 用例 |
|---|---|
| GET 路由 | 任务列表 200、不存在任务的详情/事件/下载三条都 404、已存在任务 200、首页 200 + `text/html` |
| POST 校验 | 缺 url → 400、`file://` → 400、**非法 JSON → 400** |
| 文件服务 | 正常文件 200、**非法编码 3 种 → 400**、**编码 `../` 跨任务 → 403 且响应不含 SECRET**、绝对路径 → 403、不存在文件 → 404 |

关键设计：测试用 `KAGE_JOBS_ROOT` 指向临时目录，并**先设 env 再动态 import**（`JOBS_ROOT` 在模块加载时求值），
这样越界用例能在临时目录里真实构造「另一个任务」。

---

## 四、验证

| 项 | 结果 |
|---|---|
| 新增测试 | **12 条**（此前 web HTTP 层 0 条）|
| 单测总数 | 578 → **590**（37 文件）|
| typecheck / check-docs | 全绿 / 9 项 |
| 变异 1：`safeResolve` 根改回 `JOBS_ROOT` | **2 条变红**（跨任务读、绝对路径）|
| 变异 2：坏编码直接 `decodeURIComponent` | **1 条变红**（500 而非 400）|
| 变异 3：`JSON.parse` 不兜底 | **1 条变红**（500 而非 400）|

---

## 五、教训

1. **顶层 `catch` 会掩盖「坏请求」与「服务端故障」的区别**。所有用户输入（路径编码、请求体、请求行）必须在入口处分别校验并给 4xx；否则 500 会成为默认答案，真正的问题被稀释。
2. **文件服务的根必须是「这个对象自己的目录」**，不是「所有对象的公共根」。用公共根做边界，等价于没有边界 —— `../` 能走到同级对象。
3. **没有测试的 HTTP 层等于没有契约**。三个缺陷都不是复杂逻辑，只是「没想到这条输入」；而只要有一条 `fetch` 打过去，就会立刻暴露。

---

## 六、边界

- SSE 路由（`/api/jobs/:id/events`）只测了「不存在任务 → 404」，未测增量补发时序（需要可控时钟，另立专题）。
- `POST /api/jobs` 的成功路径未进单测：它会启动真实采集（浏览器 + 外网），属于 e2e 范畴；本轮只覆盖入参校验。
- 静态文件路由的 SPA 兜底未逐一测试，只验证首页 200。
