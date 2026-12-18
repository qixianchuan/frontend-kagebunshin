# Architecture Overview: Module Map, Data Flow and Extension Rules

> **English** | [简体中文](../116-第117轮架构总览与模块地图.md)
> Applies to round 135 (after code commit `0a3f081`). This describes **what the code actually looks like now**, not early visions. For historical decisions and pitfalls see [CHANGELOG.md](../../CHANGELOG.md) and the Chinese records `docs/01–133`. Companion docs: [development.md](development.md) · [artifacts.md](artifacts.md) · [verification.md](verification.md) · [web-workbench.md](web-workbench.md).

## 1. Two routes in one line

| Route | Entry | Essence | Core artifacts |
|---|---|---|---|
| **Mirror shadow clone (default)** | CLI `kage archive <url>`; Web `mode=archive` | Save rendered outerHTML + localized resources + per-page visual verification | `site/`, `archive.meta.json`, `shots/`, `mirror/` |
| Editable rebuild | CLI `kage all <url>` / `kage build`; Web `mode=rebuild` | Capture geometry/style IR → transpile static HTML/CSS → pixel+structure score + content integrity gate | `capture.json`, `out/`, `shots/` |

The default route is the mirror clone. The guaranteed goal is that **public page styles and content can be landed locally**; login, payment, search and similar dynamic interactions are not promised.

## 2. Module map

### Core (`packages/core/src`, public entry `index.ts` → `@kage/core`)

