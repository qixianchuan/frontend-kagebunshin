import { createHash } from "node:crypto";

export function sha1(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

export function shortHash(input: string, len = 12): string {
  return sha1(input).slice(0, len);
}

/** 稳定的 jobId：时间戳 + url 短哈希，可读且不冲突 */
export function makeJobId(url: string): string {
  const ts = new Date().toISOString().replace(/[-:T.]/g, "").slice(0, 14);
  return `${ts}-${shortHash(url, 8)}`;
}
