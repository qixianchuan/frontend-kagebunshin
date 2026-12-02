# 第 38 轮：产物 head 元信息 —— `lang` 照搬源站 + 补 viewport

> 日期：2026-12-02 · 轮次：38
> 起因：产物 `<html lang="zh-CN">` 是硬编码的，且**没有 viewport meta**。
> 对英文/日文站点，前者会让字体选择、断行与屏幕阅读器读音都偏离源站；后者会让手机
> 用默认 980px 布局把绝对定位的产物挤变形。

---

## 一、两个缺陷

### 缺陷 1：`lang` 硬编码 `zh-CN`

```html
<html lang="zh-CN">     <!-- 不管源站是 en / ja / ko -->
```

影响不是「语义正确性」那么虚：

- **CJK 字形随语言变化**：同一个汉字在 `zh` 与 `ja` 下字形不同（如「直」「骨」），字体回退链也不同
- **断行规则**：`lang` 参与 `line-break` / 连字符选择
- **屏幕阅读器**：按 `zh-CN` 读英文内容，发音规则错
- 浏览器「翻译此页」提示也会误判

### 缺陷 2：没有 viewport meta

产物是按采集宽度绝对定位的（桌面 1440 / 移动 375）。手机打开时，浏览器按默认布局宽度 980px 排版再缩放 —— 整页被缩小、字号变得不可读。

正确做法是告诉浏览器「按采集宽度布局」：

```html
<meta name="viewport" content="width=1440">
```

---

## 二、修法

### 2.1 采集端记录源站语言

- `MetaSchema` 新增 **可选** `lang`（0.1 旧快照没有这个字段，读侧按缺省处理）
- 注入脚本采集 `document.documentElement.lang`
- `capture.ts` 桌面/移动两份 meta 都透传

### 2.2 产物照搬 + 转义 + viewport

```ts
const htmlLang = esc(raw.meta.lang || "zh-CN");
const layoutWidth = Math.max(1, Math.round(raw.meta.viewport.width || 1440));
```

```html
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${layoutWidth}">
```

`esc` 转义 `& < > "`：`lang` 来自源站，属于不可信输入，直接拼进属性可以被注入
（`lang='"><script>…'`）。测试里专门有一条注入用例。

---

## 三、验证

| 项 | 结果 |
|---|---|
| 新增测试 | **+4**（lang 照搬 en / 缺省 zh-CN / 注入转义 / viewport 桌面 1440 + 移动 375）|
| 单测总数 | 614 → **618**（39 文件）|
| typecheck / check-docs | 全绿 / 9 项 |
| 变异 1：`lang` 改回硬编码 | **2 条变红** |
| 变异 2：去掉 viewport meta | **1 条变红** |
| 变异 3：`lang` 不转义 | **1 条变红** |
| e2e（6 站像素+移动端）| 见下 |

### e2e 结果（新增 head 元信息后是否影响像素）

```
example 99.6/0 | vuejs-doc 98.9/+0.1 | vuejs-inner 99.2/0 | apple 98.9/0
people 95.9/+0.1 | element-plus 98.2/0
移动端：全部 -0.1 ~ +0.2 内
汇总：6 站 PASS 6 / WARN 0 / FAIL 0（桌面均 98.5 · 移动均 97.8）
```

**零回归**：桌面 Chrome 在 1440 视口下会忽略 viewport meta，各站 `lang` 也与原站一致
（example 无声明 → 退回 zh-CN，但正文全 ASCII，字体无差异）。

---

## 四、教训

1. **产物 head 也是「保真」的一部分**。前面几十轮都在盯正文、SVG、交互，`lang` / `viewport` 这类「看不见的元信息」一直没被审视 —— 而它们直接影响渲染与可读性。
2. **新增 IR 字段必须可选**：`lang` 定为 optional，0.1 旧快照照常加载；否则一次 schema 变更会让所有历史 job 失效。
3. **源站数据一律当不可信**：`lang` 要转义后才能进属性；这与 `title` 的处理一致。

---

## 五、边界

- `viewport` 用**采集宽度**而不是 `device-width`：产物是固定宽度克隆，`width=N` 才能让手机按原布局缩放；`device-width` 会触发响应式断点，但我们的产物没有响应式。
- 移动端产物（`out-mobile`）的 viewport 是 375，与截图视口一致。
- `lang` 只取根元素声明；源站若在局部元素上覆盖语言（`<span lang="ja">`），本轮不处理。
