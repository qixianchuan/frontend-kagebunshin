# Release Highlights (English Summary)

> **English** | [简体中文](../README.md)
> The authoritative, complete history is the Chinese [CHANGELOG.md](../../CHANGELOG.md) plus numbered records in `docs/01–135`. This page gives English readers a compact map of what the current code does and which round introduced it.

## 1. Current baseline (round 137)

- Mirror route (`archive`) is the default and recommended workflow; editable rebuild (`capture`/`build`/`all`) remains an optional secondary route.
- Latest code commit: `00b0b1a` (round 137 code: per-task budgets, CSS fetch retry, favicon gate calibration); round 136 code is `6b8652d`, round 135 code is `21453e0`.
- Verification baseline: `npm test` = **1174 tests / 116 files**, `npm run typecheck:all` green, `npm run check-docs` = **18/18**.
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
| 129 | `2a3d774` | Documentation round: English docs expanded from 5 to 14 files (`docs/en/` hub + 13 guides), corrected against current code |
| 130 | `71eb1b1` | Query normalization and ignore rules: parameters sorted by name (stable) under `--keep-query`, `--ignore-query-params` exact/trailing-`*` patterns, `crawl.ignoredQueryParams`; HTML-attribute `&amp;` decode/escape fix for multi-parameter links/resources |
| 131 | `82900c5` | Focused code-review fixes: removed unused `NormalizeQueryOptions`; `archive()` validates options before creating job directories; `ignoreQueryParams`/`--ignore-query-params` require `keepQuery`/`--keep-query`; CLI archive validates local flags before network preflight |
| 132 | `3f8f0d2` | Shared `pageIdentityKey` export; multi-page BFS frontier extracted to `capture/page-frontier.ts`; `discoverSitemapUrls` supports `keepQuery`/`ignoreQueryParams` query-aware dedupe (default unchanged) |
| 133 | `68b3a55` | Whole-archive written-bytes budget `--max-archive-bytes` / `ArchiveOptions.maxArchiveBytes` / `ArchiveRequest.maxArchiveBytes` covering `shots/ + content/ + site/`; new `util/bytes.ts` tracker; entry HTML/content forced, optional shots/subpages/resources skipped by remaining budget; `archive.meta.json` & result `byteBudget` `{limit, usedBytes, skippedShots, skippedPages, skippedResources}` |
| 134 | `0a3f081` | Resource budget streaming early-stop: `readResponseWithLimit` Content-Length precheck + chunked `reader.cancel()`, wired into resource queue and external CSS; timeout AbortError treated as normal transient failure instead of cooperative cancellation |
| 135 | `21453e0` | Web workbench archive budget summary: `ArchiveSummary.byteBudget` pass-through, `parseArchiveByteBudget` validation on restore, result-screen「归档预算」/「预算跳过」cards in `app.js`; parallel review fix cancels unconsumed response bodies (Content-Length early return, non-2xx resource/CSS, stream errors) |
| 136 | `6b8652d` | Review fixes: page reservation uses the HTML actually written (stripped scripts) so script-heavy pages keep screenshots/resources; budget warnings distinguish remaining quota from configured `--max-bytes`; Web env `KAGE_ARCHIVE_TOTAL_BYTES` wires the same whole-archive budget into Web jobs |
| 137 | `00b0b1a` | Per-task budgets: `POST /api/jobs` accepts `maxArchiveBytes`/`maxTotalBytes` (validated before job creation, `0` = use server config) with workbench「高级选项」MB inputs; CSS fetch retries transient failures once; integrity gate ignores browser-requested `/favicon.ico` 4xx (assets still counted, warning added) |

## 2. Earlier milestones (rounds 103–119)

- **Rounds 103–108**: same-origin multi-page mirroring, per-page verification, sitemap/content baselines.
- **Rounds 109–115**: architecture extraction — `artifacts/` contract layer, `archive-resources.ts`, unified page freeze primitives (`page-snapshot.ts`), Web `job-runner.ts`, `http-io.ts`, `http-routes.ts`, and `@kage/core` public-entry consumption boundary.
- **Round 116** (`ada1a9f`): real-site fixes from Baidu — bare-domain normalization and ignoring empty tracking-beacon responses; Baidu home page measured 142 ok / 0 failed resources, 564 localized references, 100% pixel similarity.
- **Rounds 117–119**: documentation upgrades — usage guide and architecture overview, Chinese/English bilingual docs, 18-check `check-docs` gate including English link/switch/orphan checks.

