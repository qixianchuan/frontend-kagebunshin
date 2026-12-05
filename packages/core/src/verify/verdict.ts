/**
 * e2e 单站判定（纯函数，可单测）。
 *
 * 为什么抽出来：原先判定是 `scripts/e2e.ts` 里的内联 if-else 链，改容差/退化规则
 * **无法用单测锁住**（脚本要跑真站点才能验证，一轮 1.5 分钟且受网络波动影响）。
 * 抽成纯函数后，规则本身可以被 10 行单测精确约束，脚本只负责收集数据。
 *
 * 判定优先级（**从「最能解释原因」到「最笼统」**）：
 * 1. 移动端失败/偏离超容差 → **只记 mobileStatus/mobileNote，不决定整行状态**
 *    （移动端是次要口径：它不该单独判 FAIL，**更不该把桌面的 FAIL 降级成 WARN**）
 * 3. 命名不符 → FAIL（结构性问题，最能解释分数异常）
 * 4. 产物引用缺失 → FAIL（同上）
 * 5. **我方素材下载失败** → 大面积 FAIL / 少量 WARN（源站 404 不算，见 util/asset-error.ts）
 * 6. 低于 Gate 1（75 分）→ FAIL（绝对底线）
 * 7. **桌面退化超容差 → FAIL**（相对基线，见下方说明）
 * 8. 桌面高于基线超容差 → WARN（不是坏事，但基线过期了，要更新 fixtures）
 * 9. 其余 → PASS
 *
 * ## 关于「退化判 FAIL、提升判 WARN」
 *
 * 旧实现是 `Math.abs(delta) > tol → WARN`，有两个问题：
 * - **退化只 WARN**：真退化（比如 99.2 → 96.0）会让门禁通过，回归集形同虚设。
 * - **提升也 WARN**：提升不是问题，WARN 会制造噪音，掩盖真正的退化。
 *
 * 所以拆成两向：退化超容差 → FAIL（必须修），提升超容差 → WARN（更新基线即可）。
 * 容差本身由 `fixtures/regression.json` 逐站配置（稳定站 1.5，动态站按实测波动放宽）。
 */

export type RowStatus = "PASS" | "WARN" | "FAIL" | "ERROR" | "SKIP";
export type MobileStatus = "PASS" | "WARN" | "ERROR";

/** Gate 1：绝对下限。低于此分无论基线如何都判 FAIL。 */
export const GATE1_MIN_SCORE = 75;

/**
 * 一个「布局状态」的基线。
 *
 * ## 为什么需要它（R74，verification-gates §1.3.2 纪律 3 + §1.1「状态化」）
 *
 * §1.3.2 纪律 3 原话：「**先判可比，再入带宽**：每次自比会话都要带一份可比性指纹
 * （`docHeight`…），**指纹不同的会话直接丢弃重采，绝不平均进带宽** ——
 * 那不是『稍微宽一点的噪声』，是**另一个布局**。」
 *
 * 实测（R74 从 jobs/ 历史统计）：同一个 URL 会有多个合法 `docHeight`：
 * - `cn.vuejs.org`：3073（n=38）为主，偶现 3145（n=1，差 72px → **另一个布局**）
 * - `people.com.cn`：9453（n=45）与 9318（n=20）—— 源站**两个真实状态**，差 135px
 * - `apple.com.cn`：4627（n=45）与 1625（n=4，只加载了首屏 → 采集失败）
 *
 * 把这些混在一起算一个容差，就会把「布局差」当成「噪声」，
 * 于是 either 误报 FAIL、or 把容差撑到失去检测能力。
 */
export interface LayoutBaseline {
  /** 该布局的文档高度（px） */
  docHeight: number;
  /** 该布局下的基线分数 */
  baseline: number;
  /** 该布局下的容差（分） */
  tolerance: number;
  /** 记录依据（样本数等），供复核 */
  note?: string;
}

