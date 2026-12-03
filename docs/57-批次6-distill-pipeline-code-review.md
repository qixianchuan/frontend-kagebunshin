# 第 48 轮（批次 6/7）：distill + pipeline code review

> 日期：2026-12-03 · 轮次：48
> 范围：`distill/tokens.ts`（693）+ `distill/color.ts`（165）+ `pipeline/index.ts`（150）
> 补漏说明：前 5 批按 `capture/codegen/verify/util/ir` 切分，**漏了 distill 与 pipeline** ——
> 这轮补齐（共 1008 行）。

---

## 一、P2：圆角/阴影令牌命名撞车 → 下游静默丢令牌

### 复现

造 5 档圆角 / 5 档阴影（都满足 `minUsage`），提取后：

```
radius 名字: radius-sm, radius-md, radius-lg, radius-xl, radius-xl   ← 重名
shadow 名字: shadow-sm, shadow-md, shadow-lg, shadow-xl, shadow-xl   ← 重名

radius 变量数: 4  （令牌数 5）
```

`buildTokenVars` 是 `Map<name, value>` + `set(value → varName)`，同名令牌后者覆盖前者：

- 令牌表里**有 5 个**
- 变量表里**只剩 4 个**

第 5 档圆角/阴影在产物里**引用不到变量**，退回字面值 —— 与 `distill/tokens.ts` 文件头
「同一元素的 padding 不能一半 var 一半字面值」的设计目标直接冲突。

### 根因

```ts
`radius-${labels[Math.min(idx, labels.length - 1)]}`   // idx=4 也得到 "xl"
`shadow-${["sm","md","lg","xl"][Math.min(i, 3)]}`      // i=4 也得到 "xl"
```

`Math.min(idx, 3)` 把「超出预设档位」钳回最后一档。注释里已经为 `pill` 修过一次同类问题
（「980px 被叫成 radius-md」），但只处理了 pill，没处理「档位超过 4 个」的情况。

### 修复

超出预设档位后用**数值/序号**命名，保证唯一：

- 圆角：`idx < 4` → `radius-sm/md/lg/xl`；`idx >= 4` → `radius-20`（取 px 值，`.` 变 `p`）
- 阴影：前 4 个 → `shadow-sm/md/lg/xl`；之后 → `shadow-5`、`shadow-6`
- `pill`（≥100px）保持单独命名且不占序号（原有行为不变）

---

## 二、P3：`pipeline` 不转发 3 个 `TranspileOptions` 字段（契约缺口）

`TranspileOptions` 有 15 个字段，`BuildRequest` 只覆盖 12 个，
`toTranspileOptions` 因此**静默丢弃** `selfContained` / `rules` / `tokenDomains`。

### 影响判定

当前 CLI 与 Web 都没用这 3 个字段（已 grep 确认），所以**不是现存缺陷**。
但 `pipeline` 的文件头明写「接 Web/API 时要复用编排，不该让下一个消费者抄一遍再漂移」——
下一个消费者传 `rules` 会被无声忽略，且没有任何编译错误提示（`BuildRequest` 上没有该字段，
TS 会报错；但从 `TranspileOptions` 视角看是「编排层丢了参数」）。

### 处理

补齐 3 个字段的类型与转发（不传时不写 `undefined` 键，保持既有测试约定）。

---

## 三、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `distill-naming.test.ts` 4 条（5 档圆角/阴影唯一 + 下游变量数一致、4 档内仍用语义名、pill 不占序号）+ pipeline 2 条 |
| 变异 1：radius 钳回 `xl` | **5 档圆角用例红** |
| 变异 2：shadow 钳回 `xl` | **5 档阴影用例红** |
| 变异 3：移除 3 个转发 | **转发用例红** |
| 单测总数 | 675 → **681**（49 文件）|

---

## 四、审过无问题（附实测数据）

### `distill/color.ts`

| 检查 | 实测 |
|---|---|
| `rgba(0,0,0,0)` 的 `a=0` 保留 | ✓（不会被当成不透明黑） |
| sRGB→OKLCH→sRGB 往返误差 | 6 组样本**最大通道误差 0** |
| 色阶 10 档严格单调 | 4 个蓝色系样本全部 `单调降=true` |
| 色阶无重复色 | 4 个样本均 `10/10` 唯一（注释里「element-plus 两个相同」的问题确实已修） |
| 灰色也生成 10 档 | ✓ |
| `ΔE(359°, 1°)` | `0.00524` —— 极小的正确结果（先转直角坐标再算距离） |

### `distill/tokens.ts`

| 检查 | 结论 |
|---|---|
| 颜色聚类 | 贪心「与已有簇取最近」+ ΔE；代表色取用量最大的原始值（不取平均，避免造出站点里不存在的颜色） |
| 中性/品牌分族 | `c < 0.04` 分界；中性按亮度命名 `bg/border/text`，重名加序号 |
| 间距模式判定 | 用「累计覆盖 50% 用量的最小集合」而非固定 top5，有构造反例说明为何固定 N 不可靠 |
| 字号吸附 | 0.5px 吸附后合并；超过 8 档时**最大字号必留**（否则 display 消失） |
| 行高归一化 | `24px/16px → 1.5` 比值形式；`normal` 兜底 1.5 |
| 圆角四角不同 | 取最大角值作代表 |

### `pipeline/index.ts`

`toTranspileOptions` 的默认值（file / flex / 不令牌化 / flow=true）与 R23 起的口径一致；
`mobileBuildRequest` 把「移动端与桌面的差异」收敛为 `snapshot` + `outSuffix` 两个字段。

---

## 五、教训

1. **`Math.min(idx, len-1)` 是命名撞车的典型写法**。凡是「按序号取预设名」的地方，都要问「超出预设之后叫什么」。
2. **令牌表的唯一性是下游使用的前提**。重复命名不会报错，只会让一个真实值在变量表里消失 —— 必须用测试断言「令牌数 == 变量数」。
3. **编排层的字段缺口是静默的**。`TranspileOptions` 加字段时，`BuildRequest` + `toTranspileOptions` 两处都要同步，否则编排层成为「参数黑洞」。
