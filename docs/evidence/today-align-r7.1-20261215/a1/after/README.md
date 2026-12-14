# A1 · R7.1 最终 after（v2：`r71-final3-data` + 审计实例 3842）— PASS

> **结论：gate=PASS · score=100 · violations=0（p0=0,p1=0）· 10/10 域绿 · envGate=pass · coverage-scan PASS（exit 0）· red-proofs 9/9 · audit 自测 23/23 · run 总退出码 0。**
> A1 分支 `dsh/ta-a1-r71`（worktree `D:\r3tmp\wt-ta-a1-audit`，从 `afdb7434` 开）；最新 commit 见 git log（`fix(today-align R7.1): tasks test detection reuses product taskQuality.isTestTask ...`）。只读审计；未改产品/生产/allowlist。
> **本 v2 取代此前基于 `r71-final2-data` 的结论**：V2 复核发现 final2 中仍有 2 条「测试-like 任务」（标题正常、描述/来源带 GA26/一分钟后）被 A1 旧 `isTestTitle(title)` 漏报 → A1 已修；lead 已产 `r71-final3-data` 删除这两条并清 2 条 tck GA26/brief-schedule GA26 文案；本报告为 final3 复跑结果。

## 最终审计数据/实例

- **数据**：`D:\r3tmp\run7\r71-final3-data`（final2 干净副本删除 2 条 test-like 任务：tasks 41→39；清理 2 条历史 tck GA26 记录/bundle、brief-schedule GA26 文案；其他不变：照护清单 1 个 artifact sources=5、fact-9046 保留、facts 97、docs 1、schedule/notifications/routines 0、ownerless 0）。`after.json.version = v1-17a99d4be060550387daef327ba237da`，`generatedAt=2026-12-14T21:41:34.081Z`。
- **审计实例**：`http://127.0.0.1:3842`（data `D:\r3tmp\run7\r71-final-audit-data` = final3 冻结副本；authn `r71-final-audit-authn.sqlite`；prod-like env `D:\r3tmp\start-r71-final-audit.ps1`）。A1 未重启/未写 3842；**未再触碰 3836**。
- beta05：tasks 19（open 16）、facts 46/总 97、artifacts 1。`taskQualityProbe: {productIsTestTaskReused:true, error:null}`。

## 最终结果（终态）

| 指标 | R7 before（修正后） | E1 中间（r71-e1-data） | final2（旧，已被取代） | **final3（最终）** |
|---|---|---|---|---|
| gate | fail | fail | pass | **PASS** |
| score | 9 | 65 | 100 | **100** |
| violations | 96（p0 80,p1 16） | 18 | 0 | **0** |
| 域绿 | 0/10 | 6/10 | 10/10 | **10/10** |
| envGate | n/a | pass | pass | **pass** |
| coverage | exit 3 FAIL | exit 3 | exit 0 | **exit 0 PASS** |

| 域 | 结果 | 说明 |
|---|---|---|
| static_surfaces | **100 / 0** | A4 动态化；旧 PROMPTS 仅路由回归（不再渲染 → allowlist requiresNotLive 生效） |
| routes | **100 / 0** | suggestions 200；sourceRefs 真；聊天层 organizer 口径已修 |
| brief_consistency | **100 / 0** | E1 prod-like：`counts {cards:1, firstCard:带豆包去洗澡, pendingTasks:17}`；batch dayKey 2026-12-15；asOf/dataVersion 齐 |
| facts_hygiene | **100 / 0** | 污染 0；D3 legacy `fact-9046` 单列（仅被存活 artifact 引用） |
| insights_quality | **100 / 0** | 照见 1 真主题；insights 0（诚实空）；无 question/greeting/meta/test 噪声 |
| tasks_hygiene | **100 / 0** | **产品 isTestTask 同口径 → testOrSeed=0**；重复=0；冲突=0；long_overdue 1 条 advisory（见下） |
| materials_quality | **100 / 0** | spec 截胡 0（10 探针 null）；照护清单 5 源干净、无重复/空节/无关源；legacy fact-9046 单列跳过 |
| feed_truth | **100 / 0** | 真按 prompt 筛选（股票探针过）且标签诚实 |
| source_truth | **100 / 0** | active 仅真 probe/计数源；汇总一致 |
| cross_reads | **100 / 0** | 1 artifact origin=chat.document；list origin 保留；trace 5/5 available；D1 verified=true |

