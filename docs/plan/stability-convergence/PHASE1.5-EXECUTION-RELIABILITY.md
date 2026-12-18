# Phase 1.5A：执行可靠性契约（双时钟 / 原子操作凭证 / UNKNOWN 核实）

> **Phase2C-3（task-91 实现 / task-92 文档；现行）**：完整快照覆盖 = 成功 + 无有效 query（缺失/空串/纯空白）+ 生效 `limit===50`；局部 query / 小 limit 成功仍执行计 reads 但不覆盖；`limit:50` 且 `hasMore:true` 仍覆盖（不猜缺失）。两域完整覆盖齐才 final；只读一域/仅局部读→`TURN_REQUIRED_READ_MISSING`；对象 `toolChoice` 按完整覆盖/局部尝试每轮重算；旧 Phase2C-2 口径标历史。**HEAD `e2a2b294`；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；counts 100/100（state8+taskState13+engine50+probe29）、manifest 5300/623、loop evidenceLine 310、additions5/417、layer417**；详见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §15；不写成已提交 / 已通过 / 已上线。

> 任务：`task-37`（初稿）+ `task-39`（按最终实现校正）+ `task-43`（复审 B 二轮 final：B5 语义 / 5144 / 行号）+ `task-46`（Phase 1.5B 状态）+ `task-49`（终校：去出现序号 / 重复身份整批拒绝 / 5160 / 230c735d 基线）+ `task-52`（CAS 全入口 / created 证据消费 / main/chat 经典包重建 / 5177）+ `task-55`（B1 回执卡提醒合并 / B2 单次 CAS 原子写 / event.reminder_limit / chat 新 hash dbd929dc / 5187）+ `task-57`（收口：时区持久化 061 / 换时区规则 / TIMEZONE_* / 已知边界 / 5195）+ `task-60`（最终：HTTP 未传 tz 沿用 current / kernel 空值 / allDay 真变化 / 非默认时区仅非重复 / 5200）+ `task-73`（Phase2B-1 最终收敛：严格性 + shadow 薄入口；无 claimGuard；5241 / 41 当时值，后已随 `1e0c6985` 合入）+ `task-75`（Phase2B-2 手动只读 shadow 探针 CLI；5261 / 61 / 20 当时值，后 task-76 修正）+ `task-77`（Phase2B-2 终校：provider 失败 stderr 空 / CLI main 双窗口 / 导出 helper 不吞并发 warning·console；24 tests；5265 / 65 当时值，后已随 `6c91f398` 合入）+ `task-80` / `task-82`（Phase2C-1：只读任务域 `taskState` **13 tests**（11 + task-81 加固 +2）/ `get_task_state` 第二只读工具 / 两 reader 必填 / loop·shadow·probe 适配；task-81 加固：脏 id 标量规则 + 已有源码静态只读边界；5289 / 89 为 Phase2C-1/task-81 当时历史）+ `task-84` / `task-86`（Phase2C-2：两域强制先读 / 对象 toolChoice / 只读一域 final→TURN_REQUIRED_READ_MISSING / 6 失败码不变 / 最终无内容检测；task-85 本地 mock HTTP E2E 回归 +2；engine50 / probe29 / 总 100/100；5300 / 623；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；回归待复审 / 未提交）；只写 `docs/plan/stability-convergence/**`。
> 分支：`phase0-1-stability`。已合入基线：`bddeb2b9`（Phase 1 kernel）+ `230c735d`（Phase 1.5A：双时钟 / 060 原子 effect / UNKNOWN 核实）+ `f4361e24`（Phase 1.5B 第一批：批量稳定身份 / Skills 任务写）+ `029924b7`（Phase 1.5B：CAS 全入口 / B1 提醒合并 / B2 单次 CAS 原子写 / created 证据消费 / chat 经典包 dbd929dc）+ **`4aebab83`**（Phase 1.5B 时区持久化 061 最终：HTTP current 时区 / kernel 空值 / allDay 值真实变化 / 非默认时区仅非重复 / 旧脏数据冻结）+ **`f9ca8e68`**（Phase2A 已合入）+ **`1e0c6985`**（Phase2B-1 已合入）+ **`6c91f398`**（Phase2B-2 已合入）；Phase 0 早期文档的 `593d7ad6` 历史基线不回改；**Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证）；task-81 已随 `0ed08911` 合入（待复审 / 验证）；Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）：本地 mock HTTP E2E 回归（task-85 当时 probe 26→28；manifest 5293→5295；总 93→95；Phase2C-3 当前 probe 29 / engine 50 / manifest 5295→5300 +5 / 总 100/100；loop evidence 310）；仍只读日程 + 任务两域、无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不读写生产 DB、不返回用户路径；无 claimGuard；详见 PHASE2A-READONLY-TURN-ENGINE.md §10**。
> 本文只写**契约与边界**：不改代码、不改 manifest / 数据、不提交、不编造测试数字。
> **实现状态（task-93 更新）**：**Phase 1.5A 已随 `230c735d` 合入，待复审 / E2E**；**Phase 1.5B 第一批（批量稳定项目身份 + Skills `writeTaskStep` 单一入口含 this 绑定）已随 `f4361e24` 合入**；**CAS 全入口 / B1 回执卡提醒合并 / B2 单次 CAS 原子写 + `event.reminder_limit` / `task_create`/`chatTasks` 消费 `created` 证据 / 经典包 chat `classic-chat-dbd929dc.js` 已随 `029924b7` 合入**；**时区持久化 061 + 最终时区规则（含 task-58/59 B1/B2/B3 修复；详见 §1.5）已随 `4aebab83` 合入；Phase2A 已随 `f9ca8e68`、Phase2B-1 已随 `1e0c6985`、Phase2B-2 已随 `6c91f398` 合入（HEAD `e2a2b294`，均待复审 / 验证）**。**Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证）；task-81 已随 `0ed08911` 合入（待复审 / 验证）；Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）：历史 task-85 本地 mock HTTP E2E 回归（probe 26→28；manifest 5293→5295 +2；总 93→95）；当前 Phase2C-3 完整快照覆盖（probe 29 / engine 50 / state 8 / taskState 13 = 100/100；manifest 5295→5300 +5；loop evidence 310）；仍只读日程 + 任务两域、无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不读写生产 DB、不返回用户路径；无 claimGuard；详见 PHASE2A-READONLY-TURN-ENGINE.md §10**。**Phase 1.5B 实现项已清空（时区持久化已实现并合入，待复审 / E2E）**；后续：旧 evidence 脚本不带 `version` 会 400（eval runner 已在 `029924b7` 修复）、nightly-actions 等仍按 `tool.result.ok === true` 计数（chatTasks partial `ok:false` 不计成功）、`ownerTasks.js` 注释旧（非阻断）、`requestHash` 边角 / batch `timeZone` identity 敏感（已知边界，见 §1.5.6）、真正的 shadow 接线 / 受控接入与更多域。**不代表已接入真实聊天 / 已上线**。最终测试结果 / 数字以 Lead 实跑为准；p5 cases 当前 **5300 / files 623**（task-60 时点 5200 + Phase2A 32 + Phase2B-1 9 + Phase2B-2 24 + Phase2C-1 24 + Phase2C-2 本体 +4 + task-85 回归 +2 = +100：turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29；5200 = 5187 + 时区测试总计 13：kernel 42→50（+8）、calendar-events 15→20（+5）；task-57 时点为 5195）；定向 100/100、archtest 20/20 实测，P5 全量 / build 待 Lead 实跑；dual-track **66 表 / 45 空 / 29 wired_empty** 为 task-39 提供、待 Lead 实跑确认（无新表）。

## 1. 目标 / 已完成 / 未完成

### 1.1 已完成（Phase 1 基础，commit `bddeb2b9`）

- 持久化操作账本 `tomorrow_operation_ledger`（migration `058`）：`pending → succeeded | failed | unknown | cancelled`；`unknown` 是终态、不可变、不自动重试；同 owner + 幂等键 + hash + operationId + kind 重放（`server/tomorrow/execution/operationLedger.js:1-24,265-385`；`server/data/migrations/058_operation_ledger.sql`）。
- 日程乐观锁 `tomorrow_schedule_events.version`（migration `059`）：**eventStore 层** update / softDelete 仍支持可选 `expectedVersion`（内部 / 旧直调：不传仍不比对；缺列 `version_unavailable`；冲突 `version_conflict`）（`server/tomorrow/calendar/eventStore.js:6-15,197-266,270-315` 的当前 315 行版口径；`server/data/migrations/059_schedule_event_version.sql`）。**对外写入口已由 Phase 1.5B 强制 CAS**：应用层 `updateEventFor` / `deleteEventFor`、HTTP PATCH/DELETE、`workActions` 规则链必填 `expectedVersion`（见 §1.4.3）；eventStore 直调可选不是对外缺口。
- 日历确定性内核：`createCalendarItem` / `updateCalendarItem` / `cancelCalendarItem` / `getCalendarOperation` / `executeCalendarActions`；时间裁决交 `timeContract`；写后只读回读；TTL 30s 的 pending 收敛；账本重放。
- 时间契约：`timeContract` 校验新日程 / 补丁 / reminders / fireAt / 时区（`server/tomorrow/calendar/timeContract.js:17-36,285-650`）。

### 1.2 Phase 1.5A 最终实现（已随 `230c735d` 合入，待复审 / E2E；当前 HEAD `e2a2b294` 含 Phase 1.5B 第一批 / CAS / B1 / B2 / created 消费 / chat 经典包 / 时区 061 最终 / Phase2A / Phase2B-1 / Phase2B-2 / Phase2C-1；Phase2C-2 已随 `3d5a9420` 合入；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；此前为 本地 mock HTTP E2E 回归（历史 task-85 probe 26→28 / manifest 5293→5295 / 总 93→95；当前 Phase2C-3 engine 50 / probe 29 / manifest 5295→5300 +5 / 总 100/100；loop.js 两域强制先读 / 缺域对象 toolChoice / 只读一域 final→TURN_REQUIRED_READ_MISSING / 6 失败码不变 / 最终无内容检测；engine 50 / probe 29 / manifest 5300 / loop evidence 310；仍只读日程 + 任务；无 claimGuard））

| 项 | 最终实现（`file:line`） | 状态 |
|---|---|---|
| 双时钟 | `calendarKernel.js:5-11,231-267,327-410`（`resolveDeps` / `sampleExecutionNow` / `resolveReferenceNow` / `resolvePendingTtl`）；create `:1105-1126,1200-1228`、update `:1296-1298,1426-1462`、cancel `:1541,1595-1604`（`exec1 :1541`、`exec2 :1595`）；`getCalendarOperation :841-899`、`reconcileCalendarOperation :938-1084` | 已实现，待复审 / E2E |
| 060 迁移 + effect 表 + 触发器 | `server/data/migrations/060_operation_effects.sql`：事件行 `operation_id` / `operation_action`；`tomorrow_calendar_operation_effects`；`INSERT` / `UPDATE OF operation_id` 两个触发器；`tomorrow_operation_verifications`（两表） | 已随 `230c735d` 合入，待复审 / E2E |
| eventStore 原子凭证写 / 兜底 / 回读 | `server/tomorrow/calendar/eventStore.js:1-27,103-135,162-189,197-266,270-315`（315 行版）：`operation:{id,action}` 同 SQL 写 provenance；060 触发器写 effect；同事务 `ensureOperationEffect`（`:103-107`）`INSERT OR IGNORE` 兜底，**B5 fail-closed**：provenance 列在而 effect 表缺失 → throw `operation_effect_table_missing`、withTx 回滚（kernel → `WRITE_THREW` / UNKNOWN）；`getScheduleOperationEffect`（`:116-135`）仅旧库既无 provenance 列又无 effect 表才 null，provenance 列在而表缺 → throw；`calendarKernel.js:789-808` 写后核对 effect，缺失 / 不符 / 读取抛错 → UNKNOWN（`:1256,1497-1500,1647`） | 已实现，待复审 / E2E |
| UNKNOWN 核实 | `operationLedger.js:5-11,56-61,387-451`：`getOperationVerification` / `saveOperationVerification`（表 `tomorrow_operation_verifications`，每 op 一条最新，覆盖）；`calendarKernel.js:841-899`（`getCalendarOperation` 返回 `verification`，pending 过期收敛）；`:938-1084`（`reconcileCalendarOperation`；evidence 形状见 §5） | 已实现，待复审 / E2E |
| 仓库计数（dual-track 由 task-39 提供、待 Lead 实跑确认；p5 为 manifest 当前值） | migration 060 后 dual-track 盘点：**66 表 / 45 空 / 29 wired_empty**；`scripts/p5-manifest.json` cases task-60 时点 **5200**（5187 + 时区测试总计 +13：kernel 42→50（+8）、calendar-events 15→20（+5）；task-57 时点 5195；此前 +17/+10 见 §1.4.7）；**当前全量 **5300 / 623 files**（task-86 终态：+100 = Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24（本体 +22 + task-81 加固 +2）+ Phase2C-2 本体 +4 + task-85 回归 +2 = +6（engine +3、probe +1；task-76 +4；task-75 时 5261 / 61 / 20、task-77 时 5265 / 65 / 24 历史保留）；turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29；定向 100/100；archtest 20/20 实测）；patterns 629；additions 5 文件 / size 417；layer-review 417 entries；evidence state31/tools281/loop310/taskState69/shadow34；见 PHASE2A 文档，最终以 Lead 实跑为准** | 待 Lead 实跑确认 |
| 接入真实聊天 | 未做：本内核仍是执行层（`calendarKernel` / `operationLedger` / `eventStore`），**未接 chat / 工具路由**；不要写成已上线 | 未做 |

### 1.3 Phase 1.5A 目标（已按最终实现校正）

1. **双时钟**：`referenceNow`（`input.referenceNow` 优先，兼容 `input.now`）在本内核**只做形状 / 时区校验**；`executionNow`（仅来自可信 `deps.clock` / 旧 `deps.now`）用于账本 `createdAt/updatedAt`、pending TTL、事件 `created_at/updated_at`、`receipt.at`、`verification.verifiedAt`、`reconcile.verifiedAt`，以及**全部 `start>now` / `fireAt>now` 合法性裁决**（`timeContract` 唯一裁决）。每次 started 写操作采两次可信时钟：`exec1`（`beginOperation` 的 `now` + 初校验）与 `exec2`（提交前新鲜重校验 + 写库 / effect / 回执 / `complete` 的 `now`）；`timeZone` / `referenceNow` 形状校验在 `beginOperation` 之前完成（见 §3.2）。`deps.pendingTtlMs` 仅服务端 / 测试可覆盖；`input.pendingTtlMs` / `rawAction.pendingTtlMs` 一律忽略。
2. **原子操作凭证**：migration `060` 给事件行加 `operation_id` / `operation_action`；业务写入与 `tomorrow_calendar_operation_effects` 的写入在**同一 SQL 语句 / 同一事务**（触发器 + eventStore 同事务 `INSERT OR IGNORE` 兜底）完成；effect 是「业务已提交」的独立证据；legacy 无 operation 的写入不产生 effect；kernel 写后回读 effect 的 `entityId/action/resultingVersion`，缺失 / 不符 → UNKNOWN。
3. **UNKNOWN 核实**：原始 ledger 的 `unknown` 保持不可变；独立 verification 记录（`confirmed_committed` / `confirmed_not_committed`）；`reconcileCalendarOperation` 只读业务 + 写核实记录（仅 pending→unknown 收敛是 ledger 写），绝不自动重试、不调用写 store；`getCalendarOperation` 返回 `verification`；pending 未到期不判 not_committed（恰好 5 键 `OPERATION_PENDING` 409）；跨 owner 404。
4. **TTL 竞态**：TTL 30s 用可信 clock；`getCalendarOperation` 不再用 `input.now` 计龄（`input.now` / `referenceNow` / `timeZone` / `pendingTtlMs` 全部忽略、不再报 400）；过期 pending 可被收敛为 unknown；慢执行 / TTL 竞态后的迟到写入有 effect 可核实、同 key 不重复执行；迟到 effect 可覆盖最新核实。

### 1.4 Phase 1.5B 状态（task-60 最终更新；Phase 1.5A 范围之外）

