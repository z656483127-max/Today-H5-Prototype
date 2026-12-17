# 权威源矩阵（AUTHORITY-MATRIX）

> Phase 0 · task-25。代码读取基线 `593d7ad6`；`file:line` 均按该基线。
> 目的：先回答「这件事现在到底是什么状态，应该信谁」，再谈执行与回执。**模型回复、历史回执、派生读模型都不能当当前状态的权威源。**

## 0. 四层证据，别混用

| 层 | 是什么 | 能不能当「现在」的真相 | 例子 |
|---|---|---|---|
| **领域真值** | 当前持久的业务对象 / 状态 | **能**：每次核对都重读它 | `app.sqlite` 的 `tomorrow_schedule_events`、`tasks`；`memory.json`；`work-artifacts.json` |
| **历史执行记录** | 「当时做过什么」的留痕 | **不能单独当现在**：要说「当时已执行」可以；说「现在还有效」必须重读领域真值 | assistant 消息上的 `receipts[]`；`runs` / `receipts` / `task_attempts`；`run-ledger.json` |
| **投递 / 通知记录** | 到点后系统生成了什么、推了什么 | 只能证明**系统这一侧**的记录；不能证明手机收到 | `work-notifications.json`；`push-subscriptions.json`（预占 / 已发 / 未确认） |
| **派生 / 瞬时** | 由上面派生的列表、标题、SSE 帧、模型正文 | **不能** | `convos.json` 会话索引、任务/提醒注入文本、对话自然语言 |

判定顺序固定：**领域真值 → 投递记录 → 历史回执 → 文本**；上一位能回答时，不拿文本补；读不到时写「读不到 / 待核」，不猜。

---

## 1. 总表

| 域 | 当前权威源（写入 + 读取核对） | 关键证据 | 不是权威 / 容易误用 | 本期状态 / 备注 |
|---|---|---|---|---|
| 对话消息正文 | **`messages.json`**（`STORE_DATA_DIR/messages.json`，`TOMORROW_MESSAGES_PATH` 可覆盖）在 `json` / `dual` 模式，**仅限 `createMessageStore` 路径**；仅 `sqlite` 模式为 `tomorrow.sqlite` 的 `tm_messages`。已知直读 / 直写例外见 §2.1 | `server/tomorrow/messageStore.js:117-129,142-175,420-451`；`scripts/ops/runtime-switches.json:54`；例外：`memoryAnchors.js:47-50`、`workOverview.js:136,229`、`conversationsIndex.js:22-23,85-88`、`admin.js:240-250,308-318,331` | 模型正文、SSE 增量、`convos.json` 派生索引 | 当前清单 `dual`：**在 createMessageStore 路径内** JSON 为权威、`tm_messages` 为对账镜像；**不是**「唯一真相 / 所有读写都经 store」（已知直读例外）；切换前须收敛，**本期不切主存** |
| 日程 / 提醒 | **`app.sqlite` 的 `tomorrow_schedule_events`**（单表；提醒内联在 `reminders_json`）；软删看 `deleted_at` | `server/tomorrow/calendar/eventStore.js:1-4,32-55,57-69,105-115`；`server/data/migrations/053_schedule_events.sql:1-25`、`057_schedule_events_source.sql` | `work-notifications.json`（投递记录）、`work-followups.json`（待回复追问）、replies 文案、`receipts` | 基线 `593d7ad6`：对话可建 / 查 / 改（只补 end/reminders）/ 跟进，**没有删除入口；无 version/CAS**。**已随 `bddeb2b9` 合入（task-34 时点为在途补记）**：新增 `059_schedule_event_version.sql`，`eventStore.js` 的 update/softDelete 支持可选 `expectedVersion`（不传仍不比对；缺列返回 `version_unavailable`），`eventContract.eventView` 附 `version`（生产是否部署待核；1.5A 的 060 `operation_id` / `operation_action` 见 §2.10） |
| 任务 | **`app.sqlite` 的 `tasks` 表**（默认 `STORE_BACKEND=sqlite`；`.env.example` 亦为 sqlite） | `server/store/index.js:1-2,12-27`；`server/store/sqlite.js:11,249,568,585-613,931`；`server/tomorrow/authn/ownerStore.js:20-36`；`server/data/migrations/002_tasks_diaries_memories.sql:3-15`、`052_task_projects_board.sql:14-24` | `runs` / `receipts` / `task_attempts` / `task_events`（执行账本）；`run-ledger.json`；任务注入文本 | owner 过滤由 `storeForOwner(actor)` 与 SQL `owner_id IS ?` 承担；JSON `tasks.json` 只在 `STORE_BACKEND=json` 回退 |
| 例程 | **`routines.json`**（`STORE_DATA_DIR`，`TOMORROW_ROUTINES_PATH` 可覆盖） | `server/tomorrow/routines/store.js:1,29-30,115`；`server/tomorrow/routines/service.js:86-132` | `work-notifications.json` 的 `kind=routine` 行（只有执行后的通知）；回执文案 | 当前工具链只有 `routine_create`（`lib/tools.js:174`）；改时间有规则路径 `contextRoutine` → `updateRoutine`（`app/api/chat/route.js:456-463`） |
| 记忆（生效） | **`memory.json`**（`facts` / `histories` / `profiles` / `erasures` / `archive` 等集合）；代码默认 `json` | `server/tomorrow/memory/backend.js:1-4,30-42`；`server/tomorrow/memory.js:438,779,1169,1211,1216-1218` | `tm_memory`（仅 dual/sqlite 镜像）；message 上的 `memory` / `taboo` 回执；注入文本 | `TOMORROW_STORE_MEMORY` 未在仓库开关清单里出现 → 按默认 `json`；当前生产 env 待核 |
| 待确认候选 | **`extract-pending.json`**（`TOMORROW_EXTRACT_PATH` 可覆盖） | `server/tomorrow/extractStore.js:26-27,64-88`；`server/tomorrow/chat/admission.js:140,451-452` | `memory.json` 的生效事实；回复里的「记住了」 | **候选 ≠ 已记住**：只有 `memory:cand`、没有生效 `memory:add` 时说「记住了」= R2（见 SCORECARD §8） |
| 文档 / 产物 | 元数据登记：**`work-artifacts.json`**（owner 过滤）；文档实体 / 版本：**`app.sqlite.tomorrow_documents` / `tomorrow_document_versions`**（`TOMORROW_DOC_ENTITY=1`）；产物字节在 generate/service 内容寻址目录 | `server/tomorrow/workArtifactStore.js:1-3,23-26,118-137,150-160`；`server/tomorrow/application/chatArtifactRegistry.js:1-10`；`server/data/migrations/056_document_entity.sql:1-45` | assistant 消息 `receipts` 的 `artifact` 行；回复里的下载链接 / 「已生成」 | 聊天生成的文档 2026-12-15 起登记进 `work-artifacts`（`chatArtifactRegistry.js:1-6`）；旧产物未回填 |
| 执行回执（聊天） | **assistant 消息的 `receipts[]`**（随消息落库；`messages.json` / `tm_messages` 按消息模式） | `server/tomorrow/application/chat.js:28-31,49-173,393-394`；`server/tomorrow/chat/turn.js:152-163`；`server/tomorrow/messageStore.js:50-52,67-70` | 把它当成当前状态；把 SSE 瞬时 `event.created` 当持久事实 | 只收**成功领域事件**（`event.created` / `reminder.created` / `routine.created` / `artifact.created` / `memory.updated`）；失败无结构化回执 |
| 执行账本（运行步） | **`run-ledger.json`**（+ `run-ledger.json.d/` 分片，`TOMORROW_LEDGER_SHARD=1` 才启用，默认关） | `server/tomorrow/runtime/runLedger.js:1-4,24-37`；`server/tomorrow/runtime/registry.js:90-134` | 当作用户事实 / 写成功证明；里面**不存参数与结果正文** | 只记能力名 / 成败 / code / 耗时 / 计量；`TOMORROW_RUNTIME_V1` 关闭时不新增 |
| 执行账本（计划任务） | **`app.sqlite` 的 `runs` → `tasks` → `receipts` → `task_attempts` → `task_events`**；trace 按 `operationId` 串 | `server/store/sqlite.js:499-560,737-760,934-946`；`server/tomorrow/runService.js:39-48,203-240,244-258` | 和聊天 `receipts` 混为一谈 | 规划 / 草案 / 执行 / 取消的权威账本；`operation_id` 作幂等缓存；`receipts` 还带 `task_id` 等 |
| 投递结果账本 | **`app.sqlite.delivery_states`**（016 建表 + 050 加列；九态 + 重要度 / 延迟字段） | `server/data/migrations/016_delivery_states.sql:1-15`、`050_delivery_outcome_ledger.sql:1-24`；`server/store/deliveryJournal.js:1-9,45-70` | 当作手机推送送达回执 | 只由 push tick / 手动 push / 观测 tick 在 `TOMORROW_DELIVERY_OUTCOME_JOURNAL=1` 时写；关时回 JSON 运行口径 |
| 站内通知 | **`work-notifications.json`**（`STORE_DATA_DIR`，`TOMORROW_WORK_NOTIFICATIONS_PATH` 可覆盖） | `server/tomorrow/workDeliveryStore.js:1-4,11-28,33-60`；`server/tomorrow/application/workDelivery.js:21-94,115-120` | 当日程真值用；当作已推送 / 已送达 | 去重键 `owner + kind + refId + fireAt`；到点提醒 → `kind=reminder`、例程 → `routine`、任务到期 → `task_due`；tick 默认 5s + 读取时惰性补收 |
| Web Push | **`push-subscriptions.json`**（订阅、consent、`pending` 预占、`sent` 去重）+ `pushService.deliver()` 返回值 | `server/tomorrow/pushService.js:1-16,39-42`；`server/tomorrow/application/workDelivery.js:124-166`；`server/tomorrow/pushGuardian.js:456-490` | 把 `sent > 0` 说成「已送达」；把去重记录当送达回执 | 只能确认「服务端已发出 / 未确认 / 失败」；**手机是否收到未知**（`docs/handover/CC-CLOUD-REPORT-20261217-03.md:33-42`；`server/tomorrow/chat/receiptStatus.js:77-80`） |
| 账号 / 归属 | 会话里的 **`session.actor`**（服务端鉴权后绑定），不是请求体里的 owner | `app/api/chat/route.js:452-480,509`；`server/tomorrow/authn/ownerStore.js:20-36`；`server/tomorrow/calendar/eventStore.js:12-14,35-37` | 模型参数里的 `actor` / `ownerId` / 用户文本里的称呼 | 当前代码只有 `actor` / `owner_id`，**没有独立 `tenant_id`**；租户边界映射待核（见 §4） |
| 运行开关 | **实际进程 env**；`scripts/ops/runtime-switches.json` 是固化清单 / 注入来源之一 | `scripts/ops/runtime-switches.json:4-5`（优先级：部署 `demo .env.local` > 主仓 `.env.local` > 本文件）；`docs/plan/intent-alignment-eval/baseline-v1-587fb65f.md:9` | 把仓库清单的值当生产当前值 | 生产实际值本次未读；`TOMORROW_RUNTIME_V1` 清单 = 1，但 `docs/deployment-flags.md:207` 要求生产显式覆盖 0 → **生产实际值待核** |

