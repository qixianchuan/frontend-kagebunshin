/**
 * 从 jobs 目录里挑出「值得做健康检查」的产物集合。
 *
 * ## 为什么需要它（外部复刻方法论 payload-gates / gate-failure-modes §1.9）
 *
 * 一条链上只要有一步没重跑，整条链的绿灯就可能是**过期的**。
 * 本仓库实测：`jobs/` 下有 460 个任务目录、其中 371 个带 `out/` 产物，
 * 横跨几个月与多个代码版本。`check-output` 若全扫，它给出的「全部 OK」
 * 混着旧版 transpile 生成的产物 —— 这句 OK 对**当前代码**的证明力被稀释了。
 *
 * ## 选择规则
 *
 * 1. 先按产物入口文件（index.html / manifest 指向的文件）的 mtime 取最新一代；
 * 2. 取「最新一代 + 最近 N 个」的并集（默认 N = 5），保证既覆盖最新代码产出，
 *    又不会因为某次只跑了一个站就漏掉其它站的近期结果；
 * 3. 调用方可以传 `all: true` 走旧行为（全扫），用于人工盘点。
 *
 * 纯函数：不碰文件系统，mtime 由调用方查询后传入，便于单测。
 */

/**
 * @param {{ id: string, mtimeMs: number }[]} jobs 每个 job 的 id 与产物入口 mtime
 * @param {{ recentCount?: number, all?: boolean }} [opts]
 * @returns {{ picked: string[], reason: string, skipped: number }}
 */
export function pickRecentJobs(jobs, opts = {}) {
  const recentCount = opts.recentCount ?? 5;
  const all = opts.all ?? false;

  const valid = (jobs ?? []).filter(
    (j) => j && typeof j.id === "string" && j.id.trim() !== "" && Number.isFinite(j.mtimeMs),
  );

  if (all) {
    return {
      picked: valid.map((j) => j.id),
      reason: `全量模式：扫描全部 ${valid.length} 个产物（旧行为，仅用于人工盘点）`,
      skipped: 0,
    };
  }

  if (valid.length === 0) {
    return { picked: [], reason: "没有可扫描的产物", skipped: 0 };
  }

  // 最新一代：与最大 mtime 相差在 1 小时内的都算同一代
  // （同一次 e2e 跑出来的多个站，mtime 会相差几分钟；跨代则至少隔一次提交）
  const maxMtime = valid.reduce((m, j) => Math.max(m, j.mtimeMs), 0);
  const GENERATION_WINDOW_MS = 60 * 60 * 1000;
  const latestGen = valid.filter((j) => maxMtime - j.mtimeMs <= GENERATION_WINDOW_MS);

  // 再补最近 N 个（按 mtime 降序），保证跨代时也能看到上一轮的近期结果
  const byMtimeDesc = [...valid].sort((a, b) => b.mtimeMs - a.mtimeMs);
  const recent = byMtimeDesc.slice(0, Math.max(recentCount, latestGen.length));

  const pickedSet = new Set(recent.map((j) => j.id));
  const picked = valid.map((j) => j.id).filter((id) => pickedSet.has(id));

  const skipped = valid.length - picked.length;
  const reason =
    skipped === 0
      ? `全部 ${valid.length} 个产物都是近期的，全扫`
      : `只扫最近 ${picked.length} 个（最新一代 ${latestGen.length} 个 + 最近 ${recentCount} 个取并集），` +
        `跳过 ${skipped} 个陈旧产物 —— 陈旧产物的绿灯不代表当前代码`;

  return { picked, reason, skipped };
}
