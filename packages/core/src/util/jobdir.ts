import { readdir, stat } from "node:fs/promises";
import path from "node:path";

/**
 * 解析任务目录：支持 `latest` 或直接给 jobs/xxx 路径。
 *
 * 为什么需要 `required`：
 * 采集失败时会留下一个空壳目录（shots/ 与 assets/ 已建、capture.json 从未写出）。
 * 之前只看「目录名排序取最后一个」，于是 `build-mobile latest` 会挑中这个空壳，
 * 报一个和真实原因无关的 ENOENT。这里改成「最后一个**真正含目标快照**的任务」。
 */
export async function resolveJobDir(
  input: string | undefined,
  outRoot = "jobs",
  required = "capture.json",
): Promise<string> {
  const hasSnapshot = async (dir: string): Promise<boolean> => {
    const s = await stat(path.join(dir, required)).catch(() => null);
    return s?.isFile() ?? false;
  };

  if (!input || input === "latest") {
    const entries = await readdir(outRoot, { withFileTypes: true }).catch(() => []);
    const names = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    for (let i = names.length - 1; i >= 0; i--) {
      const name = names[i];
      if (!name) continue;
      const dir = path.join(outRoot, name);
      if (await hasSnapshot(dir)) return dir;
    }
    throw new Error(`产物目录 ${outRoot} 里没有含 ${required} 的任务，先跑一次 capture`);
  }

  const asPath = input.replace(/\\/g, "/");
  const s = await stat(asPath).catch(() => null);
  if (!s?.isDirectory()) return path.join(outRoot, asPath);
  if (!(await hasSnapshot(asPath))) {
    throw new Error(`${asPath} 缺少 ${required}（该任务采集失败或未完成，无法直译）`);
  }
  return asPath;
}
