# Development Guide: Layout, Tests and Contribution Rules

> **English** | [简体中文](../README.md)
> This page is for maintainers. It reflects the repository after the mirror integrity review (2026-12-26): 1288 unit tests in 125 files, 18 documentation checks, and 141 numbered Chinese records plus the maintained English docs under `docs/en/`.

## 1. Repository layout

```
packages/core/src/
  capture/                    archive orchestration, page frontier, resource graph, page snapshot/content, Shadow DOM, sitemap, preflight, serve, rewrite
  artifacts/                  archive.meta.json & mirror-report contract types, store/normalization, summary/gate aggregation
  verify/                     mirror-verify (local HTTP verification), archive-diff (compare), rebuild verify/gap/page checks
  codegen/ distill/ ir/       rebuild route: transpile, token extraction, geometry/style IR
  pipeline/                   shared orchestration (runCapture/runBuild/runArchive/runAll)
  util/                       args, url/urlguard, cssurl, content similarity, abort, alerts, pathsafe, settle, scroll, bytes (round-133 byte budget), resource-type (round-141 resource types & per-type quotas) …
  cli.ts                      CLI entry (capture/archive/compare/serve/diff/health/build/all/…)
  index.ts                    public `@kage/core` entry — Web imports only from here
packages/web/
  src/server.ts               startup, in-memory job table, SSE subscribers, disk restore, dependency wiring
  src/config.ts               pure env parsing (parseWebConfig/envInt/runnerConfigFor)
  src/http-routes.ts          eight HTTP routes (jobs/SSE/files/download/compare/static)
  src/http-io.ts              sendJson/readBody/safeResolve/decodePathComponent/serveFile
  src/job-queue.ts            FIFO queue with concurrency cap and cancellation
  src/job-runner.ts           runPipeline, Job state shapes, cooperative cancellation
  src/job-state.ts            S0–S4/FAILED state machine and failure exits
  public/                     index.html / app.js / result.js / compare.js / style.css (vanilla JS, no build; round 140 split result screen into result.js)
scripts/                      check-docs.mjs, e2e.ts, fidelity.ts and maintenance scripts
docs/                         numbered Chinese engineering records 01–141 + index
docs/en/                      maintained English documentation (this set)
```

Dependency rule: **Web → `@kage/core` public entry only**; `packages/web/src/*.ts` must not deep-import `../../core/src/*`, and core never imports Web (guarded by `core-public-api.test.ts`). Artifact parsing defaults live only in `core/src/artifacts/`.

## 2. Common scripts

| Script | Purpose |
|---|---|
| `npm run kage -- <command>` | Run the CLI via `tsx packages/core/src/cli.ts` |
| `npm run web` | Start the local Web workbench (`tsx packages/web/src/server.ts`) |
| `npm run typecheck` / `npm run typecheck:web` / `npm run typecheck:all` | Strict TypeScript for core, Web, or both |
| `npm test` | Full Vitest suite (**1288 tests / 125 files**) |
| `npm run e2e` | Six-site end-to-end regression (desktop 1440 + mobile 375) |
| `npm run fidelity` | Rebuild content-fidelity audit |
| `npm run check-docs` | 18 documentation consistency checks (runs the full test suite inside) |
| `npm run check` | `typecheck:all` + `test` + `check-docs` |
| `npm run verify-offline` / `npm run check-output` | Offline preview / output sanity checks |

Browser-dependent tests need a locally installed Chrome/Edge (or Playwright Chromium); pure unit tests use temp directories and fakes.

## 3. Test map and structure guards

Key test groups (see `docs/en/architecture.md` §5 for the current list):

