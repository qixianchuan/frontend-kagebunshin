# Documentation (English)

> **English** | [简体中文](../README.md) · Project entry: [README.en.md](../../README.en.md) · [README.md (Chinese)](../../README.md)

This directory is the maintained English documentation hub for the current codebase (round 143, after code commit `9bbcf61`). The complete Chinese documentation set lives in `docs/` (numbered `01–141`, including immutable historical engineering records); this English set covers the current user-facing and maintainer-facing surface: **13 English guides + this hub**.

## Start here by goal

| Goal | Read |
|---|---|
| Run the tool for the first time | [quickstart.md](quickstart.md) |
| Look up a CLI command or flag | [cli-reference.md](cli-reference.md) |
| Understand workflows, options, gates and FAQ | [usage.md](usage.md) |
| Use or operate the Web workbench / HTTP API / env vars | [web-workbench.md](web-workbench.md) |
| Inspect JSON artifacts (`archive.meta.json`, reports) | [artifacts.md](artifacts.md) |
| Understand what “landed successfully” means | [verification.md](verification.md) |
| Fix a failure or unexpected result | [troubleshooting.md](troubleshooting.md) |
| Know capability limits before choosing a route | [limitations.md](limitations.md) |
| Review security, SSRF and legal boundaries | [security.md](security.md) |
| Modify the codebase, tests or docs | [development.md](development.md) |
| Understand modules, data flow and extension rules | [architecture.md](architecture.md) |
| See measured real-site evidence (Baidu) | [real-site-test.md](real-site-test.md) |
| See recent round highlights and commits | [release-history.md](release-history.md) |
| Project overview / 30-second quick start | [README.en.md](../../README.en.md) |

## Recommended reading paths

- **New user (5 minutes):** [quickstart.md](quickstart.md) → [limitations.md](limitations.md) → [troubleshooting.md](troubleshooting.md) when something fails.
- **Daily operator / CI:** [cli-reference.md](cli-reference.md) → [verification.md](verification.md) → [artifacts.md](artifacts.md).
- **Web workbench user:** [web-workbench.md](web-workbench.md) → [troubleshooting.md](troubleshooting.md) §3.
- **Maintainer:** [architecture.md](architecture.md) → [development.md](development.md) → [artifacts.md](artifacts.md) → relevant Chinese records.
- **Security reviewer:** [security.md](security.md) → [web-workbench.md](web-workbench.md) → [limitations.md](limitations.md) §5.

## Current recommended workflow (mirror route)

```powershell
npm install
npm run kage -- archive www.baidu.com --out .test-tmp/baidu --channel chrome --pages 1
npm run kage -- serve <job-id> --port 8123      # open http://127.0.0.1:8123/
# Or: npm run web -> http://127.0.0.1:5173 (bare domains accepted)
```

Measured Baidu home page result (Chrome 1440×900 + mobile 375×812): **142 resources succeeded / 0 failed, 564 references localized, pixel similarity 100%, text similarity 100%, viewports 2/2 passed**. See [real-site-test.md](real-site-test.md) and the Chinese full record [docs/114](../114-第116轮真实站点落地实测与百度修复.md) / [docs/118](../118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md).

## English documentation index

| Document | What it covers |
|---|---|
| [quickstart.md](quickstart.md) | Prerequisites, first mirror, serve, Web workbench, compare, optional rebuild, next steps |
| [usage.md](usage.md) | Workflows, common CLI options, artifact layout, gate semantics, FAQ, route comparison |
| [cli-reference.md](cli-reference.md) | All commands (`archive`, `compare`, `serve`, `capture`, `build`, `all`, `diff`, `health`, `tokens`, `plan`), archive/compare/serve/rebuild options, examples |
| [web-workbench.md](web-workbench.md) | Workbench screens, job statuses, queue/cancel, HTTP API reference, environment variables, security/restore limits |
| [artifacts.md](artifacts.md) | Mirror job tree, `archive.meta.json`, `content/page-N.json`, `mirror-report.json`, `ArchiveDiffReport`, rebuild outputs |
| [verification.md](verification.md) | Mirror gate checklist (resources + remoteDeps + visual + multi-viewport + text), report interpretation, tuning flags, rebuild gate difference |
| [troubleshooting.md](troubleshooting.md) | Symptom → cause → action tables for CLI/archiving, compare, Web workbench and rebuild |
| [limitations.md](limitations.md) | Guaranteed capabilities and boundaries for mirror, compare, Web, rebuild, security and FAQ |
| [security.md](security.md) | Legal/authorization, URL/protocol/SSRF guardrails, filesystem safety, Web security model, resource limits, residual risks |
| [development.md](development.md) | Repository layout, scripts, test map/structure guards, documentation governance, conventions |
| [architecture.md](architecture.md) | Module map, mirror pipeline data flow, Web request flow, test map, extension rules, follow-ups |
| [real-site-test.md](real-site-test.md) | Measured Baidu verification, root causes/fixes (bare domain, empty beacons), evidence |
| [release-history.md](release-history.md) | Current baseline and highlights of rounds 103–143 with recent commit hashes |

## Bilingual documentation policy (common GitHub practice)

