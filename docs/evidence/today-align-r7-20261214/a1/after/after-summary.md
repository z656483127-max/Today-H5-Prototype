# Today-Align audit · beta05

- generatedAt: 2026-12-14T20:56:17.855Z · businessDate: 2026-12-15 · version: v1-65bfdedba9e6f8fb792cbffca2df14e6
- mode: hybrid data+base · dataDir: D:\r3tmp\run7\after-data · base: http://127.0.0.1:3832
- **gate=fail · score=61 · violations=21 (p0=17, p1=4) · domains failed=4/10**

| domain | score | violations | p0 | p1 | coverage |
|---|---:|---:|---:|---:|---|
| static_surfaces | 100 | 0 | 0 | 0 | ok |
| routes | 100 | 0 | 0 | 0 | ok |
| brief_consistency | 100 | 0 | 0 | 0 | ok |
| facts_hygiene | 50 | 2 | 2 | 0 | ok |
| insights_quality | 100 | 0 | 0 | 0 | ok |
| tasks_hygiene | 0 | 6 | 5 | 1 | ok |
| materials_quality | 0 | 6 | 6 | 0 | ok |
| feed_truth | 100 | 0 | 0 | 0 | ok |
| source_truth | 100 | 0 | 0 | 0 | ok |
| cross_reads | 0 | 7 | 4 | 3 | ok |

## Violations (top 40)

- [p0] **cross_reads** · `artifact_origin_missing` · 产物「客户提案」缺 origin（来源/生成路径不可追溯）
- [p0] **cross_reads** · `artifact_origin_missing` · 产物「带豆包去洗澡 · 周报」缺 origin（来源/生成路径不可追溯）
- [p0] **cross_reads** · `source_ref_unresolved` · 产物「带豆包去洗澡 · 照护清单」sourceRefs 在 owner store 中查无对象：1
- [p0] **cross_reads** · `trace_unavailable_source_ref` · 产物「带豆包去洗澡 · 照护清单」章节来源在 trace 中 available=false：1 个
- [p0] **facts_hygiene** · `polluted_fact` · 测试/验收/开发元事实进入 memory facts：1 条
- [p0] **facts_hygiene** · `polluted_fact` · 助手动作/自动提交（我替你办成了…）进入 memory facts：1 条
- [p0] **materials_quality** · `dangling_source_ref` · 材料「带豆包去洗澡 · 照护清单」sources 引用了不存在的 owner 对象
- [p0] **materials_quality** · `repeated_source` · 材料「客户提案」同一来源在多个章节复读：3 个来源
- [p0] **materials_quality** · `source_manifest_mismatch` · 材料「客户提案」sourcesCount=5 但 sources 明细 0 条
- [p0] **materials_quality** · `unlisted_source_ref` · 材料「客户提案」章节引用了 5 个未列入 sources 的来源
- [p0] **materials_quality** · `unrelated_source` · 材料「带豆包去洗澡 · 周报」混入 1 个无关/测试来源
- [p0] **materials_quality** · `unrelated_source` · 材料「带豆包去洗澡 · 照护清单」混入 4 个无关/测试来源
- [p0] **tasks_hygiene** · `conflict_due_group` · 同题冲突截止组「交季度报告」：2 个截止
- [p0] **tasks_hygiene** · `conflict_due_group` · 同题冲突截止组「取快递」：2 个截止
- [p0] **tasks_hygiene** · `duplicate_task_group` · 未处理重复任务组「交季度报告」×2
- [p0] **tasks_hygiene** · `duplicate_task_group` · 未处理重复任务组「取快递」×2
- [p0] **tasks_hygiene** · `duplicate_task_group` · 未处理重复任务组「睡觉」×2
- [p1] **cross_reads** · `artifact_list_origin_dropped` · 产物列表投影丢弃 origin：「带豆包去洗澡 · 照护清单」
- [p1] **cross_reads** · `artifact_list_origin_dropped` · 产物列表投影丢弃 origin：「今天的安排 · 12月15日 周一」
- [p1] **cross_reads** · `artifact_list_origin_dropped` · 产物列表投影丢弃 origin：「今日安排 · 12月15日」
- [p1] **tasks_hygiene** · `long_overdue_tasks` · 长期逾期（>7 天）仍待处置：3 条

## Gate reasons

- facts_hygiene: 2 violation(s) [p0=2, p1=0]
- tasks_hygiene: 6 violation(s) [p0=5, p1=1]
- materials_quality: 6 violation(s) [p0=6, p1=0]
- cross_reads: 7 violation(s) [p0=4, p1=3]

## Allowlist

- path: scripts/today-align/allowlist.json · entries: 3 · applied: 6 · rejected: 0
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:21 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:22 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:23 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:24 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:25 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。
  - applied `route-regression-old-prompts` public/tomorrow-inspiration.js:26 — 旧 PROMPTS 六句仅作 composerRoute/routeIntent 路由回归样本保留；仅当文件不再把 PROMPTS 渲染到 UI（无 PROMPTS.forEach/map、无 data-tmn-prompt）时生效。基线仍在渲染 → 审计拒绝豁免并按违规报告。

