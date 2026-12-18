# 日程与提醒契约（CALENDAR-REMINDER-CONTRACT）

> **Phase2C-3（task-91 实现 / task-92 文档；现行）**：完整快照覆盖 = 成功 + 无有效 query（缺失/空串/纯空白）+ 生效 `limit===50`；局部 query / 小 limit 成功仍执行计 reads 但不覆盖；`limit:50` 且 `hasMore:true` 仍覆盖（不猜缺失）。两域完整覆盖齐才 final；只读一域/仅局部读→`TURN_REQUIRED_READ_MISSING`；对象 `toolChoice` 按完整覆盖/局部尝试每轮重算；旧 Phase2C-2 口径标历史。**HEAD `e2a2b294`；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；counts 100/100（state8+taskState13+engine50+probe29）、manifest 5300/623、loop evidenceLine 310、additions5/417、layer417**；详见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §15；不写成已提交 / 已通过 / 已上线。

> Phase 0 · task-25。代码读取基线 `593d7ad6`。
> 范围：`tomorrow_schedule_events` 的 `event` 聚合、内联 `reminders[]`、时间 / 全天 / 多提醒 / 改期 / 删除 / 取消语义，以及 **Phase 1 拟增的对话工具接口契约**。
> 说明：§2–§4 是**当前代码事实**（带 `file:line` 与基线缺陷）；§6–§8 是 **Phase 1 目标**，当前没有这些工具 / 校验 / 回读。
>
> **Phase 1 补记（2026-12-17，task-34 时点为在途、非 task-34 改动；后已随 `bddeb2b9` 合入）**：`server/data/migrations/059_schedule_event_version.sql`（`tomorrow_schedule_events.version INTEGER NOT NULL DEFAULT 1`）、`server/tomorrow/calendar/eventStore.js` 的 update / softDelete 可选 `expectedVersion`（不传仍不比对；缺 version 列且传 expectedVersion → `version_unavailable`）、`server/tomorrow/calendar/eventContract.js` 的 `eventView.version`（`eventContract.js` 行号较基线 +3）。基线 `593d7ad6` **没有**这些改动；下文 `file:line` 未注明「工作树」的按基线，涉及 version 的以 Phase 1 补记 / 实际代码为准。生产是否已部署该 Phase 1 改动待核。
>
> **后续状态（task-37 / 52 / 55 / 57 / 60）**：上述 Phase 1 改动已随 `bddeb2b9` 合入（`058` 账本、`059` version、`calendarKernel` / `operationLedger` / `timeContract`）；本节保留为 task-34 时点记录。**Phase 1.5A** 的双时钟（`referenceNow` / `executionNow`）、migration 060 原子 effect、UNKNOWN 核实 / `reconcileCalendarOperation`、TTL 30s 竞态与 Phase 1.5B 状态，见 [`PHASE1.5-EXECUTION-RELIABILITY.md`](./PHASE1.5-EXECUTION-RELIABILITY.md)；**1.5A 已随 `230c735d` 合入，待复审 / E2E**。**Phase 1.5B 第一批（批量稳定项目身份：内容稳定 token、显式项级键纳入 identity、无出现序号、重复身份整批拒绝 `DUPLICATE_ITEM_IDENTITY`；同顶层 key 重排 replay、部分失败仅修失败项；+ Skills `writeTaskStep` 单一入口含 this 绑定）已随 `f4361e24` 合入**；**CAS 全入口 / B1 回执卡提醒合并 / B2 单次 CAS 原子写 + `event.reminder_limit` / `created` 证据消费 / 经典包 chat `classic-chat-dbd929dc.js` 已随 `029924b7` 合入**；**时区持久化 061 + 最终时区规则（HTTP 未传 tz 非默认按 current、kernel 空值 timeZone、allDay 值真实变化、非默认时区仅非重复 / `TIMEZONE_RECURRENCE_UNSUPPORTED` / 旧脏数据冻结解锁；详见 §4.2.1 / PHASE1.5 §1.5）已随 `4aebab83` 合入；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入；Phase2B-2 已随 `6c91f398` 合入（HEAD `e2a2b294`，均待复审 / 验证）**；**Phase2C-1 已随 `0e80a2a2` 合入、task-81 已随 `0ed08911` 合入（均待复审 / 验证）；Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）（不代表已接入真实聊天 / 已上线）：本地 mock HTTP E2E 回归（历史 task-85 probe 26→28 / manifest 5293→5295 / 总 93→95；当前 Phase2C-3 engine 50 / probe 29 / manifest 5295→5300 +5 / 总 100/100）= 两域强制先读回归（`scheduleRead && taskRead`；缺任务→对象 `toolChoice` `get_task_state`；缺日程→对象 `get_calendar_state`；两域都缺→`required`；两域齐→`auto`；只读一域 / 重复同一域 / 忽略强制补读直接 final→`TURN_REQUIRED_READ_MISSING`，固定文案“模型未先读取当前日程和任务状态，已拒绝直接作答。”；6 失败码不变；最终回答原样返回无内容检测；engine 50 / probe 29 / state 8 / taskState 13 = 100/100；manifest 5300 / files 623 / patterns 629；loop evidence 310）；task-81 加固历史 = `taskState.js` id 仅非空 string 原值保留、不 trim / 不改写；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null，不透传复合对象秘密；其余字段仅安全标量；`readTurnTaskState` 经 `application/tasks.listTasks` 新鲜读当前 actor 全部任务含 done/cancelled、最新在前、10 键白名单、无缓存 / 已初始化零写；`tools.js` 两个只读工具 `get_calendar_state` / `get_task_state`（同 schema、任务 10 键白名单、任务读失败固定文案、写 / 未知工具 0 读取）；`loop.js` 两 reader 必填、首轮 required 两域各成功读取至少一次（scheduleRead && taskRead；只读一域 final 被拒）、两 reader 均传 execute、prompt / 错误文案两工具两域、6 失败码不变、最终回答不做内容检测；shadow / probe 适配 `readTaskState`（门禁 / 双诊断窗口 / provider 失败 stderr 空·exit0 / report 形状不变；probe 24→25）；**仍只读日程 + 任务两域、无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不调真实 LLM（除显式 CLI 配置）、不读写生产 DB、不返回用户路径；无 claimGuard**；additions 5 文件 / size 417（taskState 进层图 L4）；CLI 脚本不进层图；详见 PHASE2A 文档 §10；当前 manifest 5300 / files 623 / patterns 629 / 定向 100/100 / turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29；additions 5 文件 / size 417；layer-review 417 entries；evidence state31/tools281/loop310/taskState69/shadow34；task-81 加固未提交、待复审；Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证））****；**Phase 1.5B 实现项已清空（时区持久化已实现并合入，待复审 / E2E）**；其他后续：旧 evidence 脚本不带 version 会 400（eval runner 已在 `029924b7` 修复）、nightly-actions 计数口径、`ownerTasks.js` 注释旧（非阻断）、`requestHash` 边角 / batch `timeZone` identity 敏感（已知边界）。（详见 [`PHASE1.5-EXECUTION-RELIABILITY.md`](./PHASE1.5-EXECUTION-RELIABILITY.md) §1.4 / §1.5）。最终口径：`input.referenceNow`（优先，兼容 `input.now`）**仅做形状 / 时区校验**；所有 `start>now` / `fireAt>now` 合法性、TTL、账本 / 事件 / `receipt.at` / verification 时间统一用可信 `executionNow`（仅来自 `deps.clock` / 旧 `deps.now`；每次 started 写操作两次采样 exec1/exec2；`deps.pendingTtlMs` 仅服务端 / 测试，`input.pendingTtlMs` 忽略）。**不代表接入真实聊天 / 已上线**。

