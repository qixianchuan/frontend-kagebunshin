import { describe, expect, it } from "vitest";
import { writeAssetSafely } from "../src/capture/archive";

/**
 * 素材写盘「失败不中断」的回归测试。
 *
 * 背景：apple 首页归档时一个素材路径在 Windows 上非法，`mkdir` 抛 ENOENT，
 * 整个 archive 直接退出 —— 已下载的 250 个素材全部作废，且用户只看到一行
 * 与"路径"无关的 ENOENT。修法是把写盘包成返回结果对象，worker 记 fail 后继续。
 *
 * 这里通过注入会抛错的 io 来证明「不抛、只返回失败」——真实 fs 无法稳定制造这类错误。
 */
describe("writeAssetSafely", () => {
  it("正常写入：返回 ok，mkdir 带 recursive", async () => {
    const calls: string[] = [];
    const r = await writeAssetSafely("/root", "a/b.css", Buffer.from("x"), {
      mkdir: async (p, o) => {
        calls.push(`mkdir:${p}:${o.recursive}`);
      },
      writeFile: async (p) => {
        calls.push(`write:${p}`);
      },
    });
    expect(r.ok).toBe(true);
    expect(calls[0]).toMatch(/^mkdir:.*a:true$/);
    expect(calls[1]).toMatch(/^write:.*a[/\\]b\.css$/);
  });

  it("mkdir 抛 ENOENT → 返回失败对象（不抛出）", async () => {
    const r = await writeAssetSafely("/root", "bad/path.css", Buffer.from("x"), {
      mkdir: async () => {
        const e = new Error("ENOENT: no such file or directory, mkdir '/root/bad'") as NodeJS.ErrnoException;
        e.code = "ENOENT";
        throw e;
      },
      writeFile: async () => {},
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain("写盘失败 ENOENT");
    }
  });

  it("writeFile 抛 ENOSPC（盘满）→ 返回失败对象（不抛出）", async () => {
    const r = await writeAssetSafely("/root", "a/b.css", Buffer.from("x"), {
      mkdir: async () => {},
      writeFile: async () => {
        const e = new Error("ENOSPC: no space left on device") as NodeJS.ErrnoException;
        e.code = "ENOSPC";
        throw e;
      },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("ENOSPC");
  });
});
