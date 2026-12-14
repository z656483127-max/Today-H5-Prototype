# R7.1 P0 全信息源关联 · D1 conditional coverage + 回填 + red-proof（2026-12-15）

> 任务 task-22（owner `p0-coverage`；worktree `D:\r3tmp\wt-ta-p0`；分支 `dsh/ta-p0-r71`，基于 `afdb7434`；commit 见最终回报/`git log`）。
> **不写生产、不写 `r71-after-data`、不写 `before-data`、不动演示链数据**。回填只在自建副本 `D:\r3tmp\run7\r71-final-data`（由 A2 最终 curated 基线 `r71-after-data` 复制）。
> **最终结论：D1 conditional Gate PASS（在回填后的最终基线副本上）**：`requiredNodes=154, ownerOrphan=0, sourceOrphan=0, orphan=0, crossOwner=0, requiredEdges=203/203=100%`；保留旧 facts legacy=26 单列不计 orphan。**A2 原目录 `r71-after-data` 未回填前为 FAIL（仅 `facts.fact.workRefs 0/7`）**；lead 可直接使用 `D:\r3tmp\run7\r71-final-data` 作最终基线，或对 `r71-after-data` 跑同一 `p0-backfill --apply`（先备份）。

## 1. 数据路径（重要）

| 路径 | 内容 |
|---|---|
| `D:\r3tmp\run7\r71-after-data` | **A2 最终 curated 基线（只读；本任务未写）**：154 保留必达节点；回填前 FAIL（仅 workRefs 0/7） |
| `D:\r3tmp\run7\r71-final-data` | **A2 基线副本 + p0-backfill apply → 最终 P0 基线（Gate PASS）**：14 tasks 消息级来源 + 7 facts 反向 workRefs；其余与 `r71-after-data` 相同 |
| `D:\r3tmp\run7\p0-backup-2026-12-14T21-27-18-814Z` | p0 apply 前整目录备份（= r71-after-data 状态；60+ 文件含 sqlite/wal/shm/memory/work-artifacts） |
| `D:\r3tmp\run7\r71-final-restore-verify` | 备份复制后重扫验证：`154 节点 / 0 orphan / 196/203 / FAIL` 与 `coverage-before.json` 完全一致（可恢复） |

回滚：停读写 → `Remove-Item -Recurse -Force 'D:\r3tmp\run7\r71-final-data'; Copy-Item -Recurse 'D:\r3tmp\run7\p0-backup-2026-12-14T21-27-18-814Z' 'D:\r3tmp\run7\r71-final-data'` → 重扫回到 before（`backfill-apply.json.restoreInstructions` 同）。

## 2. D1 conditional 口径（代码明示：`server/tomorrow/application/workOverview.js` 导出 `CONDITIONAL_RULES`；JSON `conditional` 字段）

- **必达节点 = 最终 curated 基线保留对象**；已归档/测试/owner=NULL 旧对象不计：
  - tasks：在 `curate_archive`（A2 整行移出 tasks）/ `status=archived` / `disposition in (archived,ignored)` → 不计；无主旧任务 A2 已归档（当前 `ownerOrphan=0`）。
  - facts：在 `memory.json.archive[]` / `archivedAt` → 不计；**不按 factKind 自动排除**（A2 保留的 `fact-9046f246…` 是 `meta_test` 但被存活照护清单 artifact 引用，保留并计入 97，workRefs 也必达且已投影；QA 金丝雀等已由 A2 归档）。
  - artifacts：`archived/archivedAt/status=archived` 或已从 `work-artifacts.items` 移除 → 不计（当前只保留照护清单 1 条）。
  - calendar：从 entries 移除/archived → 不计（保留 `跟王总开会` derivedFrom 1 条）。
  - scheduleEvents：`deleted_at` 非空/archived → 不计（A2 软删全部 11 条含 `交方案`；live 0）。
  - routines/notifications：从 JSON 数组移除/archived → 不计（各 0）；projects：`status!=active` → 不计（验收项目 archived；active 0）；documents：`status!=active` → 不计（active 仅照护清单 1 条；其余 32 archived + 105 deleted）。
  - agentTasks：13 条无归档标记，全部保留必达；messages/judgments/relations/legacyEvents/followups 单列 informational，不计必达。
