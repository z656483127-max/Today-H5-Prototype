# A2 · 事实分型/过滤 + 基线清理（curate-baseline）证据摘要

> 分支 `dsh/ta-a2-data`（worktree `D:\r3tmp\wt-ta-a2-data`，基于 origin/master `85eb54c7`）。
> 时钟注入 `--now 2026-12-14T20:30:00Z` → 业务日（Asia/Shanghai）`2026-12-15`。
> **未写生产**：curate 只对副本 `D:\r3tmp\run7\a2-copy`（before-data 在 `2026-12-14T20:36Z` 的拷贝）执行；`before-data` 本身未写（它是 before 实例的活目录，20:40 后被外部写入；dry-run/apply 以同一备份快照 `D:\r3tmp\run7\a2-backup` 为准，dry-run 在备份快照上重跑，before 完全一致，`dataUnchanged=true`）。
> 生产 apply 由 lead 备份后执行（脚本对疑似生产/git 工作树 data 默认拒绝，需显式 `--allow-production`）。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `server/tomorrow/memory/factKind.js` | 六类 factKind 纯函数 + `eligibleUserFacts` / `explainFactEligibility` / `classifyFactKindDetailed` / `isLowQualityFactText`；零依赖、保守、可解释 |
| `server/tomorrow/memory/autoCommit.js` | `splitForCommit`/`autoCommitEligible` 对 `system_outcome`/`meta_test` 整条丢弃（不直写、不进待确认；`fileCommitEligible` 同口径） |
| `server/tomorrow/memory.js` | `save()` 新写/更新时落 `factKind` + `factKindReason`；旧无 factKind 数据不迁移（读时推断） |
| `server/tomorrow/memory/profile.js` | `buildProfiles` 只吃 eligible facts（taboo 仍仅作 tabooRefs / citations 来源）；`generatedFrom` 不含 system/meta |
| `server/tomorrow/memory/summary.js` | `summarySources` 接入 `eligibleUserFacts`（memorySummary 输入 0 污染） |
| `server/tomorrow/memory/chatContext.js` | `buildChatContext` 侧聊注入过滤 system/meta/低质（certainties:null，不改变既有可见性口径） |
| `scripts/today-align/curate-baseline.mjs` | 基线清理：dry-run（默认只读）→ 备份+校验 → apply → 校验/前后报告；`--undo` / `--restore-backup` 可逆 |
| `scripts/today-align/curate-baseline.test.mjs` | node --test：dry-run 只读、apply 备份/归档、undo、restore-backup 全链路 1/1 通过 |
| `scripts/today-align/coverage-scan.mjs` | P0 全来源关联轻量只读缺口扫描（不是 Gate 证明、不回填）→ `P0-gap.json`（after）/ `P0-gap-before.json` |
| `server/tomorrow/memory/factKind.test.mjs` | node --test：分类正反例、旧数据推断、eligible 过滤、autoCommit、save、profile/summary/chatContext 8/8 通过 |
| `docs/evidence/today-align-r7-20261214/a2/curate-dry-run-report.json` / `curate-apply-report.json` | 全量 keep/archive/needs-review/统计/前后/校验（dry-run 在备份快照上重跑，`before` 与 apply 完全一致） |
| `.../classification-counts.json` | 精简分类计数（含归档规则分布、junk 清单、needs-review、profile/brief/derived） |
| `.../apply-verification.txt`、`.../recovery-undo-compare.txt`、`.../recovery-restore-compare.txt` | 真 memory store 读取校验、undo/restore 与备份快照逐项 SAME 证明 |
| `.../tests-*.txt` | 新测试 + memory 相关回归输出 |
| `.../after-surface-scan.txt` | apply 后读面黑名单复扫：kept facts / userFacts / memorySummary / tasks / active docs / proactive 命中 0；仅 1 条 deny 照见候选（用户已拒绝，保留） |
| `.../curate-undo.json` | apply 前快照（JSON 整份 + SQLite 行级），可 `--undo` 回滚 |

## 2. factKind 契约（给 A1/A5 接入）

```js
import { classifyFactKind, classifyFactKindDetailed, eligibleUserFacts, explainFactEligibility } from './memory/factKind.js';
FACT_KINDS = ['user_fact','preference','commitment','event','system_outcome','meta_test']
ELIGIBLE_FACT_KINDS = ['user_fact','preference','commitment','event']
INELIGIBLE_FACT_KINDS = ['system_outcome','meta_test']
classifyFactKind(text, meta?) -> kind      // meta 可传 fact 对象（factKind/provenance/source/subject/type/certainty/expiresAt）
classifyFactKindDetailed(text, meta?) -> {kind, eligible, rule, reasons[]}
explainFactEligibility(fact, {now, certainties=['stated','confirmed'], excludeLowQuality=true}) -> {eligible, kind, rule, reasons[]}
eligibleUserFacts(factsOr{items|facts}, opts) -> fact[]   // 不改入参；旧无 factKind 读时推断；可按 owner 先过滤
```