## tasks_hygiene=0 证据（V2 缺口修复）

- **规则**：`evaluateTasks` 复用产品 `server/tomorrow/taskQuality.js` 的 `isTestTask`（audit `dataMode.taskQualityProbe.productIsTestTaskReused=true`；无产品模块时用同口径镜像 `isTestTaskLike`）；判定文本=**标题 + name + description + `result.sourceText` + `result.title`**，不再只看标题。
- **final3 统计**：`total=19, open=16, testOrSeed=0, testTaskDetails=[]`, `duplicateGroups=0, conflictGroups=0, overdue=1 (advisory)`；`testDetection='product:server/tomorrow/taskQuality.isTestTask (...)'`。
- **被删的 2 条 test-like 任务**（lead final3）：`plan-190fecb…`（开会，desc=会议主题是GA26界面测试）、`plan-94a2…`（行动清单（4 项），desc=…一分钟后提醒我…）→ 已不在 final3；同时 tck GA26 2 条记录/bundle、brief-schedule GA26 文案已清（audit 只读 domains 无 tck；brief 文本已无 GA26）。
- **单测**（`audit.test.mjs` 新增）：标题正常的任务若 description 含 GA26/一分钟后 或 `result.sourceText` 含验收 → `isTestTaskLike=true` 且 `tasks_hygiene:test_or_seed_tasks` 报 count=3；清理后 test=0。红证 R6/R4 仍 9/9 过。
- 计数变化说明：tasks 41→39（删 2）→ audit store 读 owner beta05 tasks 19（open 16；14 done/other），prior final2 audit 为 total 21/open 18（差 2 正是被删 test-like）。brief 仍 `counts {cards:1,pendingTasks:17}` 与 store pending 一致；coverage nodeCounts tasks 39（全 owner 口径）。重复/冲突仍 0；overdue advisory 仍 1（跟王总开会，非 Gate 红线）。

## D1 / D3 / advisory（V2 请复核）

- **D1 conditional `fact.workRefs`**：audit `report.d1.factWorkRefs`：`total 46 / required 5 / covered 5 / informational 41 / dangling 0 / verified true`。required = 被 task memoryRefs/artifact sources/sections.sourceRefs/taskId 引用；未引用 facts informational，不造 workRef。P0 coverage（main R7.1）同口径：`fact.workRefs 7/7 100%`（其 required 含 task.memoryRefs 等 7 个）；`requiredNodes 152 / ownerOrphan 0 / sourceOrphan 0 / requiredEdges 100% / legacy 26`。
- **D3 legacy source（仅条件化，非 allowlist）**：`fact-9046…「验收任务a5be3a开会」`（meta_test）被存活照护清单 artifact 引用而保留 → facts_hygiene 单列 `legacySourceFacts`（不报 polluted_fact；eligible 读口过滤、不进懂你层/画像/照见/proactive/insights；这些读口仍逐项=0 检查）；materials 的 unrelated-source 仅对该 legacy meta 源单列跳过（`legacySourceSkipped` 1）。**未引用污染照报；引用移除后立刻恢复违规**（单测正反用例；R3/R4 红证仍必红）。
- **长期逾期 advisory（§5 口径）**：总控 §5 只把重复/冲突=0、测试/seed 归档、计数一致列为 tasks Gate 红线；长期逾期组是“输出建议”。`long_overdue_tasks` 从 violation 降为 warning（仍在 `tasks_hygiene.warnings`/`stats.overdueAdvisory`/`overdueExamples` 明示）：1 条 `跟王总开会`（plan-43d…，pending，due 2026-12-04；建议归档/忽略/改期），**不静默放过**。若 lead/V2 要求必达 0，A2 标 ignored 后复跑。
- E1：79 keys；50 critical + runtime-switches 全量；live `/api/health?detail=1` FEED_BATCHES=true/CARD_SCHEMA_V2=true；`/api/tomorrow/feed/batches` 200 dayKey 2026-12-15 items=1 first=task-mxni1e6k-bjt1。allowedOverrides 仅 rate/budget 0 vs prod 20/5000000（V1 走查放宽，非 Today 功能 flag）；实例路径/AUTHN_ORIGIN/secret 按策略跳过；无 critical missing/mismatch。