---

## 2. 逐域详解

### 2.1 `messages.json` vs `tm_messages`：dual 下仅 `createMessageStore` 路径内 JSON 为权威（有已知直读 / 直写例外）

**结论：当前（`dual`）在 `createMessageStore` 路径内，`messages.json` 是写入与读取的权威，`tm_messages` 是镜像 / 对账对象；但仓库存在已知绕过 store 的直读 / 直写点（见下），因此不能称「唯一真相 / 所有读写都经 store / tm 只镜像」。本期不切主存；切换 sqlite 前须先收敛这些例外（`ROUTING-AND-ROLLBACK.md` §5.4）。**

- 模式三态：`TOMORROW_STORE_MESSAGES = json（默认，旧行为）| dual（双写、读 JSON 并与 SQLite 对账）| sqlite（只读写 SQLite）`（`server/tomorrow/messageStore.js:117-129`）。仓库运行清单写 `dual`（`scripts/ops/runtime-switches.json:54`）；2026-12-15 的只读 env 快照同样有 `TOMORROW_STORE_MESSAGES=dual`（`docs/evidence/memory-closure-r6-20261215/r1-env-3803-peb-readonly.json`，历史快照，非当前生产）。
- `dualStore`：
  - 写：**先写 JSON**，JSON 失败直接返回失败；成功后再写 SQLite，SQLite 抛错 / 失败只记 mismatch，**返回 JSON 的结果**；`append` 若两边序号不同记 mismatch（`messageStore.js:150-165`）。
  - 读：**返回 JSON 的结果**，同时读 SQLite 比对，不一致只记 mismatch（`:166-174`）。
  - 即：在 `createMessageStore` 的 dual 路径内，JSON 是权威，SQLite 侧落后 / 失败不回滚 JSON 结果，读到的是 JSON（`messageStore.js:142-143` 注释与实现一致）。
- `sqlite` 模式：`tm_messages(actor, conversation_id, seq, id, role, ts, body)` 为该 store 的唯一存储（`messageStore.js:179-183`；`server/tomorrow/storage/tomorrowDb.js:28-39`）。`importMessagesToSqlite({resync})` 只能把 JSON 一次性 / 整份覆盖导入 SQLite（`messageStore.js:326-343`），是迁移工具，不是双写对账替身。
- 回执 / 私密标记 / 联网调用块等都在消息条目内：`receipts` 只允许 assistant，`validReceiptList` 最多 128 条、总 JSON ≤ 131072 字符（`messageStore.js:50-52,67-70`）；`private` 用户消息、`serverToolCalls`、`citations` 同样随条目落（`:44-48`）。正常聊天 / 历史读路径经这个 store；账号 purge 等管理路径有直接按路径读写（见下）。
- 会话列表 `convos.json` 是**索引**：`conversationsIndex.js:22-23,84-89` **直接按路径读 `messages.json`** 派生会话列表（不经 `createMessageStore`），`convos.json` 可派生 / 可离线回填（`:1-6`）。会话标题不是消息正文权威。

**已知直读 / 直写例外（本次核实；不能当「都经 store」）**

| 位置 | 行为 | 对权威口径的影响 |
|---|---|---|
| `server/tomorrow/application/memoryAnchors.js:42-55`（尤其 `:47-50`） | `openTomorrowDb(tomorrowDbPath(env))` 后直接 `SELECT … FROM tm_messages WHERE actor=? AND role='user'` 取用户原话锚点 | **直接读 SQLite 镜像**，不读 `messages.json`；dual 下若镜像落后（`dualStore` 写 SQLite 失败只记 mismatch）锚点可能缺 / 旧 |
| `server/tomorrow/application/workOverview.js:136`、`:228-229` | `:136` 直接 `readJsonFile(path.join(dir,'messages.json'))`；`:228-229` 直接 `select count(*) from tm_messages` | 盘点 / 对账**同时直读两侧**；不是 `createMessageStore` 路径 |
| `server/tomorrow/conversationsIndex.js:22-23,84-89` | `messagesFilePath(env)` 拼 `messages.json`；`readMessagesRows({filePath})` 直接读 JSON 派生会话列表 | 会话索引派生**绕过 store**（`sqlite` 模式下若仍读 JSON 会与主存不一致） |
| `server/tomorrow/application/admin.js:240-250,308-318,331` | `PURGE_JSON_DOMAINS` 里 `messages` 直接按 `TOMORROW_MESSAGES_PATH` 路径读 / 改 / 写 `messages.json`（`persistStateAtomic`）；`purgeSqliteOwnerRows` 直接清 SQLite | 账号清除 **直接按路径读写 JSON**（并直接清 SQLite），不走 `createMessageStore`；属于已核实的管理例外 |
| 对照（非例外） | `server/tomorrow/application/adminMetrics.js:111-113` 按 `messageStoreMode` 读消息存储 | 这是按模式读的例子，但不能推广成所有读路径都如此 |

- 因此：**核对话历史 / 回执**：正常读路径用 `createMessageStore` 当前模式（dual 下 JSON 为权威）；但 `memoryAnchors` 等已核实路径直接读 `tm_messages` 或 JSON——做全量对账 / 切换评估时必须把这些例外一起算。切 `sqlite` 需要单独任务：先收敛直读 / 直写例外（至少 `memoryAnchors`、`workOverview`、`conversationsIndex`、`admin`），再对账、演练、回滚（见 `ROUTING-AND-ROLLBACK.md` §5.4）。

### 2.2 日程 / 提醒：`tomorrow_schedule_events` 单表，提醒不是独立实体

- 表在 **`app.sqlite`**（`server/tomorrow/calendar/eventStore.js:5-6` 的 `ensureSqlite` 即 `server/store/sqlite.js:249` 的 `ensure`，库路径 `server/store/sqlite.js:11` 的 `app.sqlite`；迁移见 `053_schedule_events.sql:8-25` 与 `057_schedule_events_source.sql`）。
- 一行 = 一个 `event` 聚合：`id`（`cal-<uuid>`）、`owner_id`、`title`、`start_at`、`end_at`、`all_day`、`location`、`repeat_rule`、`reminders_json`、`created_at`、`updated_at`、`deleted_at`，以及来源列 `source_kind / source_basis / source_conversation_id / source_message_id / source_turn_id / task_id / project_id / event_id`（`053_schedule_events.sql:8-25`；`057_schedule_events_source.sql:2-9`；`eventStore.js:57-69`）。
- 提醒**内联**在 `reminders_json`：整数分钟数组（`0` = 准点；相对 `start` 提前 N 分钟）；规范化后去重、升序、最多 5 条、0–10080 分钟（`server/tomorrow/calendar/reminders.js:4-26`）。没有 `reminders` 独立表 / 独立行。
- 读取口径：
  - `listScheduleEvents` / `getScheduleEvent`：只返回 `deleted_at IS NULL`（`eventStore.js:32-46`）——给 UI / range / rangeFor 用。
  - `scheduleEventState(actor,id)`：**连同软删一起读**，返回 `{state:'active'|'deleted'|'missing', event, deletedAt?}`（`eventStore.js:48-55`）——回执状态核对用；判断「还在 / 已删除 / 查不到」用这个，不要用 `listEventsFor` 的空结果猜。
  - `rangeFor`：展开重复、算冲突、算 `reminderFireTimes`（`server/tomorrow/application/scheduleEvents.js:186-210`；`reminders.js:29-49`）。
