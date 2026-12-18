# Artifact Contracts and Output Layout

> **English** | [简体中文](../README.md)
> This page documents the on-disk contract produced and consumed by the mirror route (`archive`), the verification report, and the comparison report. Type definitions live in `packages/core/src/artifacts/types.ts` and `packages/core/src/verify/archive-diff.ts`; all readers must use `@kage/core` (`readArchiveArtifact`, `summarizeArchive`, `diffArchives`) instead of re-parsing JSON ad hoc.

## 1. Mirror job directory

A mirror job lives under `<outRoot>/<timestamp>-<url-hash>/` (default `outRoot = jobs`):

```
site/                                  static site root served by `kage serve`
  index.html                           rendered entry page (scripts frozen by default, refs localized)
  <same-origin paths>                  mirrored CSS/JS/images/fonts keep URL path structure
  _ext/<sanitized-host>/<path>         cross-origin resources (host:port sanitized for Windows/NTFS)
archive.meta.json                      archive contract (see §2)
content/page-N.json                    normalized visible-text snapshot for page N (see §3)
shots/<width>.png                      original screenshot of entry page at capture viewport (e.g. 1440.png)
shots/<extraWidth>.png                 original extra-viewport screenshot of entry page (default 375.png)
shots/pages/page-N.png                 original main-viewport screenshot for page N (N >= 2)
shots/pages/page-N-<width>.png         original extra-viewport screenshot for page N
mirror/render.png                      local HTTP mirror render of the entry page
mirror/diff.png                        pixel diff heatmap original vs. mirror (entry)
mirror/mirror-report.json              verification report (see §4)
mirror/pages/page-N/render.png|diff.png          per-page mirror render/diff
mirror/viewports/<width>/page-N/render.png|diff.png  extra-viewport mirror render/diff
```

- Path collisions are de-duplicated with a content-hash suffix; cross-origin resources are namespaced under `_ext/<host>/` so different origins cannot overwrite each other.
- An unarchived same-origin link is rewritten back to the original origin with a warning; an archived link becomes a relative path inside `site/`.
- Serve the directory over HTTP (`kage serve <jobId>`) — `file://` breaks relative ES modules/font CORS.

## 2. `archive.meta.json`

Normalized by `artifacts/store.ts` on read. Key fields:

| Field | Meaning |
|---|---|
| `sourceUrl`, `finalUrl`, `title`, `capturedAt`, `htmlRel`, `htmlBytes`, `pageCount` | Entry metadata and entry HTML relative path |
| `entryShot` | Entry screenshot path relative to the job dir (normally `shots/1440.png` or `shots/<width>.png`) |
| `pages[]` | Archived pages: `requestedUrl`, `finalUrl`, `htmlRel`, `title`, `httpStatus`, `shot?`, `extraShots?: { width, shot }[]`, `content?: "content/page-N.json"` |
| `assets[]` | Resource entries: `url`, `kind`, `status: "ok" \| "fail" \| "skipped"`, `localPath?`, `error?`, `bytes?`, `attempts?` |
| `rewrite` | Counters: `totalRefs`, `failedDownload`, `htmlRewritten`, `htmlKeptRemote`, `cssFilesRewritten`, `anchors`, `anchorsLocalized`, `anchorsToOrigin`, `anchorsInjected` |
| `remoteDeps?` | `{ count, urls }` — remote URLs still referenced after rewriting (audited by the gate; URLs truncated to 50) |
| `crawl?` | Multi-page summary: `maxDepth` (`null` = unlimited), `sitemapSeeds`, `filterSkipped`, `depthSkipped`, `remaining`, `keepQuery?`, and `ignoredQueryParams?` (round 130; only written when `keepQuery` is true and the ignore pattern list is non-empty) |
| `byteBudget?` | Round 133: only present when `maxArchiveBytes` / `--max-archive-bytes` is set — `{ limit, usedBytes, skippedShots, skippedPages, skippedResources }`. `usedBytes` covers screenshots + page HTML + content snapshots + resources (with CSS-rewrite adjustment); it can exceed `limit` only when entry-page required bytes are force-preserved (accompanied by a warning). `skippedPages` equals the links left unarchived by the budget stop. Round 135: `ArchiveSummary.byteBudget` carries the same optional object to Web job JSON, `readArchiveArtifact` validates it via `parseArchiveByteBudget` (invalid/legacy values dropped without blocking recovery), and the result screen renders「归档预算」used/limit (+「已超出」when over) and「预算跳过」shots/pages/resources cards only when present. Round 136: the per-page reservation that produces `usedBytes` uses the HTML actually written (`keepScripts ? outer : stripExecutableScripts(outer)` + content snapshot), and the Web budget can be configured with `KAGE_ARCHIVE_TOTAL_BYTES` |
| `warnings[]` | Non-fatal issues (networkidle timeouts, unsettled page, screenshot failures, skipped filter/depth counts, over-budget CSS skips, …) |
| `cssLinks[]`, `inlineStyleCount`, `siteRoot: "site"`, `note` | Bookkeeping fields written by the archive writer |

