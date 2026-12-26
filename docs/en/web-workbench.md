# Web Workbench, HTTP API and Configuration

> **English** | [简体中文](../README.md)
> The Web workbench is a local, dependency-free `node:http` server (`packages/web`) that consumes `@kage/core` only through its public entry. It wraps the same mirror/rebuild pipeline as the CLI with a job queue, SSE progress, artifact preview/download and archive comparison.

## Recovery and retries (2026-12-26)

Rebuild recovery preserves the report's integrity verdict and failure reasons. Missing legacy verdicts stay unknown; malformed or contradictory pass reports are not registered as complete. Direct retries reuse explicit limits in bytes, page and asset counts, and per-type quotas. Capture failures restore editable inputs instead. Unset overrides follow current server defaults. Mirror-only inputs are validated before submission; zero or blank means no override in the UI. A failed cancellation request can be retried. Cancellation is cooperative, including a final check after reading the rebuild report.

## 1. Running the server

```powershell
npm run web          # http://127.0.0.1:5173, loopback/private targets rejected by default
npm run web:trial    # after `npm run trial:r84`: additionally allows loopback target URLs
```

- Default binding: `127.0.0.1:5173`. There is **no authentication** — keep it bound to localhost and do not expose it to untrusted networks.
- The server parses all environment variables once at startup into `packages/web/src/config.ts`; changing an env var requires a restart.

### Environment variables (round 127)

| Variable | Default | Validation / behavior |
|---|---|---|
| `KAGE_WEB_PORT` | `5173` | Integer 0–65535 (`0` = OS-assigned port); invalid/out-of-range falls back to 5173 |
| `KAGE_WEB_HOST` | `127.0.0.1` | Trimmed; blank falls back to `127.0.0.1` |
| `KAGE_JOBS_ROOT` | `./jobs` | Resolved to an absolute path |
| `KAGE_TRIAL_ALLOW_LOOPBACK` | off | Only the exact value `"1"` enables loopback target URLs for an authorized local trial |
| `KAGE_ARCHIVE_MAX_PAGES` | `6` | Mirror pages per job, integer 1–50 |
| `KAGE_ARCHIVE_ASSET_LIMIT` | `800` | Mirror assets per job, integer 1–5000 |
| `KAGE_ARCHIVE_MAX_BYTES` | `0` (unlimited) | Mirror written-bytes budget for CSS + resources, 0–`Number.MAX_SAFE_INTEGER`; passed to the runner only when > 0 |
| `KAGE_ARCHIVE_TOTAL_BYTES` | `0` (unlimited) | Round 136: whole-archive budget (page HTML + content snapshots + screenshots + resources), same semantics as CLI `--max-archive-bytes` / `maxArchiveBytes`; passed to the runner as `archiveMaxArchiveBytes` only when > 0, so Web jobs then carry `byteBudget` |
| `KAGE_WEB_MAX_CONCURRENCY` | `1` (serial) | Maximum concurrently running jobs, integer 1–8 |

Blank, non-integer, fractional or out-of-range values fall back to their defaults (pure function `parseWebConfig(env)`; see `packages/web/src/config.ts`).

## 2. Workbench workflow