/** 两个文档高在多大相对差异内视为「同一布局」。默认 1%（实测：3066 vs 3073 差 0.23% 属微抖；9318 vs 9453 差 1.43% 属不同布局） */
export const LAYOUT_MATCH_RATIO = 0.01;

/**
 * 纯函数：把本次采集的 docHeight 匹配到某个已知布局。
 *
 * 返回 `null` 表示**不匹配任何已知布局** → 这次采集「不可比」，
 * 应该报 SKIP 并要求重采，而不是给红或绿（§2.2 纪律 2 原话）。
 */
export function matchLayout(
  docHeight: number | undefined,
  layouts: readonly LayoutBaseline[] | undefined,
): LayoutBaseline | null {
  if (!docHeight || !layouts || layouts.length === 0) return null;
  let best: LayoutBaseline | null = null;
  let bestRatio = Infinity;
  for (const l of layouts) {
    const ratio = Math.abs(docHeight - l.docHeight) / Math.max(l.docHeight, 1);
    if (ratio <= LAYOUT_MATCH_RATIO && ratio < bestRatio) {
      best = l;
      bestRatio = ratio;
    }
  }
  return best;
}

export interface VerdictInput {
  /** 桌面分数相对基线的偏差（分）。null = 无基线 */
  delta: number | null;
  /** 桌面容差（分）。退化超过它就 FAIL */
  tolerance: number;
  /** 产物文件名是否符合预期（`site.expect`） */
  nameOk: boolean;
  /** 产物里缺失的引用数（css/js/资源） */
  missingCount: number;
  /** 命名不符时的细节（如「期望 index.html，实际 guide.html」），仅用于拼备注 */
  nameDetail?: string;
  /** 缺失引用的样例（最多取前 3 个拼备注） */
  missingSamples?: string[];
  /**
   * 「我方」素材失败数（下载超时/连接重置/未分类）。
   * 不含源站 404/403 —— 那是源站自身的问题，计入会让门禁永远红着（见 util/asset-error.ts）。
   */
  assetOurs?: number;
  /** 素材总数（算失败比例用） */
  assetTotal?: number;
  /** 桌面像素分。null = 未产出 */
  score: number | null;
  mobileStatus: MobileStatus;
  mobileDelta: number | null;
  mobileTolerance: number;
  mobileNote?: string;
  /**
   * 本次采集是否与基线**可比**（R74）。
   * false 时判定为 SKIP（不可比、要求重采），**不给红也不给绿** ——
   * 「两个布局可以各自稳定而互不可比」（verification-gates §2.2）。
   */
  comparable?: boolean;
  /** 不可比的原因（comparable=false 时应给出） */
  incomparableReason?: string;
}

export interface Verdict {
  status: RowStatus;
  note: string;
  mobileStatus: MobileStatus;
  mobileNote: string;
}

const signed = (v: number | null): string => (v === null ? "-" : v > 0 ? `+${v}` : String(v));

