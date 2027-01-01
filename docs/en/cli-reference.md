# CLI Reference

> **English** | [简体中文](../README.md)
> All commands are invoked through `npm run kage -- <command> [args] [options]` from the repository root (or directly with `tsx packages/core/src/cli.ts`). Run `npm run kage -- help` to print the built-in help text; this page documents the same surface in more detail.

## 1. Global conventions

- **Unknown flags are rejected** (`findUnknownFlags` at the CLI entry) instead of being silently ignored — a typo such as `--tokenz` fails loudly.
- **Bare domains** such as `www.baidu.com` are normalized to `https://www.baidu.com/` by `checkCaptureUrl`. Inputs with a disallowed scheme (`file:`, `javascript:`, `ftp:`, `ws:`, …) are rejected.
- **Boolean flags** (`--no-verify`, `--keep-scripts`, `--keep-query`, `--no-sitemap`, `--json`, `--help`, `--tokens`, `--flow`) do not consume the next positional argument; `--tokens` and `--flow` also accept explicit `true|false`. Value flags include `--ignore-query-params <names>` (round 130; comma-separated parameter names, exact names or trailing-`*` prefix patterns such as `utm_*,spm`).
- **Value flags always require a value**; a missing value produces an actionable error instead of swallowing the following URL.
- Commands throw on invalid input and exit non-zero. **`compare` is the exception**: it exits 0 even when differences are found — read `summary.changed` from `--json` output for monitoring scripts.
- Job references accept the job id, `latest` (where supported), or a job directory path as resolved by the shared job resolver. `--out <dir>` changes the jobs root (default `jobs`).

## 2. Commands overview

| Command | Purpose | Primary output |
|---|---|---|
| `capture <url>` | Rebuild-route capture: rendered DOM/style/geometry snapshot, screenshots, assets | `jobs/<id>/capture.json`, `shots/`, `assets/` |
| `archive <url>` | **Mirror route (default)**: rendered outerHTML + localized resources + per-page visual/content verification | `site/`, `archive.meta.json`, `content/`, `shots/`, `mirror/` |
| `compare <jobA> <jobB>` | Local-only diff of two completed mirror archives (change monitoring) | Human summary or `--json` `ArchiveDiffReport` |
| `serve <jobDir\|latest>` | Serve a mirror `site/` or rebuild `out/` over local HTTP | HTTP server (default port 8080) |
| `diff <baseJob> <rebuiltJob>` | Gap report: archive reference vs. rebuilt output (what was lost) | Printed report |
| `health [--url <url>]` | Live fidelity check against the original site | Printed health report |
| `build [job\|latest]` | Transpile a captured job into static HTML/CSS | `out/index.html`, `out/css/` or inline CSS |
| `build-mobile [job\|latest]` | Mobile rebuild from `capture-mobile.json` | `out-mobile/` |
| `tokens [job\|latest]` | Extract a design token system from `capture.json` | `design-system.json` |
| `plan <jobDir>` | Generate a rebuild blueprint | `REBUILD.md` |
| `all <url>` | One-shot rebuild route: preflight → capture → transpile → verify | `capture.json`, `out/`, `shots/` |
| `help` | Print CLI help | stdout |

## 3. `archive` — mirror route

```powershell
npm run kage -- archive <url> [options]
```