Gate-relevant meanings:

- `status="fail"` or `"skipped"` in `assets[]` fails the resource completeness gate; a skipped resource is either beyond the resource count limit (`超过资源上限`) or beyond `maxTotalBytes` (`超过总字节预算`). Since round 134 the budget check happens while reading the response (Content-Length precheck / streaming cancel with `readResponseWithLimit`), so over-budget resources are not downloaded in full nor retried; concurrent workers still use the remaining quota at request start, while synchronous write reservation guarantees written bytes stay within budget.
- `rewrite.failedDownload` counts references whose download failed and would break the page;
- `remoteDeps.count > 0` fails the offline dependency audit: any reference left pointing at a remote URL after rewriting is a gate failure; legacy archives without `remoteDeps` fall back to `rewrite.htmlKeptRemote`.
- `crawl.keepQuery` records whether query strings were treated as part of page identity (round 122). Under `keepQuery`, query parameters are sorted by name (stable for duplicate keys) and patterns listed in `ignoreQueryParams` are dropped before comparison (round 130); `crawl.ignoredQueryParams` records those patterns when present.
- `pages[].content` is absent for legacy jobs (pre-round-120); comparisons then report text similarity as not comparable.

## 3. `content/page-N.json`

```json
{
  "version": 1,
  "text": "normalized visible text including open shadow roots ...",
  "original": {
    "text": "...",
    "stats": { "elements": 123, "images": 4, "links": 12, "shadowRoots": 1 }
  },
  "extractedAt": "2026-12-17T00:00:00.000Z"
}
```

Used by `verifyMirror` to compare original vs. mirror visible text (character-bigram Dice similarity) and by `diffArchives` for cross-run text comparison. Closed shadow roots and canvas pixels are not part of this snapshot.

## 4. `mirror/mirror-report.json`

Written by `verifyMirror`, consumed by `summarizeArchive` and `readArchiveArtifact` (`parseMirrorReport` validates untrusted JSON).

