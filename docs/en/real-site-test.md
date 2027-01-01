# Real-site Verification: Baidu Home Page & Fixes (Round 116)

## 2026-12-26: three independent live samples

Chrome, one page, frozen scripts, no sitemap, 180 assets, 24 MiB. Normal verification measured 100% at both 1440 and 375 px and 100% entry text for each sample. Live captures are not fixed fixtures. Separate replay blocked nonlocal requests and service workers.

- https://example.com/ passed before and after (0 assets).
- https://docs.python.org/3/tutorial/index.html changed from failed to passed (8 OK, 0 failed) after excluding navigation links. Both static samples loaded without external requests, but tested outbound links required network access.
- https://vuejs.org/ still failed (131 OK, 1 failed). No third-party script remained. /vp-icons.css returned HTTP 200 with zero bytes and was blocked during offline replay. A zero-width image had no src. Search and mobile menu clicks showed no visible expansion with scripts frozen.

Local synthetic run (2026-12-26; not a public-site benchmark): 10 pages, 1000 one-pixel PNGs, 500 text blocks per page, primary viewport only. All images matched byte-for-byte in 67.07 s; sampled Node RSS peaked at 166.3 MiB excluding Chromium. The separate 1024 × 128 KiB download run peaked at five concurrent requests and 35.48 MiB/s average throughput. With a 16 MiB budget, 129 requests yielded 128 saved files.

> **English** | [简体中文](../114-第116轮真实站点落地实测与百度修复.md)
> Question answered: can we pass a real URL such as `www.baidu.com` and peel off the site's public visual shell? **Yes** — after two fixes made during this real test: bare-domain normalization and ignoring empty tracking-beacon responses.

## 1. Measured result

Command:

```powershell
npm run kage -- archive www.baidu.com --out .test-tmp/r116-baidu2 --channel chrome --pages 1
```

Job: `.test-tmp/r116-baidu2/20261217021314-4b826844`

- Input `www.baidu.com` normalized to `https://www.baidu.com/`;
- Title “百度一下，你就知道”, HTTP 200, HTML 15 KB;
- Resources: **142 ok / 0 failed / 0 skipped**; `site/` has **143 files, 1.19 MB**;
- Reference rewrite: **564 references, all localized** (82 recursively rewritten CSS files);
- Navigation links: 17 total → 1 openable locally / 4 same-origin unarchived pages linked back to origin (single-page archive by design);
- Local HTTP mirror vs. original pixel check: **100% similarity**, 0 diff pixels, 0/1 broken images, 0 font errors, 0 local failed requests;
- `shots/1440.png` 25,335 B, `mirror/render.png` 25,335 B, `mirror/diff.png` 30,390 B;
- Serve with `npm run kage -- serve 20261217021314-4b826844 --port 8123`.

## 2. Two real issues found and fixed

### 2.1 Bare-domain input (`www.baidu.com`) was rejected

`checkCaptureUrl` previously required a scheme. Fix (`packages/core/src/util/url.ts`): `looksLikeBareHost` adds `https://` only when input has no whitespace, no `scheme://`, not a known no-slash scheme (`javascript:/data:/file:/mailto:/tel:/blob:/about:/chrome:/ftp:/ws:/wss:`), and the host part looks like a domain / `localhost` / IPv4 (port/path allowed). Security allowlist unchanged; `not-a-url` is still rejected.

### 2.2 Tracking pixels failed the resource gate (15 failures)

First run: 142 ok / **15 failed** while visual similarity was already 100%. All failures were script-created beacons such as `https://nsclick.baidu.com/v.gif?...` returning HTTP 200, `image/gif`, `Content-Length: 0`. Fix (`capture/archive-resources.ts` + `capture/archive.ts`): `isIgnorableEmptyResponse(status, headers)` treats `204` or 2xx with `Content-Length: 0` as ignorable; the network listener skips them before adding to the resource list. 404/5xx and explicit HTML-referenced resources remain visible as failures.

After fixes: **142 ok / 0 failed / 0 skipped**, visual gate 100%.

## 3. What is and is not landed

- **Landed**: public rendered DOM/CSS/images/fonts/text shell, localized references, local HTTP serving, per-page visual proof.
- **Not promised**: login, CAPTCHA, payment, search suggestions, remote APIs, anti-bot pages; default frozen scripts means dynamic interactions are not replayed (`--keep-scripts` can keep scripts, with double-injection risk and still no remote service replacement).
- Multi-page crawling is opt-in (`--pages N`; Web default 6 pages); default dedupe ignores query/hash variants unless `--keep-query` is set (round 130 adds name-sorted query normalization and `--ignore-query-params` exact/trailing-`*` ignore patterns; round 131 requires pairing `--ignore-query-params` with `--keep-query`; round 132 makes sitemap candidates share the same page identity key for query-aware dedupe under `keepQuery`; round 133 adds whole-archive `--max-archive-bytes` / `maxArchiveBytes` budget with entry-page priority and `byteBudget` metadata; round 134 adds streaming budget early-stop for resource/CSS bodies via `readResponseWithLimit`).
- Round 120 later added the content consistency gate (visible text Dice similarity), multi-viewport verification (375 mobile) and Shadow DOM capture; the same Baidu mirror then measured **text similarity 100% and viewports 2/2** (see [docs/118](../118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md)).

## 4. Tests & evidence

- Tests added in existing files: `cssurl-url.test.ts` (bare-domain normalization) and `archive-resources.test.ts` (empty-response predicate).
- Current full suite: **1293 tests / 126 files**; `check-docs` 18/18; `typecheck:all` green.
- Chinese full record with all numbers and fixes: [docs/114](../114-第116轮真实站点落地实测与百度修复.md) · content/multi-viewport follow-up: [docs/118](../118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md).
- Usage guide: [usage.md](usage.md) · Verification: [verification.md](verification.md) · Boundaries: [limitations.md](limitations.md).