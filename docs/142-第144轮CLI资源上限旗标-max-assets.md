# 第 144 轮：CLI 资源上限旗标（--max-assets）+ `--flag=value` 解析缺陷

> 轮次：第 144 轮（2027-01-01） · 代码基线：提交 `86757a8`（第 143 轮后文档提交） · 前置：[docs/137](137-第139轮Web任务级采集上限-maxPages与assetLimit.md)（Web 任务级 `assetLimit`）、[docs/139](139-第141轮按资源类型独立配额-max-type-assets.md)（`--max-type-assets` 校验先于预检）

## 一、这轮在解决什么

两件事，一件是补能力，一件是修「写了没生效」的静默缺陷：

1. **`--max-assets` 从没在 CLI 暴露过**。库层 `ArchiveOptions.assetLimit` 一直是 400（`archive.ts` 里 `options.assetLimit ?? 400`），Web 侧早就能用 `KAGE_ARCHIVE_ASSET_LIMIT` 与第 139 轮的任务级 `assetLimit`（1~5000）调它——只有命令行用户不行：`kage archive <url>` 想少下点资源，只能改代码或改用 Web。`docs/122` 里那句「`--asset-limit` 未暴露」记的就是这个缺口。
2. **`parseArgs` 不拆 `--flag=value`**（既有缺陷）。旧实现直接把整串当键名：

   ```ts
   const key = a.slice(2);   // "--max-assets=300" → key = "max-assets=300"
   ```

   于是 `kage archive <url> --max-assets=300` 会存成 `flags["max-assets=300"]`——**没有任何命令读这个键**，随后 `options.assetLimit` 落回默认 400。更糟的是它不报错：未知旗标检测（`findUnknownFlags`）本来就按 `=` 之前取名字，`max-assets` 是合法旗标，所以**既不 FATAL 也不生效**。用户以为限制住了，实际跑的是默认值——这正是第 65 轮「未知旗标必须 FATAL」要防的那类事故的镜像形态：**认得的旗标写错形式，静默失效**。

本轮：CLI 解析 + `--help` 文案 + 传参接上 `--max-assets`（校验先于网络预检），并让 `--flag=value` 与 `--flag value` 完全等价。

## 二、实现

### 1. `packages/core/src/util/args.ts`（131 → 145 行）

- `parseArgs` 在 `--` 分支里先切 `=`：

  ```ts
  const eq = a.indexOf("=");
  if (eq > 2) {
    const name = a.slice(2, eq);
    const value = a.slice(eq + 1);
    flags[name] = value === "" ? "true" : value;   // --tokens= 与 --tokens 同义
    continue;
  }
  ```

  - 只按**第一个** `=` 切，所以 `--max-type-assets=image=20,font=4` 拿到的是 `image=20,font=4`（值里的 `=` 不受影响）；
  - `--xxx=`（空值）按「开关出现」记 `"true"`，交给各命令自己的解析函数报「需要一个值」；
  - 与 `findUnknownFlags` 的取名字规则（`a.slice(2).split("=")[0]`）一致，两边不再有口径差；
  - 空白写法（`--flag value`）的分支一字未动，向后兼容。
- `VALUE_FLAGS` 与 `KNOWN_FLAGS` 各加 `max-assets`（前者保证不吃位置参数，后者保证未知旗标检测不误报）。

### 2. `packages/core/src/cli.ts`（1093 → 1121 行）

- 新增常量 `DEFAULT_ASSET_LIMIT = 400`（帮助文案与解析共用同一数字，避免两处漂移）与 `parseMaxAssets(value)`：
  - 未出现该旗标 → 返回 400（与库层默认一致，行为不变）；
  - `--max-assets`（缺值，被 `parseArgs` 记成 `"true"`）或空串 → `--max-assets 需要一个 1~5000 的整数，例如 --max-assets 300`；
  - 非纯数字（`abc` / `1.5` / `-1` / `+3` / 科学计数）或越界（`0` / `5001`）→ `--max-assets 需要 1~5000 的整数，收到：<原值>`；
  - 上限 5000 与 Web `KAGE_ARCHIVE_ASSET_LIMIT` / 第 139 轮 `assetLimit` 的上限一致，不另立口径。
- 在 `archive` 命令里、**网络预检 `preflight()` 之前**解析：`const maxAssetsArg = parseMaxAssets(flags["max-assets"])`（与第 131/141 轮「先本地校验、后触网」同位置），并传给 `archive({ ..., assetLimit: maxAssetsArg })`。
- `HELP` 新增一行：`--max-assets <n>   archive 资源下载数量上限（1~5000 的整数，默认 400；超出记 skipped=超过资源上限）`。

