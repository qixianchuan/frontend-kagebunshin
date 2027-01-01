# frontend-kagebunshin · Front-end Shadow Clone

> [Live-site replay](docs/en/real-site-test.md): two of three samples passed integrity. Pixel similarity does not guarantee offline navigation or JavaScript interactions.

> Declared page counts must match unique entries. Restore checks extra viewports by page, width and screenshot presence without overwriting stored reports.

> Multi-page verification fails for missing HTML or screenshots of declared child checks. The workbench lists unverified paths.

> External stylesheets take priority and share `assetLimit` with queued resources. This counts resources, not HTTP requests. See [Limitations](docs/en/limitations.md).

> **简体中文** | **English**
> Also see the Chinese README: [README.md](README.md) · Chinese docs index: [docs/README.md](docs/README.md)

> Peel the **public visual shell** (DOM, CSS, images, fonts and text) off any public website from a single URL, then run it locally as a static mirror.

## 30-second quick start (mirror route, default)

Requirements: Node.js, local Chrome or Edge. If the browser binary is missing, run `npx playwright install chromium` once.

```powershell
npm install
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1
npm run kage -- serve <job-id> --port 8123      # open http://127.0.0.1:8123/
# Or use the Web workbench (accepts a bare domain like www.baidu.com): npm run web
```

- Bare domains such as `www.baidu.com` are normalized to `https://www.baidu.com/` automatically. `file://`, `javascript:`, `ftp:`, `ws:` and similar schemes are still rejected by the protocol allowlist.
- Detailed usage, options, output layout, gate semantics and FAQ: **[docs/en/usage.md](docs/en/usage.md)** (English) · [docs/115 (Chinese)](docs/115-第117轮使用指南-从URL到落地镜像.md)
- New to the project? **[docs/en/quickstart.md](docs/en/quickstart.md)** · Full command/flag list: **[docs/en/cli-reference.md](docs/en/cli-reference.md)** · Web workbench/API: **[docs/en/web-workbench.md](docs/en/web-workbench.md)** · Artifacts: **[docs/en/artifacts.md](docs/en/artifacts.md)** · Verification gates: **[docs/en/verification.md](docs/en/verification.md)** · Troubleshooting: **[docs/en/troubleshooting.md](docs/en/troubleshooting.md)** · Security: **[docs/en/security.md](docs/en/security.md)** · Development: **[docs/en/development.md](docs/en/development.md)** · All English docs: **[docs/en/README.md](docs/en/README.md)**
- Current module map, data flow and extension rules: **[docs/en/architecture.md](docs/en/architecture.md)** (English) · [docs/116 (Chinese)](docs/116-第117轮架构总览与模块地图.md)

Real test on Baidu's home page (Chrome 1440×900 + mobile 375×812): **142 resources succeeded / 0 failed, 564 references localized, pixel similarity 100%, text content similarity 100%, viewports 2/2 passed** (English: [docs/en/real-site-test.md](docs/en/real-site-test.md) · Chinese: [docs/114](docs/114-第116轮真实站点落地实测与百度修复.md) / [docs/118](docs/118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md)).

## Current scope (read this first)

This project is deliberately small in surface area: it is a static style/content mirror first, with an optional editable rebuild route. It is not a full web scraper, login automation tool or front-end framework generator.

| Capability from the original vision | Current status |
|---|---|
| Capture 4 viewports + light/dark modes | ❌ Only 2 viewports (1440 desktop / 375 mobile), light mode only |
| Capture interaction states | Mirror route: original scripts can be kept on demand (remote APIs/login still unavailable); rebuild route: only explicit `aria-controls` collapse panels (hidden panel captured + click toggle); hover / Tab / forms are not captured |
| Generate H5 / React / Vue3 / mini-program / design docs / prompt pack | ⚠️ Only static HTML (`out/`) or an as-is mirror copy (`site/`) |
| Auto-fix diffs up to 3 rounds | ❌ Not implemented (scoring and integrity gates only) |
| Incremental recompute | ❌ Not implemented |

### Two complementary routes (Web defaults to mirror)

| Route | Command / Web mode | Artifact | Text integrity | Editability |
|---|---|---|---|---|
| **Mirror shadow clone** (style/content snapshot, default) | `kage archive` / `mode=archive` | `site/` mirror copy + localized resources (scripts frozen by default to avoid double execution) | **100%** (no rebuild) | Low (static compressed copy; CSS is editable) |
| **Editable rebuild** (geometry inference) | `kage all` / `kage build` / `mode=rebuild` | Clean readable `index.html` + `css/` | ~**97%** (flow enabled by default) | **High** |

