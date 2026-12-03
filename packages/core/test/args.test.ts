import { describe, expect, it } from "vitest";
import { parseArgs, findUnknownFlags, KNOWN_FLAGS, lev } from "../src/util/args";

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

describe("parseArgs · 有值开关不吞位置参数（R49）", () => {
  it("--settle 后面是 URL：URL 归位置参数，settle 标 true（交给 parseMs 报错）", () => {
    const r = parseArgs(["capture", "--settle", "https://example.com"]);
    expect(r.rest).toEqual(["https://example.com"]);
    expect(r.flags.settle).toBe("true");
  });

  it("正常用法：--settle 700 仍能取到值", () => {
    const r = parseArgs(["capture", "https://example.com", "--settle", "700"]);
    expect(r.rest).toEqual(["https://example.com"]);
    expect(r.flags.settle).toBe("700");
  });

  it("--port 8080 / --name x.html 取值不受影响", () => {
    expect(parseArgs(["serve", "j", "--port", "8080"]).flags.port).toBe("8080");
    expect(parseArgs(["build", "j", "--name", "x.html"]).flags.name).toBe("x.html");
  });

  it("布尔开关（--no-verify / --flow / --tokens）不吞 URL", () => {
    for (const flag of ["no-verify", "flow", "tokens"]) {
      const r = parseArgs(["capture", `--${flag}`, "https://e.com"]);
      expect(r.rest).toEqual(["https://e.com"]);
      expect(r.flags[flag]).toBe("true");
    }
  });

  it("未知开关保持旧行为（向后兼容）", () => {
    const r = parseArgs(["x", "--weird", "v"]);
    expect(r.flags.weird).toBe("v");
  });
});

describe("未知旗标检测（R65）", () => {
  it("findUnknownFlags 列出所有不认识的 --x", () => {
    expect(findUnknownFlags(["build", "j", "--tokenz"])).toEqual(["--tokenz"]);
    expect(findUnknownFlags(["build", "j", "--tokens", "--bogus", "--another"])).toEqual(["--bogus", "--another"]);
  });

  it("全部合法旗标都不报（清单必须与 CLI 实际用的一致）", () => {
    // 这条用例是「清单不能漏」的守门：CLI 新增旗标却忘了登记 KNOWN_FLAGS，这里会红
    const all = ["--no-verify", "--help", "--tokens", "--flow", "--out", "x", "--channel", "chrome",
      "--viewport", "1x1", "--mobile", "1x1", "--settle", "1", "--idle-timeout", "1", "--nav-timeout", "1",
      "--name", "a.html", "--css", "file", "--css-dir", "css", "--layout", "flex", "--entry", "index.html",
      "--port", "1", "--rebuilt-entry", "x", "--rebuilt-sub", "out", "--base-html", "x",
      "--threshold", "1", "--grid", "4", "--rules", "x", "--snapshot", "x", "--sites", "x", "--url", "x", "--job", "x"];
    expect(findUnknownFlags(all)).toEqual([]);
    expect(KNOWN_FLAGS.size).toBeGreaterThanOrEqual(27);
  });

  it("位置参数（URL / 路径）不算未知旗标", () => {
    expect(findUnknownFlags(["capture", "https://a.com/x?y=1", "jobs/abc"])).toEqual([]);
  });

  it("--flag=value 形式也能识别（取 = 之前的名字）", () => {
    expect(findUnknownFlags(["--tokenz=false"])).toEqual(["--tokenz=false"]);
    expect(findUnknownFlags(["--tokens=false"])).toEqual([]);
  });

  it("lev 给出合理编辑距离（拼写建议用）", () => {
    expect(lev("tokenz", "tokens")).toBe(1);
    expect(lev("tokens", "tokens")).toBe(0);
    expect(lev("port", "tokens")).toBeGreaterThan(3);
  });
});