## 三、测试

新增 `packages/core/test/cli-max-assets-r144.test.ts` **5 条**：

1. **参数解析与登记**：`parseArgs(["archive","https://a.com/","--max-assets","300"])` 与 `--max-assets=300` 两种写法解析结果 `toEqual`（含 `rest`）；`flags["max-assets=300"]` 不存在（缺陷原形的反向断言）；`=` 形式不吃后面的位置参数；`KNOWN_FLAGS.has("max-assets")`、`findUnknownFlags(["--max-assets=300"])` 为空而 `--max-asset=300` 仍报；接线守卫——`cli.ts` 源码里同时存在 `parseMaxAssets(flags["max-assets"])` 与 `assetLimit: maxAssetsArg,`（解析出来忘了传下去等于没接）。
2. **`--help`**：退出码 0，输出含 `--max-assets` 与 `1~5000`。
3. **非法值（真实子进程）**：`0` / `5001` / `-1` / `1.5` / `abc` 逐一 `kage archive http://127.0.0.1:9/ --out <tmp> --max-assets <bad>` → 退出码 1、输出含 `--max-assets 需要 1~5000 的整数`、**不含「预检」**（证明没走到 `preflight`）、`<tmp>` 为空（没建任务目录）。
4. **缺值与 `=` 形式非法值**：`--max-assets`（结尾缺值）报「需要一个 1~5000 的整数」；`--max-assets=abc` 走同一条校验（旧实现会静默忽略并继续跑）；两者同样不留目录、不触网。
5. **本地站 `assetLimit=2`（真实浏览器）**：临时本地站（入口页 3 个 `<img>` + `link rel=icon`，共 4 张 SVG，无 CSS 抢名额）→ `archive({ assetLimit: 2, allowLoopback: true, verifyViewports: [], settleMs: 80 })`：4 张图里 2 张 `ok`、2 张 `skipped` 且 `error === "超过资源上限"`；`site/` 下只有 2 个 `.svg`，被跳过的不含 `localPath` 也不落盘。

定向：`args.test.ts` 17 条、`cli-max-assets-r144.test.ts` 5 条全部通过；`npm run typecheck:all` 通过。

全量单测：**1293 条 / 126 文件**（1288 通过 / 4 跳过 / 1 条失败）。失败项是 `trial-r84.test.ts`「固定六个不同 job，且输入文件均存在」——本机缺 `jobs/20261206084341-b559c7ed/` 等六站冻结快照固件（`jobs/` 目录不在仓内），与本轮改动无关；`check-docs` 第 5 项依赖「全绿输出」解析单测数，因此在缺固件的机器上会连带报错，其余 17 项可单独核对。

文档同步：新增本文（`docs/142`，编号文档 141→142 篇；源文件数不变——本轮只改 `cli.ts` 与 `util/args.ts`，core 78 + web 8 = 86 个）；同步 README、docs/README、CHANGELOG、docs/22、docs/115、docs/116 及 `docs/en/` 的 cli-reference/architecture/release-history。

## 四、边界

- **`=` 等价只到 `parseArgs` 这一层**：`--flag=value` 不再被当成键名，但值里的空格/引号仍由 shell 决定；`--max-type-assets=image=20` 这类「值里带 `=`」按第一个 `=` 切，行为正确，但没有额外转义语法。
- **布尔开关的 `=false` 不改变判定**：`--no-verify=false` 会存成字符串 `"false"`，而 CLI 各处用 `if (flags["no-verify"])` 判定，仍视为开启。本轮不收紧这一点（改判定语义会动到既有命令，超出本轮范围）；`--tokens=false` / `--flow=false` 因为各自由 `parseTokens` / `parseFlow` 读字面值，行为正确。
- **CLI 归档不能跑本地站**：`allowLoopback` 只由 Web 试用模式开，CLI 没有放行环回/私网的开关（安全边界），所以第 5 条测试走库层 `archive({ allowLoopback: true })`；CLI「旗标 → `assetLimit`」的接线由第 1 条的源码守卫兜住。
- **只影响 `archive` 命令**：`capture` / `all` 不接受 `--max-assets`（资源上限只作用于镜像归档的资源图下载），写上去也不生效——这一点与 `--pages` / `--max-bytes` 的既有边界一致。
- **不改库层与产物契约**：`assetLimit` 默认值、`skipped` / `超过资源上限` 文案、`archive.meta.json` 字段与 Web 任务级 `assetLimit` 全部不变；本轮只是把已有能力接到命令行。
