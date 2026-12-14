# A1 · R7.1 最终 after（Today-Align v1 · prod-like env + 最终 curated 基线）

> 结论：**gate = PASS · score = 100 · violations = 0（p0=0,p1=0）· 10/10 域绿 · envGate = pass · coverage-scan = PASS（exit 0）· red-proofs 9/9 · audit 自测 22/22 · run 总退出码 0。**
> 分支 `dsh/ta-a1-r71`（worktree `D:\r3tmp\wt-ta-a1-audit`，从 `afdb7434` 开）；A1 代码/证据 commit 见分支 HEAD。
> 只读审计；未改产品/生产数据、未改 allowlist；最终审计未重启/未写 3836。

## 最终审计数据/实例（重要，lead 收口请看）

- **数据**：`D:\r3tmp\run7\r71-final2-data`（mtime 2026-12-14T21:33:25Z；`work-artifacts.json` 仅 1 个保留产物「带豆包去洗澡 · 照护清单」，sources/sourcesCount=5，已清 3 个无关源、保留 legacy `fact-9046`；tasks 41 / facts 97 / docs 1 / schedule 0 / notifications 0 / routines 0；beta facts 46、tasks 21）。`after.json.version = v1-9c5af0af470fe495ccdf1a11679292ea`。
- **审计实例**：A1 为最终审计起的**独立只读审计实例 3837**（`D:\r3tmp\a1-r71\final2-live` = `r71-final2-data` 的冻结副本 + `r71-final-authn.sqlite` 副本；PID 17756；prod-like env 来自 `D:\r3tmp\start-r71-final.ps1` 的副本，仅 PORT/实例路径不同）。**未重启/未写 3836。**
- **为什么不用 3836 做最终 hybrid**：复核时 `r71-final-data` 正被 V1/其他 walker 并发写入（`work-artifacts.json` 从 1→3→10 个，21:33:59Z；含 `周报模板`/多份照护安排/提案等新产物）；3836 仍指向 `r71-final-data`。`r71-final2-data` 是清理无关源后的干净最终快照，故最终 evidence 用 `final2-data` + 其冻结副本实例 3837（数据/读模型严格同源）。**建议 lead 以 `r71-final2-data` 作为最终基线/最终 V1/V2 实例数据**；若要审计 3836 实时数据，需先停写并冻结副本再复跑。
- 说明：更早 21:32Z 在 `r71-final-data` 上首跑结果是 audit fail 2（long_overdue 1 + 照护清单旧 8 源 unrelated 4）→ 已把 2 条口径问题按施工单修正/清理（见下）；`r71-final2-data` 清理后为 0。中间记录保留在 `D:\r3tmp\a1-r71\`（不混入最终证据）。

## 最终结果

| 指标 | R7 before（修正后） | R7.1 E1 中间（r71-e1-data） | **R7.1 final（r71-final2-data）** |
|---|---|---|---|
| gate | fail | fail | **PASS** |
| score | 9 | 65 | **100** |
| violations | 96（p0=80,p1=16） | 18 | **0** |
| 域绿 | 0/10 | 6/10 | **10/10** |
| envGate | n/a（R7 无 E1） | pass | **pass（79 keys + live flags）** |
| coverage-scan | exit 3 FAIL | exit 3（旧 R7 规则） | **exit 0 PASS（main R7.1 conditional）** |

| 域 | R7 before | R7.1 final | 说明 |
|---|---|---|---|
| static_surfaces | 0 / 27 | **100 / 0** | A4 动态化；旧 PROMPTS 仅回归（不再渲染）→ allowlist requiresNotLive 生效 |
| routes | 65 / 2 | **100 / 0** | suggestions 200；sourceRefs 真；聊天层 organizer 口径已修 |
| brief_consistency | 0 / 7 | **100 / 0** | E1 prod-like：`counts {cards:1, firstCard:带豆包去洗澡, pendingTasks:17}`；batch dayKey 2026-12-15；asOf/dataVersion 齐 |
| facts_hygiene | 0 / 5 | **100 / 0** | meta/system 污染 0；D3 legacy `fact-9046` 单列（见下） |
| insights_quality | 0 / 19 | **100 / 0** | 照见 1 条真主题（客户提案三块）；insights 0 条（诚实空）；无噪声 |
| tasks_hygiene | 0 / 7 | **100 / 0** | 测试/重复/冲突 0；long_overdue 1 条为 advisory（见下） |
| materials_quality | 0 / 14 | **100 / 0** | spec 截胡 0（10 探针全 null）；照护清单 5 源干净、无重复/空节/无关；legacy fact-9046 单列跳过 |
| feed_truth | 50 / 2 | **100 / 0** | 真按 prompt 筛选（股票探针过）且标签诚实 |
| source_truth | 0 / 8 | **100 / 0** | active 仅真 probe/计数源；device/mcp 等不 active；汇总一致 |
| cross_reads | 0 / 5 | **100 / 0** | 1 artifact origin=chat.document；list origin 保留；trace sources 5/5 available；D1 workRefs verified=true |

## E1（env 同生产）最终验证

- `env-snapshot --from-ps1 D:\r3tmp\start-r71-final.ps1 --out after/env-snapshot.json --check --base http://127.0.0.1:3837 --json after/env-gate.json` → **PASS**（79 keys；50 critical + runtime-switches 全量对比）。
- live：`/api/health?detail=1` → `FEED_BATCHES=true, CARD_SCHEMA_V2=true`（MANAGE_BYPASS=false）；`/api/tomorrow/feed/batches?timeZone=Asia/Shanghai` → **200 dayKey=2026-12-15 items=1 first=task-mxni1e6k-bjt1**。
- allowedOverrides（明示记录在 envGate）：`TOMORROW_CHAT_RATE_MAX`/`TOMORROW_CHAT_DAILY_TOKEN_BUDGET`（走查放宽 0；prod 20/5000000；非 Today 功能 flag）；实例路径/AUTHN_ORIGIN/secret 按策略跳过；无 critical missing/mismatch。
- 反例（单测）：缺 `FEED_BATCHES` → `critical_missing` fail；`CARD_SCHEMA_V2=0` → mismatch fail；无 env 快照 → fail（Gate 直接 fail）。
- E1 伪红结论：prod-like env 下 Today 今日批次 1 张带豆包、brief 首卡一致；R7 的「批次 404/首卡不对」确系 Gate 副本缺 `FEED_BATCHES=1` 等开关，不是产品回归。

