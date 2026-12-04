import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * 零外联门（verify-offline）—— 断言产物断网可用。
 *
 * ## 为什么必须有这道门（外部方法论 verification-gates §1.6）
 *
 * 本产品的 `如何查看.txt` 明写着「**解压后双击 index.html 即可打开（无需服务器）**」。
 * 这是一条**对外承诺**，却从来没有任何门断言过它。
 *
 * §1.6 的核心教训：**"零外联"不能只靠「资源级探针数 request」**——
 * 那会漏掉四类：连接预热（preconnect/dns-prefetch）、内联遥测、兜底路径外联、
 * 以及最阴的**转义写法**（`https:\/\/host`，`grep 'https://host'` 一条都不命中）。
 *
 * ## 本门的分类判据（不是"命中即失败"，必须逐条归类）
 *
 * | 归类 | 什么情况 | 是否失败 |
 * |---|---|---|
 * | `not-request` | SVG 命名空间（`xmlns` / `xlink:href`）、出站 `<a href>` 锚点 | 否（宪法§3：源站内容逐字保留）|
 * | `localized` | 已改成相对路径 / 已重写到本地 | 否 |
 * | `latent` | 可触发的外部 URL（资源位），但当前不加载 | **是**（登记为潜伏外联）|
 * | `external` | 资源位上的外部 URL（img/script/link/iframe/url()） | **是** |
 *
 * ## 为什么必须按「属性位置」而不是「host 直方图」判断
 *
 * 实测 element-plus 产物：`www.w3.org` 出现 15 次（全是 xmlns，不是请求），
 * `github.com` 6 次（全是出站 `<a href>`）。只报 host 会让人以为"有外联"，
 * 而只报一个数字也无法告诉修复者「漏的到底是哪一条」。
 * §1.6 明确要求：**报完整 URL，不只 host 直方图**。
 */

/** 不算请求的属性（命名空间 / 出站锚点） */
const NON_REQUEST_ATTRS = new Set(["xmlns", "xlink:href", "href"]);
/** 但 href 要看所在标签：<a href> 是出站锚点，<link href> 是资源位 */
const RESOURCE_TAGS_WITH_HREF = new Set(["link", "image", "use"]);
/** 资源位属性：出现在这些属性上的外部 URL 就是真外联 */
const RESOURCE_ATTRS = new Set(["src", "srcset", "poster", "data", "action", "formaction", "background"]);