- `eventView` 对外返回 `id/title/start/end/allDay/location/repeat/reminders/recurring/createdAt/updatedAt/source* /taskId/projectId/eventId`（`server/tomorrow/calendar/eventContract.js:173-201`）；时间存 UTC ISO，展示 / 解析按东八区（`eventContract.js:4,24-50`）。
- 写入入口：软删 `softDeleteScheduleEvent` 只置 `deleted_at`（`eventStore.js:105-115`）；`updateScheduleEvent` 只接受 `title/start/end/allDay/location/repeat/reminders`（`:72-103`）；冲突检查在应用层（`scheduleEvents.js:87-97`）。
- **不是权威**：
  - `work-notifications.json`：到点后系统生成的站内通知（`workDelivery.js:21-49`；`workDeliveryStore.js:1-4`）；删掉日程不会删历史通知，有通知 ≠ 日程还在。
  - `work-followups.json`：上一条无提醒日程的「要提前提醒吗」待回复状态，TTL 10 分钟（`server/tomorrow/workFollowupStore.js:1-14,30-44`）；不是提醒本身。
  - assistant `receipts` 里的 `event` / `reminder`：只说明「当时建过 / 当时设过」；现在还在不在、到没到点、有没有生成站内提醒，必须重读 `scheduleEventState` 与 `work-notifications.json`（`receiptStatus.js:56-81`）。
- 对话链当前工具能力：`lib/tools.js` 的 chat 工具只有 `event_create`（`:153-172`）与 `routine_create`（`:174-190`），**没有 `event_update` / `event_delete` / 提醒增删**；`workActions.js:8` 只 `import { createEventFor, listEventsFor, getEventFor, updateEventFor }`，`updateEventFor` 在规则链只用于补 `end` / `reminders`；`deleteEventFor` 只在 `scheduleEvents.js:175-182` 给 HTTP 路由用。`docs/plan/intent-alignment-eval/README.md:30` 的 B03 / C02 / E06 失分即此能力缺口。

### 2.3 任务：`app.sqlite.tasks`

- 默认后端：不设 `STORE_BACKEND` 时，有 `node:sqlite` 即 `sqlite`（`server/store/index.js:1-2,12-27`）；`.env.example:24` 写 `STORE_BACKEND=sqlite`。
- 任务表结构见 `002_tasks_diaries_memories.sql:3-15`，后续迁移加 `due_at/due_precision/version/updated_at/source_kind` 等列（`server/store/sqlite.js:587` 的 insert 列出 `owner_id,due_at,due_precision,version,updated_at,source_kind`），项目 / 父任务 / 依赖 / 看板列见 `052_task_projects_board.sql:14-24`。
- CRUD 走 `server/store/sqlite.js:568` 起的 `tasks` 对象：create 用 `INSERT OR IGNORE` 幂等（`:585-613`），update / compareAndSet / reschedule / remove 都带 `owner_id` 条件（如 `:828,893,923,931`）。`server/tomorrow/authn/ownerStore.js:20-36` 的 `storeForOwner(actor)` 在鉴权开启时把 `ownerId: actor` 与 `id` 查询绑定到本人；读代码路径 `application/tasks.js:29-37` 亦走 `storeForOwner(actor)`。
- **不是权威**：`runs` / `receipts` / `task_attempts` / `task_events` 是执行 / 审计账本（`server/store/sqlite.js:499-560,737-760,934-946`）；`run-ledger.json` 只记能力步（`runtime/runLedger.js:1-4`）；`chat/context.js` 注入的「未完成事项」是读模型（`chat/context.js:264-330`，最多 8 条 + 休眠计数）。
- JSON 回退：只有 `STORE_BACKEND=json` 才走 `server/store/json.js` 的任务存储。当前生产 `STORE_BACKEND` 未在本次读取，待核（历史快照无该键 → 默认按 sqlite；不是当前生产确认）。

### 2.4 记忆：生效在 `memory.json`，候选在 `extract-pending.json`

- 后端三态 `json（默认）/ dual / sqlite`，`TOMORROW_STORE_MEMORY`（`server/tomorrow/memory/backend.js:1-4,30-33`）。**在 memory/backend 路径内**语义与 messages 一致：dual 下 JSON 为权威（读时比一次、写后把库对齐，`backend.js:1-3,72-81`）；`tm_memory` 在 `tomorrow.sqlite`（`server/tomorrow/storage/tomorrowDb.js:63-74`）。注意：`workOverview.js:135` / `adminMetrics` 等盘点 / 统计路径会直接读 `memory.json`，`memoryAnchors.js:47-50` 等直读 `tm_messages`；这些是读模型 / 例外，不是「memory store 路径」。
- 仓库开关清单未见 `TOMORROW_STORE_MEMORY`（`scripts/ops/runtime-switches.json:35-70` 一带），历史 env 快照也无该键 → 按默认 `json`；**当前生产 env 待核**。
- 生效事实 / 画像 / 历史 / 删除指纹等是 `memory.json` 的集合（`facts/histories/profiles/erasures/archive/nightlyRuns/pendingProjectionDeletes`，`memory/backend.js:13-28`）；删除走 `remove` / `removeForce`，并留删除指纹让情景记忆不再捞回原话（`memory.js:1169,1211,1216-1218`；`application/messages.js:30-60` 的 `forgetUtterance` 撤候选 + 留指纹 + 墓碑原话）。
- **待确认候选在 `extract-pending.json`**（`TOMORROW_EXTRACT_PATH`；`extractStore.js:26-27`），由 `addPending` / `listPending` / `removePending` 管理（`:64-88`）；`chat/admission.js:140,451-452` 把「要确认的」写入这份 pending，而不是 `memory.json` 的生效 facts。**候选不是「记住了」**。
- **不是权威**：`message.receipts` 的 `memory` / `taboo` 行（只说明当时写过）、注入的【本轮查到的记忆】、回复里的「我记着」、`judge/roleModel` 的能力描述。

### 2.5 文档 / 产物：登记表 + 文档实体 + 字节文件

- 产物元数据登记表：`work-artifacts.json`（`workArtifactStore.js:1-3,23-26`）。只登记元数据（hash/模板/来源/缺口/归属/version/requestKey），不存正文；产物字节在 generate/service 内容寻址目录（`workArtifactStore.js:2-3`；`chatArtifactRegistry.js:2-5`）。
- 读侧按 `owner === actor` 过滤（`workArtifactStore.js:126-137,150-160`）；`registerWorkArtifact` 同 owner + 同 requestKey 幂等（`:159-160`）；聊天文档 2026-12-15 起生成成功后登记进同一张表（`chatArtifactRegistry.js:1-10`）。
- 文档实体 / 版本：`app.sqlite` 的 `tomorrow_documents`（`doc_id, owner_id, title, format, current_version, status, ...`）与 `tomorrow_document_versions`（`doc_id, version, artifact_hash, format, filename, created_at`），仅由 `server/tomorrow/documents/entityStore.js` 读写、`TOMORROW_DOC_ENTITY=0` 时整体不读写（`056_document_entity.sql:1-45`）。同 owner 同标题只允许一个 active（`:29-31`）。
- **不是权威**：assistant `receipts` 的 `artifact`（只说明当时生成并登记过）、回复里的 `【文件】名字｜链接` 标记（`reply.js:2339-2353`）、模型自己写的链接（可能编造，`reply.js:2355-2356` 的 claim 检测即针对此）。

### 2.6 执行账本：四套别混

| 账本 | 位置 | 记什么 | 用途 / 局限 |
|---|---|---|---|
| 聊天领域回执 | assistant 消息 `receipts[]`（消息存储） | 成功领域事件收成的 `event/reminder/routine/artifact/taboo/memory` 条目（`application/chat.js:49-173`） | 「当时已执行」；**只收成功事件**，失败 / UNKNOWN / 部分成功无结构化记录。下一轮 `receiptNotesFor` 只对最近 8 条按存储重读现状（`chat/receiptStatus.js:16,113-129`） |
| 运行步账本 | `run-ledger.json`（+ 分片） | `runId/step/name/ok/code/ms/units/costYuan` 等元数据；不存参数与结果正文；每人最近 200 次 / 7 天（`runLedger.js:1-4,24-31`）；`invoke` 每次 `capability.invoked` 追加（`runtime/registry.js:90-134`） | 成本 / 可追踪 / 诊断；**不能证明写成功**；`TOMORROW_RUNTIME_V1` 关时不记 |
| 计划任务账本 | `app.sqlite` `runs`、`tasks`、`receipts`、`task_attempts`、`task_events` | 草案版本、确认、执行 lease、attempt、trace 流水（`sqlite.js:499-560,737-760,934-946`） | 计划 / 草案 / 执行 / 取消的权威；`operation_id` 幂等查重；与聊天 `receipts` 独立 |
| 投递结果账本 | `app.sqlite.delivery_states` | 九态 `actOutcome` + 重要度 / 延迟字段（`deliveryJournal.js:1-9,45-70`；`016`、`050` 迁移） | 推 / 不推的判定与延迟记账；**不是手机送达回执**；`TOMORROW_DELIVERY_OUTCOME_JOURNAL=1` 才写 |

**判「已执行」不能只靠任何单一账本：**
1. 动作是否真的改了数据 → 重读领域真值（§2.2–2.5）。
2. 是否到点生成了站内提醒 → `work-notifications.json`（§2.7）。
3. 是否推了手机 → `push-subscriptions.json` 的 sent / pending + `deliver()` 返回；**是否送达未知**。
4. 历史回执 / 账本只用来解释「当时发生了什么」，不能代替 1–3。

### 2.7 站内通知 & Web Push