- **Top level (entry page):** `version: 1`, `pass`, `verified`, `checkedAt`, `htmlRel`, `sourceUrl?`, `width`, `height`, `pixelSimilarity`, `threshold`, `original`, `mirror`, `diffPixels`, `totalPixels`, `images`, `brokenImages`, `fontErrors`, `localFailedRequests`, `localFailedUrls[]`, `failures[]`, `mirrorShotRel`, `diffRel`;
- **Rounds 120+ additions:** `contentThreshold`, `content` (`{ verified, textSimilarity, threshold, originalTextLength, mirrorTextLength, original, mirror, missingSamples }`), `remoteDeps` (`{ count, urls }`);
- **`pages[]`:** `htmlRel`, `sourceUrl`, `pass`, `verified`, metrics as above, `mirrorShotRel`, `diffRel`, `failures[]`, `content?`, `extraViewports?[]`;
- **`extraViewports[]`:** `width`, `pass`, `verified`, `pixelSimilarity`, `original`, `mirror`, `diffPixels`, `totalPixels`, `images`, `brokenImages`, `fontErrors`, `localFailedRequests`, `localFailedUrls[]`, `failures[]`, `mirrorShotRel`, `diffRel`;
- **`failures[]`:** human-readable reasons; extra viewport failures are prefixed with `子视口 <width>px：…` in `pages[].failures` (and also appear in the viewport's own list).

A mirror job passes only when **all archived pages and their checked viewports** have `pass && verified`, the entry `content` check passes when a snapshot exists, `remoteDeps.count === 0`, and `archive.meta.json` has no failed/skipped resources. `summarizeArchive` aggregates this into `ArchiveSummary` (`gate.pass`, `gate.failures`, `contentSimilarity`, `contentThreshold`, `remoteDeps`, `viewportsChecked`, `viewportsPassed`, optional `byteBudget` from round 135, …) used by the Web workbench. `byteBudget` is omitted when no whole-archive budget was configured, so gates and summaries for legacy/unlimited archives are unchanged.

## 5. `ArchiveDiffReport` (`kage compare --json`, `GET /api/compare`)

Produced by `diffArchives(dirA, dirB, { ignoreAssetPatterns? })`; pure local read (no browser/network). Top-level shape:

```json
{
  "version": 1,
  "comparedAt": "2026-12-17T00:00:00.000Z",
  "a": { "dir": "...", "sourceUrl": "...", "title": "...", "capturedAt": "...", "pageCount": 1 },
  "b": { "dir": "...", "sourceUrl": "...", "title": "...", "capturedAt": "...", "pageCount": 1 },
  "sameSite": true,
  "summary": {
    "changed": true,
    "pagesAdded": [], "pagesRemoved": [], "pagesChanged": [], "pagesVisualChanged": [],
    "entryTextSimilarity": 100, "entryMissingSamples": [], "entryVisual": { "a": {}, "b": {}, "diffPixels": 0, "totalPixels": 1, "similarity": 100 },
    "assetsAdded": [], "assetsRemoved": [], "assetsChanged": [], "assetStatusChanged": [],
    "assetsIgnored": 0
  },
  "pages": [
    {
      "key": "https://site.test/", "htmlRel": "index.html", "url": "https://site.test/",
      "status": "changed | unchanged | added | removed",
      "aTitle": "...", "bTitle": "...", "titleChanged": false,
      "textSimilarity": 100, "missingSamples": [],
      "htmlChanged": true,
      "htmlChange": { "offset": 42, "removedLength": 5, "addedLength": 12, "before": "…", "after": "…" },
      "visual": { "a": {}, "b": {}, "diffPixels": 0, "totalPixels": 1, "similarity": 100 },
      "extraVisuals": [ { "width": 375, "visual": { "…": "…" }, "visualChanged": false } ],
      "visualChanged": false
    }
  ]
}
```

Rules to know:

- Pages are keyed by `finalUrl` without hash (fallback `url || htmlRel`); assets are keyed by full URL string.
- `status="changed"` when title changed, **or** main/any extra viewport similarity `< 99.9`, **or** text similarity `< 99.9` (when both content snapshots exist; otherwise falls back to HTML hash change).
- `summary.changed` is true when `!sameSite`, any page/asset added/removed/changed/status-changed, `pagesVisualChanged` non-empty, or entry visual similarity `< 99.9`.
- `htmlChange` is a bounded **first-difference preview** (longest common prefix/suffix; context 40 chars each side; window capped at 260 chars per side with `…` folding) — not a full line/node diff. Exported helper: `htmlChangePreview(a, b, context=40, maxLen=260)`.
- `ignoreAssetPatterns` (CLI `--ignore-asset`, API `ignore`) applies case-insensitive regexes to full asset URLs; matched URLs are excluded from all asset change lists and counted de-duplicated in `summary.assetsIgnored`. They do not affect page HTML/text/visual comparison.
- Old archives without `content/page-*.json` or `extraShots` simply omit those comparisons (text similarity `null` / `extraVisuals` absent); no fabricated 100% values.

## 6. Rebuild-route artifacts (brief)

`capture.json` (input snapshot + assets), `out/index.html` + `out/css/style.css` (or inline), `out/render.png`, `out/diff.png`, `out/report.json`, `out/kage.manifest.json`, `shots/1440.png`, `shots/375.png` (when captured), plus optional `design-system.json` (`kage tokens`) and `REBUILD.md` (`kage plan`). Rebuild artifacts are not compared by `kage compare`.

## 7. Related docs

- [verification.md](verification.md) — gate semantics and interpretation
- [usage.md](usage.md) — workflow and examples
- [cli-reference.md](cli-reference.md) — commands and flags
- Chinese contract sources: [docs/107](../107-第109轮镜像产物契约与架构边界收敛.md) · [docs/115](../115-第117轮使用指南-从URL到落地镜像.md) · [docs/120](../120-第122轮两次归档差异对比与查询参数多页.md) · [docs/123](../123-第125轮归档对比增强二-额外视口视觉与HTML差异摘要.md)