- 规则优先级：硬排除（`system_outcome` → `meta_test`）＞ 已落 `factKind`（provided）＞ 文本软分类（commitment → event → preference → user_fact）。错标 `factKind:user_fact` 的强测试/系统文本仍会纠偏。
- `eligibleUserFacts` 默认：kind eligible + 非 taboo + 非 denied + 未过期 + `stated/confirmed`（传 `{certainties:null}` 保留 inferred）+ 质量门（问句/寒暄/纯请求/碎片/提醒模板/裸动作碎片）；`{now:null}` 不看过期；`{excludeLowQuality:false}` 只按 kind/状态。
- `autoCommit`：`我替你办成了…`、`已创建任务…`、`用户让我生成…`、`给任务…做一份…`、助手口吻整段 → `system_outcome`；`GA26/验收/虚构事实/测试口令/ttf/XVAL/A-MEM-ONLY/开发者/后端调整/演示文稿11页` → `meta_test`；二者既不 `commit` 也不进 `pending`（活动/产物层已有记录）。真实陈述（花生过敏/美式/答应过/交季度报告/复查等）照常 commit。
- 兼容旧数据：旧 facts 无 `factKind` → 读时按文本/元数据推断；curate apply 才给保留的旧 fact 补 `factKind`（dry-run 报告 `factKindTouched=95`）。`taboo` 是独立禁忌轴，不贴六分类。
- A5 读口接入建议（我未并行改 A5 文件）：insights/insight_candidates/proactive/ideas/readModels 读 facts 时统一 `eligibleUserFacts(facts, {now})`；`memory/profile.js`、`memory/summary.js`、`memory/chatContext.js` 已在 memory 内接入。A1 `facts_hygiene` 可直接复用 `classifyFactKind`/`eligibleUserFacts`（黑名单命中 `演示文稿…11页` 已按 meta_test 处理）。

## 3. 基线数字（before → after，副本 apply）

快照：`D:\r3tmp\run7\before-data` @ 2026-12-14T20:36Z 拷贝 `a2-copy`；`before` facts 152 / tasks 129（全 actor）。

| 域 | before | 动作 | after |
|---|---|---|---|
| facts（memory.json） | 152（eligibleBroad 95；system/meta 51；junk 6） | 归档 **57** = meta_test 18 + system_outcome 33 + 低质 junk 6；保留 95（全部 eligible；补 factKind 95） | 95（system_outcome 0、meta_test 0、eligibleBroad 95、eligibleProfile 74）；archive 57 |
| facts kind 分布（before 推断 → after） | user_fact 40 / preference 29 / commitment 11 / event 21 / system_outcome 33 / meta_test 18 | — | user_fact 37 / preference 28 / commitment 11 / event 19 / system_outcome 0 / meta_test 0 |
| tasks（app.sqlite） | 129（open 104，testLike 66） | 归档 **66** 测试/验收/回归/seed 任务（移入 `curate_archive` 表，整行原文）；demo 链 3 个 task/plan 强制保留 | 63（open 45，testLike 0）；queued 8；`curate_archive(domain=task)=66` |
| 日程 tomorrow_schedule_events | 10 行（active 8） | 2 条测试日程 soft-delete（`deleted_at`）：验收日程1797108966、风险一验证1797109302 | active 6（测试 active 0）；另有 3 条此前已软删的验收日程只报告 |
| calendar.json | 4 entries | 3 条归档（2×验收用日程·可删除、GR2任务成功mxgvl3pi交材料）；保留 跟王总开会 | 1 entry |
| work-artifacts.json | 7 | 归档 4（今天的安排×2、把下周三评审[孤儿 visual]、今日AI动态·2026年12月15日[0 来源孤儿]） | **3 保留**：客户提案、带豆包去洗澡 · 周报、带豆包去洗澡 · 照护清单 |
| tomorrow_documents | 135（active 30 / deleted 105） | 6 条测试/验收/冒烟/GR2 文档 status=archived（可恢复）：冒烟测试文档 13 18 21、GR2演示文档mxgvht6e、GA26 验收清单、测试聊天归并、聊天归并验证B、bug-hunt-concurrent-1797088247 | active 24 / archived 6 / deleted 105（未删除字节/版本） |
| tomorrow_projects | 1（验收项目1797108966，active） | 空壳 → status=archived（taskCount 0；不造假归属） | active 0 / archived 1 |
| insight_candidates（照见派生） | 49（pending 44 / graduate 4 / deny 1） | 48 条 pending+graduate 归档进 `curate_archive(domain=insight_candidate)`（旧事件流生成、含测试/元问题污染）；保留 deny 用户决定 | 1（deny） |
| proactive-queue（重要发现派生） | 100（unread 100） | 剔除 56 条由被归档 fact 生成/文本命中 system/meta 的 nudge | 44（unread 44） |
| memory profiles | 43（memorySummary 6 / diary 37） | 移除 3 条来源含被归档 fact 的 stale memorySummary；按清理后 95 facts **重算 userFacts 13 条**（规则画像） | 53（memorySummary 3 保留 / diary 37 / userFacts 13） |
| brief-schedule | 6 jobs | 清今日 job（本次 0 条）+ 按业务日 `2026-12-15` 重建 morning：14 actor 尝试，仅 own-29f1… 有内容：**“今天 1 件事：带豆包去洗澡。慢慢来，不着急。”**（含测试任务/污染任务不再出现；own-887 现 no_content） | 7 jobs |