| Module | File (approx. lines) | Responsibility |
|---|---|---|
| Public API | `index.ts` (79) | Stable exports only: pipelines `runCapture/runBuild/runArchive`, `archive`, `verifyMirror`, `diffArchives`, `htmlChangePreview`, `verifyJob`, `summarizeArchive`, artifacts store/types (`ArchiveMetaFile`, `MirrorVerifyReport`, `ArchiveSummary`, `ArchiveDiffReport` and related types), `preflight`, `detectChallenge`, `discoverSitemapUrls`, URL/path/mime utilities, abort helpers, and query utilities (`normalizeQuerySearch`, `canonicalUrlWithNormalizedQuery`, `normalizeQueryParamPatterns`, `isIgnoredQueryParam`, plus round-132 `pageIdentityKey`); round 131 removed the unused `NormalizeQueryOptions` type export |
| Query utilities | `util/query.ts` (83; round 130) | Pure functions: `normalizeQueryParamPatterns` (trim/dedupe, ≤100 chars each, ≤50 patterns, exact name or trailing-`*` prefix wildcard only, no inner/lone `*`), `isIgnoredQueryParam`, `normalizeQuerySearch` (drop ignored params, sort by parameter name with stable order for duplicate keys, re-serialize), `canonicalUrlWithNormalizedQuery` (strip hash + normalize query; invalid URL → null), and round-132 `pageIdentityKey` (default `origin+pathname`; with `keepQuery` appends normalized query, shared by multi-page BFS and sitemap discovery); round 131 removed the unused `NormalizeQueryOptions` interface |
| Byte budget utility | `util/bytes.ts` (76; round 133) | `createByteBudget(limit?)`: `tryReserve` rejects overflow without changing `used`, `reserveForced` keeps required entry bytes (can set `overLimit`), `settle` converts an estimated reservation to actual written bytes, `release` drops unused reservation, `add`/`adjust` account for resources and CSS rewrite delta; validates positive finite limit and non-negative finite byte counts |
| Preflight / challenge | `capture/preflight.ts` (346) | Single-GET preflight before browser: URL/status/empty-shell/canvas-only checks and round-121 challenge detection (`detectChallenge` / `CHALLENGE_MARKERS`, `blockedBy="challenge"`, never bypassed) |
| Archive orchestration | `capture/archive.ts` (1134) | Browser lifecycle, per-page `capturePage` (wait/scroll/settle, Shadow-DOM-aware serialization, reference/content collection, main + extra viewport screenshots), same-origin multi-page BFS (round 121 include/exclude/maxDepth/sitemap; round 122 `keepQuery` query dedupe/aliases; round 130 `ignoreQueryParams` + normalized query dedupe keys/aliases and `crawl.ignoredQueryParams`; round 131 validates all options before creating `site/`/`shots/` directories and rejects non-empty `ignoreQueryParams` without `keepQuery: true`; round 132 delegates queue/dedupe/filter/depth accounting to `page-frontier.ts` and passes `keepQuery`/`ignoreQueryParams` to sitemap discovery; round 133 `maxArchiveBytes`: reserves page outer+content bytes first — entry forced, subpage overflow stops BFS — captures screenshots to Buffer and writes only when budget allows, caps resources by `min(maxTotalBytes, remaining)`, adjusts after CSS rewrite, settles actual HTML/content bytes, writes `byteBudget`), chunk warm-up, resource download/rewrite trigger (round 124 forwards `maxTotalBytes`; round 130 `rewrite.ts` decodes `&amp;` in HTML attributes and re-escapes on write-back), write `site/`/`content/`/`archive.meta.json` |
| Resource graph | `capture/archive-resources.ts` (565) | External CSS fetch, `@import`/JS `import()` closure, concurrent queue, SSRF checks, transient retry, script freeze/asset limit/round-124 total byte budget (`maxTotalBytes`, reserve-before-write + rollback, `totalBytes` output), round-134 budget streaming early-stop (`readResponseWithLimit`: `Content-Length` over remaining quota returns budgetExceeded without touching body; chunked reads cancel the stream immediately on overflow; resource queue and external CSS pass per-request remaining caps; over-budget skips are not retried; local timeout AbortError is returned as a normal retryable error rather than thrown as task cancellation; CSS timer now covers body reading), round-135 review fix (`body.cancel()` before Content-Length early return and on non-2xx resource/CSS responses, reader cancel on stream errors — avoids undici unconsumed-body connection retention), write-failure tolerance, empty-beacon detection |
| Page snapshot primitives | `capture/page-snapshot.ts` (65) | `injectFreezeStyle` / `waitForImagesDecoded` / `waitForPaintFrames` / `freezePageForScreenshot`, shared by archive screenshot, mirror verification and rebuild verification |
| Content snapshot | `capture/page-content.ts` (70) | Round 120: visible text (including open Shadow DOM) + DOM stats extraction, shared by archive (`content/page-N.json`) and mirror verification |
| Shadow DOM serialization | `capture/shadow-dom.ts` (92) | Round 120: clones DOM and emits `<template shadowrootmode="open">` for open `shadowRoot`, injects `adoptedStyleSheets` CSS into template `<style>` / cloned `<head>` |
| Page frontier | `capture/page-frontier.ts` (99; round 132) | `createPageFrontier`: seeds `initialUrls` as seen; `consider(raw, depth)` returns `queued` / `duplicate` / `filtered` / `too-deep` / `invalid` / `cross-origin`; uses `pageIdentityKey` (seen recorded before filter/depth to preserve counter semantics); FIFO queue with `size`, `filterSkipped`, `depthSkipped` |
| Sitemap discovery | `capture/sitemap.ts` (205) | Round 121: parses same-origin `robots.txt` / `sitemap.xml` (one sitemapindex level, HTML-page filtering), feeds multi-page BFS candidates; round 132 adds `keepQuery` / `ignoreQueryParams` (pattern/pairing validation, `pageIdentityKey`-based dedupe during discovery keeping first raw URL; default still dedupes by raw href) |
| Artifact contract | `artifacts/types.ts` (290)<br>`artifacts/store.ts` (291)<br>`artifacts/summary.ts` (140) | Single source for `ArchiveMetaFile` / `MirrorVerifyReport` / `ArchiveSummary` / round-133 `ArchiveByteBudgetSummary`; meta/mirror read/write, untrusted JSON normalization (incl. content/remoteDeps/extraViewports/crawl.keepQuery/crawl.ignoredQueryParams/byteBudget), completed-job recovery validation (realpath boundary check); `summarizeArchive` gate aggregation and round-135 optional `byteBudget` pass-through (`ArchiveSummary.byteBudget` only when set; gate logic unchanged); `parseArchiveByteBudget` validates restored meta budgets (bad/missing field dropped without blocking recovery) |
| Mirror verification | `verify/mirror-verify.ts` (664) | Serves `site/` over local HTTP, per-page/per-viewport pixelmatch against original screenshots, broken images (including shadow roots)/fonts/local failed request diagnostics, text content similarity gate and remoteDeps audit; outputs `mirror/` renders/diffs and `mirror-report.json` |
| Archive diff | `verify/archive-diff.ts` (456) | Rounds 122/123/125: `diffArchives(dirA, dirB, options?)` reads two completed archives only — page added/removed/changed (finalUrl key, title, text Dice, HTML SHA1 + first-change preview `htmlChange`, per-page main-viewport `visual` and per-width `extraShots` `extraVisuals`), asset added/removed/status and successful-file hash changes (with `ignoreAssetPatterns`), entry visual — returns `ArchiveDiffReport` (`kage compare --json` / `--ignore-asset` + public `diffArchives`/`htmlChangePreview` export) |
| Rebuild verification | `verify/verify.ts` (621) | Renders rebuilt output, region scoring, structure/content integrity gates, unrecoverable-region exclusion |
| Capture / transpile / scoring / templates | `capture/`, `codegen/`, `distill/`, `verify/`, `ir/` | Rebuild-route DOM/geometry capture, pruning, layout inference, flow inline text, tokens, SVG primitives, scoring, templates and readable class names |
| Pipeline & CLI | `pipeline/index.ts` (237), `cli.ts` (1033) | `runCapture/runBuild/runArchive/runAll` (`ArchiveRequest.maxArchiveBytes` pass-through in round 133); `kage` commands (`capture/archive/compare/serve/build/all/diff/health/plan`, etc.; round 122 adds `compare` and `archive --keep-query`; round 130 adds `archive --ignore-query-params` validation/pass-through; round 131 validates all local archive flags before the network preflight, and requires `--keep-query` together with `--ignore-query-params`; round 133 adds `archive --max-archive-bytes` and prints the `byteBudget` summary) |

