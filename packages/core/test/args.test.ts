import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/util/args";

describe("parseArgs", () => {
  it("布尔开关不吃掉后面的位置参数（曾把 URL 吃成 --no-verify 的值）", () => {
    const r = parseArgs(["capture", "--no-verify", "https://example.com"]);
    expect(r.cmd).toBe("capture");
    expect(r.rest).toEqual(["https://example.com"]);
    expect(r.flags["no-verify"]).toBe("true");
  });

  it("开关放后面同样生效", () => {
    const r = parseArgs(["capture", "https://example.com", "--no-verify"]);
    expect(r.rest).toEqual(["https://example.com"]);
    expect(r.flags["no-verify"]).toBe("true");
  });

  it("带值开关正常取值", () => {
    const r = parseArgs(["capture", "https://a.com", "--viewport", "1440x900"]);
    expect(r.flags["viewport"]).toBe("1440x900");
    expect(r.rest).toEqual(["https://a.com"]);
  });

  it("带值开关后面紧跟另一个开关时不吞它", () => {
    const r = parseArgs(["all", "https://a.com", "--css", "--no-verify"]);
    expect(r.flags["css"]).toBe("true");
    expect(r.flags["no-verify"]).toBe("true");
    expect(r.rest).toEqual(["https://a.com"]);
  });

  it("多个位置参数按序进入 rest", () => {
    const r = parseArgs(["build", "jobs/abc", "extra"]);
    expect(r.cmd).toBe("build");
    expect(r.rest).toEqual(["jobs/abc", "extra"]);
  });

  it("空参数返回空结果", () => {
    expect(parseArgs([])).toEqual({ cmd: undefined, rest: [], flags: {} });
  });

  it("值是 URL 时不会被误判为开关", () => {
    const r = parseArgs(["capture", "--out", "jobs", "https://a.com/x?y=1"]);
    expect(r.flags["out"]).toBe("jobs");
    expect(r.rest).toEqual(["https://a.com/x?y=1"]);
  });
});