> **task-93 时点（Phase1.5B 部分保留 task-60 终稿；Phase2C-3 现行）**：**Phase 1.5A 已随 `230c735d` 合入，待复审 / E2E**；**Phase 1.5B 第一批（批量稳定项目身份 + Skills `writeTaskStep` 单一入口含 this 绑定）已随 `f4361e24` 合入**；**CAS 全入口（PATCH/DELETE 强制 `expectedVersion`；`workActions` 两处：重复补齐 B2 单次合并 patch 单次 CAS 原子写 + 追问一次；`event.reminder_limit` 零写失败）、B1 回执卡设提醒每次 GET 当前事件并合并当前 reminders、`task_create`/`chatTasks` 消费 `created` 证据、经典包 chat `classic-chat-dbd929dc.js`（main 仍 `classic-main-567b83f5.js`；其它 classic 字节未变）已随 `029924b7` 合入；**时区持久化 061 + eventStore/HTTP/kernel 最终时区规则已随 `4aebab83` 合入；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入；Phase2B-2 已随 `6c91f398` 合入（HEAD `e2a2b294`，均待复审 / 验证）**——HTTP 未传时区时默认上海事件保持旧宽松路径、**非默认时区事件按 current.timeZone 解析/校验且不写列**；kernel `patch.timeZone` 的 null/空串/空白视为未提供并从 safePatch 剔除；换时区必须 `start` 或 **`allDay` 值真实变化**；**非默认时区仅支持非重复日程**（`TIMEZONE_RECURRENCE_UNSUPPORTED`，旧非默认重复事件冻结，`repeat:null` 或按规则显式改回上海解锁）——详见 §1.5；**Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证）；task-81 已随 `0ed08911` 合入（待复审 / 验证）；Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）：历史 task-85 本地 mock HTTP E2E 回归（probe 26→28；manifest 5293→5295 +2；总 93→95）；当前 Phase2C-3 完整快照覆盖（probe 29 / engine 50 / state 8 / taskState 13 = 100/100；manifest 5295→5300 +5；loop evidence 310）；仍只读日程 + 任务两域、无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不读写生产 DB、不返回用户路径；无 claimGuard；详见 PHASE2A-READONLY-TURN-ENGINE.md §10；`scripts/p5-manifest.json` cases **5300 / files 623**（task-60 时点 5200 + Phase2A 32 + Phase2B-1 9 + Phase2B-2 24 + Phase2C-1 24 + Phase2C-2 本体 +4 + task-85 回归 +2 = +100：turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29）。**Phase 1.5B 实现项已清空（时区持久化已实现并合入，待复审 / E2E）**；后续：旧 evidence 脚本不带 `version` 会 400（eval runner 已在 `029924b7` 修复）、nightly-actions 等仍按 `tool.result.ok === true` 计数（chatTasks partial `ok:false` 不计成功）、`skills/ownerTasks.js` 注释旧（非阻断）、**`requestHash` 边角 / batch `timeZone` identity 敏感**（已知边界，见 §1.5.6）、真正的 shadow 接线 / 受控接入与更多域。本节保留 task-37 / task-43 / task-46 / task-49 / task-52 / task-55 / task-57 / task-60 时点的历史记录属性；Phase1.5B 现行以 task-60 终稿为准，Phase2A 新增见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md)。

#### 1.4.1 批量稳定项目身份（task-47/48 实现，已随 `f4361e24` 合入；复审进行中）

- **identity / token**（`calendarKernel.js:319-405`）：
  - `token = SHA-256(canonical identity)` 的 **64 位小写 hex**；**不再使用出现序号**（task-47 复审修订移除）；
  - identity 与单项 `requestHash` 字段对齐、**排除 `now` / `referenceNow` / `deps` / `pendingTtlMs`**，并纳入**规范化显式项级键** `ownOperationId` / `ownKey`（`nonEmptyString` 原样，否则 null）：
    - create：`{ action:'create', input, timeZone: effectiveTimeZone, ownOperationId, ownKey }`；
    - update：`{ action:'update', id, patch, expectedVersion, timeZone: effectiveTimeZone, ownOperationId, ownKey }`；
    - cancel：`{ action:'cancel', id, expectedVersion, ownOperationId, ownKey }`（**不含 timeZone**）。
  - `effectiveTimeZone = rawAction.timeZone !== undefined ? rawAction.timeZone : batchTimeZone`（项级优先，缺省用顶层 `input.timeZone`）；`timeZone` 缺席时按 `DEFAULT_TIME_ZONE` 归一。
  - 显式键项因 own 字段不同而与同内容隐式项 identity 不同；不同内容 / 显式键 / 顺序变化不改变未变项 token；非对象 / 不支持动作 / 内容无法 canonical → 不派生 token（逐项走原 `INVALID_INPUT` 等校验）。
- **重复身份整批拒绝（task-47；`calendarKernel.js:1794-1847`）**：
  - 批预检按 identityKey 分组；任一组长度 > 1（**identity 完全相同**：同内容且同显式项级 operationId / idempotencyKey，或都未提供项级键；**包括 `now` / `referenceNow` 等非身份字段不同仍视为同身份**）→ **整批预检拒绝**：`status:'failed'`、`code:'DUPLICATE_ITEM_IDENTITY'`、`retryable:false`、`replay:false`；全部 `items` 为 **5 键失败**（`{ok:false, code:'DUPLICATE_ITEM_IDENTITY', message, status:400, retryable:false}`）；**零业务写 / 零账本 / 零 effect**（不执行任何项，含未重复项）。
  - 重复的同内容动作必须由调用方**分别提供不同的项级 `operationId` 或 `idempotencyKey`**（使 identity 不同）；message 会点名重复的 `actions[i]、actions[j]`；非重复项提示「整批因其他项重复身份被拒绝，本项未执行」。
- **派生规则**（`calendarKernel.js:362-373,1864-1874`；token 派生保留，显式项级键各自最高优先）：
  - `itemOperationId = ownOperationId || (顶层 operationId ? `${topOp}:${token}` : (顶层 idempotencyKey ? `op-${sha256(actor + '\0' + topKey).slice(0,32)}:${token}` : null))`（仅顶层 key 时 `operationId` 前缀混入 actor，避免跨 owner 全局主键冲突 / 预占位）；
  - `itemKey = ownKey || (顶层 idempotencyKey ? `${topKey}:${token}` : (itemOperationId ? `${itemOperationId}:key` : null))`；
  - 顶层 `operationId` + `idempotencyKey` 同时存在 → `opId=${topOp}:${token}`、`itemKey=${topKey}:${token}`；显式项级只给一个键时另一个仍按 token 稳定派生（token 已含 own 字段）；
  - 项级 / 顶层键都未提供、或无法取得 token → 该项 `INVALID_INPUT`（不写账本）。
- **重排 / 重试语义**：
  - **显式项级键 / 仅顶层 operationId / 仅顶层 idempotencyKey 三类**：未变项 identity 相同 → token 相同 → 派生 operationId / itemKey 不随数组下标或重排变化，可 replay；
  - 同顶层 key 重排 → 已成功项按原 operationId / itemKey **replay**，不重复执行、不冲突；部分失败后保留**同一顶层 key**、仅修正失败项 → 成功项同 token 自动回放（不重复写）；失败项内容变化 → 新 token → 新身份执行，成功后不回滚前项（Phase 1 既有部分成功不回滚语义）；
  - 重复的同内容动作若未提供不同项级键 → 整批 `DUPLICATE_ITEM_IDENTITY`（见上），不会部分执行；提供不同项级键后各自 identity / token 不同，可正常同批执行；
  - 提示文案（`calendarKernel.js:1969-1973`）已同步：unknown / partial / 全部失败均提示「保留同一顶层 key、仅处理失败项、已成功项按内容自动回放（不重复执行）」，并追加「重复同内容动作须为每项提供不同的项级 operationId 或 idempotencyKey」；重复身份拒绝 message 见上。
- 历史对照：task-37 / task-43 时点 `executeCalendarActions` 只有逐项键 / 聚合状态（旧 `#index` 派生）；task-46 的初版 batch 身份口径已由 task-47 复审修订取代（内容 + 规范化显式项级键的稳定 token、重复身份整批拒绝）；旧描述不覆盖 task-47 / task-49 事实。

#### 1.4.2 Skills `writeTaskStep` 单一入口（task-46/47/48 实现，已随 `f4361e24` 合入；复审进行中）

- **`writeTaskStep(ctx, input)`**（`server/tomorrow/skills/engine.js:81-174`）：
  - **只要 `ctx.createTask` 是函数**：仅调用它一次；`ok:false` / 抛异常 / 畸形响应都**绝不回退 `createOwnerTask`**（也不自动重试）；
  - **`this` 绑定（task-48）**：通过 `injected.call(ctx, input)` 调用，保留 method-style `ctx.createTask` 的 `this` 绑定（不先取出函数再裸调，避免依赖 `this` 的实现失败）；新增该回归测试（skills tests 23）。
  - `ctx.createTask` 声明了但不是函数（非 null/undefined）→ `unknown`（`skill.create_task_invalid`），同样不回退；
  - **仅当 `ctx.createTask` 未声明（undefined / null / 不存在）且 `ctx.actor` 有效**时，才走旧 `createOwnerTask(ctx.actor, input)` 回退（`source:'owner_fallback'`）；连 actor 都没有 → `failed`（`skill.write_unavailable`）。
- **`classifyTaskWriteResponse(response)`**（`engine.js:105-129`）四类：
  - `written`：`response.ok === true`；
  - `partial`：`ok:false` 但响应带已在库证据——`created:true` / `task.id` / `task.taskId` / `taskId` 任一非空（`code:'skill.task_created_partial'`）；
  - `failed`：`ok:false` 且无任何已写入证据（明确的失败 / 拒绝；`code` 取响应 code 或 null）；
  - `unknown`：非对象 / `ok` 缺失或非布尔 / 抛异常 / 响应无法确认（`skill.write_unconfirmed` / `skill.write_outcome_unknown`）。
- **`todo_breakdown`（`engine.js:184-213,243-288`）**：
  - 文案区分 `partial` / `unknown` / `failed`：`written===total` 与既有「全部写好」文案兼容；`failed===total` 保持既有全失败文案；部分失败（无 partial/unknown）保持既有 `written/total` 文案；有 partial 时头部为「待办已创建：confirmed/total 条」并提示部分信息（如截止时间）未写入；有 unknown 提示「可能已创建，请先到任务页核对，不要重复添加」；failed+unknown 同时出现时不把整批说成没写成、也不谎称成功；
  - `data` 新增：`writtenCount` / `partialCount` / `failedCount` / `unknownCount` / `writeStatus`（`not_requested` / `written` / `unknown` / `failed` / `partial`）/ `writeResults`（仅 `willWrite` 时；每项 `{title, outcome, taskId?}`）；`createdCount = written + partial`（**不是调用次数**），保留 `steps`。
- **`app/api/chat/route.js` 的 `createTask` 证据**（`:247-330`）：
  - 任务本体 `store.tasks.create` 成功后记 `writtenTask = { id, taskId, title, status:'queued' }`（`:280`）；
  - due 更新失败 → `{ ok:false, created:true, task:writtenTask, message }`，`message` 逐字不变（`:287-295`）；
  - 写入后抛异常 → `{ ok:false, created:true, task:writtenTask, message }`（`:327-330`）；
  - 成功路径 / 其它写入前失败行为不变（`:326` 等）。
- **实现边界**：以上为 Skills 技能路径 + chat 入口 `createTask` 的证据链，**task-47/48 已随 `f4361e24` 合入，复审进行中**；`lib/tools.js` / `application/chatTasks.js` 现已消费 `created` 证据（task-51，见 §1.4.4）；`ownerTasks.js` 顶部注释仍写旧的「先试 ctx.createTask、失败再回落」口径（注释陈旧，非阻断；实际 engine 已不回退）。**不代表已接入真实聊天工具链 / 已上线**。

#### 1.4.3 CAS 全入口（已随 `029924b7` 合入；复审进行中）

- **应用层写入口强制 CAS**（`server/tomorrow/application/scheduleEvents.js`）：
  - `updateEventFor(actor, id, body)`：`expectedVersion` **必填**且必须为**正整数** `number`（不接受数字字符串 / 浮点 / 0 / 负数 / 布尔 / 缺失）；缺失或非法 → **400 `demo.invalid_input`**（`{object:'error', code, message}` 信封），不写库；`expectedVersion` 先摘出再走原字段归一（未知字段仍 400）；透传 `updateScheduleEvent(..., { expectedVersion })`；
  - 陈旧冲突 → **409 `version_conflict`**，body 带 `currentVersion`（若为安全正整数）；**不覆盖别人结果**；`version_unavailable`（旧表无 version 列）→ 409 且提示刷新；其它存储失败仍 503；
  - 命中版本 → 200，返回 `{object:'event', event, changed, conflicts, conflict}`，`event.version = 原 version + 1`；
  - `deleteEventFor(actor, id, { expectedVersion })`：同样必填正整数 / 缺失非法 400；陈旧冲突 → 409 `version_conflict` + `currentVersion`、**不删**；命中 → 200 `{object:'event-delete', removed:true, id, version}`（version 为 +1 后的值）；`version_unavailable` → 409 提示刷新；重复 / 不存在仍 404。
- **HTTP API**（`app/api/tomorrow/events/[eventId]/route.js`）：`PATCH` 从 JSON body 取 `expectedVersion`（必填正整数）；`DELETE` 从 query `?expectedVersion=<正整数>` 取（`expectedVersionFromQuery` 仅规范十进制正整数转 number，缺失 / 非法原样交给应用层统一 400，不静默默认 1 或省略）；响应沿用既有 error envelope，陈旧 409 不写成 503。
- **规则链 / 应用层调用方**（`server/tomorrow/application/workActions.js`，task-54 复审 B2）：
  - **`updateEventFor` 写日程从三处收为两处**：① `performEvent` 重复补齐 `end` + `reminders` → **一次合并 patch 单次 CAS 原子写**（`:135-164`）：仅把变化字段放入 `patch`（`end` / `reminders`），`expectedVersion` 用当前 `existing.version`（`eventVersionOf(ev2)` 校验）；一次 `updateEventFor(actor, existing.id, { ...patch, expectedVersion })` 提交；**不再先 end 后 reminders**（不会出现 end 已落、reminders 失败的部分写）；成功用返回的 `ev2`（含新 version）构造 `reminder.created` / `fireAt`，event data 加性 `version: ev2.version`；只改一种字段也照常单次提交；无变化不写；② `applyFollowupReply` 设提醒：单次 `updateEventFor`，从 `ev.version` 取当前版本；409 → `followup.version_conflict` / 409，提示「日程已被别处修改，请刷新后再试」；无版本 → `version_unavailable`；其它失败保持 `followup.patch_failed`（`:316-326`）。
  - **提醒上限 `event.reminder_limit`（`:140-149`）**：重复补齐合并后 `reminders.length > REMINDER_MAX_COUNT`（5，`server/tomorrow/calendar/reminders.js:4`）→ **直接失败**：`{ ok:false, duplicate:true, code:'event.reminder_limit', status:400, message }`；message 说明「一条日程最多设 5 条提醒，这条已有 N 条；这次没加，日程其它内容也没改，请先到日程里删掉一条再试」；**零写**——即使同时想改 `end` 也不落库（stored end / version / reminders 全不变），不调用 `updateEventFor`。原连续 1→2→3 的两步更新改为单次 1→2；新增「5 条 + 第 6 条 + end → 失败且 stored 全不变」回归。
  - 错误映射：409 → `event.version_conflict`（含 `currentVersion`，message 固定「日程已被别处修改，请刷新后再试」）；其它 → `event.update_failed`；缺失 / 非法版本不发起写；**陈旧冲突明确失败、不覆盖**。
- **读视图**（`server/tomorrow/calendar/eventContract.js`）：`occurrenceView(event, occurrence)` 增加**加性 `version: event.version`**（所属事件乐观锁版本），供 range 前端删除等写操作回传 `expectedVersion`；不影响原字段。
- **前端**：
  - today（`public/js/tomorrow-today.js`）：range 日程行删除按钮带 `data-sched-del` + **`data-sched-ver`**；点删 `DELETE /api/tomorrow/events/{id}?expectedVersion=<v>`；旧缓存行无 version → 不猜版本、不省略参数，先 `GET /api/tomorrow/events/{id}` 取当前 `version` 再 DELETE（只写一次）；409 → toast「日程已被别处修改，请刷新后再试」并 invalidate + 重拉 range，**不谎称已删除**；成功文案仍「已删除」，其它失败仍「删除失败，稍后重试」；
  - chat 卡片（`public/js/tomorrow-chat.js`，task-54 复审 B1）：
    - 新卡 / 回执卡从 `ev.version` 写 **`data-rc-event-version`**；
    - **设提醒每次先 GET 当前事件**（`rcFetchCurrentEvent :4895`，清 GET 缓存后取当前 `reminders` + `version`，不依赖卡片旧快照；`rcReminderMins :4909` 校验整数 0–10080、去重升序，非数组 / 非整数 / 越界 → 不写并提示数据异常）；`merged = current ∪ {min}` 升序；已有同 `min` → **no-op 成功**（不 PATCH，显示已设提醒）；合并后 **>5 条 → 不发 PATCH**，提示「一条日程最多设 5 条提醒，这条已有 N 条；这次没加上，请先到日程里删掉一条再试」；否则 `PATCH { reminders: merged, expectedVersion: currentVersion }`（`rcAddReminderFromCard :4930`）；成功用返回 `event.version` 更新卡片版本并刷新；**409 清掉 `data-rc-event-version`**、提示「日程已被别处修改，请刷新后再试」并刷新、**不重试**；
    - 删除沿用（新卡用 `data-rc-event-version`；无版本先 GET 当前事件；`DELETE?expectedVersion=`；`rcDeleteEventFromCard :4981`）；**409 同样清掉 `data-rc-event-version`**、提示刷新、不重试；成功文案不变；
    - 历史 / 旧卡片因设提醒每次 GET 当前事件，能按当前 reminders + version 正确合并、不覆盖当前提醒。