### Web workbench (`packages/web/src`, consumes core only via `@kage/core`)

| Module | File (approx. lines) | Responsibility |
|---|---|---|
| Startup & state host | `server.ts` (446) | Reads config from `parseWebConfig()` (`config.ts`), in-memory job table + eviction, SSE subscriber map, disk restore `restoreCompletedJobsFromDisk`, dependency wiring, `createWebServer/listenWebServer` |
| Config | `config.ts` (79) | Round 127: pure env config parsing — `WebConfig`, `WEB_CONFIG_DEFAULTS`, `envInt`, `parseWebConfig(env)`, `runnerConfigFor(cfg)`; validates port 0–65535, trims host, resolves jobsRoot, loopback only when `"1"`, archive page limit 1–50, asset limit 1–5000, byte budget 0–MAX_SAFE_INTEGER, concurrency 1–8; blank/non-integer/out-of-range falls back to defaults |
| Routes | `http-routes.ts` (259) | Eight routes: `POST/GET /api/jobs` (list includes `queue` stats), `GET /api/jobs/:id`, `POST /api/jobs/:id/cancel`, SSE `/events`, `/files/:id/*`, `/api/jobs/:id/download` (archive/rebuild zip), round-126/127 `GET /api/compare?a=&b=[&ignore=...]` (400 missing params / 404 unknown job / 409 missing archive / 422 compare error; repeatable `ignore` max 20 rules, each ≤500 chars, invalid regex 400; calls core `diffArchives({ignoreAssetPatterns})`), static frontend with restrained SPA fallback; dependencies injected via `HttpRouteDeps` |
| Frontend | `public/` (index.html 317 / app.js 808 / compare.js 198 / style.css 1448) | Vanilla 5-screen workbench: submit, capture report, rebuild/compare, score/download, failure two exits; SSE-driven state; round-126 home-screen "Compare two mirrors" panel (`#compare`, S4 archive jobs only, shown with ≥2, old/new selects + round-127 optional ignore input `#compare-ignore` persisted in localStorage → `GET /api/compare`, summary/metrics/pages/extra viewports/HTML `<details>`/asset list rendered via `textContent`); round 128 splits that panel into `public/compare.js` (`window.KageCompare={render,init}`, loaded before app.js; app.js only calls `if (window.KageCompare) window.KageCompare.render(d.jobs || [])`); round 135 adds `fmtBytes` (B/KB/MB/GB one decimal) and conditionally appends archive budget cards in `renderArchiveSummary` when `job.archive.byteBudget` exists (「归档预算」used/limit with over-budget marker and「预算跳过」shots/pages/resources), still via `textContent` |
| HTTP I/O | `http-io.ts` (91) | `sendJson`, `readBody` (1 MB limit + `HttpError(413)`), `safeResolve` (strictly inside jobDir), `decodePathComponent`, `serveFile` |
| Job queue | `job-queue.ts` (107) | Round 121: concurrency cap, FIFO waiting, queue-position callbacks, cancel queued jobs, `stats()`; releases slot even when start rejects |
| Job runner | `job-runner.ts` (285) | `JobRunnerConfig` (incl. optional `archiveMaxTotalBytes`), `Job/RunnableJob`, `runPipeline(job, cfg, emit)` (preflight → archive/capture → verifyMirror/verifyJob → S1–S4/FAILED), cooperative cancellation (`abort`/`signal`/`failure.code=CANCELLED`, round 121), `artifactRel`, `readFidelity` |
| Job state machine | `job-state.ts` (228) | S0–S4/FAILED transition whitelist, `createJob`, `failureFor` two exits, step record types; reuses `ArchiveSummary/IntegrityGate` from `@kage/core` |

