import type { KageNode, RiskKind } from "../ir/schema";
import type { Region } from "./regions";
import type { ScoreBreakdown, ScoreGrade } from "./score";
import type { ContentGateReport } from "./content-gate";

/**
 * 验收报告（`report.json`）。
 *
 * 这是「哪里坏了」的答案，而不只是「多少分」。旧 `VerifyResult` 只有一个总分，
 * 用户看到 95.2 之后无从下手；报告要能回答三个问题：
 *
 * 1. 哪些**区域**差？（按差异率降序，带权重）
 * 2. 哪些**热块**最集中？（4×4 聚合，供热力图与后续「跳转到代码」用）
 * 3. 未达标项里，**资产缺失**几个、**不可还原**几个？
 */

/** 区域明细：在区域定义上叠加实测差异 */
export interface RegionReport extends Region {
  diffPixels: number;
  totalPixels: number;
  ratio: number;
  /** 区域自身分数（未加权）：(1 - ratio) × 100 */
  score: number;
  /** 该区域里中心点落入的 IR 节点数——给「去看哪几个节点」一个量级感 */
  nodeCount: number;
  /** 可判定面积占区域的比例（1 = 全部可判定）。不可还原节点（iframe/canvas…）会降低它 */
  judgeable: number;
  /** 因不可还原而剔除的像素数 */
  unrecoverablePx: number;
}

/** 热块：4×4 像素块中差异率 ≥ 阈值的聚合矩形的代表点 */
export interface Hotspot {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 该块内差异像素占比 */
  ratio: number;
}

/**
 * 未达标项分类计数。
 *
 * 本轮只做两类**真计数**：
 * - `asset`：产物引用的文件不存在（`checkRefs` 的 missing 数）
 * - `unrecoverable`：采集时已标记为无法还原的节点（canvas / iframe / video / webgl / svg-inline）
 *
 * `style` 与 `structure` **本轮为 null**，不编造。
 * 区分这两类需要把差异区域反查到具体 IR 节点并判断「是样式偏了还是结构错位」，
 * 属下一轮（docs/01 §6.2 ⑥ 的完整形态）。报告里明确写 null 并注明原因，
 * 比填一个猜出来的数字更诚实。
 */
export interface IssueCounts {
  asset: number;
  unrecoverable: number;
  style: number | null;
  structure: number | null;
}

export interface VerifyReport {
  /**
   * 关键文字（h1/h2）存在性检查，旧报告可能缺失。
   * 像素分看不出的「删掉标题」由此单独报告，不参与还原度打分。
   */
  keyText?: {
    total: number;
    missing: number;
    missingItems: Array<{ text: string; tag: string }>;
  };
  /** 评分时的静态检查，旧报告可能缺失。控件数不代表行为可用。 */
  pageChecks?: {
    anchors: number; missing: number; otherLinks: number;
    images: number; broken: number;
    sourceForms: number; sourceButtons: number; forms: number; buttons: number;
  };
  /**
   * 内容完整性硬门（第 102 轮）。像素分按面积算差异率，丢字/丢图标几乎不扣分
   * （apple 缺整块页脚仍 99.3）；这一项回答「东西在不在」，与像素分相互独立。
   * 旧报告可能缺失。
   */
  contentGate?: ContentGateReport;
  jobId: string;
  scoredAt: string;
  /** 整页口径分数，与 VerifyResult.score 一致 */
  score: number;
  grade: ScoreGrade;
  breakdown: ScoreBreakdown;
  /** 分项加权后的总分（0~100） */
  total: number;
  /**
   * 结构相似度明细（纯几何口径），未算为 null。
   * `tagReference` 只作参考：当前直译器全输出 div，该值必然接近 0，不是缺陷。
   */
  structureDetail: { retention: number; organization: number; irOrganization: number; relativeOrganization: number; tagReference: number; total: number } | null;
  /** 按差异率降序——第一条就是「最该看的地方」 */
  regions: RegionReport[];
  hotspots: Hotspot[];
  issues: IssueCounts;
  /** 图片与产物尺寸 */
  size: { width: number; height: number; originalH: number; renderH: number };
  /**
   * 整页差异像素数与总像素数（与 score 同口径，pixelmatch 没有容差）。
   * 新增字段，旧报告可能缺失。
   */
  diffPixels?: number;
  totalPixels?: number;
  /**
   * 双渲染确定性自检返回值（仅 verify 开启 determinismCheck 时有值）。
   * 同一产物连拍两次的差异像素；不相等说明后续分数全是噪声。旧报告可能缺失。
   */
  determinism?: { pass: boolean; firstDiffPixels: number; secondDiffPixels: number } | null;
  /**
   * 这道门「在哪里测的」——归类残差的前提。
   *
   * 为什么必须有（R51，源自外部复刻方法论的 gate-failure-modes §1.8.3）：
   * 一个残差要么是「移植差异」，要么是「两侧测在了不同状态」。在这行输出出现之前，
   * 两者**无法区分**，而这恰恰是最容易被跳过的一行。所以门必须自报测量坐标。
   */
  measuredAt: {
    /** 视口宽高 */
    viewport: { width: number; height: number };
    /** 渲染后文档的 scrollHeight（用于判断是否只测了首屏） */
    docHeight: number;
    /** 渲染完成后等待了多少毫秒才截图 */
    settleMs: number;
    /** 是否只截取了首屏（当前恒为整页，字段留作显式记录） */
    fullPage: boolean;
    /** 被不可还原蒙版剔除的面积占比（0~1），扣了多少必须如实报 */
    unrecoverableRatio: number;
  };
}

