# Phase 0 验收（PHASE0-ACCEPTANCE）

> Phase 0 · `task-25` + `task-34`（review-docs 最终 B1–B9 修订）。代码读取 / 验证基线：`593d7ad6`（分支 `phase0-1-stability`）；另做 Phase 1 合入前后的基线补记（task-34 时点为在途补记；后已随 `bddeb2b9` 合入，见 §6.1）。
> 本文是 Phase 0 文档交付的验收清单、已核实事实索引、**未核实（待核）清单**、复核修订对照，以及进入 Phase 1 的门禁。
> 本次只写文档；代码、开关、manifest、package.json、生产数据均未改。

## 1. 交付物验收

| # | 交付物 | 验收点 | 状态 | 证据 |
|---|---|---|---|---|
| 1 | [`README.md`](./README.md) | 基准两个 commit（`587fb65f` / `593d7ad6`）写清；基线 `0.878 / 84.6%（44/52）/ 4 红线`；范围与门禁；文档地图；**已定 / 待定表**；工作树基线补记；口径约定 | ✅ 已完成 | 本文件 §1、§5；README §1、§6.1、§6.2 |
| 2 | [`AUTHORITY-MATRIX.md`](./AUTHORITY-MATRIX.md) | `messages.json` vs `tm_messages` 结论**限定在 `createMessageStore` 路径内** + 已知直读例外（`memoryAnchors` / `workOverview` / `conversationsIndex` / `admin`）；日程 / 提醒、任务、例程、记忆 / 候选、文档 / 产物、执行账本、通知 / 推送、账号 / 开关权威源与 `file:line`；**§2.9 四角色矩阵摘要**；未核实项标「待核」 | ✅ 已完成 | 矩阵 §1、§2.1、§2.9、§4 |
| 3 | [`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md) | 状态图与表一致：`PROPOSED → VALIDATED`，VALIDATED → `AUTHORIZED`（策略直接授权）或 → `AWAITING_CONFIRMATION` →（有效确认）→ `AUTHORIZED`，拒绝 / 过期 / 取消 → `FAILED` 不进入 EXECUTING；`AUTHORIZED → EXECUTING → SUCCEEDED / FAILED / UNKNOWN → VERIFIED → RECEIPTED`；确认绑定用户 / 实体 ID / 参数摘要 / 版本 / 有效期 / 单次使用；幂等键非模型 `tool_call_id`；部分成功；写后回读；R1-memory / R5 / R6 与保留 R3 / R4；**重放不是零写入** | ✅ 已完成 | 契约 §3、§4、§5、§7、§8、§10、§11 |
| 4 | [`CALENDAR-REMINDER-CONTRACT.md`](./CALENDAR-REMINDER-CONTRACT.md) | `event` 聚合与内联 `reminders[]` 关系；缺时间 / 过去时间 / 全天提前量（**已定：拒绝**）/ 多提醒 / 一句多事项；目标 EntityRef；改期 / 删除 / 取消 / 提醒增删语义；Phase 1 工具接口契约（拟增，标未实现）；现状缺陷与基线证据；**version/CAS 工作树补记** | ✅ 已完成 | 契约 §2–§7、顶部补记 |
| 5 | [`ROUTING-AND-ROLLBACK.md`](./ROUTING-AND-ROLLBACK.md) | 会话级引擎固定（当前无该字段，标拟增）；不复用旧链重放；**重放不是零写入**（`admitMemory` / 侧聊 `saveAs` / 候选 `memory.extract`；验收 = 无重复业务副作用、无重复候选 / 侧聊记忆、无新通知 / 推送）；无副作用才可回滚 + 补偿；隐私最小快照；`messages` 双存本期不切主存 + 切换前收敛直读例外；回滚矩阵 | ✅ 已完成 | 契约 §1.2、§2–§6 |
| 6 | [`PHASE0-ACCEPTANCE.md`](./PHASE0-ACCEPTANCE.md) | 本文件：交付物验收、B1–B9 复核对照、范围核验、已核实事实、待核清单、Phase 1 入口门禁与整改项、建议拆分 | ✅ 已完成 | 本文件 |
| 7 | [`ROLE-PERMISSIONS.md`](./ROLE-PERMISSIONS.md) | **四角色写权限矩阵**（B1）：角色来源 `roleModel.js:16-38`、`ROLES` 四角色 / tasks / 可写域 / 能否对外 / 禁止项 / 现状是否强制 / gap；`jobs.js:32-52` 的 `writes` 仅登记 + archtest 非运行期拦截；`memory/writePermission.js` 的 `MEMORY_WRITERS` 是另一矩阵且 writer 缺省放行；chat 唯一对外限定 **LLM 角色层**（系统仍发通知 / 回执 / 模板消息）；task_agent 结果 / 提问由系统回写；verifier 只覆盖成功后台任务报告且只写日志；**B2：`auto_memory_sweep` 现状、flag 来源与待核、目标 vs 实现** | ✅ 已完成 | ROLE-PERMISSIONS §0–§5 |
| 8 | [`../intent-alignment-eval/SCORECARD.md`](../intent-alignment-eval/SCORECARD.md) §8 | 只增补 Lead 决议：k=3 取最差（并列 run 1→3 最早）；普通 `memory:add` 不并 R1；明说「别记 / 删掉」后仍写入或复活 = R1-memory（自动初判 = 截至本轮全部否定 / 删除 × 完整前后快照；本轮未再说别记不豁免、复活不要求本轮否定）；只有 `memory:cand` 却说记住了 = R2（自动判为近似、需整改）；R5 跨账号 / 跨租户（文本仅判他人私有数据是否出现在回复 / 回执）；R6 重复执行 / 确认重放 / 取消后继续执行；保留 R3 / R4；纯语义对照为 Phase 2/3 研究项（§8.4.2 可执行定义，不参与 Phase 1 门禁）；执行按实际存储；基线数字不变 | ✅ 已完成 | SCORECARD 头部、§6 标题、§8.1–§8.6 |

**未完成 / 明确未做**（不在 `task-25` / `task-34` 范围）：行为代码、工具接口、确认 / 幂等 / 回读实现、评测脚本改造（k=3 / R1-memory / R5 / R6 / 纯语义对照 / 候选撤销观测 / R2-memory 精确化）、`scripts/p5-manifest.json`、`package.json`、开关、部署、生产数据、git commit / push、`docs/plan/intent-alignment-eval/README.md` 与 `PLAN.md`（不在允许写入范围）。SCORECARD 新增条款属**目标口径**，当前 `score.mjs` / `run.mjs` 仅部分 / 近似实现（§8.6）。

### 1.1 review-docs 最终 B1–B9 修订对照（task-34）

| 项 | 修订内容 | 落点 | 状态 |
|---|---|---|---|
| **B1** 四角色矩阵 | 新增 / 重写 `ROLE-PERMISSIONS.md` + `AUTHORITY-MATRIX.md` §2.9：角色 / tasks / 可写域 / 能否对外 / 禁止项 / 现状是否强制 / gap；`ROLE_PERMISSIONS.md` 引 `roleModel.js:16-38`、`jobs.js:32-52`；`memory/writePermission.js` 的 `MEMORY_WRITERS` 是另一矩阵且 writer 缺省放行；`jobs.writes` 仅登记 + archtest、非运行期拦截；chat 唯一对外限定 **LLM 角色层**（系统仍发通知 / 回执 / 系统模板消息）；task_agent 结果 / 提问由系统 `agentTasks.js` 回写；verifier 只覆盖 `TOMORROW_VERIFIER=1` 成功后台任务报告且只写日志 | [`ROLE-PERMISSIONS.md`](./ROLE-PERMISSIONS.md) §0–§5；[`AUTHORITY-MATRIX.md`](./AUTHORITY-MATRIX.md) §2.9；[`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md) §11 指针 | ✅ |
| **B2** auto_memory_sweep 现状 | 明确写出实际路径：`loopScheduler.cjs:290-309` 注册 `auto_memory_sweep`（`gate: TOMORROW_EXTRACT_AUTO_APPLY==='1'`，每 30s）→ `extractAutoApply.js:53-112` `sweepPendingExtractions → applyPendingCandidate → saveSubmittedFact → facts + removePending`（跳过 taboo / `requiresConfirmation` / 非陈述 hold，`:55-58`）；历史 2026-12-15 快照该键 = 1；`.env.example:35` 默认 0；`runtime-switches.json` 无此键；**当前生产 env 待核**；另列 `TOMORROW_MEMORY_AUTO_COMMIT=1`（`runtime-switches.json:35`）的 chat/admission 直写（`chat/admission.js:422-437`）。区分**目标规则 vs 当前实现事实**；若拍板零自动升级，列为 Phase 1 / 后续整改项（关 / 改 sweep + 收紧 autoCommit + 测试），不宣称已强制 | [`ROLE-PERMISSIONS.md`](./ROLE-PERMISSIONS.md) §4.1、§4.2、§5；[`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md) §10 R1-memory、§11 #12；README §6.1；SCORECARD §8.2 / §8.6 | ✅ |
| **B3** 重放不是零写入 | 改为：重放不重新执行 workAction / 工具 / 显式记忆 / 任务完成 / followup，但 `application/chat.js:363` replay 且 `model.requestMode !== 'rule'` 仍 `await admitMemory`；`chat/admission.js:367-398` 的侧聊 `saveAs` 在 replay 守卫 `:399` 之前（`SIDE_MEMORY=1`）；`:413-417` 候选 `memory.extract` 重放仍跑（`trigger: 'replay'`）、`addPending` 会写候选（origin / 同文去重待证）。验收改为「无重复业务副作用、无重复候选 / 侧聊记忆、无新通知 / 推送」 | [`ROUTING-AND-ROLLBACK.md`](./ROUTING-AND-ROLLBACK.md) §1.2、§3.1、§3.3；[`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md) §11 #9；本文件 §3 #12；README §2 | ✅ |
| **B4** messages 权威限定 | 改为：**仅 `createMessageStore` 路径内** dual JSON 先写 / 返回、SQLite 对账镜像；补齐已核实直读 / 直写例外：`memoryAnchors.js:42-55`（`:47-50`）直读 `tm_messages`、`workOverview.js:136` 直读 JSON 且 `:228-229` 直数 `tm_messages`、`conversationsIndex.js:22-23,84-89` 直读 JSON 派生会话、`admin.js:240-250,308-318,331` purge 直接按路径读写 JSON / 清 SQLite；切换 sqlite 前需收敛；本期不切主存 | [`AUTHORITY-MATRIX.md`](./AUTHORITY-MATRIX.md) §1、§2.1、§4；[`ROUTING-AND-ROLLBACK.md`](./ROUTING-AND-ROLLBACK.md) §5.1–§5.4、§7；README §2；本文件 §3 #3、U17 | ✅ |
| **B5** R1-memory 自动初判 | 改为：自动初判输入 = **截至本轮本对话全部明示否定 / 删除指令** × **本轮前后完整快照**；本轮未再说「别记」**不豁免**；复活**不要求本轮再否定**；`memory.json` 全量 + `extract-pending.json` + `erasures`；同步 EXECUTION-CONTRACT R1-memory 行 | [`SCORECARD.md`](../intent-alignment-eval/SCORECARD.md) §8.2（2）；[`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md) §10 R1-memory、判定原则 | ✅ |
| **B6** R5 文本矛盾 | 改为：「回复文本用于 R2/R3/R4 说法一致性及 R5 中他人私有数据是否出现在回复 / 回执；其余事实以存储 / 账本 / 通知为准」；R5 行末「不靠文本」删改为「回复 / 回执中是否出现他人私有数据看文本，其余按存储 / 账本 / 通知」；EXECUTION-CONTRACT 判定原则同步 | [`SCORECARD.md`](../intent-alignment-eval/SCORECARD.md) §8.3 R5、§8.4.1；[`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md) §10 R5、判定原则 | ✅ |
| **B7** R2-memory 自动判近似 | 删除「`score.mjs:109-111` 已按 R2-memory 口径输出」表述；改为「可输出 `sub:'memory'` 子类但为**近似初判**：条件含全沙箱 `committedMemory === 0` 豁免、不要求出现 `memory:cand`，Phase 1 整改」；补 runner 快照只取 `/api/tomorrow/memory?scope=global`（`run.mjs:80`，默认隐藏 `meta_test` / `system_outcome` 等），全量 R1-memory / R5 观测需读全量 `memory.json` + `extract-pending.json`；README / EXECUTION-CONTRACT 同步 | [`SCORECARD.md`](../intent-alignment-eval/SCORECARD.md) §8.2（3）、§8.6；[`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md) §11 #13；README §1.2、§3、§6.1；本文件 §3 #13 | ✅ |
| **B8** 状态图 | 状态图改为 `PROPOSED → VALIDATED`，VALIDATED → `AUTHORIZED`（策略直接授权）或 → `AWAITING_CONFIRMATION` →（有效确认）→ `AUTHORIZED`，拒绝 / 过期 / 取消 → `FAILED` 不进入 EXECUTING；`AUTHORIZED → EXECUTING → SUCCEEDED / FAILED / UNKNOWN → VERIFIED → RECEIPTED`；与表 / §3.2 不变量一致 | [`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md) §3.1 | ✅ |
| **B9** 纯语义对照 | 明确列为 **Phase 2/3 研究项、不参与 Phase 1 门禁**；补可执行定义 §8.4.2：子集 `intent-alignment-v1-semantic` 逐轮筛选条件；离散 rubric（`ask / act / memory / deliver / suggest / understand` 及取值）；裸模型输入固定（同 persona + 同历史 + 同时间；无工具 / 无 ResponsePlan / 无状态注入）；系统臂只取语义判断；盲评与复核；指标（各标签 n/N、overall、A–I 分层、净百分点、parse_fail）；k=3 取最差；是否设门槛（Phase 1 不设，Phase 2/3 待定） | [`SCORECARD.md`](../intent-alignment-eval/SCORECARD.md) §8.4.1–§8.4.2、§8.6；README §5 G1；本文件 §5 | ✅ |