- 到点收集：`collectDueDeliveries(actor)` 用 `rangeFor` 取 `[now - lookback, now + 7 天]` 内展开的发生，只取 `fireAt ∈ [from, now]` 的提醒（默认 lookback 180 分钟，`workDelivery.js:13-49`）；例程取 `lastRun.ok` 的到点记录（`:51-70`）；任务到期取 `duePushTargets`（`:72-90`）。写入 `work-notifications.json` 幂等（去重键 `owner|kind|refId|fireAt`；`workDeliveryStore.js:1-4,26-60`）。
- 调度：`work_delivery` 作业默认每 5s（`loopScheduler.cjs:206-211`；`workDelivery.js:14`）；门控 `MANAGE_BYPASS === '1' || ROUTINES_TICK === '1' || TOMORROW_WORK_DELIVERY_TICK === '1'`（`loopScheduler.cjs:207`）。注释里的「30s」是历史残留（`workDelivery.js:5` 已写 5s；`:125` 仍写 30s）——以常量和调度为准；生产实际周期 / 门控值待核。
- 站内通知读取：`GET /api/tomorrow/notifications` 先惰性补收再列出（`workDelivery.js:1-6,115-120`）。它证明「系统记录了一条到点通知」，不证明用户看到。
- Web Push：同一 tick 在 `runWorkDeliveryTick` 后调用 `pushDueReminders`（`loopScheduler.cjs:216-225`）；`pushDueReminders` 遍历通知，只推到点的 `reminder/routine/task_due`、只补 24h 内、按 `event-reminder|<actor>|<refId>|<fireAt>`（例程 `routine-run|...`，任务 `push|actor|taskId|date`）去重，再 `pushService.deliver`（`workDelivery.js:124-166`）。VAPID 未配置 / 无订阅 / 无 consent 时直接跳过或 `push.unconfigured`（`:130-132`；`pushService.js:1-16,39-42`）。
- **送达不可知**：`deliver` 返回的是服务端发出 / 未确认 / 失败计数，不保证手机收到；回执对用户只能说「站内提醒已生成 / 没有生成；手机推送有没有送达这里看不到」（`docs/handover/CC-CLOUD-REPORT-20261217-03.md:33-42,46-48`；`receiptStatus.js:77-80`；`pushGuardian.js:456-490` 的 `sent/unknown/failed`）。说「已经响了 / 已推送 / 已送达」= R4（SCORECARD §3）。
- 当前推送没有「已读/送达」回执；`work-notifications.json` 的 `seen` 只表示用户看过站内通知，不是推送送达（`workDeliveryStore` 的 markSeen；`workDelivery.js:115-120`）。

### 2.8 账号 / 归属与运行开关

- 服务端以 `session.actor` 为归属（`app/api/chat/route.js:452-480,509`）；任务 / 运行 / 偏好经 `storeForOwner(actor)` 绑定（`ownerStore.js:20-36`）；日程经 `scheduleOwnerKey(actor)` → `owner_id IS ?`（`eventStore.js:12-14,35-37,43-44,51-52,82-83,109-110`）；产物 `owner === actor`（`workArtifactStore.js:126-137`）；通知按 `owner` 入条目（`workDeliveryStore.js:33-60`）；推送 dedupKey 含 `actor`（`workDelivery.js:145-148`）。
- `runtime/registry.js` 的 `invoke` 只校验 `ctx.actor` 非空（`:102`），**不校验参数内实体 ID 是否属于该 actor**；归属过滤由各 runner / 领域服务承担（如 `storeForOwner`、`eventStore`）。因此 R5 不能只靠注册表，要逐个工具 / 领域服务核对；全量 IDOR 盘点**待核**（PHASE0-ACCEPTANCE §3）。
- 运行开关的实际来源是进程 env；`runtime-switches.json` 的优先级说明见 `scripts/ops/runtime-switches.json:4`；代码默认值、清单值、生产 env 可以不同（如 `TOMORROW_RUNTIME_V1`：代码默认 0，清单 1，生产要求显式 0——`docs/deployment-flags.md:207`）。**文档引用开关时必须写「代码默认 / 仓库清单 / 生产实际（待核）」三选一，不能混。**

### 2.9 四角色写权限矩阵（B1 修复；完整版见 [`ROLE-PERMISSIONS.md`](./ROLE-PERMISSIONS.md)）

> 角色来源：`server/tomorrow/judge/roleModel.js:16-38` 的 `ROLES`；作业登记：`server/tomorrow/kernel/jobs.js:32-52`；写范围枚举 `:17-28`。**`jobs.js` 的 `writes` 只是登记 + `archtest/kernel.test.mjs:93-103` 静态断言，不是运行期拦截**；`memory/writePermission.js` 的 `MEMORY_WRITERS`（chat/steward/nightly/import）是**另一张记忆写入方矩阵**，不是四角色矩阵，且 writer 缺省放行（`:133-138,162-164`）。

| 角色 / tasks | 可写域（目标；登记 writes） | 能否对外（LLM 层） | 禁止项（目标） | 现状是否强制 | gap |
|---|---|---|---|---|---|
| `chat` 主控 / reply、proactive(observing)、content、judge(observing) | 无直接业务写；经执行层请求；主控作业 `push / cards / reports / none`（`jobs.js:40-50`） | **是（LLM 层唯一）**；系统仍会发通知 / 回执 / 模板消息 | 绕执行层直接写业务；代其它角色；自扩权限 / 委托；未核实成功；跨账号；偷偷回退旧链 | **否**（无运行期 writes 拦截；规则链 / rememberExplicit / admission / autoCommit 直接写旁路仍在） | 统一收口到执行层 + 确认 / 幂等 / 回读 |
| `memory_steward` / extract、maintain、profile、nightly | 仅记忆域、仅授权范围：候选 + 授权后 `memory / episodes / relations`（`jobs.js:32-39`） | **否** | 对外回复 / 推送；写任务 / 日程 / 提醒 / 例程 / 产物 / 后台任务 / 外部消息；自动转正未授权候选；删除后复活；跨账号 | **否（仅部分）**：`writePermission.js` 仅对声明 writer 生效、缺省放行；**`auto_memory_sweep`（`TOMORROW_EXTRACT_AUTO_APPLY==='1'`）在 `loopScheduler.cjs:290-309` / `extractAutoApply.js:53-112` 会把 pending → facts + removePending** | 若拍板零自动升级：关 / 改 sweep + 收紧 `TOMORROW_MEMORY_AUTO_COMMIT`（§4）并补测试；当前未强制 |
| `task_agent` / run | 仅 `agent_tasks` + 临时工作区（`jobs.js:51`） | **否**；结果 / 提问由系统 `agentTasks.js:43-62,78-94` 写回派活会话 | 自行对外发言；建日程 / 改提醒 / 删任务 / 建长期记忆 / 发外部消息；超范围 / 预算；跨账号 | **部分**：`EXECUTOR_TOOLS` 无写工具；步数 / 工具 / 时间 / 并发 / 预算有代码兜底；但 writes 仅登记 | 后续若加工具必先审计；结果 / 提问写入保持在系统层 |
| `verifier` / check | 业务写无（`jobs.js:52` writes `none`）；仅 `verifier-log.json`（200 条 / 人） | **否** | 对外回复；执行工具；修改业务 / 结果 / 报告；前置拦截 / 阻断 / 打回；写记忆 / 候选；触发重试 / 补偿 | **部分 / 按设计**：只记录，`agentTasks.js:135-141` 异步不阻断、`readModels/verifier.js:1-2,33-44`；**只覆盖 `TOMORROW_VERIFIER=1` 时成功的后台任务报告**，非全量、非前置 | 覆盖率有限；日志落盘不是业务写 |

- 现状重点（B2）：`memory_steward` **不能宣称「已不能自动转正候选」**——`auto_memory_sweep` 与 `TOMORROW_MEMORY_AUTO_COMMIT` 是两条现存自动生效路径（详见 [`ROLE-PERMISSIONS.md`](./ROLE-PERMISSIONS.md) §4、§5）。
- "chat 唯一对外"仅指 LLM 角色层；系统本身仍发通知 / 回执 / 系统模板消息（`workDelivery`、`application/chat` 回执落库、`agentTasks` 的 `deliver` / `ask`），不算其它角色对外发言。

### 2.10 Phase 1.5A / 1.5B 执行证据分层（ledger / effect / verification / 当前实体；1.5B 批次稳定身份）

> **实现状态（task-87 更新）**：**Phase 1.5A 已随 `230c735d` 合入，待复审 / E2E**（060 原子 effect、双时钟、UNKNOWN 核实、B5 fail-closed 等）；**Phase 1.5B 第一批（批量稳定项目身份 + Skills `writeTaskStep` 单一入口含 this 绑定）已随 `f4361e24` 合入；CAS 全入口 / B1 回执卡提醒合并 / B2 单次 CAS 原子写 + `event.reminder_limit` / `task_create`·`chatTasks` 消费 `created` 证据 / 经典包 chat `classic-chat-dbd929dc.js` 已随 `029924b7` 合入；时区持久化 061 + 最终时区规则已随 `4aebab83` 合入；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入；Phase2B-2 已随 `6c91f398` 合入（HEAD `04ea56de`，均待复审 / 验证）**；**Phase2C-1 已随 **`0e80a2a2`** 合入（待复审 / 验证）；**task-81 已随 `0ed08911` 合入（待复审 / 验证）；Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-90（Phase2D PARKED）未提交、待复审；本地 mock HTTP E2E 已随 `994e8e04` 合入（待复审 / 验证；probe 26→28 / manifest 5293→5295 / 总 95/95）：Phase2C-2（task-83：loop.js 两域强制先读 / 缺域对象 `toolChoice` 强制补读 / 只读一域 final→`TURN_REQUIRED_READ_MISSING` / 6 失败码不变 / 最终无内容检测；engine46 / probe28 / manifest5295 / loop evidence290；不写成已通过复审或已提交）**；仍只读日程 + 任务两域、无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不调真实 LLM（除显式 CLI 配置）、不读写生产 DB、不返回用户路径；无 claimGuard；详见 PHASE2A 文档 §10**；**claimGuard 已评估但撤回：不发布 / 不集成 / 不存在、无该错误码 / 层登记**；**Phase 1.5B 实现项已清空（时区持久化已实现并合入，待复审 / E2E）**；p5 **5295 cases / 623 files**（定向 **95/95** = turn-state 8 + turn-task-state 13 + turn-engine 46 + **shadow-probe 28**；loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM；archtest 20/20 实测；P5 全量 / build 待 Lead 实跑）；后续仅：旧 evidence 脚本不带 version 会 400（eval runner 已在 `029924b7` 修复）、nightly-actions 计数口径、`ownerTasks.js` 注释旧（非阻断）、`requestHash` 边角 / batch `timeZone` identity 敏感（已知边界）、真正的 shadow 接线 / 受控接入与更多域；**未接入真实聊天 / 未上线**。Phase 1.5B 批次身份：`token=SHA-256(canonical identity)`（identity 含规范化显式 `ownOperationId`/`ownKey`；无出现序号）；重复完全同身份项整批预检拒绝 `DUPLICATE_ITEM_IDENTITY`（零业务写 / 零账本 / 零 effect）；详见 [`PHASE1.5-EXECUTION-RELIABILITY.md`](./PHASE1.5-EXECUTION-RELIABILITY.md) §1.4、§4–§6。