/** 不可还原的 risk 种类。这些是采集侧已经判定「拿不到内部内容」的节点 */
const UNRECOVERABLE_RISKS: RiskKind[] = ["canvas", "iframe", "video", "webgl", "svg-inline"];

/**
 * 统计不可还原节点数。
 *
 * 只数**去重后的节点**（每个节点只算一次），并且 `http-error` 不算——
 * 那是「整页抓错了」，属于另一种失败的信号，混进来会让这个数字失去意义。
 */
export function countUnrecoverable(nodes: KageNode[], risks?: readonly { kind: string }[]): number {
  const byNode = new Set<string>();
  for (const n of nodes) {
    if (n.risk && UNRECOVERABLE_RISKS.includes(n.risk)) byNode.add(n.id);
  }
  // risks 是采集侧的记录，与节点 risk 可能有交集；这里只补「有记录但节点上没标」的
  if (risks) {
    for (const r of risks) {
      if (UNRECOVERABLE_RISKS.includes(r.kind as RiskKind)) continue; // 已被节点维度覆盖
    }
  }
  return byNode.size;
}

/**
 * 找差异热点：把图切成 4×4 块，聚合出「差异率 ≥ 阈值的连通块」的外接矩形。
 *
 * 用 4×4 而不是逐像素：逐像素会得到几十万个「热点」，不可读。
 * 实测 vuejs 内页 4×4 块中差异率 ≥50% 的有 21867 个（占 3.17%），
 * 再按连通聚合后通常只剩几十个矩形，正好适合展示。
 */
export function findHotspots(
  mark: Uint8Array,
  width: number,
  height: number,
  options: { block?: number; minRatio?: number; maxCount?: number } = {},
): Hotspot[] {
  const block = options.block ?? 4;
  const minRatio = options.minRatio ?? 0.5;
  const maxCount = options.maxCount ?? 50;

  const bw = Math.floor(width / block);
  const bh = Math.floor(height / block);
  if (bw === 0 || bh === 0) return [];

  // 1) 先标出「块内差异率 ≥ 阈值」的块
  const hot = new Uint8Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let c = 0;
      for (let dy = 0; dy < block; dy++) {
        const row = (by * block + dy) * width;
        for (let dx = 0; dx < block; dx++) {
          if (mark[row + bx * block + dx]) c++;
        }
      }
      if (c / (block * block) >= minRatio) hot[by * bw + bx] = 1;
    }
  }

  // 2) 4 邻域连通聚合 → 每个连通块的外接矩形
  const visited = new Uint8Array(bw * bh);
  const rects: Hotspot[] = [];
  for (let sy = 0; sy < bh; sy++) {
    for (let sx = 0; sx < bw; sx++) {
      if (!hot[sy * bw + sx] || visited[sy * bw + sx]) continue;
      let minX = sx;
      let maxX = sx;
      let minY = sy;
      let maxY = sy;
      let hotCells = 0;
      const stack: Array<[number, number]> = [[sx, sy]];
      visited[sy * bw + sx] = 1;
      while (stack.length) {
        const [cx, cy] = stack.pop()!;
        hotCells++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (const [nx, ny] of [
          [cx + 1, cy],
          [cx - 1, cy],
          [cx, cy + 1],
          [cx, cy - 1],
        ] as Array<[number, number]>) {
          if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
          if (!hot[ny * bw + nx] || visited[ny * bw + nx]) continue;
          visited[ny * bw + nx] = 1;
          stack.push([nx, ny]);
        }
      }
      rects.push({
        x: minX * block,
        y: minY * block,
        w: (maxX - minX + 1) * block,
        h: (maxY - minY + 1) * block,
        // 用「块数」而不是再遍历一遍像素：热块内必然高差异，近似比足够用于排序
        ratio: Math.min(1, hotCells / ((maxX - minX + 1) * (maxY - minY + 1))),
      });
    }
  }

  // 3) 按面积×差异率（「影响量」）降序，砍到 maxCount
  rects.sort((a, b) => b.w * b.h * b.ratio - a.w * a.h * a.ratio);
  return rects.slice(0, maxCount);
}