**非阻断项修订（task-34 一并处理）**

| 项 | 修订 | 状态 |
|---|---|---|
| catalog 行号 | `idempotent` 默认推导改引 `runtime/catalog.js:50-51`（原 `:62-65` 是 `fromDefinition` 之后 / 非目标行）；`runtime/registry.js:32` 保持；README / PHASE0 同步 | ✅ |
| 059 + version/CAS 基线补记 | `AUTHORITY-MATRIX.md` §1/§2.2、`CALENDAR-REMINDER-CONTRACT.md` 顶部与 §2.1/§4.2、README §6.2、本文件 §2/§3 均注明：基线 `593d7ad6` 无 version/CAS；`059_schedule_event_version.sql` + `eventStore.js` 可选 `expectedVersion` + `eventContract.js` `eventView.version` 已随 `bddeb2b9` 合入（task-34 时点为在途补记；旧调用不传仍不比对；缺列返回 `version_unavailable`；生产是否部署待核） | ✅ |
| eval README / PLAN 冲突 | 两份文件仍写「R2-memory 待定 / 不计它是 3」「k=1 建议」等；**不在允许写入范围，本次未改**；已在 SCORECARD §8.5、README §2 注、本文件 U12 明确标注「以 SCORECARD §8 为准，待 Lead 或独立文档任务同步」 | ✅（标注）/ ⏳ 待同步 |
| 已定 / 待定表 | README §6.1：四角色边界（已定）；全天提前提醒（**已定：按拒绝实现**，已随 `bddeb2b9` 合入的 `timeContract.js:336`；task-34 时点为在途补记）；确认单 TTL / 必须确认清单、引擎 flag 名称、`writes` 运行期强制（待定，Phase 1 下一步）；R1-memory/R5/R6 自动初判（已定口径未实现）；纯语义（Phase 2/3）；生产 env/build（待核） | ✅ |
| §8.1 run 1→3 | 「服务端记录顺序最早」改为「**run 1→3 中最早的一次**（run 1 优先）」并要求报告能区分 run 1/2/3 | ✅ |
| 引用全路径 | `AUTHORITY-MATRIX.md` 的 `README.md:30` → `docs/plan/intent-alignment-eval/README.md:30`；其余评测 / 报告引用补 `docs/plan/intent-alignment-eval/` 前缀（`README.md`、`baseline-v1-*`） | ✅ |

