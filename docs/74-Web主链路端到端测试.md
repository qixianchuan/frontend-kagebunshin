# 第 64 轮：Web 工作台主链路从未被端到端跑过

> 日期：2026-12-03 · 轮次：64
> 起手：Web 工作台的完整链路（`POST → 采集 → SSE → 终态 → 下载 zip`）从没真实跑过
> 结论：**链路本身是通的**（真实跑通，评分 99.7，58KB zip 可解压可用）；
> 但**测试是空的** —— 补测试时又抓到 1 个真缺陷 + 2 个空转断言。

---

## 一、先真实跑一遍：链路是通的

```bash
POST /api/jobs  → 201  id=20261203191933-9f951c9d  status=S1
SSE 收到 6 个事件，终态=S4，用时 4.8s
  score={"total":99.7,"grade":"优秀","pixel":99.6,"visual":0.994,"structure":1}
  artifacts={"html":"out/index.html","css":"out/css/style.css","report":"out/report.json",...}
GET /download → 200 58KB content-type=application/zip
```

zip 解压后 `file://` 直接打开：

```
title="Example Domain · kage clone"  文字=779  console错误=0  失败资源=0  stylesheet=1
```

**用户唯一会走的那条路，是通的。**

## 二、但测试是空的

`packages/web/test/` 下原有 7 个文件，逐个看：

| 文件 | 覆盖的是什么 | 有没有覆盖主链路 |
|---|---|---|
| `http.test.ts` | 坏输入 / 越界 / 413 | ❌ |
| `ui.test.ts` | 前端渲染与交互，但 **`addInitScript` 把 `EventSource` 和 `POST /api/jobs` 都桩掉了** | ❌ |
| `sse.test.ts` / `jobs-lifecycle.test.ts` | 喂假任务 | ❌ |

**`POST → 真实采集 → SSE 推进 → 终态 → 下载 zip` 一次都没跑过。**

这意味着：`runPipeline` 里任何一处接线错误（比如某个 `push()` 没调用、artifacts 路径拼错、
zip 里少文件）都不会被测试发现 —— 只有人真的去点一遍才知道。

## 三、新增端到端测试（真实 example.com）

`packages/web/test/pipeline-e2e.test.ts`，断言链：

1. `POST` 返回 201，id 形状合法（`/^\d{14}-[0-9a-f]{8}$/`）
2. SSE **真的推进了**（≥3 个事件，不是一步跳到终态）
3. 终态是 `S4`，`score.total > 80`
4. `artifacts.html` 指向的文件 **`GET` 得到 200 且是 HTML**
5. 下载的 zip **真的解压**，含 `如何查看.txt` + `index.html`，且说明文件写的是**真实入口名**

## 四、补测试时抓到的问题

### 真问题 1：测试把「链路坏了」伪装成「外网不可达」

第一版这么写：

```ts
if (!last) { online = false; return expect(true).toBe(true); }   // 跳过
```

变异验证时把终态 `S4` 改成 `S3`（永不终态）—— 测试**跳过**而不是失败。
也就是说：**真故障会被伪装成跳过**，这个测试等于没有约束力。

修法：只有「POST 就失败」才算外网不可达；**POST 成功了却收不到事件，必须 FAIL**：

```ts
expect(events, "任务已创建却收不到任何 SSE 事件 —— 链路有问题").toBeGreaterThan(0);
expect(last).not.toBeNull();
```

复验：`S4→S3` 变异现在**正确变红**（`expected 'S3' to be 'S4'`）。

### 真问题 2：`zip.test.ts` 的断言是空转的

原用例：产物里只有 `quick-start.html` + manifest 指向它。
即使实现**完全忽略 manifest**、靠「扫第一个 html」兜底，也会得到 `quick-start.html` ——
断言照样绿。变异验证实测：忽略 manifest → 3 条测试全绿。

补一条能区分的用例：**顶层放 `decoy.html`（兜底会选它），真正的入口在 `zh-CN/index.html`（只有读 manifest 才知道）**。
复验：忽略 manifest → 现在**变红**。

### 真问题 3：`afterAll` 因 SSE + keep-alive 卡到超时

测试**本身通过了**（✓ 9s），但 `afterAll` 的 `server.close()` 一直等 SSE 连接自然断开，
10s 后 hook 超时 → 整条被记成 **失败的测试文件**。

修法：先 `closeAllConnections()` 强杀所有连接再 `close()`，并把 hook 超时放宽到 30s。

> 这个坑很隐蔽：**测试通过了，但测试文件被判失败**。如果不看完整输出，
> 会以为是测试写错了，实际是收尾没做对。

---

## 五、验证

| 项 | 结果 |
|---|---|
| 新增测试 | `pipeline-e2e.test.ts` 1 条（5 段断言）+ `zip.test.ts` +1 |
| 变异 1：终态 S4→S3 | **正确变红**（原先会跳过）|
| 变异 2：zip 忽略 manifest | **新用例变红** |
| 单测 | 775 → **777**（62 文件）|
| 稳定性 | 连跑多次全绿 |
| 真实链路 | 99.7 分 / 58KB zip / 解压后 `file://` 零错误 |
| `npm run check` | 全绿 |

---

## 六、教训

1. **「有 7 个测试文件」不等于「主链路被覆盖」**。桩掉外部依赖的测试，测的是「我以为的接线」，
   不是「真实接线」。关键路径必须有至少**一条真跑的**。
2. **跳过（skip）是测试里最危险的输出**。它让「环境没准备好」和「代码坏了」看起来一样。
   只有**前置条件**（如 POST 失败 = 没网）才允许跳过；**已经进入链路之后的失败必须 FAIL**。
3. **断言可能空转**。「忽略 manifest 也能得到正确答案」那种用例，看起来在测，实际什么都没测。
   **变异验证是唯一能发现它的办法** —— 这已经是本会话第 3 次靠变异抓到空转断言。
4. **测试的收尾也要对**。SSE + keep-alive 会让 `server.close()` 挂住；
   测试通过但文件被判失败，比直接失败更难查。