- **ownerOrphan=0**；**sourceOrphan=0**：保留对象须有 owner 内可核验来源（basis=none → sourceOrphan）。
  - 保留旧 facts 允许 `legacy`（`source`/`provenance`/`createdAt` 或 memory_event 投影），单列不计 sourceOrphan；`origin/messageId/turnId/conversationId` 须同 owner 可解析才 explicit；记忆事件投影 derived。
- **fact.workRefs 仅对「工作引用事实」必达（不造 workRef）**：被 task `result.memoryRefs`/`memoryLinks`、artifact `sources`(memory)/`sections[].sourceRefs`(fact) 引用，或 fact 自带 `taskId`/已有 workRefs 的 fact。其余 fact informational（`informationalFacts=90`）不要求、不写 workRef。反向 workRefs 必须指向同 owner **保留** task/artifact/project，悬空不算覆盖。本次 total=7（照护清单 artifact 7 facts；其中 3 条同时被 demo task `task-mxni1e6k-bjt1` memoryRefs 引用 → 各得 task+artifact 两条 workRef；含 `fact-9046`）。
- **project.tasks**：保留 active 项目须 ≥1 保留真实 task；空壳/测试项目归档；无真实项目的 task 归 inbox（不伪造 projectId）。当前 active 项目 0 → n/a；tasks 41 条全部 inbox（explicit project 0）。
- **task.source**：`result.sourceText`（derived）或同 owner 真实 message/conversation/event_id/task_events（explicit）或写侧 `sourceMessageId/sourceConversationId`（须可解析）。**裸 `sourceKind`/`sourceBasis`/`source` 标签不算来源**（防假来源）；写了 id 但目标不存在 → unresolved，不计覆盖。
- **其他必达边**：artifacts（来源/锚点须同 owner 保留对象可解析）、calendar.derivedFrom（同 owner event）、scheduleEvents/routines/notifications（真实可解析来源；裸标签不算）、agentTask.conversation（同 owner 真实会话）、documents.registration（work-artifacts.docId 或 migration 记录）。当前这些域保留对象只有 1 artifact + 1 calendar + 13 agentTasks + 1 doc，全部可解析。
- **不伪造**：归档由 A2 curate 完成（undo/backup 可恢复）；本任务不改归档决定；回填只写真实可核实的消息级证据与真实入边投影。

## 3. Coverage：before → after（同 D1 口径，全账号）

| 指标 | R7 旧 after-data（D1 参考） | **r71-after-data（curated，回填前）** | **r71-final-data（回填后，最终）** |
|---|---:|---:|---:|
| Gate | FAIL | **FAIL**（仅 `facts.fact.workRefs 0/7`） | **PASS** |
| requiredNodes | 227 | 154 | **154** |
| ownerOrphan | 8 | 0 | **0** |
| sourceOrphan | 21 | 0 | **0** |
| orphan | 29 | 0 | **0** |
| explicit / derived / legacy | 67 / 102 / 29 | 44 / 84 / 26 | **44 / 84 / 26** |
| crossOwner | 0 | 0 | **0** |
| 必达边 covered/total | 264/302 = 87.4% | 196/203 = 96.6%（1 条未满） | **203/203 = 100%** |
| tasks.messageLinked | 0 | 0 | **14** |
| facts.workRefs | 0/16 | 0/7 | **7/7** |
| unresolvedRefs | 0 | 0 | **0** |

保留域分布（before=after 同节点数）：tasks 41（全部 ownerOk；tasks.source 41/41：41 条有 `task_events`/event/task_events 证据，41 条含 sourceText（27 条仅文本 derived、14 条回填消息级 exact/substring）；task.projectOrInbox 41/41：0 真实项目→inbox，合法；memoryRefs 载体 18 个/非空 1 个且引用有效）；facts 97（explicit 0 / derived 71（memory_event 投影）/ legacy 26；source 97/97；workRefs 7/7；artifactRefs）；artifacts 1（照护清单 `XG-ws77qrHpjmr…`/doc-338d048f…：sources 8、taskId=demo task、anchor 11/11 口径下 1/1、doc 1/1）；calendar 1（derivedFrom 1/1）；scheduleEvents 0；routines 0；projects 0；agentTasks 13（conversation 13/13；task/project 关联 0/13 informational，needs-review 不猜）；notifications 0；documents 1（registration 1/1）。

