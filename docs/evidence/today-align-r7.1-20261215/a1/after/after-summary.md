# Today-Align audit · beta05

- generatedAt: 2026-12-14T21:41:34.081Z · businessDate: 2026-12-15 · version: v1-17a99d4be060550387daef327ba237da
- mode: hybrid data+base · dataDir: D:\r3tmp\run7\r71-final3-data · base: http://127.0.0.1:3842
- **gate=pass · score=100 · violations=0 (p0=0, p1=0) · domains failed=0/10**
- E1 envGate: **pass** · snapshot: 79 keys @ D:/r3tmp/start-r71-final-audit.ps1 · live: live_health_flags:ok, live_feed_batches:ok
- D1 fact.workRefs conditional: required=5 covered=5 informational=41 total=46 verified=true

| domain | score | violations | p0 | p1 | coverage |
|---|---:|---:|---:|---:|---|
| static_surfaces | 100 | 0 | 0 | 0 | ok |
| routes | 100 | 0 | 0 | 0 | ok |
| brief_consistency | 100 | 0 | 0 | 0 | ok |
| facts_hygiene | 100 | 0 | 0 | 0 | ok |
| insights_quality | 100 | 0 | 0 | 0 | ok |
| tasks_hygiene | 100 | 0 | 0 | 0 | ok |
| materials_quality | 100 | 0 | 0 | 0 | ok |
| feed_truth | 100 | 0 | 0 | 0 | ok |
| source_truth | 100 | 0 | 0 | 0 | ok |
| cross_reads | 100 | 0 | 0 | 0 | ok |

## Violations (top 40)

_none_

## Gate reasons

- (none)

## Allowlist

- path: scripts/today-align/allowlist.json · entries: 3 · applied: 6 · rejected: 0
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:21 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:22 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:23 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:24 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:25 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:26 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。