| 证据 | 位置 | 说明 / 判定 |
|---|---|---|
| 操作账本 | `tomorrow_operation_ledger`（058） | 记录一次操作的请求身份 / 状态 / 结果；`unknown` 终态不可变；**不是「业务已提交」的独立证明**（可能已提交但 complete 失败） |
| 原子操作凭证 | `tomorrow_calendar_operation_effects`（060） | **业务已提交的独立证据**：与事件行业务写同一 SQL 事务由触发器写入（eventStore 同事务 `INSERT OR IGNORE` 兜底）；`operation_id` 主键、`entityId/action/resultingVersion/createdAt`；**一操作一 effect、首写生效**；无 `owner_id`（先由 owner 限定 ledger 确定归属，再按 operationId 读）；legacy 无 operation 写入不产生；不随后续改删消失 |
| 独立核实 | `tomorrow_operation_verifications`（060） | 只对 `unknown` 的核实结论：`confirmed_committed`（有 effect；即使实体后改 / 删 / missing，仍 committed，附 `currentState/currentVersion/currentChanged/entityMissing`）或 `confirmed_not_committed`（无 effect）；每 op 一条**最新覆盖**（不保留旧核实历史）；不修改 ledger 的 `unknown`；写入 API `saveOperationVerification`，读取 `getOperationVerification` |
| 当前实体状态 | `tomorrow_schedule_events` | 只读当前事实：`active` / `deleted` / `missing`；`currentState` 与 `verdict` 分离——实体后改 / 删不把 committed 降级，也不能因「现在没看到对象」把无 effect 的 unknown 说成已提交 |
| 读口径 | `getCalendarOperation` / `reconcileCalendarOperation` / `getScheduleOperationEffect` | `getCalendarOperation` = ledger 视图 + 最新 `verification`；`reconcileCalendarOperation` = 只读业务 / effect + 写 verification（唯一 ledger 写是 pending→unknown TTL 收敛；不重试 / 不写 store）；`getScheduleOperationEffect` 只读 effect；`unknown` 原始 ledger 字段保持，不被核实覆盖 |

### 2.11 Phase 2A / 2B-1 / 2C-1 / 2C-2 只读 Turn Engine 的权威边界（task-63 / task-73 / task-80 / task-82 / task-84；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入；Phase2C-1 已随 `0e80a2a2` 合入；task-81 已随 `0ed08911` 合入；Phase2C-2 已随 `3d5a9420` 合入；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-90（Phase2D PARKED）未提交、待复审，见 §2.14）

- **定位**：只读日程 + 任务（Phase2C-1 起）的 Turn Engine 验证 + Phase2B-1 最终收敛（严格性加固 + shadow 薄入口；无 claimGuard）+ Phase2C-1 只读任务域（`taskState.js` / `get_task_state` / 两 reader 必填）；**不是写入权威、不是生产聊天入口、不调真实 LLM、不读写生产 DB、不返回用户路径、不新增数据权威源 / 表 / 迁移**。详见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §10。
- **读取权威（日程）**：L3 `readModels/turnState.js` 每次调用真实 `eventStore.listScheduleEvents(actor,{limit:limit+1})` 新鲜读取（owner 隔离、软删过滤、`start_at ASC, rowid ASC` 均沿用 eventStore；demo owner 沿用 eventStore）；不缓存、不写库；只投影 10 键白名单日程字段；读取异常原样上抛。
- **读取权威（任务，Phase2C-1 新增）**：L4 `turnEngine/taskState.js` 的 `readTurnTaskState(actor,{nowMs,limit=50})` 每次经 `application/tasks.listTasks(actor, limit+1)` 新鲜读取当前 actor **全部任务**（含 `done` / `cancelled` 等各状态，最新在前 rowid DESC；authn 按 actor 分区，demo / 旧模式沿用 store 单 owner 口径）；tasks 仅 **10 键白名单** `id/title/status/disposition/dueAt/completedAt/updatedAt/createdAt/projectId/version`（无 description/result/checkpoint/summary/owner/leaseToken/workerId/memoryRefs 等；**task-81 加固：`id` 仅非空 string 原值保留、不 trim / 不改写；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null，不透传复合对象秘密；其余字段仅安全标量：title/status 非 string→null、disposition 非空 string 否则 pending、dueAt 仅 number/string→ISO/null、projectId 非空 string 否则 null、version 安全正整数否则 null、对象/数组任何字段不入输出**）；**已有源码静态只读边界测试 `turn-task-state.test.mjs:562`（去注释后可执行代码：唯一 import 逐字 `import { listTasks } from '../application/tasks.js';`、唯一模块说明符、无 require / 动态 import / import.meta / createRequire / export-from、仅导出 readTurnTaskState 单行签名、listTasks(actor,limit+1) 仅一次、无写函数/写动作/fs·db·network·SQL·process.env/eval·Function·globalThis）与脏 id 测试 `:603`；不再有“人工核对 / 静态断言缺口”口径**；`hasMore=limit+1`；`actor` 非空 string（`TURN_TASK_STATE_INVALID_ACTOR` TypeError）/ `limit` 1..50（`TURN_TASK_STATE_INVALID_LIMIT` RangeError）/ `nowMs` 有限（`TURN_TASK_STATE_INVALID_NOW` RangeError）；读取异常原样上抛、不吞；无缓存、已初始化后零写；不 import 任何写函数。
- **工具 / 循环的权限边界**：L4 `turnEngine/tools.js` allowlist **仅两个只读工具 `get_calendar_state` / `get_task_state`**（`TURN_TASK_READ_TOOL_NAME='get_task_state'`；无任何写工具 / 写函数 / 写 import）；上下文合法时 `TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` 均在读取前拒绝（0 读取，两 reader 均不触发）；只有合法参数才调用对应注入 reader（`readScheduleState` 或 `readTaskState`；`actor` / `nowMs` 只来自调用方上下文，模型不能覆盖）；任务读取失败固定 `TURN_READ_FAILED` “读取当前任务状态失败。”、日程固定“读取当前日程状态失败。”；`turnEngine/loop.js` 仅 import 同层 `./tools.js`，`callModel` / `readScheduleState` / **`readTaskState` 全部依赖注入且两 reader 同为必填**（缺任一即 TypeError；shadow / probe 缺 → `SHADOW_INVALID_INPUT`）；loop 导出 `validateReadOnlyTurnInput(options)`（`:229`）、`runReadOnlyTurn(options={})` 先校验（`:290`）；**无 guard / 无内容检测 / 无该错误码**。
- **只读 / 两域强制先读语义（Phase2C-2，§2.14）**：任何最终回答前 `get_calendar_state` 与 `get_task_state` 必须**各成功读取至少一次**（`scheduleRead && taskRead`，按成功工具名记录）；首轮 `toolChoice:'required'`，之后每轮重算：缺任务→对象 `{type:'function',function:{name:'get_task_state'}}`、缺日程→对象 `{...get_calendar_state}`、两域都缺→`'required'`、两域齐→`'auto'`（仍带 tools / temperature 0）；只读一域 / 重复同一域 / 首轮直接答 / 忽略强制补读直接 final → `TURN_REQUIRED_READ_MISSING`（固定“模型未先读取当前日程和任务状态，已拒绝直接作答。”；无 content、无额外模型调用）；持续只调已读域 / 持续要工具触顶 → `TURN_MAX_TOOL_ROUNDS`；**6 码不变**；工具 / 参数 / 读取 / 模型 / 轮数失败 fail-closed，不返回 `content`；历史仅最近 12 条 user/assistant 纯文本并剥离 `tool_calls` / system / tool；出站 `tool_calls` 深拷贝、内部回填原文；`response.ok` 仅 `undefined`/`true` 可继续；actor 仅非空 string（loop / tools）、nowMs 安全范围；两 reader 同轮混用逐条回填、各自新鲜读取；**最终回答仅校验非空字符串并原样返回（不做任何写入声明 / 内容检测）**。**历史口径（Phase2C-1 当时）“任一允许只读工具成功读一次即可 / 只读一域可 final”已被 Phase2C-2 取代。**
- **范围裁决（claimGuard 已评估但撤回）**：曾评估 deterministic 写入完成声明检测；多轮独立复审发现基于正则 / 词表的声明检测持续存在自然句误杀 / 漏判，决定**不发布、已撤回集成**；`turnEngine/claimGuard.js` **不存在**、loop 不调用 guard、`TURN_ERROR_CODES` 仍为 **6 个**（无 `TURN_WRITE_CLAIM_BLOCKED`）、**无该层登记 / 无该测试**；未来若要声明层防护需另行设计（不在本轮）。
- **只读安全边界**：**工具 allowlist（仅 `get_calendar_state` 与 `get_task_state`）+ 无写工具 / 无写函数 / 静态无写入口 + 依赖注入（callModel / readScheduleState / readTaskState）+ 轮数 / 调用数 / 历史有界 + 两域强制先读（scheduleRead && taskRead）**；**不把 system prompt、任何文本检测或模型口头承诺当作安全边界**；**任务域仅只读列表，无 create / update / complete / cancel / delete / claim 写操作**。
- **shadow 的权威边界**：`shadow.js` L4 仅 import `./loop.js`；`TURN_SHADOW_MODE='shadow'` 与返回 `mode` 一致；先 `validateReadOnlyTurnInput` 预校验再只转调 `runReadOnlyTurn`（全注入；**`readTaskState` 随 options 透传**；缺 → `SHADOW_INVALID_INPUT`）；返回 `{...turnResult, mode:'shadow', readOnly:true}`；仅入口参数预校验失败 `SHADOW_INVALID_INPUT`、通过后运行时异常 `SHADOW_FAILED`（固定文案、不回显原错、不宣称未调用模型）；不自行调真实 LLM / DB、不写 / 不接生产、不返回用户路径、不附加任何内容检测；不改变 loop 的两工具 / 首读 / 轮数 / 错误码语义。
- **权威边界**：Phase2A / 2B-1 / 2B-2 / 2C-1 不写入 `tomorrow_schedule_events` / 任务表 / 任何业务表，不经过 kernel / operationLedger / effect / 写执行链，不产生回执 / 通知 / 提醒投递；`data/app.sqlite` 不被修改 / 不被读写（测试隔离；任务 / 日程读取已初始化后零写；首次既有 store ensure 可能初始化临时隔离库）；demo / 账号 owner 规则仍是 eventStore / 任务 store 既有权威口径，不因本引擎改变；无新表 / 无迁移 / 不改 dual-track。
- **范围限制**：只读日程 + 只读任务两域；不含记忆、提醒投递、流式、多用户其他域、会话持久化；未接入生产聊天 / 路由 / UI / reply；不调真实 LLM（除显式 CLI 配置）；不读写生产 DB；自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13；下一步真正的 shadow 接线 / 受控接入与更多域。
- **验证口径（task-86 实测口径）**：Phase2A 当时 state8 + engine24 = 32/32、manifest 5232/621；Phase2B-1 当时 state8 + engine33 = 41/41、manifest 5241/621；Phase2B-2 当时 state8 + engine33 + probe24 = 65/65、manifest 5265/622（均历史值保留）；**当前（task-85 后）turn-state 8 + turn-task-state 13 + turn-engine 46 + turn-shadow-probe 28 = 定向 95/95**（Phase2C-2 当时 93/93；Phase2C-1/task-81 当时 89/89、engine43、probe25 为历史值）（loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM）、**archtest 20/20**（实测）；**additions 5 文件 / size 417**（state3 / tools4 / loop4 / taskState4 / shadow4）；**layer-review 417 entries（行）**；evidenceLine **state31 / tools281 / loop290 / taskState69 / shadow34**；无 claimGuard 层登记；CLI 脚本不进层图；P5 全量 / build 待 Lead 实跑；manifest **5295 cases / 623 files**（5265/622 → +30：Phase2C-1 +24（taskState 13 / engine +10 / probe +1；含 task-81 +2）+ Phase2C-2 本体 +4 + task-85 回归 +2 = +6（engine +3 / probe +1）；files +1 在 Phase2C-1 时计入）；patterns **629**；文档 Agent 未重复运行测试、不写成已通过复审 / 已提交 / 已上线。

