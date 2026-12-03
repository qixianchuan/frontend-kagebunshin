# 第 45 轮（批次 3/5）：verify 模块 code review

> 日期：2026-12-03 · 轮次：45
> 范围：`packages/core/src/verify/` 10 个文件（2077 行）
> 方法：逐个纯函数读实现 → 构造输入实测 → 修 → 测试 → 变异
> 结论：**2 个判定口径缺陷**（1 假绿、1 假红），均已修复并锁住。

---

## 一、P0（假绿）：移动端 WARN 把桌面 FAIL 降级成 WARN

### 复现

```ts
judgeRow({ score: 50, tolerance: 1.5, nameOk: true, mobileStatus: "PASS", mobileDelta: -3, mobileTolerance: 1.5 })
```

实测输出：

```
WARN  | 桌面 50 分 + 移动端退化 -3 → note="移动端退化 -3，超过容差 1.5"
FAIL  | 桌面 50 分 + 移动端正常    → note="低于 Gate 1（75）"
```

桌面只有 **50 分**（Gate 1 下限是 75），本该 FAIL；只因为移动端也有退化，整行变成了 WARN。
**门禁放行了一个明显不合格的产物** —— 这是最坏的一类缺陷：不是误报，是漏报。

### 根因

移动端分支用 `return` 提前结束：

```ts
if (mobileDelta !== null && mobileDelta < -mobileTolerance) {
  return { status: "WARN", ... };   // ← 桌面判定的后续分支永远执行不到
}
```

把「次要口径」写成了「优先口径」。

### 修复：移动端只记备注，状态取最差

- 移动端分支只设 `mobileStatus` / `mobileNote`，**不 return**
- 桌面 FAIL 的分支保持原样直接返回 → 移动端无法降级
- 全部桌面检查通过后，若 `mobileStatus === "WARN"` 才整体记 WARN（移动端仍是有效信号）

语义：**status = max(桌面, 移动端)**，且 FAIL 永远压过 WARN。

---

## 二、P1（假红）：`checkRefs` 不剥离 `?query` / `#hash`

### 复现

```html
<img src="assets/a.png?v=1">   <!-- 文件存在 -->
<a href="?page=2">q</a>
```

```
missing: [ 'html:?page=2', 'html:assets/a.png?v=1' ]
```

`assets/a.png?v=1` 文件明明存在，因为拼上了 `?v=1` 导致 `existsSync` 为 false。
`?page=2` 是「同文档换查询参数」，本来就没有对应文件。

### 影响

假红会制造无法解释的门禁噪音。`refs.ts` 自己的注释就写明「假绿是这里的高发区」，
但假红同样致命 —— 真缺失会淹没在噪音里，几次之后没人再看这个检查。

### 修复

```ts
function refExists(baseDir: string, ref: string): boolean {
  const clean = ref.split("#")[0]!.split("?")[0]!;
  if (clean === "") return true;          // 纯查询/纯哈希指向当前文档
  return existsSync(path.join(baseDir, clean));
}
```

HTML 与 CSS 两条路径统一使用。

---

## 三、验证

| 项 | 结果 |
|---|---|
| 新增/更新测试 | verdict +3（含 2 条假绿回归）；refs +1 |
| 变异 1：移动端改回提前 `return` | **`桌面退化＋移动端 ERROR 仍 FAIL` 变红** |
| 变异 2：移除收尾的移动端合并 | **4 条移动端用例变红** |
| 变异 3：`refExists` 不剥 query | **refs 用例变红** |
| 单测总数 | 659 → **663** |

### 一次自我纠错（重要）

第一次改完把「桌面通过 + 移动端 WARN」也变成了 PASS —— 那是**过度修正**（把移动端信号丢了）。
补上收尾合并后才对：`status = max(桌面, 移动端)`。

同时发现我在写 `refs.test.ts` 时**覆盖了 HEAD 里已有的 8 条测试**（测试数从 659 掉到 656 才暴露）。
已 `git checkout HEAD --` 恢复原文件，再以追加方式加新用例。核对：HEAD 8 条 → 现在 9 条。

---

## 四、审过无问题

| 文件 | 结论 |
|---|---|
| `fidelity.ts` | `dim()` 对 `source=0` 用 `applicable:false` 而非记 1（有实测假阳性依据）；综合分只累计 applicable 维度；`tooMuch` 检出「产物异常多于原站」的测量失真 |
| `score.ts` | 权重按「有值分项」重新归一化；分项值夹到 `[0,1]`；`weightSum=0` 返回 0 而非 NaN；面积加权（非按权重平均）有实测理由 |
| `structure.ts` | 各处除法均有 `===0` 前置守卫；`countSimilarity` / `tagSimilarity`（多重集 Jaccard）/ `depthSimilarity` 的边界都显式处理 |
| `regions.ts` | 语义标签优先 + 满宽兜底 + 视口权重带，每条规则都对应实测差异分布 |
| `report.ts` | `bw/bh === 0` 提前返回空热点；不可还原项按 risk kind 去重统计 |
| `gap.ts` | `base=0 & rebuilt=0` → `na`；`base=0` → `inf/ inflated`（不参与加权，见 `gap.ts:91`）；比值分类阈值集中 |
| `verify.ts` | `cropTo` 裁到共同尺寸再比；`totalPixels===0` 返回 0；差异标记与 pixelmatch 同阈值（0.1）保证区域口径一致 |

---

## 五、教训

1. **「次要口径」不能有 `return`**。一旦提前返回，它就从「参考信息」变成了「决策者」，而且专门覆盖最严重的失败。
2. **假红和假绿一样会毁掉门禁**。假绿放行坏产物，假红让人不再看检查结果 —— 两者最终都等于「没有门禁」。
3. **改测试文件前先确认它已存在**。我覆盖了 HEAD 里 8 条已有用例，靠「测试总数下降」才发现；应该先 `git log`/`git show` 确认。
