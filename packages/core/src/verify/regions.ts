import type { KageNode } from "../ir/schema";

/**
 * 分区域评分的区域划分。
 *
 * ## 为什么不能按固定横带切
 *
 * 实测 vuejs 内页（1440×7656）：差异像素分布在 **68/77 个 100px 横带**里，
 * 每带 1.5%~7.7%。若按横带切，每一带都只报 2%~5%，看不出问题在哪，
 * 报告变成「整页都有 2% 差异」——这句话没有可行动信息。
 *
 * 按**内容块**切才能说「footer 区域 12% 差异」，那才是能让人去看的东西。
 *
 * ## 划分规则（每条都对着实测数据定）
 *
 * 1. 语义标签优先：`header`/`nav`/`banner` → 头部；`footer`/`contentinfo` → 尾部。
 *    这比按坐标猜可靠——很多站点 header 高度超过 200px。
 * 2. 没有语义标签时，用「满宽 + 高度合理 + 位置在顶/底」兜底。
 * 3. 剩下的主体按**视口权重带**切：首屏 1.0 / 次屏 0.6 / 折叠区 0.3。
 *    这条来自 `docs/01 §7.7`「用户只看首屏」。
 */

export type RegionKind = "header" | "main" | "footer" | "band";

export interface Region {
  kind: RegionKind;
  /** 人类可读标签，直接进报告 */
  label: string;
  /** 像素坐标（相对原图左上角） */
  rect: { x: number; y: number; w: number; h: number };
  /** 权重：首屏 1.0 / 次屏 0.6 / 折叠 0.3 */
  weight: number;
}

/** 权重常量。改这里就等于改「首屏更重要」的程度，集中一处便于调参 */
export const REGION_WEIGHTS = {
  /** 首屏 */
  above: 1.0,
  /** 次屏（1~3 个视口高） */
  middle: 0.6,
  /** 折叠区（3 个视口高以外） */
  far: 0.3,
} as const;

/** 语义标签 → 区域类型。用 tag 与 role 两个来源，覆盖更全 */
function semanticKind(node: KageNode): RegionKind | null {
  const tag = node.tag.toLowerCase();
  const role = node.role?.toLowerCase();
  if (tag === "header" || tag === "nav" || role === "banner" || role === "navigation") return "header";
  if (tag === "footer" || role === "contentinfo") return "footer";
  return null;
}

const overlaps = (a: [number, number, number, number], b: Region["rect"]): boolean => {
  const [ax, ay, aw, ah] = a;
  return ax < b.x + b.w && ax + aw > b.x && ay < b.y + b.h && ay + ah > b.y;
};

/**
 * 规划区域。
 *
 * @param nodes    IR 节点（用来找 header/footer 的边界）
 * @param imgW     原图宽度
 * @param imgH     原图高度
 * @param viewportH 视口高度（默认 900，与采集一致），决定首屏边界
 */