## 4. 归档清单与可恢复

- facts：`memory.json.facts` 移出 57 条 → `memory.json.archive[]`；每行保留原文全部字段 + `archivedAt/archivedBy:'curate-baseline'/reason/archiveReasonCode/factKind/factKindReason/originalFactKind`；同时擦除对应 histories 行（否则 store 校验失败；histories 在 undo 快照里）。
  - junk 6 条（低质，非系统/测试）：`的关键码是什么`、`别推荐了`、`什么来着`、`给客户回电话`、`明天下午四点给客户回电话`、`每天9点提醒我上课`。
  - 51 条不可入懂你层：meta_test 18（GA26×3、验收/虚构事实×6、fixture_token 6、测试口令 1、开发者 1、演示文稿11页 1）+ system_outcome 33（我替你办成了×30、助手回复误存×2、一次性请求 1）。
- tasks：测试任务整行原文存 `app.sqlite` 的 `curate_archive(domain='task', row_json)` 后从 `tasks` 删除（不直接删；`--undo` 插回并清 archive 行）。
- 日程：`deleted_at` soft delete；文档：`status='archived'`；项目：`status='archived'`；insight_candidates：整行原文进 `curate_archive` 后删除。
- 其他 JSON（work-artifacts/calendar/proactive-queue/brief-schedule/memory/profiles/histories）：undo 日志保存 apply 前整份快照。
- **恢复证明**（副本上实测，均返回 0 且校验 OK）：
  - `--undo curate-undo.json --apply` → 与备份快照逐项 SAME（memory/work-artifacts/calendar/proactive-queue/brief-schedule/tasks/schedule/docs/projects/candidates 全部 SAME；`curate_archive` 0 行）。
  - `--restore-backup a2-backup --apply` → 827 文件 hash 校验并恢复；与备份快照全部 SAME；`PRAGMA integrity_check` = ok。
  - 备份 `D:\r3tmp\run7\a2-backup`：827 files / 26,591,873 bytes / manifest hash 二次校验 / SQLite backup integrity ok。

## 5. needs-review（只报告，不自动合并/不自动归档）

- 任务长期逾期/长期挂起 **4** 条：`跟王总开会`(succeeded, due 逾期10d)、`你可以帮我做一个提醒明天五点开会`(succeeded, 8d)、`和李总开会（明天下午3点）`(queued, 8d)、`和李总开会`(queued, 8d)。
- 同题重复组 **7** 组（含 5 组冲突）：
  - 冲突：交话费（2）、给客户回电话（3，含客户提案来源 plan-88915812d3b2bee5）、开会（4）、交季度报告（2：due 12-20 vs 12-16）、上课（8，为连续多日课程，实为系列日程误报“冲突”可忽略）。
  - 同题同截止：明天行动清单（2 项）（2，跨账号各一）、睡觉（2）。
  - 均未自动合并/归档；Today/重要发现仍可能看到重复任务 → 需 lead/用户决策（本轮按任务卡只报告）。