### What the current code can do

- **Mirror route (default)**: given a public URL, save the rendered entry page + same-origin pages (Web default up to 6 pages; CLI `--pages N`, 1–50); since round 121 multi-page discovery supports `--include/--exclude` pathname regexes, `--depth` and same-origin `robots.txt` / `sitemap.xml` candidates (`--no-sitemap` to disable; crawl summary recorded in `archive.meta.json`); localize CSS/JS/images/fonts/text resources (lazy-load attributes `data-src/srcset`, inline `style url()`, SVG `<image>`, Performance resource fallback, recursive `@import` chains; since round 120 also open Shadow DOM and `adoptedStyleSheets` via declarative templates); **freeze executable scripts and inline event handlers by default** to avoid double injection into an already-rendered DOM; pass `--keep-scripts` / `ArchiveOptions.keepScripts: true` if original interaction is needed; serve locally over HTTP (`kage serve` or Web preview); links between archived pages are localized; **hard gates = resource completeness + per-page/per-viewport `verifyMirror`**: pixel similarity (default 90), broken images (including shadow roots), font errors, local request failures, **text content similarity (default 95)**, and **unlocalized remote dependency audit (`remoteDeps` must be 0)**; default verification covers 1440 desktop + 375 mobile (`--verify-viewports`, `--content-threshold`); pages over limits are linked back to the origin with explicit warnings. Since round 122, `kage compare <jobA> <jobB> [--json]` compares two completed archives locally (pages, text, assets, screenshots) for change monitoring, and `--keep-query` keys multi-page crawling/navigation by `origin+pathname+search` (default still dedupes by pathname, ignoring query); round 123 adds per-page main-viewport screenshot visual comparison (`pages[].visual`/`pagesVisualChanged`) and `--ignore-asset <regex>` to suppress dynamic beacon/version asset noise (`summary.assetsIgnored`); round 124 adds a total written-bytes budget `--max-bytes <size>` / `ArchiveOptions.maxTotalBytes` / Web env `KAGE_ARCHIVE_MAX_BYTES` (CSS + resources; overflow marked `skipped`/`超过总字节预算` and fails the resource gate); round 125 adds per-`width` `extraShots` viewport visual comparison (`pages[].extraVisuals`) and an HTML first-change preview (`pages[].htmlChange` / exported `htmlChangePreview`); round 126 adds Web API `GET /api/compare?a=<jobA>&b=<jobB>` and a "Compare two mirrors" panel on the Web home screen (lists completed S4 archive jobs only when at least two exist, renders summary/pages/extra viewports/HTML preview/assets); round 127 extracts Web env parsing into `packages/web/src/config.ts` (`parseWebConfig`/`envInt`/`runnerConfigFor`, safe fallbacks) and adds optional resource ignore patterns to `GET /api/compare` (repeatable `ignore=<regex>`, max 20 rules, each ≤500 chars, invalid regex 400) and to the compare panel (single optional input, multiple patterns via `|`, remembered in localStorage); round 128 splits the compare panel out of `public/app.js` into `public/compare.js` (`window.KageCompare={render,init}`, loaded before app.js, still vanilla JS with no build step; app.js 945→788 lines); round 129 is a documentation round that expands and verifies the English documentation set under `docs/en/` (13 guides + hub); round 130 normalizes query strings under `--keep-query` (parameters sorted by name, stable for duplicate keys, then compared for page dedupe and navigation localization), adds `--ignore-query-params <names>` / `ArchiveOptions.ignoreQueryParams` (exact names or trailing-`*` prefix patterns such as `utm_*`, `spm`; max 50 patterns, each ≤100 chars; recorded in `archive.meta.json` → `crawl.ignoredQueryParams`), and fixes HTML-attribute `&amp;` decoding so multi-parameter links/resources localize correctly (writing back with `&amp;` escaping); round 131 tightens parameter boundaries: `--ignore-query-params` / `ArchiveOptions.ignoreQueryParams` require `--keep-query` / `keepQuery: true` (both CLI and `archive()` throw otherwise), CLI archive validates all local flags before the preflight network request, and `archive()` validates options before creating any job directory; round 132 unifies page identity via exported `pageIdentityKey` (shared by the multi-page BFS extracted to `capture/page-frontier.ts` and by sitemap discovery) and `discoverSitemapUrls` now accepts `keepQuery`/`ignoreQueryParams` to merge equivalent query candidates at discovery time (default raw-href behavior unchanged); round 133 adds the whole-archive byte budget `--max-archive-bytes <size>` / `ArchiveOptions.maxArchiveBytes` / `ArchiveRequest.maxArchiveBytes` covering screenshots, content snapshots, page HTML and downloaded resources (entry-page HTML/content are always preserved; optional output is skipped by remaining budget and summarized in `archive.meta.json` `byteBudget` `{limit, usedBytes, skippedShots, skippedPages, skippedResources}`); round 134 adds budget-aware streaming response reads via `readResponseWithLimit` (Content-Length precheck skips reading oversized bodies; chunked reads cancel immediately when exceeding remaining budget; the resource queue and external CSS both pass the remaining quota; over-budget resources become `skipped=超过总字节预算` and are not retried; timeout AbortError is treated as a normal transient failure instead of cooperative cancellation); round 135 surfaces `byteBudget` in the Web job summary and result screen (`ArchiveSummary.byteBudget`, restored archives validate it via `parseArchiveByteBudget`, and `app.js` renders「归档预算」used/limit with over-budget marker and「预算跳过」shots/pages/resources cards); round 136 fixes the page reservation to use the HTML actually written (`keepScripts ? outer : stripExecutableScripts(outer)` plus content snapshot bytes) so pages with large inline scripts no longer consume budget they never write, makes budget warnings distinguish the remaining quota from the configured `--max-bytes`, and adds Web env `KAGE_ARCHIVE_TOTAL_BYTES`; round 137 adds per-task budgets (`POST /api/jobs` `maxArchiveBytes`/`maxTotalBytes`, validated before job creation, plus「高级选项」MB inputs in the workbench, priority task > server config > unlimited), retries transient external-CSS fetch failures once, and stops failing the integrity gate on a browser-requested `/favicon.ico` 4xx that the page never references (asset still counted, warning added); round 138 adds a shared in-flight read ledger (`createInFlightLedger` in `util/bytes.ts`): every resource worker validates each chunk with `tryAcquire` against `committed + in-flight + chunk <= budget` instead of its own remaining snapshot, cancels immediately on overflow and releases in-flight bytes on rejection/completion, so at any moment committed + in-flight never exceeds the budget (benchmark 5×100KB files with a 50KB budget: total pulled 280KB → 184KB); round 139 adds per-task crawl limits `maxPages` (1–50) and `assetLimit` (1–5000) via `POST /api/jobs` or the workbench「高级选项」inputs (`resolveArchiveLimits`: task > server config; invalid values return 400 before job creation, `0`/missing = server config); round 140 splits the S4 result/handoff screen rendering out of `public/app.js` into `public/result.js` (`window.KageResult = { render }`, 342 lines; app.js 848→539 lines; index.html loads compare.js → result.js → app.js, still vanilla JS with no build step); round 141 adds per-type asset quotas (`ArchiveOptions.maxAssetsByType` / `ArchiveRequest.maxAssetsByType` / CLI `--max-type-assets image=20,font=4`): 6 resource types (image/font/style/script/media/other; URL extension first, then collected kind), over-quota assets become `skipped` / `超过类型配额（type）` without consuming `assetLimit`, external CSS counts toward `style`, and the gate reports「超过类型配额被跳过：N 个」separately.
- **Rebuild route**: capture geometry/computedStyle, transpile to static HTML/CSS, score pixel + structure fidelity, and enforce a **content integrity gate** (round 143: rebuild capture accepts a cooperative-cancellation `AbortSignal`, checked at 23 capture boundaries with `downloadAssets` aborting in-flight fetches via `AbortSignal.any`; see [docs/en/usage.md](docs/en/usage.md) and [docs/141](docs/141-第143轮重建路线采集接入AbortSignal.md)) (missing text/images/SVG/pseudo-element icons/references fail even if pixel score is high).
- **Architecture highlights**: mirror artifacts (`archive.meta.json`, `mirror/mirror-report.json`) have a single contract in `packages/core/src/artifacts/`; Web consumes core only through `@kage/core`; archive resource downloading, content snapshots, Shadow DOM serialization, sitemap discovery, archive diff (`verify/archive-diff.ts`) and page-freeze preparation are extracted into focused testable modules; Web jobs run through a FIFO queue with a concurrency cap (`KAGE_WEB_MAX_CONCURRENCY`, default 1) and cooperative cancellation (`POST /api/jobs/:id/cancel` + `AbortSignal`, failure code `CANCELLED`).

