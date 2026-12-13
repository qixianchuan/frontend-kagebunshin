/**
 * 功能可用性的可判定部分（纯函数）。
 *
 * 只做「不需要点击也能判定」的检查：跳转目标是否存在、图片能否加载。
 * 菜单展开、表单提交等需要真实交互，不在这里下结论。
 */
export interface PageProbe {
  /** 页内链接数（同文档、带片段） */
  anchors: number;
  /** 页内链接里目标不存在的数量 */
  missing: number;
  /** 非页内链接数（跨页、外链），本轮不访问 */
  otherLinks: number;
  /** 图片数 */
  images: number;
  /** 未加载成功的图片数 */
  broken: number;
  /** 表单数 */
  forms: number;
  /** 按钮数 */
  buttons: number;
}

export interface PageChecks extends PageProbe {
  /** 源站采集到的表单节点数，用于对照产物是否丢掉控件 */
  sourceForms: number;
  sourceButtons: number;
}

const KEYS: Array<keyof PageProbe> = ["anchors", "missing", "otherLinks", "images", "broken", "forms", "buttons"];

/** 严格校验：全部为非负整数，且缺失数不能超过总数。缺字段或越界一律不认。 */
export function isPageProbe(value: unknown): value is PageProbe {
  if (typeof value !== "object" || value === null) return false;
  const raw = value as Record<string, unknown>;
  if (!KEYS.every((key) => Number.isSafeInteger(raw[key]) && (raw[key] as number) >= 0)) return false;
  return (raw.missing as number) <= (raw.anchors as number) && (raw.broken as number) <= (raw.images as number);
}

/** 从 report.json 里取出可展示的检查结果；旧报告没有这段就返回 null。 */
export function readPageChecks(value: unknown): PageChecks | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (!isPageProbe(raw)) return null;
  const sourceForms = raw.sourceForms;
  const sourceButtons = raw.sourceButtons;
  if (!Number.isSafeInteger(sourceForms) || (sourceForms as number) < 0) return null;
  if (!Number.isSafeInteger(sourceButtons) || (sourceButtons as number) < 0) return null;
  return {
    anchors: raw.anchors as number,
    missing: raw.missing as number,
    otherLinks: raw.otherLinks as number,
    images: raw.images as number,
    broken: raw.broken as number,
    forms: raw.forms as number,
    buttons: raw.buttons as number,
    sourceForms: sourceForms as number,
    sourceButtons: sourceButtons as number,
  };
}

/** 需要提醒用户的项（数量下降或存在失效目标）。文案集中在这里，前端不自己编。 */
export function pageCheckWarnings(checks: PageChecks): string[] {
  const out: string[] = [];
  if (checks.missing > 0) out.push(`页内链接 ${checks.anchors} 个，缺少目标 ${checks.missing} 个`);
  if (checks.broken > 0) out.push(`图片 ${checks.images} 张，未加载 ${checks.broken} 张`);
  if (checks.sourceForms > checks.forms) out.push(`表单（采集 → 产物）${checks.sourceForms} → ${checks.forms}`);
  if (checks.sourceButtons > checks.buttons) out.push(`按钮（采集 → 产物）${checks.sourceButtons} → ${checks.buttons}`);
  return out;
}