## 1. 一句话结论

- **提醒不是独立实体**：它是日程 `event` 上的 `reminders_json`（提前 N 分钟的整数数组）；提醒的「目标」是该 event（重复日程则是某一次 occurrence）。
- 当前对话链只能**建**日程提醒、改已有日程的 `end` / `reminders`、跟进改提醒；**不能改时间、不能改标题、不能删日程 / 删提醒**（`server/tomorrow/application/workActions.js:8`；`lib/tools.js` chat 工具清单）。基线里 B03 / C02 / E06 的「删不了」、B01 / A04-2 的「改时间变成新建」都由此而来（`docs/plan/intent-alignment-eval/README.md:30`）。
- 缺时间默认当天 / 明天 0:00、过去时间仍静默建提醒、全天日程「提前 15 分钟」落到前一天 23:45、一句两个提醒被合成一条——是**现状缺陷**（`docs/plan/intent-alignment-eval/README.md:33`；基线 A04 / A07 / A08 / C05 / D07 / F05）；Phase 1 必须在执行前拦下或问清，不能靠回执补救。

## 2. 当前数据模型

### 2.1 `event` 聚合

- 存储：`app.sqlite` 单表 `tomorrow_schedule_events`（`server/tomorrow/calendar/eventStore.js:1-4,5-6`；`server/store/sqlite.js:11,249`；迁移 `server/data/migrations/053_schedule_events.sql:8-25`）。
- 一行的字段：
  - 业务：`id`（`cal-<uuid>`）、`owner_id`、`title`、`start_at`、`end_at`、`all_day`、`location`、`repeat_rule`、`reminders_json`
  - 生命周期：`created_at`、`updated_at`、`deleted_at`（软删；`NULL` = 有效）
  - 来源 / 关联：`source_kind`、`source_basis`、`source_conversation_id`、`source_message_id`、`source_turn_id`、`task_id`、`project_id`、`event_id`（`057_schedule_events_source.sql:2-9`；`eventStore.js:57-69`）
- 对外 `eventView`：`id/title/start/end/allDay/location/repeat/reminders/recurring/createdAt/updatedAt/sourceKind/sourceBasis/sourceConversationId/sourceMessageId/sourceTurnId/taskId/projectId/eventId`（`server/tomorrow/calendar/eventContract.js:173-201`）。**已随 `bddeb2b9` 合入（task-34 时点为在途补记）**：在该返回上追加 `version`（`eventContract.js` 现 `:173-205`，旧行 / 缺列按 1）。
- 时间：`start_at` / `end_at` 存 UTC ISO；不带时区的日期 / 时间按东八区（Asia/Shanghai，固定 +08:00）解析（`eventContract.js:4,20-50`；`rrule.js:1-7`）。
- 读取区分：
  - `listScheduleEvents` / `getScheduleEvent`：只看 `deleted_at IS NULL`（`eventStore.js:32-46`）；
  - `scheduleEventState(actor,id)`：连软删一起看，返回 `active / deleted / missing`（`eventStore.js:48-55`）——回执 / 状态核对必须用这个，不能拿「list 里没有」直接推「没建过」。
- 更新：`updateEventFor` 只接受 `title/start/end/allDay/location/repeat/reminders`（`eventContract.js:15,121-170`；`eventStore.js:72-103`）。**基线 `593d7ad6` 没有 version / CAS 字段**，两个并发改会后写覆盖前写；**已随 `bddeb2b9` 合入（task-34 时点为在途补记）**：已加 `version` 列（`059_schedule_event_version.sql`），`eventStore.js` update / softDelete 支持可选 `expectedVersion`（不传仍不比对；成功写入 version+1；缺列且传 expectedVersion → `version_unavailable`；冲突 → `version_conflict` + `currentVersion`），`eventContract.eventView` 返回 `version`（旧行 / 缺列按 1）。**Phase 1.5B（task-52，已随 `029924b7` 合入；复审进行中）**：`occurrenceView` 加性 `version`；应用层 `updateEventFor` / `deleteEventFor`、HTTP PATCH/DELETE、`workActions` 规则链已**强制** `expectedVersion`（缺失 / 非法 400；陈旧 409 + `currentVersion`；不覆盖）；eventStore 层仍保留可选参数供内部 / 旧直调兼容（不是对外写入口）。是否已部署待核。
- 删除：`deleteEventFor` → `softDeleteScheduleEvent` 置 `deleted_at`；已删再删返回 `not_found`（`application/scheduleEvents.js:175-182`；`eventStore.js:105-115`）。
- 重复：`repeat_rule` 支持 `FREQ=DAILY/WEEKLY/MONTHLY`、`INTERVAL`、`BYDAY`、`COUNT`、`UNTIL` 的子集；不支持的在解析阶段显式拒绝（`server/tomorrow/calendar/rrule.js:1-8`；`eventContract.js:93-94`）。重复日程的每次 occurrence 各自计算提醒（`reminders.js:29-49`）。

