import { pageIdentityKey } from "../util/query";

/**
 * 第 132 轮：多页归档 BFS 队列与身份去重抽离（纯逻辑、可单测）。
 *
 * 归档入口与 sitemap 候选共用 `pageIdentityKey` 作为去重键：
 * - 默认按 origin+pathname 去重（忽略 query/hash）；
 * - keepQuery=true 时 query 先按名排序并丢弃 ignoreQueryParams 后比较。
 * 过滤（include/exclude）、深度上限与去重顺序保持第 121/130 轮语义：
 * 先判重复并登记 seen，再做 pathname 过滤与深度检查，避免同一链接重复计数。
 */

export type PageConsiderStatus = "queued" | "duplicate" | "invalid" | "cross-origin" | "filtered" | "too-deep";

export interface PageFrontierItem {
  url: string;
  depth: number;
}

export interface PageFrontierOptions {
  siteOrigin: string;
  includeRules?: readonly RegExp[];
  excludeRules?: readonly RegExp[];
  /** null/undefined = 不限深度；depth 为 0 表示入口页，入口页链接为 1 */
  maxDepth?: number | null;
  keepQuery: boolean;
  ignoreQueryParams?: readonly string[];
  /** 入口页 URL（requested/final）：先登记为已见，避免被链接/sitemap 重复入队 */
  initialUrls?: readonly string[];
}

export interface PageFrontier {
  /** 尝试把候选 URL 按给定深度入队，返回处理结果 */
  consider(raw: string, depth: number): PageConsiderStatus;
  shift(): PageFrontierItem | undefined;
  readonly size: number;
  readonly filterSkipped: number;
  readonly depthSkipped: number;
}

function normalizeCandidate(raw: string): URL | null {
  try {
    const u = new URL(raw);
    u.hash = "";
    return u;
  } catch {
    return null;
  }
}

export function createPageFrontier(options: PageFrontierOptions): PageFrontier {
  const includeRules = options.includeRules ?? [];
  const excludeRules = options.excludeRules ?? [];
  const maxDepth = options.maxDepth ?? null;
  const ignore = options.ignoreQueryParams ?? [];
  const seen = new Set<string>();
  const queue: PageFrontierItem[] = [];
  let filterSkipped = 0;
  let depthSkipped = 0;

  for (const raw of options.initialUrls ?? []) {
    const u = normalizeCandidate(raw);
    if (u) seen.add(pageIdentityKey(u, options.keepQuery, ignore));
  }

  return {
    consider(raw: string, depth: number): PageConsiderStatus {
      const u = normalizeCandidate(raw);
      if (!u) return "invalid";
      if (u.origin !== options.siteOrigin) return "cross-origin";
      const key = pageIdentityKey(u, options.keepQuery, ignore);
      if (seen.has(key)) return "duplicate";
      seen.add(key);
      const pathname = u.pathname || "/";
      if (excludeRules.some((re) => re.test(pathname)) || (includeRules.length > 0 && !includeRules.some((re) => re.test(pathname)))) {
        filterSkipped++;
        return "filtered";
      }
      if (maxDepth !== null && depth > maxDepth) {
        depthSkipped++;
        return "too-deep";
      }
      queue.push({ url: u.href, depth });
      return "queued";
    },
    shift(): PageFrontierItem | undefined {
      return queue.shift();
    },
    get size(): number {
      return queue.length;
    },
    get filterSkipped(): number {
      return filterSkipped;
    },
    get depthSkipped(): number {
      return depthSkipped;
    },
  };
}
