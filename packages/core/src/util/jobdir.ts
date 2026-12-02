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
  // 不是目录：当作 job 名（如 `build 20261201-xxx`），拼到 outRoot 下。
  // **必须校验拼接后是否真的是目录** —— 原实现直接 `return path.join(outRoot, asPath)`，
  // 不存在的 job 被原样返回，下游 readFile 才抛一个和真实原因无关的 ENOENT（实测坑）。
  const dir = s?.isDirectory() ? asPath : path.join(outRoot, asPath);
  if (!(await stat(dir).catch(() => null))?.isDirectory()) {
    throw new Error(`任务目录不存在：${dir}（检查 job 名是否正确，或先跑 capture / archive）`);
  }
  if (!(await hasSnapshot(dir))) {
    throw new Error(`${dir} 缺少 ${required}（该任务采集失败或未完成，无法继续）`);
  }
  return dir;
}

/**
 * `kage serve` 专用的任务解析：接受「有 site/」或「有 out/」的任务。
 *
 * 为什么不复用 resolveJobDir：它按「必须有某个快照文件」筛选（capture.json / archive.meta.json），
 * 而 serve 只关心**有没有可托管的目录**。实测 `kage build` 完再 `serve <job>` 会报
 * 「缺少 archive.meta.json」，但 out/index.html 明明存在。
 */
export async function resolveServeDir(input: string | undefined, outRoot = "jobs"): Promise<string> {
  const isDirAt = async (p: string): Promise<boolean> =>
    (await stat(p).catch(() => null))?.isDirectory() ?? false;
  const hasTarget = async (dir: string): Promise<boolean> =>
    (await isDirAt(path.join(dir, "site"))) || (await isDirAt(path.join(dir, "out")));

  if (!input || input === "latest") {
    const entries = await readdir(outRoot, { withFileTypes: true }).catch(() => []);
    const names = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    for (let i = names.length - 1; i >= 0; i--) {
      const name = names[i];
      if (!name) continue;
      const dir = path.join(outRoot, name);
      if (await hasTarget(dir)) return dir;
    }
    throw new Error(`产物目录 ${outRoot} 里没有可托管的任务（需要 site/ 或 out/），先跑一次 capture / build / archive`);
  }

  const asPath = input.replace(/\\/g, "/");
  const dir = (await isDirAt(asPath)) ? asPath : path.join(outRoot, asPath);
  if (!(await isDirAt(dir))) {
    throw new Error(`任务目录不存在：${dir}（检查 job 名是否正确）`);
  }
  if (!(await hasTarget(dir))) {
    throw new Error(
      `${dir} 没有可托管的产物（需要 site/ 或 out/）\n` +
        `  · 归档副本：kage archive <url>（生成 site/）\n` +
        `  · 构建产物：kage build <job>（生成 out/）`,
    );
  }
  return dir;
}