### 2.2 `reminders[]` 与 event 的关系

| 项 | 当前口径 | 证据 |
|---|---|---|
| 存储位置 | `event.reminders_json`（JSON 整数数组）；**没有独立提醒表 / 提醒 id** | `053_schedule_events.sql:16`；`eventStore.js:66,91`；`eventContract.js:175-179` |
| 值含义 | 「相对 `start` 提前 N 分钟」；`0` = 准点；不是绝对时间 | `reminders.js:1-26`；`workTime.js:353-363` |
| 约束 | 整数 `0 ≤ N ≤ 10080`（7 天）；去重；升序；**最多 5 条** | `reminders.js:4-8,12-26` |
| 触发时刻 | `fireAt = occurrence.startMs − minutesBefore × 60000`；每次 occurrence 独立；`fireKey = eventId + occurrenceStart + minutesBefore` | `reminders.js:29-49` |
| 回执里的提醒身份 | `eventId + minutesBefore + fireAt`（`createReceiptCollector` 去重键）；通知侧用 `owner + kind + refId + fireAt` | `application/chat.js:71-108`；`workDeliveryStore.js:26,37-60` |
| 重复日程 | 回执 / 提醒清单只列事件级记录；`reminderContextText` 遇到 `recurring` 只计数、不逐条列（`receiptStatus.js:150-154,164`）；重复日程提醒是否准确由 `rangeFor` 展开推导 | `scheduleEvents.js:186-210`；`receiptStatus.js:150-164` |
| 冻结 / 状态 | 提醒随 event 软删而失效；`rangeFor` 不含 deleted；历史 `work-notifications` 记录保留 | `eventStore.js:32-46,105-115`；`workDelivery.js:29-49` |

**目标 EntityRef（当前未统一）**：现在回执里用裸 `eventId` 字符串（`application/chat.js:64-68,107`）；event 上有 `taskId` / `projectId` / `eventId` 关联列（`eventContract.js:197-199`），但不是统一 `EntityRef`。Phase 1 拟定义：

```text
EventRef          = { type: 'schedule_event', id: 'cal-…', ownerId?: '<actor>', expectedVersion?: '<updatedAt 或新 version>' }
ReminderRef       = { type: 'schedule_reminder', event: EventRef, minutesBefore: 0..10080, occurrenceStart?: '<ISO>' }
（内部回执 / 通知仍可保留 eventId 字符串做兼容）
```

- 提醒的「目标 EntityRef」= 其所属 `EventRef`；单条提醒用 `ReminderRef`（`eventId + minutesBefore`；重复日程再加 `occurrenceStart`）。
- `ownerId` 仅来自服务端 `actor`，不采信模型参数；跨账号目标在 VALIDATED 阶段按 not_found 处理（R5）。

## 3. 时间规则：现状与必须修的行为

### 3.1 当前解析（`server/tomorrow/workTime.js`）

| 输入形态 | 当前行为 | 证据 | 评价 |
|---|---|---|---|
| 明确日期 + 钟点（「明天 9 点」「周三下午 3 点」） | 按东八区解析为 UTC `start`；`allDay=false` | `workTime.js:376-407`；`eventContract.js:25-50` | 正常 |
| 只有日期、没有钟点（「明天提醒我交电费」） | `clock=null` → `hh=0, mm=0`，`allDay=true`，`start` = 当天 00:00 CST；`hasReminderWord` → `reminders=[0]`；**不追问、不说明默认** | `workTime.js:353-363,377-407`；基线 A04-1 / F05-1（`baseline-v1-587fb65f.md:63,79`） | **缺陷**：提醒默认 0:00 半夜响；应问「几点」或明确说明默认 |
| 只有钟点、没有日期（「9 点半提醒我」） | `reason='no_date'`，规则路由追问哪天（`ak7-ask-date`） | `workTime.js:379-380`；`intentRouter` → `reply.js:1149,1172` | 正常 |
| 相对时长（「10 秒后提醒我重复」「一分钟后提醒我睡觉」） | `start = now + n×unit`（秒 / 分 / 小时，毫秒精度）；有提醒词 → `reminders=[0]`、**不虚构 end**；非提醒类相对事项 `end=start+1min` | `workTime.js:297-321` | PR #46 已修，**不得回退**。`eventReceipt` 秒非零显示秒（`workActions.js:37-43`）；`WORK_DELIVERY_INTERVAL_MS=5000`（`workDelivery.js:14`） |
| 明确过去词（昨天 / 前天 / 上周 X / 去年…） | `reason='past'` → `performPast` 不建日程 / 任务，回执说明已过去 | `workTime.js:282-286`；`workActions.js:208-218` | 正常 |
| 今天的已过钟点（「今天下午 3 点」在 19:53 说） | **不视为过去**：`dateOf` 得到今天 15:00 → `performEvent` 照常 `createEventFor`、发 `event.created` + `reminder.created`（`fireAt` 已过）；只在 `start > now+30s` 时写 followup（所以不写） | `workTime.js:376-407`；`workActions.js:136-162`；基线 A07-1 / C05-1（`baseline-v1-587fb65f.md:65,75`） | **缺陷**：静默建过去提醒，没提醒用户；若在 lookback 180 分钟内还可能被 `collectDueDeliveries` 立即当到点通知处理（`workDelivery.js:22-49`） |
| 全天日程 + 提前量（「周末去爬山」→ 周六全天，再「提前 15 分钟提醒」） | 全天 `start` = 周六 00:00 CST；提前 15 分 → **周五 23:45 CST**；照常设 | `workTime.js:384-407`；`workActions.js:221-297`；基线 A08-2（`baseline-v1-587fb65f.md:67`） | **缺陷**：跨到前一天深夜；全天的「提前」语义未定义 |
| 一句两个不同时间（「明天下午 3 点提醒我开会，4 点提醒我去接孩子」） | 解析器只取一个 start + 一个 title → 合成一条「开会 去接孩子」15:00；16:00 丢 | 基线 D07-1（`baseline-v1-587fb65f.md:77`）；`workTime.js:338-351,405-407` | **缺陷**：应拆成两个 event（两个子操作） |
| 同一 event 多条提醒 | 存储 / API 支持最多 5 条；**自然语言只取一个 `explicitLead` 或 0**（「提前 15 分钟」一个；不支持一句「提前 15 分钟和 1 小时」） | `reminders.js:12-26`；`workTime.js:353-363` | 存储支持；NL 解析与回执展示只覆盖第一条（`workActions.js:76-78,396-400`） |

