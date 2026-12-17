#!/usr/bin/env node
/**
 * 文档一致性校验器（第 17 轮文档增强）。
 *
 * ## 为什么需要它
 *
 * 本轮事实核查发现 README 里同一份文件写着「455 个单测」和「461 个单测」，
 * docs/14 的「下一步」描述的是一个早已完成的任务。这类错误**人眼扫不出来**，
 * 因为文档有 5700+ 行、22 篇。
 *
 * 所以把「会被信以为真」的断言固化成可执行检查，每次改完代码/文档跑一遍，
 * 比靠人记可靠。
 *
 * ## 校验十八项（对齐项目当前口径 + 本仓库踩过的坑）
 *
 * 1. 文档里反引号/链接中的 docs 路径引用存在
 * 2. docs/README.md 索引与 docs 目录一一对应
 * 3. 当前口径文档无旧值残留（STALE_PATTERNS）
 * 4. README「目录」章节列出的源文件真实存在
 * 5. 文档里的单测数 == `npm test` 实际数
 * 6. 落地记录的「下一步」若标注了「已完成」，其链接目标存在
 * 7. 文档无异常膨胀（>3000 行 = 疑似重复插入污染）
 * 8. 文档无连续重复行（同一行连续 ≥5 次 = 污染）
 *    （7/8 是第 26 轮加的：实测 docs/README 因反复追加同锚点膨胀到 16513 行）
 * 9. 文档无重复段落（≥4 行完全相同）—— 追加式脚本把整段复制多遍时抓出来
 * 10. 根 README.md 的文档索引覆盖 docs/ 全部文档且每篇恰好一次（第 75 轮加）
 *    （第 75 轮实测：根 README 索引被追加式脚本复制出 28 行重复，docs/40 单篇重复 16 次，
 *      而第 2 项只查 docs/README.md、第 8/9 项要求「连续/整段」相同，交错重复全部漏过，9/9 全 PASS）
 * 11. README 与 docs/README.md 的当前文档篇数声明 == docs/ 下编号 Markdown 数
 * 12. README 目录章节**覆盖**全部源文件（每文件恰好一次，集合口径；第 87 轮加）
 *    （第 87 轮实测：60 个 .ts 只登记 35 个，25 个从未出现，而 11/11 全 PASS ——
 *      第 4 项只查「列出的存在」，不查「该列的有没有列」，与第 75 轮同形）
 * 13. 变更史索引表：首列表序号从 1 起连续不重复；最后一个带编号行指向最新文档；
 *    docs/README「最新一轮」指向最大编号（第 92 轮加；第 101 轮收窄并补上未判的 gap）
 * 14. 「我要接手继续做」编号连续且不重复（第 92 轮加）
 * 15. 变更史章节与轮次表逐轮对应：每个轮次章节必须在提交标题/阶段列有且只有一行同轮标记
 *    （第 101 轮加：第 92 轮起表序号 ≠ 轮次号，表 95=第 92 轮……表 101=第 100 轮，
 *      旧第 13 项拿章节号比表序号，数字巧合让缺行/错位也能 PASS）
 * 16. 英文文档内链有效（README.en.md + docs/en/*.md；第 119 轮加）
 * 17. 中英文关键文档语言切换互链完整（第 119 轮加）
 * 18. docs/en 英文文档均被英文文档中心登记、无孤儿（第 119 轮加）
 *
 * 用法：node scripts/check-docs.mjs
 * 输出 [PASS]/[FAIL] + 汇总，失败时 exit 1
 */

import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const ROOT = process.cwd();
const DOCS = path.join(ROOT, "docs");
const results = [];
let failed = 0;

function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail });
  } catch (e) {
    failed++;
    results.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) });
  }
}

function readDoc(f) {
  return readFileSync(f, "utf8");
}

// ---- 1) 文档内 docs 路径引用存在 ----
check("文档内 docs 路径引用有效", () => {
  const bad = [];
  const files = [...readdirSync(DOCS).filter((f) => f.endsWith(".md")).map((f) => path.join(DOCS, f)), path.join(ROOT, "README.md"), path.join(ROOT, "CHANGELOG.md")];
  for (const f of files) {
    if (!existsSync(f)) continue;
    const txt = readDoc(f);
    // markdown 链接
    for (const m of txt.matchAll(/\]\((\.{0,2}\/?[^)#]*\.md)(#[^)]*)?\)/g)) {
      const t = m[1];
      if (t.startsWith("http")) continue;
      const p = path.normalize(path.join(path.dirname(f), t));
      if (!existsSync(p)) bad.push(`${path.relative(ROOT, f)} → ${t}`);
    }
    // 反引号里的 docs/NN-xxx.md（完整文件名）
    for (const m of txt.matchAll(/`docs\/([0-9][0-9]-[^`]+\.md)`/g)) {
      const p = path.join(DOCS, m[1]);
      if (!existsSync(p)) bad.push(`${path.relative(ROOT, f)} → \`docs/${m[1]}\``);
    }
  }
  if (bad.length) throw new Error(`断链 ${bad.length} 处:\n    ${bad.join("\n    ")}`);
  return "全部有效";
});

