# A2 · R7.1 回炉短轮证据（2026-12-15）

分支 `dsh/ta-a2-r71`（从 `afdb7434` 开）；worktree `D:\r3tmp\wt-ta-a2-data`。只副本 apply，**未写生产**。
最终 curated 基线：`D:\r3tmp\run7\r71-after-data`（`before-data` 生产只读新拷贝 12:51 复制 → R7.1 curate apply；`--now 2026-12-14T21:30:00Z` → 业务日 2026-12-15）。
备份 `D:\r3tmp\run7\r71-backup`（833 files / 26,718,220 bytes / manifest 二次 hash 校验 / SQLite integrity ok）；undo `D:\r3tmp\run7\r71-out\apply\curate-undo.json`（副本 `r71-after-data/curation/curate-undo.json`）。
本目录：`curate-apply-report.json`（全量 keep/archive/needs-review/前后/校验）、`curate-dry-run-report.json`（同快照重跑，before 一致、`dataUnchanged=true`）、`classification-counts.json`、`curate-undo.json`、`tests.txt`、`recovery-undo-compare.txt`、`recovery-restore-compare.txt`、`p0-gap-before-p0-backfill.json`（旧 coverage-scan 只读；待 P0 R7.1 回填/条件规则）。

## 1. 数字（before → after）

| 域 | before | 动作 | after |
|---|---|---|---|
| facts | 156（eligibleBroad 96；system_outcome 35 / meta_test 19） | 归档 **59** = system_outcome 35 + meta_test 18 + junk 6；**保留 1 条 meta_test `fact-9046f246…`**（照护清单引用→强制不归档） | **97**（user_fact 36 / preference 29 / commitment 11 / event 20 / meta_test 1）；archive 59 |
| tasks | 129（open 104，ownerless 8） | 归档 **88** = test_seed_task 66（含 `一分钟后` testOpen=2）+ ownerless 8 + sourceless_open_legacy 8（P0 列出 8 条无来源旧 queued）+ D4 重复 6 | **41**（open 33；ownerless 0；testLike 0） |
| work-artifacts | 10 | 归档 **9**；保留 **1 = 带豆包去洗澡 · 照护清单**（hash `XG-ws77qrHpjmr…` / doc-338d048f…） | 1 |
| docs（tomorrow_documents） | 138（active 32 / deleted 105） | active 归档 **32**（旧文档无登记/测试文档） | active **1**（仅照护清单）；archived 32；deleted 105 |
| schedule events | 11（active 7） | active 全归档（soft delete）：验收×2 + 风险验证 + 上课×4 + **交方案**（旧表无来源列，D1）；已删 4 保持 | active **0** |
| calendar.json | 4 | 归档 3 测试/GR2；保留 `跟王总开会`（derivedFrom 可核实） | 1 |
| projects | 1 active（验收项目空壳） | archived | active 0 / archived 1 |
| notifications | 2（验收提醒-通知中心 / 验收例程-到点提醒） | 归档 2（items=[]，undo 可恢复） | 0 |
| routines | 1（做简报，无来源） | 归档 1（routines=[]） | 0 |
| insight_candidates | 50（pending 45/graduate 4/deny 1） | 归档 49 派生候选；保留 deny 1 | 1 |
| proactive-queue | 100 | 剔除 63 条由被归档 fact 派生/命中 system-meta 的 nudge | 37 |
| profiles | 45 | 移除 3 stale memorySummary + 按清理后 facts 重算 userFacts 14 | 56 |
| brief-schedule | 6 jobs | 今日 job 0 条清除 → 重建 morning：仅 own-29f1 有内容 **“今天 1 件事：带豆包去洗澡。慢慢来，不着急。”** | 7 jobs |

## 2. 决策落实