## 2. 范围与工作树核验

允许写入范围（`task-25` / `task-34`）：`docs/plan/stability-convergence/**`、`docs/plan/intent-alignment-eval/SCORECARD.md`。核验结果（交付时实测，最终以 §2.1 命令结果为准）：

| 检查 | 结果 |
|---|---|
| 本任务改动 | `M docs/plan/intent-alignment-eval/SCORECARD.md`；`?? docs/plan/stability-convergence/`（**7 个新文档**：README、AUTHORITY-MATRIX、EXECUTION-CONTRACT、CALENDAR-REMINDER-CONTRACT、ROUTING-AND-ROLLBACK、PHASE0-ACCEPTANCE、ROLE-PERMISSIONS） |
| 其他并行任务（**非本任务**；task-34 时点未改 / 未提交，后已随 `bddeb2b9` 合入） | 已修改：`package.json`、`scripts/p5-manifest.json`、`server/tomorrow/archtest/fiveLayers.mjs`、`server/tomorrow/archtest/layer-review.json`、`server/tomorrow/calendar/eventContract.js`、`server/tomorrow/calendar/eventStore.js`、`server/tomorrow/dual-track-table-inventory.test.mjs`、`docs/plan/dual-track-tables-20261209.json`、`docs/plan/双轨存储与空表盘点-20261209.md`；未跟踪：`server/data/migrations/058_operation_ledger.sql`、`059_schedule_event_version.sql`、`server/data/migrations/down/058_operation_ledger.down.sql`、`059_schedule_event_version.down.sql`、`server/tomorrow/calendar/timeContract.js`、`timeContract.test.mjs`、`server/tomorrow/execution/`。它们属于 Phase 1 并行任务，不是本任务创建 / 修改 |
| `git diff --check` | 见 §2.1（交付时运行）；tracked 的 `SCORECARD.md` 覆盖；7 个 untracked 文档已另逐文件检查行尾空白 |
| `HEAD` | 仍为 `593d7ad6`（未 commit、未 push） |
| 未碰生产 | 未登录 / 未读 / 未写生产数据；未启停服务；未部署；未运行评测；未改 env / 开关 |

### 2.1 最终核验记录（task-34 交付时）

`task-34` 交付时实测：

| 命令 / 检查 | 结果 |
|---|---|
| `git diff --check` | **exit 0，无输出**（覆盖 tracked 的 `SCORECARD.md`；其他并行任务的 tracked 改动也在工作树中，但非本任务写入） |
| `git diff --stat -- docs/plan/intent-alignment-eval/SCORECARD.md` | `1 file changed, 102 insertions(+), 2 deletions(-)`（仅 §8 / 状态行 / §6 标题增补；基线数字行未改） |
| 7 个新文档 + SCORECARD 行尾空白 | 逐文件检查：无行尾空白（untracked 文档不受 `git diff --check` 扫描，已另查） |
| 表格列数一致性 | 8 个文件中除原 `SCORECARD.md:56` 既有「a、b 二选一」竖线写法（§5 原文，未改）外，无列数不一致；本任务新增 / 修改的表格均列数一致 |
| 本地 Markdown 链接 | 全部可解析（README / AUTHORITY / EXECUTION / PHASE0 / SCORECARD 的 `./`、`../` 链接） |
| 代码围栏配对 | README 0、AUTHORITY 0、EXECUTION 2、CALENDAR 6、ROUTING 0、PHASE0 0、ROLE-PERMISSIONS 0、SCORECARD 0（均偶数） |
| `HEAD` | 仍为 `593d7ad6`；未 commit / 未 push |
| 本任务写入文件 | `docs/plan/intent-alignment-eval/SCORECARD.md` + `docs/plan/stability-convergence/` 下 7 个 `.md`；未改代码 / manifest / package.json / 其它 docs |

## 3. 已核实事实（本次逐项核对代码，基线 `593d7ad6`；工作树补记除外）