export function judgeRow(input: VerdictInput): Verdict {
  // ⛔ 可比性前置条件（R74，§2.2 纪律 2）：不可比时不给红也不给绿，只报「要求重采」。
  // 判成 FAIL 会让一次无关的布局变化看起来像退化；判成 PASS 会把真退化藏起来。
  if (input.comparable === false) {
    return {
      status: "SKIP",
      note: `不可比：${input.incomparableReason ?? "文档高不在已知布局内"}（应重采，不计入通过/失败）`,
      mobileStatus: "PASS",
      mobileNote: "",
    };
  }
  const {
    delta,
    tolerance,
    nameOk,
    missingCount,
    score,
    mobileDelta,
    mobileTolerance,
  } = input;

  let mobileStatus: MobileStatus = input.mobileStatus;
  let mobileNote = input.mobileNote ?? "";

  // ---- 移动端（次要口径）----
  //
  // ⚠️ 只负责「自己的备注」，**不 return**。
  // 实测缺陷（R45）：旧实现在这里直接返回 WARN，于是「桌面 50 分（远低于 Gate 1）
  // + 移动端退化」被整体判成 WARN —— 门禁放行了一个本该 FAIL 的产物。
  // 桌面是主口径，它的 FAIL 绝不能被次要口径的 WARN 覆盖。
  if (mobileStatus === "ERROR") {
    mobileStatus = "WARN";
    mobileNote = mobileNote || "移动端失败";
  } else if (mobileDelta !== null && mobileDelta < -mobileTolerance) {
    mobileStatus = "WARN";
    mobileNote = `移动端退化 ${signed(mobileDelta)}，超过容差 ${mobileTolerance}`;
  } else if (mobileDelta !== null && mobileDelta > mobileTolerance) {
    mobileStatus = "WARN";
    mobileNote = `移动端高于基线 ${signed(mobileDelta)}，超过容差 ${mobileTolerance}（基线过期？）`;
  }

  // ---- 结构性问题（最能解释分数异常，优先报）----
  if (!nameOk) {
    return {
      status: "FAIL",
      note: `产物文件名不符${input.nameDetail ? `：${input.nameDetail}` : ""}`,
      mobileStatus,
      mobileNote,
    };
  }
  if (missingCount > 0) {
    const samples = (input.missingSamples ?? []).slice(0, 3).join(", ");
    return {
      status: "FAIL",
      note: `引用缺失 ${missingCount}${samples ? `：${samples}` : ""}`,
      mobileStatus,
      mobileNote,
    };
  }

  // ---- 我方素材下载失败（不是源站 404，是我们自己的下载层）----
  //
  // 为什么不把「所有失败」都算进来：apple 有 9 个源站 404 的 legacy 字体，
  // 计入会让这台站点永远红着，门禁变成噪音。而实测 vuejs-inner 的字体是
  // 「aborted due to timeout」——我方超时，重试一次就能救回来，救不回来说明下载层退化。
  //
  // 阈值：≥3 个且占比 >20% 判 FAIL（大范围下载故障）；1 个以上判 WARN（可能是瞬时抖动）。
  const ours = input.assetOurs ?? 0;
  const assetTotal = input.assetTotal ?? 0;
  if (ours > 0 && assetTotal > 0) {
    const ratio = ours / assetTotal;
    if (ours >= 3 && ratio > 0.2) {
      return {
        status: "FAIL",
        note: `素材我方失败 ${ours}/${assetTotal}（${Math.round(ratio * 100)}%，下载超时/网络异常）`,
        mobileStatus,
        mobileNote,
      };
    }
    return {
      status: "WARN",
      note: `素材我方失败 ${ours}/${assetTotal}（下载超时/网络，重试后仍失败）`,
      mobileStatus,
      mobileNote,
    };
  }

  // ---- 绝对底线 ----
  if (score !== null && score < GATE1_MIN_SCORE) {
    return {
      status: "FAIL",
      note: `低于 Gate 1（${GATE1_MIN_SCORE}）`,
      mobileStatus,
      mobileNote,
    };
  }

  // ---- 相对基线：两向分开判 ----
  if (delta !== null && delta < -tolerance) {
    return {
      status: "FAIL",
      note: `退化 ${signed(delta)}，超过容差 ${tolerance}`,
      mobileStatus,
      mobileNote,
    };
  }
  if (delta !== null && delta > tolerance) {
    return {
      status: "WARN",
      note: `高于基线 ${signed(delta)}，超过容差 ${tolerance}（基线过期？请更新 fixtures/regression.json）`,
      mobileStatus,
      mobileNote,
    };
  }

  // 桌面全部通过 → 若移动端有告警，整行按「取最差」记为 WARN；
  // 桌面 FAIL 的分支已在上面直接返回，移动端不会把它们降级。
  if (mobileStatus === "WARN") {
    return { status: "WARN", note: mobileNote, mobileStatus, mobileNote };
  }
  return { status: "PASS", note: "", mobileStatus, mobileNote };
}