- **D2**：QA 金丝雀「一个关键密码：橙色瀑布 40」→ `meta_test` 归档（`factKind.js` 新规则 `qa_canary_password`；`fact-eb39e8b7…` 在 archive，原文+reason 保留）。「的关键码是什么」仍按 junk 归档。
- **D3**：旧客户提案 `HIroE9SQuEMtik…`（客户提案）→ `old_client_proposal_d3`；旧周报 `k3j2WMnP3kireq…`（带豆包去洗澡 · 周报）→ `old_weekly_d3`；其余旧/测试产物（提案文档/照护安排/带豆包去洗澡 new weekly/今天的安排×2/把下周三评审/今日AI动态）→ 归档/不进基线；**只保留照护清单**。照护清单的 `sources[]`（8）与 `sections.sourceRefs`（7 facts + task）**全部可解析、无 dangling**。**`fact-9046f246-ab74-49ae-9553-940fe8d6d708` 强制保留**（`artifactRefKept`，factKind=meta_test 如实标注；读口 `eligibleUserFacts` 过滤不进懂你层；A1 按 lead 口径把被 artifact 引用 meta 作 legacy source 单列/豁免）。规则：**被存活 artifact 引用的 fact 永不归档**（facts loop 里 `artifactFactRefs.has(f.factId)` → keep + 记录）。
- **D4**（按 owner 分组；keep = 仍待办优先 → 有明确截止优先 → 最新 createdAt；记录 basis，整行归档可 undo；**无静默猜**）：
  - 睡觉×3：keep `task-mxkbsr15-ntqa`（睡觉，due 1797074580000）；归档 `task-mxk94tcb-7e0o`（睡觉提醒）、`task-mxkh0l06-1yyj`（睡觉，无 due）— conflict basis：保留有明确截止且最新创建的一条。
  - 开会×2：keep `plan-190fecb48d58b1be`（open）；归档 `plan-04a82a3d7f58afd4`（done）。另 owner 84806b5a 开会×2 同规则 keep `plan-c88ed718c0932ec3` 归档 `plan-41c12bfe5855ba34`（canceled）。
  - 取快递×2：keep `plan-d4483f08abaf8331`（去取快递，created 16:26:43）；归档 `task-mxdhd1yx-dp9t`（取快递，created 16:24:10）。
  - 交季度报告×2：keep **`task-mxk957ci-w5p8`**（created 12-12 10:08 较新原话；due 1797415200000 = 2026-12-16 10:00Z? duePrecision=**day**）；归档 `task-mxinpq7v-bqf2`（created 12-11，duePrecision=week）。冲突以最新明确原话为准，未猜。
  - 交话费×2：keep `task-mxdhcpms-yfkj`；归档 canceled `plan-b4a13625b770004c`。
  - testOpen=2：`plan-c53f50353790f8ac`（一分钟后提醒我，succeeded open）、`plan-2f19076868a69dc0`（一分钟后提醒我睡觉，succeeded open）随 `一分钟后` 规则归档；testLike 0，testOpen 0。完整 dedupe/keep/archived 见 `curate-apply-report.json.plan.tasks.dedupe` 与 `classification-counts.json.tasks.dedupe`。
- **B2**：`work-notifications.json` 2 条验收通知归档（空）；`server/tomorrow/memory/accomplishments.js`：`recordAccomplishment` **不再写 raw facts**（只返回 `{ok:true, skipped:'raw_facts_disabled', activity}`；不读写 memory；活动/产物/任务层原有记录保留）；`listAccomplishments` 不再展示任何「我替你办成了…」raw fact（旧 35 条 system_outcome 全归档）；`/api/tomorrow/memory/about-me` 保留且诚实返回 `items:[]`；`accomplishments.test.mjs` 按新契约重写（6/6）。A5 接 UI 空态。
- **U2 复盘记忆新增**：A5 读口 `readMemories` 实时读当前 facts（禁 taboo）；本 curate 已将污染/测试/系统 fact 归档 → 记忆新增=实际保留 facts；旧 `tomorrow_review_reports`（stats_json 含旧 109 等）**未离线重算**，A5 读口按 stale/实时口径处理（已列 notDone）。
- **D1**：owner=NULL 8 旧后台 tasks 归档；8 条 P0 列出的无来源旧 queued 归档（`sourceless_open_legacy`：盘点库存/把方案定稿/检查周五要交的方案/交材料/提醒：明天下午三点/与小周沟通安排/和李总开会（明天下午3点）/和李总开会）；31 条旧 docs + 1 条测试 docs 归档（仅留照护清单）；routines/notifications/scheduleEvents/空壳 project 归档。归档标记：tasks→`curate_archive(domain='task')`+从 tasks 删除；tasks 无 status=archived（按 P0 兼容口径）；docs status='archived'；events deleted_at；projects status='archived'；routines/notifications 从 JSON 数组移除（undo 快照含原文）。