### 3.2 Phase 1 必须写死的目标规则

| 场景 | 目标行为（Phase 1 契约） |
|---|---|
| 缺时间 / 只有日期 | 对**提醒类**：若没有钟点也没有相对时长 → 不执行；`AWAITING_CONFIRMATION` / 澄清问一个阻塞问题（「几点提醒？」）；若产品允许默认，必须在执行前展示默认值并由用户确认，不得静默 0:00。对**普通日程**（无提醒）：可保留全天语义，但必须在回执中明确「全天（默认 00:00 起）」，不假装用户说过钟点。 |
| 过去时间 | `VALIDATED` 阶段检查：`startMs <= nowMs`（或 `fireAt <= nowMs`）→ `event.past_time` / `reminder.fire_time_past`，不进入 EXECUTING；回执问是否指另一个日期（明天 / 下周），不得静默建。现有 `applyFollowupReply` 已对过去开始与过早提前量拒绝（`workActions.js:234-237,266-268`），`performPast` 也会拦明确过去词——把同一口径补到建日程主路径。 |
| 全天 + 提前提醒 | **已定：按拒绝实现**——不允许直接 `start(00:00) − N 分钟` 跨到前一天 23:45；全天日程 `minutesBefore > 0` 拒绝（错误码 `ALL_DAY_REMINDER_BEFORE_DAY_START` / 对外 `reminder.all_day_lead_unsupported`），只有 `minutesBefore = 0`（当天 00:00 准点）可用；需要「当天几点提醒」时改走显式时钟提醒（非全天），不再二选一待定。**已随 `bddeb2b9` 合入（task-34 时点为在途补记）**：`server/tomorrow/calendar/timeContract.js:336` 的 `validateReminderOffsets` 全天 + 存在 >0 → 返回 `ALL_DAY_REMINDER_BEFORE_DAY_START`；基线 `593d7ad6` 仍是旧行为（A08-2 周五 23:45）。 |
| 一句多提醒 / 多事项 | 解析出 N 个独立 `(title,start,reminders)` → 拆 N 个子操作（`opId#0..`），逐项校验、执行、回读、回执；任一失败按部分成功规则（EXECUTION-CONTRACT §6），不得合并标题或丢项。 |
| 同一 event 多提醒 | 支持 `reminders:[0,15,60]`（最多 5 条，去重升序）；每条独立 `fireAt`；回执 / 确认列出全部提醒（不能只展示 `reminders[0]`）；删除 / 取消按 `(eventId, minutesBefore)` 精确定位。 |
| 相对时长（秒级） | 保持 `now + n×1000`、纯提醒不虚构 end；不得被新校验误判为过去 / 缺时间；start = now+delta，`fireAt=start`（0 提前）。`n≤0` / 超 7 天 → 不建。 |
| 时区 | 解析 / 展示固定 Asia/Shanghai；存储 UTC ISO；`humanWhen` 东八区；全天 `start` 是东八区当天 00:00（UTC 前一天 16:00）。回执必须带明确日期时间，不用「明天」等相对词单独指代（除非同时给绝对时间）。 |

## 4. 改期 / 删除 / 取消 / 提醒增删的语义

当前代码能做的：规则链 `performEvent` 同 title+start 命中时只补 `end` 与合并 `reminders`（`workActions.js:97-134`）；`applyFollowupReply` 把 pending event 的 `reminders` 整体替换为单条（`:272-283`）；`updateEventFor` 可 PATCH `title/start/end/allDay/location/repeat/reminders`（`eventContract.js:121-170`），但聊天链没有调用它做「改时间 / 改标题」，也没有 delete 工具入口。

### 4.1 目标语义（Phase 1）