### Main boundaries

- Login, CAPTCHA, payment, search suggestions, anti-bot pages and remote APIs are neither bypassed nor promised; default mirror mode captures public static style/content. Since round 121, challenge pages (Cloudflare, Baidu security verification, Akamai, PerimeterX, DataDome, Imperva, Google sorry/reCAPTCHA, Aliyun slider etc.) are detected in preflight as `blockedBy="challenge"` with an explicit "not bypassed" message (both Web and CLI archive).
- Scripts are frozen by default: dynamic interactions are not retained unless `--keep-scripts` is used (which may cause double injection and still cannot replace remote services).
- Round 122/123 `kage compare` reads only completed mirror archives; old archives without content snapshots report text similarity as not comparable; assets are compared by full URL (random beacon/version query URLs appear as added/removed noise by default, suppressible with `--ignore-asset <regex>` and counted in `summary.assetsIgnored`); common pages with both `shot` files get per-page main-viewport visual diff (`pages[].visual`/`pagesVisualChanged`; `extraShots` viewports present on both sides are compared per width in `pages[].extraVisuals`, any viewport <99.9 makes the page `visualChanged`); HTML hash changes include a first-change preview `pages[].htmlChange` (single window, ≤260 chars per side with `…`, not a full diff); exit code stays 0 even when changes are detected (read `summary.changed` in `--json`). `--keep-query` now sorts query parameters by name (stable for duplicate keys) and supports `--ignore-query-params` exact/trailing-wildcard ignore patterns (since round 131 it must be paired with `--keep-query`, otherwise CLI/API fail fast instead of silently ignoring the option); since round 132 sitemap candidates also share the same page identity key for query-aware dedupe under `keepQuery` (default behavior unchanged); since round 133 `--max-archive-bytes <size>` (`ArchiveOptions.maxArchiveBytes`) caps total written bytes across `shots/ + content/ + site/` (entry HTML/content forced, optional screenshots/subpages/resources skipped by remaining budget with warnings and `byteBudget` metadata; when combined with `--max-bytes` the stricter resource cap wins); unarchived query pages still stay pointed at the origin and the mode remains bounded by `--pages`/asset limits; since round 134 resource bodies under a budget are read with `readResponseWithLimit` (Content-Length precheck + streaming cancel), per-request caps use the remaining budget at request start so concurrent workers can still download more than the remaining quota before the synchronous write reservation decides who is kept (write bytes still never exceed the budget); round 135 displays the whole-archive `byteBudget` in the Web result screen only when present, while old/corrupt budgets are ignored on restore; round 136 aligns the reservation with the stripped HTML actually written (old behavior over-reserved inline scripts), so the same budget now keeps screenshots and resources for script-heavy pages, and budget warnings read「剩余额度 X B / 资源总预算 N B」instead of a misleading `0 B`; since round 137 a single Web task can override either budget without a restart.
- Round 124 total byte budget (`--max-bytes` / `ArchiveOptions.maxTotalBytes` / Web `KAGE_ARCHIVE_MAX_BYTES`) caps actual written CSS + resource bytes; overflow is `skipped`/`超过总字节预算` and fails the resource gate honestly (tight budgets make concurrent workers race for quota, so kept assets may vary; since round 134 the body is no longer read before deciding — `Content-Length` precheck and streaming cancel decide while reading; over-budget CSS is not added to `cssLocalMap`; since round 137 transient CSS fetch failures are retried once).
- Mirror gates: resource failures/skips fail the gate; mirror pixel similarity threshold defaults to 90 and text content similarity defaults to 95; unlocalized remote dependencies (`remoteDeps`) fail the gate; multi-page verification covers all archived pages with original screenshots and defaults to both main viewport + 375 mobile viewport (old jobs without `extraShots` / `content` only run the legacy checks); only **open** Shadow DOM is captured (closed shadow roots are not exposed by the browser); dynamic time/carousel/Canvas/WebGL may differ slightly.
- Rebuild route: text inside bitmap images cannot be captured; only explicit `aria-controls` panels are toggleable; SVG shape primitives are supported but SVG text, filters, patterns and CSS transforms are not.
- Always open artifacts over HTTP (`kage serve` / Web preview), not `file://` (ES module and font CORS restrictions).
- Full authoritative list (Chinese): [docs/22-已知限制清单.md](docs/22-已知限制清单.md) · English summary: [docs/en/limitations.md](docs/en/limitations.md).

