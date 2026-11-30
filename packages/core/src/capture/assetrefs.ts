import type { KageNode } from "../ir/schema";

export interface AssetRef {
  url: string;
  kind: "image" | "background";
}

/**
 * 从节点树里收集所有素材引用（img 主图 + 背景图 + 伪元素背景图）。
 *
 * 纯函数，无 IO —— 移动端快照曾经把 assets 写成空数组，
 * 导致 out-mobile/ 的 38 张图全部退回远程 URL：产物看着能打开，
 * 断网即破图，而且移动端还原度偷偷依赖原站在线。这条能力必须有单测盯着。
 */
export function collectNodeAssetRefs(nodes: KageNode[]): AssetRef[] {
  const seen = new Set<string>();
  const refs: AssetRef[] = [];

  const push = (url: string | undefined, kind: AssetRef["kind"]): void => {
    if (!url || url.startsWith("data:") || seen.has(url)) return;
    seen.add(url);
    refs.push({ url, kind });
  };

  for (const node of nodes) {
    push(node.src, "image");
    for (const bg of node.bg ?? []) push(bg, "background");
    for (const which of ["before", "after"] as const) {
      const bgImage = node.pse?.[which]?.style["background-image"];
      if (!bgImage) continue;
      for (const m of bgImage.matchAll(/url\((['"]?)(.*?)\1\)/g)) push(m[2], "background");
    }
  }
  return refs;
}