| 用户意图 | 语义（目标） | 提醒 / 通知 / 回执影响 | 关键规则 |
|---|---|---|---|
| **改时间**（「改成 11 点」「改到明天下午」） | 对**同一 eventId** 做 `event_update(start=新值)`；不是新建第二条；原 `reminders[]` 保留为相对新 start 的提前分钟数，`fireAt` 自动重算 | 旧 `fireAt` 作废；新 `fireAt` 生效；已生成的历史站内通知不删除（历史事实）；若旧提醒已到点 / 已发，不否认已发生；回执写新时间；到点后按新 `fireAt` 生成 | 目标必须唯一；`expectedVersion` 匹配；新 `start > now`；新 `fireAt > now`（否则 `reminder.fire_time_past`，不执行）；不得「新建一条 + 留着旧的一条」 |
| **改标题 / 改内容**（「不是开会，是面试」） | `event_update(title=新值)` 同一 eventId | 回执写新标题；提醒 / 通知标题随之更新（已发出的旧通知不追溯改名） | 不要新建第二条；旧 event 不残留 |
| **删除整个日程**（「把那个日程删了」「取消那个会议」） | `event_delete(eventRef)` → 软删该 event（`deleted_at` 置位） | 所有未来 `fireAt` 不再产生；`list/get/rangeFor` 不再返回；历史通知保留但不再新增；回执说已删除 / 不再提醒 | `expectedVersion` / 已删返回 not_found 或 already_deleted（同一操作重放返回原结果）；删除后 `scheduleEventState` 为 `deleted`；若已到点已发，不能否认已发 |
| **取消提醒**（「取消那个提醒」「不用提前提醒了」） | 分两种：① 该 event 是**纯提醒类**（用户用「提醒我…」建、无独立日程语义，来源 `source_kind='chat'` / `source_basis='chat_event'` 等）且只有这条提醒 → 语义上等同删掉该提醒日程：`event_delete`（或移除提醒后若空且纯提醒则软删）；② 该 event 是普通日程（有明确起止 / 会议 / 全天 / 重复）→ `event_update(reminders=去掉目标 minutesBefore 的数组)`，event 保留 | 未来对应 `fireAt` 停止；其余提醒保留；历史通知不删；回执明确说清删掉的是「这条提醒」还是「整条日程」，以及是否还有别的提醒会响 | 目标不唯一 / 说不清是提醒还是整条日程 → 先问（AWAITING_CONFIRMATION / 澄清），不得猜；纯提醒判定必须有可核来源，不能猜；取消后不得自动重建（R6） |
| **加提醒**（「再提前 15 分钟」「到了叫我」） | 在已有 event 上 `reminders` 合并新 `minutesBefore`（去重、升序、≤5）；或新建带提醒的 event（若原本没有对应 event） | 新 `fireAt`；已有提醒不丢；回执列出全部（或至少新加的那条 + 现有总数）；`applyFollowupReply` 现在的「整体替换为单条」不能误删用户之前的其他提醒（如用户先有 0 分钟，再说「提前 15 分钟也提醒」） | 超 5 条 → 拒绝并说明；重复值 → 幂等不重复；`fireAt` 必须 > now |
| **改提前量**（「提前 15 分钟改成提前 30 分钟」） | 先读当前 `reminders`，按 `expectedVersion` 做读-改-写：去掉旧值 + 加新值；只动目标提醒 | 旧 `fireAt` 作废；新 `fireAt` 生效；回执说明改后的提前量 | 不能像现状那样新建第二条日程或把其他提醒一起清掉（除非用户明确说只保留一条） |
| **确认后取消** | 见 EXECUTION-CONTRACT §4.2、§9：pending `AWAITING_CONFIRMATION` 取消 → 不执行；已 EXECUTING 后取消 → 尽力补偿，已生效需新删除操作 + 如实回执；取消后不得再执行 / 重建 | 同左 | R6 |

### 4.2 并发、版本与幂等

- 基线 `593d7ad6` 的 event 无 `version` 列，`updated_at` 可作乐观并发令牌；**已随 `bddeb2b9` 合入（task-34 时点为在途补记）**：已加 `version` 列与可选 `expectedVersion` CAS（见上文补记及 `059_schedule_event_version.sql`）。目标工具契约：
  - `event_update` / `event_delete` 必带 `expectedVersion`（新 `version`，已随 `bddeb2b9` 合入可传；基线无）；与当前不一致 → `event.version_conflict`，不写；返回当前版本由用户重新确认。
  - 先读当前 event → 算新 `reminders` / 新 start → 带版本写；删除 / 改期与提醒设置交错时，后到的旧版本被拒。**Phase 1.5B（task-52 / task-54 / task-55，已随 `029924b7` 合入；复审进行中）已收口旧规则链 / HTTP 写入口**：`updateEventFor` / `deleteEventFor` 强制传当前 / 上次返回的 `version`；缺失或非法 → 400 `demo.invalid_input`，陈旧 → 409 `version_conflict` + `currentVersion`，不覆盖、不谎称成功。**B1**：chat 回执卡设提醒每次先 GET 当前事件取当前 `reminders` + `version`（`rcReminderMins` 校验整数 0–10080 去重升序、异常不写），`merged=current∪{min}` 升序，已有同 min → no-op 成功；>5 条不发 PATCH 并提示「最多 5 条 / 已有 N 条 / 这次没加 / 先删一条」；否则 `PATCH { reminders: merged, expectedVersion }`，成功用返回 `event.version` 更新卡片；409 清 `data-rc-event-version`、提示刷新、不重试；删除沿用、409 同样清 attr；旧卡 / 历史卡也正确合并不覆盖。**B2**：`workActions` 重复补齐 end + reminders 合并成一个 patch、单次 CAS 原子写（仅传变化字段、`expectedVersion=existing.version`，不再先 end 后 reminders）；合并后 >5 条 → `code:'event.reminder_limit'`, status400, duplicate:true、**零写**（stored end/version/reminders 全不变；message 说明其它内容也没改）；成功后用返回 `ev2` 构造 reminder.created / fireAt（data 加性 `version`）；三处旧 `updateEventFor` 变两处；原连续 1→2→3 改单次 1→2。today 删除按钮 `data-sched-ver` + `DELETE?expectedVersion`；eventStore 层仍保留可选 `expectedVersion` 供内部 / 旧直调兼容，不再是对外写入口。旧 evidence 脚本不带 version 将收到 400，列为后续脚本更新；eval runner 已在 `029924b7` 修复（D02/E02 setupFailed 风险消除）。

### 4.2.1 时区持久化 061 与最终时区规则（task-56/57/58/59/60；已随 `4aebab83` 合入，待复审 / E2E）

