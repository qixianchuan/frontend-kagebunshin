/**
 * 命令行参数解析（纯函数，可单测）。
 *
 * 关键约束：`--no-verify`、`--help` 这类开关**不接受值**。
 * 首版实现对所有 `--xxx` 一律尝试吞下一个参数当值，
 * 于是 `capture --no-verify https://example.com` 把 URL 吃成 `--no-verify` 的值，
 * 报「缺少 URL」——用户看到的错误信息与真实原因（参数解析）完全无关。
 */

/** 只出现即生效、不接受值的开关 */
const BOOLEAN_FLAGS = new Set(["no-verify", "help"]);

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
    // 下一个仍是 --flag 时，本开关不带值（不能把下一个开关当成本开关的值）
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = "true";
    }
  }

  return { cmd: positional[0], rest: positional.slice(1), flags };
}