## Quick start (more commands)

```bash
npm install

# Mirror route (recommended for “peel the visual shell”)
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1
npm run kage -- serve <job-id> --port 8123
npm run kage -- compare <jobA> <jobB> [--json]      # change monitoring: pages/text/assets/screenshots
npm run kage -- compare <jobA> <jobB> --ignore-asset "hm\.gif|cdnversion="   # ignore dynamic beacon/version URLs
npm run kage -- archive https://x.com --max-bytes 20MB   # cap total written CSS + resource bytes
npm run kage -- archive https://x.com --pages 10 --keep-query   # multi-page with query variants (list?page=1/2; params sorted by name)
npm run kage -- archive https://x.com --pages 10 --keep-query --ignore-query-params "utm_*,spm"  # ignore tracking params

# Web workbench (default mode=archive; optional mode=rebuild)
npm run web                 # http://127.0.0.1:5173 (blocks loopback/private targets by default)

# Editable rebuild route (capture -> transpile -> compare)
npm run kage -- all https://cn.vuejs.org/

# Full-site quality checks
npm run kage -- health
npm run kage -- health --url https://example.com
```

> Chrome or Edge is required. If the browser binary is missing: `npx playwright install chromium`.

### Mirror job output (`<out>/<timestamp>-<url-hash>/`)