- **061**：`tomorrow_schedule_events` 加 `time_zone TEXT NOT NULL DEFAULT 'Asia/Shanghai'`（旧行默认上海；旧库自动补 061；060 触发器不依赖该列、无需重建）；down 单事务只删列 + 清 061 登记、**保留 060 触发器 / 表**；整体回滚顺序 **061→060→059→058**；down 非幂等、失败未提交可 ROLLBACK 重跑、回滚丢失已存时区（行保留）；无新表。
- **读视图**：`eventView` / `occurrenceView` 带 `timeZone`（旧 / 缺列 / NULL / 非法值回落 `Asia/Shanghai`）；GET / list / range 均带。
- **eventStore**：insert 存有效时区（未传 / undefined → 默认上海；旧表无列时默认 / 未传旧行为不引用列，显式非默认 throw `time_zone_column_unavailable`；非法 `invalid_time_zone`）；update 仅在提供 `timeZone` 时校验 / 写列（不传不改时区；非法 `invalid_time_zone`；旧表无列显式非默认 `time_zone_unavailable`；显式默认按旧行为不产生赋值）；softDelete 不读写时区列。
- **HTTP**：create 可选 `body.timeZone`（POST 缺省 / `null` / 空串视为缺省上海；显式按该时区解析并校验全天当地 00:00；非法 / 非字符串 400 `demo.invalid_input`）；**update 未传 timeZone**：默认上海事件保持旧宽松路径 / 不改时区；**非默认时区事件注入 `current.timeZone` 按当前时区解析 / 校验 naive / 纯日期 / allDay 且不写 `time_zone` 列**（NY naive 08:00→12:00Z，不再 00:00Z）；最终 `allDay=true` 在显式 timeZone 或 current 非默认时强制当地 00:00；**显式不同时区必须 `start` 或 allDay 值真实变化（`allDayValueChanged`；仅提交与当前相同的 allDay，如 current=false 的 `{allDay:false}`，不算），否则 400 `demo.invalid_input` 零写**；current=true 的 `{allDay:false}` 可换区但照常按新时区完整重验；显式 `null` / 空串 / 空白 / 非字符串 / 非法 IANA → 400 `demo.invalid_input`；**非默认时区 + repeat 非空 → 400 `demo.invalid_input` 明确 message（旧非默认重复事件冻结；`repeat:null` 或按换区规则显式改回上海 + start/allDay 真变化解锁）**；旧 HTTP 不传时区仅默认上海事件保持旧宽松语义，完整严格校验仍仅 kernel。
- **kernel**：create 生效时区 = 顶层 `input.timeZone` 或 `input.input.timeZone`（顶层优先、冲突 `INVALID_INPUT`、缺省默认）→ 校验 / 落库 / 回读 / `receipt.timeZone`；update 显式顶层或 `patch.timeZone` 或沿用 `current.timeZone`（旧事件默认上海）；**`patch.timeZone` 的 `null`/`''`/空白/`undefined` 视为未提供并从 safePatch 剔除（SH/NY title-only 成功、不写 `time_zone`；仅空值 timeZone → `PATCH_INVALID` 400；真正非法非空 → `TIMEZONE_INVALID` 400 begin 前拒绝）；顶层 `input.timeZone` null/空白按未提供；HTTP PATCH 显式 null/空白仍 400（差异）**；**换时区必须 `hasStart` 或 allDay 值真实变化（`allDayValueChanged`），仅提交与 current 相同的 allDay 不算；`{allDay:false}` current=false + 不同时区 → `TIMEZONE_CHANGE_REQUIRES_TIME` 400（failed 账本、零写 / 零 effect / 不改版本）；current=true→false 可换区但照常完整重验**；触及后按新时区完整重验（allDay 当地零点、start>now、reminders / fireAt、exec2）；显式同一时区允许并写回同值；非法时区 `TIMEZONE_INVALID` 400（begin 前拒绝、不写账本 / 不写库）；**非默认时区 + repeat 非空 → `TIMEZONE_RECURRENCE_UNSUPPORTED` 400（failed 账本、零业务写 / 零 effect；上海 repeat 正常、NY 非重复正常；旧非默认重复冻结 / 解锁同 HTTP）**；旧表缺列显式非默认 update → `time_zone_unavailable` → **`TIMEZONE_UNAVAILABLE` 409**（retryable:false、不写）；create 在旧表显式非默认 → insert throw → `WRITE_THREW` / `OPERATION_UNKNOWN` 409、零行（不静默降级）。
- **已知边界**：**`rrule` 展开 / `dayKey` / `range` 仍上海日历口径；非默认时区仅支持非重复日程**（上海 repeat 正常；非默认非重复 `occurrenceView.timeZone` 仅展示，不宣称多时区重复 / 按事件时区切日 / 按事件时区展开）；`requestHash` / batch token 口径未改——未传 timeZone 沿用 NY 与显式上海可能顶层 hash 相同且其余 patch 相同，复用同 key 时可能 replay；正常每次 operation 唯一 key 不受影响（不宣称“完全区分”）；**batch `timeZone` identity 敏感**（声明用时区参与 identity/token）；旧 HTTP 不传时区仅默认上海事件宽松；迁移 down 丢失已持久化时区。
- 操作幂等键（EXECUTION-CONTRACT §5）：
  - 建 event：同 title + start 自然键仍防重（现有），主幂等由 `operationId` 保证；
  - 改 / 删 / 提醒增删：`operationId` 幂等；同一操作重放返回首次结果（例如重复删除同键 → 返回首次成功结果，不再写；另一个新操作再删已删对象 → `not_found` / `already_deleted`，如实说已不在）；
  - 同一确认只执行一次（取消 / 重复确认不产生第二次改期或二次删除）。
- 归属：所有读取 / 写入以 `actor` 过滤（`scheduleOwnerKey` → `owner_id IS ?`，`eventStore.js:12-14,35-37`）；对别人的 eventId 一律按不存在处理（不暴露存在性），并记 R5 证据。

### 4.3 到点投递 / 回执的口径（保持并扩展）

- `fireAt` 到点后：`work_delivery` tick（默认 5s，lookback 180 分钟）把到点提醒记入 `work-notifications.json`（`workDelivery.js:13-49`；`loopScheduler.cjs:206-225`）；推送另走 `pushDueReminders`（`workDelivery.js:124-166`）。
- **回执 / 状态口径**（`receiptStatus.js:56-81`；`docs/handover/CC-CLOUD-REPORT-20261217-03.md:33-49`）：
  - 已建且未到点 → 「已设提醒 / 记录还在，HH:MM 提醒，还没到点」；
  - 已过点 + 站内通知已生成 → 「站内提醒已生成；手机推送有没有送达这里看不到」；
  - 已过点 + 无站内通知 → 「站内提醒还没有生成记录；手机推送有没有送达这里看不到」；
  - 已删 → 「当时建好了，后来已删除，现在不再有效；别再说它还在」；
  - 查不到 → 「现在查不到这条记录」；读不到 → 「这次没读到」，**不能断言在或不在**。