1. **Home screen** — enter a URL (bare domains such as `www.baidu.com` accepted) and choose a mode: `archive` (mirror, default) or `rebuild` (editable rebuild). Recent terminal jobs are listed for reopening. Round 137 adds a collapsed「高级选项」(advanced options) section with two optional MB inputs — whole-archive budget and resource budget — that override the server defaults for this single task (`0`/empty means "use the server config"); they are sent as `maxArchiveBytes` / `maxTotalBytes` in bytes and disabled while a request is in flight. Round 139 adds two more inputs to the same section:「最多页数」(`#limit-pages`, 1–50, sent as `maxPages`) and「资源上限」(`#limit-assets`, 1–5000, sent as `assetLimit`); `limitInt(id, max)` omits empty/0/non-integer/out-of-range values so the server default applies. Round 142 adds six per-type quota inputs (`#quota-image`…`#quota-other`, `min=0 max=5000`, placeholder 不限) in a full-width `.adv-quota` row; `typeQuotas()` reuses `limitInt("quota-" + t, 5000)` and omits `maxAssetsByType` entirely when all six are empty; the six inputs are disabled while submitting together with the existing four.
2. **Progress** — pushed over SSE from backend `JobState` transitions (`S0` → `S1` → `S2` → `S3` → `S4`; any stage → `FAILED`). Screen 2 shows the step log, elapsed time and a **Cancel task** button.
3. **Result** — resource completeness + visual/content gate summary, per-page check cards, and the original-vs-mirror screenshot comparison (split/wipe/diff views). For archive jobs the「镜像副本信息」section (rendered by `result.js` since round 140) also renders「归档预算」(used / limit, with「已超出」when over) and「预算跳过」(skipped screenshots / pages / resources) cards when `job.archive.byteBudget` is present (round 135; fresh and disk-restored jobs alike); legacy or unlimited archives omit these cards. Round 137: a browser-requested `/favicon.ico` returning 4xx on a page that never references it no longer turns the gate red — the asset is still counted in `assetsFail` and a warning explains it was excluded. Round 142: when `job.maxAssetsByType` is present, the「镜像副本信息」section also shows a「类型配额」card (e.g.「图片 20 · 字体 4」, fixed type order; omitted when unset or empty).
4. **Download / preview** — preview opens the archived site via the local file route; download returns a zip (`site/` for archive, `out/` for rebuild).
5. **Compare two mirrors** — when at least two completed (`S4`) archive jobs exist, the home screen shows `#compare`:
   - pick old task A / new task B (defaults: older → newer; selection preserved across list refreshes);
   - optional “ignore resource regex” input (one regex, combine alternatives with `|`; remembered in `localStorage` under `kage.compare.ignore`);
   - click **Start compare** to render the `ArchiveDiffReport`: summary badge, entry text/visual similarity, page list with extra viewports, collapsible `htmlChange` preview, and asset change lists.
   - The panel lives in `public/compare.js` (round 128) and is exposed as `window.KageCompare = { render, init }`; `public/app.js` calls `KageCompare.render(jobs)` after loading `/api/jobs`.
   - The result screen (screen 3) and handoff screen are rendered by `public/result.js` since round 140 (`window.KageResult = { render }`, loaded after `compare.js` and before `app.js`); `app.js` only calls `if (job.status === "S4" && window.KageResult) window.KageResult.render(job)`. Pure refactor: visuals, DOM ids and behavior are unchanged.

### Job statuses and cancellation

| Status | Meaning |
|---|---|
| `S0` | Queued / created (queued jobs carry a message like `排队中：前面还有 N 个任务（并发上限 M）`) |
| `S1` | Capturing / archiving |
| `S2` | Capture finished |
| `S3` | Building / verifying |
| `S4` | Completed (may still have `gate.pass === false` — read `gate.failures`) |
| `FAILED` | Failed or cancelled; see `failure.code`, `failure.reason`, `actionRetry`, `actionFallback` |

- Queue: serial FIFO by default (`KAGE_WEB_MAX_CONCURRENCY` 1–8). `GET /api/jobs` includes `queue: { maxConcurrent, active, queued }`.
- Cancel (`POST /api/jobs/:id/cancel`): queued jobs become `FAILED` immediately with `failure.code="CANCELLED"`; running jobs set `cancelRequested`, abort the shared `AbortController`, and fail cooperatively at the next checkpoint: round 121 covers preflight/archive/verify; round 143 also wires `signal` into rebuild-route capture (`capture()` checks it at 23 boundaries and `downloadAssets` aborts in-flight fetches via `AbortSignal.any`, not retried and not recorded as a per-asset fail), so a cancelled rebuild job stops during capture. A single in-flight `page.goto`/screenshot/`runBuild`/`verifyJob` call is still not interrupted instantly. Terminal jobs return 409. Half-written job directories are kept.
- Restart: `restoreCompletedJobsFromDisk` restores only evidence-complete jobs (archive: valid `archive.meta.json` + entry HTML inside the job dir + mirror report; rebuild: `capture.json` + manifest + report + render/diff + source screenshot). Archive restore re-validates optional `byteBudget` via `parseArchiveByteBudget` and drops invalid/legacy values without failing recovery (round 135). Interrupted jobs are not auto-resumed.
- Memory limits: job table keeps at most 100 jobs and evicts only terminal jobs; SSE event buffer keeps the last 500 events per job.

## 3. HTTP API

All JSON responses use `application/json; charset=utf-8`; errors are `{ "error": "<Chinese message>" }`. Request bodies are limited to 1 MB.

