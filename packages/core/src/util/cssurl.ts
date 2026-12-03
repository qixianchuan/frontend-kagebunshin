/**
 * CSS `url()` 的解析与重写。
 *
 * 存在的理由：`url()` 在这之前有三份不同实现，其中 verify/refs.ts 那份
 * 只认 `url("...")`，对 `url('...')` 与 `url(...)` 静默跳过 —— 引用完整性
 * 检查会「通过」但实际可能 404。三份实现必然漂移，收敛成一份。
 *
 * 支持的形态（CSS 规范允许的全部）：
 *   url(x.png)       url("x.png")      url('x.png')
 *   url( x.png )     url( "x.png" )
 * 不支持（极罕见，交由调用方当普通文本处理）：
 *   未闭合的 url(   含转义引号的 url("a\"b")
 */

/** url(...) 内部：可选引号 + 内容 + 可选空白。分组 1 引号、分组 2 内容 */
const URL_RE = /url\(\s*(['"]?)([\s\S]*?)\1\s*\)/gi;

/**
 * 遍历 CSS 值中的所有 url 内容（已去掉引号与首尾空白）。
 *
 * 用迭代器而非返回数组：调用方多数只关心「有哪些」，少数需要「原样重写」，
 * 后者用 rewriteCssUrls，不必自己再拼一遍正则。
 */
export function* iterCssUrls(value: string): Generator<string> {
  // 必须用**本地**正则实例，不能共用模块级 URL_RE。
  //
  // 实测缺陷（R46）：生成器是惰性的，`yield` 会把控制权交还调用方；若期间另一个
  // 迭代器重置并推进了同一个模块级正则的 lastIndex，两个迭代器会互相踩游标。
  // 实测交错消费 "url(a) url(b) url(c) url(d)" 与 "url(x) url(y)"，得到
  //   g1: a b a b c d（重复），g2: 一个都没有
  // 正则实例很便宜，每个生成器各自 new 一个即可彻底消除共享状态。
  const re = new RegExp(URL_RE.source, URL_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) {
    const inner = (m[2] ?? "").trim();
    if (inner) yield inner;
  }
}

/**
 * 重写 CSS 值里的所有 url()。
 *
 * @param resolve 返回替换值；返回 null 表示保持原样（远程/无法本地化的情况）
 * @returns 重写后的值，以及 命中数 / 未命中数（调用方用来统计本地/远程引用）
 */
export function rewriteCssUrls(
  value: string,
  resolve: (url: string) => string | null,
): { value: string; rewritten: number; kept: number } {
  let rewritten = 0;
  let kept = 0;
  URL_RE.lastIndex = 0;
  const out = value.replace(URL_RE, (_full, _quote: string, raw: string) => {
    const url = (raw ?? "").trim();
    if (!url) return _full;
    const hit = resolve(url);
    if (hit === null) {
      kept++;
      return `url("${url}")`;
    }
    rewritten++;
    return `url("${hit}")`;
  });
  return { value: out, rewritten, kept };
}

/** 该 url 是否指向外部资源（不需要做本地存在性校验） */
export function isExternalUrl(url: string): boolean {
  return /^(https?:|data:|blob:|mailto:|tel:|javascript:|#)/i.test(url);
}
