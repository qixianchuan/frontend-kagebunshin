# Documentation (English)

> **English** | [简体中文](../README.md) · Project entry: [README.en.md](../../README.en.md) · [README.md (Chinese)](../../README.md)

This directory contains the maintained English documentation for the current codebase. The complete Chinese documentation set lives in `docs/` (numbered `01–121`); historical engineering records are intentionally kept in Chinese and are not translated round by round.

## Start here

1. **[Usage guide](usage.md)** — install, CLI/Web workflows, options, output layout, gate semantics, FAQ and boundaries.
2. **[Architecture overview](architecture.md)** — module map, mirror data flow, Web request flow, artifact contracts, test map, extension rules and known architecture follow-ups.
3. **[Limitations & boundaries](limitations.md)** — what works, what does not, gates and FAQ summary.
4. **[Real-site verification (Baidu)](real-site-test.md)** — measured 142/0 resources, 564 localized references, 100% pixel similarity, and the two fixes it triggered.
5. **[Project README (English)](../../README.en.md)** — overview, 30-second quick start and repository layout.

## Current recommended workflow (mirror route)

```powershell
npm install
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1
npm run kage -- serve <job-id> --port 8123      # open http://127.0.0.1:8123/
# Or: npm run web -> http://127.0.0.1:5173 (bare domains accepted)
```

Real-world verification (Baidu home page, Chrome 1440×900): **142 resources succeeded / 0 failed, 564 references localized, pixel similarity 100%** between original and local HTTP mirror. Full evidence (Chinese record): [docs/114](../../docs/114-第116轮真实站点落地实测与百度修复.md).

## Bilingual documentation policy (common GitHub practice)

- **Default README language stays primary**: `README.md` remains Chinese (the project's main working language) with a switcher at the top; `README.en.md` is the English sibling entry. Both files cross-link.
- **Keep both localized files in the same repository** rather than a separate orphan branch or wiki, so GitHub renders the default README, search indexes the content, and PR review can update translations together with code.
- **Naming convention**: `README.en.md` / `README.zh.md` style for root entries; `docs/en/` for maintained English docs. File paths and commands are never translated.
- **Translate maintained current docs, not every historical log**: the Chinese `docs/NN-*.md` files are immutable decision/experiment records; English maintenance focuses on current-entry documents (`README`, usage, architecture, limitations) so translation drift stays bounded.
- **Keep structure and commands parallel** across languages; code blocks, CLI flags, JSON keys and filenames stay identical.
- **State the source of truth**: if a translated page lags behind code, the code and the Chinese current record win; update both in the same PR when changing user-facing behavior.

## Chinese authoritative references

| Topic | Chinese doc | English companion |
|---|---|---|
| Full docs index & reading paths | [docs/README.md](../README.md) | this page |
| Usage guide | [docs/115](../115-第117轮使用指南-从URL到落地镜像.md) | [usage.md](usage.md) |
| Architecture overview | [docs/116](../116-第117轮架构总览与模块地图.md) | [architecture.md](architecture.md) |
| Limitations master list | [docs/22](../22-已知限制清单.md) | [limitations.md](limitations.md) |
| Real-site landing test (Baidu) | [docs/114](../114-第116轮真实站点落地实测与百度修复.md) | [real-site-test.md](real-site-test.md) |
| Changelog / decision history | [CHANGELOG.md](../../CHANGELOG.md) | — |

## Maintenance checklist for bilingual changes

1. When a user-facing command, output file, gate rule or boundary changes, update the Chinese doc and the corresponding `docs/en/` page in the same PR.
2. Keep language switchers at the top of `README.md`, `README.en.md`, `docs/README.md` and `docs/en/README.md`.
3. Run `npm run check-docs` (18/18, including English link/switch/orphan checks) plus `npm run typecheck:all` / targeted tests for code changes.

> Translation status: maintained alongside code as of round 123 (commit `c0bce9b`). Historical Chinese records `docs/01–121` remain available as originally written; see the Chinese [docs/README.md](../README.md) for the full numbered index.