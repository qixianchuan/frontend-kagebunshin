/** 第 121 轮：协作取消的共享小工具（core 管线与 Web 任务运行器共用） */
export function abortError(message = "任务已取消"): Error {
  const e = new Error(message);
  e.name = "AbortError";
  return e;
}

export function throwIfAborted(signal?: AbortSignal, message = "任务已取消"): void {
  if (signal?.aborted) throw abortError(message);
}

export function isAbortError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const name = (e as { name?: unknown }).name;
  if (name === "AbortError") return true;
  const msg = typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message : "";
  return /aborted|取消/i.test(msg) && (name === "Error" || name === "AbortError");
}