Dependency direction is fixed: **Web → `@kage/core` public entry**. `packages/web/src/*.ts` must not contain `../../core/src/*` deep imports (guarded by `core-public-api.test.ts`); core never imports Web.

## 3. Mirror pipeline data flow

```
User URL
  │ checkCaptureUrl (bare domains get https://; reject file/js/ftp/ws etc.)
  ▼
preflight (one GET: challenge detection + 4xx/cross-domain/empty shell/canvas-only checks before browser; CLI archive blocks challenges early, other pages continue)
  ▼
launchBrowser → newContext(1440×900 or chosen viewport)
  ▼
archive.ts: capturePage × N (N = 1 or --pages, ≤50; same-origin `<a href>` BFS via round-132 `page-frontier.ts` + optional robots/sitemap candidates with the same `pageIdentityKey`, --include/--exclude pathname filters, --depth, round-122 --keep-query query keys; round-130 sorts query params by name and drops --ignore-query-params patterns)
  ├─ goto(domcontentloaded) → networkidle (best effort) → document.fonts.ready
  ├─ autoScrollFully (trigger lazy load) → waitForSettle (state-based stability)
  ├─ outerHTML (with doctype) → collectResources (attrs/lazy-load/style/SVG)
  │   + Performance resource fallback + network listener (skip xhr/fetch/beacon & 2xx empty beacons)
  ├─ collectSameOriginLinks → multi-page BFS (round-132 `page-frontier.ts`; default origin+pathname dedupe, or origin+pathname+normalizedQuery with --keep-query; round 130 sorts query params by name and drops ignoreQueryParams; sitemap candidates share the same `pageIdentityKey`; unarchived query pages do not alias)
  ├─ content snapshot (visible text incl. open shadow roots + DOM stats) → content/page-N.json
  ├─ freezePageForScreenshot (NO_ANIM_CSS → image decode → 2× rAF) → original screenshot shots/ (+ extra viewport screenshots)
  ▼
downloadArchiveResources
  ├─ external CSS fetched first (failure/empty response recorded; never write 0-byte file)
  ├─ dedupe queue + worker concurrency 5 + retry once + safe writes writeAssetSafely
  ├─ CSS @import/url() and JS import() recursively enqueued (scripts skipped when keepScripts=false)
  └─ over assetLimit marked skipped; round-124 maxTotalBytes caps written CSS+resources (reserve-before-write, rollback on write failure); round-133 maxArchiveBytes caps shots + content + page HTML + resources (entry HTML/content forced; screenshots buffered before write; subpage overflow stops BFS); round-134 `readResponseWithLimit` stops reading a response body once the remaining budget is exceeded (Content-Length precheck or chunked cancel); localRelFor mirrors origin paths (_ext/<host>/ for cross-origin) and dedupes collisions
  ▼
rewrite: rewriteHtmlRefs (src/href/srcset/style etc.) → rewriteAnchorHrefs (archived pages relative; unarchived same-origin back to origin)
         → rewriteCssText (CSS url() relative)
  ▼
write site/<htmlRel>, archive.meta.json (ArchiveMetaFile contract)
  ▼
verifyMirror: serve site/ via local HTTP → frozen snapshot → per-page main + extra-viewport screenshots → pixelmatch vs original
  → diagnostics for broken images (incl. shadow roots)/fonts/local requests → mirror content snapshot text similarity (default 95)
  → remoteDeps check (old jobs fall back to rewrite.htmlKeptRemote) → mirror report
  ▼
summarizeArchive: resource failures/skips + per-page visual failures → gate.pass/failures + ArchiveSummary
  ▼
CLI output / Web job S4 (“pass” or “completed, but integrity failed”)
```