## D1 / D3 口径（本轮新增，V2 请复核）

- **D1 conditional `fact.workRefs`**（`report.d1.factWorkRefs`，audit 独立核算）：required = 被 task `result.memoryRefs/memoryLinks/memoryRefIds`、artifact `sources[]`（memory/fact）、artifact `sections[].sourceRefs[]`（fact-*）引用或自身带 `taskId` 的 facts；其余 informational。最终：**total 46 / required 5 / covered 5 / informational 41 / dangling 0 / verified true**。未引用事实（家庭/偏好等）不要求、不造 workRef。P0 coverage-scan（main R7.1）同口径：`fact.workRefs 7/7 100%（必达）`，其 required 集合=7 含 task memoryRefs/已有 workRefs（P0 定义，V2 复核）；未引用 facts 不计。
- **D3 legacy source（仅此条件，不是 allowlist/放水）**：`fact-9046…「验收任务a5be3a开会」`（meta_test）被**存活**照护清单 artifact 的 sources/sectionRefs 引用而保留 → `facts_hygiene` 单列 `legacySourceFacts`（不报 polluted_fact；eligible 读口已过滤、不进懂你层/画像/照见/proactive/insights），`materials_quality` 的 unrelated-source 也仅对该 legacy meta 源单列跳过（`legacySourceSkipped` 1）。**未引用污染事实照报；引用移除后立即恢复违规**（`audit.test` 有正反用例：R3/R4 红证仍必红，D3 单测验证“引用移除→照报”）。count 变化：无引用 meta 15→0，唯一遗留 fact-9046 单列。
- **长期逾期 advisory（总控 §5 口径修正）**：§5 只把「未处理重复组/冲突组=0、测试/seed 入归档、计数一致」列为 Gate 红线；长期逾期组是“输出建议（archive/merge/ignore）”。故 `long_overdue_tasks` 从 violation 降为 **warning/advisory**（仍在 `domains.tasks_hygiene.warnings` + `stats.overdueAdvisory` + `overdueExamples` 明示）：最终 1 条 `跟王总开会`（plan-43d…，pending，due 2026-12-04），建议归档/忽略/改期；**不静默放过**。`audit.test` 覆盖；如 lead/V2 要求必达 0，请 A2 标 ignored 后复跑。
- 测试/seed：testOpen 2 已不在 open/测试口径（testOrSeed=0）；重复/冲突=0（D4 已清）。

