import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import {
  HttpError,
  MAX_BODY_BYTES,
  decodePathComponent,
  readBody,
  safeResolve,
  sendJson,
} from "../src/http-io";
import { safeResolve as safeResolveFromServer, decodePathComponent as decodeFromServer } from "../src/server";

/**
 * 第 113 轮：Web HTTP I/O 原语测试（无网络/无浏览器）。
 * 覆盖路径越界、非法百分号编码、请求体上限与 server 兼容导出/结构守卫。
 */

describe("http-io：Web HTTP I/O 原语（第 113 轮）", () => {
  it("safeResolve 只允许落在任务目录内的路径，拒绝 ../ 与绝对路径逃逸", () => {
    const job = path.resolve("/tmp/jobs/J1");
    expect(safeResolve(job, "out/index.html")).toBe(path.join(job, "out", "index.html"));
    expect(safeResolve(job, "out/zh-CN/index.html")).toBe(path.join(job, "out", "zh-CN", "index.html"));
    expect(safeResolve(job, "../J2/capture.json")).toBeNull();
    expect(safeResolve(job, "out/../../J2/capture.json")).toBeNull();
    expect(safeResolve(job, path.resolve("/etc/passwd"))).toBeNull();
    // 兼容旧导出路径
    expect(safeResolveFromServer).toBe(safeResolve);
  });

  it("decodePathComponent 解码正常路径段，非法百分号编码返回 null 而不是抛 URIError", () => {
    expect(decodePathComponent("zh-CN%2Findex.html")).toBe("zh-CN/index.html");
    expect(decodePathComponent("%E4%B8%AD%E6%96%87")).toBe("中文");
    expect(decodePathComponent("%")).toBeNull();
    expect(decodePathComponent("%E0%A4%A")).toBeNull();
    expect(decodeFromServer).toBe(decodePathComponent);
  });

  it("readBody 读取 UTF-8 请求体；超过 1MB 抛 HttpError(413)", async () => {
    const req = Readable.from([Buffer.from("你好", "utf8"), Buffer.from(" world")]) as unknown as IncomingMessage;
    await expect(readBody(req)).resolves.toBe("你好 world");

    const big = Readable.from([Buffer.alloc(MAX_BODY_BYTES + 1, 0x61)]) as unknown as IncomingMessage;
    await expect(readBody(big)).rejects.toMatchObject({ status: 413 });
    try {
      await readBody(Readable.from([Buffer.alloc(MAX_BODY_BYTES + 1)]) as unknown as IncomingMessage);
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
    }
  });

  it("sendJson 写 JSON 头与序列化体；结构守卫：server 只做路由/状态，不再内联 I/O 原语", () => {
    let code = 0;
    let headers: Record<string, string> = {};
    let body = "";
    const res = {
      writeHead(c: number, h: Record<string, string>) {
        code = c;
        headers = h;
      },
      end(b: string) {
        body = b;
      },
    } as never;
    sendJson(res, 201, { ok: true });
    expect(code).toBe(201);
    expect(headers["content-type"]).toContain("application/json");
    expect(JSON.parse(body)).toEqual({ ok: true });

    const read = (rel: string): string => readFileSync(path.resolve(__dirname, "../src", rel), "utf8");
    const server = read("server.ts");
    const io = read("http-io.ts");
    expect(server).toMatch(/from "\.\/http-io\.js"/);
    expect(server).toMatch(/export \{ safeResolve, decodePathComponent \} from "\.\/http-io\.js"/);
    expect(server).not.toMatch(/function safeResolve\(/);
    expect(server).not.toMatch(/function decodePathComponent\(/);
    expect(server).not.toMatch(/function sendJson\(/);
    expect(server).not.toMatch(/function serveFile\(/);
    expect(io).toMatch(/export const MAX_BODY_BYTES = 1024 \* 1024/);
    expect(io).toMatch(/export function safeResolve\(/);
    expect(io).toMatch(/export function decodePathComponent\(/);
    expect(io).toMatch(/export async function serveFile\(/);
  });
});