- **经典包重建（本次仅 chat 新 hash `classic-chat-dbd929dc.js`；main 仍 `classic-main-567b83f5.js`）**：`public/build/classic/` 相对上一批仅 chat 更新：`classic-chat-645add9f.js → classic-chat-dbd929dc.js`（288160 bytes）；`classic-main-567b83f5.js`（270162 bytes）仍为上一批 hash、本次未再变；`classic-defer-lazy-298a773d.js`（210285 bytes）、`classic-early-6a84b2cd.js`、`classic-defer-f84d60ec.js`、`tm-core-COBI2R5R.js` 与上一批 / HEAD **逐字节相同**。`public/tomorrow.html` 的 chat 引用更新为 `classic-chat-dbd929dc.js`，main 引用仍 `classic-main-567b83f5.js`（相对 HEAD 仍为 main/chat 两处引用的整体变化；相对上一批仅 chat 引用变化）；`classic-defer-lazy-298a773d.js` 引用未变、与 HEAD 逐字节相同（**210285 bytes**）。**已随 `029924b7` 合入；复审进行中；不写已通过复审或已提交**。

#### 1.4.4 `task_create` / `chatTasks` 消费 `created` 证据（已随 `029924b7` 合入；复审进行中）

- **`lib/tools.js`（`executeTool('task_create')`）**：
  - 任务已落库但部分信息未写入 / 收尾失败（`ok:false` + `created:true` 或 `task` / `task.id` / `task.taskId` / `taskId` 任一证据，或 `partial:true`）→ 返回 **`ok:true` + `partial:true` + `created:true`**（**只调用一次 `ctx.createTask`，不重试、不额外调用**），`text` 准确说明「任务已创建…但部分信息（如截止时间）没有写入…请到任务页核对或补写，不要重复创建（不用再建一次）」，`data` 为 task 证据，`hint` 明确「任务已经真实创建（任务页里有这条）…绝对不要再次调用 task_create 或其它写入入口重复创建；回执要如实说…」；保留 `ok:true` 使 `reply.js` 的 `runTools` 能计入 `tasksMade`，避免收尾把正常「已创建」回执误更正成「没记上 / 要我再记一次」；
  - 无证据失败仍 `{ok:false, code:'task.create_failed', text:'任务没建成：…'}`；真成功 `{ok:true, task, text…}` 原样；`createdTaskEvidence` 会补齐 task 的 `id/taskId` 供下游读取。
- **`server/tomorrow/application/chatTasks.js`（`performDeterministicChatTask`）**：
  - 部分成功 → 返回 **`ok:false` + `created:true` + `partial:true` + `duplicate:false` + `code:'task.created_partial'` + `task`**；`message` / `receiptText` 为准确回执「任务已创建：「标题」（在任务页能看到），但部分信息（如截止时间）没有写入…请到任务页核对或补写，不要重复创建（不用再建一次）」；`events` 含 `tool.started` + `tool.result`（`ok:false, partial:true, created:true`）；**不诱导重试**；**只调过一次 `createTask`，不额外调用**；
  - 无证据失败 / 真成功保持原行为（真成功 `ok:true` 不计入 partial 分支；纯失败仍走原文案）；不写「没记上 / 要我再试一次吗」；`task.created_partial` 的 `ok:false` 使上层不会误报全成功。
- **后续观察口径**：`nightly-actions` 等观察 / 统计脚本仍以 `tool.result.ok === true` 计数；`chatTasks` 部分成功返回 `ok:false`，**不会计入成功**（诚实反映部分失败）；列为后续观察脚本口径，不在本次改动范围。

#### 1.4.5 经典包重建（本次仅 chat 新 hash；main 仍 `classic-main-567b83f5.js`；已随 `029924b7` 合入；复审进行中）

- **本次（task-54/55）仅 chat 重新构建**：`classic-chat-645add9f.js → classic-chat-dbd929dc.js`（**288160 bytes**；旧 `classic-chat-9c2ab8a2.js` 源起，git 识别重命名）；`classic-main-567b83f5.js`（270162 bytes）**仍为上一批 hash、本次未再变**；本次重建结果已随 `029924b7` 合入。
- `public/tomorrow.html`：**chat 引用已更新为 `classic-chat-dbd929dc.js`**，main 引用仍 `classic-main-567b83f5.js`（相对上一批仅 chat 引用变化；相对更早 HEAD 为 main/chat 两处引用的整体变化；当前 HEAD `e2a2b294` 与工作树 build/html 无差异）；`classic-defer-lazy-298a773d.js` 引用与 HEAD 相同、**未更新**。
- `public/build/classic/` 其它文件 `classic-defer-lazy-298a773d.js`（**210285 bytes**）、`classic-early-6a84b2cd.js`（86897 bytes）、`classic-defer-f84d60ec.js`（18502 bytes）、`tm-core-COBI2R5R.js`（14084 bytes，及 map）与上一批 / HEAD **逐字节相同**（除 chat 外与上一批相同；defer-lazy 等未变）。**不写其它“新 hash”**。已随 `029924b7` 合入；复审进行中。

#### 1.4.6 仍未做 / 后续（task-57 时点；不得写成已完成）

- **Phase 1.5B 实现项已清空**：原「非默认 `timeZone` 持久化」已由 migration 061 + 时区规则实现（已随 `4aebab83` 合入，待复审 / E2E；见 §1.5）。
- 旧 evidence 脚本仍按旧契约写日程（不带 `expectedVersion`），旧实现会得到 400 `demo.invalid_input`，需按新 CAS 契约更新；**eval runner 已在 `029924b7` 修复（HEAD）**。**当前实际状态（按工作树最新复核）**：
  - **`scripts/eval/intent-alignment/run.mjs`（已随 `029924b7` 合入）**：修复前 `deleteEventByTitle` 的 `:148` 发 `DELETE /api/tomorrow/events/{id}`（无 query `expectedVersion`）→ 400 `demo.invalid_input`；`runDialog` 对 `type:'api'` 的 deleteEvent 步骤 `if (!res.ok) setupFailed = true`（原 `:164-166`），会使 **D02** / **E02** 置 `setupFailed=true`、后续 turns `setupFailedBefore=true`（E02 的 setup 步骤本身 `event:add` 已通过，失败在 api delete 步骤）。**修复后（`run.mjs:144-167`）**：列表 `?limit=500` 定位 → 单条 GET `/api/tomorrow/events/{id}` 取权威 `fresh.event.version`（安全正整数校验）→ `DELETE ...?expectedVersion=<version>`；失败保留 status/code/error。当前 D02 / E02 的 api delete 不再因缺 version 被 400 拦，setupFailed 不再由该步触发（仍需 E2E 实跑确认）。
  - **evidence 示例（仍未更新，当前实际）**：`scripts/evidence-r6-new-account-smoke-20261215.mjs:750-751` 的 `PATCH /api/tomorrow/events/{id}` 仅传 `{title:'B 篡改'}`、`DELETE` 无 query → 现会 400 `demo.invalid_input`；`scripts/evidence-work-round2-20261214.mjs:164` 的 `patchJson('/api/tomorrow/events/cal-does-not-exist', { title:'x' })` 无 `expectedVersion` → 先被 400 拦（不再走原 404 断言）。
- `nightly-actions` 等观察 / 统计脚本仍以 `tool.result.ok === true` 计数；`chatTasks` 部分成功 `ok:false` 不会计入成功（后续观察脚本口径）。
- `server/tomorrow/skills/ownerTasks.js` 注释仍旧（非阻断；可留待后续清理）。
- **旧写入者强制 CAS 已完成**（PATCH/DELETE/规则链全部强制；见 §1.4.3）；`lib/tools.js` / `application/chatTasks.js` 已消费 `created` 证据（见 §1.4.4）；不再列为余项。
- Phase 1.5B 当前改动（时区持久化 061 等）仍**待复审 / E2E（复审进行中）**；不写成已通过复审、已提交或已上线。

#### 1.4.7 测试 / 清单计数（task-60 终校；文档 Agent 未运行，最终以 Lead 实跑为准）

- `scripts/p5-manifest.json` cases task-60 时点 **5200**（5187 + 时区测试总计 **+13**：kernel 42→50（+8）、calendar-events 15→20（+5）；task-57 时点为 5195；其它测试文件不变；本任务已核对 manifest 值）；**当前全量 5300 / 623 files（task-86 终态；turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29，定向 100/100；+100 = Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24（本体 +22 + task-81 加固 +2）+ Phase2C-2 本体 +4 + task-85 回归 +2 = +6）**。
- 测试文件计数（task-60 提供 / 已核对声明数；未由文档 Agent 运行 / 断言结果）：kernel **50**、calendar-events **20**、calendar-ui **18**、work-round2 **15**、skills **23**、timeContract **45**、operationLedger **24**、chat-task-rule **15**、chat-tool-loop-sideeffect **9**、work-security **16**。
- 历史值：task-39 时点 **5141**、task-43 时点 **5144**、task-46 时点 **5155**、task-49 时点 **5160**、task-52 时点 **5177**、task-55 时点 **5187**、task-57 时点 **5195** 保留在各自历史 changelog，不覆盖。
- **task-92 后全量**：`scripts/p5-manifest.json` **5300 cases / 623 files**（+100：Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24（本体 +22 + task-81 加固 +2）+ Phase2C-2 本体 +4 + task-85 回归 +2 = +6 + Phase2C-3 完整快照覆盖 +5；turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29；定向 **100/100**、archtest 20/20 实测；loop/tools 与 probe 单元测试全 fake；turn-state 真实 eventStore + 临时 SQLite；无真实 LLM；P5 全量 / build 待 Lead 实跑；详见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §9）。

### 1.5 时区持久化（061）与换时区规则（task-56/57/58/59/60 最终；已随 `4aebab83` 合入，待复审 / E2E）

> **task-60 时点（已合入）**：**已实现并随 `4aebab83` 合入，待复审 / E2E**（`4aebab83` 含 `server/data/migrations/061_schedule_event_timezone.sql`、`down/061_schedule_event_timezone.down.sql`、`eventContract.js` / `eventStore.js` / `scheduleEvents.js` / `calendarKernel.js` 及对应测试、`scripts/p5-manifest.json`；HEAD `e2a2b294`；Phase2C-2 已随 `3d5a9420` 合入；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；本地 mock HTTP E2E 回归（历史 task-85 probe 26→28 / manifest 5293→5295 / 总 93→95；当前 Phase2C-3 engine 50 / probe 29 / manifest 5295→5300 +5 / 总 100/100；Phase2C-3 完整快照覆盖（无有效 query + 生效 limit50）；engine 50 / probe 29 / manifest 5295→5300 +5 / 总 100/100 / loop evidence 310；未提交，待复审））。**本版已按 task-58/59 复审修复校正**：HTTP 未传时区按 current 时区解析、kernel 空值 timeZone 视为未提供、换时区须 `start` 或 `allDay` 值真实变化、非默认时区仅支持非重复日程（旧脏数据冻结）。**不写成已通过复审或已提交**。

#### 1.5.1 Migration 061（`server/data/migrations/061_schedule_event_timezone.sql`）

- **up**：`ALTER TABLE tomorrow_schedule_events ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'Asia/Shanghai';`——只加带默认值的列，不改既有列 / 索引。旧库（只应用 001–060）升级时由 `migrate()` 自动补 061；**旧行自动取 `'Asia/Shanghai'`**；060 的 `AFTER INSERT` / `AFTER UPDATE OF operation_id` 触发器只引用 `NEW.version` / `operation_id` / `operation_action`，不依赖 `time_zone`，**无需重建触发器**。无新表（dual-track 计数不变：66 表 / 45 空 / 29 wired_empty，task-39 提供，待 Lead 实跑确认）。
- **down**（`server/data/migrations/down/061_schedule_event_timezone.down.sql`；手工执行，不在自动 migrate 根目录）：整段单事务 `BEGIN; ALTER TABLE tomorrow_schedule_events DROP COLUMN time_zone; DELETE FROM schema_migrations WHERE version='061_schedule_event_timezone.sql'; COMMIT;`——**只回滚 061**：删 `time_zone` 列 + 清 061 登记行；**保留 060 的表 / 触发器 / 列**（由 060 down 负责）。任一步失败事务未提交，调用方同连接 `ROLLBACK`（或关闭连接自动回滚）后原状态恢复、修复后可重跑；**非幂等**（SQLite ≥ 3.35 才支持 `DROP COLUMN`）；必须清登记行，否则重启后迁移器认为 061 已应用、不会重建列。
- **整体回滚顺序：061 → 060 → 059 → 058**（061 down 不先删 060 触发器；061 down 保留 060 触发器 / 表）。回滚会**丢失每个日程已持久化的时区**（重新应用 061 后全部行回到默认上海），日程行保留；线上回滚前停写并备份 `app.sqlite`。

#### 1.5.2 读视图 / 契约（`server/tomorrow/calendar/eventContract.js`）

- `EVENT_INPUT_KEYS` / `EVENT_PATCH_KEYS` 均含 `timeZone`；`EVENT_DEFAULT_TIME_ZONE = 'Asia/Shanghai'`。
- `normalizeEventTimeZone(value)`（`:81-89`）：`undefined` / `null` / 空白 → `{ok:true, explicit:false, timeZone:默认}`；合法 IANA → `{ok:true, explicit:true, timeZone: trim 后值}`；非字符串 / 非法 IANA → 失败（message 以 `timeZone` 开头，供 kernel 归一为 `TIMEZONE_INVALID` / HTTP `demo.invalid_input`）。
- `eventTimeZoneOf(value)`（`:91-96`）：缺列（`undefined`）/ `NULL` / 空串 / 非法字符串 → 默认 `Asia/Shanghai`；合法值 trim 原样。
- **`eventView`**（`:287-...`）返回 `timeZone: eventTimeZoneOf(row.time_zone)`；**`occurrenceView`**（`:322-...`）增加**加性 `timeZone: eventTimeZoneOf(event.timeZone)`**；GET / list / range 均带 `timeZone`（旧行 / 缺列 / 脏值回落上海）。
- **显式 timeZone 的解析**：`normalizeEventInput`（`:157`）/ `normalizeEventPatch`（`:220`）在显式提供合法 IANA 时，用 `resolveNowInstant`（`timeContract`）严格解析无偏移日期/时间（按该时区、不依赖宿主时区），create 显式 allDay 要求 start 为目标时区**当地 00:00**（`isLocalMidnightInZone`）；**eventContract 层不传 timeZone 时仍走旧 Shanghai 解析路径（旧 UI 零回归；旧全天宽松语义保持）**；**HTTP 非默认时区事件未传 timeZone 时由 `scheduleEvents.updateEventFor` 注入 `current.timeZone` 走该时区解析（见 §1.5.4，修复 NY naive 08:00 被当上海 00:00Z 的问题）**。
- update `normalizeEventPatch`：显式合法 timeZone 写入 `patch.timeZone`；**显式 `timeZone:null` / 空串 / 非字符串 / 非法 IANA → invalid**；同时给 start 且 `allDay:true` 时校验目标时区当地 00:00（仅改 start 而 allDay 沿用 existing 的合并最终态校验在 `scheduleEvents.updateEventFor` 做）；未提供 timeZone 不写入 patch、不改时区。
- **非默认时区 + repeat 收窄（task-59 B3）**：`normalizeEventInput` 对显式非默认 timeZone 且 repeat 非空 → `{ok:false, code:'TIMEZONE_RECURRENCE_UNSUPPORTED', message}`（`recurrenceUnsupported :127-132`）；`normalizeEventPatch` 对同一 patch 同时给出非默认 timeZone 与非空 repeat → 同码；只给其中一侧时交由调用方按合并最终态拒绝（见 §1.5.4 / §1.5.5）。上海 / 缺省时区 repeat 正常；非默认时区非重复事件正常。

