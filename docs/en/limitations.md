# Limitations & Boundaries (English Summary)

> **English** | [简体中文](../22-已知限制清单.md)
> This is the maintained English companion to the full Chinese master list [docs/22](../22-已知限制清单.md). If anything differs, the Chinese master list and current code/tests are authoritative. Detailed verification, API and security behavior: [verification.md](verification.md) · [web-workbench.md](web-workbench.md) · [security.md](security.md).

## 1. What the project guarantees

- Given a **publicly reachable** URL, the default mirror route (`kage archive`) saves the rendered HTML, same-origin pages (within limits), CSS/images/fonts/JS resources, localized references and per-page visual verification artifacts.
- A mirror job passes only when **resource completeness + per-page visual verification** both pass (resources not failed/skipped, `failedDownload === 0`, every archived page with a source screenshot passes pixel similarity / broken-image / font / local request checks).
- Input accepts bare domains such as `www.baidu.com` (auto-prefixed with `https://`); protocol allowlist still rejects `file://`, `javascript:`, `ftp:`, `ws:` etc.

## 2. Mirror route boundaries

| Area | Current behavior / limit |
|---|---|
| Scripts & interaction | Executable scripts and inline `on*` handlers are **frozen by default** (the DOM snapshot was already rendered). `--keep-scripts` keeps them, but may double-inject and cannot replace remote APIs/login. |
| Pages & crawling | CLI default `--pages 1`, Web default 6 pages; limit 1–50 (`--pages` / `KAGE_ARCHIVE_MAX_PAGES`). Same-origin links discovered via `<a href>` BFS; default dedupe by `origin+pathname` (query/hash variants ignored unless `--keep-query` is set, which keys by `origin+pathname+search`; since round 130 parameters are sorted by name, stable for duplicate keys, and `--ignore-query-params` exact/trailing-`*` patterns are dropped; round 131 makes `--ignore-query-params` require `--keep-query` and errors instead of silently ignoring it). Unarchived same-origin links point back to origin with warnings. |
| Resource limit | CLI default 400 (`--assetLimit` not exposed on archive; see CLI options), Web default 800 assets (`KAGE_ARCHIVE_ASSET_LIMIT`, 1–5000). Resources over limit are marked `skipped` and fail the gate honestly. |
| Total byte budget (round 124) | `--max-bytes <size>` (CLI, B/KB/MB/GB with 1024 base and decimal floor), `ArchiveOptions.maxTotalBytes` / `ArchiveRequest.maxTotalBytes` (API), `KAGE_ARCHIVE_MAX_BYTES` (Web bytes, 0 = unlimited). CSS + resource bytes actually written share the budget; overflow is marked `skipped` / `超过总字节预算` and fails the resource gate. Current implementation still reads each response body before deciding whether to write; under a tight budget concurrent workers race for quota so kept assets may vary; over-budget CSS is not added to `cssLocalMap`. No per-type quotas, `Content-Length` pre-check/stream abort, meta-level totalBytes summary, or Web UI display yet. |
| Serving | Serve over HTTP (`kage serve` / Web preview). `file://` may break relative/ES module/font CORS behavior. |
| Visual verification | Pixel comparison threshold defaults to 90. Since round 120 `verifyMirror` also checks text content similarity (default 95, original content/page-N.json snapshot vs local mirror) and unlocalized remote dependencies (`remoteDeps` must be 0). Multi-page verification checks all archived pages with `pages[].shot`; default also captures and verifies a 375 mobile viewport (`extraShots` / `extraViewports`; old jobs without them only run legacy checks). Dynamic time, carousels, random content, Canvas/WebGL may differ slightly. |
| Shadow DOM | Round 120 captures **open** Shadow DOM and `adoptedStyleSheets` into Declarative Shadow DOM templates (`<template shadowrootmode="open">`) that render even with frozen scripts; nested shadow roots and `delegatesFocus` are preserved. **Closed shadow roots are not exposed by browsers and cannot be captured**; cross-origin stylesheets whose `cssRules` are unreadable are skipped. |
| Content similarity boundary | Content similarity compares normalized visible text (document + open shadow roots) via character-bigram Dice; it runs on the main viewport only (mobile viewport checks pixels/resources). Dynamic timestamps/random numbers/carousels can lower the score; tune with `--content-threshold`. |
| Network diagnostics | `xhr/fetch/eventsource/websocket/ping/beacon` and `other`-type requests are excluded from the resource gate; 204 or 2xx responses with `Content-Length: 0` (tracking pixels) are also ignored. 404/5xx and explicit HTML-referenced broken resources remain visible as failures. |
| Auth/anti-bot | Login, CAPTCHA, payment, search interactions and anti-bot pages are not bypassed or guaranteed. Public static content/styles only. Since round 121 preflight classifies common challenge pages (Cloudflare, Baidu security verification, Akamai, PerimeterX, DataDome, Imperva, Google sorry/reCAPTCHA, Aliyun slider; weak markers only on thin pages or 403/429/503) as `blockedBy="challenge"` with an explicit non-bypass message; custom WAF pages that miss markers are handled by later failures. No CAPTCHA or anti-bot is bypassed. |
| Multi-page discovery | Round 121 adds `--include/--exclude` pathname regexes, `--depth`, and same-origin `robots.txt`/`sitemap.xml` candidates (max 5 sitemaps, one index level, `--no-sitemap` disables); round 122 adds `--keep-query` to distinguish query variants (unarchived query links do not alias archived pages); round 124 adds archive resource total byte budget `--max-bytes`; round 130 adds parameter sorting (by name, stable) and `--ignore-query-params` (exact names or trailing-`*` prefix patterns, max 50, each ≤100 chars; recorded in `crawl.ignoredQueryParams`; round 131 requires pairing with `--keep-query`); round 132 adds shared `pageIdentityKey` (multi-page BFS extracted to `capture/page-frontier.ts`) and sitemap discovery `keepQuery`/`ignoreQueryParams` dedupe so equivalent query candidates merge at discovery time (default raw-href behavior unchanged); still missing: parameter value-level allow/deny rules, multi-level sitemapindex, whole-site (including HTML/screenshots) byte budget. |
| Archive comparison (`kage compare`, rounds 122/123/125/126) | Reads two completed mirror archives (`archive.meta.json`) locally — no browser, no network, no rebuild `out/` comparison: page added/removed/changed, text similarity from `content/page-N.json` snapshots (old archives report null/not comparable), asset added/removed/status changes and successful-file SHA1 changes, main-viewport screenshot visual similarity for every common page with both `shot` files (`pages[].visual`, `visualChanged`, `summary.pagesVisualChanged`) and per-width `extraShots` present on both sides (`pages[].extraVisuals`, any viewport <99.9 marks `visualChanged`), entry visual, and an HTML first-change preview when HTML hashes differ (`pages[].htmlChange`: first difference window/lengths, ≤260 chars per side with `…`, not a full HTML diff). Resource URLs are compared verbatim by default, so random beacon/version query URLs appear as added/removed noise; `--ignore-asset <regex>` / `ignoreAssetPatterns` excludes matching asset URLs (case-insensitive, counted in `summary.assetsIgnored`). Round 126 adds Web `GET /api/compare?a=&b=` (400 missing params, 404 unknown job, 409 missing archive, 422 compare error) and the home-screen "Compare two mirrors" panel (lists only completed S4 archive jobs, shown when at least two exist); round 127 adds repeatable `ignore=<regex>` params (max 20 rules, each ≤500 chars, invalid regex 400) passed to `ignoreAssetPatterns`, and an optional single ignore input in the panel (combine multiple patterns with `|`, remembered in browser localStorage only — not server-persisted; API GET URL length limits apply). No full HTML line/node diff or server-side ignore config. Adds `summary.changed`; CLI exit code stays 0. |
| Web queue / cancel | Round 121: serial FIFO queue by default (`KAGE_WEB_MAX_CONCURRENCY` 1–8), `POST /api/jobs/:id/cancel` cancels queued jobs immediately and running jobs cooperatively via `AbortSignal` (`failure.code="CANCELLED"`); cancellation is checked at preflight/archive/verify checkpoints, so an in-flight `page.goto`/screenshot/rebuild capture call is not interrupted instantly; half-written job directories are not deleted. |
| Web configuration & frontend (rounds 127–128) | Env vars are parsed once at startup in `packages/web/src/config.ts` (`parseWebConfig`/`envInt`/`runnerConfigFor`, safe fallbacks); no `.env`/config file/CLI override — restart required after changing env. The compare panel lives in `public/compare.js` (`window.KageCompare={render,init}`, loaded before `app.js`); `public/app.js` (788 lines) still hosts the other screens/SSE/review/download logic and can be split further. |
| Snapshot fidelity | Default frozen scripts means dynamic DOM changes after load are not replayed; animations/transitions are frozen before capture; lazy content that only appears after specific interactions may be missed. |