- **Core contracts and safety**: `core-public-api.test.ts`, `mirror-summary.test.ts`, `archive-artifact-contract.test.ts`, `archive-resources.test.ts` (retry/limits/byte budget), `archive-stream-abort-r134.test.ts` (round 134: `readResponseWithLimit` Content-Length precheck/chunked cancel/exact fit/unlimited; local serve oversized resource skip + small resource success; external CSS early stop; no-length stream cancel without retry and timeout AbortError recorded as normal fail), `archive-type-quota-r141.test.ts` (round 141, 17 tests: `classifyResourceType` extension-first/kind-fallback; `normalizeMaxAssetsByType`; worker & external-CSS per-type quotas; `summarizeArchive` type-quota failure text; library/CLI validation; local-serve browser integration), `job-type-quota-r142.test.ts` (round 142, 31 tests: 21 `POST /api/jobs` `maxAssetsByType` validation/echo cases, 4 `resolveArchiveTypeQuotas` cases, 4 frontend structure guards, 2 `result.js` fake-DOM「类型配额」echo cases), `capture-abort-r143.test.ts` (round 143, 12 core tests: 5 `downloadAssets` cancellation cases — already-aborted signal fetches nothing, abort while waiting for response headers rejects <3s with a single request and no file, abort while reading the body, a local per-fetch timeout still retries once and returns `status=fail`, no signal downloads normally; 3 `capture`/`runCapture` cases — already-aborted call creates no directory, `runCapture` forwards the signal, real-Chrome end-to-end where a hung asset request is aborted and `capture()` rejects with `AbortError` in <8s without `capture.json`; 4 structure guards — capture.ts 23 checks with the first before `mkdir`, assets.ts `AbortSignal.any` and two `throw abortError()`, pipeline conditional spread, job-runner rebuild branch passes `signal`), `budget-summary-r135.test.ts` (round 135: core `summarizeArchive` byteBudget pass-through/omission, `parseArchiveByteBudget` valid/corrupt shapes, `readArchiveArtifact` restored budget retention/drop; web guard for the result-screen budget cards in `result.js` + `node --check`), `archive-response-cancel-r135.test.ts` (round 135: Content-Length precheck cancels body and never calls `arrayBuffer`; 404 resource and CSS responses cancel their bodies), `archive-budget-reserve-r136.test.ts` (round 137: 300 KB inline-script page keeps screenshots/resources under a 200 KB whole-archive budget; `keepScripts: true` reserves raw HTML and skips shots; budget warning says「剩余额度 X B / 资源总预算 N B」; resource-layer message branches), `archive-total-bytes-r136.test.ts` (round 137: `job-runner` passthrough of `archiveMaxArchiveBytes`, `config` reads `KAGE_ARCHIVE_TOTAL_BYTES`), `content-similarity.test.ts`, `mirror-r120.test.ts`.
- **Multi-page / query / compare**: `keep-query-r122.test.ts`, `query-normalize-r130.test.ts` (round 130 query normalization/ignore pattern validation, anchor/HTML `&amp;` entity rewrite unit tests and local serve archive integration), `review-r131.test.ts` (round 131: `archive()` rejects `ignoreQueryParams` without `keepQuery` and creates no job directory; CLI subprocess cases prove missing `keepQuery`/lone `*`/missing value fail before network preflight), `page-frontier-r132.test.ts` (round 132: `pageIdentityKey` public export/normalization; `createPageFrontier` dedupe/filter/depth/queue accounting; `discoverSitemapUrls` query-aware dedupe and pairing validation; local serve sitemap-only archive integration), `archive-byte-budget-r133.test.ts` (round 133: `util/bytes.ts` tracker semantics; invalid `maxArchiveBytes` CLI/API validation before job-directory creation; local serve tight-budget entry preservation + skipped shot/resource + `byteBudget`; multi-page budget stop; exact `usedBytes` vs on-disk `shots/ + content/ + site/` byte sum under a sufficient budget), `archive-diff-r122.test.ts` (8 tests incl. per-page/extra-viewport visuals, htmlChange preview, ignore patterns), `archive-multipage.test.ts`.
- **Web**: `http-routes.test.ts` (7 tests incl. `/api/compare` 400/404/409/200 + ignore 400), `config.test.ts` (3), `job-queue.test.ts`, `jobs-queue-r121.test.ts`, `job-runner.test.ts`, `http-io.test.ts`, `frontend-compare-split.test.ts` (structure guard + `node:vm` runtime test of `compare.js`), `frontend-result-split-r140.test.ts` (round 140, 4 tests: script order compare.js < result.js < app.js, app.js no longer declares the moved functions, `window.KageResult.render(job)` call at S4, `node --check`, and `node:vm` fake-DOM renders of archive and rebuild jobs), `job-type-quota-r142.test.ts` (round 142, 31 tests: `maxAssetsByType` API validation/echo, `resolveArchiveTypeQuotas`, frontend quota inputs guard, `result.js`「类型配额」card), `capture-abort-r143.test.ts` (round 143, 1 real-server integration test: `POST /api/jobs {mode:"rebuild"}` → hung asset request → `POST /api/jobs/:id/cancel` → `FAILED/CANCELLED`, `message="已取消"`, <8000ms, no `capture.json`).
- **Rebuild**: capture/transpile/verify/scoring tests and `pipeline-e2e.test.ts`.

