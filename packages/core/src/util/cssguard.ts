/**
 * CSS 声明值的安全处理。
 *
 * ## 问题
 *
 * `style` 是 `z.record(z.string())`，值不受任何约束。而直译器是直接拼：
 * `decls.push(\`${k}:${v}\`)`，随后 `rules.push(\`.k1{${base.join(";")}}\`)`。
 *
 * 更上游的问题是捕获侧：`pick()` 从 `getComputedStyle` 取值，那个值本应只含
 * 合法的 CSS 值。但 `capture.json` 是可以被编辑的中间产物（IR 是公开契约，
 * 用户也能手改），并且将来接 Web 时 IR 会从网络传进来。**不能假设它的内容可信。**
 *
 * 实测（修复前）：把 `padding-top` 的值设成
 * `16px}body{display:none}.x{color:red`
 * → 产出的 CSS 变成
 * `.k1{...;padding-top:16px}body{display:none}.x{color:red;box-sizing:border-box}`
 * → `body{display:none}` 真的注入了，整页黑屏。
 *
 * ## 处理策略
 *
 * 拒绝而不是转义。CSS 没有通用转义机制能同时保住语义又保证安全
 * （`\7d` 这类转义在不同值里行为不一）。而一个值若含 `{` `}` `;` `<` `>`，
 * 它本来就不是合法的 CSS 值——丢弃它不会损失任何真实还原度。
 *
 * 返回 null 表示该值不可用，调用方跳过该条声明。
 */

/**
 * 这些字符不可能出现在合法的 CSS 值里：
 * - `{` `}` 闭合/开启规则块 → 直接导致注入
 * - `;` 开启新声明 → 可以在本规则内塞别的属性
 * - `<` `>` 用于堵 `</style>` 提前闭合（inline 模式）
 * - `@` 开启 at-rule（如 `@import`）
 *
 * 注意 `:` 与 `(` `)` **不**在禁止列表：合法值里到处都是
 * （`rgb(1, 2, 3)`、`url(...)`、`var(--x)`、`1px solid`）。
 */
const FORBIDDEN_IN_VALUE = /[{};<>@\u0000-\u001F\u007F]/;

/** CSS 属性名只允许小写字母、数字、连字符 */
const VALID_PROP = /^[a-z][a-z0-9-]*$/;

/**
 * 判断一条 `prop: value` 是否可安全写入产物。
 *
 * 也被 `--css inline` 模式复用：inline 模式下值进的是 HTML `style` 属性，
 * 虽然 `esc()` 会转义引号，但 `</style>` 与 `</div>` 的提前闭合仍要靠这里挡。
 */
export function isSafeCssDecl(prop: string, value: string): boolean {
  if (!VALID_PROP.test(prop)) return false;
  if (!value) return false;
  // 值本身可能是很长的一串（多层 box-shadow），长度上限防的是「异常巨大的值
  // 让产物膨胀到不可用」，不是安全边界。
  if (value.length > 4000) return false;
  return !FORBIDDEN_IN_VALUE.test(value);
}

/**
 * 过滤掉不安全的声明，并记录被丢掉的条数。
 *
 * 不静默：调用方拿到 `dropped` 后应汇入 alerts 通道——
 * 「产物少了某条样式」与「产物完全正常」是两回事，测试与人工都要知道。
 */
export function sanitizeDecls(decls: Array<{ prop: string; value: string }>): {
  safe: Array<{ prop: string; value: string }>;
  dropped: Array<{ prop: string; value: string; reason: string }>;
} {
  const safe: Array<{ prop: string; value: string }> = [];
  const dropped: Array<{ prop: string; value: string; reason: string }> = [];

  for (const d of decls) {
    if (!VALID_PROP.test(d.prop)) {
      dropped.push({ ...d, reason: "非法属性名" });
      continue;
    }
    if (!d.value) {
      dropped.push({ ...d, reason: "空值" });
      continue;
    }
    if (d.value.length > 4000) {
      dropped.push({ ...d, reason: "值过长（>4000 字符）" });
      continue;
    }
    if (FORBIDDEN_IN_VALUE.test(d.value)) {
      dropped.push({ ...d, reason: "值含非法字符（{};<>@ 或控制字符）" });
      continue;
    }
    safe.push(d);
  }
  return { safe, dropped };
}