## 红证 / 自测 / coverage

- red-proofs **9/9 PASS**（clean baseline gate=pass score=100 0 违规；R1–R9+R9b before 全红→恢复 clean 全绿）。`realBaseline` data-only 因 brief/insights/api 缺失仅 sanity（不参与 pass/fail）。
- audit 自测 **23/23 PASS**（原 20 + tasks test detection 正反 + D3 legacy facts/materials + advisory 断言；含 E1/D1）。
- coverage-scan（main R7.1 `coverage-scan.mjs`，`--data r71-final3-data --out after/coverage-scan.json --owner own-29…`）：**exit 0 / GATE PASS**；见 `coverage-scan.log/json`（requiredNodes 152、ownerOrphan 0、sourceOrphan 0、requiredEdges 100%、legacy 26；informational gaps 仅 agentTask.taskOrProject 等）。lead 独立 `D:\r3tmp\r71-final3-coverage.json` 一致。
- `run-today-align.ps1` 总退出码 **0**（audit 0 / red-proofs 0 / self-test 0 / coverage 0）。

## 复跑

```powershell
# E1 env 快照（3842；只读，不重启）
node scripts\today-align\env-snapshot.mjs --from-ps1 D:\r3tmp\start-r71-final-audit.ps1 --out <out>\env-snapshot.json --check --base http://127.0.0.1:3842 --json <out>\env-gate.json
# 最终 after（worktree 脚本 + main root；或合并 A1 后从 main）
.\scripts\today-align\run-today-align.ps1 -Data D:\r3tmp\run7\r71-final3-data -Base http://127.0.0.1:3842 -Root C:\Users\Administrator\Desktop\Today-H5-Prototype -EnvPs1 D:\r3tmp\start-r71-final-audit.ps1 -Out docs\evidence\today-align-r7.1-20261215\a1\after
# 只读 audit
node scripts\today-align\audit.mjs --owner beta05 --data D:\r3tmp\run7\r71-final3-data --base http://127.0.0.1:3842 --root C:\Users\Administrator\Desktop\Today-H5-Prototype --env-ps1 D:\r3tmp\start-r71-final-audit.ps1 --json <out>\after.json --md <out>\after-summary.md
```

## 本目录文件

`after.json`（=`audit.json`；gate pass/score100/0 违规 + envGate + d1 + scripts + 10 域全绿）、`after-summary.md`、`audit-summary.txt`、`env-snapshot.json`（79 keys）、`env-gate.json`（E1 PASS）、`red-proofs.json/.log`、`audit-self-test.txt`（23/23）、`coverage-scan.json/.log`（PASS）、`run-meta.json`、`README.md`。

## 未过项 / 风险

- **audit 无违规、无未过项**；仅 `跟王总开会` 1 条长期逾期为 advisory（非 Gate 红线，明示待归档/忽略/改期）+ D3 legacy `fact-9046` 单列。
- 数据卫生：`r71-final-data` 曾被 V1/其他 walker 并发写入 10 个 artifacts；最终以 **`r71-final3-data`** 为准，审计实例 3842 为其冻结副本。建议 V1/V2/验收均以 final3（或停写冻结副本）为基线；不要再以会被写入的 final-data 做 Gate 结论。
- A1 最新 commit（tasks 产品同口径 test 判定 + 23 测试 + docs/evidence）待 lead merge 到 R7.1 main；E1/D1/D3/advisory 前序 commit 已在 `dsh/ta-a1-r71`。未改产品代码/未写生产/未改 allowlist/未 push master。
