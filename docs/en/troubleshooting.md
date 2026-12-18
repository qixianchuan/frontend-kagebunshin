# Troubleshooting

> **English** | [简体中文](../README.md)
> Symptom → likely cause → action. For deeper background see [usage.md](usage.md), [verification.md](verification.md), [web-workbench.md](web-workbench.md) and the Chinese master list [docs/22](../22-已知限制清单.md).

## 1. CLI / archiving

| Symptom | Likely cause | Action |
|---|---|---|
| `www.baidu.com` rejected | Old behavior before round 116, or input contains whitespace | Bare domains are now normalized to `https://`; trim whitespace. `file:`, `javascript:`, `ftp:`, `ws:` remain rejected |
| `not-a-url` rejected | Input without a dot is not guessed as a domain | Provide a real domain (`example.com`) or full URL; `localhost` / IPv4 are accepted for authorized local trials |
| Browser launch fails | No local Chrome/Edge and no Playwright Chromium | Pass `--channel chrome` / `--channel msedge` if installed, or run `npx playwright install chromium` |
| Page archived but `镜像校验 ✖ 未通过` and CLI exit code is 0 | `archive` prints failures but does not exit non-zero on gate failure | Inspect `mirror/mirror-report.json` (`failures`, `content.missingSamples`, `remoteDeps`) and `archive.meta.json` (`assets[]`, `warnings[]`); parse JSON in automation |
| Pixel similarity below threshold (90) | Dynamic clock/carousel/ads/Canvas/WebGL; fonts/images not settled; screenshot height changed | Increase `--settle <ms>`, rerun (dynamic content may vary), inspect `mirror/render.png` vs original `shots/<width>.png` and `mirror/diff.png` |
| Text similarity below threshold (95) | Text missing/occluded in mirror; open shadow DOM captured but closed shadow roots not; content changed after load | Check `mirror-report.json` → `content.missingSamples`; adjust `--settle`; only open shadow roots are capturable; tune `--content-threshold` only if the difference is acceptable |
| Gate fails on `remoteDeps` | Some URLs remain remote after rewriting (unlocalized CSS/JS/image, blocked asset, skipped budget) | Inspect `archive.meta.json` → `remoteDeps.urls`; check matching `assets[]` status/error; allow more budget/pages or fix the failing URL |
| Many resources `fail` / gate fails | Real 404/5xx, blocked hotlink, or HTML-referenced broken asset | Check `assets[]` error; 204 / 2xx `Content-Length: 0` tracking beacons are ignored since round 116; real failures stay visible |
| Resources `skipped` with `超过总字节预算` | `--max-bytes` / `maxTotalBytes` / `KAGE_ARCHIVE_MAX_BYTES` budget exceeded, or round-133/134 whole-archive `--max-archive-bytes` / `maxArchiveBytes` / Web `KAGE_ARCHIVE_TOTAL_BYTES` remaining quota exhausted; since round 134 the download is skipped during reading (Content-Length precheck or streaming cancel) and not retried | Inspect `archive.meta.json` `byteBudget` (`limit`, `usedBytes`, `skippedShots`, `skippedPages`, `skippedResources`) and warnings; raise the budget or leave unlimited. Over-budget CSS is not added to `cssLocalMap`; concurrent workers race for quota so kept sets may vary. For entry-page-only output with tiny budget, `usedBytes` may exceed `limit` by design (entry HTML/content are always preserved). A local timeout is retried once and recorded as a normal `fail`, not a cancelled job. Round 136 note: external CSS fetches have no transient retry and their 15 s timer covers header + body (round 134 tightened this), so a very large CSS on a slow link can now time out instead of succeeding. Since round 135 the Web result screen shows「归档预算」and「预算跳过」cards from `job.archive.byteBudget` for both fresh and restored archive jobs; missing/corrupt legacy budgets are ignored |
| Resources `skipped` with `超过资源上限` | Exceeded asset count limit (library/CLI default 400; Web `KAGE_ARCHIVE_ASSET_LIMIT` default 800) | Raise Web env limit (≤5000) or programmatic `ArchiveOptions.assetLimit`; CLI has no asset-limit flag |
| Mobile/extra viewport fails (`子视口 375px：…`) | Responsive layout differs or mobile resources fail | Inspect `mirror/viewports/375/...` and `pages[].extraViewports`; add viewports via `--verify-viewports 375,768` or disable with `off` / `--no-verify` |
| Only the entry page is archived | Default `--pages 1` (CLI) / 6 (Web); links discovered only from `<a href>` | Raise `--pages N` / `KAGE_ARCHIVE_MAX_PAGES`; use `--include/--exclude/--depth`; archived links are localized, unarchived same-origin links point back to origin with warnings |
| Query pages (`list?page=2`) missing | Default dedupe keys by `origin+pathname` and ignores query | since round 130 parameters are sorted by name (still bounded by `--pages`/limits) and since round 132 sitemap candidates share the same page identity key for query-aware dedupe; add `--ignore-query-params "utm_*,spm"` to drop tracking parameters (since round 131 it must be paired with `--keep-query`); `crawl.keepQuery` / `crawl.ignoredQueryParams` record the mode |
| `--ignore-query-params 需要与 --keep-query 一起使用` / `ignoreQueryParams 需要 keepQuery=true 才生效` | Passed query ignore rules without enabling query-aware page identity | Add `--keep-query` to the CLI command (or `keepQuery: true` to `ArchiveOptions`), or drop the ignore rules. This is a local validation error since round 131 and fails before any network preflight / job directory creation |
| Page says `blockedBy="challenge"` / Baidu security verification | Preflight detected an anti-bot/challenge page | Not bypassed by design; retry later/from another network or use a public non-challenge URL |
| Blank/mis-styled page when double-clicking `site/index.html` | Opened via `file://` | Serve over HTTP: `npm run kage -- serve <jobId>` or Web preview |
| `unknown flag` error | Typo such as `--tokenz`; unknown flags are rejected deliberately | Run `npm run kage -- help`; check flag spelling |