- facts needs-review 3：demo 链引用但被归档的 `fact-9046f246…`（验收任务a5be3a开会，见风险）、可人工豁免候选 `演示文稿…11页`、被保留的多主题合并候选 `fact-330da342…`（未拆未删）。
  - ⚠️ 演示链/客户提案风险：`带豆包去洗澡 · 照护清单` 的 sources/sectionRefs 引用了 `fact-9046f246…`（验收任务a5be3a开会）；产物与任务强制保留、该 fact 原文进 archive（可核实），但来源在归档区。按任务口径 QA/验收事实必须归档，读口 `eligibleUserFacts` 已过滤不进懂你层；请 lead 确认接受或恢复该 fact（`--undo` 可整体回滚）。
- already soft-deleted/deleted 的测试项（只报告）：3 条旧验收日程、55 条旧 deleted 测试文档。

## 6. 风险 / 未做 / 需 lead

- **P0 只做了轻量缺口扫描（不是 Gate 证明、未回填）**：新增 `scripts/today-align/coverage-scan.mjs`（只读）；对 apply 后副本输出 `P0-gap.json`（15 域 / 2291 对象 / 8 ownerless [旧 null-owner tasks] / 12 域有 gap），对备份快照输出 `P0-gap-before.json`。硬缺口（实查，不计完成）：`tasks.project_id` 全 null（63/63 after；129/129 before）；旧 facts messageId/turnId `messageLinked=0/95`（仅 source/provenance 标签 → legacy）；`tomorrow_schedule_events` 无 derivedFrom/source 列；`tomorrow_documents` 无 sourceRefs 列；`agentTasks` 13/13 无 userTaskId/projectId；`tomorrow_events` 1859 行中 testish 28 行未清理（A5/ P0 范围）。P0 全来源 100% 归属/必达边/overview 一致性 Gate 未由本报告证明，仍归 P0/lead。
- 未清理 `tomorrow_events` / `x9.json` / `relations.json` / `proactive-shadow.json` / `extract-pending.json`（A5/P0 范围）；`task_events`/`task_attempts` 历史行保留（可能仍含测试任务标题）。
- `memorySummary` 模型画像：仅移除 stale 3 条（来源含被归档 fact）；无法离线重算，待下一轮模型任务；`userFacts` 规则画像已重算 13 条。diaries 未动（含历史测试期内容）。
- 未重建 `insight_board`（原本空）；`insight_candidates` 清缓存后照见可能暂时空 → A5 重建后按过滤事件出诚实内容。
- tasks“重复/冲突”仍留给 lead/用户决策；`上课` 8 条被规则记为冲突组但语义是系列日程，建议豁免。
- 生产 apply：必须先停 before/生产实例（脚本见 `memory.json.lock` 会拒绝）并备份；对生产路径需 `--allow-production`（仅 lead 使用）；生产 authn 需 `--authn` 才能重建 brief。其它 actor 的 memorySummary/旧数据按同一规则处理。
- V2 before 数字口径：V2 报“facts 70 中约 19 条 junk / 画像 10 条注入污染”是另一快照/视图（新号注入 10 条后的画像），与我们 before 快照 152 facts 全 actor 的口径不同；对应关系：本快照 51 条 system/meta（33+18）+6 条低质 junk 全归档，3 条 stale memorySummary 移除，proactive 56 条、insight 候选 48 条清除；新注入的 10 类文本由 `factKind`/`autoCommit`/`memory.save` + 读口过滤覆盖（见 factKind 单测正反例），after 由 V2 重测。

## 7. 测试

- `node --test server/tomorrow/memory/factKind.test.mjs` → **8/8 pass**（分类正反例、旧数据推断、eligible 质量门、autoCommit 系统动作/测试不进 commit/pending、memory.save 落 factKind、buildProfiles/summarySources/buildChatContext 过滤）。
- `node --test scripts/today-align/curate-baseline.test.mjs` → **1/1 pass**（fixture：dry-run 只读→apply 备份+校验+归档+派生清理→undo 逻辑全等→restore-backup 全等）。
- memory 相关回归批次（65 文件）→ **479 tests / 461 pass / 18 fail**；18 fail 全为既有 Next route/HTTP 测试在纯 `node --test` 下 `NextResponse` 不可用（`memoryHttp.js:39`），已在未改动 worktree `D:\r3tmp\wt-ta-a5-quality` 复现同一 `memoryDecay.test.mjs` 失败 → 非 A2 回归。相关 profile/summary/autoCommit/quality/citations/chat injection 等 89 项定向全过。
- 其它：未跑全量 p5/tsc/build（lead 汇总时跑）；本分支未改 registry/manifest/env（新测试 `server/tomorrow/memory/factKind.test.mjs`、`scripts/today-align/curate-baseline.test.mjs` 需 lead 登记；`scripts/today-align/curate-baseline.mjs` 为新增脚本）。