export function planRegions(
  nodes: KageNode[],
  imgW: number,
  imgH: number,
  viewportH = 900,
): Region[] {
  const regions: Region[] = [];

  // ---- 1) 头部：只认「贴在顶部 + 横跨大部分宽度 + 不超高」的 header/nav ----
  //
  // 三个条件缺一不可。实测 vuejs 内页有 4 个 header/nav 节点：
  //   n6   header [0,48,1440,55]   ← 真页头
  //   n25  nav    [822,48,428,55]  ← 页头内的导航，可忽略
  //   n314 nav    [32,48,239,2011] ← **侧边栏**，高 2011px！
  //   n486 nav    [1184,140,224,140]
  // 只看「y 在首屏内」会把 n314 也算进页头，使页头高达 2059px。
  // 加上「宽度 ≥ 60% 页面宽」后 n314（239px/1440）被排除。
  const headerNodes = nodes.filter((n) => semanticKind(n) === "header");
  let headerBottom = 0;
  for (const n of headerNodes) {
    const x = n.rect[0];
    const y = n.rect[1];
    const wNode = n.rect[2];
    const hNode = n.rect[3];
    const bottom = y + hNode;
    const spansWidth = wNode >= imgW * 0.6;
    // 页头不该高于一个视口——高于说明它其实是侧边栏或整块内容区
    const reasonableHeight = hNode <= viewportH;
    if (y < viewportH && spansWidth && reasonableHeight && bottom > headerBottom) {
      headerBottom = bottom;
    }
  }
  if (headerBottom > 0) {
    regions.push({
      kind: "header",
      label: "页头",
      rect: { x: 0, y: 0, w: imgW, h: Math.min(headerBottom, imgH) },
      weight: REGION_WEIGHTS.above,
    });
  }

  // ---- 2) 尾部：footer 类节点的最上边界到页面底部 ----
  // 页尾同理：必须横跨大部分宽度，避免把内容区里的小 footer 当页尾
  const footerNodes = nodes.filter((n) => semanticKind(n) === "footer");
  let footerTop = imgH;
  for (const n of footerNodes) {
    const y = n.rect[1];
    const spansWidth = n.rect[2] >= imgW * 0.6;
    if (spansWidth && y > headerBottom && y < footerTop) footerTop = y;
  }
  const hasFooter = footerTop < imgH;
  if (hasFooter) {
    regions.push({
      kind: "footer",
      label: "页尾",
      rect: { x: 0, y: footerTop, w: imgW, h: imgH - footerTop },
      weight: REGION_WEIGHTS.middle,
    });
  }

  // ---- 3) 主体：在 header 底 ~ footer 顶之间，按视口权重带切 ----
  const bodyTop = headerBottom;
  const bodyBottom = hasFooter ? footerTop : imgH;
  const bodyH = bodyBottom - bodyTop;

  if (bodyH > 0) {
    // 三个带的绝对边界（相对页面顶部）
    const aboveEnd = Math.min(viewportH, bodyBottom);
    const middleEnd = Math.min(viewportH * 3, bodyBottom);

    const pushBand = (label: string, y0: number, y1: number, weight: number): void => {
      if (y1 <= y0) return;
      regions.push({
        kind: "band",
        label,
        rect: { x: 0, y: y0, w: imgW, h: y1 - y0 },
        weight,
      });
    };

    // 首屏带：从 bodyTop 到 viewportH（若 bodyTop 已过首屏，这条为空）
    pushBand("首屏", bodyTop, aboveEnd, REGION_WEIGHTS.above);
    // 次屏带：viewportH ~ 3×viewportH
    pushBand("次屏", Math.max(bodyTop, aboveEnd), middleEnd, REGION_WEIGHTS.middle);
    // 折叠带：3×viewportH 之后
    pushBand("折叠区", Math.max(bodyTop, middleEnd), bodyBottom, REGION_WEIGHTS.far);
  }

  // ---- 4) 兜底：一个区域都没切出来（极端情况），整页当一个区域 ----
  if (regions.length === 0) {
    regions.push({
      kind: "band",
      label: "整页",
      rect: { x: 0, y: 0, w: imgW, h: imgH },
      weight: REGION_WEIGHTS.above,
    });
  }

  return regions;
}

/**
 * 找出一个区域里有哪些 IR 节点（用 bbox 相交）。
 *
 * 用途：报告里「这个区域差异大」要能回答「是哪几个节点」，
 * 否则用户拿到「页尾 12% 差异」还是不知道改哪。
 *
 * 只返回**中心点落在区域内**的节点，避免一个大容器横跨两个区域时
 * 在两个区域都出现。
 */
export function nodesInRegion(nodes: KageNode[], region: Region): KageNode[] {
  const out: KageNode[] = [];
  for (const n of nodes) {
    const cx = n.rect[0] + n.rect[2] / 2;
    const cy = n.rect[1] + n.rect[3] / 2;
    if (cx >= region.rect.x && cx <= region.rect.x + region.rect.w && cy >= region.rect.y && cy <= region.rect.y + region.rect.h) {
      out.push(n);
    }
  }
  return out;
}

export { overlaps };
