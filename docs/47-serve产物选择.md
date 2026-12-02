# 第 37 轮：`kage serve` 支持构建产物 —— 不再要求 archive.meta.json

> 日期：2026-12-02 · 轮次：37
> 起因：`kage build` 完成后想用 HTTP 预览，`kage serve <job>` 直接报
> 「缺少 archive.meta.json（该任务采集失败或未完成）」—— 而 `out/index.html` 明明存在。

---

## 一、缺陷：一个命令的输入契约写死了某一产物流派

`serve` 原实现（实测）：

```
npm run kage -- build <job>        ✔ 产物在 <job>/out/
npm run kage -- serve <job>        ✖ <job> 缺少 archive.meta.json
```

原因：它用 `resolveJobDir(job, "jobs", "archive.meta.json")` 解析任务，并把站点根固定为 `<job>/site`。
但项目有两条产物流派：

| 流派 | 产物目录 | 入口来源 |
|---|---|---|
| 归档副本（`kage archive`）| `<job>/site/` | `archive.meta.json` 的 `htmlRel` |
| 构建产物（`kage build`）| `<job>/out/` | `kage.manifest.json` 的 `file`（可能带子目录，如 `zh-CN/index.html`）|

`serve` 只认第一种，第二种被当成「采集失败」。

---

## 二、修法：产物选择抽成纯函数 + 专用任务解析

### 2.1 `util/serve-target.ts`（纯函数，可单测）

```ts
pickServeTarget(jobDir, io, entryOverride?) → { root, entry, kind } | null
```

- `site/` 存在 → 托管 `site`，入口取 `archive.meta.json` 的 `htmlRel`（缺省 `index.html`）
- 否则 `out/` 存在 → 托管 `out`，入口取 `kage.manifest.json` 的 `file`（缺省 `index.html`）
- 两者都有 → **优先 `site`**（归档副本更完整，含未重建的资源）
- 都没有 → `null`，由调用方给可行动错误
- `--entry` 永远最高优先级
- 元数据损坏（坏 JSON / 字段缺失）→ 退回 `index.html`，**不抛错**

`io`（`isDir` / `readFile`）注入，测试无需真实文件系统。

### 2.2 `util/jobdir.ts` 新增 `resolveServeDir`

serve 只关心「有没有可托管目录」，不关心「有没有某个快照文件」：

- 显式任务：目录存在 + 含 `site/` 或 `out/`，否则报「没有可托管的产物」并列出两条出路
- `latest`：从新到旧找第一个含 `site/` 或 `out/` 的任务 —— 与 `resolveJobDir` 一样会**跳过空壳目录**
  （采集失败留下的 `shots/` 空目录不该被选中）

### 2.3 CLI 输出显示类型与入口

```
✔ 已在本地托管构建产物
  站点根  jobs\<job>\out
  入口    zh-CN/index.html
  访问    http://127.0.0.1:8125/
```

以前只打印「已在本地托管归档产物」+ 站点根，用户不知道访问哪个页面（尤其入口在子目录时）。
旧用法（直接传 `.../site` 或 `.../out` 目录）继续兼容。

---

## 三、验证

| 项 | 结果 |
|---|---|
| 新增测试 | **11 条**（8 条 `pickServeTarget` 矩阵 + 3 条 `resolveServeDir`）|
| 单测总数 | 603 → **614**（39 文件）|
| typecheck / check-docs | 全绿 / 9 项 |
| 变异 1：忽略 `manifest.file`（入口恒 `index.html`）| **1 条变红** |
| 变异 2：忽略 `archive.meta` 的 `htmlRel` | **1 条变红** |

### 端到端（真实构建任务）

```
kind=out  entry=zh-CN/index.html → GET / 200 41526B kage-root=true
```

CLI 冒烟同样通过：输出「已在本地托管构建产物 / 站点根 jobs\<job>\out / 入口 zh-CN/index.html / 访问 http://127.0.0.1:8125/」。

---

## 四、教训

1. **一个命令的输入契约不能写死某一产物流派**。项目有 archive 与 build 两种产物，`serve` 只认前者，等于把另一条路线的用户挡在门外 —— 而且错误信息（「采集失败」）指向了完全错误的原因。
2. **入口要读清单，不要猜**。构建产物的文件名可能来自路由（`zh-CN/index.html`）或被 `--name` 改过；只有 `kage.manifest.json` 知道真相，硬编码 `index.html` 会 404。
3. **`latest` 必须跳过空壳**。这是 `resolveJobDir` 早就踩过的（采集失败留下空目录），新解析器直接继承了这条判据。

---

## 五、边界

- `site` 与 `out` 同时存在时优先 `site`：目前没有「强制指定 out」的开关。若要对比「重建 vs 归档」，用 `kage serve <job>/out` 直接传目录。
- 入口是相对路径（可含子目录），`serve()` 内部按 `root + entry` 解析；若 manifest 指向不存在的文件，serve 会退回「目录下第一个 html」并打印提示。
- 未改 Web 工作台：它的预览走 `/files/:id/out/...`，不经过 `pickServeTarget`。