| Method & path | Behavior |
|---|---|
| `POST /api/jobs` | Body `{ "url": string, "mode"?: "archive" \| "rebuild", "maxArchiveBytes"?: number \| string, "maxTotalBytes"?: number \| string, "maxPages"?: number \| string, "assetLimit"?: number \| string, "maxAssetsByType"?: Record<string, number \| string> }`. Validates URL via `checkCaptureUrl`, creates a job (`mode` defaults to `archive`), enqueues it. Returns `201 { id, status: "S0", mode, maxArchiveBytes?, maxTotalBytes?, maxPages?, assetLimit?, maxAssetsByType? }` (overrides echoed only when set). Round 137: the two budget fields are per-task overrides in bytes (positive integers or numeric strings, `0`/omitted = use the server config); negative/fraction/NaN/boolean/overflow return `400` **before** any job is created. Round 139: `maxPages` (1–50) / `assetLimit` (1–5000) follow the same rules (`parseLimitField`): integers or numeric strings, `0`/omitted = server config, anything else returns `400` before any job is created; `resolveArchiveLimits` applies task > server config. Round 142: `maxAssetsByType` must be an object whose keys are in `RESOURCE_TYPES` (`image`/`font`/`style`/`script`/`media`/`other`) with values that are integers 1–5000 or numeric strings; unknown keys (including `__proto__`), `0`, negative/fractional/over-5000 values, booleans, null values, arrays or non-object payloads return `400` before URL admission and job creation; `{}`/null/omitted = disabled; the 201 body echoes only the valid keys. Errors: `400` invalid JSON / bad mode / missing url / rejected URL / invalid budget or limit. |
| `GET /api/jobs` | Returns `{ jobs: JobState[], queue: { maxConcurrent, active, queued } }`. `JobState` strips internal fields (`events`, `running`, `jobDir`, `recovered`). |
| `GET /api/jobs/:id` | Returns one `JobState`; `404` if unknown. |
| `POST /api/jobs/:id/cancel` | See cancellation above. `404` unknown, `409` terminal/not cancellable, `200 { id, status, message }`. |
| `GET /api/jobs/:id/events` | SSE stream (`text/event-stream`, `cache-control: no-store`). Supports `Last-Event-ID` replay without duplicating the latest snapshot; connection closes 1 s after a terminal status. `404` unknown job. |
| `GET /files/:id/*` | Serves a file strictly inside the job directory. `404` unknown job, `400` invalid path encoding, `403` path escape attempt. |
| `GET /api/jobs/:id/download` | Returns a zip: archive jobs zip `site/` with `archive.meta.json`'s `htmlRel` entry hint; rebuild jobs zip `out/`. `404` unknown job, `409` artifacts not generated yet. |
| `GET /api/compare?a=<jobA>&b=<jobB>[&ignore=<regex>...]` | Local-only comparison of two mirror archives via core `diffArchives`. Returns the `ArchiveDiffReport` JSON (`200`). `400` missing `a`/`b`; `404` unknown job; `409` either job lacks `archive.meta.json`; `422` comparison error. `ignore` is repeatable (case-insensitive regex per rule): > 20 rules → 400, any rule > 500 chars → 400, invalid regex → 400 `ignore 正则非法：…`. Matched asset URLs are excluded from asset change lists and counted in `summary.assetsIgnored`. |
| `GET /` and static paths | Serves `packages/web/public` (`index.html`, `app.js`, `result.js`, `compare.js`, `style.css`). SPA fallback to `index.html` only for paths that do not look like a static asset and do not start with `/api/` or `/files/`; unknown API paths return `404`. |

### Example: create job and compare

```powershell
curl.exe -s -X POST http://127.0.0.1:5173/api/jobs -H "content-type: application/json" -d '{\"url\":\"https://example.com/\"}'
# => {"id":"20261217000000-abcdef12","status":"S0","mode":"archive"}

curl.exe -s "http://127.0.0.1:5173/api/compare?a=<jobA>&b=<jobB>&ignore=hm%5C.gif"
```

## 4. Security and operational notes

- Targets are checked by the shared SSRF guard (`checkCaptureUrl` / `checkAssetUrl`): private, loopback and metadata addresses are rejected unless the explicit trial flag is enabled; even in trial mode only loopback is added.
- Job IDs are validated against the strict `^\d{14}-[0-9a-f]{8}$` shape before touching the disk; `/files/:id/*` resolves strictly inside the job directory.
- There is no authentication or CSRF protection; run only on localhost.
- Frontend is vanilla JS with no build step; `index.html` loads `compare.js` → `result.js` → `app.js`. All of `compare.js`, `result.js` and `app.js` render server-provided strings through `textContent` (no `innerHTML` concatenation). Round 142 adds the six per-type quota inputs in `index.html`/`app.js` and the「类型配额」card in `result.js`.

## 5. Related docs

- [usage.md](usage.md) · [cli-reference.md](cli-reference.md) · [artifacts.md](artifacts.md) · [verification.md](verification.md) · [troubleshooting.md](troubleshooting.md) · [security.md](security.md) · Chinese architecture: [docs/116](../116-第117轮架构总览与模块地图.md)