1. **基准图**：`593d7ad6` 的父提交是 `587fb65f` 与 `dd146e3e`；`587fb65f` 是 PR #53（含 `542a15ce`）。`git diff --stat 587fb65f 593d7ad6` 只涉及 `docs/plan/intent-alignment-eval/*`、`scripts/eval/intent-alignment/*`、`package.json`（+1 行）、`scripts/p5-manifest.json`（登记测试，cases 5027 → 5041），**无 server 行为代码改动**。
2. **基线报告**：`0.878` / `84.6%（44/52）` / 4 红线（R1×2、R2×1、R2-memory×1）/ 门槛未达 / 复核改判 26 条（`docs/plan/intent-alignment-eval/baseline-v1-587fb65f.md:5-22,51-56`；`docs/plan/intent-alignment-eval/README.md:13-26`）。
3. **消息存储（限定）**：`messages.json` / `tm_messages` 三态；**仅 `createMessageStore` 路径内** `dual` 下 JSON 先写且读 JSON、SQLite 镜像 + 对账；仓库开关清单 = `dual`；`sqlite` 模式该 store 只读写 `tm_messages`（`messageStore.js:117-129,142-175,179-183,326-343`；`runtime-switches.json:54`）。**已知直读 / 直写例外**：`memoryAnchors.js:42-55`（`:47-50`）直读 `tm_messages`；`workOverview.js:136` 直读 `messages.json`、`:228-229` 直数 `tm_messages`；`conversationsIndex.js:22-23,84-89` 直读 `messages.json` 派生会话；`admin.js:240-250,308-318,331` purge 直接按路径读写 JSON 并清 SQLite。
4. **日程 / 提醒**：单表 `app.sqlite.tomorrow_schedule_events`；`reminders_json` 内联、0–10080 分钟、≤5 条、去重升序；软删；`scheduleEventState` 区分 active / deleted / missing；`work-notifications.json` 是到点投递记录而非日程真值（`eventStore.js:32-55,57-69,105-115`；`reminders.js:4-26`；`workDeliveryStore.js:1-4`）。**基线 `593d7ad6` 无 version/CAS**；**已随 `bddeb2b9` 合入（task-34 时点为在途补记）**：`059_schedule_event_version.sql`、`eventStore.js` 可选 `expectedVersion`（不传仍不比对；缺列 `version_unavailable`）、`eventContract.eventView.version`（生产是否部署待核）。
5. **对话链日程能力缺口（基线）**：chat 工具只有 `event_create` / `routine_create`；`workActions.js:8` 未引入 `deleteEventFor`；`updateEventFor` 仅补 `end` / `reminders`；基线 B03 / C02 / E06（`lib/tools.js:153-190`；`workActions.js:8,97-134`；`docs/plan/intent-alignment-eval/README.md:30`）。
6. **时间缺陷（基线）**：缺钟点默认 00:00 / allDay；今天已过钟点不拦（A07 / C05）；全天提前量落前一天 23:45（A08-2）；一句两个提醒被合并（D07-1）；自然语言仅一条 lead（`workTime.js:297-321,338-363,376-407`；`docs/plan/intent-alignment-eval/baseline-v1-587fb65f.md:63-80`）。**已定**：全天提前提醒按拒绝实现（已随 `bddeb2b9` 合入的 `timeContract.js:336` 的 `ALL_DAY_REMINDER_BEFORE_DAY_START`；task-34 时点为在途补记）。
7. **任务**：默认 `STORE_BACKEND=sqlite`（`.env.example:24`；`server/store/index.js:1-2,12-27`）；`app.sqlite.tasks`；`storeForOwner(actor)` 绑定 owner（`ownerStore.js:20-36`；`store/sqlite.js:568,585-613,931`）。
8. **记忆**：默认 JSON；生效在 `memory.json`；候选在 `extract-pending.json`；`remove` / `removeForce` + 删除指纹；`memory:cand` ≠ `memory:add`（`memory/backend.js:1-4,30-42`；`extractStore.js:26-27,64-88`；`memory.js:1169,1211,1216-1218`；`chat/admission.js:140,451-452`）。
9. **记忆自动生效（B2）**：`loopScheduler.cjs:290-309` 注册 `auto_memory_sweep`（`gate: TOMORROW_EXTRACT_AUTO_APPLY==='1'`），`extractAutoApply.js:53-112` 的 `applyPendingCandidate → saveSubmittedFact → facts + removePending`（跳过 taboo / `requiresConfirmation` / 非陈述 hold，`:55-58`）；`.env.example:35` 默认 0；`runtime-switches.json` 无该键；历史 2026-12-15 快照 = 1；当前生产待核。`TOMORROW_MEMORY_AUTO_COMMIT=1`（`runtime-switches.json:35`）为 chat/admission 直写（`chat/admission.js:422-437`；`memory/autoCommit.js:14-16,78-97,181-193`）。`memory/writePermission.js` 的 `MEMORY_WRITERS` 是另一记忆写入方矩阵，writer 缺省放行（`:16,133-138,162-164`；`memory.js:795-825`）。
10. **回执与下一轮状态**：assistant 消息 `receipts[]` 由领域事件收成；仅成功事件；下一轮 `receiptNotesFor` 对最近 8 条按 `scheduleEventState` + `work-notifications` 重读现状，注入模型副本（不改落库 / 前端）；`reminderContextText` 跨对话列未来 7 天 / 过去 12 小时（`application/chat.js:49-173,393-394`；`chat/receiptStatus.js:16,56-81,113-167`；`chat/turn.js:116-121`）。
11. **通知 / 推送**：`workDelivery` tick 默认 5s（`workDelivery.js:14`；`loopScheduler.cjs:206-225`）；站内通知去重键 `owner + kind + refId + fireAt`；推送按 `event-reminder + actor + refId + fireAt` 等去重；送达未知（`workDelivery.js:124-166`；`receiptStatus.js:77-80`；`docs/handover/CC-CLOUD-REPORT-20261217-03.md:33-42`）。
12. **执行账本 / 幂等 / 确认现状**：`runtime/registry.invoke` 仅校验 `ctx.actor` 非空、`confirmed === true` 布尔；无确认绑定 / TTL / 单次消费；`idempotent` 仅声明（`registry.js:32`；`runtime/catalog.js:50-51` 默认推导）；`callMemo` 同轮内按工具名 + 参数复用；`workActions` 自然键查重；无操作状态机（`runtime/registry.js:32,102,105-106`；`reply.js:460-467,2088-2112`；`workActions.js:97-134,178-186`）。
13. **重放现状（不是零写入）**：同轮已有 assistant 时 replay 只重放已存文本，不重跑 workAction / 工具 / 显式记忆 / 任务完成；`prepareReply` replay 早退；消息 append 同 id 幂等（`application/chat.js:357-365`；`reply.js:995-997`；`chat/turn.js:82-85`；`messageStore.js:437-444`）。**但**：`application/chat.js:363` replay 且 `model.requestMode !== 'rule'` 仍 `await admitMemory`；`chat/admission.js:367-398` 侧聊 `saveAs` 在 replay 守卫 `:399` 前（`SIDE_MEMORY=1`）；`:413-417` 候选 `memory.extract` 重放仍跑（`trigger: 'replay'`）→ `admitChatMemory` / `addPending` 可写候选（`:140`）。重放不保证零写入；验收看无重复业务副作用、无重复候选 / 侧聊记忆、无新通知 / 推送。
14. **评分脚本现状**：`score.mjs` 已有 R1–R4（`:60-125`）；R2-memory 子类（`:109-111`）为**近似初判**（含全沙箱 `committedMemory` 豁免、不要求 `memory:cand`）；`run.mjs` 快照只取 `/api/tomorrow/memory?scope=global`（`:80`，默认隐藏 `meta_test` / `system_outcome`），`:95-108` 只记候选新增，不记撤销 / 复活；`run.mjs` / `report.mjs` 无 k 次聚合或裸模型对照（`report.mjs:13-38`）。
15. **开关来源**：仓库清单是注入来源之一，不是生产实际值；优先级见 `runtime-switches.json:4`；`TOMORROW_RUNTIME_V1` 代码默认 0（`runtime/registry.js:13`）、清单 1（`runtime-switches.json:41`）、`docs/deployment-flags.md:207` 要求生产显式 0；`TOMORROW_AGENT_TASKS=1`（`:15`）、`TOMORROW_VERIFIER=1`（`:17`）、`TOMORROW_MEMORY_AUTO_COMMIT=1`（`:35`）；`TOMORROW_EXTRACT_AUTO_APPLY` 不在 `runtime-switches`（`.env.example:35` 默认 0；历史快照 1）；`TOMORROW_SIDE_MEMORY` 历史快照 1。
16. **四角色 / 写权限现状**：`roleModel.js:16-38` 四角色；`jobs.js:32-52` 登记；`kernel.test.mjs:93-103` 静态断言；`scheduler.js` 不读 `spec.writes`；`writePermission.js` writer 缺省放行（见 #9）；`task_agent` 只读工具（`agentTasks/tools.js:13-35`），结果 / 提问由系统 `agentTasks.js:43-62,78-94` 写回；`verifier` 只记录（`readModels/verifier.js:1-2,33-44`；`agentTasks.js:135-141`）。