## 3. What changed in round 137

- Per-task budgets (`packages/web/src/http-routes.ts` 259→296 lines, `job-runner.ts` 288→308 lines, `job-state.ts` 215→235 lines): `POST /api/jobs` now accepts optional `maxArchiveBytes` (whole archive) and `maxTotalBytes` (resources) as integer bytes or numeric strings in `0..MAX_SAFE_INTEGER`; `0`/`null`/omitted means "use the server config", and invalid values (negative/fraction/NaN/boolean/overflow) return **400 before any job is created**. `JobState` records the effective per-task budgets, and `resolveArchiveBudgets(job, cfg)` implements **task > server config > unlimited** (using `??`, so an explicit 0 in config is not confused with "unset").
- Workbench (`public/index.html` 322→334 lines, `app.js` 808→829 lines, `style.css` 1450→1467 lines): the input screen has a collapsed「高级选项」section with two MB inputs (whole archive / resources). `budgetBytes(id)` converts MB→bytes and treats empty/0/invalid as "do not send"; the JSON body only carries the fields when set, and both inputs are disabled while a request is in flight.
- CSS fetch retry (`capture/archive-resources.ts` 578→622 lines): the inline CSS fetch block was extracted into `fetchCssAttempt()` (timer still cleared in `finally`, external abort still throws `abortError()`, budget exhaustion returns `skipped`). Callers now try at most twice and reuse `isRetryableAssetError()`: timeouts/connection failures/5xx/408/429 retry once, while 4xx, SSRF rejections and budget skips do not. Warning texts stay in the old formats (`CSS 抓取失败 HTTP 404：href`, `CSS 抓取异常（href）：…`, `CSS 空响应，跳过：href`), and a failed write no longer aborts the remaining CSS files.
- Integrity gate calibration (`artifacts/summary.ts` 140→163 lines): a browser-requested `/favicon.ico` that returns an external 4xx (i.e. the page never referenced it) no longer counts as a gate failure. `archive.assetsFail` still counts it truthfully and a warning is appended (`源站缺少 favicon（N 个 4xx），未计入完整性门禁`). favicon 5xx/timeouts, `<link rel="icon">` targets that 404, and any other failing resource still turn the gate red. Before this change a minimal page with no favicon was reported as「完成，但完整性未通过」.
- Tests: new `packages/core/test/archive-css-retry-r137.test.ts` (4), `packages/core/test/archive-gate-favicon-r137.test.ts` (5), `packages/web/test/job-budget-r137.test.ts` (15: 9 route validation, 4 runner priority, 3 frontend guards); `archive-total-bytes-r136.test.ts` guards updated to assert the request budget comes from `resolveArchiveBudgets()`. Full suite **1174 tests / 116 files**; `typecheck:all` green; `check-docs` 18/18. A real smoke run (local static site + Web + Chrome, `maxArchiveBytes=120000`) ended `S4` with `byteBudget.limit=120000`, `usedBytes=50269`, no skips and `gate.pass=true`. Chinese record: [docs/135](../135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md).

## 4. What changed in round 136