// ---- 2) docs/README.md 索引与目录一一对应（且每篇只登记一次）----
check("docs 索引与目录一一对应且不重复", () => {
  const idxPath = path.join(DOCS, "README.md");
  if (!existsSync(idxPath)) throw new Error("docs/README.md 不存在");
  const idx = readDoc(idxPath);
  const actual = readdirSync(DOCS)
    .filter((f) => /^[0-9]{2,3}-.*\.md$/.test(f))
    .sort();
  const missing = actual.filter((f) => !idx.includes(f));
  if (missing.length) throw new Error(`索引漏登记 ${missing.length} 篇:\n    ${missing.join("\n    ")}`);
  // 重复登记：追加式脚本（s.replace(anchor, anchor+row)）反复执行时会把同一行插多遍，
  // 「是否包含」查不出来。docs/README 曾因此把 39~41 重复到 27 行（第 30 轮实测）。
  // 只数**索引表格行**（`| [NN]...` / `| [NN-标题]...`），否则「按角色阅读路径」里的
  // 合法文件引用也会被算成重复（实测误报 15 篇）。
  const idxLines = idx.split("\n");
  const duplicated = actual
    .map((f) => {
      // 第 102 轮：编号到 100 变成三位，不能再用 slice(0, 2) 取编号
      const nn = f.match(/^\d+/)?.[0] ?? f.slice(0, 2);
      const rowRe = new RegExp(`^\\|\\s*\\*{0,2}\\s*\\[${nn}[\\]-]`);
      return [f, idxLines.filter((l) => rowRe.test(l)).length];
    })
    .filter(([, n]) => n > 1);
  if (duplicated.length) {
    throw new Error(
      `索引重复登记 ${duplicated.length} 篇:\n    ${duplicated.map(([f, n]) => `${f} ×${n}`).join("\n    ")}`,
    );
  }
  return `${actual.length} 篇全部登记且唯一`;
});

