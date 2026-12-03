# 第 44 轮（批次 2/5）：codegen 模块 code review

> 日期：2026-12-03 · 轮次：44
> 范围：`packages/core/src/codegen/` 5 个文件（2312 行）+ 新增 `util/urlattr.ts`
> 方法：逐文件读实现 → 构造恶意 IR 真实构建产物 → 检查产物 HTML → 修复 → 测试 → 三组变异 → e2e

---

## 一、P1：产物的 `href` 未做协议白名单（点击即执行脚本）

### 复现

给采集到的 `<a href>` 喂各种协议，真实执行 `transpile()`，读产物 HTML：

```
产物 href: "javascript:alert(1)"
产物 href: "JaVaScRiPt:alert(2)"
产物 href: " javascript:alert(3)"
产物 href: "data:text/html,&lt;script&gt;alert(4)&lt;/script&gt;"
产物 href: "vbscript:msgbox(1)"
```

原实现只有 `esc()`：

```ts
return ` href="${esc(node.href)}" rel="noopener noreferrer"`;
```

`esc` 转义 `& < > "`，能防住属性截断，但**协议本身带执行语义**，转义不掉。

### 影响

产物是给用户「拿去做自有项目」的。原站（或任何被采集的页面）只要有一个
`<a href="javascript:...">`，克隆产物在用户点它时就会在**用户自己的站点**上执行脚本。
这不是远端 XSS（需要用户点击），但它是**把后门打包进交付物**，性质同样严重。

### 修复：`util/urlattr.ts`

| 函数 | 规则 |
|---|---|
| `isSafeLinkHref` | 允许 `http/https/mailto/tel` + 相对路径 / 锚点 / 协议相对（`//host`）；拒绝 `javascript/vbscript/data/file` 及一切未知协议 |
| `isSafeResourceSrc(src, kind)` | `img` 额外允许 `data:image/…`；`iframe` 连 `data:` 都不允许 |

**归一化是关键**：浏览器解析 URL 时会丢弃前导空白与控制字符，所以
`" javascript:..."` 会被当成 `javascript:` 执行。只写 `startsWith("javascript:")`
会被这一招绕过（实测可行）。所以先做同样的归一化再判断。

接入点：

- `renderTagOf`：非法 `href` 的 `<a>` **降级为 `<div>`**（否则是个点不动的 `a`，语义也不对）
- `renderExtraAttrs`：非法 `href` 不输出 `href`
- `<img src>` / `<iframe src>`：非法协议不落属性

> 注意职责边界：这里**不管 SSRF**。产物里的 URL 是用户在浏览器打开时才请求的，
> Node 侧不主动拉取 —— 这与 `downloadAssets` 的 fetch 是两回事（transpile 里已有注释说明）。

---

## 二、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `urlattr.test.ts` 6 条（正常放行 / 10 种执行协议变体 / 空值 / img data:image / iframe 更严）+ `transpile` 产物级 4 条 |
| 变异 1：`isSafeLinkHref` 恒真 | **2 条红** |
| 变异 2：去掉前导空白归一化 | **3 条红**（含产物级用例）|
| 变异 3：transpile 不调用白名单 | **2 条红** |
| e2e 6 站 | 见下 |

### e2e（6 站）

```
example 99.6/0 · vuejs-doc 98.9/0 · vuejs-inner 99.2/0 · apple 98.9/-1.7(移动端)
people 92.9/+0.1 · element-plus 98.2/-0.1
汇总：PASS 5 / WARN 1 / FAIL 0（桌面均 98.5 · 移动均 97.6）
```

**apple 的移动端 WARN 与本轮改动无关，已用回退证明**：

- 该站点产物里被白名单拦掉的 URL 数量为 **0**（`a=247 img=1`，`被拦 href=0 src=0`）
- 把 `transpile.ts` 回退到 HEAD（无白名单）重跑 apple：**同样 `95.4 / -1.7 WARN`**
- 结论：apple 当日站点内容漂移 + 移动端采集抖动，属外部因素，非代码缺陷

people 桌面分从 95.9 → 92.9 同为同一原因（站点内容变化）；两站均未触碰被拦 URL。

---

## 三、审过无问题（附依据）

| 文件 | 结论 |
|---|---|
| `prune.ts` | `isPaintless` 覆盖 text/src/`d`(SVG 路径)/伪元素/risk/绘制类属性；`outline-style:none` 的特判有实测依据（不做会让 499/589 节点剪不掉）；`countChildren` 保留结构容器是像素零代价（注释有 A/B 数据） |
| `layout.ts` | `tryDir` 的 R1~R12 每一条都有拒因与实测说明；负 gap / 负 padding / 溢出都显式拒绝（fail-closed，不是 fail-open）；`containerDeclCost` 与实际发码条数严格对应 |
| `tokenvars.ts` | 颜色域**刻意不做值替换**（hex vs rgb 格式不同、rgba 无法还原），注释写明「宁可漏换」；`pruneUnusedVars` 只保留实际引用的变量，避免 `:root` 膨胀 |
| `templates.ts` | `readableName` 先拆词再过滤（修过「整串判前缀导致 vt-flyout-button 被丢」）；`classifyAll` 需要全局兄弟视角，做成批量而非逐节点，理由充分 |

---

## 四、批次结论

- 修复 1 处 P1（产物可携带执行脚本的链接）
- 新增 1 个可复用纯函数模块（后续 `<img src>` / `<iframe>` / CSS `url()` 都能复用）
- 单测 649 → **659**
- e2e 回归确认正常站点的合法链接/图片完全不受影响

## 五、教训

1. **转义 ≠ 安全**。`esc` 只防属性截断，防不住协议语义。凡是「把不可信 URL 写进 HTML 属性」，都需要协议白名单。
2. **白名单要做归一化**。浏览器会忽略前导空白/控制字符，检查逻辑必须与浏览器解析一致，否则 `" javascript:"` 直接绕过。
3. **交付物里的后门也是后门**。克隆产物会被用户拿去上线，产物里的 `javascript:` 链接等于把风险转嫁给用户。
