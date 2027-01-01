# Usage Guide: From a URL to a Local Website Mirror

> **English** | [简体中文](../115-第117轮使用指南-从URL到落地镜像.md)
> Companion docs: [quickstart.md](quickstart.md) · [cli-reference.md](cli-reference.md) · [web-workbench.md](web-workbench.md) · [artifacts.md](artifacts.md) · [verification.md](verification.md) · [troubleshooting.md](troubleshooting.md) · [limitations.md](limitations.md)
> Goal: given only a URL (for example `www.baidu.com`), save the public **style and content shell** and open it locally or package it for others. The default route is the **mirror shadow clone (`archive`)**: no rebuild, no distillation, no text loss — it stores the browser-rendered DOM and localized resources.

## 1. 30-second quick start (CLI)

Requirements: Node.js (the repo uses Node 24 / TS + tsx), local Chrome or Edge. If missing the browser binary: `npx playwright install chromium`.

```powershell
# 0) Install dependencies (repo root)
npm install

# 1) Archive a site (a bare domain is fine; https:// is added automatically)
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1

# 2) Serve locally with the printed job id (ES modules require HTTP; do not double-click file://)
npm run kage -- serve 20261217021314-4b826844 --port 8123
# Open http://127.0.0.1:8123/
```

Measured output (Baidu home page, Chrome 1440×900):

- Title “百度一下，你就知道”, HTTP 200, HTML 15 KB;
- Resources **142 succeeded / 0 failed / 0 skipped**; `site/` has 143 files, 1.19 MB;
- Reference rewrite: **564 references, all localized** (including 82 recursively rewritten CSS files);
- Pixel comparison original vs. local mirror: **100%** (0 diff pixels, 0 broken images out of 1, 0 font errors, 0 local failed requests);
- Evidence and fixes: [docs/114 (Chinese)](../114-第116轮真实站点落地实测与百度修复.md).

## 2. Web workbench

```powershell
npm install
npm run web        # http://127.0.0.1:5173 — loopback/private targets rejected by default
```

- New jobs default to `mode=archive` (mirror); optionally choose `rebuild` (editable rebuild route).
- The input accepts `www.baidu.com` or a full URL.
- Progress is pushed over SSE: preflight → capture → resource download → mirror verification → done.
- The result shows “resource completeness + visual pages checked/passed”; you can preview and download a zip.
- Web jobs default to a **serial FIFO queue** (round 121; `KAGE_WEB_MAX_CONCURRENCY` 1–8, default 1); queued jobs stay `S0` with message `排队中：前面还有 N 个任务（并发上限 M）`; `GET /api/jobs` also returns `queue: { maxConcurrent, active, queued }`.
- Screen 2 has a **Cancel task** button (`POST /api/jobs/:id/cancel`): queued jobs become `FAILED` immediately; running jobs abort cooperatively via `AbortSignal` and end as `FAILED` with `failure.code="CANCELLED"` (since round 143 rebuild-route capture also checks the signal at 23 boundaries and `downloadAssets` aborts in-flight fetches via `AbortSignal.any`, so a cancelled rebuild job stops during capture instead of finishing it); cancelling a terminal job returns 409.
- Round 126: `GET /api/compare?a=<jobA>&b=<jobB>` compares two completed mirror archives locally and returns the `diffArchives` report (400 missing `a`/`b`, 404 unknown job, 409 missing `archive.meta.json`, 422 compare error). The home screen shows a **Compare two mirrors** panel (`#compare`) when at least two completed (`S4`) archive jobs exist: choose old task A / new task B, optionally enter resource ignore regex (`#compare-ignore`, single regex, combine with `|`; remembered in localStorage), click **Start compare** to view summary, entry text/visual similarity, per-page status with extra viewports, collapsible `htmlChange` snippets and asset change lists.
- Round 127: `GET /api/compare` accepts repeatable `ignore=<regex>` query parameters (case-insensitive, max 20 rules, each ≤500 chars, invalid regex → 400 `ignore 正则非法：…`) passed to `diffArchives({ ignoreAssetPatterns })`; ignored URLs are counted in `summary.assetsIgnored` and excluded from added/removed/changed/status lists. Web env parsing moved to `packages/web/src/config.ts` (`parseWebConfig` validates port 0–65535, host trim, jobsRoot resolve, loopback flag only `"1"`, archive page/asset/byte limits and concurrency with safe fallbacks).
- Mirror jobs by default use up to **6 pages / 800 assets**, configurable via `KAGE_ARCHIVE_MAX_PAGES` (1–50) and `KAGE_ARCHIVE_ASSET_LIMIT` (1–5000).
- Round 143: no new flags or parameters — cooperative cancellation now reaches rebuild-route capture: a cancelled rebuild job checks `signal` at capture boundaries (navigation retries, autoscroll, settle, both viewport screenshots, around asset downloads; an already-aborted call rejects before creating the job directory and writes no `capture.json`), and `downloadAssets` aborts in-flight asset fetches with `AbortSignal.any` instead of waiting for a per-fetch timeout; the job still ends `FAILED` with `failure.code="CANCELLED"`. See [docs/141](../141-第143轮重建路线采集接入AbortSignal.md).
- Round 142: `POST /api/jobs` accepts per-task `maxAssetsByType` (object; keys in `image`/`font`/`style`/`script`/`media`/`other`, values integers 1–5000 or numeric strings; unknown keys/`__proto__`/0/negative/fraction/overflow/non-object → 400 before any job is created; `{}`/null/omitted = disabled). The「高级选项」section adds six matching inputs (empty/0/invalid = unlimited for that type) and the result screen echoes a「类型配额」card; see [docs/140](../140-第142轮Web任务级按类型资源配额-maxAssetsByType.md).
- Authorized local trial: `npm run trial:r84` + `npm run web:trial` (only loopback is additionally allowed; other private/metadata addresses remain blocked).

