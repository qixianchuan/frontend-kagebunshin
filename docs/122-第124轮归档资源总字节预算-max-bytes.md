# 第 124 轮：归档资源总字节预算（--max-bytes / maxTotalBytes / KAGE_ARCHIVE_MAX_BYTES）

> 轮次：第 124 轮（2026-12-17） · 前置：[docs/121](121-第123轮归档对比增强-逐页截图视觉与资源忽略规则.md)、[docs/115](115-第117轮使用指南-从URL到落地镜像.md)、[docs/116](116-第117轮架构总览与模块地图.md)

## 一、背景

此前归档只有**资源数量上限**（`assetLimit`：CLI 默认 400、Web 默认 800，`--asset-limit` 未暴露，Web 用 `KAGE_ARCHIVE_ASSET_LIMIT` 1~5000 调整），没有**总字节预算**：

- 一个页面可能引用几十个几百 KB~数 MB 的图片、字体、视频预览或 `@import` CSS，单靠数量上限挡不住一次归档写掉几百 MB；
- 站点引用的跨域大资源（如 CDN 字体/高清图）每个都 `ok` 时，资源数量未超限，磁盘仍可能被占满；
- 用户需要明确的「这次最多写多少字节」硬边界，超出时如实记 `skipped` 让资源门禁判副本不完整，而不是悄悄丢文件。

本轮新增**归档资源总字节预算**，覆盖 CLI、库 API 与 Web 环境变量。

## 二、实现

### 1. 核心资源图（`packages/core/src/capture/archive-resources.ts`）

- `ArchiveResourceInput` 新增 `maxTotalBytes?: number`（不传 = 不限）；`ArchiveResourceOutput` 新增 `totalBytes: number`（本次实际写盘的 CSS + 资源字节总数）。
- **external CSS 计入预算**：抓取到 CSS 文本后按 UTF-8 字节数检查 `totalBytes + cssBytes > maxTotalBytes`；超出则记 `{ status:"skipped", error:"超过总字节预算" }` 并向 `warnings` push `CSS 跳过（超出总字节预算 N B）：<url>`，不写文件、不加入 `cssLocalMap`/不解析内部引用；未超出才写盘并累加 `totalBytes`（写盘异常仍按原逻辑记 `fail`，不会误加字节）。
- **资源队列计入预算**：
  - 预算已用尽（`totalBytes >= maxTotalBytes`）时，后续任务不发起下载，直接记 `skipped`/`超过总字节预算`；
  - 下载到资源后再次校验 `totalBytes + r.buf.length > maxTotalBytes`，超出则**不写盘**并记 `skipped`/`超过总字节预算`；
  - 通过校验后在 `await writeAssetSafely` **之前**同步预占 `totalBytes += len`（防止并发 worker 同时通过检查后合计超额），写盘失败则回滚 `totalBytes -= len` 并记 `fail`。
- 与 `assetLimit` 独立：两道上限任意一道命中都记 `skipped`；`assetLimit` 错误文案保持 `"超过资源上限"`，预算错误文案固定 `"超过总字节预算"`，门禁聚合（`summarizeArchive` / Web 摘要）会把 `skipped` 如实判为资源不完整。
- `archive-resources.ts` 行数 427 → 451。

### 2. 归档编排与管线

- `ArchiveOptions.maxTotalBytes?: number`（`capture/archive.ts`）透传给 `downloadArchiveResources`。
- `ArchiveRequest.maxTotalBytes?: number`（`pipeline/index.ts`）透传到 `archive`，库调用 `runArchive` 同样可用。

### 3. CLI

- 新增 `--max-bytes <size>`（`VALUE_FLAGS` / `KNOWN_FLAGS` 登记）：
  - 支持 `B/KB/MB/GB` 后缀（不区分大小写，按 1024 进制；也接受纯数字字节数），小数向下取整；
  - 示例：`--max-bytes 10MB`、`--max-bytes 512KB`、`--max-bytes 1048576`；
  - 缺值/格式错误/非正数/超安全整数均报明确中文错误（例如 `--max-bytes 格式错误：0（示例：10MB / 512KB / 1048576）`、`--max-bytes 必须为正整数且不超过安全整数：0`）。
- 归档命令把 `maxTotalBytes` 传入 `archive()`；帮助文本已补 `--max-bytes` 说明。

### 4. Web 工作台

- 新增环境变量 `KAGE_ARCHIVE_MAX_BYTES`（字节数，默认 0 = 不限；`envInt` 校验范围 0~`Number.MAX_SAFE_INTEGER`，非法值回落默认 0）。
- `JobRunnerConfig` 新增可选 `archiveMaxTotalBytes?: number`；`server.ts` 在值 >0 时装入 `RUNNER_CONFIG`；`job-runner.ts` 调用 `runArchive` 时透传 `maxTotalBytes`。
- 已有 Web 配置不传该字段时行为不变（无限预算，兼容既有测试/调用方）。

## 三、测试与验收

- `packages/core/test/archive-resources.test.ts` +2 条（共 7 条）：
  1. `maxTotalBytes=4` 时两个 4B 图片：一个 `ok`（文件大小 4B），另一个 `skipped`/`超过总字节预算` 且未落地文件，`totalBytes===4` 不超预算；
  2. `maxTotalBytes=1` 时 external `main.css` 与图片任务都 `skipped`/`超过总字节预算`，`cssDownloaded===0`、`totalBytes===0`，`warnings` 含 `CSS 跳过（超出总字节预算`，两文件均未写盘。
- 定向：`archive-resources.test.ts`（7）、`args.test.ts`（17）、`job-runner.test.ts`（5）共 29 条通过；`typecheck:all` 绿。
- 全量单测：**1106 条 / 101 文件** 全部通过；`npm run check-docs` **18/18**。
- 文档同步：新增本文（`docs/122`，编号文档 121→122 篇）；同步 README/README.en/docs/README/docs/22/docs/115/docs/116/docs/en/CHANGELOG。

## 四、边界与后续

- 预算是**写盘成功字节数**上限，不是网络下载字节数：为判断单资源是否超预算，当前实现仍会先读完响应体再决定是否写盘（并发 worker 下也可能多下载几个大资源后才发现超预算）；后续可改为按 `Content-Length` 预检 + 流式中止。
- 预算用尽后的跳过是**非确定性顺序**（并发 worker 谁先完成谁占额度），同一站点两次归档在预算紧张时保留的资源集合可能不同；被跳过资源会记 `skipped` 使镜像门禁失败，不会出现“看似通过但缺资源”的假绿。
- 超预算的 CSS 不会进入 `cssLocalMap`，页面对它的引用会保留远程或按既有重写逻辑处理，最终由离线依赖审计/资源门禁如实暴露，不保证可用。
- 未做：按资源类型分别设预算（图片/字体/CSS 独立配额）、Web 启动参数/UI 显式展示 `totalBytes`、预算触发的早停流式下载、archive.meta 顶层汇总字段。
- 其余未做 P2：compare 的 extraShots 额外视口视觉对比、HTML diff 摘要、Web UI 对比入口、query 白名单/排序规范化、sitemap 深层/总字节预算（sitemap 下载本身另有限制）、重建路线深色/OCR/交互、Web 配置集中化与前端拆分、独立命令/容器交付。