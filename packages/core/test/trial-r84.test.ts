import { describe, expect, it } from "vitest";
import path from "node:path";
import { access } from "node:fs/promises";
import { startTestListener } from "../../../scripts/lib/test-listener";
import { startTrialServers } from "../../../scripts/serve-trial";
// @ts-expect-error -- 仓库脚本库使用原生 .mjs，无独立类型声明
import { MOBILE_REPLAY_SITES, replayPassed, replayRow, requiredReplayPaths } from "../../../scripts/lib/trial-r84.mjs";

describe("R84 授权试用样例", () => {
  it("同时托管简单页和深层路径长正文页", async () => {
    const running = await startTestListener(
      () => startTrialServers(process.cwd(), 0), sites => sites.map(site => site.handle.url),
      sites => Promise.all(sites.map(site => site.handle.close())),
    );
    try {
      expect(running).toHaveLength(2);
      const ports = running.map((site) => Number(new URL(site.handle.url).port));
      expect(ports.every((port) => port > 0)).toBe(true);
      expect(new Set(ports).size).toBe(2);
      const simple = await fetch(running[0]!.handle.url);
      const content = await fetch(running[1]!.handle.url);
      expect(simple.status).toBe(200);
      expect(await simple.text()).toContain("一条旧街，如何重新连接社区生活");
      expect(content.status).toBe(200);
      expect(content.url).toContain("/guide/index.html");
      expect(await content.text()).toContain("社区档案数字化实践指南");
    } finally {
      await Promise.all(running.map((site) => site.handle.close()));
    }
  });
});

describe("R84 六站冻结快照清单", () => {
  it("固定六个不同 job，且输入文件均存在", async () => {
    expect(MOBILE_REPLAY_SITES).toHaveLength(6);
    expect(new Set(MOBILE_REPLAY_SITES.map((site: { jobId: string }) => site.jobId)).size).toBe(6);
    for (const site of MOBILE_REPLAY_SITES) {
      const files = requiredReplayPaths(process.cwd(), site);
      await expect(access(files.capture)).resolves.toBeUndefined();
      await expect(access(files.mobileCapture)).resolves.toBeUndefined();
      await expect(access(files.shot)).resolves.toBeUndefined();
      expect(path.basename(files.shot)).toBe("375.png");
    }
  });

  it("结果保留分数、综合分、差异像素、区域和确定性", () => {
    const site = MOBILE_REPLAY_SITES[0];
    const row = replayRow(site, {
      score: site.baseline,
      diffPixels: 321,
      report: {
        total: 80.5,
        regions: [{ label: "首屏", diffPixels: 123, score: 99.1 }],
      },
      determinism: { pass: true, firstDiffPixels: 0, secondDiffPixels: 0 },
      blankFrames: { hasBlank: false, original: {}, render: {} },
    });
    expect(row).toMatchObject({ score: site.baseline, delta: 0, total: 80.5, diffPixels: 321 });
    expect(row.regions).toEqual([{ label: "首屏", diffPixels: 123, score: 99.1 }]);
    expect(replayPassed([row])).toBe(true);
  });

  it("分数退化、非确定渲染或白屏任一项都会让复测失败", () => {
    const base = {
      delta: 0,
      determinism: { pass: true, secondDiffPixels: 0 },
      blankFrames: { hasBlank: false },
    };
    expect(replayPassed([{ ...base, delta: -0.1 }])).toBe(false);
    expect(replayPassed([{ ...base, determinism: { pass: false, secondDiffPixels: 4 } }])).toBe(false);
    expect(replayPassed([{ ...base, blankFrames: { hasBlank: true } }])).toBe(false);
  });
});