## 3. Rebuild route boundaries

- Output is clean editable static HTML + CSS (`out/`), text fidelity ~97% with flow enabled; pixel score is not a sole deliverability proof — the **content integrity gate** requires text/images/SVG/pseudo-element icons/references to be complete.
- Text baked into bitmap images cannot be captured; only explicit `aria-controls` collapse panels are captured/toggleable; hover/Tab/forms/interaction states are not captured.
- SVG shape primitives are supported (rect/circle/polygon/use/defs/clipPath/gradients/stop); SVG text, filters, patterns, `foreignObject` and CSS transforms remain unsupported/limited.
- Layout inference is heuristic (flex/absolute fallback); complex layouts may still differ, and absolute layout is an A/B control arm rather than a safe fallback.

## 4. Scoring & gates

- Rebuild score is visual + structure + region scoring with calibration; **content integrity gate** (version 2: occlusion-aware visible text, `data-pseudo` counted icons, SVG empty-shell detection, reference checks) must pass before a job is considered deliverable.
- Mirror score: no rebuild pixel score; gate = resource completeness + per-page/per-viewport visual verification + text content similarity + remote dependency audit (`mirror-report.json`).
- Unrecoverable regions (cross-origin ads etc.) are excluded from rebuild scoring to avoid coin-flip scores.