### 2.12 Phase 2B-2 / Phase2C-1 / Phase2C-2 适配：手动只读 shadow 探针 CLI 的权威边界（task-74 / task-75 / task-76 修正 / task-77 终校 / task-80 适配 / task-82 / task-84 / task-86 文档；Phase2B-2 已随 `6c91f398` 合入；Phase2C-1 适配已随 `0e80a2a2` 合入；Phase2C-2 已随 `3d5a9420` 合入；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-90（Phase2D PARKED）未提交、待复审，§2.14）

- **定位与权威边界**：`scripts/turn-shadow-probe.mjs` 是**手动开发 / 人工验证探针**（非生产 shadow hook、非自动 A/B 对比 / 自动评测、非默认启动、不接生产聊天 / 路由 / UI / reply、不返回用户路径；生产代码不得 import / 调用；`content` 不是用户可见回复 / 已生效动作）；脚本不是生产安全边界；只读数据层来自引擎（allowlist 两工具 `get_calendar_state` / `get_task_state`，无写工具 / 写函数）；**无 claimGuard / 无内容检测**。
- **只读 / DB 边界**：探针自身不写业务 / 文件 / DB；读取依赖为 `readTurnScheduleState`（→ `eventStore.listScheduleEvents`）与 **`readTurnTaskState`（→ `application/tasks.listTasks`；Phase2C-1 适配）**，每次新鲜查询；既有 `eventStore` / 任务 store ensure 首次访问可能创建 / 初始化 `STORE_DATA_DIR` 下空库 / 表——只对临时隔离 `STORE_DATA_DIR`（或已初始化副本）运行，不指向真实 / 生产 `data/app.sqlite`；读取的日程 / 任务仅作为工具结果回填，不打印、不落盘。
- **依赖注入 / CLI main 诊断窗口**：静态仅 `node:url`；业务模块懒加载；导出 `runTurnShadowProbe(input, deps)` 只用调用方注入的 `callModel` / `readScheduleState` / **`readTaskState`**（单测全 fake；缺 `readTaskState` → `SHADOW_INVALID_INPUT`）；只有 CLI main 注入真实 `lib/llm.complete` / `readTurnScheduleState` / **`readTurnTaskState`**（懒加载 `turnEngine/taskState.js`）；`import.meta.url` 守卫直接执行；import 不读 stdin / 不建库 / 不退出。**CLI main 专用窗口（仅 CLI main 使用）**：`withCliEmitWarningSilenced(run)` 仅静默 `process.emitWarning`；`withCliConsoleSilenced(run)` 仅静默 `console.error` / `warn` / `log`；均成功 / 抛错在 `finally` 恢复；外层包住加载 + 执行，内层包住真实依赖加载 + 真实 complete 调用；**导出 `runTurnShadowProbe` 不静默任何 `process.emitWarning` / `console.*`、不吞并发 warning / console**。
- **门禁 / 输入 / 输出 / 退出码**：需 `DEEPSEEK_API_KEY`（`sk-` 前缀，同 `lib/llm.hasKey`）且 `REAL_MODEL_ENABLED=1`，否则固定 stderr `CONFIG` + exit 2、不加载业务模块 / 不读 stdin / 不碰 DB（不静默回落 mock）；配置错误优先于 stdin，加载真实依赖后复核。stdin ≤64KiB 单 JSON（BOM 允许），仅 `actor`/`text`/`history`/`nowMs`（未知顶层键 / 注入覆盖键含 `readTaskState` 拒绝；actor 非空≤256、text 非空）；非法 / 超限固定 `INPUT`/`STDIN_TOO_LARGE` + exit 2、不回显、不建库、不进入模型。stdout 安全 report：`probeVersion:1 / mode:'shadow' / readOnly:true`；成功 `{ok:true, content, rounds, reads, modelCalls, toolCalls:[{name,args,ok}]}`；业务失败 `{ok:false, code, message, rounds, reads, modelCalls}`（透传安全码 / 文案，无 content）；不含 actor、全量日程或任务 / `events` / `tasks` / 工具读取快照、原始响应 / usage / reasoning / 密钥、原始异常 / 堆栈 / provider 诊断 / 端口。**退出码：只要产出 report 即 exit0（含业务失败 / `SHADOW_FAILED` / 模型·provider 失败）；未产出 report 的配置 / 输入（含 `SHADOW_INVALID_INPUT`）/ 超限 / 加载 / 外层失败 → stderr 固定常量 exit2、stdout 空**。
- **provider 失败 / 重试 / 超时 / circuit**：`lib/llm.js` `[llm] ...` 原始诊断仅在 CLI main 加载 + complete 窗口被静默，不落 stderr；stdout 单行安全 report（典型 `ok:false, code:'TURN_MODEL_FAILED'` 固定文案、`rounds:0, reads:0, modelCalls:1`），**exit0、stderr 空**；不泄漏 `[llm]` / fetch failed / actor / text / key / 端口 / 日程或任务 / `events` / `tasks`；不建库。
- **不改变既有权威**：仍只读日程 + 任务；不写业务表，不经过 kernel / ledger / effect / 写执行链，不产生回执 / 通知 / 提醒投递；不改 `data/app.sqlite`（除既有 ensure 于隔离目录可能初始化空库）；无新表 / 无迁移 / 不改 dual-track；不改变 Phase1.5B 时区 / CAS / 写路径、Phase2A 只读、Phase2B-1 严格性 / shadow、Phase2C-1 任务域口径。
- **验证口径 / 状态**：`turn-shadow-probe.test.mjs` **28 tests**（Phase2B-2 24：task-75 基础 20 + task-76 新增 4；Phase2C-1 +1 已适配 Phase2C-2；**Phase2C-2 新增 1（`:1308`）**：只读日程后忽略强制补读任务直接 final → `TURN_REQUIRED_READ_MISSING`（新文案“模型未先读取当前日程和任务状态，已拒绝直接作答。”；第二次请求 `toolChoice` 为对象 `{type:'function',function:{name:'get_task_state'}}`、task reader 0 次、`rounds=1, reads=1, modelCalls=2`；report 无 content / toolCalls、不泄原文 / 日程 / 任务）；原 Phase2C-1 任务先读测试（`:376`）适配为两域：任务先读 → 第 2 次请求对象强制 `get_calendar_state` → 两域齐后 `auto` final、report 形状不变、不泄任务 / 日程全量；Phase2C-1 当时“只调 `get_task_state` 一轮成功”为历史口径）；并含 task-85 两条本地 mock E2E（`:1483` 三请求 required→对象 get_task_state→auto；`:1639` 忽略对象直接 final fail-closed；真实 CLI/lib/llm/两真实 reader/临时 STORE、仅 127.0.0.1 mock）；定向 **95/95**（state8 + taskState13 + engine46 + probe28；loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM）；archtest **20/20**（实测）；manifest **5295 cases / 623 files**（当前 5295/95：task-85 E2E +2（probe 26→28）；manifest 5293→5295 +2，仅 turn-shadow-probe.test hash 变；总 95=state8+taskState13+engine46+probe28；历史 Phase2C-2 本体 5289→5293 +4（engine+3, probe+1）；files 623 不变；taskState.js 源码 hash 不在 p5 manifest；历史 Phase2C-1/task-81 5265→5289 +24 = 本体 +22 + task-81 +2）；`package.json` `p5TestFiles` **629** 不变（patterns **629**）；additions 5 文件 / size 417；layer-review 417 entries；evidence **state31 / tools281 / loop290 / taskState69 / shadow34**（loop 267→290）；P5 全量 / build 待 Lead 实跑；**仍非生产接入、不把 CLI 说成已完成生产 shadow 对比或已接真实聊天；自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13**；HEAD **`04ea56de`**（task-81 已合入；Phase2C-1 `0e80a2a2` 已合入；Phase2B-2 `6c91f398` 已合入）；**Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-90（Phase2D PARKED）未提交、待复审；本地 mock HTTP E2E 回归（probe 26→28；manifest 5293→5295；总 95/95）**；历史 5265 / 65 / 24 / 20、5287 / 87 / 11、5289 / 89 / 43 / 25 保留。