Contract ownership: `archive.meta.json` (writer `archive.ts` → `artifacts/store.ts`; readers `verifyMirror`, `readArchiveArtifact`), `mirror/mirror-report.json` (writer `mirror-verify.ts` → `writeMirrorReport`; readers `summarizeArchive`, `readArchiveArtifact`). When adding artifact fields, change `artifacts/types.ts` + `store.ts` only; never re-implement parsing/defaults in Web.

## 4. Web request flow

```
HTTP request
  ▼ server.ts createWebServer → handleRequest(req, res, HTTP_ROUTE_DEPS)
http-routes.ts
  ├─ POST /api/jobs → validate/checkCaptureUrl → create Job in memory → emit(S0) → enqueue via JobQueue (startPipeline)
  ├─ GET /api/jobs[/:id] → snapshot (strips events/running/jobDir/recovered); list includes queue stats
  ├─ POST /api/jobs/:id/cancel → queued: immediate FAILED/CANCELLED; running: cancelRequested + abort; terminal: 409
  ├─ GET /api/jobs/:id/events → SSE headers + Last-Event-ID replay (no duplicate latest) → subscribers; close 1s after terminal
  ├─ GET /files/:id/* → resolveJobDir → decodePathComponent → safeResolve → serveFile
  ├─ GET /api/jobs/:id/download → archive: zipDir(site/, entryHtml) / rebuild: zipDir(out/)
  ├─ GET /api/compare?a=&b=[&ignore=...] → validate ids/params → core diffArchives({ignoreAssetPatterns}) → report (400/404/409/422)
  └─ GET static → public/; SPA fallback only for non-asset, non-API paths
  ▼
job-runner.ts runPipeline(job, RUNNER_CONFIG, emit)
  ├─ archive branch: runArchive → verifyMirror → summarizeArchive → push S4 (artifacts/gate/archive)
  └─ rebuild branch: runCapture → runBuild → verifyJob → push S4 (artifacts/score/gate)
  ▼
server.ts emit → snapshot → SSE push + events buffer (≤500); job table LRU ≤100 (terminal jobs only)
```

Restart recovery: `restoreCompletedJobsFromDisk(root)` registers only evidence-complete jobs (rebuild: capture+manifest+report+render/diff/source screenshot; archive: `readArchiveArtifact` validates meta/entry HTML/path boundary and restores summary from mirror report). Interrupted/partial jobs are never guessed or auto-rerun.

## 5. Test and guard map

