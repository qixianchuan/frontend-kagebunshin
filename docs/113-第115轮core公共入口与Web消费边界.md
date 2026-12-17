# 第 115 轮：core 公共入口与 Web 消费边界收敛

> 一句话：**把 `packages/core/src/index.ts` 补成真正的公共 API 面（归档、镜像校验、产物契约、预检、URL/路径/MIME 工具），并把 `packages/web/src/` 的 17 处深层导入 `../../core/src/*` 全部改为从 workspace 包名 `@kage/core` 导入；新增公共入口契约测试与“禁止深层跨包引用”结构守卫。**

## 一、为什么做：Web 一直绕过 core 门面直接摸内部文件

第 109~114 轮收口了 core 内部契约和 Web 分层，但 Web 仍通过相对路径深层导入 core 源码：

- `packages/web/src/` 曾有 17 处 `from "../../core/src/..."`（`job-runner.ts`、`http-routes.ts`、`http-io.ts`、`server.ts`、`job-state.ts`），意味着 core 的任何内部文件改名/移动都会直接打断 Web 编译；
- `packages/core/src/index.ts` 虽然存在（package.json `exports["."]` 指向它），但缺少本轮主路线的归档/镜像/产物契约/预检等出口，等于公共门面不完整；
- 包依赖方向只是“约定”，没有可执行守卫阻止下一次再写深层导入。

## 二、改动

### 1. 补全 `packages/core/src/index.ts` 公共导出口

在原有 `capture/codegen/verify/layout/score/pipeline` 出口基础上新增：

- 归档与镜像路线：
  - `archive`, `type ArchiveOptions`, `type ArchiveResult`（`capture/archive`）
  - `runArchive`, `type ArchiveRequest`（并入 pipeline 既有 export 列表）
  - `verifyMirror`（`verify/mirror-verify`）
  - `preflight`, `type PreflightResult`, `type PreflightBlock`（`capture/preflight`）
- 产物契约（供 Web 恢复/展示/测试直接消费）：
  - `summarizeArchive`（`artifacts/summary`）
  - `ARCHIVE_META_FILE`, `MIRROR_REPORT_REL`, `parseMirrorReport`, `readArchiveArtifact`, `writeArchiveMeta`, `writeMirrorReport`（`artifacts/store`）
  - `export * from "./artifacts/types"`（`ArchiveSummary` / `IntegrityGate` / `MirrorVerifyReport` / `MirrorPageReport` / `ArchiveMetaFile` 等类型）
- 安全与基础工具：
  - `checkCaptureUrl`, `type UrlCheckResult`（`util/url`）
  - `strictRelPath`, `isInsideDir`（`util/pathsafe`）
  - `contentTypeFor`（`util/mime`）

### 2. Web `src/` 全部改走 `@kage/core`

- `packages/web/src/http-io.ts`：`contentTypeFor` 改从 `@kage/core`。
- `packages/web/src/job-runner.ts`：管线/预检/verifyMirror/verifyJob/summarizeArchive/ARCHIVE_META_FILE/VerifyReport 合并为一条 `@kage/core` import。
- `packages/web/src/http-routes.ts`：`strictRelPath` / `checkCaptureUrl` / `ARCHIVE_META_FILE` 改从 `@kage/core`。
- `packages/web/src/server.ts`：`strictRelPath` / `isInsideDir` / `makeJobId` / `shortHash` / `gradeOf` / `summarizeArchive` / `readArchiveArtifact` / `ARCHIVE_META_FILE` 改从 `@kage/core`。
- `packages/web/src/job-state.ts`：`ArchiveSummary` / `IntegrityGate` 类型改从 `@kage/core`。
- 结果：`packages/web/src/*.ts` 中 `../../core/src/` 深层导入为 **0**（`grep` 与测试守卫双重确认）。

### 3. 测试

- 新增 `packages/core/test/core-public-api.test.ts` 3 条：
  1. 通过 workspace 包名 `@kage/core` 实际加载公共入口，验证 `runArchive`/`verifyMirror`/`summarizeArchive`/`preflight`/`checkCaptureUrl` 与内部实现同引用，常量 `archive.meta.json` / `mirror/mirror-report.json` 正确，归档/契约/管线/校验函数均可用；
  2. 结构守卫：遍历 `packages/web/src/*.ts`，禁止 `../../core/` 或任意 `core/src/` 深层导入，确认至少 4 个 Web 模块通过 `@kage/core` 消费 core；
  3. 结构守卫：core 公共入口包含 archive/verifyMirror/artifacts types/runArchive 导出，且不引用 `packages/web` 或 `../web/`（保持依赖单向：Web → core）。
- 定向回归：core 公共入口 3 条 + Web `http-routes`/`http-io`/`job-runner` 10 条 = **13 条通过**；Web HTTP / 生命周期 / SSE 回归 **26 条通过**（`jobs-lifecycle` 首跑碰到临时端口 3659 被 Fetch 判为 bad port，重跑通过，属随机端口测试波动，与本轮改动无关）。
- 既有结构守卫同步：`packages/web/test/mirror-summary.test.ts` 原先断言 server 源码含 `core/src/artifacts/store` 相对路径，已改为断言从 `@kage/core` 导入 `summarizeArchive`/`readArchiveArtifact` 且不再出现 `core/src/` 深层引用（仍禁止手写 mirror-report 解析）。

## 三、验收结果

- `typecheck:all` 通过（Web tsconfig 通过 workspace 包导出解析 `@kage/core`）。
- 全量 **1065 条 / 94 文件** 通过；`check-docs` 15/15 通过。
- 对外能力/路由/产物格式无变化；变化的是包边界：Web 只消费 core 的公共 API 面，core 内部文件可独立重构。

## 四、架构后续（可选）

1. **评估归档与镜像校验的滚动/settle 参数差异**：需真实多页站实测后再决定是否统一（当前归档入口/子页与镜像校验的 settle 下限/上限不同）。
2. **配置集中化（可选）**：server 仍直接读取少量环境变量（端口/根目录/镜像上限），可抽 `web-config.ts` 供测试注入，当前收益有限。
3. **CLI 也改走公共入口（可选）**：`packages/core/src/cli.ts` 与 core 同包，可保留相对导入；若未来拆 CLI 包，再复用本轮 `@kage/core` 出口。