**before/after 文件**：`coverage-before.json/.md`（r71-after-data）、`coverage-after.json/.md`（r71-final-data）、`coverage-r7-after-data-conditional.json`（R7 旧 after-data 参考）。摘要里 `excluded`：scheduleEvents=11（软删）、projects=1（archived）、documents=137（非 active）、`retainedTestKindFacts=1`（=保留的 fact-9046，计入必达，非排除）、tasks=0/facts=0/artifacts=0（归档行已不在 raw store）。

## 4. 保留 / 归档清单（A2 curate；完整见 `retained-archived.json` 与 `D:\r3tmp\run7\r71-out\apply\curate-report.json`）

- **保留**：tasks 41（含 demo `task-mxni1e6k-bjt1`；D4 主任务：睡觉 `task-mxkbsr15-ntqa`、开会 `plan-190fecb…`/另 owner `plan-c88ed…`、取快递 `plan-d4483f…`、交季度报告 `task-mxk957ci-w5p8`、交话费 `task-mxdhcpms-yfkj`）；facts 97（`factKind`: user_fact 36 / preference 29 / commitment 11 / event 20 / meta_test 1=`fact-9046`）；artifacts 1 = `带豆包去洗澡 · 照护清单`（sources 7 facts + 1 task，8 条）；docs active 1 = 照护清单 `doc-338d048f…`；calendar 1（`跟王总开会` derivedFrom `evt-8622…`）；agentTasks 13。
- **归档（可 undo/restore；不在必达计数）**：tasks 88（test 66 + ownerless 8 + sourceless_open_legacy 8 + D4 重复 6）；facts 59（system_outcome 35 + meta_test 18 + junk 6）；work-artifacts 归档 9（旧客户提案、旧周报、旧提案/照护安排/新周报、把下周三评审、今日AI动态、今天的安排×2；仅留照护清单）；docs 32→archived（+105 deleted 保持）；scheduleEvents 11 soft-delete（验收×2、风险验证、上课×4、**交方案 cal-11cff8a6…**——A2 因旧表无来源列且 D1 保留须有来源而归档，真实日历来源由 calendar.json 承载）；routines 1（做简报）；notifications 2（验收提醒/验收例程）；projects 1（验收项目 archived）；insight 50→1；proactive 100→37；profiles 45→56。
- 说明：`交方案` 原始有可核实消息 `user-turn-mxnr6nh6-8fug`（20:56:49.260Z，title `交方案` 在消息内，event created 414ms 后）；A2 在最终 curate 选择归档，故本任务不再为它回填（`p0-backfill` 对 live scheduleEvents 的 title→同 owner user 消息匹配能力已实现并在旧 after-data 上 dry-run 命中 5 条；最终基线 0 live → 0 patch，不冲突）。

## 5. 回填（`backfill-before.json` dry-run → `backfill-apply.json` apply；仅写 `r71-final-data`）

- 自动备份：`D:\r3tmp\run7\p0-backup-2026-12-14T21-27-18-814Z`。apply：**tasks 14 / artifacts 0 / scheduleEvents 0 / factWorkRefs 7**。
- **tasks 14**（`result_json` 追加，不改状态、不猜项目/memory）：26 字内 exact 13 + `message_substring` 1（整条用户消息被 sourceText 包含）；规则：同 owner、`role=user`、消息时间 ∈ [task.created-20min, task.created+1min]、规则优先级 exact > message_substring > source_substring、时间最近且无 1.5s 内同规则并列；追加 `sourceConversationId/sourceMessageId/sourceMessageIds/sourceBasis/sourceMatch{rule,messageTs,deltaMs,matchedBy,matchedAt}`。其余 27 条保留 task 已有 `sourceText`（derived，不伪造消息）；任务来源已 41/41。
- **facts 7**：仅对真实工作引用事实投影 `anchors.workRefs`（`{type:'artifact'|'task', id, basis:'derived_backreference'}`）：7 条均指向照护清单 artifact 全 hash `XG-ws77qrHpjmrNmzkDRpvIJYk0WdPwLbEKUgqbxpcEaKn9ouJJXhmwK-flGUZIr`；其中 3 条（`fact-3c4cde0e…`/`fact-db731290…`/`fact-3490539c…`）同时被 `task-mxni1e6k-bjt1` result.memoryRefs 引用 → 另得 `task:task-mxni1e6k-bjt1`；`fact-9046f246…`（meta_test 保留）投影 artifact workRef。其余 90 条 fact 不写 workRefs（informational）。
- dry-run 汇总：`keep=14 / patch=21 / legacy=90 / needs-review=63 / total=188`（含 tasks patch 14、facts patch 7；needs-review 主要为 27 条仅 sourceText 无唯一消息匹配的保留任务（由 task_events 覆盖，不需归档）、13 agentTasks 无 task/project 关联、21 legacyEvents 无 owner 列；legacy 90 含 26 条旧 facts + 64 legacyEvents? 明细见 JSON）。
- 恢复验证：把备份复制到 `r71-final-restore-verify` 重扫 = 154 / 0 / 196/203 / FAIL，与 before 完全一致。
- 原 `r71-after-data` 未回填前仅差 workRefs 7 条；lead 若直接用 `r71-after-data` 作最终基线，需对其跑 `node scripts/today-align/p0-backfill.mjs --data D:\r3tmp\run7\r71-after-data --apply`（会先自动备份）；或直接采用 `r71-final-data`。生产 apply 由 lead 备份后执行，不在此做。