## 3. Common CLI options

| Option | Meaning |
|---|---|
| `--out <dir>` | Job root directory (jobs land in `<dir>/<id>/`; default `jobs`) |
| `--channel chrome\|msedge` | Use local browser; leave empty to use bundled chromium |
| `--viewport <WxH>` | Viewport, default `1440x900` |
| `--pages <n>` | Same-origin multi-page limit 1–50, default 1 (entry page only) |
| `--include <regex>` | Round 121: only crawl same-origin links whose pathname matches (default no limit) |
| `--exclude <regex>` | Round 121: skip same-origin links whose pathname matches (takes precedence over include) |
| `--depth <n>` | Round 121: max link depth 0–50 (entry depth=0, entry links depth=1; default unlimited) |
| `--no-sitemap` | Round 121: do not try same-origin `robots.txt` / `sitemap.xml` candidates in multi-page mode |
| `--keep-query` | Round 122: multi-page dedupe/navigation localization distinguishes query (`origin+pathname+search`). Since round 130 parameters are sorted by name (stable for duplicate keys) before comparison; since round 132 sitemap candidates also use the same page identity key for query-aware dedupe (equivalent query candidates merge at discovery time, first occurrence kept). Default ignores query and dedupes by pathname; unarchived query links stay pointed at the origin instead of aliasing an archived page |
| `--ignore-query-params <names>` | Round 130: under `--keep-query`, ignore comma-separated query parameter names (exact names or trailing-`*` prefix patterns such as `utm_*,spm`; each ≤100 chars, max 50); dropped before identity comparison/localization and recorded in `crawl.ignoredQueryParams`. Round 131: must be combined with `--keep-query`; otherwise the CLI errors with `--ignore-query-params 需要与 --keep-query 一起使用` (the `archive()` API also throws when `ignoreQueryParams` is non-empty without `keepQuery: true`) |
| `--keep-scripts` | Keep original scripts/interactions; default **freezes scripts** (snapshot was already executed; avoids double injection and beacons) |
| `--verify-viewports <list\|off>` | Round 120: extra verification viewport widths, comma-separated (default `375`); `off`/`none` disables; `--no-verify` also skips extra viewports |
| `--content-threshold <0-100>` | Round 120: mirror text content similarity threshold, default 95 |
| `--no-verify` | Skip original screenshot + local mirror visual verification |
| `--max-bytes <size>` | Round 124: archive total written-bytes budget for CSS + resources (`10MB`/`512KB`/plain bytes, 1024-based); overflow is marked `skipped`/`超过总字节预算` and fails the resource gate; round 134 reads response bodies with `readResponseWithLimit` against the remaining budget (Content-Length precheck + streaming cancel); Web env `KAGE_ARCHIVE_MAX_BYTES` (bytes, 0 = unlimited) |
| `--max-archive-bytes <size>` | Round 133: whole-archive written-bytes budget for screenshots + content snapshots + page HTML + downloaded resources (`50MB`/`2GB`/plain positive integer bytes, 1024-based; excludes `archive.meta.json` and verify reports). Entry-page HTML/content snapshots are always kept; extra screenshots/subpages/resources are skipped when remaining budget is insufficient with warnings; combined with `--max-bytes`, the stricter resource cap wins. API: `ArchiveOptions.maxArchiveBytes` / `ArchiveRequest.maxArchiveBytes`; recorded in `archive.meta.json` and return value as `byteBudget`. Since round 135 the Web job summary and result screen also show「归档预算」and「预算跳过」cards from `byteBudget` (restored jobs validate it via `parseArchiveByteBudget`; legacy/corrupt budgets are ignored). Round 136 reserves the HTML actually written (scripts stripped unless `keepScripts`), so script-heavy pages no longer starve screenshots/resources, and Web sets the same budget via env `KAGE_ARCHIVE_TOTAL_BYTES` (bytes, 0 = unlimited) |
| `--max-type-assets <type=n,...>` | Round 141: per-type asset quotas, e.g. `image=20,font=4` (types: `image`/`font`/`style`/`script`/`media`/`other`; classified by URL extension first — `css-ref` / `js-dep` / `style-or-font` do not carry the real type — then by collected `kind`). Each type may process at most N assets (external CSS counts toward `style`; attempted downloads count, failures included, like `assetLimit`); overflow is marked `skipped` / `超过类型配额（type）` and does **not** consume the total `assetLimit` quota. API: `ArchiveOptions.maxAssetsByType` / `ArchiveRequest.maxAssetsByType` (unknown types or non-≥1 integers throw before creating a job directory). Unknown/duplicate types, missing values and non-positive/fractional numbers fail before preflight; the archive summary prints `类型配额 image=1：跳过 3 个（image 3）`. The integrity gate reports them separately as「超过类型配额被跳过：N 个」 |
| `--max-assets <n>` | Round 144: total asset download limit for `archive`, integer 1–5000 (default 400, same range as the Web job-level `assetLimit`); overflow becomes `skipped` / `超过资源上限` and the mirror gate reports an incomplete copy. Invalid or missing values fail before preflight (no request, no job directory). API: `ArchiveOptions.assetLimit` |
| `--ignore-asset <regex>` | Round 123: for `kage compare` only; ignore asset URLs matching this case-insensitive regex for added/removed/changed/status comparison (`a\|b` combines patterns), counted in `summary.assetsIgnored` (e.g. `"hm\\.gif\|cdnversion="` suppresses dynamic beacon/version params) |
| `--settle <ms>` | Stable-wait floor in ms, default 700 |