- **Unit tests**: `npm test` (1143 tests / 111 files). Structure guards include:
  - `core-public-api.test.ts`: `@kage/core` exports same references; Web forbids deep core imports; core never references Web;
  - `mirror-summary.test.ts` / `archive-artifact-contract.test.ts`: gate/recovery contracts and Web no longer hand-writes parsing;
  - `archive-resources.test.ts` / `page-snapshot.test.ts`: resource graph boundaries, round-124 `maxTotalBytes` budget (CSS/queue/unwritten-file checks), freeze order/frame count and structure guards; `archive-stream-abort-r134.test.ts` (round 134) covers `readResponseWithLimit` (Content-Length precheck without reading body, chunked cancel on overflow, exact-budget pass, unlimited), local-serve oversized resource skip + small resource success, external CSS early stop, and no-length stream cancel/no-retry plus timeout AbortError recorded as normal failure; `budget-summary-r135.test.ts` (round 135, 4 core tests + 1 web guard) covers `summarizeArchive` byteBudget pass-through/omission, `parseArchiveByteBudget` valid/corrupt shapes, `readArchiveArtifact` restored budget retention/drop, and `app.js` budget-card structure guard + `node --check`; `archive-response-cancel-r135.test.ts` (round 135, 3 tests) covers Content-Length early return cancelling body without calling `arrayBuffer`, 404 resource response cancel, and external CSS 404 response cancel;
  - `content-similarity.test.ts` / `mirror-r120.test.ts`: Round 120 content similarity pure functions and integration guards for content gate, multi-viewport, offline dependencies and Shadow DOM;
  - `keep-query-r122.test.ts` / `archive-diff-r122.test.ts`: Round 122 `--keep-query` multi-page policy (default dedupe vs exact query) and `diffArchives` archive comparison (self/redesign/cross-site/error) guards; round 123 extends the diff suite to per-page visual change and asset ignore patterns/invalid regex; round 125 extends to per-width `extraShots` visuals and `htmlChange` preview (8 tests); `query-normalize-r130.test.ts` (round 130) covers query normalization/ignore pattern validation, anchor + HTML resource `&amp;` entity decoding rewrite unit tests, and a local `serve` archive integration regression (equivalent queries archive one page and localize to the same file, different values stay separate, unarchived stays pointed at origin, `crawl.ignoredQueryParams` recorded); `review-r131.test.ts` (round 131) verifies `archive()` rejects non-empty `ignoreQueryParams` without `keepQuery` and leaves no job directory, and spawns the CLI against an unreachable URL to prove missing `keepQuery`, lone `*` and missing value errors fail fast before preflight; `page-frontier-r132.test.ts` (round 132) covers `pageIdentityKey` public export/normalization, `createPageFrontier` dedupe/filter/depth/queue accounting, `discoverSitemapUrls` query-aware dedupe + pairing validation, and a local serve sitemap-only query-variant archive integration (3 pages, `sitemapSeeds=2`, `remaining=0`); `archive-byte-budget-r133.test.ts` (round 133) covers `createByteBudget` unit semantics, invalid `maxArchiveBytes` (no job directory) + CLI fast-fail/help, tiny-budget entry-page preservation with skipped shots/resources and `byteBudget`, multi-page budget stop (`crawl.remaining = skippedPages = 1`), and exact `usedBytes` equality against `shots/ + content/ + site/` file sizes under a generous budget;
  - `http-routes.test.ts` / `http-io.test.ts` / `job-runner.test.ts` / `config.test.ts` / `frontend-compare-split.test.ts`: route validation, path boundary, runner state transitions; round-126/127 `GET /api/compare` (400 missing / 404 unknown / 409 missing archive / 200 diff report; `ignore` pass-through, invalid regex 400, >500 chars 400); round-127 `config.test.ts` defaults/overrides/fallbacks; round-128 split guard (script order, app.js no inlined compare panel) + `node:vm` fake DOM/localStorage runtime test of `compare.js` (idempotent init, ignore restore, S4-only filtering, old→new defaults).
- **Browser integration**: `mirror-r107.test.ts` (resource completion + original/local visual check), `archive-multipage.test.ts` (multi-page BFS), `pipeline-e2e.test.ts` (Web main chain); `npm run e2e` runs six-site regression.
- **Documentation gates**: `npm run check-docs` has 18 checks (docs index 1:1, stale-value patterns, README directory source coverage, unit counts, CHANGELOG continuity, latest doc registration, document count declarations, handover reading path numbering, no duplicate paragraphs/bloat, plus round-119 English link validity, Chinese/English language switcher links, and no orphan `docs/en` files).

## 6. Extension rules