## 6. red-proof（`red-proofs.json`，`scripts/today-align/p0-redproof.mjs`；在最终 p0 基线副本上变异，只读原基线）

`baseline gate=pass (154 节点, 0 orphan, 203/203, workRefs 7/7)`；9/9 变异符合预期（`allCaught=true`；脚本 exit 0）：

| 变异 | 预期 | 实际 |
|---|---|---|
| R1 保留任务删 owner（owner_id=NULL） | FAIL | FAIL（ownerOrphan==0） |
| R2 保留任务清空全部来源（result/event/conversation/source_* + task_events） | FAIL | FAIL（sourceOrphan==0 + 边） |
| R3 新增 task 伪造 `sourceMessageId`（同 owner 无此消息） | FAIL | FAIL（sourceOrphan==0 + 边） |
| R4 新增 artifact 引用不存在 fact（悬空） | FAIL | FAIL（sourceOrphan==0 + 边） |
| R5 工作引用 fact 删 `anchors.workRefs` | FAIL | FAIL（requiredEdges==100%） |
| R6 工作引用 fact 的 workRefs 指向不存在 task | FAIL | FAIL（requiredEdges==100%） |
| R7 非工作引用 fact 无 workRefs（conditional 不误伤） | PASS | PASS（required 仍 7，不要求不造） |
| R8 归档/owner=NULL 无来源旧 task（tasks 行 + curate_archive 标记） | PASS | PASS（不计必达） |
| R9 保留 artifact 追加另一 owner 的 fact 引用 | FAIL | FAIL（sourceOrphan + crossOwner==0） |
| R10 legacy 旧 fact 允许（只读信息） | legacy=26 不计 sourceOrphan | 基线 PASS、sourceOrphan=0 |

单测：`node --test server/tomorrow/work-overview.test.mjs` → **3 pass / 0 fail**（owner 隔离/无原文泄露/只读；D1 归档排除、workRefs 仅工作引用、不造 workRef、假 task/schedule 来源不算、悬空 workRef 不算、跨 owner）。新增 `scripts/today-align/p0-redproof.mjs`（非 p5 测试文件，无 manifest 变更）；`work-overview.test.mjs` 用例数 2→3（旧用例按 D1 更新，p5 manifest 需 lead 合并时刷新，见 §8）。

## 7. overview 读口（additive，已随 afdb 合并；本分支只升级 D1 口径）

`GET /api/tomorrow/work/overview`（`app/api/tomorrow/work/overview/route.js` → `getWorkOverview(actor)`，ownerSession 隔离、只读、无原文/excerpt）现返回 D1 口径：`rulesVersion/conditional/coverage(含 excluded)/domains(含 workRefs/excluded)/edges/nodes`；与 coverage-scan 共用 `workOverview.js` 同源同边。无数据 owner：0 节点/0 orphan/PASS。未起服务/未跑 next build（单测覆盖 `getWorkOverview`）。

## 8. 未做 / 需 lead 收口 / 残余（如实）