```
site/index.html              rendered entry page (scripts frozen by default, references localized)
site/...                     CSS/JS/images/fonts mirrored in origin directory structure (cross-origin under _ext/<host>/)
archive.meta.json            contract: source/final URL, pages[] (shot/extraShots/content), assets[], rewrite stats, remoteDeps, warnings
shots/1440.png               original full-page screenshot (multi-page also has shots/pages/page-N.png; default 375 extra shot: shots/375.png)
content/page-N.json          original content snapshot (visible text + DOM stats) for the content similarity gate
mirror/render.png            local mirror screenshot; mirror/diff.png = pixel diff heatmap
mirror/viewports/<width>/page-N/  extra-viewport render/diff for pages (default 375)
mirror/mirror-report.json    visual/content report (entry + pages[] + extraViewports[] + content/remoteDeps; default pixel 90 / content 95)
```

### Rebuild job output (`jobs/<timestamp>-<url-hash>/`)

```
out/index.html               transpiled entry
out/css/style.css            styles (inline with --css inline)
out/render.png               rebuilt screenshot
out/diff.png                 diff heatmap vs original
assets/                      downloaded assets (hash named)
shots/1440.png               original desktop screenshot
shots/375.png                original mobile screenshot (when captured)
capture.json                 capture snapshot (the only input to IR; replayable)
```

Common options: `--out <dir>`, `--channel chrome|msedge`, `--viewport 1440x900`, `--pages <n>`, `--include <regex>`, `--exclude <regex>`, `--depth <n>`, `--no-sitemap`, `--keep-scripts`, `--verify-viewports 375|off`, `--content-threshold 95`, `--no-verify`, `--settle <ms>`, `--css file|inline`, `--name <file>`, `--layout flex|absolute`.

## Testing & quality gates

```bash
npm run typecheck:all       # strict TypeScript for core + web
npm test                    # 1293 unit tests / 126 files
npm run e2e                 # six-site end-to-end regression (desktop 1440 + mobile 375)
npm run fidelity            # content fidelity audit (text/SVG/images/interactions)
npm run check-docs          # 18 documentation consistency checks (incl. English links/switchers/orphans)
npm run check               # typecheck + unit tests + docs checks
```

See the test map and structure guards in [docs/en/architecture.md](docs/en/architecture.md) §5.

## Repository layout (high level)