- `capture/archive.ts` (1134→1139 lines): the per-page reservation now uses the HTML actually written — `const reserveHtml = options.keepScripts ? outer : stripExecutableScripts(outer)` plus content-snapshot bytes — instead of the raw `outer`. Previously a page with a few hundred KB of inline scripts reserved that size even though scripts are stripped by default, so screenshots and resources were skipped as "over budget" while the written HTML was a few hundred bytes. `keepScripts: true` still reserves the raw HTML because scripts are written.
- `capture/archive-resources.ts` (565→578 lines): optional `budgetTotalBytes` (passed from `archive()` as `options.maxTotalBytes`) feeds a `budgetNote` used by the three CSS skip warnings — when the remaining quota differs from the configured budget the message reads「剩余额度 X B / 资源总预算 N B」instead of「超出总字节预算 0 B」.
- `packages/web/src/config.ts` (78→86 lines) + `job-runner.ts` (286→288 lines): new `WebConfig.archiveTotalBytes` / env `KAGE_ARCHIVE_TOTAL_BYTES` (0 = unlimited) → `JobRunnerConfig.archiveMaxArchiveBytes` → `runArchive({ maxArchiveBytes })`, so Web jobs finally produce `byteBudget` (the round-135 result cards were always empty before this).
- Cleanups: `ArchiveCrawlSummary.remaining` comment now says it covers `maxPages` **and** whole-archive budget stops; `util/bytes.ts` gets a trailing newline; `archive.ts` uses `budget.overLimit` instead of comparing numbers by hand; CSS timer comment documents that it covers header + body with no transient retry (docs updated instead of changing behavior).
- Tests: new `packages/core/test/archive-budget-reserve-r136.test.ts` (4 tests) + `packages/web/test/archive-total-bytes-r136.test.ts` (2 structure guards); `config.test.ts` extended to 4 tests (defaults, env override, invalid fallback). Full suite **1174 tests / 116 files**; `typecheck:all` green; `check-docs` 18/18. Chinese record: [docs/134](../134-第136轮评审修复-预算预占对齐与Web整站预算配置.md).

## 5. What changed in round 135

- `ArchiveSummary` gains optional `byteBudget?: ArchiveByteBudgetSummary` (`artifacts/types.ts` 288→290 lines); `summarizeArchive()` accepts optional `byteBudget` and copies it into `summary.archive.byteBudget` only when provided (`artifacts/summary.ts` 137→140 lines), leaving gate logic and unlimited/legacy summaries unchanged.
- Added exported `parseArchiveByteBudget(v)` in `artifacts/store.ts` (267→291 lines): requires finite `limit ≥ 1` and non-negative finite `usedBytes`/`skippedShots`/`skippedPages`/`skippedResources`; `readArchiveArtifact()` validates `archive.meta.json` `byteBudget` and passes valid budgets into the restored summary (missing/corrupt values are dropped without blocking recovery).
- Web workbench (`public/app.js` 788→808 lines): added `fmtBytes(n)` (B/KB/MB/GB with 1024 base and one decimal); `renderArchiveSummary` keeps existing cards and, only when `job.archive.byteBudget` exists, appends「归档预算」(used / limit, with「已超出」when `usedBytes > limit`) and「预算跳过」(skipped shots / pages / resources) cards; all text goes through `textContent`, still vanilla JS with no build.
- Parallel review fix (`capture/archive-resources.ts` 542→565 lines): `readResponseWithLimit` now calls `await res.body?.cancel()` before returning on an oversized `Content-Length`; `fetchAttempt` and external CSS `!res.ok` branches cancel their response bodies too; stream-read error paths cancel the reader as a fallback (cancel errors are ignored) so undici does not retain unconsumed response connections.
- Tests: new `packages/core/test/budget-summary-r135.test.ts` (4 tests: `summarizeArchive` pass-through/omission; `parseArchiveByteBudget` valid and invalid shapes; `readArchiveArtifact` restores valid budget into summary; corrupt budget dropped without breaking recovery) + `packages/web/test/budget-summary-r135.test.ts` (1 structure guard + `node --check`) + `packages/core/test/archive-response-cancel-r135.test.ts` (3 tests: Content-Length early return cancels body without calling `arrayBuffer`; 404 resource cancels body; external CSS 404 cancels body); `archive-stream-abort-r134.test.ts` first assertion updated to `bodyUsed === true` after cancel (still no content read); full suite **1174 tests / 116 files** (now after round 137); `typecheck:all` green; `check-docs` 18/18. Chinese record: [docs/133](../133-第135轮Web工作台展示归档预算摘要-byteBudget.md).

## 6. What changed in round 134

