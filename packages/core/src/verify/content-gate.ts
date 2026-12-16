import type { KageNode } from "../ir/schema";
import type { Region } from "./regions";

/**
 * 内容完整性硬门（第 102 轮新增）。
 *
 * ## 为什么不能只看「还原度」像素分
 *
 * 实测（docs/100）：apple 首页缺了整块页脚链接、几段产品说明，像素分仍 99.3；
 * element-plus 首屏整幅主插画空白、图标残缺，像素分仍 98.2。
 * 原因是像素分按**面积**算差异率，而文字/细线图标只占极小面积——
 * 大片留白本身是「对的」，丢字丢图几乎不扣分。
 *
 * 所以验收必须有一道与像素无关的「东西在不在」的硬门：
 *
 * | 维度 | 判据 | 失败意味着 |
 * |---|---|---|
 * | 文字 | 源站 IR 的每个**直接文字段**都仍出现在产物可见文字里 | 缺字 / 整段说明或页脚消失 |
 * | 图片 | 产物加载成功的 `<img>` 数 ≥ 源站 IR 的 `<img>` 节点数 | 缺主图 / 破图 |
 * | SVG | 产物渲染出的 `<svg>` 数 ≥ 源站 IR 的 `<svg>` 节点数 | 图标、logo、矢量插画丢失 |
 * | 资源引用 | `checkRefs` 缺失数 = 0 | 产物引用了不存在的本地文件 |
 *
 * 全部是纯函数：输入源站 IR 节点 + 产物渲染信号，输出可复现的报告。
 * 不参与 `score` 数值计算（那套口径要留给回归基线），但 `pass=false`
 * 时验收结论一律记为「未通过完整性门禁」，CLI 返回非零退出码、界面置顶红条。
 */

export interface RenderedSignals {
  /** 产物渲染后 body.innerText */
  text: string;
  /** 产物渲染后 document.images.length */
  images: number;
  /** 其中 naturalWidth > 0（成功加载）的数量 */
  loadedImages: number;
  /** 产物渲染后 document.querySelectorAll("svg").length */
  svgs: number;
  /**
   * 产物渲染后「::before/::after 有真实 content」的元素数。
   * 图标字体（runoob 的 35 个 i 图标）就走伪元素 content，重建器不输出 ::before/::after
   * 时它们会静默消失——像素分与文字清单都看不见（第 102 轮实测补上）。
   */
  pseudos?: number;
}

export interface ContentGateInput {
  nodes: ReadonlyArray<KageNode>;
  /** 与 report.regions 同一套区域，用于把缺字归到页头/首屏/页尾 */
  regions?: ReadonlyArray<Region>;
  rendered: RenderedSignals;
  /** checkRefs 的缺失引用数 */
  assetMissing: number;
}

export interface ContentGateReport {
  /** 硬门结论：任一必检项缺失即 false */
  pass: boolean;
  /** 判据版本；以后改阈值/口径时递增，旧报告可识别 */
  version: 1;
  text: {
    /** 源站去重后的直接文字段总数 */
    total: number;
    kept: number;
    missing: number;
    /** kept / total（total=0 时为 1） */
    ratio: number;
    /** 缺失段按 region.label 归因（没有命中区域的不列） */
    missingByRegion: Record<string, number>;
    /** 缺失示例（最多 20 条原文） */
    missingExamples: string[];
  };
  images: { expected: number; rendered: number; loaded: number; missing: number };
  svg: { expected: number; rendered: number; missing: number };
  /** 伪元素 content（图标字体/装饰符号）存在性 */
  pseudo: { expected: number; rendered: number; missing: number };
  asset: { missing: number };
  /** 人话失败项，可直接展示；pass=true 时为空数组 */
  failures: string[];
}

/** 不算「可见文字」的标签：脚本/样式里的内容不是给人读的 */
const NON_TEXT_TAGS = new Set(["script", "style", "noscript", "template", "title", "meta", "link"]);

