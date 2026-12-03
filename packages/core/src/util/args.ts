/**
 * 命令行参数解析（纯函数，可单测）。
 *
 * 关键约束：`--no-verify`、`--help` 这类开关**不接受值**。
 * 首版实现对所有 `--xxx` 一律尝试吞下一个参数当值，
 * 于是 `capture --no-verify https://example.com` 把 URL 吃成 `--no-verify` 的值，
 * 报「缺少 URL」——用户看到的错误信息与真实原因（参数解析）完全无关。
 */

/** 只出现即生效、不接受值的开关（`--tokens` / `--flow` 也可显式写 true/false，见 cli） */
const BOOLEAN_FLAGS = new Set(["no-verify", "help", "tokens", "flow"]);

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
  "threshold", "grid", "rules", "snapshot", "css", "tokens", "flow",
]);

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
    const key = a.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = "true";
      continue;
    }
    const next = argv[i + 1];
    if (VALUE_FLAGS.has(key)) {
      // 有值开关：只接受「不像开关、也不像 URL/协议」的下一个词。
      // 缺值时留 "true" 交给命令层报错（parseMs/parseViewport 会明确说需要什么）。
      if (next !== undefined && !next.startsWith("--") && !/^[a-z][a-z0-9+.-]*:\/\//i.test(next)) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
      continue;
    }
    // 未知开关：沿用旧行为（下一个不是 -- 就取值），保证既有用法不变
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = "true";
    }
  }

  return { cmd: positional[0], rest: positional.slice(1), flags };
}