| Option | Default | Meaning |
|---|---|---|
| `--out <dir>` | `jobs` | Jobs root; artifacts land in `<dir>/<timestamp>-<hash>/` |
| `--channel chrome\|msedge` | bundled Chromium | Use a locally installed browser instead of Playwright Chromium |
| `--viewport <WxH>` | `1440x900` | Main capture/verification viewport (`W` and `H` positive integers) |
| `--settle <ms>` | `700` | Extra stable-wait floor after page load/lazy-load scroll |
| `--pages <n>` | `1` | Same-origin multi-page limit, integer 1–50 |
| `--include <regex>` | none | Only crawl same-origin links whose **pathname** matches (case-insensitive; invalid regex fails early) |
| `--exclude <regex>` | none | Skip same-origin links whose pathname matches (takes precedence over include) |
| `--depth <n>` | unlimited | Maximum link depth from the entry page (entry = 0, its links = 1; 0–50) |
| `--no-sitemap` | sitemap enabled when `--pages > 1` | Do not add same-origin `robots.txt` / `sitemap.xml` candidates |
| `--keep-query` | off | Dedupe/navigation-localization distinguishes query strings (`origin+pathname+search`); since round 130 parameters are sorted by name (stable for duplicate keys) before comparison, and since round 132 sitemap candidates use the same page identity key for query-aware dedupe. Default dedupes by `origin+pathname` and ignores query |
| `--ignore-query-params <names>` | — | Round 130: under `--keep-query`, ignore comma-separated query parameter names before identity comparison and navigation localization; exact names or trailing-`*` prefix patterns (`utm_*,spm`); each ≤100 chars, max 50 patterns; no lone `*` or inner wildcard; recorded in `archive.meta.json` → `crawl.ignoredQueryParams`. Round 131: requires `--keep-query`; passing it alone exits 1 with `--ignore-query-params 需要与 --keep-query 一起使用` before any preflight request |
| `--max-bytes <size>` | unlimited | Total **written** bytes budget for CSS + resources (`10MB`, `512KB`, `1048576`; 1024-based, decimal floor). Overflow resources become `skipped` / `超过总字节预算` and fail the resource gate. Since round 134, downloads pass the remaining budget as a per-request cap: oversized `Content-Length` responses are skipped without reading the body, chunked bodies are cancelled once they exceed the quota, and over-budget skips are not retried |
| `--max-archive-bytes <size>` | unlimited | Round 133: whole-archive written-bytes budget covering `shots/ + content/ + site/` (screenshots, content snapshots, page HTML, CSS/resources; excludes `archive.meta.json` and verify reports). Positive integer bytes (`50MB`, `2GB`, `1048576`; 1024-based). Entry-page HTML/content are always preserved; optional output is skipped by remaining budget with warnings and `byteBudget` metadata (`limit`, `usedBytes`, `skippedShots`, `skippedPages`, `skippedResources`). With `--max-bytes` both caps apply to resources |
| `--max-type-assets <type=n,...>` | unlimited | Round 141: per-type asset quotas, e.g. `image=20,font=4` (types `image` / `font` / `style` / `script` / `media` / `other`; classified by URL extension first, then by collected `kind`). Each type processes at most N assets (external CSS counts toward `style`; attempted downloads count, failures included); overflow becomes `skipped` / `超过类型配额（type）` and does **not** consume the total `assetLimit`. Validated before preflight (unknown/duplicate types, missing value, `0`/fractional/negative numbers fail fast); the archive summary prints `类型配额 …：跳过 N 个`. Library: `ArchiveOptions.maxAssetsByType` / `ArchiveRequest.maxAssetsByType` |
| `--max-assets <n>` | `400` | Round 144: total number of resources downloaded per archive (integer 1–5000; same upper bound as `KAGE_ARCHIVE_ASSET_LIMIT` and the Web job-level `assetLimit`). Overflow becomes `skipped` / `超过资源上限` and fails the resource gate. Validated **before** preflight — missing value, `0`, `5001`, negative, fractional or non-numeric input exits 1 without any network request and without creating a job directory. Both `--max-assets 300` and `--max-assets=300` work. Library: `ArchiveOptions.assetLimit` / `ArchiveRequest.assetLimit` |
| `--keep-scripts` | off (scripts frozen) | Keep original `<script>` and inline `on*` handlers. May double-inject; remote APIs/login still do not work |
| `--verify-viewports <list\|off>` | `375` | Extra viewport widths captured and verified for every archived page, comma-separated (e.g. `375,768`); `off`/`none` disables |
| `--content-threshold <0-100>` | `95` | Visible-text similarity threshold for the mirror content gate |
| `--no-verify` | off | Skip original-vs-mirror verification and extra viewports (resource archive only) |

Notes:

