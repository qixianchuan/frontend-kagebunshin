import { describe, expect, it } from "vitest";
import path from "node:path";
import { safeRelPath, isInsideDir, sanitizePathSegment } from "../src/util/pathsafe";

/**
 * 路径入参安全。
 *
 * 实测缺陷（R35）：`kage build <job> --name "../../kage-escape-test.html"` 把产物写到了
 * `jobs/kage-escape-test.html` —— 产物目录之外；写成 `../../README.md` 就会覆盖项目文件。
 * 根因是 `path.join(outDir, fileName)` 对调用方入参零校验。
 */
describe("safeRelPath · 不允许上跳", () => {
  it("../ 段被丢弃，保留其余部分", () => {
    expect(safeRelPath("../../evil.html", "index.html")).toBe("evil.html");
    // 语义：只丢 `..` 段、保留其余段（不模拟真实解析，避免「a/../../b」解析到上级）
    expect(safeRelPath("a/../../b.html", "index.html")).toBe("a/b.html");
    expect(safeRelPath("..", "index.html")).toBe("index.html");
  });

  it("盘符与前导 / 被去掉（Windows 绝对路径不能越界）", () => {
    expect(safeRelPath("C://Windows//x.html", "index.html")).toBe("Windows/x.html");
    expect(safeRelPath("/etc/passwd", "index.html")).toBe("etc/passwd");
    expect(safeRelPath("\\\\server\\share\\x.html", "index.html")).toBe("server/share/x.html");
  });

  it("合法的子目录路径原样保留（路由推断出的 zh-CN/index.html）", () => {
    expect(safeRelPath("zh-CN/index.html", "index.html")).toBe("zh-CN/index.html");
    expect(safeRelPath("guide/quick-start.html", "index.html")).toBe("guide/quick-start.html");
  });

  it("空串 / 只有 . 与 .. → fallback", () => {
    expect(safeRelPath("", "index.html")).toBe("index.html");
    expect(safeRelPath(".", "index.html")).toBe("index.html");
    expect(safeRelPath("../..", "index.html")).toBe("index.html");
    expect(safeRelPath("./", "css")).toBe("css");
  });

  it("段内非法字符同时被清洗（与归档路径同一套规则）", () => {
    expect(safeRelPath("a?b/c*d.html", "index.html")).toBe("a_b/c_d.html");
    expect(safeRelPath("con.html", "index.html")).toBe("_con.html");
  });
});

describe("isInsideDir · 写盘前守卫", () => {
  const root = path.resolve("/tmp/job/out");

  it("目录自身与子路径判定为在内", () => {
    expect(isInsideDir(root, root)).toBe(true);
    expect(isInsideDir(root, path.join(root, "a", "b.html"))).toBe(true);
  });

  it("上跳、同级、前缀相似目录都判定为越界", () => {
    expect(isInsideDir(root, path.join(root, "..", "evil.html"))).toBe(false);
    expect(isInsideDir(root, path.join(root, "..", "out-other", "x.html"))).toBe(false);
    // 前缀相似但不是子目录：/tmp/job/outside 不是 /tmp/job/out 的子目录
    expect(isInsideDir(root, path.resolve("/tmp/job/outside/x.html"))).toBe(false);
  });
});

describe("sanitizePathSegment · 与归档路线同一套规则", () => {
  it("保留设备名与非法字符仍按老规则处理（防两套规则漂移）", () => {
    expect(sanitizePathSegment("CON")).toBe("_CON");
    expect(sanitizePathSegment("b?c.png")).toBe("b_c.png");
  });
});
