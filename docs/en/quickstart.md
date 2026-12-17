# Quick Start: Peel a Public Website into a Local Mirror

> **English** | [简体中文](../README.md) · Project entry: [README.en.md](../../README.en.md)
> Goal: give the tool one public URL (for example `www.baidu.com`) and get a locally served static copy of the page's **public style and content shell** (`site/` + `archive.meta.json` + verification evidence).

## 1. Prerequisites

- Node.js (the repository uses TypeScript + `tsx`; Node 24 is used in development).
- A local Chrome or Edge installation. If no browser binary is available, install Playwright's Chromium once:
  ```powershell
  npx playwright install chromium
  ```
- The commands below use PowerShell syntax (`npm run kage -- ...`); Linux/macOS shells work with the same arguments.
- Only archive pages you are authorized to copy. The tool does **not** bypass login, CAPTCHA, paywalls, or anti-bot challenges.

## 2. First mirror (CLI)

```powershell
# 0) Install dependencies from the repository root
npm install

# 1) Archive one public page (bare domains get https:// automatically)
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1

# 2) Serve the printed job id over local HTTP and open http://127.0.0.1:8123/
npm run kage -- serve 20261217021314-4b826844 --port 8123
```

Why HTTP and not `file://`: the mirror keeps relative URLs, ES modules and font CORS behavior; opening `site/index.html` directly often produces a blank or mis-styled page. Always use `kage serve <jobId>` or any local HTTP server.

### What the `archive` command prints

A successful run prints the job directory, title/HTTP status/HTML size, resource counts, reference rewrite counts, and mirror verification:

- `镜像校验 ✔ 通过` — visual + content + offline-dependency checks passed;
- `画面相似度 100%` — local HTTP mirror vs. original screenshot (default pixel threshold 90);
- `文字相似度 100%` — visible text Dice similarity vs. original content snapshot (default threshold 95);
- `视口 2/2` — default desktop viewport + 375px mobile viewport both verified;
- `破图 0/1`, `字体失败 0`, `本地请求失败 0` — diagnostics included in the report.

A failed check prints the first failure reasons and records them in `mirror/mirror-report.json`; the resource/content gates also surface in the Web workbench. See [verification.md](verification.md) for the full gate semantics.

## 3. Web workbench (optional, same engine)

```powershell
npm run web        # http://127.0.0.1:5173
```

Enter a URL (bare domains accepted), choose **mirror (archive, default)** or **rebuild**, and follow the progress screens. The workbench supports:

- serial FIFO queue by default (`KAGE_WEB_MAX_CONCURRENCY` 1–8) and cooperative task cancellation;
- preview/download of the result as a zip;
- comparing two completed mirror archives on the home screen (**Compare two mirrors** panel, round 126–128);
- an optional ignore-regex input for dynamic asset URLs (`hm.gif?rnd=`, `cdnversion=`, …), remembered in the browser.

Full API, environment variables and security boundaries: [web-workbench.md](web-workbench.md).

## 4. Compare two runs (change monitoring)

```powershell
npm run kage -- compare <jobA> <jobB>          # human-readable summary
npm run kage -- compare <jobA> <jobB> --json   # full report
npm run kage -- compare <jobA> <jobB> --ignore-asset "hm\.gif|cdnversion="
```

`compare` reads two completed mirror archives locally — no browser, no network. It reports pages added/removed/changed, text similarity, per-page main and extra-viewport screenshot similarity, resource changes, and an HTML first-change preview. Details and schema: [artifacts.md](artifacts.md) and [cli-reference.md](cli-reference.md).

## 5. Optional editable rebuild route

The mirror route is the default and recommended way to "peel off the visual shell". If you need clean editable HTML/CSS instead of an as-is copy:

```powershell
npm run kage -- all https://example.com/
```

The rebuild route captures geometry/computed styles and transpiles static HTML/CSS. It has lower fidelity (≈97% text, heuristic layout, no image-embedded text, limited SVG) and its own content integrity gate. Read [limitations.md](limitations.md) before choosing it.

## 6. When something goes wrong

1. Check `archive.meta.json` → `warnings[]` and `assets[]` (`status: fail | skipped`);
2. Check `mirror/mirror-report.json` → `failures[]`, `content.missingSamples`, `remoteDeps`;
3. Try `npm run kage -- serve <jobId>` and inspect the page over HTTP;
4. See [troubleshooting.md](troubleshooting.md) for symptom → cause → action tables.

## 7. Next reading

- [usage.md](usage.md) — workflows, artifacts, gates, FAQ
- [cli-reference.md](cli-reference.md) — all commands and flags
- [artifacts.md](artifacts.md) — JSON contracts
- [architecture.md](architecture.md) — module map and extension rules
- [limitations.md](limitations.md) — capability boundaries