- Added exported `readResponseWithLimit(res, maxBytes?)` in `packages/core/src/capture/archive-resources.ts` (file 451→542 lines): an oversized `Content-Length` returns `{ ok:false, budgetExceeded:true, declaredBytes }` without touching the body; otherwise `res.body.getReader()` accumulates chunks and calls `reader.cancel()` immediately when exceeding `maxBytes`; exact fit is allowed; without a budget it reads fully; responses without a body fall back to `arrayBuffer()`.
- Resource queue: `fetchAttempt`/`fetchOne` accept `maxBytes?`; budget overflow maps to `{ skipped:true, error:"超过总字节预算" }` and is not retried; each worker passes `max(0, maxTotalBytes - totalBytes)` as the per-request cap; skipped results are recorded directly without writing. External CSS fetch computes remaining budget before fetching (≤0 skips with the existing warning, no request), uses `readResponseWithLimit` for the body, and keeps the timeout timer active through body reading.
- Timeout semantics: `fetchAttempt` and CSS catch only throw `abortError()` when the external `signal.aborted` is set; local timeout/stream AbortError is returned as a normal error (then classified by `util/asset-error.ts` and retried once if transient) instead of cancelling the whole job.
- Tests: new `packages/core/test/archive-stream-abort-r134.test.ts` (4 tests: `readResponseWithLimit` Content-Length precheck/chunk cancel/exact fit/unlimited; local serve 64KB resource skipped while 4-byte resource succeeds under a 4-byte budget; external CSS early stop + warning; no-length mock stream cancelled without retry and repeated AbortError recorded as `fail`); full suite **1174 tests / 116 files** (now after round 137); `typecheck:all` green; `check-docs` 18/18. Chinese record: [docs/132](../132-第134轮归档资源预算流式早停与Content-Length预判.md).

## 7. What changed in round 133

- Added whole-archive written-bytes budget `--max-archive-bytes <size>` (CLI, B/KB/MB/GB 1024-base, positive safe integer bytes), `ArchiveOptions.maxArchiveBytes` / `ArchiveRequest.maxArchiveBytes` (API), validated before job-directory creation and before CLI network preflight.
- New `packages/core/src/util/bytes.ts` (`createByteBudget`, 76 lines): `tryReserve` rejects overflow without mutating `used`, `reserveForced` preserves required entry bytes, `settle` converts reservations to actual bytes, `release` rolls back, `add`/`adjust` account for resources and CSS rewrite deltas.
- Budget covers `shots/ + content/ + site/` (page HTML + downloaded resources), excluding `archive.meta.json` and verify reports. Entry-page HTML/content are always written (`usedBytes` may exceed `limit` with a warning); extra screenshots are buffered and written only if `tryReserve` succeeds; subpage reservation failure stops BFS with consistent `crawl.remaining`/`skippedPages`; resources use `min(maxTotalBytes, floor(remaining))`; CSS rewrite byte deltas adjust the tracker; HTML/content reservations `settle` to actual on-disk bytes.
- `archive.meta.json` and `archive()` result gain optional `byteBudget` `{limit, usedBytes, skippedShots, skippedPages, skippedResources}`; skipped resource warnings and screenshot-skip warnings are emitted; when unlimited, behavior and metadata remain unchanged.
- Tests: new `packages/core/test/archive-byte-budget-r133.test.ts` (5 tests: budget tracker unit semantics; invalid API/CLI flags fast-fail without job directory; local serve tight-budget entry preservation + skipped shot/resource + `byteBudget`; multi-page budget stop `remaining=skippedPages=1`; exact `usedBytes` equals actual `shots/ + content/ + site/` bytes under sufficient budget); full suite **1174 tests / 116 files** (now after round 137); `typecheck:all` green; `check-docs` 18/18. Chinese record: [docs/131](../131-第133轮整站归档总字节预算-max-archive-bytes.md).

## 8. What changed in round 132