#### 1.5.3 `eventStore`（`server/tomorrow/calendar/eventStore.js`）

- **`insertScheduleEvent`（`:162-205`）**：`normalizeEventTimeZone(value.timeZone)` 校验；非法 → `throw new Error('invalid_time_zone')`；`time_zone` 列存在 → 显式写入归一后的时区（**未传 / undefined → 显式落默认 `Asia/Shanghai`**）。**旧表无 `time_zone` 列**：默认 / 未传旧行为不引用该列（允许，回落默认）；**显式非默认时区 → `throw new Error('time_zone_column_unavailable')`**（不落行、不静默降级为上海）。显式默认 `Asia/Shanghai` 在缺列旧表仍按旧行为允许（不引用缺列）。
- **`updateScheduleEvent`（`:207-294`）**：**仅当 patch 有 `timeZone`（own 且非 undefined）时才校验 / 写列**；不传 timeZone 不改列。非法 → `{ok:false, code:'invalid_time_zone'}`；**旧表无列**：显式默认时区按旧行为允许（不产生赋值；仅 timeZone 时 `changed:false`），**显式非默认 → `{ok:false, code:'time_zone_unavailable'}`**、不写库；列存在 → `assignments` 追加 `time_zone = ?`（计入变更 / version+1）。`softDeleteScheduleEvent` 不读写时区列。
- **旧表无 `time_zone` 列的 kernel 行为**（已随 `4aebab83` 合入）：不传/default 时区仍可 create/update（回读回落默认）；**显式非默认 create** → `insertScheduleEvent` 抛 `time_zone_column_unavailable` → kernel 捕获 `WRITE_THREW` / `OPERATION_UNKNOWN` 409、零行（不静默落成上海）；**显式非默认 update** → eventStore 返回 `time_zone_unavailable` → kernel **`TIMEZONE_UNAVAILABLE`**（409、retryable:false、不写）；恢复 061 列后正常。**非法时区（即便缺列）先报 `invalid_time_zone`**。

#### 1.5.4 HTTP 旧写入口（`server/tomorrow/application/scheduleEvents.js`，当前 302 行）

- **`createEventFor(actor, body)`（`:164-178`）**：接受可选 `body.timeZone`（经 `normalizeEventInput`）——缺省 → 默认上海；POST 的 `null` / 空串视为缺省（宽松 input）；显式合法 IANA → 按该时区解析 start/end/allDay（全天需当地 00:00）并落库；非法 / 非字符串 → 400 `demo.invalid_input`（消息含 timeZone）；**不传 timeZone 保持旧 Shanghai 宽松语义**（旧 HTTP 不额外加 kernel 的完整严格校验）。**非默认时区 + repeat 非空 → 400 `demo.invalid_input`**（message 明确「非默认时区仅支持非重复日程…」），不落库；上海 repeat 正常；NY 非重复正常。
- **`updateEventFor(actor, id, body)`（`:179-251`）**：`expectedVersion` 仍必填正整数 CAS；先读 current（不存在 404；只含 undefined 的 patch 保持旧 400 `没有要更新的字段`）。**未传 timeZone（`timeZone === undefined`）**：
  - **当前为默认上海事件**：`normalizeEventPatch` 旧宽松路径（不注入；naive 按上海、旧全天宽松语义保持），不改 `time_zone`；
  - **当前为非默认时区事件**：注入 `current.timeZone` 按当前时区解析 / 校验 naive / 纯日期 / allDay（归一后删除注入的 timeZone，**不重写 `time_zone` 列**）；例如 NY 事件不传 timeZone 改 `08:00–10:30` → `12:00Z–14:30Z`（EDT，不再按上海 00:00Z）；只改 title / reminders 仍按 NY 校验并保留 NY；
  - **最终 `allDay=true` 的午夜一致性**：在**显式提供 timeZone** 或 **current 为非默认时区**时，强制最终 start 为目标 / 当前时区当地 00:00，否则 400（`全天日程的 start 必须是 … 当地 00:00`）；默认上海事件未传 timeZone 的旧宽松路径不新增拦截。
  - **显式 `body.timeZone`**：合法字符串 → 写 `time_zone`；同当前时区允许（写回同值，计入变更），不要求同时给 start/allDay；不同时区 → 必须 `start` 或 `allDay` 值真实变化，否则 400 `demo.invalid_input`；按新时区解析 / 完整合并态校验（含 allDay 午夜、end≥start）；**显式 `timeZone:null` / 空串 / 非字符串 / 非法 IANA → 400 `demo.invalid_input`**，不改数据；完整严格时间校验仍仅 kernel。
- **换时区允许集合（task-59 B2，HTTP 与 kernel 一致）**：`hasStartPatch`（`normalized.patch.start !== undefined`）**或** `allDayValueChanged = hasAllDayPatch && normalized.patch.allDay !== currentAllDay`（allDay 值真实变化，true↔false）；**仅提交与当前相同的 allDay（如 current=false 时 `{allDay:false}`）不算** → 显式不同时区 + 无 start + no-op `{allDay:false}` → 400 `demo.invalid_input`（message 提示必须提供 start 或实际改变 allDay；**零写**）；current=true 的 `{allDay:false}` 是真实变化 → 允许换区但照常按新时区完整重验（过期提醒可 `REMINDER_FIRE_TIME_PAST` 拒绝、零写；仅换语义时 start 瞬时不变）；只改 title / location / repeat / reminders / end 等仍不能换区。
- **非默认时区 + repeat 收窄（task-59 B3，HTTP）**：以**合并最终态**校验——最终 `timeZone !== 'Asia/Shanghai'` 且最终 `repeat` 非空 → 400 `demo.invalid_input`，message 明确「非默认时区仅支持非重复日程：timeZone=… 不支持 repeat=…；range/dayKey/重复展开以 Asia/Shanghai 为日历口径，请改用 Asia/Shanghai 或清空 repeat」，**零写**。覆盖 POST NY+repeat；NY 非重复加 repeat（含显式同时区 / 只给 repeat）；上海 repeat 改 NY（继承 repeat）；**旧非默认重复事件冻结**：任何保留「NY + repeat」组合的更新（title / reminders / start / 同值 repeat / no-op allDay 等）均 400（message 含非默认时区）、零写；解除：① `repeat:null` 清空（保持 NY，之后按 NY 非重复继续更新）；② 按换区规则显式改回 `Asia/Shanghai`（带 `start` 或 allDay 真实变化；保留的 repeat 在上海合法）→ 允许落库；NY 非重复 + 显式改回上海 + start + repeat 也合法。上海 repeat 正常（range 按上海日历展开）。
- 旧 HTTP 不传时区：**仅默认上海事件**保持旧宽松语义 / 不改时区；非默认当前事件按 current.timeZone 解析 / 校验（上）且不写列；完整严格时间校验仍仅 kernel；`eventStore` 直调 / HTTP 旧表无列显式非默认由 store 层拒绝（见 §1.5.3）。

#### 1.5.5 `calendarKernel` 规则（`server/tomorrow/execution/calendarKernel.js`，当前 2066 行）

- **create（`createCalendarItemInner :1194-1407`）**：
  - **生效时区** = 顶层 `input.timeZone`（非 undefined/null/空白）优先；否则 `input.input.timeZone`；都缺省 → `DEFAULT_TIME_ZONE`（Asia/Shanghai）。**顶层与 `input.input.timeZone` 同时提供且不一致 → `INVALID_INPUT` 400，在 `beginWrite` 前拒绝（不写账本 / 不写库）**。
  - 非法时区（顶层或 `input.input.timeZone`，含非字符串 / 非法 IANA）→ **`TIMEZONE_INVALID` 400**，在 begin 前拒绝（不写账本 / 不写日程）；`validateTimeZoneStrict` 校验；`resolveReferenceNow` / 校验 / `exec2` 新鲜重验 / `safeInput` / `writeValue` 均用**生效时区**；无偏移日期时间、纯日期、allDay 当地 00:00、start>now、fireAt>now 全部按生效时区。
  - **非默认时区 + repeat 收窄（task-59 B3）**：合并最终态 `effectiveTimeZone !== 'Asia/Shanghai'` 且 `repeat` 非空 → **`TIMEZONE_RECURRENCE_UNSUPPORTED` 400、账本 failed、零业务写 / 零 effect、不落行**；上海 repeat 正常、NY 非重复正常。
  - 落库 `time_zone = effectiveTimeZone`；写后回读 `STORED_FIELDS` 含 `timeZone`（不一致按既有回读失败 → UNKNOWN）；**`event.timeZone` / `receipt.timeZone` 均返回生效时区**（create receipt 见 `:1379-1392`，含 `timeZone`）；replay/payload 保留该时区。
- **update（`updateCalendarItemInner :1409-1708`）**：
  - 非法时区（顶层 `input.timeZone` 或 `patch.timeZone`）→ **`TIMEZONE_INVALID` 400**（begin 前校验，拒绝不写账本 / 不改数据；cancel 非法时区同样 `TIMEZONE_INVALID` 400）；顶层与 `patch.timeZone` 同时提供且不一致 → **`INVALID_INPUT` 400**（不改数据）。
  - **空值 timeZone（task-58 复审修复）**：顶层 `input.timeZone` 的 `null` / 空白 / 空串视为未提供（沿用 current，previous）；**`patch.timeZone` 的 `null` / `''` / 纯空白 / `undefined` 统一视为未提供，并从 `safePatch` 剔除**——SH / NY 只改 title / reminders 等成功，不触发换时区、不写 `time_zone`（`changedFields` 不含 timeZone）；**patch 只有这些空值 timeZone 而无其它有效字段 → `PATCH_INVALID` 400**（不写库 / 不改版本）；**真正非法非空值**（如 `'Mars/Olympus'`、数字 / 对象 / 布尔）仍 → `TIMEZONE_INVALID` 400（begin 前拒绝，不写账本 / 不改数据）。**注意与 HTTP PATCH 的区别**：HTTP 显式 `timeZone:null` / 空串 / 空白 → 400 `demo.invalid_input`（见 §1.5.4 / §1.5.6）。
  - **生效时区** = 显式顶层 `input.timeZone` 优先；否则 `patch.timeZone`；否则**沿用当前事件 `current.timeZone`**（旧事件 / 缺列 / 脏值回落 `Asia/Shanghai`）。
  - **换时区安全规则（task-59 B2）**：显式提供且 `effectiveTimeZone !== currentTimeZone` 时，必须 `hasStart` 或 **allDay 值真实变化**——`hasStart = rawStart !== undefined`（start / startAt 任一）；`currentAllDay = current.allDay === true`；`allDayValueChanged = hasAllDay && typeof rawPatch.allDay === 'boolean' && rawPatch.allDay !== currentAllDay`；**仅提交与 current 相同的 allDay（如 current=false 时 `{allDay:false}`）不算**。否则 **`TIMEZONE_CHANGE_REQUIRES_TIME` 400、retryable:false、账本记 `failed`（operation status failed / result.code=该码）、零业务写 / 零 effect / 不改版本**（只改 title / reminders / end 等不触 start/allDay 的补丁均拒绝）。current `allDay=true` → `{allDay:false}` 是真实变化：允许换区，但照常按新时区完整重验（最终提醒 fireAt 已过仍 `REMINDER_FIRE_TIME_PAST` 400、零写；仅换语义时 start 瞬时不变）。
  - 触及 start / allDay 真实变化的换时区：按**新时区**完整重验（`validateSchedulePatch` 契约：naive/纯日期按新时区、allDay 当地 00:00、start>now、reminders/fireAt、exec1/exec2 新鲜重验），不绕过时间规则（新 start 过去仍 `TIME_IN_PAST` 400；最终 allDay 不一致仍 `ALL_DAY_TIME_INVALID` 400）；CAS 保持（陈旧 → `VERSION_CONFLICT` 409、不改时区 / 版本）；显式**同一时区**允许（无需 start/allDay；写回同值，`changedFields` 含 `timeZone`）；未提供 / 空值 timeZone 保留当前时区、不写列。
  - **非默认时区 + repeat 收窄（task-59 B3）**：按**合并最终态**校验——`effectiveTimeZone !== 'Asia/Shanghai'` 且 `normalizedRepeat`（patch.repeat 若提供，否则 `current.repeat || null`）非空 → **`TIMEZONE_RECURRENCE_UNSUPPORTED` 400、账本 failed、零业务写 / 零 effect / 不改版本**（eventContract 对同一 patch 显式同时给出两者先拒；只给一侧由这里合并态拒绝）。覆盖：NY 非重复加 repeat（含显式同时区 / 只给 repeat）；上海 repeat 改 NY（继承 repeat）；**旧非默认重复事件冻结**：任何保留「NY + repeat」组合的更新（title / reminders / start / 同值 repeat / no-op allDay 等）均拒绝、零写；解除：① `repeat:null` 清空（保持 NY，之后按 NY 非重复继续更新）；② 按换时区规则显式改回 `Asia/Shanghai` + `start` 或 allDay 真实变化（保留 repeat 在上海合法）→ 允许落库；NY 非重复 + 显式改回上海 + start + repeat 也合法；上海 repeat 正常。
  - 成功后 **`event.timeZone` / `receipt.timeZone` = 生效时区**（update receipt 见 `:1681-1694`）；写后回读核对含 `timeZone`；list/get/range occurrenceView 均带 `timeZone`。
- **错误码汇总**：`TIMEZONE_INVALID` 400（非法时区，create/update/cancel；begin 前拒绝，不写账本 / 不写库）；`TIMEZONE_UNAVAILABLE` 409、retryable:false（update 在旧表缺 `time_zone` 列且显式非默认时区；eventStore `time_zone_unavailable` 映射；不写）；`TIMEZONE_CHANGE_REQUIRES_TIME` 400（换时区未提供 start 且 allDay 未真实变化；账本 failed、零业务写 / 零 effect、不改版本）；`TIMEZONE_RECURRENCE_UNSUPPORTED` 400（最终非默认时区 + 非空 repeat；账本 failed、零业务写 / 零 effect；含旧脏数据冻结）；`INVALID_INPUT` 400（顶层与 inner/patch timeZone 冲突）；HTTP 侧非法时区 / 换区被拒 / 非默认 + repeat 为 400 `demo.invalid_input`。
- **旧事件兼容**：`eventView` 对缺列 / NULL / 空串 / 非法值回落 `Asia/Shanghai`；kernel 未传 timeZone 更新旧事件按当前（默认上海）解析并保留默认时区；legacy 直写可显式传合法时区（表有列时）；**旧非默认时区 + repeat 脏数据冻结**（保留组合更新拒绝；`repeat:null` 或按规则显式改回上海解锁，见上）；旧表缺列显式非默认按 §1.5.3 拒绝。

#### 1.5.6 已知边界（如实列出，不宣称“完全区分” / 全链路时区化）

