/**
 * 第 141 轮：归档资源的类型归一与「按资源类型独立配额」校验。
 *
 * 归档里资源的 `kind` 是采集时随手记的来源标记（`css-ref` / `js-dep` / `style-or-font` / …），
 * 并不等于资源本身的类型：CSS 里 url() 引出的字体也是 `css-ref`，JS 动态 import 的 chunk 是 `js-dep`。
 * 按类型配额要能说出「图片最多 20 张、字体最多 4 个」，所以先看 URL 路径扩展名，再看 `kind` 兜底，
 * 归一到 6 个稳定类别：image / font / style / script / media / other。
 */

export const RESOURCE_TYPES = ["image", "font", "style", "script", "media", "other"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** URL 路径扩展名 → 类型（扩展名优先：css-ref / js-dep 这类 kind 不带真实类型） */
const EXT_TYPES: ReadonlyArray<readonly [ResourceType, RegExp]> = [
  ["style", /\.css$/i],
  ["script", /\.(?:m?js|cjs)$/i],
  ["image", /\.(?:png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i],
  ["font", /\.(?:woff2?|ttf|otf|eot)$/i],
  ["media", /\.(?:mp4|webm|ogv|ogg|mp3|wav|m4a|flac|aac|mov)$/i],
];

/** 扩展名认不出来时的兜底：只认语义明确的 kind（style-or-font / css-ref / iframe / wasm … 都归 other） */
const KIND_TYPES: Readonly<Record<string, ResourceType>> = {
  image: "image",
  font: "font",
  media: "media",
  style: "style",
  script: "script",
  "js-dep": "script",
};

/**
 * 把一条归档资源（采集 kind + 绝对 URL）归一到 6 个资源类型之一。
 *
 * 判定顺序：先看 URL pathname 的扩展名（`.css` / `.js` / 图片 / 字体 / 音视频，忽略大小写；
 * 查询串不在 pathname 里，`x.png?v=2` 仍按 `.png` 认），认不出再看 `kind`
 * （`image`/`font`/`media`/`style`/`script`、以及 `js-dep` → `script`），其余一律 `other`。
 */
export function classifyResourceType(kind: string, url: string): ResourceType {
  let pathname = "";
  try {
    pathname = new URL(url).pathname;
  } catch {
    /* 非法 URL：退化为只看 kind */
  }
  if (pathname) {
    for (const [type, re] of EXT_TYPES) {
      if (re.test(pathname)) return type;
    }
  }
  return KIND_TYPES[kind] ?? "other";
}

/**
 * 校验并归一 `maxAssetsByType`（`{ image: 20, font: 4 }`）。
 *
 * - `undefined` / `null` / 空对象 → `undefined`（不启用类型配额）；
 * - key 必须是 {@link RESOURCE_TYPES} 之一（类型名写错直接报错，不静默忽略）；
 * - value 必须是 ≥1 的安全整数（0 / 负数 / 小数 / 非数字都报错）。
 *
 * 纯函数：不修改入参，返回只含已知类型的新对象。
 */
export function normalizeMaxAssetsByType(
  raw: Partial<Record<ResourceType, number>> | null | undefined,
): Partial<Record<ResourceType, number>> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("maxAssetsByType 必须是「资源类型 → 上限」对象，例如 { image: 20, font: 4 }");
  }
  const out: Partial<Record<ResourceType, number>> = {};
  for (const key of Object.keys(raw)) {
    if (!(RESOURCE_TYPES as readonly string[]).includes(key)) {
      throw new Error(`maxAssetsByType 含未知资源类型：${key}（可选：${RESOURCE_TYPES.join("/")}）`);
    }
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) {
      throw new Error(`maxAssetsByType.${key} 必须是 ≥1 的整数：${String(v)}`);
    }
    out[key as ResourceType] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 统计被「按资源类型独立配额」跳过的资源（第 141 轮；CLI 摘要用）。
 * 只认 `status === "skipped"` 且 `error` 形如 `超过类型配额（image）` 的条目。
 */
export function countTypeQuotaSkipped(
  assets: ReadonlyArray<{ status: string; error?: string }>,
): { total: number; byType: Record<string, number> } {
  const byType: Record<string, number> = {};
  let total = 0;
  for (const a of assets) {
    if (a.status !== "skipped") continue;
    const m = /^超过类型配额（(.+)）$/.exec(a.error ?? "");
    if (!m?.[1]) continue;
    byType[m[1]] = (byType[m[1]] ?? 0) + 1;
    total++;
  }
  return { total, byType };
}

/** 把 `{ image: 20, font: 4 }` 格式化成 `image=20,font=4`（CLI 摘要与帮助文案用） */
export function formatTypeQuotaLimits(limits: Partial<Record<ResourceType, number>>): string {
  return (Object.keys(limits) as ResourceType[])
    .filter((k) => limits[k] !== undefined)
    .map((k) => `${k}=${limits[k]}`)
    .join(",");
}