# 第 29 轮：CLI 坏输入健壮性 —— 一处修复全局受益

> 日期：2026-12-02
> 前置：[docs/36](36-CodeReview-R28.md)（R28 记了「`new URL`/`JSON.parse` 无 try，判定可接受」）
> 结论：**实测发现 5 条 CLI 命令在坏输入下抛原始 ENOENT/NaN 内部错误。根因是 `resolveJobDir` 一个 bug，
> 一处修复让 build/tokens/serve/diff 全部受益。**

---

## 1. 先实测，不臆断

R28 时我「审了但判定不改」，依据是**读代码推测**「异常会被顶层捕获」。本轮**用坏输入实测**，结果比推测严重：

| 命令 | 坏输入 | 原行为 |
|---|---|---|
| `kage build nonexist` | 不存在的 job | ❌ 原始 `ENOENT: open '...capture.json'` |
| `kage tokens nonexist` | 不存在的 job | ❌ 同 ENOENT |
| `kage diff a b` | 不存在的 job | ❌ 原始 `ENOENT: open '...archive.meta.json'` |
| `kage serve nonexist` | 不存在的 job | ❌❌ **白起服务、说"访问 http://..."，打开 404** |
| `kage serve --port abc` | 非数字端口 | ❌ `options.port should be >= 0 and < 65536. Received NaN`（Node 内部错误）|
| `kage health --sites nofile.json` | 缺文件 | ❌ 原始 ENOENT |

> `health --url not-a-url` 和 `diff` 少参数**本来就报得清楚** —— 说明这套代码有正确范式，只是没铺全。

---

## 2. 根因：`resolveJobDir` 不校验拼接后的目录存在

```ts
// 旧实现（bug）
const s = await stat(asPath).catch(() => null);
if (!s?.isDirectory()) return path.join(outRoot, asPath);  // ← 直接返回，不校验存在！
```

`build/tokens/serve/diff` **全部**走 `resolveJobDir`。当传入的 job 名不是目录时，它把
`jobs/<name>` 原样返回，**从不检查这个目录存不存在** —— 下游 `readFile` 才抛一个和真实原因无关的 ENOENT。

**修**（一处）：
```ts
const dir = s?.isDirectory() ? asPath : path.join(outRoot, asPath);
if (!(await stat(dir).catch(() => null))?.isDirectory()) {
  throw new Error(`任务目录不存在：${dir}（检查 job 名是否正确，或先跑 capture / archive）`);
}
```

**一处修复 → build/tokens/serve/diff 全部受益**。这是比「每个命令各加一遍守卫」正确的做法：
病在公共底层，就修公共底层。

---

## 3. 另外补的三处（不在 resolveJobDir 覆盖范围）

| 命令 | 问题 | 修法 |
|---|---|---|
| `serve` | 站点根不存在仍启动 | 启动前 `existsSync(siteDir)` 校验 + 提示先 archive |
| `serve --port` | `NaN` 传给 listen | `Number.isInteger(port) && 0<=port<=65535` 校验 |
| `health --sites` | 缺文件 ENOENT | `existsSync` + JSON 解析 try，给可读原因 |

---

## 4. 修复后（全部用户可读 + 带下一步）

```
✖ 任务目录不存在：jobs\nonexist（检查 job 名是否正确，或先跑 capture / archive）
✖ 站点根不存在：jobs\nonexist\site
  · 若是归档产物，先跑：kage archive <url>（产物在 <job>/site/）
✖ --port 必须是 0~65535 的整数，收到：abc
✖ 站点配置文件不存在：nofile.json（可用 --sites <file> 指定，或 --url <url> 测单站）
```

---

## 5. 验证

| 项 | 结果 |
|---|---|
| 单测 | 534 → **536**（+2 resolveJobDir 回归）|
| typecheck | 全绿（含 noUnusedLocals/Parameters）|
| **变异验证** | 恢复旧 `resolveJobDir` → 2 条新测试**精确变红**；还原 → 全绿 |
| 正常路径 | `build latest` 仍正常直译（没被校验误伤）|
| 6 条坏输入 | 全部变为可读错误（实测重跑）|

---

## 6. 小结

**「审了但判定不改」要靠实测复核，不能靠读代码推测。**
R28 我推测「异常会被顶层捕获」—— 技术上没错（确实捕获了、进程没崩），
但捕获后打印的是**原始 ENOENT/NaN**，对用户等于没说。「没崩」不等于「体验对」。

这轮把 R28 的「可接受」判定纠正了：**捕获 ≠ 友好**。