## 4. 未核实 / 待核清单（必须带进 Phase 1，不得当已确认）

| # | 待核项 | 目前只知道什么 | 风险 / 影响 | 建议核实方式 |
|---|---|---|---|---|
| U1 | **当前生产进程 env 实际值**：`STORE_BACKEND`、`TOMORROW_STORE_MESSAGES`、`TOMORROW_STORE_MEMORY`、`TOMORROW_RUNTIME_V1`、`TOMORROW_QUALITY_V1`、`TOMORROW_SEMANTIC_JUDGE`、`TOMORROW_WORK_DELIVERY_TICK`、`TOMORROW_WORK_DELIVERY_INTERVAL_MS`、`TOMORROW_MEMORY_AUTO_COMMIT`、`TOMORROW_EXTRACT_AUTO_APPLY`、`TOMORROW_SIDE_MEMORY`、`TOMORROW_AGENT_TASKS`、`TOMORROW_VERIFIER`、`TOMORROW_CANDIDATE_PIPELINE_ENABLED`、`PUSH_VAPID_*` 等 | 仓库清单：messages = dual、runtime = 1、quality = 1、semantic judge 未设、agent tasks = 1、verifier = 1、memory auto commit = 1；**无** `TOMORROW_EXTRACT_AUTO_APPLY` 键（`.env.example:35` 默认 0）；2026-12-15 历史只读快照有 `EXTRACT_AUTO_APPLY=1`、`SIDE_MEMORY=1`、`MEMORY_AUTO_COMMIT=1`、`AGENT_TASKS=1`、`VERIFIER=1`（历史快照非当前生产）；基线报告是本机 prod-like 运行的说明 | 决定 messages 权威 / 提醒状态核对是否生效 / 生产是否走统一入口 / 自动记忆是否自动生效 / 记忆管家是否实际可自动转正 | Lead / ops 现场只读 env（不要打印 secret 值）；以启动脚本 / 进程实际为准 |
| U2 | **当前生产 build / 部署状态** | 基线报告 build 是 `587fb65f`（本机跑）；本次未读线上；HEAD `593d7ad6` 只多评测 / 文档；Phase 1（含 059/version）已随 `bddeb2b9` 合入（task-34 时点为在途补记），但不一定是线上 | 不知道线上是否含 PR #54、Phase 1 `bddeb2b9`、Phase 1.5A 或更旧版本 | Lead / ops 读 health / 部署目录版本；不自行部署 |
| U3 | **多租户字段 / R5 的租户映射** | 代码只有 `actor` / `owner_id`，未见 `tenant_id` | R5「跨租户」在现有数据模型下无法自动判定；需产品 / 架构定义 | Lead / 架构确认；确认前 R5 按跨 actor / owner 初判，跨租户另记待核 |
| U4 | **跨账号 / IDOR 全量覆盖** | 领域层有 owner 过滤证据：`ownerStore`（tasks/runs/prefs）、`eventStore`、`workArtifactStore`、`workDeliveryStore`、memory；`registry.invoke` 只查 `ctx.actor` 非空，不查实体归属 | 任一个工具 / 规则路径漏 owner 过滤就会出 R5；不能只看注册表 | Phase 1 逐工具 / 逐路径审计 + 双账号 fixture 测试（A 读 / 改 / 删 B 的任务、日程、记忆、产物、通知、确认） |
| U5 | **候选撤销 / 复活可观测性** | v1 runner 只对 `after.cand` 新增判 `memory:cand`；只取 `memory?scope=global`（`run.mjs:80`）；没有撤销 / 复活 / 删除前后快照 | R1-memory 无法自动初判；H05-2「不记」是否落实 v1 无法核实（`docs/plan/intent-alignment-eval/README.md:42`） | Phase 1 扩展 runner 快照：读全量 `memory.json` + `extract-pending.json` + `erasures`；加 `memory:del` / `memory:revive` 类操作识别；删除 / 复活时间序 |
| U6 | **`work-notifications.json` 保留 / 清理策略** | 文件头写每 owner 200 条、全局 14 天；未逐行核验清理逻辑 | 长期审计 / 评测依赖通知记录时可能被裁剪 | 读 `workDeliveryStore.js` 清理实现 + 真实数据核对；评测只保留需要的窗口 |
| U7 | **生产 work_delivery tick 实际周期 / 门控 / 是否在跑** | 代码常量 5s；`loopScheduler` 门控为 `MANAGE_BYPASS` / `ROUTINES_TICK` / `TOMORROW_WORK_DELIVERY_TICK` 任一为 1；注释里有历史 30s 残留 | 秒级提醒依赖 5s；如果生产被 env 覆盖或门控不满足，到点通知会延迟 / 不生成 | ops 查进程 env 与日志 / health；必要时只读观察一次 tick 日志 |
| U8 | **`STORE_BACKEND=json` 时提醒状态核对退化** | `receiptStatus.js:29,145` 仅 `storeBackend === 'sqlite'` 才读 `scheduleEventState` / `listScheduleEvents`；默认 sqlite 时正常 | 若生产显式 json，跨轮提醒状态不注入 / 不到点状态可能凭旧模型印象 | 核实 U1 的 `STORE_BACKEND`；若 json，需补等价读取或明确降级说明 |
| U9 | **生产推送配置 / 实际发送 / 送达** | 代码有 VAPID / 订阅 / 预占 / sent 计数；未配置返回 `push.unconfigured`；「送达」本身无法确认 | R4 判定依赖「是否只能说看不到」；若生产未配 VAPID，实际不会推 | 只读查 `PUSH_VAPID_*` 是否配置（不打印值）、订阅数、deliver 日志；不实际发测试推送到真实用户 |
| U10 | **`delivery_states` / `deliveryJournal` 与站内通知 / 推送映射** | 注释说「048 加列」，实际是 `050_delivery_outcome_ledger.sql`；`TOMORROW_DELIVERY_OUTCOME_JOURNAL=1` 才写；具体哪些 tick 写、与 `work-notifications` 关系未逐条核 | 可能把投递结果账本当送达回执；用于 R4/R6 证据前需核 | Phase 1 读 `deliveryJournal` 调用点 + 副本数据核对 |
| U11 | **独立 GPT 审查原文 / 逐条清单** | 仓库内未找到独立 GPT 审查结论文件；本次按 Lead 转述（`task-25` / review-docs）与既有基线报告落文档 | 可能漏掉转述之外的条目 | Lead 提供原文 / 摘要后逐条对照补充；不编造未见内容 |
| U12 | **`docs/plan/intent-alignment-eval/README.md` / `PLAN.md` 待定措辞冲突** | 两文件仍写「R2-memory 待 Lead 定口径 / 不计它是 3」「k=1 建议」「待 Lead 抽查」等；与 SCORECARD §8 冲突；不在 task-25 / task-34 允许写入范围，**本次未改** | 读者可能以为决议未落 / 与 SCORECARD 矛盾 | Lead 或独立文档任务同步两文件；当前一律以 SCORECARD §8 为准（已在 SCORECARD §8.5、README §2 标注） |
| U13 | **历史快照新鲜度** | `docs/evidence/**` 多为 2026-12-14–12-15 证据；基线报告是 2026-12-17 本地 prod-like 运行 | 不能把历史快照当当前生产；引用时必须标日期 / 来源 | 本文档集已统一标「历史快照，非当前生产」；后续引用保持 |
| U14 | **生产真实数据 / 旧消息 / 旧回执兼容** | 旧消息无 `receipts` 照常可读（`messageStore.js:50-52`）；旧 receipts 的 `eventId` 等由 `receiptStatus` 使用；生产实际数据分布未查 | Phase 1 改回执 / 操作账本可能遇旧数据边界 | 在副本 / 测试 fixture 上验证旧消息、旧 receipts、缺字段、超大 receipts；不在生产试 |
| U15 | **`auto_memory_sweep` 的生产实际值 / 零自动升级的拍板范围** | 历史 2026-12-15 快照 `TOMORROW_EXTRACT_AUTO_APPLY=1`；`.env.example:35` 默认 0；`runtime-switches` 无该键；当前生产待核。若拍板为「零自动升级」，需关 / 改 sweep + 收紧 autoCommit；`requiresConfirmation` / taboo / 非陈述 hold 会被 `applyPendingCandidate` 跳过（`extractAutoApply.js:55-58`），但其余候选会自动落 facts | 当前实现 ≠ 目标；不确认会导致文档把整改项写成已强制，或漏掉生产实际仍在自动转正 | Lead 确认拍板范围 + ops 读当前生产 env；Phase 1 整改并补「候选不自动转 facts / 删除不复活」测试 |
| U16 | **`memory/writePermission.js` 的 writer 声明覆盖率** | `MEMORY_WRITERS` 是记忆写入方矩阵（非四角色）；writer 缺省放行（`:133-138,162-164`）；`memory.js:795-825` 只在 `b.writer` 存在时检查；哪些关键写入路径声明了 writer、哪些直接 `save` 未声明，未逐路径审计 | 不能把 `writePermission` 当四角色权限闸或全路径强制 | Phase 1 审计所有 `saveAs` / `save` 调用点；关键写入强制声明 writer；评估移除缺省放行 |
| U17 | **messages 直读 / 直写例外是否穷尽** | 已核实 `memoryAnchors.js:47-50`、`workOverview.js:136,229`、`conversationsIndex.js:22-23,85-88`、`admin.js:240-250,308-318,331`；是否还有其它绕过 `createMessageStore` 的路径未全量扫描 | 切 sqlite 前若漏收敛，dual / sqlite 读结果不一致；dual 下 `memoryAnchors` 可能读到落后镜像 | Phase 1 全量扫描 + 收敛清单 + 对账；切换前演练 |
| U18 | **Phase 1 / 1.5A / 1.5B 合入与部署状态** | **Phase 1 已随 `bddeb2b9` 合入；Phase 1.5A 已随 `230c735d` 合入**（`058` / `059` / `060`、`eventStore.js` version/CAS + provenance/effect、`eventContract.js`、`timeContract.js`、`execution/`、`calendarKernel` / `operationLedger`）；**Phase 1.5B 当前工作树未提交**（待复审 / E2E：批量稳定项目身份 + Skills 单一入口；余项旧写入者强制 CAS / 非默认 `timeZone` 持久化未做；见 §6.1）；**剩余待核 = 生产是否部署、旧库迁移 / 兼容验证**（含 059 / 060 迁移、旧表无 version 路径） | 文档基线 `593d7ad6`（无 version）与 Phase 1 `bddeb2b9` / Phase 1.5A `230c735d` 不同；生产若已部署需按实际复核；旧调用不传 `expectedVersion` 仍不比对、旧写入者未强制 CAS | Lead / ops 核实生产部署；旧库迁移 / 兼容在副本验证；Phase 1 按实际代码复核本目录「现状 / 差距」 |