## 5. Security & operational limits

- SSRF protection: `checkAssetUrl` rejects private/loopback/metadata addresses by default; explicit trial mode (`KAGE_TRIAL_ALLOW_LOOPBACK=1` / `npm run web:trial`) only allows loopback, still blocking other private/metadata addresses.
- Web server: loopback bind by default; `/files/:id/*` strictly resolves inside the job directory; request body limited to 1 MB; job table LRU capped at 100 terminal jobs; job queue concurrency defaults to 1 (`KAGE_WEB_MAX_CONCURRENCY` 1–8).
- Tool directory/path safety: writes sanitize Windows-invalid characters/device names/long paths; archive writes and reference rewrites enforce path boundaries.
- Browser: local Chrome/Edge required (`npx playwright install chromium` if missing).

## 6. FAQ

- **Bare domain rejected?** Check for whitespace or unsupported protocol; `www.baidu.com`, `example.com/path`, `localhost:3000` are accepted since round 116; `not-a-url` is intentionally rejected.
- **Blank page when double-clicking `site/index.html`?** Use `kage serve <jobId>` / local HTTP.
- **Tracking pixels failing the gate?** 2xx `Content-Length: 0` / 204 responses are ignored since round 116; real 404/5xx failures still fail.
- **Need more pages?** Use `--pages N` (CLI) or `KAGE_ARCHIVE_MAX_PAGES` (Web).
- **Need editable output?** Use rebuild route (`kage all` / `kage build` / Web `mode=rebuild`), accepting lower fidelity and rebuild boundaries.
- **Need original interactions?** Try `--keep-scripts`, understanding double-injection and remote API limitations.

## 7. Full references

- Chinese master list: [docs/22-已知限制清单.md](../22-已知限制清单.md)
- Current scope table in project README: [README.en.md](../../README.en.md)
- Real-site verification and fixes: [docs/114 (Chinese)](../114-第116轮真实站点落地实测与百度修复.md) · [real-site-test.md](real-site-test.md)
- Usage details & FAQ: [usage.md](usage.md) · CLI flags: [cli-reference.md](cli-reference.md) · Troubleshooting: [troubleshooting.md](troubleshooting.md) · Security: [security.md](security.md)