- **`rrule` 展开 / `dayKey` / `range` 仍为上海日历口径；非默认时区仅支持非重复日程**：重复规则展开、`dayKey` / 业务日计算、`range` 切日仍按 `Asia/Shanghai` 日历口径；**最终 `timeZone !== Asia/Shanghai` 且 `repeat` 非空一律拒绝**（kernel `TIMEZONE_RECURRENCE_UNSUPPORTED` 400 / HTTP 400 `demo.invalid_input`；上海 repeat 正常、NY 非重复正常；旧非默认重复脏数据冻结，`repeat:null` 或按换区规则显式改回上海解锁，见 §1.5.4 / §1.5.5）。**非默认时区非重复事件的 `occurrenceView.timeZone` 仅作展示**，其 `dayKey` / `range` 仍上海口径；**不宣称多时区重复 / 按事件时区切日 / 按事件时区展开**（后续如要做需另设计）。
- **`requestHash` / batch token 口径未改（边角）**：hash / identity 仍按调用方声明的顶层 / 项级 `timeZone`（缺省按默认上海）与原 `patch` / `input` 计算，**不把沿用 `current.timeZone` 的 effective 值补入**。边界例：NY 事件上，请求 A 不传 timeZone（沿用 NY，顶层 hash 取默认上海）与请求 B 显式顶层 `Asia/Shanghai`（换到上海，顶层 hash 同为上海）且其余 patch 相同，若复用同一 `operationId` / `idempotencyKey`，两者 requestHash / token 相同 → 可能按既有幂等语义 **replay** 先前结果；**正常每次 operation 唯一 key 不受影响**。**batch `timeZone` identity 敏感**：batch 项/顶层 `timeZone` 参与 identity/token，沿用非默认 current 的未传值与显式声明值可能不区分；不能宣称该口径“完全区分”，列为已知边界 / 后续。
- **旧表无 `time_zone` 列**：默认 / 未传旧行为不引用列（旧兼容）；显式非默认时区拒绝（insert throw `time_zone_column_unavailable` / update `time_zone_unavailable`），不静默降级；恢复列后正常。
- **旧 HTTP 不传时区**：**仅当前为默认上海事件**保持旧宽松路径 / 不改时区（旧全天宽松语义保持）；**当前为非默认时区事件**按 `current.timeZone` 解析 / 校验 naive / 纯日期 / allDay 且不写 `time_zone` 列（修复 NY naive 08:00 被当上海 00:00Z），最终 allDay=true 在显式 timeZone 或 current 非默认时强制当地 00:00；完整严格时间校验仍仅 kernel（HTTP 不升级成 kernel 全量规则）。
- **null / 空串语义（三方差异）**：POST create 的 `timeZone:null` / 空串视为缺省上海；**HTTP PATCH 的显式 `timeZone:null` / 空串 / 纯空白 / 非字符串 / 非法 IANA → 400 `demo.invalid_input`**（不改数据，`normalizeEventPatch`）；**kernel update `patch.timeZone` 的 `null` / `''` / 纯空白 / `undefined` 视为未提供并从 `safePatch` 剔除**（SH / NY 只改 title 成功、不写 `time_zone`；只有空值 timeZone 的 patch → `PATCH_INVALID` 400；真正非法非空值 → `TIMEZONE_INVALID` 400）；kernel 顶层 `input.timeZone` 的 `null` / 空白 / 空串按未提供。
- **迁移回滚**：061 down 只删列 + 清登记，保留 060 触发器 / 表；回滚丢失已持久化时区（重迁后全部回默认上海）；整体回滚顺序 061→060→059→058；down 非幂等。
- **测试 / 清单**：`scripts/p5-manifest.json` cases task-60 时点 **5200**（5187 + 时区测试总计 +13：kernel 42→50（+8）、calendar-events 15→20（+5）；task-57 时点 5195；其它 timeContract 45 / operationLedger 24 / skills 23 / calendar-ui 18 / work-round2 15 / chat-task-rule 15 / chat-tool-loop-sideeffect 9 / work-security 16 不变；task-92 后全量 **5300 / 623 files**（+100：Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24（本体 +22 + task-81 加固 +2）+ Phase2C-2 本体 +4 + task-85 回归 +2 + **Phase2C-3 完整快照覆盖 +5 = +100**；turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29；定向 100/100、archtest 20/20 实测），见 PHASE2A 文档）；本任务已核对 manifest 值与测试声明数，**未运行测试**，最终以 Lead 实跑为准。
- **剩余 Phase 1.5B 实现项已清空**；后续只有旧 evidence 脚本（不带 version → 400）、nightly-actions 观察计数口径、`ownerTasks.js` 注释旧（非阻断）、`requestHash` 边角 / batch `timeZone` identity 敏感等（见上）；Phase 1.5B 当前工作树仍待复审 / E2E，不写成已通过复审、已提交或已上线。

## 2. 最终实现逐项事实（对照 Phase 1 基线缺口）

| 主题 | Phase 1 基线（`bddeb2b9`）缺口 | Phase 1.5A 最终实现（已随 `230c735d` 合入） |
|---|---|---|
| 单时钟混用 | `input.now` / `deps.now` 同一 `nowInfo` 同时用于业务校验、事件时间、账本、回执、TTL；`getCalendarOperation` 可用 `input.now` 计龄；batch 可带 `rawAction.now` / `pendingTtlMs` | `referenceNow` / `input.now` 仅形状 / 时区校验（`resolveReferenceNow :384-395`）；`sampleExecutionNow :361-374` 只读 `deps.clock`（函数 / `{nowMs}` / `{now}` / `{nowIso}`；兼容旧 `deps.now` 函数；默认 `Date.now()`；`resolveDeps :253-262`）；所有 `start>now` / `fireAt>now` 用 `exec1` 初校验 + `exec2` 提交前新鲜复核；`getCalendarOperation` / reconcile 只读可信 clock |
| 两次采样 | 无 `exec2` | create：`exec1 :1106`、`exec2 :1200`、写库 `:1228`、effect 回读 `:1256`、receipt.at `:1266`、complete `:1274`（`nowIso: exec2.iso`）；update：`exec1 :1297`、`exec2 :1426`、写库 `:1458-1462`、effect 回读 `:1497`、receipt.at `:1509`、complete `:1608`；cancel：`exec1 :1541`（`begin`）与 `exec2 :1595`、写库 `:1603-1606`、effect 回读 `:1647`、receipt.at `:1659`、complete `:1664`。重放不重新校验时间（原结果冻结，header `:52-54`） |
| TTL 30s | `input.pendingTtlMs` / `rawAction.pendingTtlMs` 可覆盖；`getCalendarOperation` 可传 `input.now` | `PENDING_TTL_MS=30_000`（`:119`）；`deps.pendingTtlMs` 仅服务端 / 测试覆盖（`resolvePendingTtl :397-400`；`resolveDeps :263-266`）；**请求 `input.pendingTtlMs` / `rawAction.pendingTtlMs` 忽略**；`pendingAgeExpired :403-407` 用可信 `executionNow − updatedAt`；`getCalendarOperation` 忽略 `input.now/referenceNow/timeZone/pendingTtlMs`（`:841-899`） |
| 账本 / 业务分事务 | `beginOperation`、业务写入、`completeOperation` 三段独立事务；无 effect | `begin` / 业务写 / effect / `complete` 仍分阶段，但**业务写入与 effect 同 SQL 事务**（060 触发器 + eventStore 兜底）；`completeOperation` 失败或崩溃时 effect 仍独立证明业务已提交；账本 unknown 不变 |
| 事件行 provenance | 无 `operation_id` / `operation_action`；旧 eventStore 写不接受 operation | 060 加 `operation_id` / `operation_action`；eventStore `operation:{id,action}` 校验动作（insert=`create` / update=`update` / softDelete=`cancel`，`normalizeProvenance :89-98`）；**315 行版**：INSERT `:162-189`、UPDATE `:197-266`、软删 `:270-315` 同一 SQL 写 provenance；无 operation 的旧调用不引用新列（header `:24-26`；insert `:164-169`；update `:203-208`；softDelete `:292-281`） |
| 无独立 effect 证据 / 写后不核对 | 只回读 `scheduleEventState` / 字段，无 effect 回读 | `readAndVerifyEffect :789-808`：effect 缺失 / `entityId`/`action`/`resultingVersion` 不符 / 读取抛错 → UNKNOWN（`READBACK_EFFECT_MISSING` / `READBACK_EFFECT_MISMATCH` / `READBACK_EFFECT_THREW`）；create / update / cancel 均回读（`:1256,1497,1647`） |
| UNKNOWN 无核实 | 无 `verification`；无 reconcile；`getCalendarOperation` 返回无 `verification` | `getCalendarOperation :841-899` 返回 `{ok:true,status,operationId,receipt,result,record,verification}`；`reconcileCalendarOperation :938-1084` 已实现；verification 表 + `getOperationVerification` / `saveOperationVerification`（`operationLedger.js:387-451`） |

> 行号说明：Phase 1.5A 段落行号按 `230c735d` 实现（当时 `calendarKernel.js` 1829 行）；task-47 / 48（已随 `f4361e24` 合入）为 1976 行版，§1.4 中旧行号按该版；**task-58/59 最终时区实现后（已随 `4aebab83` 合入）：`calendarKernel.js` 2066 行、`eventContract.js` 366 行、`eventStore.js` 341 行、`scheduleEvents.js` 302 行**（§1.5 新行号按此版）；`operationLedger.js` 451 行 / `skills/engine.js` 行号仍适用；核对旧段落时以函数名与 §1.4 / §1.5 新行号为准，待下一轮统一重排。

## 3. 双时钟最终契约

### 3.1 定义与信任边界

| 时间 | 最终含义 / 来源 | 用于 | **绝不用于** |
|---|---|---|---|
| **`referenceNow`**（`input.referenceNow` 优先，兼容 `input.now`） | 仅为兼容保留的业务参考字段（**本内核不使用其值做任何业务裁决**）；`resolveReferenceNow(input, timeZone)`（`calendarKernel.js:384-395`）**只做形状 / 时区合法性校验**：执行顺序为 `exec1` 采样 → `validateTimeZoneStrict` → `resolveReferenceNow`（非法 → `NOW_INVALID` / `TIMEZONE_INVALID`，400；均在 `requestHash` / `beginOperation` 之前，不写账本）→ `requestHash` → `beginOperation`；未传 → `{ok:true,provided:false}`，无其他作用 | 仅形状 / 时区校验（是否 400） | **start / fireAt 合法性、TTL、账本 createdAt/updatedAt、事件时间戳、receipt.at、verification.verifiedAt / reconcile.verifiedAt、任何业务解析**；本内核没有自然语言相对时间解析，不得写成「referenceNow 用来判断提醒是否过期 / 解读业务时间」 |
| **`executionNow`** | 服务端可信执行时钟；只来自 `deps.clock`（函数 / `{nowMs}` / `{now}` / `{nowIso}`；兼容旧 `deps.now` 函数；生产默认系统 `Date.now()`；`resolveDeps :253-262`、`sampleExecutionNow :361-374`） | 账本 `createdAt/updatedAt`、pending TTL 计龄、事件 `created_at/updated_at`、`receipt.at`、`verification.verifiedAt`、`reconcile.verifiedAt`；**全部 `start>now` / `fireAt>now` 合法性**（`timeContract` 为唯一裁决；create / update 如上） | 不由请求方指定；`input.executionNow` / `input.now` / `input.referenceNow` / `input.pendingTtlMs` 不进入执行时钟 |
| `deps.clock` / `deps.pendingTtlMs` | 仅测试 / 服务端依赖注入；`deps` 第二参数或 `input.deps`（`resolveDeps :231-267`）；**HTTP 层不得将请求 body 当 deps** | 测试冻结 / 推进可信时钟；`deps.pendingTtlMs` 覆盖 TTL | 不作为请求体字段；客户端 / 模型不能指定执行时钟或 TTL |

**硬规则（最终实现）：**

1. **`referenceNow` 只做形状 / 时区校验**：`input.referenceNow` 优先，兼容 `input.now`；实际顺序为 **exec1 采样 → `validateTimeZoneStrict` → `resolveReferenceNow`（非法在 `beginOperation` 之前 400 `NOW_INVALID` / `TIMEZONE_INVALID`，此时尚未写账本；也在 `requestHash` 之前）→ `requestHash` → `beginOperation`**；合法值**不参与**任何 `start/fireAt` 合法性、TTL、时间戳判定。**不要写成「referenceNow 用于业务解析 / 判断提醒是否过期」**。
2. **所有 `start>now` / `fireAt>now` 统一用可信 `executionNow` 裁决**：
   - `create`：`exec1` 初校验（`validateNewSchedule` + `startMs > exec1` + fireAt 检查）；`exec2`（提交前新鲜可信时间）用原始时间字段再跑 `timeContract.validateNewSchedule`（`now=exec2.ms`），`fresh.startMs <= exec2.ms` → `TIME_IN_PAST`，`freshFire` 失败 → `REMINDER_FIRE_TIME_PAST`；失败 → 账本 `failed`、**不写库、不产生 effect**（`calendarKernel.js:1200-1228` 等）。
   - `update`：`exec1` 初校验；`exec2` 新鲜 `timeContract.validateSchedulePatch`；**仅当 patch 触及 `start` / `startAt` / `reminders` / `allDay`** 时重验 `start/fireAt`（`hasStart && fresh.startMs <= exec2 → TIME_IN_PAST`；`touchedFire` → fire 检查）；**仅修改 `title` / `location` / `repeat` / `end` 等非时间字段时，已过期日程仍允许更新**（不触发时间校验，与既有语义一致）。失败 → 不写库、不产生 effect（`:1424-1441`）。
   - `cancel`：无 `start/fireAt` 合法性约束；仍采新鲜 `exec2` 用于写库 / 回执 / `complete` 时间戳（`:1595-1604,1659-1664`）。
   - 迟到（`exec1` 时合法、`exec2` 时已过去）的 start / 触及的 fireAt → 判过去 → `fail` / 不写库 / 无 effect；账本 `failed`，`updatedAt=exec2.iso`。
   - 重放（同 key 同 hash）不再做时间校验（原结果冻结；`header :52-54`）。
3. **两次可信采样**：每次 **started** 写操作采两次：`exec1` = `beginOperation` 的 `now` + 初校验（在 `timeZone`/`referenceNow` 形状校验与 `requestHash` 之后）；`exec2` = 提交前新鲜重校验 + 写库 / effect 的 `created_at/updated_at` + `receipt.at` + `completeOperation` 的 `now`。`exec1` 用于 `begin` 的 `createdAt/updatedAt` 与 replay pending 的 TTL 计龄。
   - **注意**：`cancel` 的 `exec2` 只用于时间戳（无 start/fireAt 重验）；`update` 仅时间字段被触及时重验（见上）。
4. **`referenceNow` 与 TTL / 时间戳无关**：`getCalendarOperation` / `reconcileCalendarOperation` 的 TTL 计龄、`verifiedAt` 只用可信 `deps.clock`；`input.now` / `input.referenceNow` / `input.timeZone` / `input.pendingTtlMs` **全部忽略、不再报 400**（`:59-60,841-899,929-930,946-949`）。
5. **TTL 覆盖仅服务端 / 测试**：`deps.pendingTtlMs` 可覆盖（`resolvePendingTtl :397-400`）；请求 `input.pendingTtlMs` / `rawAction.pendingTtlMs` **一律忽略**（`resolveDeps :263-266`；header `:11`）。
6. **`requestHash` 精确范围（以 `requestHashOf` 调用点为准；header :15-16 只是概括）**：只排除**顶层** `now` / `referenceNow` / `pendingTtlMs` / `deps`（不进入 hash）；各动作的实际字段如下：
   - **create**（`:1115-1121`）：`{ v, kind:'calendar.create', actor, input: input.input 整体, timeZone: hashTimeZone(input.timeZone) }` —— **`input.input` 整个对象参与**（其中任何嵌套字段，包括用户数据里名为 `now` 的键，原样参与；只有顶层 `now`/`referenceNow`/`pendingTtlMs`/`deps` 被排除）；
   - **update**（`:1305-1312`）：`{ v, kind:'calendar.update', actor, id, patch, expectedVersion, timeZone: hashTimeZone(input.timeZone) }`；
   - **cancel**（`:1549-1555`）：`{ v, kind:'calendar.cancel', actor, id, expectedVersion }` —— **不含 `timeZone`**（也不含顶层 `now`/`referenceNow`/`pendingTtlMs`/`deps`）。
   同 key 同上述业务字段的请求指纹稳定；顶层时钟 / TTL / deps 差异不影响 replay 指纹。
7. **测试注入**：`deps.clock` 支持函数 / `{nowMs}` / `{now}` / `{nowIso}`，旧 `deps.now` 函数兼容；生产默认系统时钟；测试可冻结 / 推进以覆盖 TTL / 慢执行竞态。**本文不写死测试结果 / 数字**。

### 3.2 一次写操作的最终时序

```text
1. 入参：referenceNow（可选；兼容 input.now）+ timeZone + 动作载荷
2. exec1 = sampleExecutionNow(deps)（只可信 clock；后续 begin 的 now 与初校验都用它）
3. validateTimeZoneStrict(timeZone, exec1.ms)；resolveReferenceNow(input, timeZone) 仅做形状/时区校验
   任一非法 → 400（NOW_INVALID / TIMEZONE_INVALID）；此步尚未 requestHash / beginOperation，不写账本
4. requestHash = requestHashOf(...)（按动作；字段范围见 §3.1 规则 6）
5. beginOperation(now=exec1.iso)：新请求 → pending；同 key 同 hash 重放 → 直接返回原结果（不再校验/不写）
6. 初校验：timeContract.validateNewSchedule / validateSchedulePatch，now=exec1.ms；start/fireAt 以 exec1 裁决
7. 提交前：exec2 = sampleExecutionNow(deps)（新鲜可信）；用 exec2 重验（create 全部；update 仅时间字段被触及；cancel 无时间约束）
   失败 → ledger failed(now=exec2.iso)，不写库、无 effect（若账本已因 TTL 为 unknown 则保持 unknown）
8. 业务写入（eventStore，now=exec2.iso，operation={id,action}）：同一 SQL 写 provenance + 060 触发器写 effect
   + eventStore 同事务 INSERT OR IGNORE 兜底 effect（触发器被暂存/缺失时）
9. 只读回读：scheduleEventState / 字段 / 版本（cancel 另读 getScheduleEvent==null）→ 再回读 getScheduleOperationEffect
   核对 entityId / action / resultingVersion（缺失/不符/抛错 → UNKNOWN）
10. 回执 receipt.at=exec2.iso；completeOperation(now=exec2.iso)
```