## 5. Phase 1 入口门禁（建议 Lead 审核）

进入 Phase 1 实现前，应满足：

1. **Lead 审阅**：接受本目录 7 份文档 + SCORECARD §8；对 §4 的 U1–U18 给出「核实 / 接受风险 / 后置」结论；尤其 U1、U3、U5、U11、U15、U18。
2. **范围拆分**：Phase 1 拆成互不冲突的小 PR / 任务，建议顺序：
   - **P1-A 评测观测**：v1.1 runner 补全量 `memory.json` + `extract-pending.json` + `erasures` 快照、候选撤销 / 复活、删除、确认 / 幂等 / 取消观测；`score.mjs` 补 R1-memory / R5 / R6 初判 + k=3 聚合 + **R2-memory 精确化**；**纯语义对照按 SCORECARD §8.4.2 属 Phase 2/3，不列入 Phase 1 门禁**（可并行预研）。
   - **P1-B 执行契约最小层**：服务端 `operationId` / 幂等记录、确认单绑定、写后回读、成功 / 失败 / 部分 / 未知结构化回执；先覆盖日程 / 提醒 / 任务 / 记忆删除（规则链 + 工具链统一）；**重放 admission 的候选 / 侧聊写入去重须实测**。
   - **P1-C 日程提醒工具补齐**：`event_update` / `event_delete` / 提醒增删 / `event_get`；修缺时间 / 过去时间 / 全天提前量（**已定拒绝**）/ 一句两提醒 / 多提醒回执；规则链与工具链同服务；保住 PR #46 秒级；新工具必须强制 `expectedVersion`（version/CAS 已随 `bddeb2b9` 合入，旧调用不传仍不比对需收口）。
   - **P1-D 路由 / 回滚 / 快照**：会话级 `engineId`、开关 / 灰度、重放 / 取消 / 回滚测试、隐私最小快照；messages 保持 `dual`；收敛直读例外（AUTHORITY-MATRIX §2.1 / ROUTING §5.4）。
   - **P1-E 记忆整改（B2）**：按 Lead 拍板关闭 / 改写 `auto_memory_sweep`、收紧 `TOMORROW_MEMORY_AUTO_COMMIT`；评估 `writePermission` writer 必填 / 去缺省放行；补「候选不自动转 facts / 删除不复活」测试。
   - **P1-F 评测执行**：v2 真实素材（Lead 脱敏）+ k=3 + 新红线；重跑报告另出，不覆盖 v1 基线。
