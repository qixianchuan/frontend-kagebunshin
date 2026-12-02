import path from "node:path";
import { shortHash } from "./hash";

/**
 * 路径安全（跨平台）：把「用户提供的名字」变成「只能落在目标目录内」的相对路径。
 *
 * 为什么需要（实测，不是防御性猜测）：
 * - `name` / `cssDir` / `outDir` 都是**调用方传入**的，原先直接 `path.join(outDir, name)`。
 *   实测 `kage build <job> --name "../../kage-escape-test.html"` 把产物写到了
 *   `jobs/kage-escape-test.html` —— **产物目录之外**；若写成 `../../README.md` 就会覆盖项目文件。
 * - 同一套名字还要能落在 Windows 上：`?` `*` 会让 `mkdir` 抛 `ENOENT`，`:` 会写进 NTFS
 *   备用数据流（见 docs/43）。
 *
 * 设计取舍：`..` 段**直接丢弃**（而不是报错）。理由：这类入参绝大多数来自路由/默认值，
 * 报错会让一次正常构建因为一个奇怪的 URL 路径失败；丢弃上跳段、保留其余部分，
 * 既保证不越界，也能产出可用文件。真正需要「严格拒绝」的是网络层的路径（另有权衡）。
 */

/** Windows 保留设备名：即使带扩展名也不能作为文件名（CON / NUL / COM1 …） */
const RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * 把一个路径段清洗成**跨平台可创建**的文件/目录名。
 *
 * 规则（确定性）：非法字符 `<>:"|?*` 与控制字符 → `_`；去掉段尾点/空格；
 * 空段 → `_`；保留设备名加 `_` 前缀；超长（>120 字符）截断并附哈希，保留扩展名。
 */
export function sanitizePathSegment(seg: string): string {
  let s = seg.replace(/[<>:"|?*\u0000-\u001f]/g, "_");
  s = s.replace(/[. ]+$/g, "");
  if (s === "") s = "_";
  if (RESERVED_NAME_RE.test(s)) s = `_${s}`;
  if (s.length > 120) {
    const dot = s.lastIndexOf(".");
    const hasExt = dot > 0 && s.length - dot <= 12;
    const ext = hasExt ? s.slice(dot) : "";
    const base = hasExt ? s.slice(0, dot) : s;
    s = `${base.slice(0, 100)}~${shortHash(s, 8)}${ext}`;
  }
  return s;
}

/**
 * 把调用方给的名字清洗成**安全的相对路径**（相对目标目录）。
 *
 * - 统一分隔符为 `/`；去掉盘符（`C:`）与前导 `/`
 * - 丢弃空段、`.`、**`..`**（不允许上跳）
 * - 每段做跨平台清洗（`sanitizePathSegment`）
 * - 结果为空 → 用 fallback
 *
 * 例：`../../evil.html` → `evil.html`；`zh-CN/index.html` → 原样；`css` → 原样。
 */
export function safeRelPath(raw: string, fallback: string): string {
  const normalized = (raw ?? "")
    .replace(/\\/g, "/")
    .replace(/^[a-zA-Z]:/, "")
    .replace(/^\/+/, "");
  const parts = normalized
    .split("/")
    .filter((p) => p !== "" && p !== "." && p !== "..")
    .map(sanitizePathSegment);
  return parts.join("/") || fallback;
}

/**
 * 防御纵深：判定 `p` 是否真的在 `dir` 内（含 dir 自身）。
 *
 * 正常流程里 `safeRelPath` 已保证不越界；这个守卫用于在「写盘前」再确认一次，
 * 万一将来有人绕过清洗直接拼路径，也会在写之前被拦住，而不是写完才发现。
 */
export function isInsideDir(dir: string, p: string): boolean {
  const root = path.resolve(dir);
  const abs = path.resolve(p);
  return abs === root || abs.startsWith(root + path.sep);
}

/**
 * 「选择已有文件」用的严格相对路径：与 safeRelPath 的「丢弃 ..」不同，
 * 这里**拒绝**绝对路径与 `..`（因为调用方是在选一个已存在的文件，静默改指向另一文件
 * 比报错更危险）。用于 verifyJob 的 outDirName / shotName / manifest.file。
 */
export function strictRelPath(raw: string, fallback: string, label = "路径"): string {
  const n = (raw ?? "").replace(/\\/g, "/");
  if (n.startsWith("/") || /^[a-zA-Z]:/.test(n) || n.split("/").includes("..")) {
    throw new Error(`${label} 不合法（拒绝绝对路径或 .. 越界）：${raw}`);
  }
  return safeRelPath(n, fallback);
}