> 顺序要点：**exec1 采样 → timeZone 校验 → `resolveReferenceNow`（非法 400，均在 requestHash / beginOperation 之前）→ requestHash → beginOperation(pending) → timeContract 初校验 → exec2 新鲜重验 → 写库 / effect → 回读 → complete**。`referenceNow` 的校验不晚于 `beginOperation`，更不在写库 / 记账本之后；`beginOperation` 也不先于 `timeZone` / `referenceNow` 校验。

## 4. 原子操作凭证（migration 060 + eventStore + effect 回读）

### 4.1 迁移 060（已随 `230c735d` 合入）

- `tomorrow_schedule_events` 增加可空列（旧行 NULL）：**`operation_id TEXT`**、**`operation_action TEXT`**（`create` / `update` / `cancel`）；标识最近一次业务写入所属 operation 与该次动作。
- **`tomorrow_calendar_operation_effects`**：`operation_id TEXT PRIMARY KEY`、`entity_id TEXT NOT NULL`、`action TEXT NOT NULL CHECK (action IN ('create','update','cancel'))`、`resulting_version INTEGER NOT NULL`、`created_at TEXT NOT NULL`；索引 `(entity_id, created_at)`；**无 owner_id 列**（operationId 为全局主键；调用方先由 owner 限定的 ledger 记录确认归属，再按 operationId 读 effect）。
- 触发器（同一 SQL 语句 / 同一事务）：
  - `trg_tomorrow_schedule_events_effect_insert`（`AFTER INSERT ON tomorrow_schedule_events`）：`NEW.operation_id` 非空且 `trim` 非空、`NEW.operation_action ∈ (create,update,cancel)` → `INSERT OR IGNORE` `(operation_id=NEW.operation_id, entity_id=NEW.id, action=NEW.operation_action, resulting_version=COALESCE(NEW.version,1), created_at=NEW.updated_at)`；
  - `trg_tomorrow_schedule_events_effect_update`（`AFTER UPDATE OF operation_id ON tomorrow_schedule_events`）：同 WHEN / 同 `INSERT OR IGNORE`；**仅当 UPDATE 的 SET 包含 `operation_id`** 才触发。
  - 业务事务回滚时 effect 一并回滚；提交后 effect 必在（不依赖 ledger 状态 / 口头回执）。
- **`tomorrow_operation_verifications`**：`operation_id TEXT PRIMARY KEY`、`owner_id TEXT NOT NULL`、`verdict TEXT NOT NULL CHECK IN ('confirmed_committed','confirmed_not_committed')`、`entity_id TEXT`、`resulting_version INTEGER`、`current_state TEXT`、`current_version INTEGER`、`verified_at TEXT NOT NULL`、`evidence_json TEXT NOT NULL`；同一 operation 多处核实由 `saveOperationVerification` 覆盖为最新（`ON CONFLICT(operation_id) DO UPDATE`；不保留旧核实历史）。

#### 4.1.1 060 down 事务化（`server/data/migrations/down/060_operation_effects.down.sql`）

- **整段在单个 `BEGIN; … COMMIT;` 中**（SQLite DDL 可事务化）；固定顺序：`DROP TRIGGER` 两个触发器 → `DROP INDEX` → `DROP TABLE` `tomorrow_calendar_operation_effects` → `DROP TABLE` `tomorrow_operation_verifications` → `ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_action` → `DROP COLUMN operation_id` → `DELETE FROM schema_migrations WHERE version='060_operation_effects.sql'` → `COMMIT`。触发器必须先删再删列；登记行删除在最后、与 COMMIT 同事务。
- **失败语义**：任一步失败 → 事务保持未提交，调用方在同一连接执行 `ROLLBACK`（或直接关闭连接，未提交事务自动回滚）即完全恢复原状态，修复后**重跑本脚本**即可；不会留下「列在表没了 / 表在列没了 / 登记行已删」的半回滚。脚本**非幂等**（SQLite 无 `DROP COLUMN IF EXISTS`），只在确认 `operation_id` 列仍存在时执行一次；不要在多语句中间自行 `COMMIT` 或套外层事务。
- 成功回滚会**永久删除**两表、两触发器、索引与 `operation_id` / `operation_action` 两列（`tomorrow_schedule_events` 行本身保留）；线上回滚前停写并备份 `app.sqlite`。
- B5 已加 down 事务化回归测试（实现侧）；本文件不写测试数字。

### 4.2 eventStore 最终行为（`eventStore.js`，315 行版）

- `insertScheduleEvent(actor, value, { now, operation })`（`:162-189`）：`operation` 可选 `{id, action}`；insert 只接受 `action='create'`（否则抛 `invalid_operation_action`）；传入 operation 但表缺 `operation_id/operation_action` 列 → 抛 `operation_provenance_unavailable`（不降级为 legacy 写）；同一 `INSERT` 写 provenance；`withTx` 内写行 + 060 触发器写 effect + **`ensureOperationEffect` 同事务 `INSERT OR IGNORE` 兜底**（`:103-107`）。**B5 fail-closed**：`ensureOperationEffect` **不再「仅表存在才执行」**——provenance 列存在而 effect 表缺失（060 半回滚 / 损坏）→ 抛 `operation_effect_table_missing`，`withTx` 回滚业务写，kernel 捕获 → `WRITE_THREW` / UNKNOWN（绝不提交「有业务行、无原子凭证」）；触发器被暂存 / 缺失但表在 → `INSERT OR IGNORE` 补写、主键冲突忽略；`now` 即 `exec2.iso` 写入 `created_at/updated_at/effect.created_at`；返回 `getScheduleEvent`。
- `updateScheduleEvent(actor, id, patch, options)`（`:197-266`）：`options.operation` 校验 `action='update'`；缺 provenance 列 → `{ok:false, code:'provenance_unavailable'}`（不写库）；UPDATE 的 SET 必须显式包含 `operation_id`（另有 `operation_action`、`version`、`updated_at`）才会触发 `AFTER UPDATE OF operation_id`；同事务 `ensureOperationEffect(..., resultingVersion=nextVersion, createdAt=at)`；**provenance 列在而 effect 表缺失** → `ensureOperationEffect` 在 `withTx` 内抛 `operation_effect_table_missing` → 业务 UPDATE 回滚；kernel 捕获 → `WRITE_THREW` / UNKNOWN；无 patch 字段（`changed:false`）不写库、不产生 effect。
- `softDeleteScheduleEvent(actor, id, options)`（`:270-315`）：`options.operation` 校验 `action='cancel'`；缺 provenance 列 → `{ok:false, code:'provenance_unavailable'}`；同一 UPDATE 同时 SET `deleted_at`、`updated_at`、`version`、`operation_id`、`operation_action='cancel'`；同事务 `ensureOperationEffect`（`resultingVersion=nextVersion`）；provenance 列在而 effect 表缺失 → 抛 `operation_effect_table_missing` → 事务回滚、kernel `WRITE_THREW` / UNKNOWN。
- 旧调用不传 `operation`：行为与之前一致（header `:24-26`）；不引用 `operation_id/operation_action` 等新列；legacy update 不改写 provenance 列、不触发 `AFTER UPDATE OF operation_id`；旧行 provenance NULL；不产生 effect。
- **版本 / 旧表兼容 / fail-closed（B5 最终）**：
  - eventStore 仅在 `PRAGMA` 确认存在 `version` 列时读写 version（header `:13-15`；`hasVersionColumn :59-71`；版本读写范围见 315 行版 `:162-189,197-266,270-315`）；旧表无 version 列的测试走旧调用（不传 operation / expectedVersion）时行为不变、不引用新列；060 触发器的 `COALESCE(NEW.version,1)` 是 version 列存在但值 NULL 的兜底（059 默认 1），无 version 列的旧表测试不走带 operation 的 kernel 写路径。
  - **仅当 `schedule_events` 既无 provenance 列（`operation_id` / `operation_action` 任一都不存在）且无 effect 表（未迁移 060）时，旧库路径才按 legacy 处理**：无 operation 的旧调用照旧；带 operation 的 insert 抛 `operation_provenance_unavailable`、update / softDelete 返回 `{ok:false, code:'provenance_unavailable'}`（内核按 UNKNOWN 处理）。
  - **provenance 列存在（任一）而 effect 表缺失**（060 半回滚 / 损坏）→ 不再「跳过 / 视为无 effect」：写路径 `ensureOperationEffect` 抛 `operation_effect_table_missing` → 业务写事务回滚 → kernel 捕获为 `WRITE_THREW` / UNKNOWN；读路径 `getScheduleOperationEffect` 抛同错（见下）。
  - **不再有「060 未迁移旧库 `ensureOperationEffect` 跳过」的旧口径**：旧库无 provenance 列时在到达 `ensureOperationEffect` 之前已按上面的旧逻辑拒绝；provenance 列在而表缺则直接 throw。
- `getScheduleOperationEffect(operationId)`（`:116-135`）：只读 effect 表。
  - effect 表存在：有行 → 返回 `{operationId, entityId, action, resultingVersion, createdAt}`；无行 / 空 opId → `null`；存储故障抛出（fail-closed）。
  - effect 表缺失：若 `schedule_events` 存在任一 provenance 列（`operation_id` 或 `operation_action`）→ **抛 `operation_effect_table_missing`**；仅当旧库既无 provenance 列又无 effect 表 → 返回 `null` 兼容旧表。
  - 影响：kernel 写后回读 `readAndVerifyEffect` 捕获 throw → `READBACK_EFFECT_THREW` → UNKNOWN；`reconcileCalendarOperation` 读 effect 捕获 throw → `STORAGE_ERROR` 503 且**不写核实**（不把缺表 / 损坏误判为 `confirmed_not_committed`）。

### 4.3 kernel 写后 effect 回读（`readAndVerifyEffect`，`calendarKernel.js:787-808`）

- 在业务写 + `scheduleEventState` / 字段 / 版本回读之后，调用 `deps.store.getScheduleOperationEffect(operationId)`：
  - 读取抛错 → `READBACK_EFFECT_THREW` → UNKNOWN；
  - 无 effect → `READBACK_EFFECT_MISSING` → UNKNOWN；
  - `effect.entityId !== 预期 entityId` / `effect.action !== 预期 action` / `Number(effect.resultingVersion) !== 预期 resultingVersion` → `READBACK_EFFECT_MISMATCH` → UNKNOWN。
- 预期值：create `{entityId: 新 id, action:'create', resultingVersion:1}`（`:1256`）；update `{entityId:id, action:'update', resultingVersion: expectedVersion+1}`（`:1497-1499`）；cancel `{entityId:id, action:'cancel', resultingVersion: expectedVersion+1}`（`:1647`）。
- 回读失败 / 不符：`completeUnknown`（账本 unknown 终态；不自动重试）；业务行 / effect 可能已提交 → 后续由 `reconcileCalendarOperation` 以 effect 证实为 `confirmed_committed`。
- 同事务兜底与触发器：正常由 060 触发器先写同主键同值 effect；eventStore 的 `INSERT OR IGNORE` 只在触发器被暂存 / 缺失或 effect 表存在但行缺失时补写；effect 首写生效、重复写不覆盖；同 key 不重复执行仍由 ledger 终态 / 幂等保证（不是靠 effect 主键拒绝第二次业务写）。

### 4.4 legacy 边界

- legacy 写入 = 不传 `operation` 的旧调用 / HTTP / 旧规则链 / 旧工具；不写 provenance，不产生 effect；迁移前旧行 `operation_id/operation_action` 为 NULL，不补造 effect。
- 验收覆盖：legacy insert / update / delete 不产生 effect；legacy update 不会因旧行已有 `operation_id` 而误触发（触发器 `AFTER UPDATE OF operation_id` 仅在本次 SET 含该列时运行）；kernel 的 update / cancel 在同一语句同时 SET `operation_id` + `operation_action`。

## 5. UNKNOWN 核实 / verification 最终实现

### 5.1 原则与记录结构

1. **原始 ledger 的 `unknown` 保持不可变**：`operationLedger.js:13-16,320-366`；`reconcileCalendarOperation` 不把 unknown 改成 succeeded/failed；不调用 `completeOperation` 改终态（唯一 ledger 写是 pending→unknown 的 TTL 收敛）。
2. **独立 verification 表 `tomorrow_operation_verifications`**（060）：`operation_id` 主键、`owner_id`、`verdict`、`entity_id`、`resulting_version`、`current_state`、`current_version`、`verified_at`、`evidence_json`；每 operation 一条最新记录（覆盖）。
3. **verification API（`operationLedger.js:387-451`）**：
   - `getOperationVerification(actor, operationId)` → `verificationRecord | null`；无记录 / 非本 owner / 入参非法 → null；存储故障 / evidence 损坏抛出（fail-closed）。
   - `saveOperationVerification({ actor, operationId, verdict, entityId?, resultingVersion?, currentState?, currentVersion?, verifiedAt, evidence? })` → `{ok:true, record}` 或 `{ok:false, code}`；先按 owner 查 ledger（不存在 / 跨 owner → `not_found`）；`ON CONFLICT(operation_id) DO UPDATE` **覆盖为最新**；`verifiedAt` 必填；`evidence` 必须可 JSON 序列化。
   - `verificationRecord` 形状：`{ id, operationId, actor, ownerId, verdict, entityId, resultingVersion, currentState, currentVersion, verifiedAt, evidence }`（`operationLedger.js:42-45`）。
4. **`getCalendarOperation` 返回 `verification`**；不回写 / 不伪装 ledger 字段。

### 5.2 `getCalendarOperation` 最终行为（`calendarKernel.js:841-899`）

- 返回：`{ ok:true, status, operationId, receipt, result, record, verification }`；`verification` 为最新独立核实记录或 **`null`**（无核实 / 未核实）；`status` 保持 ledger 原状态（unknown 不因核实改 succeeded）。
- **入参忽略**：`input.now` / `input.referenceNow` / `input.timeZone` / `input.pendingTtlMs` **全部忽略，不再报 400**；不参与任何时间戳或 TTL。
- 入参校验仍需：`actor` 必填、`operationId` 必填（缺失 → 400 `INVALID_INPUT`）；非对象等入参错误照旧。
- 无记录 / 非本 owner → `NOT_FOUND` 404。
- 账本读失败 → `STORAGE_ERROR` 503（fail-closed）。
- **pending 过期副作用**：读到 pending 且可信 `executionNow − record.updatedAt > ttl`（`ttl = deps.pendingTtlMs ?? 30_000`）→ 调 `completeOperation({actor, operationId, status:'unknown', result:{ok:false,code:'OPERATION_UNKNOWN',cause:'OPERATION_EXPIRED'}, error:{code:'OPERATION_EXPIRED',message}, now: exec.iso})`；重读：
  - 已落 unknown / 其他终态 → 返回账本实际记录（`status` 为 unknown 等）与 verification；
  - 账本写失败 / 仍 pending → **逻辑视图按过期 unknown 返回**（`status:'unknown'`、`receipt:null`、`result:{ok:false,code:'OPERATION_UNKNOWN',cause:'OPERATION_EXPIRED'}`、`record` 为最新可读记录；`verification` 照常读）；后续调用继续尝试收敛；不把 pending 当可重试执行。
- 未过期 pending → 返回 pending 视图 + verification（可能 null）。
- **verification 读故障 fail-closed**：`readVerificationSafe` 抛错 / 返回失败 → `STORAGE_ERROR` 503（不伪装成未核实）；该规则对 pending / unknown / 逻辑 unknown 路径都适用（`:882-883`）。
- 可信时钟不可用 → `STORAGE_ERROR` 503（`:855-856`）。
- `getCalendarOperation` 不自动 reconcile / 不写核实；只做上述 pending TTL 收敛（账本写）+ 读 verification。

### 5.3 `reconcileCalendarOperation({actor, operationId}, deps?)` 最终行为（`:938-1084`）

- 只读业务 + 写独立核实记录（`saveOperationVerification`）；**绝不调用写 store / 不重试业务写 / 不改写 ledger 的 status/result/error**。唯一允许的 ledger 写是 pending 过期收敛为 unknown（`OPERATION_EXPIRED`，now=可信 exec.iso）。
- 入参仅 `{actor, operationId}`（+ 可选 deps）；`input.now` / `input.referenceNow` / `input.pendingTtlMs` 不读取；`actor`/`operationId` 非空校验（非法 → 400）。
- 可信时钟不可用 → `STORAGE_ERROR` 503；账本读失败 → 503；无记录 / 非本 owner → **`NOT_FOUND` 404**（不泄漏任何信息）。
- 状态分支（最终）：