| What you want to change | Where to change | What not to do |
|---|---|---|
| Change archive resource policy (lazy attrs, CSS/JS dependency parsing, retry, limit, empty responses, byte budget) | `capture/archive-resources.ts` + unit tests | Do not inline queues back into `archive.ts`; reserve byte budget synchronously before `await writeAssetSafely` and roll back on write failure; read response bodies through `readResponseWithLimit` against the remaining budget (Content-Length precheck + chunked cancel); over-budget skips must not be retried or written; only external `signal.aborted` throws cancellation, while local timeout/stream AbortError stays a normal retryable failure (round 134) |
| Change whole-archive byte budget (`maxArchiveBytes` / `--max-archive-bytes`) | `util/bytes.ts` (`createByteBudget`) + `capture/archive.ts` priority chain + `ArchiveByteBudgetSummary` + `archive-byte-budget-r133.test.ts` | Entry page HTML/content must always be written even if `usedBytes > limit` (warn); subpage reservation failure stops BFS and sets `crawl.remaining`/`skippedPages` consistently; screenshots must be buffered and budget-checked before `writeFile`; resources use `min(maxTotalBytes, floor(remaining))`; CSS rewrite delta must adjust the budget; update `usedBytes` only by actual written bytes (settle) so it equals on-disk controlled files; when exposing `byteBudget` to Web, keep `ArchiveSummary.byteBudget?` optional, validate meta on restore via `parseArchiveByteBudget` (drop invalid/old values without blocking recovery), and render conditionally via `textContent` |
| Change multi-page discovery/filtering/depth/query | `capture/sitemap.ts` + `capture/page-frontier.ts` (round 132 queue/filter/depth accounting) + `util/query.ts` (round 130 normalization/ignore patterns + round 132 `pageIdentityKey`) + `archive.ts` BFS wiring and `registerPageAliases` + `rewrite.ts` `rewriteAnchorHrefs`/`rewriteHtmlRefs` + `ArchiveCrawlSummary` | Do not move filtering into CLI/Web; include/exclude match pathname only; in `keepQuery` mode never fall back to no-query aliases (unarchived query pages would mislink); page identity must use `pageIdentityKey` (do not hand-roll origin+pathname+query); sitemap without `keepQuery` keeps raw-href dedupe; ignore patterns allow exact names or trailing `*` only and require `keepQuery` (round 131 guard); decode `&amp;` before URL parsing in HTML attributes and re-escape on write-back; validate options before creating job directories and CLI flags before preflight (round 131) |
| Change archive comparison/monitoring | `verify/archive-diff.ts` + CLI `compare` (`--json`/`--ignore-asset`) + `core/src/index.ts` export | Do not launch a browser or network in comparison; keep `null` when old archives lack content snapshots (never fake 100%); main/extra visual only when both sides have the same viewport shot; `htmlChange` is only the first difference window (not a full diff); ignore patterns apply to asset URL comparison only |
| Pre-screenshot freeze/wait sequence | `capture/page-snapshot.ts` (three callers: archive / mirror-verify / verify) | Do not write per-file addStyleTag/decode/rAF copies |
| Add/remove fields in `archive.meta.json` / `mirror-report.json` | `artifacts/types.ts` + `artifacts/store.ts` + writer call site | Do not hand-write parsing/defaults in `web/server.ts` |
| Add HTTP routes / change headers | `web/http-routes.ts` + `web/http-io.ts` if new primitives | Do not bypass `safeResolve`/`readBody` limits; routes must not own global state; compare route reuses core `diffArchives` and passes validated `ignoreAssetPatterns` (max 20, each ≤500 chars) |
| Change Web env/config | `web/config.ts` (round 127) + `web/server.ts` | Do not scatter `process.env` reads in server/routes; keep `parseWebConfig` pure and defaults/fallbacks covered by `config.test.ts` |
| Change Web job state transitions/failure exits | `web/job-runner.ts` + `web/job-state.ts` | Do not rewrite runPipeline in `server.ts` |
| Change Web startup/restore/SSE subscriptions | `web/server.ts` | Do not access un-injected state from `http-routes.ts` |
| Add stable core APIs | Export in `core/src/index.ts` + `core-public-api.test.ts` | Do not deep-import `../../core/src/*` from Web |
| Add documents | Next numbered `docs/NN-*.md`; register in README and docs/README indexes; log in CHANGELOG + table row; run `npm run check-docs` | Do not miss index/count/decision tables (check-docs will fail) |