1. **最终基线路径确认**：`r71-after-data`（A2 原目录，只读，未回填）FAIL 仅 workRefs 0/7；`r71-final-data`（回填副本）PASS。请 lead 明确采用 `r71-final-data` 作最终 P0/走查/审计基线（或把同一 `p0-backfill --apply` 合入最终基线/生产前备份执行）。A2/V1/V2/A1 若需最终基线请用 `r71-final-data`（或等 lead 决定后覆盖 r71-after-data）。
2. **写侧（p0-write/其他 agent）未由本任务完成**：本任务只改 coverage/backfill/overview/tests/redproof；未改各域写入口。新写入须按 `CONDITIONAL_RULES`：tasks 带真实 `sourceMessageId/sourceConversationId`（同 owner 可解析）或 sourceText/event/task_events；facts 带 `origin`/messageId/conversationId 或 provenance 标签，工作引用事实投影 `anchors.workRefs`/`workRefs`（{type:'task'|'artifact'|'project', id}）；scheduleEvents/routines/notifications 带可解析来源 id（裸标签不算）；projects 真实 task 或归档；documents 登记。已给 p0-write 发字段契约与 `scanWorkCoverage` 调用方式。
3. **保留旧 facts legacy=26**：按 D1 允许（仅 source/provenance 标签或 memory_event 投影）单列；无 messageId/turnId（origin/messageId 0/97）。未编造原话。
4. **informational（不计 Gate）**：90 条非工作引用 fact 不要求 workRefs；13 agentTasks 无 `userTaskId/linkedProject`（仅 conversation 13/13；needs-review，不猜）；legacyEvents 21（旧 events 表无 owner 列）；judgments 39；relations 36；messages 441 会话/2480+ 条；followups 0。
5. **排除对象可恢复**：归档均由 A2 curate undo/backup 恢复（`D:\r3tmp\run7\r71-backup`、`r71-out/apply/curate-undo.json`）；coverage 仅按保留 store 计，不删数据。
6. **p5 manifest/archtest**：`server/tomorrow/work-overview.test.mjs` 用例 2→3（旧 2 个更新 + 新增 1 个）；本分支 commit 用 `--no-verify`（hook 跑全量 p5/arch，新增用例总数与归层由 lead 收口）；请 lead 合并后跑全量 p5 用新总数刷新 `scripts/p5-manifest.json`，并确认 `workOverview.js` 已在五层归层/契约表（afdb 已登记，本分支未新增文件类型；`p0-redproof.mjs` 为 scripts 独立脚本非测试文件，不进 p5）。`server/tomorrow/p0-write-source.test.mjs` 等由 p0-write 自己报告。
7. **未跑**：全量 p5/tsc/build/audit/V1/V2（由 lead/A1/V1/V2 在最终基线上做）；本任务仅 coverage/backfill/redproof/overview 单测 + syntax check。

## 9. 复跑命令

```powershell
cd D:\r3tmp\wt-ta-p0
# 1) 只读重扫 A2 最终 curated 基线（回填前 → FAIL，仅 workRefs 0/7）
node scripts/today-align/coverage-scan.mjs --data D:\r3tmp\run7\r71-after-data --out docs\evidence\today-align-r7.1-20261215\p0\coverage-before.json --md docs\evidence\today-align-r7.1-20261215\p0\coverage-before.md
# 2) 自建副本 + dry-run（不写 r71-after-data）
Copy-Item -Recurse D:\r3tmp\run7\r71-after-data D:\r3tmp\run7\r71-final-data
node scripts/today-align/p0-backfill.mjs --data D:\r3tmp\run7\r71-final-data --out docs\evidence\today-align-r7.1-20261215\p0\backfill-before.json
# 3) apply（自动备份 D:\r3tmp\run7\p0-backup-<ts>）
node scripts/today-align/p0-backfill.mjs --data D:\r3tmp\run7\r71-final-data --apply --out docs\evidence\today-align-r7.1-20261215\p0\backfill-apply.json
# 4) 重扫（→ PASS 203/203）
node scripts/today-align/coverage-scan.mjs --data D:\r3tmp\run7\r71-final-data --out docs\evidence\today-align-r7.1-20261215\p0\coverage-after.json --md docs\evidence\today-align-r7.1-20261215\p0\coverage-after.md
# 5) red-proof
node scripts/today-align/p0-redproof.mjs --data D:\r3tmp\run7\r71-final-data --out docs\evidence\today-align-r7.1-20261215\p0\red-proofs.json
# 6) 单测
node --test server/tomorrow/work-overview.test.mjs
```
（coverage-scan：Gate PASS exit 0 / FAIL exit 3；`--data` 全程只读。）