- `archive` runs preflight first; common **challenge pages** (Cloudflare, Baidu security verification, Akamai, PerimeterX, DataDome, Imperva, Google sorry/reCAPTCHA, Aliyun slider, …) abort early. Ordinary HTTP error pages are archived but flagged with warnings.
- Round 144 exposes that cap as `--max-assets` (1–5000, default 400), while Web still defaults to 800 (`KAGE_ARCHIVE_ASSET_LIMIT`). Round 141 adds per-type caps via `--max-type-assets` (independent of the total `assetLimit`). Flags accept both `--flag value` and `--flag=value` since round 144.
- Pixel threshold (`verifyMirror` option `threshold`) is not a CLI flag on `archive`; default is 90.
- Exit-code semantics: process exits 0 after archiving even if the mirror gate fails, and prints the failures; CI/automation should inspect `mirror/mirror-report.json` or `archive.meta.json` (`assets[]`), or use the Web job `gate.pass`.

## 4. `compare` — two-archive diff

```powershell
npm run kage -- compare <jobA> <jobB> [--out <jobsRoot>] [--json] [--ignore-asset <regex>]
```

| Option | Meaning |
|---|---|
| `--out <dir>` | Jobs root where `<jobA>` / `<jobB>` are resolved (default `jobs`) |
| `--json` | Print the full `ArchiveDiffReport` JSON |
| `--ignore-asset <regex>` | Ignore asset URLs matching this case-insensitive regex in added/removed/changed/status comparison (`a\|b` combines patterns); matched URLs are counted in `summary.assetsIgnored` |

No browser or network access is used. See [artifacts.md](artifacts.md) §4 for the report fields and [usage.md](usage.md) for workflow notes.

## 5. `serve` — local preview

```powershell
npm run kage -- serve <jobDir|latest> [--port 8080] [--entry index.html] [--out <jobsRoot>]
```

- Accepts a job id / `latest` / job directory, or directly a `site/` or `out/` directory.
- `--port` accepts 0–65535 (default 8080; `0` asks the OS for a free port).
- `--entry` overrides the entry HTML filename inside the served root.
- Serves files over HTTP only; do not open mirror pages with `file://`.

## 6. Rebuild-route commands

| Command | Key options | Output |
|---|---|---|
| `capture <url>` | `--out`, `--channel`, `--viewport`, `--mobile <WxH>` (default `375x812`), `--settle` | `capture.json`, `shots/`, `assets/` |
| `build [job\|latest]` | `--css file\|inline` (default `file`), `--css-dir <name>` (default `css`), `--name <file>`, `--layout flex\|absolute` (default `flex`), `--flow [true\|false]` (default on), `--tokens` (default off), `--no-verify` | `out/index.html`, CSS, optionally `render.png` / `diff.png` / report |
| `build-mobile [job\|latest]` | Same build options; reads `capture-mobile.json` | `out-mobile/` |
| `tokens [job\|latest]` | `--out` | `design-system.json` |
| `plan <jobDir>` | `--out` | `REBUILD.md` |
| `all <url>` | Capture + build + verify in one step (preflight must pass) | `capture.json`, `out/`, `shots/` |
| `diff <baseJob> <rebuiltJob>` | `--base-html <rel>`, `--rebuilt-entry <rel>` | Printed gap report |
| `health [--url <url>]` | `--url <url>` for a single site or `--sites <file>` (default `fixtures/regression.json`) | Printed fidelity report |

> The rebuild route is an optional secondary path. Its output has clean editable HTML/CSS but lower fidelity than the mirror route — see [limitations.md](limitations.md) §3.

## 7. Examples

```powershell
# Default mirror, single page, local Chrome
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1

# Multi-page with path filters, depth limit and query variants
npm run kage -- archive https://docs.example.com/ --pages 10 --include "^/guide/" --exclude "legacy|admin" --depth 2 --keep-query --ignore-query-params "utm_*,spm"

# Resource budget and stricter text threshold
npm run kage -- archive https://example.com/ --max-bytes 20MB --content-threshold 97 --verify-viewports 375,768

# Whole-archive budget: cap screenshots + content + HTML + resources
npm run kage -- archive https://example.com/ --pages 5 --max-archive-bytes 50MB
npm run kage -- archive https://example.com/ --max-type-assets image=20,font=4   # per-type asset quotas

# Compare two runs and ignore beacon/version query noise
npm run kage -- compare job-a job-b --ignore-asset "hm\.gif|cdnversion=" --json

# Serve the latest mirror job
npm run kage -- serve latest --port 8123

# Editable rebuild route
npm run kage -- all https://example.com/

# Live fidelity health check for one URL
npm run kage -- health --url https://example.com
```