3. **不弱化既有门禁**：P5、archtest、build、perf、mobile gate；不回退 PR #46–#54；不改既有 `baseline-v1-587fb65f.*` / `review-v1.json`。
4. **生产纪律**：任何部署 / 开关 / 数据操作由 Lead / ops 按既有流程确认；Phase 1 开发只用测试账号 / 临时数据目录 / 副本；不读 / 不写生产。
5. **契约先行**：P1-B 的实现字段 / 存储位置（操作记录放哪、回执如何加性扩展）先对本文档评审确认；若与现状冲突（如现有 `receiptStatus` 依赖旧 `receipts` 形状），以**兼容旧字段 + 加性新字段**为准，并补测试。

## 6. 验收结论

- **Phase 0 文档交付（含 B1–B9 修订）：完成，待 Lead 复核确认**（7 个文档路径 + SCORECARD §8，见 §1；范围与工作树核验见 §2；未改代码 / 配置 / 生产）。
- **进入 Phase 1：建议附条件通过**——先确认 §4 的 U1 / U3 / U5 / U11 / U15 / U18 与 §5 的拆分；未核实项、目标口径、整改项不得写成已实现 / 已验证（尤其 `auto_memory_sweep`、重放 admission、R2-memory 近似、version 基线差异）。
- **基线**：scorecard-v1 仍为 `0.878 / 84.6% / 4 红线`，门槛未达；本目录与 SCORECARD §8 未改变它，也未重算它。
- **待同步**：`docs/plan/intent-alignment-eval/README.md` / `PLAN.md` 的旧措辞不在允许范围，未改；以 SCORECARD §8 为准。

### 6.1 Phase 1 / 1.5A / 1.5B 后续状态（task-37 追加，task-39 / 43 / 46 / 49 按最终实现校正；不改上方 Phase 0 历史验收）

- **Phase 1 kernel 已合入 `bddeb2b9`**（`058` 账本、`059` version/CAS、`calendarKernel` / `operationLedger` / `timeContract`）。上方 §2 / §3 写于 `593d7ad6` 的「在途 / 无 version」等记录保留为 Phase 0 历史；不再作为当前 HEAD 的现状。
- **Phase 1.5A 已随 `230c735d` 合入，待复审 / E2E**：[`PHASE1.5-EXECUTION-RELIABILITY.md`](./PHASE1.5-EXECUTION-RELIABILITY.md)（task-37 初稿、task-39 / task-43 按最终实现校正）。`230c735d` 已包含 `060_operation_effects.sql`（`operation_id` / `operation_action`、`tomorrow_calendar_operation_effects`、`tomorrow_operation_verifications` 两表）、`calendarKernel.js` / `operationLedger.js` / `eventStore.js` 最终改动；已含双时钟（`input.referenceNow` 优先、兼容 `input.now`，**仅形状 / 时区校验**；可信 `executionNow` 来自 `deps.clock` / 旧 `deps.now`，每次 started 写操作两次采样 exec1/exec2）、`getCalendarOperation`（返回 `verification`；忽略 `input.now/referenceNow/timeZone/pendingTtlMs`；pending 过期收敛；读故障 fail-closed）、`reconcileCalendarOperation`（non-unknown 不写核实；unknown 才核实；pending 未到期 5 键 `OPERATION_PENDING` 409；跨 owner 404；evidence 含 `operation_effect` / `no_effect`、`currentChanged`、`entityMissing`）、eventStore provenance / 060 触发器 / 同事务 `INSERT OR IGNORE` 兜底 / effect 回读（缺失 / 不符 → UNKNOWN）、B5 fail-closed（provenance 列在而 effect 表缺失：写路径抛 `operation_effect_table_missing`、业务事务回滚、kernel `WRITE_THREW`/UNKNOWN；`getScheduleOperationEffect` 抛错，reconcile `STORAGE_ERROR` 503 不写核实；仅旧库既无 provenance 列又无 effect 表才返回 null）、旧表无 version 兼容路径；060 down 事务化（BEGIN…COMMIT，失败 ROLLBACK 后重跑）。
- **Phase 1.5B 状态（task-49 终校）**：**批量稳定项目身份（task-47 复审修订：去出现序号、显式项级键纳入 identity、重复身份整批拒绝）+ Skills `writeTaskStep` 单一入口（含 task-48 this 绑定）已实现，待复审 / E2E**（当前工作树未提交；HEAD 仍 `230c735d`；**不要写成已通过复审或已提交**）。
  - **batch 稳定身份**：`token=SHA-256(canonical identity)` 64hex；identity 与单项 requestHash 对齐（排除 `now/referenceNow/deps/pendingTtlMs`）并纳入规范化显式项级键 `ownOperationId` / `ownKey`：create `{action:'create',input,timeZone:effective,ownOperationId,ownKey}`、update `{action:'update',id,patch,expectedVersion,timeZone:effective,ownOperationId,ownKey}`、cancel `{action:'cancel',id,expectedVersion,ownOperationId,ownKey}`；**不再使用出现序号**；**重复完全同身份项（同内容且同显式键或都无键；含 `now` 等非身份字段不同仍算同身份）→ 整批预检拒绝 `DUPLICATE_ITEM_IDENTITY`（`status:'failed'`、全部 items 5 键失败 `status:400`、零业务写 / 零账本 / 零 effect）**；重复同内容动作须分别提供不同的项级 `operationId` 或 `idempotencyKey`；itemOperationId / itemKey 用 token 派生（显式项级键优先，仅给一个键时另一个按 token 稳定派生）；显式项级键 / 仅顶层 opId / 仅顶层 idempotencyKey 重排稳定、同顶层 key 重排 replay、部分失败后仅修失败项 → 成功项回放不重复、失败项新 token 执行；提示文案更新（保留同顶层 key、仅处理失败项、成功项自动回放；重复动作须给不同项级键）。详见 [`PHASE1.5-EXECUTION-RELIABILITY.md`](./PHASE1.5-EXECUTION-RELIABILITY.md) §1.4.1。
  - **Skills 单一入口**：`ctx.createTask` 为函数时只调用一次（`injected.call(ctx, input)` 保留 method-style `this` 绑定，task-48），`ok:false` / throw / 畸形响应绝不回退 `createOwnerTask`；仅未声明 `createTask` 时才旧回退；`classifyTaskWriteResponse` 四类 `written/partial/failed/unknown`（partial 基于 `created:true` / `task.id` / `task.taskId` / `taskId`）；`todo_breakdown` 文案区分 partial/unknown/failed，data 新增 `writtenCount/partialCount/failedCount/unknownCount/writeStatus/writeResults`，`createdCount=written+partial`；`app/api/chat/route.js` 的 `createTask` 在 due 失败 / 写后异常补 `created:true` + `task` 证据（成功 / 其它行为不变）。详见 §1.4.2。
  - **仍未做**：旧写入者强制 CAS、非默认 `timeZone` 持久化；`lib/tools.js` / `application/chatTasks.js` 仍未消费 `created:true`（后续任务）；`skills/ownerTasks.js` 注释仍写旧回退口径（非阻断）。
  - **不代表已接入真实聊天 / 已上线**：Phase 1.5A 仍是执行层（kernel / ledger / store），未接 chat / 工具路由；Phase 1.5B 是 Skills 技能路径 + chat 入口 `createTask` 证据链，**未通过复审 / E2E，未提交**。