- **Default README language stays primary**: `README.md` remains Chinese (the project's main working language) with a switcher at the top; `README.en.md` is the English sibling entry. Both files cross-link.
- **Keep both localized files in the same repository** rather than an orphan branch or wiki, so GitHub renders the default README, search indexes content, and PR review can update translations together with code.
- **Naming convention**: `README.en.md` for the root English entry; `docs/en/` for maintained English docs. File paths, CLI flags, JSON keys and commands are never translated.
- **Translate maintained current docs, not every historical log**: Chinese `docs/NN-*.md` are immutable decision/experiment records; English maintenance covers current-entry docs so translation drift stays bounded.
- **Source of truth**: if a translated page lags behind code, the code and Chinese current record win; update both in the same change when user-facing behavior changes.
- **Language switchers** are kept on the five paired entry docs: [README](../../README.en.md) ↔ [README.md](../../README.md), [docs/en/README.md](README.md) ↔ [docs/README.md](../README.md), `usage`, `architecture`, `limitations`, `real-site-test`.

## Chinese authoritative references

| Topic | Chinese doc | English companion |
|---|---|---|
| Full docs index & reading paths | [docs/README.md](../README.md) | this hub |
| Usage guide | [docs/115](../115-第117轮使用指南-从URL到落地镜像.md) | [usage.md](usage.md) |
| Architecture overview | [docs/116](../116-第117轮架构总览与模块地图.md) | [architecture.md](architecture.md) |
| Limitations master list | [docs/22](../22-已知限制清单.md) | [limitations.md](limitations.md) |
| Real-site landing test (Baidu) | [docs/114](../114-第116轮真实站点落地实测与百度修复.md) | [real-site-test.md](real-site-test.md) |
| Content gate / multi-viewport / Shadow DOM | [docs/118](../118-第120轮镜像内容完整性-多视口校验与ShadowDOM采集.md) | [verification.md](verification.md) |
| Multi-page / queue / challenge detection | [docs/119](../119-第121轮多页发现增强-任务队列取消-挑战页识别.md) | [web-workbench.md](web-workbench.md) |
| Compare & query multi-page | [docs/120](../120-第122轮两次归档差异对比与查询参数多页.md) · [docs/121](../121-第123轮归档对比增强-逐页截图视觉与资源忽略规则.md) · [docs/123](../123-第125轮归档对比增强二-额外视口视觉与HTML差异摘要.md) | [artifacts.md](artifacts.md) · [cli-reference.md](cli-reference.md) |
| Resource byte budget | [docs/122](../122-第124轮归档资源总字节预算-max-bytes.md) | [verification.md](verification.md) · [web-workbench.md](web-workbench.md) |
| Web compare / config / frontend split | [docs/124](../124-第126轮Web任务对比-API与工作台对比面板.md) · [docs/125](../125-第127轮Web配置集中化与对比忽略规则.md) · [docs/126](../126-第128轮前端拆分-对比面板独立compare.js.md) | [web-workbench.md](web-workbench.md) · [architecture.md](architecture.md) |
| Query params normalization / ignore rules, round 131 review fixes, round 132 page identity/sitemap dedupe, round 133 whole-archive byte budget, round 134 resource budget streaming early-stop, round 135 Web byteBudget display, round 136 review fixes (reservation alignment + Web whole-archive budget), round 137 per-task budgets + CSS retry + favicon gate calibration, round 138 concurrent in-flight read budget ledger, round 139 per-task crawl limits (maxPages / assetLimit), round 140 frontend screen split (result.js), round 141 per-type asset quotas (maxAssetsByType / --max-type-assets), round 142 Web per-task type quotas (maxAssetsByType), round 143 rebuild-route capture cooperative cancellation (AbortSignal), round 144 CLI total asset limit (--max-assets) | [docs/128](../128-第130轮查询参数规范化与忽略规则.md) · [docs/129](../129-第131轮代码评审修复.md) · [docs/130](../130-第132轮页面身份键与多页队列抽离-sitemap查询去重.md) · [docs/131](../131-第133轮整站归档总字节预算-max-archive-bytes.md) · [docs/132](../132-第134轮归档资源预算流式早停与Content-Length预判.md) · [docs/133](../133-第135轮Web工作台展示归档预算摘要-byteBudget.md) · [docs/134](../134-第136轮评审修复-预算预占对齐与Web整站预算配置.md) · [docs/135](../135-第137轮任务级预算参数与CSS重试-favicon门禁校准.md) · [docs/136](../136-第138轮并发在途读取预算账本.md) · [docs/137](../137-第139轮Web任务级采集上限-maxPages与assetLimit.md) · [docs/138](../138-第140轮前端按屏拆分-结果屏独立result.js.md) · [docs/139](../139-第141轮按资源类型独立配额-max-type-assets.md) · [docs/140](../140-第142轮Web任务级按类型资源配额-maxAssetsByType.md) · [docs/141](../141-第143轮重建路线采集接入AbortSignal.md) · [docs/142](../142-第144轮CLI资源上限-max-assets.md) | [usage.md](usage.md) · [cli-reference.md](cli-reference.md) · [artifacts.md](artifacts.md) · [limitations.md](limitations.md) · [architecture.md](architecture.md) · [troubleshooting.md](troubleshooting.md) · [web-workbench.md](web-workbench.md) |
| Changelog / decision history | [CHANGELOG.md](../../CHANGELOG.md) | [release-history.md](release-history.md) |

## Verification & maintenance checklist

- **Documentation gate:** `npm run check-docs` runs 18 checks including English doc link validity, Chinese/English switcher pairs, and no orphan English docs (every file in `docs/en/` is registered in this hub). Current status: 18/18.
- **Code gates:** `npm run typecheck:all`; `npm test` (1293 tests / 126 files).
- **When changing behavior:** update the Chinese current doc (`docs/22`, `docs/115`, `docs/116`, …) **and** the matching English page in the same change; keep commands, flags, JSON keys and filenames identical; add every new `docs/en/*.md` to this index.
- **New numbered round record:** see [development.md](development.md) §4.

> Round 144 (after code commit `9bbcf61`). Historical Chinese records `docs/01–141` remain available as originally written; see the Chinese [docs/README.md](../README.md) for the full numbered index.