When changing behavior, add assertions to the closest existing suite; when adding a source file, register it in the README directory table (check-docs verifies every `.ts` source file is listed exactly once). When adding a test, update the documented unit-test count in README/docs/README/docs22/current records.

## 4. Documentation system

- **Numbered Chinese records** `docs/NN-<round>.md` are immutable decision/experiment logs; each round adds one record and registers it in `README.md`, `docs/README.md` and `CHANGELOG.md` (section + round table row + 口径记录).
- **Maintained English docs** (`docs/en/*.md`) mirror current behavior; every English doc must be registered in `docs/en/README.md` and have valid relative links. Keep the top language switcher on the five paired entry docs (`README`, `usage`, `architecture`, `limitations`, `real-site-test`).
- **`scripts/check-docs.mjs` (18 checks)** validates: docs link targets inside `docs/`; index ↔ directory 1:1; stale-value patterns; README directory file existence and full `.ts` source coverage; documented test count equals actual; no doc bloat (≥3000 lines) / repeated lines / duplicate paragraphs; root README index completeness; CHANGELOG round table continuity and latest doc registration; section ↔ round-table correspondence; handover reading-path numbering; document count declarations; English doc link validity; Chinese/English switcher pairs; no orphan `docs/en` files.
- Run `npm run check-docs` after any doc or test-count change (it internally runs `vitest` and takes several minutes).

### Adding a numbered round record

1. Create `docs/NN-<title>.md` (next number; Chinese).
2. Add an index row in `README.md` and `docs/README.md`; update the document count declarations if the total changed; prepend the latest-round entry in `docs/README.md` and renumber the handover list.
3. Add a section and a round-table row in `CHANGELOG.md`; add a 口径记录 row if counts/claims changed.
4. Update `docs/22-已知限制清单.md` (and `docs/en/limitations.md` when applicable) and `docs/115`/`docs/116` if user-facing behavior/architecture changed.
5. Run `npm run check-docs` until 18/18.

## 5. Code conventions

- **Dependencies**: intentionally small — `jszip` (root, zip download), and core's `playwright-core`, `pixelmatch`, `pngjs`, `zod`; no web framework and no frontend build chain. Keep Web frontend as vanilla JS loaded by `index.html`; shared helpers between `app.js`/`result.js`/`compare.js` are intentionally duplicated in small copies rather than introducing a module loader (until a build step is justified). Round 140 split the S4 result/handoff rendering into `result.js` (`window.KageResult={render}`), loaded after `compare.js` and before `app.js`.
- **Validation**: flags must be registered in `util/args.ts` (`BOOLEAN_FLAGS` / `VALUE_FLAGS` / `KNOWN_FLAGS`); unknown flags fail loudly. Config/env parsing must be pure functions with safe fallbacks (`web/config.ts`).
- **Security**: keep SSRF checks, path boundary helpers (`isInsideDir`, `safeResolve`, `strictRelPath`) and request body limits in `@kage/core` / `web/http-io.ts`; never trust external JSON.
- **Error messages**: user-facing errors are actionable; Web API returns Chinese `{ error }` strings with explicit status codes (400/403/404/409/422).
- **Frontend**: all server-provided text rendered via `textContent` / DOM construction; never concatenate `innerHTML`.

## 6. Related docs

- [architecture.md](architecture.md) — module map, data flows, extension rules
- [artifacts.md](artifacts.md) — JSON contracts
- [verification.md](verification.md) — gates
- Chinese handover list: [docs/README.md](../README.md) · [docs/116](../116-第117轮架构总览与模块地图.md) · [CHANGELOG.md](../../CHANGELOG.md)