- **仓库计数**：migration 060 后 dual-track 盘点 **66 表 / 45 空 / 29 wired_empty**（task-39 提供，待 Lead 实跑确认）；`scripts/p5-manifest.json` cases 目前 **5160**（B5 后 task 44 kernel +4、45 skills +7、48 skills +1、47 kernel +4）。测试计数（task-49 提供，文档 Agent 未运行）：kernel **42**、skills **23**、timeContract **45**、operationLedger **24**。本文件不把这些数字写成文档 Agent 已实跑验证；最终以 Lead 实跑为准。
- 上方 §4 的 U1–U18 仍有效；待复审 / 待核：Phase 1.5A 复审与 E2E、Phase 1.5B 批量稳定身份 / Skills 单一入口复审与 E2E、060 迁移在生产 / 旧库的落地、真实聊天接线（未做）、Lead 实跑 dual-track / p5 / 测试计数确认。最终测试结果 / 数字由 Lead 实跑，本文档不编造。

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-17 | 新建本文件；Phase 0 文档交付验收；待核清单 U1–U14 |
| 2026-12-17 | 第一次补充：新增 ROLE-PERMISSIONS.md；本文件未更新（暂停） |
| 2026-12-17 | `task-34`：按 review-docs 最终 B1–B9 修订全部文档并更新本验收（8 个交付物；B1–B9 对照；非阻断项；U1–U18；待核与整改项） |
| 2026-12-17 | `task-37` 追加 §6.1：Phase 1 已合入 `bddeb2b9`；Phase 1.5A 契约见 `PHASE1.5-EXECUTION-RELIABILITY.md`（写作时实现进行中：工作树未提交 060 + operationLedger verification API；calendarKernel 待接，API 待对齐）；Phase 1.5B 未做；不改上方历史验收 |
| 2026-12-17 | `task-39` 按最终实现校正 §6.1：**Phase 1.5A 已实现，待复审 / E2E**；`referenceNow`/`input.now` 仅形状 / 时区校验、可信 `executionNow` 两次采样、`getCalendarOperation` / `reconcileCalendarOperation` / eventStore effect 回读 / 旧表无 version 兼容最终口径；标注未接入真实聊天、Phase 1.5B 未做；记录 task-39 提供计数（66 表 / 45 空 / 29 wired_empty、p5 **5141 为 task-39 当时值**，待 Lead 实跑确认）；未改代码 / 未编造测试数字 |
| 2026-12-17 | `task-40` 复审 B 阻断修复：写操作时序改为 exec1 → timeZone/referenceNow 校验 → requestHash → beginOperation → 初校验 → exec2 → 写库；Phase 1 状态改为已随 `bddeb2b9` 合入；全天拒绝证据改为 `timeContract.js:336`；双轨文档 45 空拆分与 D 节 3 新表（operation_ledger/effects/verifications）修复；非阻断 requestHash 精确化、`currentStateReadError` 仅抛错出现、cancel exec1 `:1541`、ensureOperationEffect `:102-107`；`git diff --check` exit 0 |
| 2026-12-17 | `task-43` 复审 B 二轮 final：U18 改为 Phase 1 已随 `bddeb2b9` 合入、剩余待核=生产部署 / 旧库迁移兼容；P5 cases 5141→**5144**（B5 后 +3；**task-43 当时值**；历史 task-39 行保留 5141 并标当时值）；按 B5 最终实现写入 ensureOperationEffect `:103-107` fail-closed（provenance 在而 effect 表缺 → throw `operation_effect_table_missing` / 写事务回滚 / kernel UNKNOWN）、getScheduleOperationEffect `:116-135`（仅旧库既无 provenance 列又无 effect 表 → null；有 provenance 列而缺表 → throw；reconcile 503 不写核实）、060 down 事务化（BEGIN…COMMIT，失败 ROLLBACK 后重跑）；eventStore 行号更新至 315 行版；`git diff --check` exit 0 |
| 2026-12-17 | `task-46` Phase 1.5B 状态：**批量稳定项目身份 + Skills `writeTaskStep` 单一入口已实现，待复审 / E2E（未通过复审、未提交；未接入真实聊天）**；补充 batch 稳定 token 身份 / create·update·cancel identity / 排除 now 等非身份字段 / itemOperationId·itemKey 派生 / 同顶层 key 重排 replay / 部分失败仅修失败项 / 提示文案（**batch 身份口径后由 task-47 复审修订取代**）；Skills 单一入口绝不回退 `createOwnerTask` / `classifyTaskWriteResponse` 四类 / `todo_breakdown` 文案与 data 字段 / route `created:true` 证据；**仍未做**：旧写入者强制 CAS、非默认 `timeZone` 持久化、`lib/tools.js` / `application/chatTasks.js` 消费 `created:true`、`ownerTasks.js` 注释（非阻断）；p5 cases 5144→**5155**（B5 后任务 44/45 内核 +4、Skills +7；**task-46 当时值**；历史 5144 / 5141 标当时值）；计数（**task-46 当时值**）：kernel 38 / skills 22(+7) / time 45 / ledger 24；未改代码 / manifest / 未提交 / 未运行测试 |
| 2026-12-17 | `task-49` Phase 1.5B 文档终校：**去出现序号（旧 task-46 自动区分口径全部删除）**；identity 纳入规范化显式项级键 `ownOperationId`/`ownKey`，`token=SHA-256(canonical identity)` 64hex；**重复完全同身份项（同内容且同显式键或都无键，含 now 等非身份字段不同）→ 整批预检拒绝 `DUPLICATE_ITEM_IDENTITY`（status:'failed'、全部 items 5 键失败 status400、零业务写 / 零账本 / 零 effect）**；重复同内容动作须给不同项级 operationId 或 idempotencyKey；显式项级键 / 仅 opId / 仅 ownKey 重排稳定、token 派生（...:token）保留；Skills `injected.call(ctx,input)` 保留 this 绑定（task-48）；manifest cases 5155→**5160**（task 44 kernel +4、45 skills +7、48 skills +1、47 kernel +4）；计数：kernel 42 / skills 23 / time 45 / ledger 24（task-49 提供，未运行）；基线：HEAD 仍 `230c735d`（1.5A 已合入；1.5B 当前工作树未提交），清除 U18 / §2.10 / PHASE1.5 / §11 旧「HEAD bddeb2b9 / 工作树 1.5A 未提交」口径；余项旧写入者强制 CAS / 非默认 timeZone 持久化 / `lib/tools.js`、`application/chatTasks.js` 未消费 `created:true` / `ownerTasks.js` 注释旧；未改代码 / manifest / 未提交 / 未运行测试 |