## 3. 可恢复（实测）

- `--undo curate-undo.json --apply`（副本 `r71-undo-copy`）→ 与 `r71-backup` 逐项 **SAME**：memory/work-artifacts/calendar/proactive-queue/brief-schedule/work-notifications/routines + tasks/schedule/docs/projects/candidates；`recovery-undo-compare.txt`（ALL_SAME true）。
- `--restore-backup r71-backup --apply`（副本 `r71-restore-copy`）→ 833 文件 hash 校验恢复，逐项 **SAME**；`recovery-restore-compare.txt`（ALL_SAME true）；SQLite integrity ok。`r71-after-data` 始终保持 applied 状态未被 undo/restore 测试触碰。
- 备份：`r71-backup` 833 files / 26,718,220 bytes；manifest + 二次 hash 校验 + SQLite `integrity_check=ok`；`verification.ok=true` 全 18 项不变量（含 artifactRefsResolvableNoDangling / artifactRefFact9046Kept / noD4DuplicateGroupsRemaining / noOwnerlessTasksLeft / acceptanceNotificationsArchived / sourcelessRoutinesArchived / onlyCareListDocActive / scheduleEventsAllArchivedCalendarRealKept 等）。

## 4. 测试

- `node --test server/tomorrow/memory/accomplishments.test.mjs server/tomorrow/memory/factKind.test.mjs scripts/today-align/curate-baseline.test.mjs` → **15 tests / 15 pass / 0 fail**（accomplishments 6 + factKind 8 + curate 1）。`tests.txt`。
- curate 测试覆盖：dry-run 只读 → apply（备份+校验+D2/D3/D4/B2/D1）→ undo 逻辑全等 → 再次 apply → restore-backup 全等；含照护清单引用 meta fact 强制保留/不 dangling、D4 basis、testOpen、ownerless、sourceless、通知/例程/日程/文档归档。
- 未跑全量 p5/tsc/build（lead 汇总跑）；“unregistered tests” hook 由 lead 登记（新增 `scripts/today-align/curate-baseline.test.mjs` 已存在；R7.1 未新增测试文件，仅改既有 `server/tomorrow/memory/accomplishments.test.mjs` / `factKind.test.mjs`，p5 已登记）。

## 5. P0 衔接（给 p0-coverage / lead）

- 旧 `coverage-scan.mjs` 只读扫 `r71-after-data`（`p0-gap-before-p0-backfill.json`）：**ownerOrphan=0**；sourceOrphan=1 = 仅 **projects 的 archived `验收项目1797108966`**（旧扫描未排除 archived project；R7.1 条件规则按 projects 非 active 排除→应 0）；tasks.source 41/41、facts.source 97/97、artifact.source/anchor/sourcesExpanded 1/1、calendar.derivedFrom 1/1、documents.registration 1/1、scheduleEvents/routines/notifications 空域 n/a、agentTasks.conversation 13/13；`fact.workRefs 0/97` 待 **P0 回填**（仅真实工作引用：task.memoryRefs/artifact sources/sections.sourceRefs/taskId 反向投影；不得全量硬造）；`fact.artifactRefs 7/7`（事实存在性已过）。P0 回填请在自己副本/经 lead 同意后合入；本目录 baseline 报告是回填前状态。
- `交方案`（cal-11cff8a6…）已按“旧 scheduleEvents 无来源列”归档；如 P0/lead 决定保留并回填，可由 `curate-undo.json` 恢复该行（JSON 整份 undo 会回滚全部；单行恢复请用 undo.sqlite.scheduleEvents 或备份）。
- 剩余 tasks 41 条均过旧 coverage `task.source`（含 result.sourceText/来源引文或 conversation）；`sourceless_open_legacy` 8 条已归档。
- 风险：`fact-9046` 保留 raw facts（meta_test）→ A1 facts 检查按 D3 作 legacy source 豁免/单列（不进 profile/insight/proactive/ideas）；`tomorrow_events` 1859 行事件流未清（A5/P0 范围，照见候选已清缓存）；task_events/attempts 历史未清；memorySummary 待模型重写；`tomorrow_review_reports` 旧快照未重算；`work-followups.json` 保留（交方案 followup，可供 P0 参考）。