## 红证 / 自测 / coverage

- **red-proofs**：**9/9 PASS**（clean baseline gate=pass score=100 0 违规；R1–R9+R9b before 全红→恢复 clean 全绿；`realBaseline` data-only 因 brief/insights/api 缺失只作 sanity；`--data r71-final2-data` 的 data-only 会在更早 run 中体现；不影响 9 项 pass）。
- **audit self-test**：**22/22 PASS**（17 原 + A4 sourceRefs/starter + E1 env gate + D1 workRefs + D3 legacy facts + D3 legacy materials + tasks advisory 断言）。
- **coverage-scan**（main R7.1，`--data r71-final2-data --out after/coverage-scan.json --owner own-29…`）：**exit 0 / GATE PASS**；ownerOrphan 0、sourceOrphan 0、requiredEdges 100%（tasks.source 41/41、fact.source 97/97、fact.workRefs 7/7、artifact.* 1/1、calendar 1/1、agentTasks.conversation 13/13 等）；仅 agentTasks.taskOrProject 等 informational gap；legacy 单列。
- `run-today-align.ps1` 总退出码 **0**（audit 0, red-proofs 0, self-test 0, coverage 0）。

## 复跑命令

```powershell
# E1 env 快照/校验（对最终审计实例或 prod-like；不重启 3836）
node scripts\today-align\env-snapshot.mjs --from-ps1 D:\r3tmp\start-r71-final.ps1 --out <out>\env-snapshot.json --check --base http://127.0.0.1:3837 --json <out>\env-gate.json

# 最终 after（从 main 合并 A1 后；或 worktree 脚本 + -Root main + 独立冻结副本实例）
.\scripts\today-align\run-today-align.ps1 -Data D:\r3tmp\run7\r71-final2-data -Base http://127.0.0.1:3837 -Root C:\Users\Administrator\Desktop\Today-H5-Prototype -EnvPs1 D:\r3tmp\start-r71-final.ps1 -Out docs\evidence\today-align-r7.1-20261215\a1\after

# 只读 audit（显式）
node scripts\today-align\audit.mjs --owner beta05 --data D:\r3tmp\run7\r71-final2-data --base http://127.0.0.1:3837 --root C:\Users\Administrator\Desktop\Today-H5-Prototype --env-ps1 D:\r3tmp\start-r71-final.ps1 --json <out>\after.json --md <out>\after-summary.md
```

## 本目录文件

`after.json`（=`audit.json`；gate pass/score 100/0 违规 + envGate + d1 + 10 域全绿）、`after-summary.md`、`audit-summary.txt`、`env-snapshot.json`（79 keys）、`env-gate.json`（E1 PASS + live probe）、`red-proofs.json/.log`、`audit-self-test.txt`、`coverage-scan.json/.log`（PASS）、`run-meta.json`（配置/退出码全 0）。

## 风险 / 给 lead 的收口提示

1. **最终数据以 `r71-final2-data` 为准**：`r71-final-data` 已被 V1/其他 walker 写入 10 个 artifacts（含新生成/测试材料），3836 仍指它；直接对 3836 hybrid 可能看到 materials 新残差（如测试新产物无关源/重复等）。建议把最终 V1/V2/验收实例切到 `r71-final2-data` 的冻结副本（或停写快照）后再作 Gate 证据；A1 的 3837 实例仍活着（只读审计用，独立端口，不影响 3836）。
2. E1 allowedOverrides（rate/budget 0 vs prod 20/5000000）与跳过项请 V1/V2 复核；如要求严格等于生产，把 Gate env 的 rate/budget 设为 20/5000000 并重启实例即可（非 Today 功能开关）。
3. 长期逾期 `跟王总开会` 1 条仅 advisory；如要求 0 请 A2/D4 标 ignored 并给新冻结数据，我复跑约 40s。
4. 本轮未改产品代码/未写生产/未 push master/未改 allowlist；A1 改动待 lead merge 最新 commit（D3 legacy + advisory + 22 tests + docs）。
