# 第 43 轮（批次 1/5）：capture 模块 code review

> 日期：2026-12-03 · 轮次：43
> 范围：`packages/core/src/capture/` 7 个文件（2248 行）+ 由此牵出的 `util/mime.ts`
> 方法：逐文件读实现 → 静态模式扫描 → 真实复现 → 最小修复 → 确定性测试 → 定向变异

---

## 一、发现：MIME 表两处维护，Web 那份缺 15 项

```
serve.ts（CLI 预览）      24 项
web/server.ts（工作台）    9 项   ← 只覆盖 html/css/js/png/jpg/svg/json/woff/woff2
```

缺的包括 `.webp` `.gif` `.avif` `.ttf` `.otf` `.mp4` `.webm` `.wasm` `.ico` `.mjs` `.map`。

### 影响（用户可见）

工作台预览走 `/files/:id/...`，`serveFile` 用本地那张 9 项表，于是：

- 克隆产物里的 `.webp` / `.gif` / `.avif` → `application/octet-stream`，浏览器不当作图片
- `.mp4` → 无法内联播放
- `.wasm` → 无法实例化

CLI 的 `kage serve` 是好的，同一个产物换个入口就坏 —— 典型的「两处实现只改一处」。

---

## 二、修复：收敛到 `util/mime.ts` 单一来源

```ts
export function contentTypeFor(filePath: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(filePath);
  return MIME[m ? `.${m[1]!.toLowerCase()}` : ""] ?? "application/octet-stream";
}
```

- `capture/serve.ts` 与 `web/server.ts` 都改成调用它，各自的本地表删除
- 大小写不敏感（归档产物里可能出现 `.PNG`）
- 未知扩展名仍回退 `application/octet-stream`（不猜）

---

## 三、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `mime.test.ts` 4 条（关键类型齐全 / 大小写 / 未知回退 / 表值合法）+ http 1 条 |
| 变异 1：mime 删掉 `.webp` | **`关键类型齐全` 变红** |
| 变异 2：`serveFile` 换回窄表 | **webp/woff2 用例变红** |

---

## 四、审过但确认无问题的点

| 文件 | 结论 |
|---|---|
| `assets.ts` | SSRF 守卫在 fetch 之前；每素材失败降级 `fail` 不中断；超时按类型分档（字体 45s / 视频 60s）有实测依据；`filter(Boolean)` 保留是对的 —— 稀疏数组会把空洞变 `undefined`，下游按 `status` 过滤时反而安全 |
| `capture.ts` | `finally` 释放 context/browser；落地页二次 SSRF 校验（防 302 到内网）已就位；`networkidle` / `fonts.ready` 的 catch 有注释说明为何可忽略 |
| `serve.ts` | `decodeURIComponent` 有 try（R28 修的）；路径边界用 `abs === root \|\| startsWith(root+sep)`；目录请求找 `index.html`、根路径兜底重定向 |
| `assetrefs.ts` | 纯函数；`data:` 与重复 URL 都跳过；伪元素背景走统一的 `iterCssUrls` |
| `rewrite.ts` | 上一轮已下沉 `sanitizePathSegment`，未再发现重复实现 |
| `archive.ts` | 素材写盘已 fail-soft（R32），CSS 抓取逐条 try 并记 warning |

---

## 五、批次结论

- 修复 1 处用户可见缺陷（Web 预览 MIME）
- 消除一处「两份表迟早漂移」的结构性问题
- 单测 644 → **649**
- 无行为变更风险：CLI 与 Web 现在共用同一张表

## 六、教训

1. **同一个常量维护两份，必然漂移**。判据不是「现在是否一致」，而是「是否只有一处定义」。
2. **同一个产物、不同入口行为不一致**是最难排查的一类 bug —— 用户会以为是产物坏了。
3. 测试要**自包含**：把用例写成依赖前置用例的状态，就会在文件/并发下随机失败（本轮踩过一次，已改）。
