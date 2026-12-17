# Security, Safety and Legal Boundaries

> **English** | [简体中文](../README.md)
> The tool fetches arbitrary public URLs with a real browser and writes mirrored resources to disk. This page describes the guardrails in the code, what they do not cover, and how to operate the tool safely.

## 1. Authorization and legal use

- **Only process pages you have the right to copy.** Mirroring saves third-party HTML/CSS/images/fonts/text. Respect copyright, terms of service, robots directives and applicable law.
- The tool does **not** bypass login walls, paywalls, CAPTCHAs, anti-bot challenges, geoblocking or DRM. Preflight recognizes common challenge pages (Cloudflare, Baidu security verification, Akamai, PerimeterX, DataDome, Imperva, Google sorry/reCAPTCHA, Aliyun slider, etc.) and reports them as `blockedBy: "challenge"` without attempting to bypass.
- The archive route freezes executable scripts by default to avoid re-running page code (beacons, duplicate DOM injection) in the saved copy. `--keep-scripts` / `ArchiveOptions.keepScripts: true` is an explicit opt-in risk.

## 2. URL and network guardrails (SSRF)

- **Protocol allowlist:** only `http:` and `https:` are accepted. `file:`, `javascript:`, `ftp:`, `ws:`, `wss:` and similar schemes are rejected by `checkCaptureUrl` and the asset URL guard (`checkAssetUrl`).
- **Bare-domain normalization:** inputs without a scheme such as `www.baidu.com` get `https://` only when they look like a domain / `localhost` / IPv4 and contain no whitespace or known non-HTTP scheme. `not-a-url` is rejected.
- **Private / internal targets blocked by default:** loopback, RFC1918 private ranges, link-local/metadata endpoints and other non-public addresses are rejected before launching the browser and again for every resource fetch.
- **Authorized local trial only:** setting `KAGE_TRIAL_ALLOW_LOOPBACK=1` (or running `npm run trial:r84` + `npm run web:trial`) adds **loopback only**; other private/metadata addresses remain blocked.
- **Resource fetch scope:** assets are downloaded after URL validation, with retry for transient errors and explicit failure accounting; `xhr/fetch/beacon/websocket` traffic is excluded from the resource graph.

## 3. Filesystem and path safety

- Mirror writes sanitize Windows-invalid characters, reserved device names and overly long paths; cross-origin resources are placed under `_ext/<sanitized-host>/` and path collisions receive hash suffixes.
- All artifact reads resolve strictly inside the job directory (`isInsideDir` / `strictRelPath` / `safeResolve`); crafted `archive.meta.json` paths cannot escape the job dir.
- Web `/files/:id/*` requires a valid strict job id (`^\d{14}-[0-9a-f]{8}$`) before reading disk; encoded path traversal attempts return `400`/`403`.
- Task directories from interrupted or cancelled jobs are left on disk for inspection; the server does not auto-resume them.

## 4. Web workbench security model

- **Local only, no authentication:** the server binds to `127.0.0.1` by default and provides no login, token or CSRF protection. Do not expose it on a public network or share the port with untrusted users.
- **Request limits:** JSON bodies are limited to 1 MB; unknown or invalid inputs return explicit `400`/`404`/`409`/`422` responses.
- **Regex inputs:** `--include` / `--exclude` pathname patterns and compare `ignore` patterns are validated; compare `ignore` accepts at most 20 rules, each ≤ 500 characters, invalid regex returns `400`. `--max-bytes` accepts only positive safe integers after unit parsing.
- **Memory bounds:** in-memory job table is capped (evicts only terminal jobs beyond 100); SSE event buffer keeps at most 500 events per job.
- **Static frontend:** server-provided data is rendered with `textContent` / DOM nodes, not concatenated `innerHTML`. No build step or third-party frontend dependencies.

## 5. Resource and availability limits

| Guard | Default / control |
|---|---|
| Asset count | CLI/library default 400 (`ArchiveOptions.assetLimit`); Web default 800 (`KAGE_ARCHIVE_ASSET_LIMIT`, 1–5000) |
| Written bytes budget | Unlimited unless `--max-bytes` / `maxTotalBytes` / `KAGE_ARCHIVE_MAX_BYTES`; overflow marked `skipped` (`超过总字节预算`) and fails the resource gate |
| Pages | CLI default 1, Web default 6; 1–50 (`--pages` / `KAGE_ARCHIVE_MAX_PAGES`) |
| Sitemap fetch | up to 5 same-origin sitemaps, 2 MB / 5 s per fetch, HTML URLs only |
| Web concurrency | Serial by default (`KAGE_WEB_MAX_CONCURRENCY` 1–8) to avoid launching many Chromium instances |
| Cancellation | Cooperative `AbortSignal` at preflight/archive/verify checkpoints; in-flight browser calls finish first; half-written dirs kept |

## 6. Known security boundaries

- Local browser automation runs page JavaScript before freezing the snapshot: a malicious page could attempt browser exploits or local network probing (partially blocked by SSRF checks). Only archive sites you trust.
- Mirror copies retain original page content (including text/images/branding); you are responsible for how you store, publish or redistribute them.
- Scripts are frozen by default; `--keep-scripts` reintroduces original script execution in the local copy — use only for trusted pages.
- No content sanitization for malware/phishing: the archive is a raw public visual/content copy, not a cleaned publishing pipeline.
- Web compare and mirror routes read local artifacts only; they do not accept remote archive directories.

## 7. Related docs

- [limitations.md](limitations.md) — capability boundaries
- [web-workbench.md](web-workbench.md) — env vars and API behavior
- [troubleshooting.md](troubleshooting.md) — failure handling
- Chinese authoritative list: [docs/22](../22-已知限制清单.md)