| ledger 状态 | 行为 / 返回 |
|---|---|
| `pending` 未过期（可信计龄 ≤ TTL） | **不判 not_committed、不写核实**；返回**恰好 5 键失败**：`{ok:false, code:'OPERATION_PENDING', message, status:409, retryable:true}`（`failure()` 固定 5 键） |
| `pending` 已过期（> TTL） | 先 `completeOperation(unknown, OPERATION_EXPIRED, now=exec.iso)`（仅账本）；重读后：若已 unknown → 进入 unknown 核实；若变成其他终态 → 按非 unknown 返回；若仍 pending / 读失败 → `STORAGE_ERROR` 503 retryable:true，**不判 not_committed、不写核实**（`:966-984`） |
| `succeeded` / `failed` / `cancelled` | **不写新核实**；只读已有 verification（读失败 → STORAGE_ERROR 503）；返回 `{ok:true, status, operationId, verdict:<已有核实 verdict 或 null>, receipt, result, verification:<已有或 null>, record}`（`reconcileResultView :912-925`） |
| `unknown` | 进入核实（§5.4）；读 effect / 写 verification；原始 ledger unknown 保持；返回 `{ok:true, status:'unknown', operationId, verdict, receipt, result, verification:<最新记录>, record}`；`record` 保持 ledger 原字段（`status:'unknown'`） |
| 读 effect / 写 verification 失败 | fail-closed：读 effect 抛错 → `STORAGE_ERROR` 503 且**不写核实**；`saveOperationVerification` 失败 → `not_found`→404、`storage_busy`→`STORAGE_BUSY` 503、其余 `STORAGE_ERROR` 503（不凭读不到判 not_committed） |
| 读当前业务现状（`scheduleEventState`）异常（仅 effect 存在时） | **不降级 verdict**：仍 `confirmed_committed`。精确区分：① **抛错** → `currentState=null`、`currentVersion=null`、`entityMissing=true`，并在 evidence 记 `currentStateReadError`；② **返回 `{state:'missing',event:null}`** → `currentState='missing'`、`currentVersion=null`、`entityMissing=true`，**无** `currentStateReadError`；③ **返回 `null` / 非对象** → `currentState=null`、`entityMissing=true`，**无** `currentStateReadError`（`calendarKernel.js:1010-1048`）；仍正常写 verification |
| 无记录 / 跨 owner | 404 `NOT_FOUND`（`saveOperationVerification` 自身也以 owner ledger 校验并返回 `not_found`） |

- 允许写的范围：① `saveOperationVerification`；② 过期 pending → unknown 的 ledger 收敛。**禁止**：任何事件 / 任务 / 通知业务写；调用 `insertScheduleEvent` / `updateScheduleEvent` / `softDeleteScheduleEvent`；调用任何写 kernel 动作；`completeOperation` 写 succeeded/failed/cancelled；通知 / 推送；自动重试。
- pending 未到期时返回的 `OPERATION_PENDING` 是固定 5 键失败形状；reconcile 成功返回为 `reconcileResultView` 8 键（`ok,status,operationId,verdict,receipt,result,verification,record`）。

### 5.4 `unknown` 核实判定与 evidence 最终形状

1. **读 effect**（`deps.store.getScheduleOperationEffect(operationId)`；读失败 → 503，不写核实）。
2. **有 effect → `verdict='confirmed_committed'`**：
   - `entityId`（effect.entityId 非空字符串，否则 null）、`resultingVersion`（安全整数 ≥0，否则 null）；
   - 以 `scheduleEventState(actor, entityId)` 只读当前业务现状（**仅当调用抛错**时记 `currentStateReadError`；不影响 verdict）：
     - `currentState` = `'active' | 'deleted' | 'missing'`（取自 `state.state`；`scheduleEventState` 返回 `{state:'missing',event:null}` 时即 `'missing'`；**返回 null / 非对象时 `currentState=null`**）；
     - `currentVersion` = 当前 event.version（若无 event 则 null）；
     - `entityMissing = currentState === 'missing' || currentState === null`；
     - `currentChanged = currentVersion !== null && resultingVersion !== null && currentVersion !== resultingVersion`；
     - **`currentStateReadError` 仅在 `scheduleEventState` 抛错时出现**（此时 currentState=null、currentVersion=null、entityMissing=true）；返回 `null` / 非对象时 currentState=null、entityMissing=true 但**不**记 `currentStateReadError`；返回 `missing` 时 currentState='missing'、entityMissing=true 也不记；
     - 即使实体后来被改 / 被软删 / 缺失 / 读取抛错，仍 `confirmed_committed`；只影响 currentState / currentVersion / currentChanged / entityMissing / note。
   - **`evidence`（committed 最终形状）**：

```text
{
  type: 'operation_effect',
  source: 'tomorrow_calendar_operation_effects',
  operationId,
  entityId, action, resultingVersion, createdAt,     // 扁平
  effect: { entityId, action, resultingVersion, createdAt }, // 嵌套快照
  currentState, currentVersion,
  currentChanged, entityMissing,
  ...(currentStateReadError ? { currentStateReadError } : {}),
  note                                                 // 说明当前状态 / 是否后改 / 是否缺失，不影响 verdict
}
```

   - `note` 口径：实体缺失 / 不可读（`entityMissing`）→「effect 存在，业务已提交；当前实体缺失 / 状态不可读，不影响 confirmed_committed」；`deleted` 且版本未变 → 已软删不影响；`currentChanged` → 后续已修改 / 删除（resultingVersion≠currentVersion）不影响；否则 active 且版本一致。`currentStateReadError` 只在 `scheduleEventState` 抛错时出现；返回 `null` 只表现为 `currentState=null` / `entityMissing=true`。
3. **无 effect → `verdict='confirmed_not_committed'`**：
   - `entityId / resultingVersion / currentState / currentVersion = null`；不读业务现状（不靠标题 / start / 当前不存在推断）；
   - **`evidence` 最终形状**：

```text
{
  type: 'no_effect',
  source: 'tomorrow_calendar_operation_effects',
  operationId,
  checkedAt: '<exec.iso>',
  note: '截至 verifiedAt 该 operationId 在原子凭证表无记录（无 effect）；按同事务原子凭证语义判定该 operation 的业务写入未提交；不推断 legacy 写入，不自动重试'
}
```

   - 只有无 effect 的 unknown 才判 `confirmed_not_committed`；legacy 写入不属于该 operation，不参与判定。
4. **写入核实**：`saveOperationVerification({actor, operationId, verdict, entityId, resultingVersion, currentState, currentVersion, verifiedAt: exec.iso, evidence})`；成功返回其 `record` 作为最新 verification；失败按 §5.3 处理（不谎报已核实）。
5. **迟到 effect / 慢执行竞态**：先核实为 `confirmed_not_committed` 后，迟到 effect 出现；再次 reconcile 读到 effect → `confirmed_committed`，由 `saveOperationVerification` **覆盖为最新**（060 表每 op 一条，不保留旧核实历史；需要审计历史由调用方 / 日志另存）。`confirmed_not_committed` 是「截至 verifiedAt 无 effect」；不自动重试。
6. **不降级**：effect 一旦存在，后续核实始终 `confirmed_committed`（无论实体被改 / 删 / missing / 读失败）。

### 5.5 返回形状汇总（最终）

```text
getCalendarOperation 成功:
{ ok:true, status:<ledger status>, operationId, receipt:<object|null>, result:<object|null>, record:<ledger record>, verification:<verificationRecord|null> }
// pending 过期且 ledger 收敛失败时：status:'unknown', receipt:null, result:{ok:false,code:'OPERATION_UNKNOWN',cause:'OPERATION_EXPIRED'}, record:<最新记录>, verification:<...>

reconcileCalendarOperation：
- pending 未到期: 恰好 { ok:false, code:'OPERATION_PENDING', message, status:409, retryable:true }
- 成功（任意非失败终态）：{ ok:true, status, operationId, verdict, receipt, result, verification, record }
- 失败: 固定 5 键 failure（NOT_FOUND 404 / STORAGE_ERROR 503 / STORAGE_BUSY 503 / INVALID_INPUT 400）
```

`verificationRecord` 字段：`{ id, operationId, actor, ownerId, verdict, entityId, resultingVersion, currentState, currentVersion, verifiedAt, evidence }`。

## 6. TTL 30s 与竞态（最终）

### 6.1 TTL 规则

- `PENDING_TTL_MS = 30_000`（`calendarKernel.js:119`）；只对 `pending` 有效；终态不受 TTL 影响。
- 计龄：`可信 executionNow − record.updatedAt`；`updatedAt` 由可信时钟写入；无法解析 → 视为无法证明存活（`pendingAgeExpired :403-407` 返回 true）。
- TTL 覆盖：`deps.pendingTtlMs`（服务端 / 测试依赖注入，`resolvePendingTtl :397-400`）；请求 `input.pendingTtlMs` / `rawAction.pendingTtlMs` **忽略**。
- 到期收敛：`completeOperation({status:'unknown', result:{ok:false,code:'OPERATION_UNKNOWN',cause:'OPERATION_EXPIRED'}, error:{code:'OPERATION_EXPIRED',message}, now: 可信 exec.iso})`；`getCalendarOperation` 与 `reconcileCalendarOperation` 同规则。
- `getCalendarOperation` 逻辑视图：收敛写失败仍返回 expired unknown 视图（保留原记录后续再试）；`reconcileCalendarOperation` 收敛失败则 503、不判 not_committed、不写核实。
- `getCalendarOperation` / update / create 的 replay pending：`updatedAt` 用可信 `exec1` 计龄；未到期 → `OPERATION_PENDING` 409 retryable:true；到期 → unknown(OPERATION_EXPIRED)，同 key 不重新执行（header `:18-20`）。

### 6.2 竞态 / 场景表（最终行为）

| 场景 | 账本 | effect | getCalendarOperation | reconcile / verification |
|---|---|---|---|---|
| 正常成功（TTL 内） | pending → succeeded | 有（同 SQL 事务） | succeeded；verification 可 null | 非 unknown，不写新核实；返回当前记录（已有核实原样或 null） |
| 校验 / 版本冲突 / not found（未写业务） | pending → failed | 无 | failed；verification null | 非 unknown，不写新核实 |
| 执行器抛错但业务未提交 | pending → unknown（`completeUnknown`） | 无 | unknown；verification 初始 null | 无 effect → `confirmed_not_committed` |
| 业务已提交但 `completeOperation(succeeded)` 失败 / 崩溃 | 停 pending/unknown；无 succeeded | 有 | 过期后 unknown；或重放 pending → 到期 unknown | 有 effect → `confirmed_committed`（即使实体后改 / 删） |
| pending 未到期 | pending | 无（可能尚未写） | pending（不判 not_committed）；verification null | 返回 5 键 `OPERATION_PENDING` 409 retryable:true；不写核实 |
| 慢执行超过 30s，TTL 先收敛 | pending → unknown（TTL） | 暂无（尚未提交） | unknown | 若先核实：无 effect → `confirmed_not_committed`（截至 verifiedAt） |
| 上述慢执行随后迟到提交（已通过 exec2 新鲜重校验） | 保持 unknown（终态不可改；complete 可能 terminal_conflict） | **有**（同 SQL 事务） | unknown；同 key 不重放执行 | 再次 reconcile → `confirmed_committed`，**覆盖最新核实**（060 表不保留旧核实历史）；同 key 不重复执行 |
| 迟到提交后实体又被改 / 删 / 缺失 | 保持 unknown | 有（旧 operation effect 仍在） | unknown | `confirmed_committed`；`evidence.currentState/currentVersion/currentChanged/entityMissing` 说明；**不降级** |
| 同 key 重放（TTL 内） | pending → `OPERATION_PENDING`（不重写） | 无新增 | pending | 未到期不判 not_committed；返回 pending |
| 同 key 重放（已终态） | 原终态 | 不变 | 原状态 | 非 unknown 不写新核实；unknown 才核实；不重新执行 |
| 跨 owner / 不存在 | — | — | 404 NOT_FOUND | 404 NOT_FOUND；不泄漏 |
| 写后 effect 缺失 / entityId / action / resultingVersion 不符（写路径回读） | 记 unknown（`READBACK_EFFECT_MISSING` / `_MISMATCH`） | 缺失或不一致 | unknown | unknown 才核实：reconcile 按 effect 表实际记录判定（`isPlainObject(effect)` 有 → `confirmed_committed`、无 → `confirmed_not_committed`）；写路径核对不一致已记 UNKNOWN，reconcile 不重试业务写 |

### 6.3 慢执行 / TTL 竞态顺序要求

1. 执行器在业务写入前采新鲜可信 `exec2` 并重校验（create 全部时间；update 仅触及时间字段；cancel 无时间约束）；失败 → 不写、不产生 effect，账本记 failed（若账本已被 TTL 收敛 unknown，则保持 unknown，不覆盖）。
2. 重校验通过 → 业务写 + provenance + effect 同 SQL 事务；完整回读 + effect 核对；`completeOperation(succeeded)` 若因账本已 unknown 返回 terminal_conflict，不改写 unknown；迟到 effect 可被后续 reconcile 证实。
3. 已 unknown 的同 key 重试永远不重新执行（ledger 终态 + 幂等键；`replayFromRecord` 返回原 unknown）。
4. 迟到 effect 后只允许通过新的 verification 记录修正核实结论（覆盖最新）；原 ledger unknown 保留；不触发通知 / 重建 / 补偿。

## 7. API / 命名（最终对齐）

| 名称 | 状态 | 说明 |
|---|---|---|
| `beginOperation` / `completeOperation` / `getOperation` / `findOperationByIdempotency` | 已实现（Phase 1，058） | `operationLedger.js:265-385`；外部语义未改 |
| `getOperationVerification` / `saveOperationVerification`；`OPERATION_EFFECTS_TABLE` / `OPERATION_VERIFICATIONS_TABLE` / `OPERATION_VERIFICATION_VERDICTS` | 已随 `230c735d` 合入（1.5A） | `operationLedger.js:56-61,387-451`；表 `tomorrow_operation_verifications`（每 op 最新覆盖） |
| `createCalendarItem` / `updateCalendarItem` / `cancelCalendarItem` / `getCalendarOperation` / `executeCalendarActions` | 已实现；1.5A 扩展 | `getCalendarOperation` 返回 `verification`；`calendarKernel.js:841-899` |
| `reconcileCalendarOperation(input, deps?)` | **已实现（1.5A，最终名）** | `calendarKernel.js:938-1084`；见 §5.3–§5.5 |
| `referenceNow` / `executionNow` / `deps.clock` | **最终行为**（非 API 参数名 `executionNow`；`executionNow` 是内部可信时钟概念） | `input.referenceNow` 优先、兼容 `input.now`，仅形状 / 时区校验；可信时钟由 `deps.clock` / `deps.now` 注入；`sampleExecutionNow` 采样；无 `input.executionNow` 入参 |
| `deps.clock` 形态 | 最终：函数 / `{nowMs}` / `{now}` / `{nowIso}`；兼容旧 `deps.now` 函数 | `resolveDeps :253-262`；`deps.pendingTtlMs` 仅服务端 / 测试；`input.pendingTtlMs`、`rawAction.pendingTtlMs` 忽略 |
| eventStore：`insertScheduleEvent(...,{operation})` / `updateScheduleEvent(...,{operation})` / `softDeleteScheduleEvent(...,{operation})` / `getScheduleOperationEffect(operationId)` / `SCHEDULE_OPERATION_EFFECTS_TABLE` | 已随 `230c735d` 合入（1.5A；B5 fail-closed） | `eventStore.js:34,103-135,162-189,197-266,270-315`（315 行版）；`operation:{id,action}`；同事务 `INSERT OR IGNORE` 兜底；provenance 列在而 effect 表缺 → `operation_effect_table_missing` throw / 事务回滚；旧调用不传 operation 不引用新列 |
| 060：`tomorrow_schedule_events.operation_id` / `.operation_action`；`tomorrow_calendar_operation_effects`（`operation_id, entity_id, action, resulting_version, created_at`）；`tomorrow_operation_verifications`（9 列，PK`operation_id`） | 已随 `230c735d` 合入 | `server/data/migrations/060_operation_effects.sql`；两表 + 两触发器；effect 无 owner_id、无 INSERT OR IGNORE 冲突拒绝；verification 每 op 一条最新（覆盖） |
| `PENDING_TTL_MS = 30_000` | 已实现 | `calendarKernel.js:119`；TTL 只用可信时钟；覆盖仅 `deps.pendingTtlMs` |
| 旧表无 `version` 列 / 060 未迁移兼容 | eventStore `PRAGMA` 检测列；旧调用（不传 operation / expectedVersion）不引用新列、行为不变；旧库既无 provenance 列又无 effect 表才按 legacy / `getScheduleOperationEffect → null`；带 operation 缺 provenance 列（insert 抛 `operation_provenance_unavailable`、update/softDelete 返回 `provenance_unavailable`）；`COALESCE(NEW.version,1)` 是 version 列为 NULL 的兜底（无 version 列的旧表测试不走带 operation 的 kernel 写） | `eventStore.js:13-15,59-71,162-189,197-266,270-315`（315 行版）；060 触发器 `resulting_version` |
| B5 fail-closed（060 半回滚：provenance 在而 effect 表缺） | 写路径 `ensureOperationEffect` 抛 `operation_effect_table_missing` → `withTx` 回滚业务写 → kernel `WRITE_THREW` / UNKNOWN；读路径 `getScheduleOperationEffect` 抛同错（kernel 回读 `READBACK_EFFECT_THREW` / UNKNOWN；reconcile `STORAGE_ERROR` 503 且不写核实）；仅旧库既无 provenance 列又无 effect 表才返回 null；**不再「仅表存在 / 跳过」** | `eventStore.js:103-107,116-135`；`calendarKernel.js:787-808,993-996` |

