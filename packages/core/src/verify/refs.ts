import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isExternalUrl, iterCssUrls } from "../util/cssurl";

export interface RefCheckResult {
  missing: string[];
  /** 实际校验过的 html/css 文件数，用于证明「检查确实执行了」而不是被跳过 */
  checked: { html: number; css: number };
}

/**
 * 检查产物内部引用是否全部存在。
 *
 * 这个函数的存在理由：它是「假绿」的高发区。只要有一处硬编码路径，
 * 检查就会静默跳过并返回空 missing —— 空数组既可以是「全对」也可以是「没查」，
 * 调用方无法区分。所以这里同时返回 checked 计数，让调用方能断言「确实查了」。
 *
 * 两个基准目录必须分开算：
 *   html 里的 src/href 相对 html 自身所在目录；
 *   css 里的 url() 相对 css 文件自身所在目录（常见错误是相对 out/ 算）。
 */
/**
 * 引用目标在磁盘上是否存在。
 *
 * 必须先剥掉 `?query` 与 `#hash` 再判断 —— 实测踩过假红（把「全对」误报成「缺失」）：
 *   `assets/a.png?v=1`  文件明明存在，但拼上 `?v=1` 后 existsSync 为 false
 *   `?page=2`           纯查询引用（同文档换参数），本来就没有对应文件
 * 假红比假绿更伤门禁：它让「真的缺失」淹没在噪音里，几次之后没人再看这个检查。
 */
function refExists(baseDir: string, ref: string): boolean {
  const clean = ref.split("#")[0]!.split("?")[0]!;
  // 纯查询/纯哈希引用剥离后为空 —— 指向「当前文档」，不存在独立的缺失问题
  if (clean === "") return true;
  return existsSync(path.join(baseDir, clean));
}

export function checkRefs(
  outDir: string,
  entry: string,
  cssRel: string | null,
): RefCheckResult {
  const missing: string[] = [];
  const checked = { html: 0, css: 0 };

  const entryPath = path.join(outDir, entry);
  if (!existsSync(entryPath)) {
    // 入口文件都不在，这是硬错误，必须报出来而不是当作「没东西可查」
    return { missing: [`entry:${entry} 不存在`], checked };
  }
  checked.html++;
  const html = readFileSync(entryPath, "utf8");
  const htmlBaseDir = path.dirname(entryPath);
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const ref = m[1]!;
    if (isExternalUrl(ref)) continue;
    if (!refExists(htmlBaseDir, ref)) missing.push(`html:${ref}`);
  }

  if (!cssRel) return { missing, checked };

  const cssPath = path.join(outDir, cssRel);
  if (!existsSync(cssPath)) {
    // 清单声明有 css 却找不到文件 → 必须报，不能当「没有 css 可查」
    missing.push(`css:${cssRel} 不存在`);
    return { missing, checked };
  }
  checked.css++;
  const css = readFileSync(cssPath, "utf8");
  const cssBaseDir = path.dirname(cssPath);
  // 用统一的 url() 解析，不要在这里另写正则。
  // 旧实现是 /url\("([^"]+)"\)/，只认双引号：产物里若出现 url('x') 或 url(x)，
  // 会被静默跳过 —— missing 为空，但文件可能根本不存在（假绿）。
  for (const ref of iterCssUrls(css)) {
    if (isExternalUrl(ref)) continue;
    if (!refExists(cssBaseDir, ref)) missing.push(`css:${ref}`);
  }

  return { missing, checked };
}
