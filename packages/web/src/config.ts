import path from "node:path";
import type { JobRunnerConfig } from "./job-runner.js";

/**
 * 第 127 轮：Web 工作台配置集中解析（纯函数，不读全局 process.env，便于单测）。
 *
 * 环境变量口径：
 * - KAGE_WEB_PORT：监听端口，整数 0~65535（0 = 系统分配临时端口），默认 5173
 * - KAGE_WEB_HOST：监听地址，空/缺省回落 127.0.0.1
 * - KAGE_JOBS_ROOT：产物根目录，默认 ./jobs（解析为绝对路径）
 * - KAGE_TRIAL_ALLOW_LOOPBACK：仅 "1" 放行环回地址（显式试用模式）
 * - KAGE_ARCHIVE_MAX_PAGES：Web 镜像最多抓取页面数 1~50，默认 6
 * - KAGE_ARCHIVE_ASSET_LIMIT：Web 镜像资源数上限 1~5000，默认 800
 * - KAGE_ARCHIVE_MAX_BYTES：Web 镜像资源总字节预算 0~MAX_SAFE_INTEGER，默认 0（不限）
 * - KAGE_ARCHIVE_TOTAL_BYTES：Web 镜像整站（页面 HTML/截图/内容快照/资源）总字节预算，默认 0（不限）
 *   —— 第 136 轮新增，对应 CLI `--max-archive-bytes` / API `maxArchiveBytes`；设为正值后 Web 任务也能看到 byteBudget
 * - KAGE_WEB_MAX_CONCURRENCY：任务并发上限 1~8，默认 1（串行）
 */
export interface WebConfig {
  port: number;
  host: string;
  jobsRoot: string;
  outDirName: string;
  allowLoopback: boolean;
  archiveMaxPages: number;
  archiveAssetLimit: number;
  archiveMaxBytes: number;
  /** 第 136 轮：整站（含页面 HTML/截图）总字节预算，0 = 不限 */
  archiveTotalBytes: number;
  maxConcurrency: number;
}

export const WEB_CONFIG_DEFAULTS = {
  port: 5173,
  host: "127.0.0.1",
  jobsRoot: "jobs",
  outDirName: "out",
  allowLoopback: false,
  archiveMaxPages: 6,
  archiveAssetLimit: 800,
  archiveMaxBytes: 0,
  archiveTotalBytes: 0,
  maxConcurrency: 1,
} as const;

/** 读取整数环境变量：空白/非整数/越界均回落默认（第 127 轮从 server.ts 迁出） */
export function envInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function parseWebConfig(env: NodeJS.ProcessEnv = process.env): WebConfig {
  return {
    port: envInt(env, "KAGE_WEB_PORT", WEB_CONFIG_DEFAULTS.port, 0, 65535),
    host: (env.KAGE_WEB_HOST ?? "").trim() || WEB_CONFIG_DEFAULTS.host,
    jobsRoot: path.resolve(env.KAGE_JOBS_ROOT ?? WEB_CONFIG_DEFAULTS.jobsRoot),
    outDirName: WEB_CONFIG_DEFAULTS.outDirName,
    allowLoopback: env.KAGE_TRIAL_ALLOW_LOOPBACK === "1",
    archiveMaxPages: envInt(env, "KAGE_ARCHIVE_MAX_PAGES", WEB_CONFIG_DEFAULTS.archiveMaxPages, 1, 50),
    archiveAssetLimit: envInt(env, "KAGE_ARCHIVE_ASSET_LIMIT", WEB_CONFIG_DEFAULTS.archiveAssetLimit, 1, 5000),
    archiveMaxBytes: envInt(env, "KAGE_ARCHIVE_MAX_BYTES", WEB_CONFIG_DEFAULTS.archiveMaxBytes, 0, Number.MAX_SAFE_INTEGER),
    archiveTotalBytes: envInt(env, "KAGE_ARCHIVE_TOTAL_BYTES", WEB_CONFIG_DEFAULTS.archiveTotalBytes, 0, Number.MAX_SAFE_INTEGER),
    maxConcurrency: envInt(env, "KAGE_WEB_MAX_CONCURRENCY", WEB_CONFIG_DEFAULTS.maxConcurrency, 1, 8),
  };
}

/** 由 Web 配置派生运行器配置（0 字节预算 = 不下发对应上限，保持不限） */
export function runnerConfigFor(cfg: WebConfig): JobRunnerConfig {
  return {
    jobsRoot: cfg.jobsRoot,
    outDirName: cfg.outDirName,
    allowLoopback: cfg.allowLoopback,
    archiveMaxPages: cfg.archiveMaxPages,
    archiveAssetLimit: cfg.archiveAssetLimit,
    ...(cfg.archiveMaxBytes > 0 ? { archiveMaxTotalBytes: cfg.archiveMaxBytes } : {}),
    ...(cfg.archiveTotalBytes > 0 ? { archiveMaxArchiveBytes: cfg.archiveTotalBytes } : {}),
  };
}