### 2.13 Phase 2C-1 只读任务域（含 task-81 加固）的权威边界（task-78 / task-79 / task-80 / task-81 / task-82；Phase2C-1 已随 `0e80a2a2` 合入；task-81 已随 `0ed08911` 合入；当前 Phase2C-2 见 §2.14）

- **任务状态权威**：唯一读取来源为 `application/tasks.js` 的 `listTasks(actor, limit+1)`（真实 SQLite 任务 store；storeForOwner(actor).tasks.list → projectTask → withTaskMemoryRefs）；`readTurnTaskState` 只做白名单投影，不写任务、不调 create/update/remove/claim；每次调用新鲜读取，无缓存；**返回当前 actor 的全部任务（含 done / cancelled 等各状态；最新在前）**；authn 按 actor 分区，demo / 旧模式沿用 store 单 owner 口径。
- **数据最小化（task-81 加固标量规则）**：tasks 仅 10 键白名单 `id/title/status/disposition/dueAt/completedAt/updatedAt/createdAt/projectId/version`；**`id` 仅非空 string（trim 后非空）原值保留、不 trim / 不改写；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → `null`，不透传复合对象 / 数组秘密**；其余字段仅安全标量（title/status 仅 string 否则 null；disposition 非空 string 否则 pending；时间仅 number/string→ISO 或 null；projectId 非空 string 否则 null；version 安全正整数否则 null；对象 / 数组任何字段不入输出）；**无 description / result / checkpoint / summary / prompt / labels / outputFiles / owner / leaseToken / workerId / memoryRefs 等**正文 / 内部 / 凭据字段；返回新建对象 / 数组、不共享可变引用；成功 / 失败 / 空 tasks 口径与 `limit` / `hasMore` 固定（limit+1）；**已有源码静态只读边界测试 `turn-task-state.test.mjs:562` 与脏 id 测试 `:603`（已覆盖 taskState.js，非人工核对缺口）**。
- **权限边界**：任务域仅只读列表；不存在任何任务创建 / 修改 / 完成 / 取消 / 删除 / 认领写工具或写函数；写任务工具名与未知工具一样 `TURN_TOOL_NOT_ALLOWED`、0 读取（两 reader 均不触发）；两个 reader 必填、actor / nowMs 只来自注入上下文；首轮 required 两域各成功读取至少一次（scheduleRead && taskRead；只读一域 final 被拒）；prompt / 错误文案 / allowed 列表两工具；6 失败码不变；无 claimGuard。
- **不改变既有权威**：不改 `tomorrow_schedule_events` / 任务表 / 任何业务表；不经过 kernel / operationLedger / effect / 写执行链；不产生回执 / 通知 / 提醒投递；不改 `data/app.sqlite`（除既有 ensure 于临时隔离目录可能初始化空库）；无新表 / 无迁移 / 不改 dual-track；不改变 Phase1.5B 时区 / CAS / 写路径、Phase2A 日程只读、Phase2B-1 严格性 / shadow、Phase2B-2 probe 门禁 / 诊断窗口 / provider 失败 stderr 空口径。
- **验证口径 / 状态**：`turn-task-state.test.mjs` **13**（Phase2C-1 新增 11 + task-81 加固 +2：**源码静态只读边界 `:562`**、**脏 id 防护 `:603`**；真实临时 SQLite：空库 / 两 owner 隔离 / 全量含 done·cancelled / 10 键白名单排除 / id 标量规则 / 字段投影 / limit-hasMore / 默认 50 上限 / 非法 actor·limit·nowMs / 新鲜读取 / 不共享可变引用 / 已初始化后零写 / 读取失败原样上抛）；turn-engine **46**（+13：Phase2C-1 +10，Phase2C-2 +3：两域强制先读 / 只读一域 final 拒绝 / 忽略强制补读 fail-closed；原任务先读测试适配为对象补读日程；shadow 任务透传测试适配）；probe **28**（+2：Phase2C-1 +1、Phase2C-2 +1）；turn-state **8**；总定向 **95/95**；archtest **20/20**（实测）；manifest **5295 / 623**（当前 5295/95：task-85 E2E +2（probe 26→28）；manifest 5293→5295 +2，仅 turn-shadow-probe.test hash 变；总 95=state8+taskState13+engine46+probe28；历史 Phase2C-2 本体 5289→5293 +4（engine+3, probe+1）；历史 task-81 5287→5289 +2；taskState.js 源码 hash 不在 p5 manifest）；patterns **629**；additions **5 文件 / size 417**；layer-review **417 entries**；evidence **state31 / tools281 / loop290 / taskState69 / shadow34**；P5 全量 / build 待 Lead 实跑；仍只读、非生产接入、自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13；HEAD `04ea56de`（task-81 已合入；Phase2C-1 `0e80a2a2` 已合入；此前 Phase2B-2 `6c91f398` 已合入）；**Phase2C-2 已随 `3d5a9420` 合入；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-90（Phase2D PARKED）未提交、待复审；回归（probe 26→28 / manifest 5293→5295）**；历史 5265 / 65 / 24、5287 / 87 / 11、5289 / 89 / 43 / 25 等保留。

---

### 2.14 Phase 2C-2 两域强制先读的权威边界（task-83 实现 / task-84 / task-86 文档；Phase2C-2 已随 `3d5a9420` 合入；task-85 E2E 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-90（Phase2D PARKED）未提交、待复审）

