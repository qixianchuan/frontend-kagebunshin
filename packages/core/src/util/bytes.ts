/**
 * 第 133 轮：归档整站总字节预算追踪器（纯逻辑、可单测）。
 *
 * 供 `archive()` 统一记录截图 / 页面 HTML / 内容快照 / 资源写盘字节：
 * - `tryReserve` 在超过预算时返回 false，调用方跳过可选写入（截图、子页等）；
 * - `reserveForced` 保证入口页 HTML/内容快照等必需字节（即使因此超出预算）；
 * - `settle` 在预占的原始大小与实际写入大小不一致时修正；
 * - `release` 释放未写入的预占；
 * - `add` / `adjust` 用于资源写盘（由 downloadArchiveResources 自行按预算裁剪）与 CSS 重写后大小差。
 */
export interface ByteBudget {
  readonly limit: number | undefined;
  /** 当前已预占/已提交字节数 */
  readonly used: number;
  /** 剩余可用字节；未设上限时为 Infinity */
  readonly remaining: number;
  /** 是否已超过上限（仅入口必需字节强制写入时可能发生） */
  readonly overLimit: boolean;
  tryReserve(bytes: number): boolean;
  reserveForced(bytes: number): void;
  settle(reserved: number, actual: number): void;
  release(reserved: number): void;
  add(actual: number): void;
  adjust(delta: number): void;
}

function normalizeBytes(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${label}必须是非负有限数字`);
  return Math.floor(value);
}

export function createByteBudget(limit?: number): ByteBudget {
  if (limit !== undefined && (!Number.isFinite(limit) || limit < 1)) {
    throw new Error("字节预算必须是 ≥1 的有限数字");
  }
  const cap = limit === undefined ? undefined : Math.floor(limit);
  let used = 0;
  return {
    get limit(): number | undefined {
      return cap;
    },
    get used(): number {
      return used;
    },
    get remaining(): number {
      return cap === undefined ? Infinity : Math.max(0, cap - used);
    },
    get overLimit(): boolean {
      return cap !== undefined && used > cap;
    },
    tryReserve(bytes: number): boolean {
      const n = normalizeBytes(bytes, "预占字节数");
      if (cap !== undefined && used + n > cap) return false;
      used += n;
      return true;
    },
    reserveForced(bytes: number): void {
      used += normalizeBytes(bytes, "必需字节数");
    },
    settle(reserved: number, actual: number): void {
      const r = normalizeBytes(reserved, "预占字节数");
      const a = normalizeBytes(actual, "实际字节数");
      used = Math.max(0, used - r + a);
    },
    release(reserved: number): void {
      used = Math.max(0, used - normalizeBytes(reserved, "预占字节数"));
    },
    add(actual: number): void {
      used += normalizeBytes(actual, "实际字节数");
    },
    adjust(delta: number): void {
      if (!Number.isFinite(delta)) throw new Error("字节差量必须是有限数字");
      used = Math.max(0, used + Math.trunc(delta));
    },
  };
}

/**
 * 第 138 轮：并发读取共享的「在途字节」账本（收尾第 136 轮评审 R134-4）。
 *
 * 第 134 轮起每个资源 worker 都拿「自己开始那一刻的剩余额度」当单次读取上限：
 * 5 个并发 worker 各自都可能读到 ≤ remaining 的字节，加起来可以超过剩余预算
 * （最终靠写盘前的同步预占兜底，结果正确，但会白下载、白占内存）。
 *
 * 账本只记「正在读、还没写盘」的字节（inFlight）：
 * - 每读入一块先 `tryAcquire(n)`：`committed + inFlight + n > limit` 就返回 false，调用方取消流；
 * - 读完/失败都在 `finally` 里 `release(n)` 归还本次登记的全部在途字节；
 * - `committed` 由调用方自己的计数器提供（写盘前同步 `+=`），账本不复制这份状态。
 */
export interface InFlightLedger {
  readonly limit: number;
  /** 当前正在读、尚未写盘的字节数 */
  readonly inFlight: number;
  /** 还能再读多少：`limit - committed - inFlight`（最小 0） */
  available(): number;
  /** 尝试登记 n 字节在途；会超过上限时返回 false 且不记账 */
  tryAcquire(n: number): boolean;
  /** 归还 n 字节在途额度（读失败 / 放弃 / 读完后的统一归还） */
  release(n: number): void;
}

export function createInFlightLedger(committed: () => number, limit: number): InFlightLedger {
  // limit 允许为 0：整站预算耗尽时 archive() 会把「剩余额度 0」传下来，此时任何在途预占都应被拒（而不是抛错）
  if (!Number.isFinite(limit) || limit < 0) throw new Error("字节预算必须是非负有限数字");
  const cap = Math.floor(limit);
  let inFlight = 0;
  return {
    get limit(): number {
      return cap;
    },
    get inFlight(): number {
      return inFlight;
    },
    available(): number {
      return Math.max(0, cap - committed() - inFlight);
    },
    tryAcquire(bytes: number): boolean {
      const n = normalizeBytes(bytes, "在途字节数");
      if (committed() + inFlight + n > cap) return false;
      inFlight += n;
      return true;
    },
    release(bytes: number): void {
      inFlight = Math.max(0, inFlight - normalizeBytes(bytes, "在途字节数"));
    },
  };
}