// ---- 3) 当前口径文档无旧值残留 ----
check("当前口径文档无旧值残留", () => {
  // 维护：一旦某个值被证明是旧的，加到这里，防止它回流
  const STALE = [
    { file: "README.md", pattern: /455 个单测/, why: "旧单测数（现 461）" },
    { file: "README.md", pattern: /390 个单测/, why: "更旧的单测数" },
    { file: "README.md", pattern: /437 个单测/, why: "更旧的单测数" },
    { file: "README.md", pattern: /412 个单测/, why: "更旧的单测数" },
    // 第 87 轮：结论已被后续轮次推翻，但原文还挂在「当前状态」里当待办
    { file: "README.md", pattern: /下一轮优先验证截图与 DOM 的一致性采集方案/, why: "R79 已修（冻结 JS 轮播），见 docs/88" },
    { file: "README.md", pattern: /84% 的剩余缺口/, why: "apple 保真当前 90%，84% 是 R27 当时值" },
    // 第 101 轮：R91/R96/R97/R100 已支持显式 aria-controls 折叠面板，旧的「完全不支持交互」结论回流即拦
    { file: "README.md", pattern: /采集交互状态 \| ❌ 未做/, why: "已支持显式 aria-controls 折叠面板，见 docs/98" },
    { file: "README.md", pattern: /如 apple 84%/, why: "apple 保真当前 90%（R27 时 84%）" },
    { file: "README.md", pattern: /不还原交互，只还原/, why: "显式 aria-controls 折叠面板已可切换，见 docs/98" },
    { file: "docs/22-已知限制清单.md", pattern: /只采静态快照，不采交互状态/, why: "R91/R96 起支持显式 aria-controls 折叠面板" },
    { file: "docs/22-已知限制清单.md", pattern: /不采交互状态（hover\/展开）/, why: "显式折叠面板已支持，仅 hover/Tab/表单等不采" },
    { file: "docs/22-已知限制清单.md", pattern: /verify\.ts:381-382/, why: "R98/R99 后 verify.ts 下移到 385-386" },
    { file: "docs/22-已知限制清单.md", pattern: /verify\.ts:385-386/, why: "第102轮在 verify.ts 前部新增门禁采集代码，行号下移到 407-408" },
    { file: "docs/22-已知限制清单.md", pattern: /verify\.ts:407-408/, why: "第104轮新增 VISIBLE_TEXT_SCRIPT 后行号下移到 522-523" },
    { file: "docs/22-已知限制清单.md", pattern: /verify\.ts:522-523/, why: "第105轮资源检查新增 entryRel 后行号下移到 527-528" },
    { file: "docs/22-已知限制清单.md", pattern: /runoob 99 缺 35 个图标字体/, why: "第104轮校准：runoob 35 个伪元素已落地，门禁 v2 通过" },
    // 第 105 轮：用当前代码重跑后更正第 104 轮旧产物误归因，旧结论不能回流
    { file: "README.md", pattern: /apple 99\.3 实测页脚整块被背景层盖住/, why: "第105轮用当前代码重跑 apple 99.7/95.2 门禁通过，旧 out/ 早于 R81" },
    { file: "docs/22-已知限制清单.md", pattern: /第 104 轮实测：apple 99\.3/, why: "第105轮用当前代码重跑四站门禁通过，旧 out/ 早于 R81/R104" },
    { file: "docs/22-已知限制清单.md", pattern: /element-plus 98\.2 → 5 个空壳 SVG/, why: "第105轮重跑 element-plus 99.4/86.1、SVG 12/12 空壳 0 门禁通过" },
    // 第 107 轮：镜像门禁已升级为资源完整 + verifyMirror 画面/破图/字体/本地请求校验
    { file: "README.md", pattern: /资源完整落盘才算通过（镜像门禁）/, why: "第107轮起镜像门禁还包含 verifyMirror 画面校验（像素/破图/字体/本地请求）" },
    // 第 108 轮：verifyMirror 已逐页校验，旧的「只比对入口页」说法不能回流
    { file: "README.md", pattern: /第 107 轮镜像画面校验只比对入口页/, why: "第108轮已逐页校验所有带原站截图的归档页（docs/106）" },
    { file: "docs/22-已知限制清单.md", pattern: /仅入口页做像素比对，子页只纳入本地请求失败统计/, why: "第108轮已支持子页逐页校验" },
    // 第 106 轮：SVG 图形原语已支持，旧的「rect/circle 等退化为 div」说法不能回流
    { file: "README.md", pattern: /SVG 仅 `svg\/path\/g` 输出真标签/, why: "第106轮已支持 rect/circle/polygon/use/defs/clipPath/渐变/stop" },
    { file: "docs/22-已知限制清单.md", pattern: /rect\/circle\/ellipse\/polygon\/use\/defs\/clipPath` 等仍退化为 `div`/, why: "第106轮已支持 SVG 图形原语与定义元素" },
    // 第 103 轮：镜像支持同域多页 BFS，旧的「只抓入口页」说法不能回流
    { file: "README.md", pattern: /仍只抓入口页，不整站爬取/, why: "第103轮已支持同域多页 BFS（Web 默认 6 页 / CLI --pages）" },
    { file: "README.md", pattern: /只抓入口页 \+ 预热 5 个站内路由 chunk/, why: "第103轮已支持同域多页 BFS" },
    { file: "docs/22-已知限制清单.md", pattern: /只抓入口页 \+ 预热最多 5 个站内路由 chunk/, why: "第103轮已支持同域多页 BFS" },
  ];
  const hit = [];
  for (const { file, pattern, why } of STALE) {
    const p = path.join(ROOT, file);
    if (existsSync(p) && pattern.test(readDoc(p))) hit.push(`${file}: ${pattern} (${why})`);
  }
  if (hit.length) throw new Error(`发现旧值残留:\n    ${hit.join("\n    ")}`);
  return `${STALE.length} 条规则无残留`;
});

// ---- 4) README「目录」章节列出的源文件存在 ----
check("README 目录章节的文件真实存在", () => {
  const txt = readDoc(path.join(ROOT, "README.md"));
  const start = txt.indexOf("## 目录");
  const end = txt.indexOf("## 当前状态");
  if (start < 0 || end < 0) throw new Error("README 找不到「目录」或「当前状态」章节");
  const block = txt.slice(start, end);
  const bad = [];
  // core 相对 packages/core，web 相对 packages/web
  let base = "packages/core";
  for (const line of block.split("\n")) {
    if (/^\s*web\//.test(line)) base = "packages/web";
    const m = line.match(/(src\/[\w/.-]+\.(ts|js|html|css))/);
    if (!m) continue;
    const p = path.join(ROOT, base, m[1]);
    if (!existsSync(p)) bad.push(`${base}/${m[1]}`);
  }
  if (bad.length) throw new Error(`目录章节列了不存在的文件:\n    ${bad.join("\n    ")}`);
  return "全部存在";
});

// ---- 5) 文档里的单测数 == 实际 ----
check("文档单测数与实际一致", () => {
  let actual;
  try {
    const raw = execFileSync(process.execPath, [path.join(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--reporter=basic"], {
      cwd: ROOT, encoding: "utf8", timeout: 300000, maxBuffer: 16 * 1024 * 1024,
    });
    // 剥离 ANSI 颜色码（vitest 彩色输出会插 \x1b[32m 之类，导致正则匹配不到）
    const out = raw.replace(/\x1b\[[0-9;]*m/g, "");
    const m = out.match(/Tests\s+(\d+)\s+passed/);
    if (!m) throw new Error("无法从 vitest 输出解析测试数");
    actual = Number(m[1]);
  } catch (e) {
    // 未取得实测结果就不能宣称文档计数一致，执行失败必须使门禁失败。
    throw new Error(`无法完成测试数核对：${String(e).slice(0, 240)}`);
  }
  // 只查「当前口径」文档，不查历史落地记录。
  //
  // 历史文档里的「33 个单测」「56→77」是**当时的留痕**，按 skill 铁律不改写历史；
  // 把它们也纳入校验会让校验器天天报错（实测踩过：docs/10 写 33 是历史事实）。
  // 当前口径 = README + docs/README + docs/22。docs/23 已归档，其 868 是当时基线，不代表现状。
  // CHANGELOG 刻意排除：它的职责就是记录「旧值 → 新值」，里面必然有旧单测数，
  // 纳入校验会导致「记录口径变更」这件事本身被当成错误。
  const files = [
    path.join(ROOT, "README.md"),
    path.join(DOCS, "README.md"),
    path.join(DOCS, "22-已知限制清单.md"),
  ].filter((f) => existsSync(f));
  const bad = [];
  for (const f of files) {
    const txt = readDoc(f);
    for (const m of txt.matchAll(/(\d+)\s*个单测/g)) {
      const claimed = Number(m[1]);
      if (claimed !== actual) bad.push(`${path.relative(ROOT, f)} 声称 ${claimed}，实际 ${actual}`);
    }
    // 「N / N 通过」这种写法——但**只认单测上下文**。
    // 实测误伤：docs/23 有一行「文档一致性 | npm run check-docs | 6 / 6 通过」，
    // 那是**文档校验 6 项**，不是单测。用同行含「单测」过滤掉。
    for (const line of txt.split("\n")) {
      if (!/单测|单元测试/.test(line)) continue;
      for (const m of line.matchAll(/(\d+)\s*\/\s*\d+\s*通过/g)) {
        const claimed = Number(m[1]);
        if (claimed !== actual) bad.push(`${path.relative(ROOT, f)} 声称 ${claimed}/N 通过，实际 ${actual}`);
      }
    }
  }
  if (bad.length) throw new Error(`单测数不一致:\n    ${bad.join("\n    ")}`);
  return `全部为 ${actual}`;
});

// ---- 6) 「已完成」批注的链接目标存在 ----
check("校订批注的链接目标存在", () => {
  const files = readdirSync(DOCS).filter((f) => f.endsWith(".md"));
  const bad = [];
  for (const f of files) {
    const txt = readDoc(path.join(DOCS, f));
    // 只在含「校订」的段落里检查
    for (const line of txt.split("\n")) {
      if (!line.includes("校订") && !line.includes("已完成")) continue;
      for (const m of line.matchAll(/\]\(([0-9][0-9]-[^)]+\.md)\)/g)) {
        const p = path.join(DOCS, m[1]);
        if (!existsSync(p)) bad.push(`${f} → ${m[1]}`);
      }
    }
  }
  if (bad.length) throw new Error(`批注指向不存在的文档:\n    ${bad.join("\n    ")}`);
  return "全部有效";
});

// ---- 7) 文件行数异常（>3000 行 = 疑似重复污染）----
// 实测踩过：docs/README.md 因反复追加同一锚点，指数级重复到 16513 行（1.6MB）。
// 这类污染人眼扫不出来（前 40 行看起来完全正常），必须靠行数上限兜住。
check("文档无异常膨胀（>3000 行疑似重复污染）", () => {
  const files = [path.join(ROOT, "README.md"), path.join(ROOT, "CHANGELOG.md"), ...readdirSync(DOCS).filter((f) => f.endsWith(".md")).map((f) => path.join(DOCS, f))];
  const bad = [];
  for (const f of files) {
    if (!existsSync(f)) continue;
    const n = readDoc(f).split("\n").length;
    if (n > 3000) bad.push(`${path.relative(ROOT, f)}: ${n} 行`);
  }
  if (bad.length) throw new Error(`文件异常膨胀（疑似重复插入）:\n    ${bad.join("\n    ")}`);
  return `全部 < 3000 行`;
});

// ---- 8) 文档连续重复行（同一非空行连续 ≥5 次 = 污染）----
// 与行数上限互补：短文件也可能被局部污染（重复 10 行但总量不大）。
check("文档无连续重复行污染", () => {
  const files = [path.join(ROOT, "README.md"), path.join(ROOT, "CHANGELOG.md"), ...readdirSync(DOCS).filter((f) => f.endsWith(".md")).map((f) => path.join(DOCS, f))];
  const bad = [];
  for (const f of files) {
    if (!existsSync(f)) continue;
    const lines = readDoc(f).split("\n");
    let run = 1;
    for (let i = 1; i <= lines.length; i++) {
      const cur = (lines[i] ?? "").trim();
      const prev = (lines[i - 1] ?? "").trim();
      if (cur !== "" && cur === prev) {
        run++;
        if (run === 5) bad.push(`${path.relative(ROOT, f)} 第 ${i + 1} 行附近连续重复 5 次: ${cur.slice(0, 50)}`);
      } else {
        run = 1;
      }
    }
  }
  if (bad.length) throw new Error(`连续重复行:\n    ${bad.join("\n    ")}`);
  return "无连续重复 ≥5 次";
});

// ---- 9) 文档无重复段落（≥4 行完全相同的段落出现 >1 次）----
// 为什么需要：`s.replace(old, old + new)` 这类追加写法一旦 new 里包含 old，
// 每次执行都会把整段复制一遍（docs/README 16513 行、docs/22 的限制B 重复 2 次都是这个原因）。
// 连续重复行检查（第 8 项）抓不到「整段复制但行内容各异」的情况，这项补上。
check("文档无重复段落（≥4 行完全相同）", () => {
  const files = [path.join(ROOT, "README.md"), path.join(ROOT, "CHANGELOG.md"), ...readdirSync(DOCS).filter((f) => f.endsWith(".md")).map((f) => path.join(DOCS, f))];
  const bad = [];
  for (const f of files) {
    if (!existsSync(f)) continue;
    const paras = readDoc(f)
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter((p) => p.split("\n").length >= 4);
    const seen = new Map();
    for (const p of paras) {
      const key = p.replace(/\s+/g, " ");
      const hit = seen.get(key);
      if (hit) {
        bad.push(`${path.relative(ROOT, f)} 段落重复：${p.split("\n")[0].slice(0, 60)}`);
      } else {
        seen.set(key, true);
      }
    }
  }
  if (bad.length) throw new Error(`重复段落:\n    ${bad.join("\n    ")}`);
  return "无 ≥4 行重复段落";
});

// ---- 10) 根 README.md 的文档索引：覆盖全部文档且每篇恰好一次 ----
// 为什么需要（第 75 轮）：
//   根 README 的「## 文档」索引表曾出现 28 行重复（docs/40 单篇 16 次、docs/39 8 次），
//   全表 111 行而实际只有 84 篇。当时 check-docs **9/9 全 PASS** —— 因为：
//   - 第 2 项只校验 docs/README.md 的索引，不看根 README；
//   - 第 8 项要求**连续** ≥5 行相同，这里是 37~42 交错重复，永远凑不出连续 5 行；
//   - 第 9 项要求整段 ≥4 行**顺序完全相同**，交错重复同样躲过。
//   索引表是「有哪些文档」的唯一入口，重复行会让人以为有 111 篇。按集合口径查：
//   每篇 docs/NN-*.md 在索引行里出现次数必须 == 1。
check("根 README 文档索引完整且不重复", () => {
  const readme = path.join(ROOT, "README.md");
  if (!existsSync(readme)) throw new Error("README.md 不存在");
  const lines = readDoc(readme).split("\n");
  // 只数索引表格行（`| [docs/xx-...](docs/xx-...md)`），正文里的交叉引用不算。
  const rowRe = /^\|\s*\*{0,2}\s*\[docs\//;
  const targets = [];
  for (const line of lines) {
    if (!rowRe.test(line)) continue;
    const m = line.match(/\((docs\/[^)\s]+\.md)\)/);
    if (m) targets.push(m[1]);
  }
  const actual = readdirSync(DOCS)
    .filter((f) => /^[0-9]{2,3}-.*\.md$/.test(f))
    .map((f) => `docs/${f}`)
    .sort();
  const count = new Map();
  for (const t of targets) count.set(t, (count.get(t) ?? 0) + 1);
  const missing = actual.filter((t) => !count.has(t));
  const dup = [...count.entries()].filter(([t, n]) => n > 1 && actual.includes(t)).map(([t, n]) => `${t} ×${n}`);
  const unknown = [...count.keys()].filter((t) => !actual.includes(t) && t !== "docs/README.md");
  const problems = [];
  if (missing.length) problems.push(`漏登记 ${missing.length} 篇:\n    ${missing.join("\n    ")}`);
  if (dup.length) problems.push(`重复登记 ${dup.length} 篇:\n    ${dup.join("\n    ")}`);
  if (unknown.length) problems.push(`指向不存在的文档:\n    ${unknown.join("\n    ")}`);
  if (problems.length) throw new Error(problems.join("\n  "));
  return `${actual.length} 篇各登记 1 次（索引行 ${targets.length} 行）`;
});

// ---- 13) 变更史索引表：序号连续不重复；最新文档有登记 ----
// 为什么需要（第 92 轮）：CHANGELOG 的轮次索引表停在 R88，R89~R91 只在正文有章节，
// 而 check-docs 12/12 全 PASS —— 既有的第 10 项只查「根 README 的 docs 索引」。
// 第 101 轮收窄：原判据拿 `## 第 n 轮` 的 n 去比轮次表首列表序号，但第 92 轮起
// 表序号 ≠ 轮次号（表 95=第 92 轮……表 101=第 100 轮），数字巧合让缺行/错位也能 PASS；
// 逐轮对应改由第 15 项按提交标题/阶段列的轮次标记判定。
// 判据：① 索引序号从 1 起连续、不重复；
// ② 最后一个带文档编号的行必须指向 docs 编号最大的一篇；
// ③ docs/README 的「最新一轮」必须指向 docs 下编号最大的文档。
check("变更史索引表连续且最新文档有登记", () => {
  const text = readDoc(path.join(ROOT, "CHANGELOG.md"));
  const rows = [];
  // 只认轮次索引表：第二列是反引号包裹的提交标题。
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*(\d+)\s*\|\s*`/);
    if (m) rows.push(Number(m[1]));
  }
  const problems = [];
  const dup = rows.filter((n, i) => rows.indexOf(n) !== i);
  if (dup.length) problems.push(`索引序号重复：${[...new Set(dup)].join(", ")}`);
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  // 第 101 轮补：原代码算了 gap 却没写进 problems，注释承诺的「序号连续」是空的。
  const gapIndex = sorted.findIndex((n, i) => n !== i + 1);
  if (gapIndex >= 0) problems.push(`索引序号不连续：第 ${gapIndex + 1} 行应为 ${gapIndex + 1}，实际 ${sorted[gapIndex]}`);
  // 删末尾行会让「元素 == 下标+1」全部成立，必须独立校验末位：索引表里
  // **最后一个带文档编号的行**必须指向 docs 编号最大的一篇。基准取自文件系统，删行不会把它带偏。
  // 注意：没有新文档的轮次（纯代码/校验器轮）文档列是「—」，因此末尾可能连续多行不带编号，
  // 不能拿「最后一行」当基准——要取「最后一行仍带 2~3 位编号的」。
  const indexRows = text.split("\n").filter((l) => /^\|\s*\d+\s*\|\s*`/.test(l));
  let linkedDoc = null;
  for (const row of indexRows) {
    const m = row.match(/`(\d{2,3})`\s*\|/);
    if (m) linkedDoc = Number(m[1]); // 取最后一个带编号的
  }
  const maxDoc = Math.max(...readdirSync(DOCS).filter((f) => /^[0-9]{2,3}-.*\.md$/.test(f)).map((f) => Number(f.match(/^\d+/)?.[0] ?? 0)));
  if (linkedDoc === null) problems.push("索引表没有任何文档编号列");
  else if (linkedDoc < maxDoc) {
    problems.push(`索引最后一个带编号行指向 docs/${linkedDoc}，最新文档已是 ${maxDoc}，末尾缺行`);
  }

  const docsIdx = readDoc(path.join(DOCS, "README.md"));
  const maxNo = maxDoc;
  const latest = docsIdx.match(/>\s*\*\*最新一轮\*\*：\[`(\d{2,3})-/);
  if (!latest) problems.push("docs/README.md 缺「最新一轮」声明");
  else if (Number(latest[1]) !== maxNo) problems.push(`「最新一轮」指向 ${latest[1]}，最大编号是 ${maxNo}`);
  if (problems.length) throw new Error(problems.join("\n    "));
  return `索引连续 1~${sorted.length}；最新一轮=${maxNo}`;
});

// ---- 15) 变更史章节与轮次表逐轮对应（第 101 轮加）----
// 第 13 项曾把 `## 第 n 轮` 的 n 当作表序号去比对，但第 92 轮起表序号 ≠ 轮次号：
// | 95 | feat(第92轮) ... | ... | 101 | feat(第100轮) ... |
// 章节号 100 恰好撞上表 100（实际第 99 轮）也能 PASS —— 数字巧合掩盖了错位。
// 判据：每个顶层 `## R<n>` / `## 第<n>轮` 章节解析出轮次号（可多个，如 R78/R79），
// 轮次表的**提交标题列或阶段列**里必须有且只有一行带同一轮标记（第n轮 / R<n>）。
check("变更史章节与轮次表逐轮对应", () => {
  const text = readDoc(path.join(ROOT, "CHANGELOG.md"));
  const sections = new Map(); // 轮次号 -> 章节标题
  for (const line of text.split("\n")) {
    const hm = line.match(/^##\s+(.+)$/);
    if (!hm) continue;
    const head = hm[1];
    if (!/^(?:R\d+|第\s*\d+\s*轮)/.test(head)) continue; // 只看轮次章节；日期类小节跳过
    const nums = [];
    for (const m of head.matchAll(/\bR(\d+)\b/g)) nums.push(Number(m[1]));
    for (const m of head.matchAll(/第\s*(\d+)\s*轮/g)) nums.push(Number(m[1]));
    for (const n of nums) if (!sections.has(n)) sections.set(n, head);
  }
  // 轮次表数据行：| 序号 | `提交标题` | 阶段 | 文档 | 关键产物 |
  const rows = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*(\d+)\s*\|\s*`([^`]+)`\s*\|\s*([^|]*)\|/);
    if (m) rows.push({ seq: Number(m[1]), title: m[2], stage: m[3] });
  }
  const problems = [];
  for (const [n, head] of [...sections.entries()].sort((a, b) => a[0] - b[0])) {
    const roundRe = new RegExp(`第\\s*${n}\\s*轮`);
    const rRe = new RegExp(`(^|[^A-Za-z0-9])R${n}(?![0-9])`);
    const hit = rows.filter((r) => {
      const hay = `${r.title} ${r.stage}`;
      return roundRe.test(hay) || rRe.test(hay);
    });
    if (hit.length === 0) problems.push(`章节「${head}」在轮次表里找不到带第${n}轮/R${n}标记的行`);
    else if (hit.length > 1) problems.push(`章节「${head}」匹配到 ${hit.length} 行：表 ${hit.map((r) => r.seq).join("、")}`);
  }
  if (problems.length) throw new Error(problems.join("\n    "));
  return `${sections.size} 个轮次号均唯一对应 1 行（轮次表 ${rows.length} 行）`;
});

// ---- 14) 「我要接手继续做」编号连续且不重复 ----
// 第 92 轮实测：补回漏登的 96 之后，后面原有 11~13 没跟着重排，出现两个 14。
// 编号重复会让「第 N 步读哪篇」产生歧义，而上面所有检查都只看链接是否有效。
check("接手阅读路径编号连续", () => {
  const text = readDoc(path.join(DOCS, "README.md"));
  const start = text.indexOf("### 我要接手继续做");
  if (start < 0) throw new Error("docs/README.md 缺「我要接手继续做」章节");
  const tail = text.slice(start + 1);
  const end = tail.indexOf("\n### ");
  const block = end < 0 ? tail : tail.slice(0, end);
  const nums = [...block.matchAll(/^(\d+)\.\s/gm)].map((m) => Number(m[1]));
  if (nums.length === 0) throw new Error("章节内没有编号条目");
  const bad = nums.findIndex((n, i) => n !== i + 1);
  if (bad >= 0) throw new Error(`第 ${bad + 1} 条编号应为 ${bad + 1}，实际 ${nums[bad]}（编号 ${nums.join(",")}）`);
  return `${nums.length} 条均连续`;
});

// ---- 11) 当前文档篇数声明与实际编号文档数一致 ----
// 第 78 轮：新增文档后索引集合已正确增加，但 README 的「N 篇怎么读」仍可静默落后。
// 校验当前口径里的两个篇数声明，历史轮次文档不参与。
check("当前文档篇数声明与目录一致", () => {
  const actual = readdirSync(DOCS).filter((f) => /^[0-9]{2,3}-.*\.md$/.test(f)).length;
  const declarations = [
    {
      file: path.join(ROOT, "README.md"),
      label: "README.md 文档目录说明",
      pattern: /[（(](\d+)\s*篇怎么读[）)]/g,
    },
    {
      file: path.join(DOCS, "README.md"),
      label: "docs/README.md 篇数说明",
      pattern: /^>\s*\*\*(\d+)\s*篇文档（01~(\d+)）\+/gm,
    },
  ];
  const bad = [];
  for (const item of declarations) {
    const text = readDoc(item.file);
    const matches = [...text.matchAll(item.pattern)];
    if (matches.length !== 1) {
      bad.push(`${item.label}声明应恰好 1 处，实际 ${matches.length} 处`);
      continue;
    }
    const claimed = Number(matches[0][1]);
    if (claimed !== actual) bad.push(`${item.label}声称 ${claimed} 篇，实际 ${actual} 篇`);
    const claimedEnd = matches[0][2];
    if (claimedEnd !== undefined && Number(claimedEnd) !== actual) {
      bad.push(`${item.label}编号范围到 ${claimedEnd}，实际应到 ${actual}`);
    }
  }
  if (bad.length) throw new Error(bad.join("\n    "));
  return `两处声明均为 ${actual} 篇`;
});
// ---- 12) README 目录章节必须覆盖全部源文件（每文件恰好一次）----
// 为什么需要（第 87 轮）：第 4 项只校验「目录里列出的文件真实存在」，
// 对「仓库里有、目录里没写」完全无感。实测 60 个 .ts 只登记 35 个，
// 25 个（capture 7 / codegen 1 / plan 1 / util 9 / verify 7）从未出现在目录里，
// 而 check-docs 11/11 全 PASS。与第 75 轮同形：判据只覆盖已知事故形态。
// 按集合口径写：src 下每个 .ts 必须出现且只出现一次，与排在哪、顺序如何无关。
check("README 目录章节覆盖全部源文件", () => {
  const txt = readDoc(path.join(ROOT, "README.md"));
  const start = txt.indexOf("## 目录");
  const end = txt.indexOf("## 当前状态");
  if (start < 0 || end < 0) throw new Error("README 找不到「目录」或「当前状态」章节");
  const block = txt.slice(start, end);
  let base = "packages/core";
  const listed = new Map();
  for (const line of block.split("\n")) {
    if (/^\s*web\//.test(line)) base = "packages/web";
    if (/^\s*core\//.test(line)) base = "packages/core";
    const m = line.match(/(src\/[\w/.-]+\.ts)/);
    if (!m) continue;
    const key = `${base}/${m[1]}`;
    listed.set(key, (listed.get(key) ?? 0) + 1);
  }
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = path.join(dir, d.name);
      return d.isDirectory() ? walk(p) : [p];
    });
  const actual = [];
  for (const pkg of ["packages/core/src", "packages/web/src"]) {
    const dir = path.join(ROOT, pkg);
    if (!existsSync(dir)) continue;
    for (const f of walk(dir)) {
      if (f.endsWith(".ts")) actual.push(path.relative(ROOT, f).split(path.sep).join("/"));
    }
  }
  const missing = actual.filter((f) => !listed.has(f));
  const dup = [...listed.entries()].filter(([f, n]) => n > 1 && actual.includes(f)).map(([f, n]) => `${f} ×${n}`);
  const unknown = [...listed.keys()].filter((f) => !actual.includes(f));
  const problems = [];
  if (missing.length) problems.push(`漏登记 ${missing.length} 个:\n    ${missing.join("\n    ")}`);
  if (dup.length) problems.push(`重复登记 ${dup.length} 个:\n    ${dup.join("\n    ")}`);
  if (unknown.length) problems.push(`指向不存在的文件:\n    ${unknown.join("\n    ")}`);
  if (problems.length) throw new Error(problems.join("\n  "));
  return `${actual.length} 个源文件各登记 1 次`;
});
// ---- 16) 英文文档内链有效（第 119 轮：双语文档纳入门禁）----
check("英文文档内链有效", () => {
  const enDir = path.join(DOCS, "en");
  if (!existsSync(enDir)) throw new Error("docs/en 不存在");
  const files = [
    path.join(ROOT, "README.en.md"),
    ...readdirSync(enDir).filter((f) => f.endsWith(".md")).map((f) => path.join(enDir, f)),
  ];
  const bad = [];
  for (const f of files) {
    if (!existsSync(f)) continue;
    const txt = readDoc(f);
    for (const m of txt.matchAll(/\]\((\.{0,2}\/?[^)#]*\.md)(#[^)]*)?\)/g)) {
      const t = m[1];
      if (t.startsWith("http")) continue;
      const p = path.normalize(path.join(path.dirname(f), t));
      if (!existsSync(p)) bad.push(`${path.relative(ROOT, f)} → ${t}`);
    }
  }
  if (bad.length) throw new Error(`英文文档链接失效:\n    ${bad.join("\n    ")}`);
  return `${files.length} 个英文文档链接全部有效`;
});

// ---- 17) 中英文关键文档语言切换互链完整（第 119 轮）----
check("中英文文档语言切换互链完整", () => {
  const pairs = [
    ["README.md", "README.en.md"],
    ["README.en.md", "README.md"],
    ["docs/README.md", "en/README.md"],
    ["docs/en/README.md", "../README.md"],
    ["docs/22-已知限制清单.md", "en/limitations.md"],
    ["docs/en/limitations.md", "../22-已知限制清单.md"],
    ["docs/114-第116轮真实站点落地实测与百度修复.md", "en/real-site-test.md"],
    ["docs/en/real-site-test.md", "../114-第116轮真实站点落地实测与百度修复.md"],
    ["docs/115-第117轮使用指南-从URL到落地镜像.md", "en/usage.md"],
    ["docs/en/usage.md", "../115-第117轮使用指南-从URL到落地镜像.md"],
    ["docs/116-第117轮架构总览与模块地图.md", "en/architecture.md"],
    ["docs/en/architecture.md", "../116-第117轮架构总览与模块地图.md"],
  ];
  const bad = [];
  for (const [file, target] of pairs) {
    const p = path.join(ROOT, file);
    if (!existsSync(p)) {
      bad.push(`缺少文件 ${file}`);
      continue;
    }
    if (!readDoc(p).includes(`](${target})`)) bad.push(`${file} 缺少指向 ${target} 的语言切换链接`);
  }
  if (bad.length) throw new Error(`语言切换互链缺失:\n    ${bad.join("\n    ")}`);
  return `${pairs.length} 对中英文入口互链完整`;
});

// ---- 18) docs/en 英文文档均被英文文档中心登记（第 119 轮：无孤儿英文文档）----
check("docs/en 英文文档无孤儿", () => {
  const enDir = path.join(DOCS, "en");
  const indexFile = path.join(enDir, "README.md");
  if (!existsSync(indexFile)) throw new Error("docs/en/README.md 不存在");
  const index = readDoc(indexFile);
  const files = readdirSync(enDir).filter((f) => f.endsWith(".md") && f !== "README.md");
  const missing = files.filter((f) => !index.includes(`(${f})`));
  if (missing.length) throw new Error(`英文文档未登记到 docs/en/README.md:\n    ${missing.join("\n    ")}`);
  return `${files.length} 篇英文文档均已登记`;
});

// ---- 输出 ----
const logDir = path.join(DOCS, "verify");
mkdirSync(logDir, { recursive: true });
const lines = [];
lines.push(`文档校验 ${new Date().toISOString()}`);
lines.push("=".repeat(70));
for (const r of results) {
  lines.push(`[${r.ok ? "PASS" : "FAIL"}] ${r.name}`);
  lines.push(`       ${r.detail.replace(/\n/g, "\n       ")}`);
}
lines.push("=".repeat(70));
lines.push(`汇总：${results.length - failed} 通过 / ${failed} 失败`);
const log = lines.join("\n");
writeFileSync(path.join(logDir, "check-docs.log"), log + "\n", "utf8");
console.log(log);
process.exit(failed > 0 ? 1 : 0);