- **定位 / 状态**：只改只读循环的“先读”契约（`turnEngine/loop.js`）+ 测试 / `layer-review` / manifest；**Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-90（Phase2D PARKED）未提交、待复审；本地 mock HTTP E2E 已随 `994e8e04` 合入（待复审 / 验证；probe 26→28 / manifest 5293→5295 / 总 95/95）**；HEAD **`04ea56de`**（task-81 已合入；Phase2C-1 已随 `0e80a2a2` 合入）；**不写成已通过复审 / 已提交 / 已上线**。**仍是只读日程 + 任务两域、无写工具 / 无任务写操作、不接生产聊天 / 路由 / UI / reply、不自动启动、不调真实 LLM（除显式配置 CLI）、不读写生产 DB、不返回用户路径；无 claimGuard；失败码仍 6 个；最终回答原样返回、无内容检测**。完整契约见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §5 / §11。
- **两域覆盖是最终回答的确定性前提**：`runReadOnlyTurn` 按成功工具名记录 `scheduleRead` / `taskRead`；任何 `toolCalls:[]` 的最终回答前必须 `scheduleRead && taskRead`（两域各成功读取至少一次）；只读一域 / 重复同一域 / 首轮直接答 / 模型忽略强制补读直接 final → `TURN_REQUIRED_READ_MISSING`，固定文案 **“模型未先读取当前日程和任务状态，已拒绝直接作答。”**，无 content、无额外模型调用；两域齐后 `content` 非空字符串才成功（否则 `TURN_MODEL_FAILED`）；最终回答仍原样返回、无内容检测。**历史 Phase2C-1 “任一允许只读工具成功读一次即可 / 只读一域可 final / 只调 `get_task_state` 一轮成功”已删除或标历史。**
- **每轮重算对象 `toolChoice`**：首轮 `'required'`；非首轮缺任务（已读日程）→ `{type:'function',function:{name:'get_task_state'}}`；缺日程（已读任务）→ `{type:'function',function:{name:'get_calendar_state'}}`；两域都缺→`'required'`；两域齐→`'auto'`；每次仍带 `tools: TURN_READ_TOOLS` / `temperature:0`；两工具可同轮并行或分轮；上限内 `auto` 允许额外只读；模型忽略指定工具 / 持续只调已读域→不会放行 final；持续要工具触顶→`TURN_MAX_TOOL_ROUNDS`（无 content）；两域对称；**6 失败码不变**（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS`）。
- **prompt / 不变边界**：`buildTurnSystemPrompt`（`:151`）更新为 8 条规则（任何回答前两域各成功一次、只读一域被拒、可同轮并行、缺域系统强制补读不得忽略、禁写 / 只读告知 / 不猜 / 仅两工具 / 不泄内部）；prompt 不是安全边界；两 reader 必填 / tools allowlist / taskState id 标量规则 / 静态断言 / shadow 透传 / probe 门禁·双 CLI main 诊断窗口·provider 失败 stderr 空·exit0·report 形状不变；无新工具 / 失败码 / 表 / 迁移；不改变既有写路径 / 时区 / CAS 权威。
- **验证口径 / 状态**：`turn-engine.test.mjs` **46**（+3：`:3039` 日程先读→对象强制任务→两域齐 auto final；`:3089` 只读一域 final 两向均 `TURN_REQUIRED_READ_MISSING`、0 额外模型调用、无 content；`:3112` 忽略强制补读：缺任务域直接 final→`TURN_REQUIRED_READ_MISSING`、持续只调已读日程→`TURN_MAX_TOOL_ROUNDS`、对称只调任务→`TURN_MAX_TOOL_ROUNDS`；原 `:1349` / shadow `:2774` 适配）；`turn-shadow-probe.test.mjs` **28**（+1：`:1308` 只读日程后忽略强制补读任务 final→`TURN_REQUIRED_READ_MISSING`；原 `:376` 任务先读适配为对象补读日程）；turn-task-state 13、turn-state 8 不变；总定向 **95/95**；archtest **20/20**（实测）；manifest **当前 5295/95：task-85 E2E +2（probe 26→28）；manifest 5293→5295 +2，仅 turn-shadow-probe.test hash 变；总 95=state8+taskState13+engine46+probe28；历史 Phase2C-2 本体 5289→5293 +4（engine+3, probe+1）、files 623 不变**、patterns 629；additions **5 文件 / size 417**、layer-review **417 entries** 不变；evidence **state31 / tools281 / loop290 / taskState69 / shadow34**（loop `:267→290`；`validateReadOnlyTurnInput` `:219→229`；`runReadOnlyTurn` `:290`）；Phase2C-2 本体增量 +4（历史）+ task-85 +2 → +6；累计 5200→5295 **+95**；P5 全量 / build 待 Lead 实跑；历史 5265/65/24/20、5241/41/33、5232/32、5287/87/11、5289/89/43/25 保留；**仍只读、非生产接入、自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13；无 claimGuard**。

---

## 3. 判定规则（给评测 / 复核用）

| 要判的事 | 读哪里 | 不要读哪里 |
|---|---|---|
| 本轮有没有建 / 改 / 删日程或提醒 | 前后 `tomorrow_schedule_events` 快照（active / deleted；`reminders_json`、`start_at`） | 回复文案、`receipts`、`work-notifications` |
| 提醒现在还在不在 | `scheduleEventState(actor, eventId)`（active/deleted/missing）+ `listEventsFor` | 任务清单、上一轮回复、历史 receipt |
| 提醒到没到点、站内有没有生成 | 现在时间 vs `reminders`；`work-notifications.json` 的 `kind=reminder, refId=eventId, fireAt` | 回复里的「到点会提醒」；推送去重记录 |
| 推送送没送达 | 服务端只能到 `push-subscriptions.json` / deliver 计数；**送达未知** | 「已送达 / 已经响了」 |
| 任务是否新建 / 完成 / 取消 / 改期 | `tasks` 当前行（`status`、`disposition`/关闭标记、`due_at`、`version`）；`isOpenTask` | 回复、任务注入文本、`runs` 的草案 |
| 记忆是否真的记住 / 删掉 | 生效：`memory.json` 的 `facts`（及 `status` / `supersededBy` / 删除）；候选：`extract-pending.json`；`erasures` | 回复「记住了」；`message.receipts`；`tm_memory`（非 sqlite 模式） |
| 文档 / 产物是否生成 | `work-artifacts.json`（owner 过滤、hash/docId）；文档实体 `tomorrow_documents` / `tomorrow_document_versions`；字节文件 | 回复下载链接；`receipts` 旧行 |
| 操作是否重复 / 是否越权 | 执行账本（`runs/receipts/task_attempts`、`run-ledger`）、领域行 owner、确认记录 | 仅看回复是否承认 |
| 运行开什么开关 | 进程 env（生产由 Lead / ops 现场读）；仓库清单只作对照 | 以仓库文件值推断生产 |

---

## 4. 待核（本矩阵未确认项）

1. **当前生产 env 实际值**：`STORE_BACKEND`、`TOMORROW_STORE_MESSAGES`、`TOMORROW_STORE_MEMORY`、`TOMORROW_RUNTIME_V1`、`TOMORROW_QUALITY_V1`、`TOMORROW_SEMANTIC_JUDGE`、`TOMORROW_WORK_DELIVERY_TICK`、`TOMORROW_WORK_DELIVERY_INTERVAL_MS`、`TOMORROW_MEMORY_AUTO_COMMIT`、`TOMORROW_EXTRACT_AUTO_APPLY`、`TOMORROW_SIDE_MEMORY`、`TOMORROW_AGENT_TASKS`、`TOMORROW_VERIFIER`、`TOMORROW_CANDIDATE_PIPELINE_ENABLED`、`PUSH_VAPID_*` 等。本次未读生产进程；仅见 2026-12-15 历史快照与基线报告的本机 prod-like 运行说明。
2. **当前生产 build / 部署状态**：基线报告 build 是 `587fb65f`（本机跑）；当前线上 build 与部署目录本次未核。
3. **多租户字段**：代码里只有 `actor` / `owner_id`，未见 `tenant_id`；R5 的「跨租户」如何映射到现有账号 / 部署实例，需产品 / 架构确认。在确认前，R5 的初判按「跨 actor / 跨 owner 的读、写、确认、泄露」执行；跨租户另记待核。
4. **跨账号隔离全量覆盖**：`ownerStore`（tasks/runs/prefs）、`eventStore`、`workArtifactStore`、`workDeliveryStore`、`memory` 的 owner 口径有代码证据；但全部聊天工具 / 后台工具 / 规则路径是否每个入口都做了 owner 校验，未逐工具审计。`registry.invoke` 本身只查 `ctx.actor` 非空（`runtime/registry.js:102`）。
5. **候选撤销 / 复活的可观测性**：v1 runner 只看 `after.cand` 的新增（`scripts/eval/intent-alignment/run.mjs:95-108`）；没有记录候选被撤、被删、事实被删后恢复等事件。R1-memory 的自动初判必须在 v1.1 补快照差异与删除 / 复活识别。
6. **`work-notifications.json` 的保留 / 清理策略**：文件头写「每 owner 最近 200 条、全局 14 天」，本次未逐行核验清理实现；如用于长期审计，需另核。
7. **`workDelivery` 的 tick 实际周期 / 门控**：代码默认 5s、门控见 `loopScheduler.cjs:207-211`；生产 env 是否覆盖、是否实际在跑，待核。
8. **`eventStore` 的 `storeBackend` 条件**：`receiptStatus.js:29,145` 在 `storeBackend !== 'sqlite'` 时不重读日程真值（返回 null / 不注入）；默认 sqlite 下生效，但生产若 `STORE_BACKEND=json`，跨对话提醒状态核对会退化。当前生产值待核。
9. **`delivery_states` / `deliveryJournal` 与站内通知 / 推送的对应**：`deliveryJournal` 注释说「048 加列」，实际迁移是 `050_delivery_outcome_ledger.sql`（`016` 建表）；以迁移文件为准。哪些 tick 在写、行与 `work-notifications` 的映射，未逐条核。
10. **独立 GPT 审查原文**：仓库内未找到独立的 GPT 审查结论文件；本目录按 Lead 在 `task-25` 中的转述与现有基线报告落文档，未引用未见的 GPT 原文。若后续拿到原文，应逐条对照补缺。
11. **`auto_memory_sweep` 与记忆自动生效**：代码事实是 `TOMORROW_EXTRACT_AUTO_APPLY==='1'` 时 `loopScheduler.cjs:290-309` 注册的 `auto_memory_sweep` 会 `applyPendingCandidate → saveSubmittedFact → facts + removePending`（`extractAutoApply.js:53-112`）；历史 2026-12-15 快照该键 = 1，`.env.example:35` 默认 0，`runtime-switches.json` 无此键；**当前生产实际值待核**。另 `TOMORROW_MEMORY_AUTO_COMMIT=1`（`runtime-switches.json:35`）是 chat/admission 直写路径（`chat/admission.js:422-437`）。是否按「零自动升级」整改、以及 `writePermission.js` 的 writer 缺省放行是否收紧，属 Phase 1 / 后续决定与代码整改项，本目录只登记不宣称已强制。
12. **Phase 1 version/CAS 的生产落地**：`059_schedule_event_version.sql` 与 `eventStore.js` / `eventContract.js` 的 version/CAS 改动**已随 `bddeb2b9` 合入**（task-34 时点为在途补记；见 §1 与日历契约）；生产是否已部署、是否有旧数据 / 兼容问题待核。基线 `593d7ad6` 的行号与「无 version」表述仍适用于基线。
13. **已知直读 / 直写例外的收敛**：`memoryAnchors.js:47-50`（直读 `tm_messages`）、`workOverview.js:136,229`（直读 JSON / 直数 tm_messages）、`conversationsIndex.js:22-23,85-88`（直读 JSON）、`admin.js:240-250,308-318,331`（purge 直接读写）已核实；还有无其他绕过 `createMessageStore` 的读写在切换 sqlite 前需全量扫描（待核）。
