# Release Highlights (English Summary)

> **English** | [简体中文](../README.md)
> The authoritative, complete history is the Chinese [CHANGELOG.md](../../CHANGELOG.md) plus numbered records in `docs/01–127`. This page gives English readers a compact map of what the current code does and which round introduced it.

## 1. Current baseline (round 129 documentation round)

- Mirror route (`archive`) is the default and recommended workflow; editable rebuild (`capture`/`build`/`all`) remains an optional secondary route.
- Latest code commit before this documentation round: `f0aed92` (round 128).
- Verification baseline: `npm test` = **1114 tests / 103 files**, `npm run typecheck:all` green, `npm run check-docs` = **18/18**.
- Recent rounds:

| Round | Commit | Summary |
|---|---|---|
| 120 | `b9130df` | Mirror content consistency gate (visible-text Dice similarity, default 95), offline remote dependency audit (`remoteDeps`), multi-viewport verification (default 375), Shadow DOM / `adoptedStyleSheets` capture |
| 121 | `2cbc4f5` | Multi-page discovery filters (`--include/--exclude/--depth`, same-origin robots/sitemap candidates), Web FIFO queue with concurrency cap and cooperative cancellation, anti-bot challenge page detection |
| 122 | `c0bce9b` | `kage compare` two-archive diff (pages/text/assets/entry visual, `--json`), `--keep-query` exact query multi-page mode |
| 123 | `e48aae5` | Compare enhancement: per-page main-viewport visual diff (`pages[].visual`/`pagesVisualChanged`), `--ignore-asset`/`ignoreAssetPatterns` resource ignore rules (`summary.assetsIgnored`) |
| 124 | `794e0b1` | Archive total written-bytes budget: `--max-bytes`, `ArchiveOptions.maxTotalBytes`, Web `KAGE_ARCHIVE_MAX_BYTES`; overflow marked `skipped`/`超过总字节预算`; `totalBytes` output |
| 125 | `0bf658a` | Compare enhancement II: per-width `extraShots` visual diff (`pages[].extraVisuals`), HTML first-change preview (`pages[].htmlChange`, `htmlChangePreview`) |
| 126 | `aa91761` | Web API `GET /api/compare?a=&b=` and home-screen “Compare two mirrors” panel (`#compare`, completed S4 archive jobs) |
| 127 | `21fa078` | Web env config centralized into `packages/web/src/config.ts` (`parseWebConfig`/`envInt`/`runnerConfigFor`); Web compare `ignore` query params + panel ignore input (localStorage) |
| 128 | `f0aed92` | Frontend split: compare panel moved to `public/compare.js` (`window.KageCompare={render,init}`), `app.js` 945→788 lines, still vanilla JS no build |

## 2. Earlier milestones (rounds 103–119)

- **Rounds 103–108**: same-origin multi-page mirroring, per-page verification, sitemap/content baselines.
- **Rounds 109–115**: architecture extraction — `artifacts/` contract layer, `archive-resources.ts`, unified page freeze primitives (`page-snapshot.ts`), Web `job-runner.ts`, `http-io.ts`, `http-routes.ts`, and `@kage/core` public-entry consumption boundary.
- **Round 116** (`ada1a9f`): real-site fixes from Baidu — bare-domain normalization and ignoring empty tracking-beacon responses; Baidu home page measured 142 ok / 0 failed resources, 564 localized references, 100% pixel similarity.
- **Rounds 117–119**: documentation upgrades — usage guide and architecture overview, Chinese/English bilingual docs, 18-check `check-docs` gate including English link/switch/orphan checks.

## 3. What changed in round 129 (documentation round)

- Added English guides for quick start, CLI reference, Web workbench/API, artifact contracts, verification gates, security, development, troubleshooting and this release summary.
- Updated `docs/en/README.md` into a full English hub with reading paths and Chinese↔English mapping.
- Corrected stale English architecture/usage/limitations details (Web config, compare panel/ignore rules, current file sizes, follow-up list).

## 4. Where to read more

- Full history and decision log: [CHANGELOG.md](../../CHANGELOG.md) (Chinese)
- Numbered Chinese records: [docs/README.md](../README.md)
- English hub: [docs/en/README.md](README.md)
- Architecture: [architecture.md](architecture.md) · Usage: [usage.md](usage.md) · Limitations: [limitations.md](limitations.md) · Real-site test: [real-site-test.md](real-site-test.md)