## 7. Known architecture follow-ups (not done, by payoff order)

1. **Sitemap depth / query strategy / byte budget**: round 121 supports same-origin robots/sitemap one index level + include/exclude/maxDepth; round 122 adds `--keep-query` query page distinction; round 124 adds archive resource total byte budget `--max-bytes` (sitemap has per-fetch 2MB/5s limits but no whole-site byte budget); round 130 adds name-sorted query normalization and `--ignore-query-params` exact/trailing-`*` patterns; round 131 completes focused code-review fixes (dead type removal, option validation before mkdir/preflight, `ignoreQueryParams` requires `keepQuery`); round 132 extracts the multi-page frontier into `page-frontier.ts` (`archive.ts` 1054→1016 lines), exports `pageIdentityKey`, and wire sitemap discovery to the same query-aware dedupe key; round 133 adds whole-archive total byte budget `maxArchiveBytes` / `--max-archive-bytes` (`util/bytes.ts` tracker, entry-page priority, Buffer screenshot budget, resource remaining quota, `byteBudget` summary; `archive.ts` 1016→1134 lines); round 134 adds resource budget streaming early-stop (`readResponseWithLimit`, Content-Length precheck + chunked cancel, resource queue/external CSS integration, timeout AbortError semantics; `archive-resources.ts` 451→565 lines including round-135 unconsumed-body cancel fix); still missing: parameter value-level allow/deny rules and per-type resource quotas.
2. **Archive change monitoring follow-ups**: rounds 122/123/125/126/127 `kage compare` cover page/text/asset/main+extra viewport visual diff, HTML first-change preview, `--ignore-asset` ignore patterns, Web `GET /api/compare` with optional `ignore` params and the home-screen compare panel; round 128 split the panel into `public/compare.js`; still missing: full HTML line/node diff, server-persisted ignore config, and splitting the remaining `app.js` by screen.
3. **Cancellation refinement**: cooperative cancellation checks `signal` at preflight/archive/verify checkpoints; a single in-flight `page.goto`/screenshot/rebuild capture call is not interrupted instantly, and rebuild capture has no signal yet.
4. **Unify archive screenshot and mirror verification settle parameters**: archive entry/subpage vs. mirror verification still differ (`settleMs` vs. 400/12000 ms); decide after real multi-page measurements rather than guessing.
5. **Configuration beyond environment variables (optional)**: round 127 centralized env parsing into `web/config.ts`; still no `.env` / config file / CLI overrides — changing settings requires restarting the server.
6. **Web frontend split is partial**: round 128 moved the compare panel into `public/compare.js` (`window.KageCompare={render,init}`, loaded before `app.js`); round 135 adds archive budget cards to the result screen (`app.js` 788→808 lines); `public/app.js` still hosts the five-screen state machine, SSE client, review/score/download logic and can be split further by screen while keeping zero-build static hosting.
7. **Historical planning docs drift**: `docs/01–06` are early vision/selection docs (e.g., Fastify+React was never implemented; actual stack is bare `node:http` + vanilla JS); treat this overview, `docs/22` and the maintained `docs/en/` set as current truth.

## 8. Recommended reading order

- New user: [quickstart.md](quickstart.md) → [usage.md](usage.md) → [limitations.md](limitations.md) → [troubleshooting.md](troubleshooting.md) → [docs/114 real-site test (Chinese)](../114-第116轮真实站点落地实测与百度修复.md)
- Operator: [cli-reference.md](cli-reference.md) → [verification.md](verification.md) → [artifacts.md](artifacts.md) → [web-workbench.md](web-workbench.md)
- Maintainer: this document → [development.md](development.md) → Chinese architecture rounds `docs/107–113` → relevant module tests and `docs/22`
- History: [release-history.md](release-history.md) · [CHANGELOG.md](../../CHANGELOG.md) (commit ↔ doc round ↔ decision changes) + Chinese records `docs/01–133`