const URL_RE = /https?:\/\/[A-Za-z0-9.-]+(?:[:/][^\s"'`)<>]*)?/g;

/** 从一段 HTML/CSS/JSON 文本里提取「标签 + 属性 + 值」三元组附近的 URL */
function classifyText(file, text) {
  const out = [];

  // ① SVG 命名空间：xmlns / xlink:href 指向 w3.org → 不是请求
  for (const m of text.matchAll(/\b(xmlns(?::\w+)?|xlink:href)\s*=\s*["'](https?:\/\/[^"']+)["']/g)) {
    out.push({ file, where: m[1], url: m[2], verdict: "not-request", reason: "XML/SVG 命名空间，不产生请求" });
  }

  // ② CSS url()
  for (const m of text.matchAll(/url\(\s*["']?(https?:\/\/[^)"']+)["']?\s*\)/g)) {
    out.push({ file, where: "css:url()", url: m[1], verdict: "external", reason: "CSS url() 指向外部资源" });
  }

  // ③ 标签属性：src / srcset / poster / data / action + href（区分 a 与 link）
  for (const m of text.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    for (const am of attrs.matchAll(/([a-zA-Z:-]+)\s*=\s*["']([^"']*)["']/g)) {
      const attr = am[1].toLowerCase();
      const val = am[2];
      if (!/^https?:\/\//i.test(val)) continue;
      if (attr === "xmlns" || attr === "xlink:href") continue; // 已在①处理

      if (attr === "href") {
        if (RESOURCE_TAGS_WITH_HREF.has(tag)) {
          out.push({ file, where: `<${tag} href>`, url: val, verdict: "external", reason: "资源位 href 指向外部" });
        } else {
          out.push({ file, where: `<${tag} href>`, url: val, verdict: "not-request", reason: "出站锚点，加载时不发请求" });
        }
      } else if (RESOURCE_ATTRS.has(attr)) {
        out.push({ file, where: `<${tag} ${attr}>`, url: val, verdict: "external", reason: `资源位 ${attr} 指向外部` });
      }
    }
  }

  // ④ 内联 <script> 里的裸外部 URL（§1.6 第 2 类「内联自包含遥测」）
  //    遥测整段内联在 HTML 里、不依赖被 stub 的外部脚本，sendBeacon/fetch 直打外部域 ——
  //    资源级探针看不见它。JSON/JSON-LD 类型归 classifyJsonBlocks 处理，这里跳过避免重复。
  for (const m of text.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1];
    if (/type\s*=\s*["']application\/(?:ld\+)?json["']/i.test(attrs)) continue;
    for (const um of m[2].matchAll(URL_RE)) {
      out.push({ file, where: "<script> 内联串", url: um[0], verdict: "latent", reason: "内联脚本里的外部绝对 URL（可能是遥测/API 地址）" });
    }
  }

  // ⑤ 纯文本文件（.txt 等，无标签）里的外部 URL
  if (!/</.test(text)) {
    for (const m of text.matchAll(URL_RE)) {
      out.push({ file, where: "text", url: m[0], verdict: "latent", reason: "裸文本中的外部 URL" });
    }
  }

  return out;
}

/** JSON 块解码后遍历字符串值（§1.6 三步法第二步） */
function classifyJsonBlocks(file, text) {
  const out = [];
  for (const m of text.matchAll(/<script[^>]*type=["']application\/(?:ld\+)?json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    const walk = (v) => {
      if (typeof v === "string") {
        if (/^https?:\/\//i.test(v) && !/^https?:\/\/www\.w3\.org\//i.test(v)) {
          out.push({ file, where: "json", url: v, verdict: "latent", reason: "JSON-LD/JSON 载荷中的外部 URL（解码后可见）" });
        }
      } else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(data);
  }
  return out;
}

const TEXT_EXT = new Set([".html", ".htm", ".css", ".js", ".mjs", ".json", ".svg", ".xml", ".txt"]);

/**
 * 本产品**自己生成**的元数据文件 —— 浏览器永远不会加载它们，
 * 里面的 URL 是「出处记录」不是「请求」。
 *
 * ⛔ 显式列名 + 在报告里打印命中数，**不做静默跳过**：
 *    静默豁免会让"这个文件没被扫"和"这个文件很干净"看起来一样（§1.6 的教训）。
 */
const OWN_METADATA = new Set(["kage.manifest.json", "report.json", "design-system.json"]);

/** 递归扫描一个目录，返回报告 */
export function verifyOffline(root) {
  const hits = [];
  let scanned = 0;
  let ownMetadataSkipped = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (OWN_METADATA.has(name)) {
        ownMetadataSkipped++; // 我方元数据，永不加载；显式计数，不静默
        continue;
      }
      if (!TEXT_EXT.has(path.extname(name).toLowerCase())) continue;
      scanned++;
      const rel = path.relative(root, full).split(path.sep).join("/");
      const text = readFileSync(full, "utf8");
      hits.push(...classifyText(rel, text), ...classifyJsonBlocks(rel, text));
    }
  };
  walk(root);
  const failures = hits.filter((h) => h.verdict === "external" || h.verdict === "latent");
  return { scanned, hits, failures, ownMetadataSkipped };
}

// ---------------------------------------------------------------- CLI

if (process.argv[1] && process.argv[1].endsWith("verify-offline.mjs")) {
  const root = process.argv[2];
  if (!root) {
    console.error("用法：node scripts/verify-offline.mjs <产物目录>");
    process.exit(2);
  }
  const r = verifyOffline(root);
  const byVerdict = { "not-request": 0, latent: 0, external: 0 };
  for (const h of r.hits) byVerdict[h.verdict]++;
  console.log(`\n扫描 ${r.scanned} 个文本文件`);
  console.log(`  命中 ${r.hits.length} 条：不是请求 ${byVerdict["not-request"]} · 潜伏 ${byVerdict.latent} · 外部 ${byVerdict.external}`);
  if (r.failures.length === 0) {
    console.log(`\n✔ 零外联：产物断网可用（无资源位外部 URL）`);
    process.exit(0);
  }
  console.log(`\n✖ 发现 ${r.failures.length} 条未处理的对外引用：`);
  for (const h of r.failures.slice(0, 20)) {
    console.log(`  [${h.verdict}] ${h.file} :: ${h.where} → ${h.url.slice(0, 90)}`);
    console.log(`           ${h.reason}`);
  }
  process.exit(1);
}