> Since round 131, `kage archive` parses and validates all local flags (`--viewport`, `--pages`, `--include`, `--exclude`, `--depth`, `--ignore-query-params` plus its `--keep-query` pairing, `--max-bytes`, `--max-archive-bytes`, `--max-assets`, `--max-type-assets`, `--verify-viewports` / `--no-verify`) **before** the network preflight and browser launch; malformed flags fail immediately without sending requests or creating a job directory. The `archive()` library API likewise validates all options before creating job directories.

> `www.baidu.com`-style bare domains are normalized to `https://` across CLI, Web and library `checkCaptureUrl`. The protocol allowlist is unchanged: `file://`, `javascript:`, `ftp:`, `ws:` etc. are rejected.

## 4. Artifact directory layout

Each job lives under `jobs/<timestamp>-<url-hash>/` (or under `--out`):

```
site/                         mirror site root (served by `kage serve`)
  index.html                  rendered entry page (scripts frozen, references localized)
  <origin dirs>...            CSS/JS/images/fonts (same-origin keeps paths; cross-origin under _ext/<host>/)
archive.meta.json             contract: source/final URL, title, HTTP status, pages[] (shot/extraShots/content), assets[], rewrite, remoteDeps, warnings
shots/<width>.png             original full-page screenshot of entry page (1440 or chosen width; default also shots/375.png)
shots/pages/page-N.png        original page screenshots for pages 2..N (extra viewport: page-N-375.png)
content/page-N.json           original content snapshot (normalized visible text + DOM stats) per page
mirror/render.png             local mirror full-page render used for verification
mirror/diff.png               pixel diff heatmap original vs local mirror
mirror/mirror-report.json     visual/content report (entry + pages[] + extraViewports[] + content/remoteDeps)
mirror/pages/page-N/...       per-page render/diff for pages 2..N
mirror/viewports/<width>/page-N/...  extra-viewport render/diff (default 375)
```