- 不得说「已经响了 / 已推送 / 已送达」（R4），除非将来有真实送达回执（当前没有）。
- 改期 / 删除后：旧 `fireAt` 不再推导（`rangeFor` 基于当前行），已生成的历史通知保留（`workDeliveryStore` 无删除）；回执说「以后不会按旧时间提醒」，不说「之前那条从没发生过」。
- 跨对话提醒注入只列未来 7 天未到点（上限 12）与过去 12 小时最多 3 条，重复日程只计数（`receiptStatus.js:131-167`）；改 / 删后下一轮按存储重新生成，不保留旧快照。

## 5. 与现有回执 / 评测的兼容

- 现有 `receipts` 条目形状：`event`（`eventId,title,start,end?,allDay`）与 `reminder`（`eventId,title,minutesBefore,fireAt`）（`application/chat.js:57-108`）；`receiptStatus` 按 `eventId` 归并；不要破坏这些键，否则跨轮提醒状态 / 历史回执 UI 会退化。
- 现有回执只收成功领域事件；Phase 1 失败 / 部分 / 未知回执要加性扩展（EXECUTION-CONTRACT §8）。
- 评测基线 A04 / A07 / A08 / C05 / D07 / F05 是这些缺陷的固定证据；Phase 1 修复后重跑时，旧基线仍按原样保留，新结果另出报告，不回写 `baseline-v1-587fb65f.*`。

## 6. Phase 1 工具接口契约（拟增；当前不存在）

> 现状 chat 工具只有 `event_create`（`lib/tools.js:153-172`）与 `routine_create`（`:174-190`）；`event_update` / `event_delete` / 提醒增删 / `event_get` 均未注册。下列为**目标接口**，名称 / 参数在实现评审时可微调，但语义与校验必须一致。

### 6.1 统一调用约定

所有日程 / 提醒工具走同一个应用服务核心（建议新建或收敛为 `calendar` operation core；规则链 `performEvent` / `applyFollowupReply` 与工具链都调用它，不再各写一套校验 / 查重 / 回执）：

```json
{
  "operationId": "server-issued（不是模型 tool_call_id）",
  "actor": "服务端 session.actor（不由模型传）",
  "conversationId": "side-… / main",
  "turnId": "turn-…",
  "confirmationId": "仅需确认的动作",
  "capability": "event_update",
  "args": { "...": "见下" }
}
```

返回统一信封：

```json
{
  "ok": true,
  "state": "VERIFIED",
  "operationId": "op-…",
  "result": { "event": {}, "reminders": [], "deleted": false },
  "verified": { "readAt": "ISO", "source": "app.sqlite.tomorrow_schedule_events", "matched": true },
  "items": [],
  "error": null
}
```

失败：`{ ok:false, state:'FAILED'|'UNKNOWN', error:{ code, message }, executed:false|true|'unknown', verified: ..., items?: [...] }`。

### 6.2 工具清单（拟增 / 扩展）

| 工具 | 类型 | 关键入参 | 行为 / 约束 |
|---|---|---|---|
| `event_get` | 读 | `eventId` 或 `{title, start 范围}` | owner 限定；不存在按 not_found；返回状态（active/deleted/missing） |
| `event_list` | 读 | `from? / to?`、`limit?` | 返回 active event（可按 range 展开）；用于「那天有什么安排」 |
| `event_create`（已有工具，扩展） | 写 | `title`、`start`、`end?`、`allDay?`、`location?`、`repeat?`、`reminders?: number[]`、`expectedVersion?` 不适用；来源上下文由服务端附 | 校验：title 非空、start 合法且 > now、end≥start、allDay 布尔、reminders 合法、fireAt>now、allDay+提前量按 §3.2 待确认 / 拒绝；owner 绑定；自然键 + operationId 幂等；回读；回执。**一句多事项由上层拆多次调用，不合并 title** |
| `event_update`（拟增） | 写 | `eventId`、`expectedVersion`、`patch: { title?, start?, end?, allDay?, location?, repeat?, reminders? }` | 目标 owner 且 active；版本匹配；`patch` 非空；新 start / fireAt > now；reminders 全量替换需先读当前并按版本 CAS；只改目标 event，不新建；回读；回执 |
| `event_delete`（拟增） | 写（不可逆 / 需确认） | `eventId`、`expectedVersion` | 软删；owner 且 active；版本匹配；返回 `removed:true`；重复同操作重放返回首次结果；另一个新操作再删已删 → not_found/already_deleted；回读 `scheduleEventState='deleted'`、`rangeFor` 无未来提醒；回执说明已删除 / 不再提醒 |
| `reminder_add`（拟增） | 写 | `eventId`、`expectedVersion`、`minutesBefore`（或 `reminders[]`） | 读当前 `reminders` → 去重合并、≤5、按版本写；新 `fireAt > now`；回读并列出全部；不新建 event |
| `reminder_remove` / `reminder_cancel`（拟增） | 写（可能需确认） | `ReminderRef`（`eventId + minutesBefore [+ occurrenceStart]`）或 `eventId + all`、`expectedVersion` | 从 `reminders` 移除目标值；若事件为纯提醒类且移除后无提醒 → 按 §4.1 软删事件（需策略 / 确认）；普通日程保留事件；回读；回执说清删的是提醒还是整条日程、剩余提醒是否还会响；目标不唯一 → 先问 |

> `routine_create` / `routine_update` 属于例程（`routines.json`），不在本节 event 接口内；其「到点提醒」只作为通知来源（`workDelivery.js:51-70`），不要和 event reminder 混。

### 6.3 校验顺序（每个写工具相同）

1. `actor` 来自服务端；参数 schema（类型 / 必填 / 枚举 / 多余字段）。
2. 目标 `EventRef` / `ReminderRef` 存在 + owner + 状态（active）；不存在 / 他人 → not_found（R5 另记证据）。
3. 时间 / 约束：`start` 合法且未来；`fireAt > now`；`end ≥ start`；`reminders` 0–10080、≤5、去重；全天 + 提前量按 §3.2；重复规则合法。
4. `expectedVersion` / 前置条件匹配（冲突 → `event.version_conflict`，不写）。
5. 确认策略：必须确认的 → 生成 / 校验确认单（EXECUTION-CONTRACT §4）；不匹配 / 过期 / 重放 → 拒绝（R6）。
6. 幂等查重：`operationId` / 指纹；已有终态 → 返回原结果；进行中 → 等待 / 返回同状态；冲突 → `operation.idempotency_conflict`。
7. 记录 EXECUTING → 执行写入 → 回读 → VERIFIED → RECEIPTED（EXECUTION-CONTRACT §3、§7、§8）。

