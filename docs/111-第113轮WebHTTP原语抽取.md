# 第 113 轮：Web HTTP I/O 原语抽取

> 一句话：**把 `web/server.ts` 里的 HTTP I/O 原语（`sendJson` / `readBody` 1MB 上限 / `safeResolve` 越界检查 / `decodePathComponent` / `serveFile` / `HttpError`）抽到 `web/http-io.ts`；`server.ts` 646 → 575 行，路由匹配、SSE、任务表、磁盘恢复与静态服务入口不动；`safeResolve` / `decodePathComponent` 旧导出路径保留兼容。**

## 一、为什么做：安全边界与响应细节埋在路由函数前

第 112 轮抽出 `job-runner.ts` 后，`server.ts` 还剩 HTTP 路由 + 一组无业务状态的 I/O 工具函数：

- `/files/:id/*` 的目录穿越防护（`safeResolve` 必须收紧到 jobDir，而不是 jobs 根）；
- URL 段非法百分号编码处理（`decodePathComponent` 返回 null，避免 `URIError` 冒成 500）；
- 请求体 1MB 上限（`readBody` 抛 `HttpError(413)`）；
- JSON 响应头、静态文件流式响应与 MIME 表。

这些是安全与协议边界，放在 200 行 `handle()` 前面时只能通过整条 HTTP 测试间接覆盖，也不方便后续复用。本轮只搬这些原语，不搬路由处理本身。

## 二、改动

### 1. 新增 `packages/web/src/http-io.ts`（91 行）

导出：

- `JSON_HEADERS`、`sendJson(res, code, body)`：JSON 响应统一头（`no-store`）。
- `MAX_BODY_BYTES = 1024 * 1024`、`HttpError(status, message)`、`readBody(req)`：请求体上限与读取（超限抛 413）。
- `safeResolve(jobDir, rel)`：把 `/files/:id/<rel>` 解析成绝对路径，必须落在该 jobDir 内，拒绝 `../` 与绝对路径逃逸。
- `decodePathComponent(raw)`：解码 URL 路径段；非法百分号编码返回 null。
- `serveFile(res, filePath)`：不存在/非文件 404，存在则 200 + `contentTypeFor` + `cache-control: no-store` 流式返回。

### 2. `packages/web/src/server.ts`（646 → 575 行）

- 删除本地 HTTP I/O 原语定义（约 75 行），改为从 `./http-io.js` 导入。
- 保留兼容导出：`export { safeResolve, decodePathComponent } from "./http-io.js"`。
- 清理不再使用的 imports（`createReadStream`、`contentTypeFor`）；`existsSync` / `statSync` 仍用于恢复探测、`resolveJobDir` 与静态入口判断。
- 路由处理 `handle`、SSE 订阅/续传、内存任务表/淘汰、磁盘恢复、`createWebServer` / `listenWebServer` 与测试辅助导出保持原位。

### 3. 测试

- 新增 `packages/web/test/http-io.test.ts` 4 条（无网络/无浏览器）：
  1. `safeResolve` 允许任务目录内相对路径，拒绝 `../`、`out/../../` 与绝对路径逃逸，并验证 server 兼容导出同引用。
  2. `decodePathComponent` 正常解码中文/编码斜杠，非法编码 `%` / `%E0%A4%A` 返回 null 不抛错。
  3. `readBody` 读取 UTF-8 分块请求体；超过 `MAX_BODY_BYTES` 抛 `HttpError(413)`。
  4. `sendJson` 写 JSON 头与序列化体 + 结构守卫：server 引用 `http-io.js` 并保留兼容导出，不再本地定义 `safeResolve`/`decodePathComponent`/`sendJson`/`serveFile`，`http-io.ts` 导出四类原语。
- 定向回归：`http-io` + `http` + `job-runner` 3 文件 **23 条通过**（约 8.6s）；`jobs-lifecycle` + `sse` + `zip` 3 文件 **15 条通过**（约 8.4s）。

## 三、验收结果

- `typecheck:all` 通过。
- 全量 **1059 条 / 92 文件** 通过；`check-docs` 15/15 通过。
- 对外 HTTP 路由、SSE 事件格式、静态文件/zip 行为与安全边界均未改变。

## 四、架构后续（本轮未做）

1. **可选：拆 `server.ts` 路由处理 `handle`**：当前 575 行里约 170 行为路由匹配（新建/列表/SSE/files/download/静态），可进一步拆成 `routes.ts` + 依赖上下文；因涉及任务表/SSE 闭包与多处安全测试，建议单独一轮并保持所有兼容导出。
2. **评估归档与镜像校验的滚动/settle 参数差异**：需真实多页站实测后再决定是否统一。
3. **可选：补 core 公共入口导出**：将 `runArchive` / `verifyMirror` / `artifacts` 类型补进 `packages/core/src/index.ts`。