> 以上均为最终实现口径；若 kernel-dev 后续再有改动，以实际代码与 Lead 复核为准。

## 8. 复审 / E2E 检查清单（实现已落地；结果待复审 / E2E / Lead 实跑）

> 以下检查项描述最终行为；**本任务未运行测试、未写通过结论**。最终测试数字 / 结果由 Lead 实跑确认。

**双时钟 / referenceNow**

- [ ] 写操作顺序：`exec1` 采样 → `validateTimeZoneStrict` → `resolveReferenceNow` → `requestHash` → `beginOperation`（pending）→ `timeContract` 初校验 → `exec2` 新鲜重验 → 写库 / effect。`input.referenceNow` 与 `input.now` 非法（格式 / 时区）→ 400 `NOW_INVALID` / `TIMEZONE_INVALID`，发生在 `requestHash` / `beginOperation` 之前（不写账本）；合法值不改变 start/fireAt 合法性、TTL、账本 / 事件 / receipt.at / verification 时间。
- [ ] `input.now` 过去 / 未来 / 极端值不改变 pending 过期、账本时间、事件时间、receipt.at、verifiedAt；TTL 只由 `deps.clock`（及 `deps.pendingTtlMs` 服务端 / 测试覆盖）决定；`input.pendingTtlMs` / `rawAction.pendingTtlMs` 被忽略；过期判定为 `now - updatedAt > ttl`（等于 TTL 时仍未过期）。
- [ ] `deps.clock` 函数 / `{nowMs}` / `{now}` / `{nowIso}` 与旧 `deps.now` 函数均被接受；`deps.pendingTtlMs` 生效；生产默认系统时钟；命令 / 模型入参无法指定执行时钟。
- [ ] 每次 started 写操作两次采样：`exec1` 用于 begin / 初校验；`exec2` 用于提交前新鲜重校验 + 写库 / effect created_at + receipt.at + complete.now；重放不做时间校验（原结果冻结）。
- [ ] create：exec1 后、exec2 前 start 或 fireAt 过期 → `TIME_IN_PAST` / `REMINDER_FIRE_TIME_PAST`、账本 failed、不写库、无 effect。update：仅 `start/startAt/reminders/allDay` 被触及时重验；仅改 title/location/repeat/end 的已过期事件仍允许。cancel：无 start/fireAt 重验，时间戳用 exec2。

**060 / eventStore / effect 回读**

- [ ] 060 两表 + 两触发器创建；事件行 `operation_id` / `operation_action`；create/update/cancel 的 effect `(operationId, entityId, action, resultingVersion, createdAt)` 正确（create=1、update/cancel=新 version；created_at=exec2.iso 写入的 updated_at）。
- [ ] 业务写入与 effect 同 SQL 事务：业务回滚 / effect 写入约束失败时同事务回滚；effect 缺失 / 触发器被暂存或缺失时，eventStore 同事务 `INSERT OR IGNORE` 兜底补齐（业务行与凭证成对）。
- [ ] 同事务 / 重复写：effect 首写生效、`INSERT OR IGNORE` 不覆盖不新增第二行；同 key 不重复执行业务写由 ledger 终态 / 幂等保证（断言无第二行事件 / 无第二次版本增长）。
- [ ] legacy 无 operation 写入不写 provenance、不产生 effect；legacy update / delete 不因旧 `operation_id` 误触发（`AFTER UPDATE OF operation_id` 仅本次 SET 含该列才触发）；无 `version` 列的旧表测试走旧调用（不引用新列）。
- [ ] **B5 fail-closed（060 半回滚）**：provenance 列存在（任一）而 effect 表缺失 → `insert` / `update` / `softDelete` 在 `ensureOperationEffect`（`:103-107`）抛 `operation_effect_table_missing`，业务写事务回滚（无业务行 / 无 effect 残留），kernel 捕获为 `WRITE_THREW` → UNKNOWN；`getScheduleOperationEffect`（`:116-135`）抛同错（kernel 写后回读 → `READBACK_EFFECT_THREW` / UNKNOWN；reconcile → `STORAGE_ERROR` 503 且**不写核实**）；仅旧库既无 provenance 列又无 effect 表时 `getScheduleOperationEffect` 返回 null；旧库带 operation 但缺 provenance 列 → insert 抛 `operation_provenance_unavailable`、update / softDelete 返回 `{ok:false, code:'provenance_unavailable'}`（不写库，kernel UNKNOWN）。
- [ ] **060 down 事务化**：`server/data/migrations/down/060_operation_effects.down.sql` 整段 `BEGIN; … COMMIT;`（先触发器→索引→两表→删两列→删 060 登记行→COMMIT）；中途失败不提交，调用方同一连接 `ROLLBACK` 后原状态完整恢复、修复后重跑；非幂等；成功回滚删除两表/两触发器/索引/`operation_id`+`operation_action` 两列/登记行（日程行保留）；已加 B5 回归测试（实现侧）。
- [ ] 写后回读：`scheduleEventState` / 字段 / 版本（cancel 另读 getScheduleEvent==null）之后，`getScheduleOperationEffect(operationId)` 的 `entityId/action/resultingVersion` 必须与预期一致；缺失 / 不符 / 抛错 → UNKNOWN（`READBACK_EFFECT_MISSING` / `READBACK_EFFECT_MISMATCH` / `READBACK_EFFECT_THREW`），不谎报成功。

**UNKNOWN / verification / reconcile**

- [ ] 原始 ledger `unknown` 在 reconcile 前后保持 `unknown`；无任何路径把 unknown 改 succeeded/failed；不自动重试、不调用写 store / 通知 / 推送；唯一 ledger 写是 pending→unknown（OPERATION_EXPIRED）。
- [ ] `getCalendarOperation` 返回 `{ok:true,status,operationId,receipt,result,record,verification}`；无核实 `verification:null`；忽略 `input.now/referenceNow/timeZone/pendingTtlMs` 且不报 400；pending 过期按可信 clock 收敛 unknown（收敛失败返回逻辑 unknown 视图，record 保留）；verification / 账本读故障 → 503 fail-closed；跨 owner 404。
- [ ] reconcile：pending 未到期 → 恰好 5 键 `OPERATION_PENDING` 409 retryable:true，不写核实、不判 not_committed；pending 过期 → 先收敛 unknown 再核实（收敛失败 503、不写核实）；succeeded/failed/cancelled → 不写新核实、已有核实原样或 null；跨 owner / 不存在 → 404；**读 effect 失败 / 写核实失败 → fail-closed**；effect 存在时 `scheduleEventState` 抛错仅记 `currentStateReadError`、不降级，返回 `missing` / `null` 不记该错误。
- [ ] reconcile unknown + effect → `confirmed_committed`，`evidence.type='operation_effect'` 含扁平 `entityId/action/resultingVersion/createdAt`、嵌套 `effect{...}`、`currentState/currentVersion/currentChanged/entityMissing`、`note`（`currentStateReadError` **仅在 `scheduleEventState` 抛错时**出现；返回 null 时为 `currentState=null` / `entityMissing=true`，返回 missing 时为 `currentState='missing'` / `entityMissing=true`）；实体后改 / 后删 / missing / 读取抛错仍 committed，不降级。
- [ ] reconcile unknown + 无 effect → `confirmed_not_committed`，`evidence.type='no_effect'`、`checkedAt=exec.iso`、`entityId/resultingVersion/currentState/currentVersion=null`；不靠标题 / start / 当前不存在推断、不误判 legacy。
- [ ] 迟到 effect / TTL 竞态：先 `confirmed_not_committed` 后迟到 effect → 再次 reconcile 覆盖为 `confirmed_committed`（060 表每 op 一条最新，不保留旧核实历史）；同 key 重放不重新执行；慢执行迟到提交经过 exec2 新鲜重校验并写 effect。
- [ ] **061 时区迁移**：up 加 `time_zone TEXT NOT NULL DEFAULT 'Asia/Shanghai'`（旧行默认上海、旧库自动补 061、不重建 060 触发器）；down 单事务 `BEGIN; DROP COLUMN time_zone; DELETE 061 登记; COMMIT;`，只回滚 061、保留 060 触发器 / 表；整体回滚顺序 **061→060→059→058**；失败未提交可 ROLLBACK 重跑、非幂等、回滚丢失已存时区（行保留）。
- [ ] **时区读写与 kernel 规则**：`eventView` / `occurrenceView` 带 `timeZone`（旧/缺列/脏值回落上海）；create 缺省上海、显式按该时区解析 / allDay 当地 00:00 校验并落库；kernel create 生效时区 = 顶层 `input.timeZone` 或 `input.input.timeZone`（顶层优先、冲突 `INVALID_INPUT`、缺省默认）→ 校验 / 落库 / 回读 / **`receipt.timeZone`**；update 显式顶层或 `patch.timeZone` 或沿用 `current.timeZone`（旧事件默认上海）；**kernel patch.timeZone 的 `null`/`''`/空白/`undefined` 视为未提供并剔除（SH/NY title-only 成功、不写 `time_zone`；仅空值 timeZone → `PATCH_INVALID`；真正非法非空 → `TIMEZONE_INVALID` 400 begin 前拒绝）**；**换时区必须 `hasStart` 或 allDay 值真实变化（`allDayValueChanged`）**——`{allDay:false}` 在 current=false + 不同时区 → `TIMEZONE_CHANGE_REQUIRES_TIME` 400（failed 账本、零写 / 零 effect / 不改版本），current=true→false 可换区但照常重验；**非默认时区 + repeat 非空 → `TIMEZONE_RECURRENCE_UNSUPPORTED` 400（failed 账本、零业务写 / 零 effect）；旧非默认重复事件冻结，`repeat:null` 或按换区规则显式改回上海解锁；上海 repeat 正常、NY 非重复正常**；非法时区 `TIMEZONE_INVALID` 400；旧表缺列显式非默认：insert throw `time_zone_column_unavailable`（kernel create `WRITE_THREW`/`OPERATION_UNKNOWN` 409、零行）、update `time_zone_unavailable` → **`TIMEZONE_UNAVAILABLE` 409**（retryable false、不写）；不静默降级。
- [ ] **HTTP / 旧边界**：`createEventFor` / `updateEventFor` 接受可选 `body.timeZone`；POST 缺省/null/空串默认上海；update 未传 timeZone：**默认上海事件走旧宽松路径**、**非默认当前事件按 `current.timeZone` 解析/校验且不写列**；显式不同时区必须 `start` 或 allDay 值真实变化，否则 400 `demo.invalid_input`；显式 null/空串/空白/非法 → 400；**非默认时区 + repeat → 400 `demo.invalid_input` 明确 message（旧脏数据冻结 / 两种解锁同上）**；完整严格校验仍仅 kernel；**rrule 展开 / dayKey / range 仍上海口径**（非默认时区仅非重复；非默认非重复 `occurrenceView.timeZone` 仅展示；不宣称多时区重复 / 按事件时区切日）；**requestHash / batch token 未把沿用 current 的 effective 时区补入**（未传 timeZone 沿用 NY 与显式上海、同 patch/同 key 可能 replay；batch `timeZone` identity 敏感——已知边界，非完全区分）；旧表缺列默认/未传旧行为不引用列、显式非默认拒绝。
- [ ] 仓库计数核对：060 后 dual-track 计数以 Lead 实跑为准（task-39 提供：**66 表 / 45 空 / 29 wired_empty**；061 无新表）；`scripts/p5-manifest.json` cases task-60 时点 **5200**（5187 + 时区测试总计 +13：kernel 42→50（+8）、calendar-events 15→20（+5）；task-57 时点 5195；此前 +17/+10 见 §1.4.7）；task-92 后全量 **5300 / 623 files**（+100：Phase2A +32 + Phase2B-1 +9 + Phase2B-2 +24 + Phase2C-1 +24（本体 +22 + task-81 加固 +2）+ Phase2C-2 本体 +4 + task-85 回归 +2 + **Phase2C-3 完整快照覆盖 +5 = +100**；turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29；定向 **100/100**、archtest 20/20 实测；P5 全量 / build 待 Lead 实跑），最终以 Lead 实跑为准；本清单不把上述数字写成已由文档 Agent 验证。

**Phase 1.5B 状态（task-60 终稿；task-93 更新基线）**：Phase 1.5B 第一批（批量稳定身份 + Skills 单一入口含 this 绑定）已随 `f4361e24` 合入；CAS 全入口 / B1 / B2 / `event.reminder_limit` / created 证据消费 / 经典包 chat `classic-chat-dbd929dc.js` 已随 `029924b7` 合入；**时区持久化 061 + eventStore/HTTP/kernel 最终时区规则（task-58/59 B1/B2/B3 修复：HTTP 未传 tz 沿用 current、kernel 空值 timeZone、allDay 值真实变化、非默认时区仅非重复日程 / 旧脏数据冻结）已随 `4aebab83` 合入；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入；Phase2B-2 已随 `6c91f398` 合入（HEAD `e2a2b294`，均待复审 / 验证）**（详见 §1.5）；P5 **5300 cases / 623 files**（task-60 时点 5200 + Phase2A 32 + Phase2B-1 9 + Phase2B-2 24 + Phase2C-1 24 + Phase2C-2 本体 +4 + task-85 回归 +2 = +100：turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29）。**Phase 1.5B 实现项已清空（时区持久化已实现并合入，待复审 / E2E）**；**Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证）；task-81 已随 `0ed08911` 合入（待复审 / 验证）；Phase2C-2 已随 `3d5a9420` 合入；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）：本地 mock HTTP E2E 回归（task-85 当时 probe 26→28；manifest 5293→5295；总 93→95；Phase2C-3 当前 probe 29 / engine 50 / manifest 5295→5300 +5 / 总 100/100；loop evidence 310；仍只读日程 + 任务两域、无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不读写生产 DB、不返回用户路径；无 claimGuard；见 PHASE2A 文档 §11）**；后续：旧 evidence 脚本不带 version 会 400（eval runner 已在 `029924b7` 修复）、nightly-actions 等仍按 `tool.result.ok === true` 计数（chatTasks partial `ok:false` 不计成功）、`ownerTasks.js` 注释旧（非阻断）、`requestHash` 边角 / batch `timeZone` identity 敏感（已知边界）、真正的 shadow 接线 / 受控接入与更多域。1.5B / Phase2B-2 待复审项不因本 1.5A 验收清单而视为已通过。

## 9. 关联文档与边界

- [`EXECUTION-CONTRACT.md`](./EXECUTION-CONTRACT.md)：Phase 0 状态机 / 确认 / 幂等 / 回读契约；Phase 1.5A 是其执行可靠性的增量。
- [`CALENDAR-REMINDER-CONTRACT.md`](./CALENDAR-REMINDER-CONTRACT.md)：日程 / 提醒数据模型、时间规则、改期删除语义、Phase 1 工具接口。
- [`AUTHORITY-MATRIX.md`](./AUTHORITY-MATRIX.md)：权威源；effect / verification / ledger 的读取口径按本文 §4–§5 补充（ledger = 操作账本；effect = 业务已提交凭证；verification = 核实结论，三者分离）。
- [`PHASE0-ACCEPTANCE.md`](./PHASE0-ACCEPTANCE.md)：Phase 0 验收与待核；Phase 1.5A 状态 / 待核见 §6.1。
- [`README.md`](./README.md)：文档总览与已定 / 待定表。