## 2. Compare

| Symptom | Likely cause | Action |
|---|---|---|
| `无法读取 archive.meta.json` / compare refuses a job | Job is a rebuild job (`out/` only) or archive not finished | Compare only completed mirror archives that contain `archive.meta.json` |
| `summary.changed` stays true with no visible design change | Dynamic beacon/version query URLs appear as asset added/removed | Use `--ignore-asset "hm\.gif\|cdnversion=..."` (CLI or Web `ignore` param/input); inspect `summary.assetsIgnored` |
| Text similarity shows not comparable | Old archive lacks `content/page-*.json` | Expected for legacy jobs; only HTML hash/visuals are compared |
| `htmlChange` only shows one region | It is a bounded first-difference preview by design | Use a real diff tool for full HTML diff; `htmlChange.offset/removedLength/addedLength` locate the first change |
| Compare exit code is 0 although changed | By design: `compare` exits 0 even when changes exist | Read `summary.changed` from `--json`/API response |
| Web compare panel hidden | Fewer than two completed (`S4`) archive jobs in the current job list | Complete another archive job (rebuild/failed/running jobs are not listed); after a server restart only restored jobs appear in the list, but `GET /api/compare` can still resolve on-disk job ids |
| Web compare returns 400 on `ignore` | Invalid regex, > 20 rules, or a rule > 500 chars | Simplify/escape the regex; the Web panel sends a single regex (combine alternatives with `\|`) |

## 3. Web workbench

| Symptom | Likely cause | Action |
|---|---|---|
| Server fails to start or uses wrong port/host | Invalid env values fall back to defaults (port 5173, host 127.0.0.1) | Check env vars in [web-workbench.md](web-workbench.md) §1; `KAGE_WEB_PORT` must be an integer 0–65535; restart after changing |
| `POST /api/jobs` returns 400 | Invalid JSON, bad `mode` (only `archive`/`rebuild`), missing `url`, or rejected URL | Inspect `error`; bare domains are accepted; private/loopback targets are rejected unless trial mode |
| Job stays `S0` with `排队中：前面还有 N 个任务（并发上限 M）` | Queue is serial by default (`KAGE_WEB_MAX_CONCURRENCY=1`) and other jobs are running | Wait, cancel a running job, or raise `KAGE_WEB_MAX_CONCURRENCY` (1–8) |
| Cancel seems delayed | Cooperative cancellation: checks happen at preflight/archive/verify checkpoints; in-flight browser calls finish first | Wait for the current step to end; job ends `FAILED` with `failure.code="CANCELLED"`; half-written job dir stays on disk |
| `POST /api/jobs/:id/cancel` returns 409 | Job already `S4`/`FAILED` (terminal) | Nothing to cancel |
| Download returns 409 | Artifacts not generated yet | Wait for `S4`; the download zips `site/` for archive or `out/` for rebuild |
| `/files/:id/*` returns 403/404 | Path escape attempt or unknown job id | Use links from the workbench; job ids must match `^\d{14}-[0-9a-f]{8}$` |
| After server restart old job missing from list | Restore only registers evidence-complete jobs; interrupted jobs are not resumed | Re-run the job or pass the known job id directly to `/api/files` / `/api/compare` (disk fallback still resolves valid ids) |
| Port 5173 already in use | Another process | Set `KAGE_WEB_PORT=5174` and restart |

## 4. Rebuild route (brief)

| Symptom | Cause / action |
|---|---|
| Text loss or layout drift | Rebuild layout inference is heuristic (flex/absolute) and lower fidelity than mirror; prefer `archive` when the goal is a visual/content copy |
| Missing bitmap text / SVG text / filters | Not supported by rebuild capture; see [limitations.md](limitations.md) §3 |
| Content integrity gate fails despite high pixel score | Gate requires visible text/images/SVG/pseudo-element icons/references complete; read report details and fix missing content rather than tuning pixel score |

## 5. Diagnostic commands

```powershell
# Inspect the archive gate inputs
Get-Content jobs\<jobId>\archive.meta.json -Raw | ConvertFrom-Json | Select-Object -ExpandProperty warnings
Get-Content jobs\<jobId>\mirror\mirror-report.json -Raw | ConvertFrom-Json | Select-Object pass,pixelSimilarity,failures

# Compare two runs as JSON and filter summary
npm run kage -- compare <jobA> <jobB> --json

# Serve a job locally to visually inspect
npm run kage -- serve <jobId> --port 8123
```