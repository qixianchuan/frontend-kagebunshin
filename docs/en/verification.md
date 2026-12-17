# Verification and Gates: What “Landed Successfully” Means

> **English** | [简体中文](../README.md)
> The mirror route does not trust a successful page load. After writing `site/` and `archive.meta.json`, it serves the mirror over local HTTP and verifies it against the original capture. This page explains every gate, the report fields, and how to interpret failures.

## 1. Mirror gate checklist

A mirror job is considered **passed** only when all of the following hold:

1. **Resource completeness**
   - `archive.meta.json` → `assets[]` has no `status: "fail"` and no `status: "skipped"` entries (skipped = over `assetLimit` / `maxTotalBytes`);
   - `rewrite.failedDownload === 0`.
2. **Offline dependency audit**
   - `archive.meta.json` → `remoteDeps.count === 0` (or legacy `rewrite.htmlKeptRemote === 0`). Any remote URL still referenced after rewriting fails the gate — a mirror must be self-contained.
3. **Per-page visual verification** (entry + every archived page with an original screenshot)
   - local HTTP mirror rendered at the same viewport as the original screenshot;
   - `pixelSimilarity >= pixel threshold` (default **90**);
   - `brokenImages === 0`, `fontErrors === 0`, `localFailedRequests === 0`;
   - `pass === true && verified === true`.
4. **Extra viewport verification** (default **375px** mobile for every page; configurable with `--verify-viewports`, disabled with `off` or `--no-verify`)
   - each `pages[].extraViewports[]` entry also satisfies the same pixel/resource/diagnostic thresholds;
   - failures are summarized into `pages[].failures[]` with a `子视口 <width>px：…` prefix.
5. **Text content consistency**
   - when `content/page-N.json` exists, original vs. mirror visible text (normalized, including open shadow roots) is compared with character-bigram Dice similarity;
   - `textSimilarity >= contentThreshold` (default **95**, configurable with `--content-threshold`).
   - Skips silently for legacy jobs without content snapshots (shown as not comparable, never faked as 100%).

`summarizeArchive(meta, report)` combines these checks into `ArchiveSummary` (`gate.pass`, `gate.failures[]`, `contentSimilarity`, `contentThreshold`, `remoteDeps`, `viewportsChecked`, `viewportsPassed`, …) for CLI/Web display. The Web workbench uses `gate.pass === false` to show “completed, but integrity failed”.

## 2. How each check works

| Check | Implementation | Notes |
|---|---|---|
| Pixel similarity | `verifyMirror` renders `site/` through a local HTTP server, freezes animations via shared `capture/page-snapshot.ts` primitives, screenshots the mirror at each original viewport, crops to the smaller dimensions, runs `pixelmatch` (threshold 0.1, anti-aliasing excluded), and applies width/height ratio penalties | Default pixel threshold 90; dynamic clocks, carousels, ads, Canvas/WebGL may lower the score |
| Broken images / fonts / local requests | In-page diagnostics collect image load failures (including open shadow roots), `document.fonts` errors, and failed requests to localhost resources during the mirror render | Remote analytics/beacon requests are excluded by design |
| Text similarity | `content-similarity` / `compareContentSnapshots`: normalize visible text, compute character-bigram Dice similarity, produce `missingSamples` from the original text for actionable failures | Main viewport only; Shadow DOM text is included; closed shadow roots and image text are not |
| Remote dependency audit | Post-rewrite scan of remaining remote URLs (`remoteDeps.count`, `urls[]` up to 50); old reports fall back to `rewrite.htmlKeptRemote` | `count > 0` fails the gate and lists the first URLs |
| Visual artifacts | Original vs. mirror screenshots and pixel diff written to `mirror/render.png`, `mirror/diff.png`, `mirror/pages/page-N/…`, `mirror/viewports/<width>/page-N/…` | Useful for manual inspection when a page fails |

## 3. Report fields to read when a job fails

Read `mirror/mirror-report.json` (contract in [artifacts.md](artifacts.md) §4):

- `pass`, `verified`, `pixelSimilarity`, `threshold`;
- `failures[]` — entry-level human-readable reasons (e.g. similarity below threshold, `remoteDeps` URLs, local request failures);
- `content.textSimilarity`, `content.threshold`, `content.missingSamples[]` — what original text is missing in the mirror;
- `remoteDeps.count`, `remoteDeps.urls[]`;
- `pages[]` — per-page `pass`, `failures[]`, `content?`, `extraViewports[]`;
- `extraViewports[].width/pass/failures` — mobile/extra viewport problems.

Useful CLI flags when tuning a difficult (dynamic) page:

| Flag | Effect |
|---|---|
| `--settle <ms>` | Wait longer before capturing the original screenshot (default 700 ms; helpful for lazy fonts/images/animations) |
| `--content-threshold <0-100>` | Adjust text similarity threshold (default 95) |
| `--verify-viewports 375,768` / `off` | Add/remove extra verification viewports (default 375) |
| `--no-verify` | Skip verification entirely (resources-only archive; gate cannot pass visually) |
| `--max-bytes <size>` | Cap written CSS + resource bytes; over-budget entries become `skipped` and fail the resource gate |
| `--include/--exclude/--depth/--pages` | Control which pages must pass |

Note: the CLI `archive` command prints `镜像校验 ✔/✖` and failure reasons but **exits 0 even when verification fails**; automation should inspect `mirror/mirror-report.json` / `archive.meta.json` or the Web job's `gate.pass`.

## 4. Rebuild-route verification (difference)

The optional rebuild route (`kage all` / `kage build` / Web `mode=rebuild`) uses `verify/verify.ts` (rebuild output vs. original) with:

- region-based pixel/structure scoring and score calibration;
- a **content integrity gate** (version 2: occlusion-aware visible text, `data-pseudo` pseudo-element icons, SVG empty-shell detection, image/reference completeness);
- unrecoverable regions (e.g. cross-origin ads) excluded from scoring.

Rebuild gates are described in detail in the Chinese records and [limitations.md](limitations.md) §3–4; they are separate from mirror verification.

## 5. `compare` is not a gate

`kage compare` / `GET /api/compare` compares **two completed mirror archives** for change monitoring. It adds `summary.changed` and never modifies artifacts or exits non-zero on changes. See [artifacts.md](artifacts.md) §5 for fields.

## 6. Related docs

- [artifacts.md](artifacts.md) — full JSON contracts
- [troubleshooting.md](troubleshooting.md) — failure → action table
- [usage.md](usage.md) — workflows and examples
- Chinese records: [docs/118](../118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md) (content gate / multi-viewport / Shadow DOM) · [docs/120](../120-第122轮两次归档差异对比与查询参数多页.md) (compare) · [docs/115](../115-第117轮使用指南-从URL到落地镜像.md) (usage guide)