```
packages/core/src/
  capture/archive.ts          mirror orchestration: browser capture, multi-page BFS, screenshots, write site/
  capture/archive-resources.ts resource graph: CSS/JS recursion, concurrency, retries, freeze/limit, safe writes; round 134 budget streaming (readResponseWithLimit: Content-Length precheck + chunk cancel)
  capture/page-frontier.ts    round 132: multi-page BFS frontier (dedupe/filter/depth accounting via pageIdentityKey)
  util/bytes.ts               round 133: whole-archive byte budget tracker (tryReserve/reserveForced/settle/release/adjust); round 138: InFlightLedger / createInFlightLedger for the shared in-flight read budget
  util/resource-type.ts       round 141: resource type classification (URL extension first, kind fallback) + normalizeMaxAssetsByType / type-quota summary helpers
  capture/page-snapshot.ts    shared freeze primitives (NO_ANIM_CSS, image decode, 2× rAF)
  artifacts/                  single source of truth for mirror meta/report/contract types + recovery validation
  verify/mirror-verify.ts     local-HTTP mirror vs original screenshot comparison (per page)
  verify/archive-diff.ts      rounds 122/123/125: two-archive diff (pages/text/assets/main+extra viewport visuals/htmlChange preview/ignore patterns, kage compare)
  verify/verify.ts            rebuild verification, scoring and content integrity gate
  cli.ts, pipeline/           CLI commands and pipeline orchestration
  index.ts                    public API (`@kage/core`)
packages/web/src/
  server.ts                   startup, in-memory job table, SSE subscriptions, restore, dependency wiring
  http-routes.ts              eight HTTP routes (jobs/SSE/files/download/compare/static)
  config.ts                   round 127: pure env config parsing (port/host/jobsRoot/archive limits/concurrency)
  public/compare.js           round 128: compare panel split out (window.KageCompare, loaded before app.js)
  public/result.js            round 140: S4 result/handoff screen rendering split out (window.KageResult={render}, 352 lines since round 142, loaded between compare.js and app.js)
  http-io.ts                  sendJson/readBody(1 MB)/safeResolve/decodePathComponent/serveFile
  job-runner.ts               runPipeline + artifactRel + Job/RunnableJob shapes
  job-state.ts                S0–S4/FAILED state machine
  public/                     vanilla JS workbench UI (round 142: app.js 566 lines + result.js 352 lines + compare.js 198 lines, no build step; round 135: result screen renders archive `byteBudget` cards when present)
docs/                         numbered Chinese engineering records (01–142) + index
docs/en/                      maintained English docs (hub + 13 guides; see docs/en/README.md)
```

## Documentation languages

Following common GitHub practice for bilingual projects:

- The default `README.md` stays in the primary project language (Chinese) with a language switcher at the top; `README.en.md` is the English sibling entry and both link to each other.
- Maintained **current** English docs live under `docs/en/` and mirror the key Chinese current docs:
  - [docs/en/README.md](docs/en/README.md) — English docs hub, reading paths and bilingual strategy
  - [docs/en/quickstart.md](docs/en/quickstart.md) — first mirror, serve, Web workbench, compare, rebuild
  - [docs/en/usage.md](docs/en/usage.md) — usage guide (translation of docs/115)
  - [docs/en/cli-reference.md](docs/en/cli-reference.md) — all commands, flags and examples
  - [docs/en/web-workbench.md](docs/en/web-workbench.md) — Web UI, HTTP API, environment variables
  - [docs/en/artifacts.md](docs/en/artifacts.md) — archive/mirror/compare artifact contracts
  - [docs/en/verification.md](docs/en/verification.md) — mirror gates and report interpretation
  - [docs/en/troubleshooting.md](docs/en/troubleshooting.md) — symptom → cause → action
  - [docs/en/limitations.md](docs/en/limitations.md) — boundaries & FAQ summary (English companion to docs/22)
  - [docs/en/security.md](docs/en/security.md) — SSRF/path/Web security and legal boundaries
  - [docs/en/development.md](docs/en/development.md) — repository layout, tests, doc workflow
  - [docs/en/architecture.md](docs/en/architecture.md) — architecture overview (translation of docs/116)
  - [docs/en/real-site-test.md](docs/en/real-site-test.md) — Baidu real-site evidence
  - [docs/en/release-history.md](docs/en/release-history.md) — recent round highlights and commits
- Historical engineering logs (`docs/01–139`) remain in Chinese as immutable decision records; translations are not duplicated for every historical round to keep maintenance cost sane.
- Commands, paths, identifiers and code blocks stay identical across languages.

## Boundaries

This repository prioritizes **fidelity of public style and content** over interactive functionality. If you need authenticated content, dynamic workflows or a clean editable component library, evaluate whether the mirror route or rebuild route fits first, and read [docs/en/limitations.md](docs/en/limitations.md) before use.