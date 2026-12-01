# Code Review 与分期整改计划

> 日期：2026-12-01
> 触发：用户提出「从代码复用性、健壮性、稳定性上提升」+「看看架构设计上有没大的问题」
> 方式：先体检拿证据，再分期修；每期独立可验证、可回滚。

---

## 零、体检结论（有证据，不是感觉）

### P0-A：inline 模式 style 属性被双引号截断【已确认，真回归】

```
产物片段：style="position:absolute;left:0px;...;font-family:"   ← 到这里断了
```

**根因**：`emitStyle()` 的 inline 分支直接 `style="${base.join(";")}"`，未转义。
`font-family: "SF Pro SC", "PingFang SC", ...` 里的双引号闭合了 HTML 属性，
其后的 `font-size`/`width`/`height`/`position` **全部丢失**。

**影响面**：apple 首页 inline 产物 **100 处** style 被截断。file 模式不受影响
（规则写在 CSS 文件里，无双引号截断问题）——所以默认路径一直是好的，问题藏在
`--css inline` 这条支线上。

**性质**：这是**回归**。D6 那轮修过（`docs/09`），D4 重构 `transpile.ts` 时丢了。

### P0-B：`file://` 协议可读取本地任意文件【已实测】

```
$ kage capture file:///D:/.../tmp-secret.html
✔ (无标题)  file:///D:/.../tmp-secret.html
  节点 3        # SECRET-TOKEN-XYZ 已写入 capture.json
```

**根因**：未做协议白名单。`ftp://`、`javascript:` 靠 Chromium 自身拦截才失败，
`file://` 则畅通无阻。

**影响面**：接 Web 界面后（用户贴 URL）即成任意本地文件读取漏洞。

### P1-C：`refs.ts` 的 url() 正则只认双引号【隐性漏检】

```ts
// verify/refs.ts:54
for (const m of css.matchAll(/url\("([^"]+)"\)/g)) {   // 只匹配 url("...")
```

而 `transpile.ts` 写出的可能是 `url('...')` 或 `url(...)`（不带引号）。
产物里一旦出现这两种，**引用完整性检查会静默跳过它们**——检查通过，实际可能 404。

同一个 `url()` 解析在代码里有 **3 份不同实现**：
| 位置 | 正则 | 覆盖 |
| --- | --- | --- |
| `capture/assetrefs.ts:31` | `url\((['"]?)(.*?)\1\)` | 全 |
| `codegen/transpile.ts:218` | `url\((['"]?)(.*?)\1\)` | 全 |
| `verify/refs.ts:54` | `url\("([^"]+)"\)` | **只有双引号** |

### P1-D：19 处 `.catch(() => {})` 无差别吞错

其中「可忽略」（关浏览器、等字体超时）和「必须记录」（素材复制失败、样式注入失败）
混在一起。素材复制失败 = 产物破图，但没有任何信号。

### P2-E：CLI 承担编排职责，参数块复制

- `capture({...})` 在 `cli.ts` 复制 2 份
- `transpile({...})` 复制 3 份
- 无 pipeline 层 → 接 Web/API 时要重写编排

### P2-F：令牌管线断链

`design-system.json` 由 `kage tokens` 生成后**无任何下游消费者**。
`transpile.ts` 不含 `design-system` 字样，IR schema 无 token 字段。
618 行的 `tokens.ts` 目前只产出一个人工查看的 JSON。

---

## 一、分期计划

原则：**每期独立可验证**。P0 先修（安全问题 + 真回归），P1 次之（隐性 bug + 稳定性），
P2 是结构性欠债（编排层、令牌接入），改前先对齐设计。

| 期 | 内容 | 判据 | 预估 |
| --- | --- | --- | --- |
| **R1** | P0-A 转义修复 + P0-B 协议白名单 + P1-C url 解析统一 | 单测覆盖；apple inline 产物 0 截断；file:// 被拒 | 0.5 天 |
| **R2** | P1-D 静默吞错分级 | 素材复制失败进入 alerts；单测覆盖 | 0.5 天 |
| **R3** | P2-E 抽取 pipeline 层 | cli.ts 瘦身；参数块去重；e2e 仍 6/6 | 1 天 |
| **R4** | P2-F 令牌接入 codegen | 产物含 CSS 变量；还原度不降 | 1.5 天 |

R1/R2 是修 bug，可以直接做。R3/R4 动架构，需要先确认设计方向。

---

## 二、R1 详细方案

### 2.1 转义修复（P0-A）

**不引入新工具函数**，直接复用 `transpile.ts` 里已有的 `esc()`：

```ts
if (cssMode === "inline") return ` style="${esc(base.join(";"))}"`;
```

`esc()` 把 `"` 转成 `&quot;`，浏览器解析属性时会还原，视觉零影响。

**为什么不在源头去掉引号**：`font-family: SF Pro SC`（去引号）在原站是合法但
语义不同的写法——带空格的字体名必须加引号，去掉会导致浏览器解析成三个字体名。

**回归防护**：单测断言产物中 `style="..."` 内部不出现裸 `"`，
且 `font-family` 的引号以 `&quot;` 形式存在。

### 2.2 协议白名单（P0-B）

在 `util/url.ts` 新增 `assertFetchableUrl()`，`capture()` 入口调用：

```ts
const ALLOWED = new Set(["http:", "https:"]);
if (!ALLOWED.has(new URL(input).protocol)) {
  throw new Error(`只支持 http/https，收到 ${protocol}。file:// 可读取本地文件，出于安全考虑已禁用。`);
}
```

放 `capture()` 而不是只在 CLI 校验——库被直接调用时也要拦住。

### 2.3 url() 解析统一（P1-C）

新增 `util/cssurl.ts`：

```ts
/** 从 CSS 值里遍历所有 url(...)，兼容单/双/无引号 */
export function* iterCssUrls(value: string): Generator<string>
/** 重写 url()，缺失时按 fallback 决定保留原值 */
export function rewriteCssUrls(value: string, resolve: (url: string) => string | null): string
```

三处调用点全部改用它。**`refs.ts` 的漏检随之修复**。

---

## 三、待办（本期不做，但要记着）

- `kage.manifest.json` 无 schema 校验（`verify.ts:95` 裸 cast）
- 浏览器不复用：E2E 12 次冷启动
- `transpile.ts` 655 行，五职责混杂
- 默认值散落（1440/375/"jobs"/"shots"）