/** 归一化：NFKC + 小写 + 去空白。用于抵抗全角/大小写/换行差异，不放过真正的缺字 */
export function normalizeGateText(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

function regionLabelAt(x: number, y: number, regions?: ReadonlyArray<Region>): string | null {
  if (!regions) return null;
  for (const r of regions) {
    if (x >= r.rect.x && x <= r.rect.x + r.rect.w && y >= r.rect.y && y <= r.rect.y + r.rect.h) return r.label;
  }
  return null;
}

export function computeContentGate(input: ContentGateInput): ContentGateReport {
  const { nodes, regions, rendered, assetMissing } = input;
  const failures: string[] = [];

  // ---- 文字清单 ----
  // 只取直接文本段（n.text 已是采集脚本取出的直接文本子节点），按归一化文本去重。
  // 同一个词在页头页尾各出现一次时，只要产物任一处有它就视为存在——
  // 这是「存在性」检查，不是逐位置比对（逐位置交给像素分与热点）。
  const seen = new Map<string, { text: string; cx: number; cy: number }>();
  for (const n of nodes) {
    const tag = (n.tag ?? "").toLowerCase();
    if (NON_TEXT_TAGS.has(tag)) continue;
    const raw = (n.text ?? "").trim();
    if (!raw) continue;
    const key = normalizeGateText(raw);
    if (!key || seen.has(key)) continue;
    const rect = Array.isArray(n.rect) ? n.rect : [0, 0, 0, 0];
    seen.set(key, {
      text: raw.length > 60 ? raw.slice(0, 57) + "…" : raw,
      cx: (rect[0] as number) + (rect[2] as number) / 2,
      cy: (rect[1] as number) + (rect[3] as number) / 2,
    });
  }
  const renderedNorm = normalizeGateText(rendered.text ?? "");
  const missingByRegion: Record<string, number> = {};
  const missingExamples: string[] = [];
  let missing = 0;
  for (const [key, item] of seen) {
    if (renderedNorm.includes(key)) continue;
    missing++;
    if (missingExamples.length < 20) missingExamples.push(item.text);
    const label = regionLabelAt(item.cx, item.cy, regions);
    if (label) missingByRegion[label] = (missingByRegion[label] ?? 0) + 1;
  }
  const total = seen.size;
  const kept = total - missing;
  const textRatio = total === 0 ? 1 : kept / total;
  if (missing > 0) {
    const byRegion = Object.entries(missingByRegion)
      .map(([k, v]) => `${k} ${v}`)
      .join("、");
    const sample = missingExamples.slice(0, 3).map((s) => `「${s}」`).join("、");
    failures.push(`文字缺失 ${missing}/${total} 段${byRegion ? `（${byRegion}）` : ""}：如${sample}`);
  }

  // ---- 图片 ----
  const expectedImgs = nodes.filter((n) => (n.tag ?? "").toLowerCase() === "img").length;
  const loaded = Math.max(0, Math.min(rendered.loadedImages ?? 0, rendered.images ?? 0));
  const imgMissing = Math.max(0, expectedImgs - loaded);
  if (imgMissing > 0) failures.push(`图片缺失：源站 ${expectedImgs} 张，产物成功加载 ${loaded} 张`);

  // ---- SVG ----
  const expectedSvg = nodes.filter((n) => (n.tag ?? "").toLowerCase() === "svg").length;
  const renderedSvg = Math.max(0, rendered.svgs ?? 0);
  const svgMissing = Math.max(0, expectedSvg - renderedSvg);
  if (svgMissing > 0) failures.push(`SVG 缺失：源站 ${expectedSvg} 个，产物渲染 ${renderedSvg} 个`);

  // ---- 伪元素 content（图标字体 / 装饰符号）----
  const hasPseudo = (n: KageNode): boolean => {
    const pse = (n as { pse?: { before?: { content?: string }; after?: { content?: string } } }).pse;
    if (!pse) return false;
    return [pse.before?.content, pse.after?.content].some((c) => {
      const s = (c ?? "").trim();
      return s !== "" && s !== "none" && s !== "normal" && s !== '""' && s !== "''";
    });
  };
  const expectedPseudo = nodes.filter(hasPseudo).length;
  const renderedPseudo = Math.max(0, rendered.pseudos ?? 0);
  const pseudoMissing = Math.max(0, expectedPseudo - renderedPseudo);
  if (pseudoMissing > 0) failures.push(`伪元素/图标内容缺失：源站 ${expectedPseudo} 个，产物渲染 ${renderedPseudo} 个`);

  // ---- 资源引用 ----
  if (assetMissing > 0) failures.push(`资源引用缺失：${assetMissing} 个产物内引用的文件不存在`);

  return {
    pass: failures.length === 0,
    version: 1,
    text: { total, kept, missing, ratio: textRatio, missingByRegion, missingExamples },
    images: { expected: expectedImgs, rendered: rendered.images ?? 0, loaded, missing: imgMissing },
    svg: { expected: expectedSvg, rendered: renderedSvg, missing: svgMissing },
    pseudo: { expected: expectedPseudo, rendered: renderedPseudo, missing: pseudoMissing },
    asset: { missing: assetMissing },
    failures,
  };
}