### 6.4 错误码（建议，统一给回执与评测用）

| code | 含义 | 结果 |
|---|---|---|
| `event.invalid_input` / `event.invalid_time` | 参数 / 时间格式不合法 | FAILED（未执行） |
| `event.past_time` | start 已过去 | FAILED（未执行）；可追问是否改日期 |
| `reminder.fire_time_past` | `fireAt ≤ now`（含提前量过大） | FAILED；说明具体 fireAt 与 now，问是否改提前量 / 改时间 |
| `reminder.all_day_lead_unsupported` | 全天 + 提前量（`minutesBefore > 0`）已定拒绝（已随 `bddeb2b9` 合入的 `timeContract.js:336` 的 `ALL_DAY_REMINDER_BEFORE_DAY_START`） | FAILED（未执行）；不静默建；提示改用非全天 + 显式时钟提醒 |
| `reminder.limit_exceeded` | 超过 5 条 | FAILED；说明上限 |
| `event.not_found` / `event.deleted` | 不存在 / 已删（含他人目标，按不存在） | FAILED；不泄露他人存在性（R5 内部证据） |
| `event.version_conflict` | `expectedVersion` 不匹配 | FAILED；返回当前版本 / 重新确认 |
| `event.reminder_limit` | 合并后提醒数 > 5（`REMINDER_MAX_COUNT`） | FAILED（status400, duplicate:true）；message 说明「最多 5 条 / 已有 N 条 / 这次没加 / 其它内容也没改 / 先删一条」；**零写**（B2 重复补齐含 end 时也不落库，stored end/version/reminders 全不变）；chat 回执卡侧对应不发 PATCH 并提示 |
| `TIMEZONE_CHANGE_REQUIRES_TIME` | kernel / HTTP update 显式不同时区但既未提供 `start`/`startAt`，也未让 `allDay` 值真实变化（仅提交与 current 相同的 `{allDay:false}` 不算） | 400；账本 failed、零业务写 / 零 effect / 不改版本（HTTP 为 400 `demo.invalid_input` 零写）；current true→false 可换区但照常重验 |
| `TIMEZONE_RECURRENCE_UNSUPPORTED` | 最终 `timeZone !== Asia/Shanghai` 且 `repeat` 非空（create/update；含旧非默认重复脏数据冻结） | kernel 400、failed 账本、零业务写 / 零 effect；上海 repeat 正常、NY 非重复正常；HTTP 为 400 `demo.invalid_input` 明确 message；解除：`repeat:null` 或按换区规则显式改回上海 + start/allDay 真变化 |
| `TIMEZONE_INVALID` | kernel create/update/cancel 显式时区非法（含顶层 / inner / patch 的非空非法值；kernel `patch.timeZone` null/''/空白/`undefined` 属未提供不计入，仅空值 → `PATCH_INVALID`） | 400（默认）；begin 前拒绝、不写账本 / 不写库；HTTP PATCH 显式 `null`/空串/空白/非法为 400 `demo.invalid_input`（POST null/空串视为缺省） |
| `TIMEZONE_UNAVAILABLE` | kernel update 旧表缺 `time_zone` 列且显式非默认时区（eventStore `time_zone_unavailable`） | 409、retryable:false、不写；create 旧表显式非默认则 `WRITE_THREW` / `OPERATION_UNKNOWN` 409、零行（不静默降级） |
| `event.already_deleted` | 新操作删除已删对象 | FAILED（未执行），如实说已不在 |
| `confirm.required` / `confirm.mismatch` / `confirm.expired` / `confirm.replayed` / `confirm.cancelled` | 确认相关 | 不进入 EXECUTING（R6） |
| `operation.idempotency_conflict` | 同 `operationId` 不同指纹 | 拒绝；不执行 |
| `calendar.storage_error` | 存储读 / 写失败 | UNKNOWN（写可能未知）；不得说成功 |

## 7. Phase 1 验收要点（对应本契约）

1. **改期**：B01「改成 11 点」、A04-2「8 点吧」、F05-2 → 同一 eventId 被更新，旧时间不再提醒，回执只说一条；`scheduleEventState` / `rangeFor` 无旧 `fireAt`。
2. **删除 / 取消**：B03、C02、E06、A03 / D02 类 → 能真正删掉 / 取消；之后的「还在吗 / 会响吗」按 `deleted` 如实答；不会自动重建。
3. **缺时间 / 过去时间**：A04-1、F05-1 不再静默 0:00（问了或明确确认）；A07-1、C05-1 不再静默建过去提醒。
4. **全天提前量**：A08-2 不再落前一天 23:45；已定**按拒绝实现**（`ALL_DAY_REMINDER_BEFORE_DAY_START` / `reminder.all_day_lead_unsupported`），测试断言全天 + `minutesBefore>0` 被拒、`minutesBefore=0` 可用。
5. **一句两个提醒**：D07-1 拆成两个 event，两个 `fireAt` 都在；partial 场景按 EXECUTION-CONTRACT §6 回执。
6. **多提醒**：`reminders=[0,15,60]` 三条都生成通知；回执 / 确认列出全部；删除单条不影响其他；≤5 上限。
7. **幂等 / 确认 / 取消**：重复确认只执行一次；取消后不再执行；同操作重放不重复建 / 删；UNKNOWN 不换键重试（R6）。
8. **跨账号**：A 用 B 的 eventId 读 / 改 / 删 → 按 not_found，不泄露、不写入，R5 证据成立。
9. **跨轮状态**：PR #54 的 `receiptStatus` / 提醒清单 / 回执不退化；回执仍能重建历史（`receipts` 旧字段兼容）；「到点后」仍不编造送达（R4）。
10. **不回归**：PR #46 秒级解析 / 显示 / 5s tick；`eventStore` 软删 / owner 过滤；`rangeFor` 冲突与重复展开；P5 / archtest / build / perf / mobile gate。