Key fields in `archive.meta.json`:

- `assets[]`: `url / kind / status(ok|fail|skipped) / localPath / error`;
- `rewrite`: `totalRefs / failedDownload / htmlRewritten / htmlKeptRemote / cssFilesRewritten / anchors*`;
- `remoteDeps`: `{ count, urls }` — unlocalized references still kept as remote URLs (not counted as failedDownload);
- `crawl` (round 121): `{ maxDepth, sitemapSeeds, filterSkipped, depthSkipped, remaining }` multi-page discovery/filter summary; round 122 adds `keepQuery`; round 130 adds optional `ignoredQueryParams` (only when `keepQuery` and ignore patterns are non-empty);
- `pages[]`: `url / finalUrl / htmlRel / title / httpStatus / shot` + `extraShots?: { width, shot }[]` + `content?: "content/page-N.json"`;
- `warnings[]`: networkidle timeout, unsettled page, no scrollable area, screenshot failures, filter/depth skip counts, etc.

Key fields in `mirror/mirror-report.json`:

- Top-level: entry page `verified / pass / pixelSimilarity / images / brokenImages / fontErrors / localFailedRequests / failures` + `contentThreshold / content / remoteDeps`;
- `pages[]`: per-page `htmlRel / pass / verified / pixelSimilarity / mirrorShotRel / diffRel / failures / content / extraViewports[]`;
- `extraViewports[]`: `width / pass / verified / pixelSimilarity / brokenImages / localFailedRequests / failures / mirrorShotRel / diffRel`;
- `content`: `{ verified, textSimilarity, threshold, originalTextLength, mirrorTextLength, original, mirror, missingSamples }`;
- Default pixel threshold 90 and text content threshold 95; a mirror job passes only when **all checked pages and viewports have `pass && verified`, there are no failed/skipped resources, and `remoteDeps.count === 0`**.
- The CLI `archive` command prints `镜像校验 ✔/✖` with the first failures but **exits 0 even if the gate fails**; scripts should inspect `mirror/mirror-report.json` / `archive.meta.json` (or the Web job's `gate.pass`). Full field definitions: [artifacts.md](artifacts.md); gate details: [verification.md](verification.md).

## 5. What counts as “landed successfully”

1. `archive.meta.json` has no `fail`/`skipped` assets, `rewrite.failedDownload === 0`, and `remoteDeps.count === 0`;
2. All top-level, `pages[]` and `extraViewports[]` entries in `mirror/mirror-report.json` pass (pixel similarity, text content similarity, no broken images/font errors/local request failures);
3. Opening `kage serve <jobId>` matches `mirror/render.png` in text, layout and images.

The Web task shows success for “resources and visuals complete”; otherwise it shows “Completed, but integrity failed” and lists gate `failures` (missing resources, skipped over limit, similarity below threshold, etc.).

## 6. FAQ

| Symptom / question | Reason and handling |
|---|---|
| Is `www.baidu.com` rejected? | No. Since round 116 bare domains get `https://`; `file://`, `javascript:`, `ftp:` etc. remain rejected by the allowlist |
| Why is `not-a-url` rejected? | A string without a dot that is not `localhost`/IP is not guessed as a domain; provide a real domain or full URL |
| `site/index.html` is blank or mis-styled when opened directly | Mirror artifacts rely on relative paths/font CORS; serve over HTTP with `kage serve <jobId>` or a local HTTP server, not `file://` |
| Search/login/suggestions/carousel do not work | Scripts are frozen by default — only the public static shell is kept; try `--keep-scripts` if original interaction is really needed (may double-inject; remote APIs still unavailable) |
| Failed resources contain `v.gif?...` empty responses | Since round 116 the network listener skips 204 or 2xx responses with `Content-Length: 0` tracking pixels; if still failing, check whether HTML explicitly references a broken asset |
| Only the entry page is archived; internal links still point to the origin | Default `--pages 1` / Web 6 pages; raise `--pages N` or `KAGE_ARCHIVE_MAX_PAGES`; unarchived same-origin pages are linked back to the origin by design with a warning |
| Only `list?page=1` is archived, `?page=2` is missing | Default still dedupes by `origin+pathname`; add `--keep-query` (`ArchiveOptions.keepQuery: true`) to key pages by `origin+pathname+search` and localize query links; since round 130 parameters are sorted by name (so `?b=2&a=1` and `?a=1&b=2` are one page) and `--ignore-query-params "utm_*,spm"` drops tracking parameters (round 131 requires `--keep-query` together with it); `crawl.keepQuery` / `crawl.ignoredQueryParams` record the mode; still bounded by `--pages` and asset limits |
| How do I see what changed between two archives? | Round 122 `kage compare <jobA> <jobB> [--json]`: local-only diff of pages added/removed/changed, entry text similarity + missing samples, asset added/removed/changed/status changes, entry screenshot visual similarity and `summary.changed`; round 123 adds per-common-page main-viewport screenshot visual diff (`pages[].visual`, `visualChanged`, `summary.pagesVisualChanged`) and `--ignore-asset <regex>` (counted in `assetsIgnored`); round 125 adds per-width `extraShots` viewport visual diff (`pages[].extraVisuals`, any viewport <99.9 marks `visualChanged`) and `pages[].htmlChange` first-change preview (`offset`/`removedLength`/`addedLength`/`before`/`after`, ≤260 chars per side, not a full diff); round 126 adds Web API `GET /api/compare?a=&b=` and the home-screen "Compare two mirrors" panel (completed S4 archive jobs); round 127 adds repeatable `ignore=<regex>` params (max 20, each ≤500 chars, invalid 400) and a panel ignore input persisted in localStorage; old archives without `content/page-N.json` report text as not comparable; exit code stays 0 even when changed |
| Similarity is 98% but the gate fails? | Default pixel threshold is 90 and text content threshold is 95; read `failures`: text may be missing (content similarity < 95) or `remoteDeps` may list unlocalized remote URLs; dynamic time/carousel/Canvas/WebGL may differ — rerun or tune `--settle` / `--content-threshold` |
| Mobile styles fail? | Since round 120 the default also captures and verifies a 375 mobile viewport (`pages[].extraViewports` / `mirror/viewports/375/...`); look for failures starting with `子视口 375px`; use `--verify-viewports 375,768` to add viewports or `off` to disable |
| Web Components / Shadow DOM sites? | Round 120 captures open Shadow DOM and `adoptedStyleSheets` as Declarative Shadow DOM templates (works with frozen scripts); closed shadow roots are not accessible to browsers, so they cannot be captured |
| The page needs login / CAPTCHA / strong anti-bot | Not bypassed or promised; public pages only. Since round 121 preflight detects common challenge pages as `blockedBy="challenge"` (Cloudflare, Baidu security verification, Akamai, PerimeterX, DataDome, Imperva, Google sorry/reCAPTCHA, Aliyun slider etc.) and explains that they are not bypassed; CLI archive also fails early on challenge pages |
| Only want a section / want to skip admin pages? | Use `--include "^/docs/"`, `--exclude "secret|admin"` (case-insensitive regex on pathname) and `--depth 1`; `archive.meta.json` records `crawl` counts; same-origin sitemap candidates are appended automatically (`--no-sitemap` disables) |
| Multiple Web jobs stuck / want to abort? | Round 121 Web defaults to a serial queue (`KAGE_WEB_MAX_CONCURRENCY` 1–8); queued jobs show `排队中：前面还有 N 个任务`; click **Cancel task** or call `POST /api/jobs/:id/cancel` (queued cancels immediately; running cancels cooperatively at the next critical checkpoint and ends with `failure.code="CANCELLED"`; since round 143 rebuild-route in-flight asset downloads are aborted immediately, while a single `page.goto`/screenshot finishes first) |
| Need to edit text/styles for further development | Mirror artifacts are static compressed copies with low editability; use the rebuild route `kage build` for clean editable structure (with some fidelity loss) |
| Too many resources / worried about disk usage? | Round 124 adds `--max-bytes 20MB` (CLI) / `ArchiveOptions.maxTotalBytes` / Web env `KAGE_ARCHIVE_MAX_BYTES=<bytes>` to cap total written CSS + resource bytes; overflow is recorded as `assets[].status="skipped"` / `error="超过总字节预算"` and fails the mirror integrity gate honestly. Under a tight budget concurrent workers race for the quota (kept set may vary between runs); over-budget CSS is not added to `cssLocalMap`; since round 134 the body is no longer read before deciding (Content-Length precheck / streaming cancel decides during reading). Round 133 adds `--max-archive-bytes 50MB` (or `ArchiveOptions.maxArchiveBytes`) to also include page HTML, content snapshots and screenshots in the total budget: entry page is always written, optional screenshots/subpages/resources are skipped by remaining budget and summarized in `byteBudget`. Round 134 makes resource downloads stream-aware: with a budget active, `Content-Length` over the remaining quota skips the body unread, chunked reads cancel as soon as they exceed the quota, external CSS and the resource queue both pass per-request caps, over-budget resources are marked `skipped` without retry, and local timeout AbortError is recorded as a normal transient failure instead of cancelling the job. Round 136 aligns the whole-archive reservation with the HTML actually written (stripped scripts), so pages with large inline scripts no longer consume budget they never write, and budget warnings now distinguish the remaining quota from the configured `--max-bytes`; the Web workbench can set the same whole-archive budget via `KAGE_ARCHIVE_TOTAL_BYTES`; round 137 lets each Web task override both budgets (`POST /api/jobs` `maxArchiveBytes`/`maxTotalBytes`, or the「高级选项」MB inputs) with priority task > server config > unlimited, and validates them before any job is created. Round 141 adds per-type quotas: `--max-type-assets image=20,font=4` (or `ArchiveOptions.maxAssetsByType`) caps each resource type (image/font/style/script/media/other) independently; over-quota assets are skipped as `超过类型配额（type）` without consuming the total `assetLimit` quota, and the gate lists them separately as「超过类型配额被跳过：N 个」; round 142 lets each Web task pass `maxAssetsByType` via `POST /api/jobs` or the six「高级选项」quota inputs (empty/0/invalid = unlimited for that type) and echoes a「类型配额」card on the result screen |

## 7. Choosing a route

| | Mirror shadow clone (default) | Editable rebuild |
|---|---|---|
| Command | `kage archive <url>` / Web `mode=archive` | `kage all <url>` / `kage build` / Web `mode=rebuild` |
| Artifact | `site/` as-is copy with localized resources | `out/index.html` + CSS (clean structure, readable classes) |
| Style/content | Original DOM+CSS kept, text 100% | Geometry-inferred, text ~97%, high editability |
| Best for | “Peel the site's visual shell” for local viewing / archiving / style-content delivery | Later text/style edits and componentization |

## 8. Authoritative references

- Patterns / limits master list (Chinese): [docs/22](../22-已知限制清单.md) · English summary: [limitations.md](limitations.md)
- Archive diff & query multi-page (Chinese): [docs/120](../120-第122轮两次归档差异对比与查询参数多页.md) · [docs/121](../121-第123轮归档对比增强-逐页截图视觉与资源忽略规则.md) · [docs/122](../122-第124轮归档资源总字节预算-max-bytes.md) · [docs/123](../123-第125轮归档对比增强二-额外视口视觉与HTML差异摘要.md) · [docs/124](../124-第126轮Web任务对比-API与工作台对比面板.md) · [docs/125](../125-第127轮Web配置集中化与对比忽略规则.md) · [docs/126](../126-第128轮前端拆分-对比面板独立compare.js.md) · [docs/131](../131-第133轮整站归档总字节预算-max-archive-bytes.md) · [docs/132](../132-第134轮归档资源预算流式早停与Content-Length预判.md) · [docs/133](../133-第135轮Web工作台展示归档预算摘要-byteBudget.md) · [docs/138](../138-第140轮前端按屏拆分-结果屏独立result.js.md) · [docs/139](../139-第141轮按资源类型独立配额-max-type-assets.md) · [docs/140](../140-第142轮Web任务级按类型资源配额-maxAssetsByType.md)
- Real-site test (Chinese): [docs/114](../114-第116轮真实站点落地实测与百度修复.md)
- Full command/flag reference: [cli-reference.md](cli-reference.md) · Web API/env: [web-workbench.md](web-workbench.md) · Troubleshooting: [troubleshooting.md](troubleshooting.md) · Architecture: [architecture.md](architecture.md)