import { describe, expect, it } from "vitest";
import path from "node:path";
import { envInt, parseWebConfig, runnerConfigFor } from "../src/config";

describe("第 127 轮：Web 配置集中解析（config.ts）", () => {
  it("默认值：端口/主机/产物目录/镜像上限/并发上限/不限字节预算，运行器不传 maxTotalBytes", () => {
    const cfg = parseWebConfig({});
    expect(cfg).toEqual({
      port: 5173,
      host: "127.0.0.1",
      jobsRoot: path.resolve("jobs"),
      outDirName: "out",
      allowLoopback: false,
      archiveMaxPages: 6,
      archiveAssetLimit: 800,
      archiveMaxBytes: 0,
      maxConcurrency: 1,
    });
    const runner = runnerConfigFor(cfg);
    expect(runner).toEqual({
      jobsRoot: path.resolve("jobs"),
      outDirName: "out",
      allowLoopback: false,
      archiveMaxPages: 6,
      archiveAssetLimit: 800,
    });
    expect("archiveMaxTotalBytes" in runner).toBe(false);
  });

  it("合法覆盖：端口 0 允许随机端口、host 去空白、jobsRoot 绝对化、字节预算>0 下发运行器，仅 allowLoopback===\"1\" 生效", () => {
    const cfg = parseWebConfig({
      KAGE_WEB_PORT: "0",
      KAGE_WEB_HOST: "  0.0.0.0  ",
      KAGE_JOBS_ROOT: "custom-jobs",
      KAGE_TRIAL_ALLOW_LOOPBACK: "1",
      KAGE_ARCHIVE_MAX_PAGES: "12",
      KAGE_ARCHIVE_ASSET_LIMIT: "1500",
      KAGE_ARCHIVE_MAX_BYTES: "1048576",
      KAGE_WEB_MAX_CONCURRENCY: "4",
    });
    expect(cfg.port).toBe(0);
    expect(cfg.host).toBe("0.0.0.0");
    expect(cfg.jobsRoot).toBe(path.resolve("custom-jobs"));
    expect(cfg.allowLoopback).toBe(true);
    expect(cfg.archiveMaxPages).toBe(12);
    expect(cfg.archiveAssetLimit).toBe(1500);
    expect(cfg.archiveMaxBytes).toBe(1048576);
    expect(cfg.maxConcurrency).toBe(4);
    expect(runnerConfigFor(cfg).archiveMaxTotalBytes).toBe(1048576);
    expect(parseWebConfig({ KAGE_TRIAL_ALLOW_LOOPBACK: "true" }).allowLoopback).toBe(false);
  });

  it("非法/空白/越界值回落默认；envInt 拒绝小数与超范围", () => {
    const cfg = parseWebConfig({
      KAGE_WEB_PORT: "abc",
      KAGE_WEB_HOST: "   ",
      KAGE_ARCHIVE_MAX_PAGES: "51",
      KAGE_ARCHIVE_ASSET_LIMIT: "0",
      KAGE_ARCHIVE_MAX_BYTES: "-1",
      KAGE_WEB_MAX_CONCURRENCY: "9",
    });
    expect(cfg.port).toBe(5173);
    expect(cfg.host).toBe("127.0.0.1");
    expect(cfg.archiveMaxPages).toBe(6);
    expect(cfg.archiveAssetLimit).toBe(800);
    expect(cfg.archiveMaxBytes).toBe(0);
    expect(cfg.maxConcurrency).toBe(1);
    expect(parseWebConfig({ KAGE_ARCHIVE_MAX_BYTES: "   ", KAGE_WEB_PORT: "70000" })).toMatchObject({
      archiveMaxBytes: 0,
      port: 5173,
    });
    expect(envInt({ T: "3" }, "T", 1, 1, 5)).toBe(3);
    expect(envInt({ T: "3.5" }, "T", 1, 1, 5)).toBe(1);
    expect(envInt({}, "T", 2, 1, 5)).toBe(2);
  });
});