/**
 * 命令行参数解析（纯函数，可单测）。
 *
 * 关键约束：`--no-verify`、`--help` 这类开关**不接受值**。
 * 首版实现对所有 `--xxx` 一律尝试吞下一个参数当值，
 * 于是 `capture --no-verify https://example.com` 把 URL 吃成 `--no-verify` 的值，
 * 报「缺少 URL」——用户看到的错误信息与真实原因（参数解析）完全无关。
 */

/** 只出现即生效、不接受值的开关（`--tokens` / `--flow` 也可显式写 true/false，见 cli） */
const BOOLEAN_FLAGS = new Set(["no-verify", "help", "tokens", "flow", "keep-scripts", "keep-query", "no-sitemap", "json"]);

/**
 * 必须取值的开关。它们**永远**不吞位置参数 —— 缺值时标成 `"true"`，
 * 由各命令自己的解析函数（parseMs / parseViewport / requireUrl）报出可行动的错误。
 *
 * 为什么必须有这张表（R49 实测）：
 *   `kage capture --settle https://example.com`
 * 旧逻辑「下一个不是 -- 就当值」把 URL 吞成 settle 的值，然后报「缺少 URL」——
 * 错误信息与真实原因（参数解析）完全无关。这正是本文件头注释声称修过的问题，
 * 但当时只给 `--no-verify`/`--help` 打了布尔标记，没处理「有值开关」这一侧。
 */
const VALUE_FLAGS = new Set([
  "out", "channel", "viewport", "mobile", "settle", "idle-timeout", "nav-timeout",
  "name", "css-dir", "layout", "entry", "port", "rebuilt-entry", "base-html",
  "threshold", "grid", "rules", "snapshot", "css", "tokens", "flow", "pages",
  "verify-viewports", "content-threshold", "include", "exclude", "depth", "ignore-asset", "max-assets", "max-bytes", "max-archive-bytes", "max-type-assets", "ignore-query-params",
]);

/**
 * 全部合法旗标的并集（含未被 cli 使用的 `idle-timeout` / `nav-timeout` 等历史项）。
 *
 * ⛔ 为什么必须有这份清单（外部方法论 verification-gates §2.1.3 那个事故）：
 *   `netcapture.mjs` 有 `--settle`，而 `probe.mjs` 的对应参数叫 `--wait`。
 *   给 probe 传 `--settle 150000` **不报错**，被静默忽略，每次"长观察"实际跑在默认 6 秒上。
 *   在此之上盖起整座幻影大厦，每一层都有"证据"——因为**每个局部检验都对，前提错了**。
 *
 * 本仓实测同样的坑（R65）：
 *   `kage build <job> --tokenz`（少个 s）→ 退出码 0、令牌化没开、
 *   报告只显示「令牌 off」——用户以为开了，后面所有检查都基于错的产物全绿。
 */
export const KNOWN_FLAGS: ReadonlySet<string> = new Set([
  // 布尔
  "no-verify", "help", "tokens", "flow", "keep-scripts",
  // 有值
  "out", "channel", "viewport", "mobile", "settle", "idle-timeout", "nav-timeout",
  "name", "css", "css-dir", "layout", "entry", "port",
  "rebuilt-entry", "rebuilt-sub", "base-html", "space",
  "threshold", "grid", "rules", "snapshot", "sites", "url", "job", "pages",
  "verify-viewports", "content-threshold", "include", "exclude", "depth", "no-sitemap", "keep-query", "json", "ignore-asset", "max-assets", "max-bytes", "max-archive-bytes", "max-type-assets", "ignore-query-params",
]);

/**
 * 找出 argv 里所有不认识的 `--flag`。
 *
 * 只做「不认识就报」这一件事，不改变 parseArgs 的解析结果 ——
 * 解析层保持向后兼容（未知开关仍进 flags，便于库/测试灵活使用），
 * **FATAL 决策放在 CLI 入口**，因为那里才是「用户手打命令」的唯一入口。
 */
export function findUnknownFlags(argv: readonly string[]): string[] {
  const bad: string[] = [];
  for (const a of argv) {
    if (!a.startsWith("--")) continue;
    const name = a.slice(2).split("=")[0] ?? "";
    if (!name || KNOWN_FLAGS.has(name)) continue;
    if (!bad.includes(a)) bad.push(a);
  }
  return bad;
}

export interface ParsedArgs {
  cmd?: string;
  rest: string[];
  flags: Record<string, string>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string> = {};
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a) continue;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    // `--flag=value` 与 `--flag value` 等价（第 144 轮）：只有 findUnknownFlags 认 `=`
    // 而 parseArgs 不拆的话，`--max-assets=300` 会被存成 `"max-assets=300"` 这个没人读的键，
    // 表现为「旗标静默失效、跑回默认值」——正是本文件开头那张表要防的坑。
    const eq = a.indexOf("=");
    const hasInlineValue = eq > 2;
    const key = hasInlineValue ? a.slice(2, eq) : a.slice(2);
    const inlineValue = hasInlineValue ? a.slice(eq + 1) : undefined;
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = inlineValue === undefined ? "true" : inlineValue;
      continue;
    }
    const next = argv[i + 1];
    if (VALUE_FLAGS.has(key)) {
      // 有值开关：只接受「不像开关、也不像 URL/协议」的下一个词。
      // 缺值时留 "true" 交给命令层报错（parseMs/parseViewport 会明确说需要什么）。
      if (inlineValue !== undefined) {
        flags[key] = inlineValue;
      } else if (next !== undefined && !next.startsWith("--") && !/^[a-z][a-z0-9+.-]*:\/\//i.test(next)) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
      continue;
    }
    // 未知开关：沿用旧行为（下一个不是 -- 就取值），保证既有用法不变
    if (inlineValue !== undefined) {
      flags[key] = inlineValue;
    } else if (next && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = "true";
    }
  }

  return { cmd: positional[0], rest: positional.slice(1), flags };
}

/** 编辑距离（Levenshtein），仅供「未知旗标」的 did-you-mean 建议使用。 */
export function lev(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n]!;
}
