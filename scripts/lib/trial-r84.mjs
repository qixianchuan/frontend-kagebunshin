import path from "node:path";

export const TRIAL_SITES = Object.freeze([
  Object.freeze({ id: "simple", label: "简单页面", root: "simple", entry: "index.html" }),
  Object.freeze({ id: "content", label: "长正文页面", root: "content", entry: "guide/index.html" }),
]);

export const MOBILE_REPLAY_SITES = Object.freeze([
  Object.freeze({ id: "example", jobId: "20261206084341-b559c7ed", baseline: 98.9 }),
  Object.freeze({ id: "vuejs-doc", jobId: "20261206043102-63a117be", baseline: 98.8 }),
  Object.freeze({ id: "vuejs-inner", jobId: "20261206043203-091f8fac", baseline: 98.5 }),
  Object.freeze({ id: "apple", jobId: "20261206043319-9b32af72", baseline: 99.0 }),
  Object.freeze({ id: "people", jobId: "20261206075131-5844b6a1", baseline: 98.5 }),
  Object.freeze({ id: "element-plus", jobId: "20261206043427-930a63df", baseline: 98.8 }),
]);

export function resolveTrialSites(repoRoot) {
  const fixtureRoot = path.join(repoRoot, "fixtures", "trial-r84");
  return TRIAL_SITES.map((site) => ({ ...site, rootDir: path.join(fixtureRoot, site.root) }));
}

export function requiredReplayPaths(repoRoot, site) {
  const jobDir = path.join(repoRoot, "jobs", site.jobId);
  return {
    jobDir,
    capture: path.join(jobDir, "capture.json"),
    mobileCapture: path.join(jobDir, "capture-mobile.json"),
    shot: path.join(jobDir, "shots", "375.png"),
  };
}

export function replayRow(site, result) {
  return {
    id: site.id,
    jobId: site.jobId,
    baseline: site.baseline,
    score: result.score,
    delta: Math.round((result.score - site.baseline) * 10) / 10,
    total: result.report.total,
    diffPixels: result.diffPixels,
    regions: result.report.regions.map((region) => ({
      label: region.label,
      diffPixels: region.diffPixels,
      score: region.score,
    })),
    determinism: result.determinism,
    blankFrames: result.blankFrames,
  };
}

export function replayPassed(rows) {
  return rows.every((row) =>
    row.delta >= 0 &&
    row.determinism?.pass === true &&
    row.determinism.secondDiffPixels === 0 &&
    row.blankFrames.hasBlank === false,
  );
}