- Added exported `pageIdentityKey(u, keepQuery, ignoreParams)` in `util/query.ts` (default `origin+pathname`; with `keepQuery` appends `normalizeQuerySearch` result), exported from `@kage/core`.
- Extracted multi-page BFS queue/dedupe/filter/depth accounting into `packages/core/src/capture/page-frontier.ts` (`createPageFrontier`, 99 lines); `capture/archive.ts` shrank from 1054 to 1016 lines while preserving include/exclude, maxDepth, sitemap ordering and warning counters.
- `discoverSitemapUrls` now accepts `keepQuery` / `ignoreQueryParams` (validated and paired; `keepQuery: true` dedupes candidates via `pageIdentityKey`, keeping the first raw URL; default behavior still dedupes by raw href). `archive()` passes both options to sitemap discovery.
- Tests: new `packages/core/test/page-frontier-r132.test.ts` (5 tests: `pageIdentityKey` public export/normalization; `createPageFrontier` semantics; sitemap keepQuery dedupe vs default; pairing/wildcard validation errors; local serve sitemap-only query-variant archive integration with 3 pages and `sitemapSeeds=2`); full suite **1174 tests / 116 files** (now after round 137); `typecheck:all` green; `check-docs` 18/18. Chinese record: [docs/130](../130-第132轮页面身份键与多页队列抽离-sitemap查询去重.md).

## 9. What changed in round 131

- Removed the dead `NormalizeQueryOptions` interface from `util/query.ts` and its public export from `index.ts`; the four query helpers remain exported.
- `archive()` now creates `site/`, `shots/` and `shots/pages/` only after all option validation succeeds (invalid options leave no empty job directory), and throws `ignoreQueryParams 需要 keepQuery=true 才生效（未启用 keepQuery 时所有 query 均被忽略）` when `ignoreQueryParams` is non-empty without `keepQuery: true`.
- CLI `kage archive` parses/validates all local flags (viewport/pages/include/exclude/depth/ignore-query-params/max-bytes/verify-viewports) before the `preflight` network request; `--ignore-query-params` without `--keep-query` fails with `--ignore-query-params 需要与 --keep-query 一起使用`.
- Tests: new `packages/core/test/review-r131.test.ts` (2 tests: API guard + no job directory; CLI subprocess fast-fail cases); full suite was 1,121 tests in 105 files at that round (now 1150/113 after round 137); `typecheck:all` green; `check-docs` 18/18. Chinese record: [docs/129](../129-第131轮代码评审修复.md).

## 10. What changed in round 130

- Added `packages/core/src/util/query.ts`: `normalizeQuerySearch` (drop ignored params, sort by parameter name with stable order for duplicate keys), `canonicalUrlWithNormalizedQuery`, `normalizeQueryParamPatterns`, `isIgnoredQueryParam`; exported from `@kage/core`.
- Under `--keep-query` (`ArchiveOptions.keepQuery`), BFS dedupe keys, page aliases and anchor localization now use the normalized query; `--ignore-query-params <names>` / `ArchiveOptions.ignoreQueryParams` accepts exact names or trailing-`*` prefix patterns (`utm_*,spm`; max 50 patterns, each ≤100 chars); `archive.meta.json` records `crawl.ignoredQueryParams` when patterns are present. Unarchived query links still stay pointed at the origin.
- Fixed HTML attribute URL handling in `capture/rewrite.ts`: decode `&amp;`/`&#38;`/`&#x26;` before URL resolution and re-escape `&` when writing remote URLs back, so multi-parameter links and resources localize correctly.
- Tests: new `packages/core/test/query-normalize-r130.test.ts` (5 tests incl. local serve archive integration); the round-130 baseline had 1,119 tests in 104 files (now 1150/113 after round 137); `typecheck:all` green; `check-docs` 18/18. Chinese record: [docs/128](../128-第130轮查询参数规范化与忽略规则.md).

## 11. What changed in round 129 (documentation round)

- Added English guides for quick start, CLI reference, Web workbench/API, artifact contracts, verification gates, security, development, troubleshooting and this release summary.
- Updated `docs/en/README.md` into a full English hub with reading paths and Chinese↔English mapping.
- Corrected stale English architecture/usage/limitations details (Web config, compare panel/ignore rules, current file sizes, follow-up list).

## 12. Where to read more

- Full history and decision log: [CHANGELOG.md](../../CHANGELOG.md) (Chinese)
- Numbered Chinese records: [docs/README.md](../README.md)
- English hub: [docs/en/README.md](README.md)
- Architecture: [architecture.md](architecture.md) · Usage: [usage.md](usage.md) · Limitations: [limitations.md](limitations.md) · Real-site test: [real-site-test.md](real-site-test.md)
