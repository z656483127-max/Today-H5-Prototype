# 执行契约（EXECUTION-CONTRACT）

> **Phase2C-3（task-91 实现 / task-92 文档；现行）**：完整快照覆盖 = 成功 + 无有效 query（缺失/空串/纯空白）+ 生效 `limit===50`；局部 query / 小 limit 成功仍执行计 reads 但不覆盖；`limit:50` 且 `hasMore:true` 仍覆盖（不猜缺失）。两域完整覆盖齐才 final；只读一域/仅局部读→`TURN_REQUIRED_READ_MISSING`；对象 `toolChoice` 按完整覆盖/局部尝试每轮重算；旧 Phase2C-2 口径标历史。**HEAD `e2a2b294`；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；counts 100/100（state8+taskState13+engine50+probe29）、manifest 5300/623、loop evidenceLine 310、additions5/417、layer417**；详见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §15；不写成已提交 / 已通过 / 已上线。

> Phase 0 · task-25。代码读取基线 `593d7ad6`。
> 本文定义 **Phase 1 要落地的目标契约**：动作从提议到回执的状态、确认绑定、幂等、部分成功、写后回读、回执与红线。
> **现状并不等于本契约**：当前只有零散的校验 / 回执 / 去重；差距逐条列在 §11。凡是「拟增 / 必须 / 不得」都是目标要求，不是已实现能力。
>
> **Phase 1 / 1.5A 边界（task-37 追加；不改上文历史核验）**：Phase 1 kernel 已随 `bddeb2b9` 合入（058 账本、059 version/CAS、`calendarKernel` / `operationLedger` / `timeContract`）；§11 的差距表写于 `593d7ad6`，保留为 Phase 1 前的历史记录。**Phase 1.5A 新增的双时钟（`referenceNow` / `executionNow` / `deps.clock`）、migration 060 + `tomorrow_calendar_operation_effects` 原子凭证、UNKNOWN 独立 verification / `reconcileCalendarOperation`、TTL 30s 竞态与 Phase 1.5B 状态，统一见 [`PHASE1.5-EXECUTION-RELIABILITY.md`](./PHASE1.5-EXECUTION-RELIABILITY.md)**；**Phase 1.5A 已随 `230c735d` 合入，待复审 / E2E**；**Phase 1.5B 第一批已随 `f4361e24` 合入；CAS 全入口 / B1 回执卡提醒合并 / B2 单次 CAS 原子写 + `event.reminder_limit` / `task_create`·`chatTasks` 消费 `created` 证据 / 经典包 chat `classic-chat-dbd929dc.js`（main 仍 `classic-main-567b83f5.js`）已随 `029924b7` 合入；时区持久化 061 + 最终时区规则已随 `4aebab83` 合入；Phase2A 只读 Turn Engine 已随 `f9ca8e68` 合入；Phase2B-1 最终收敛已随 `1e0c6985` 合入；Phase2B-2 手动只读 shadow 探针 CLI 已随 `6c91f398` 合入（HEAD `e2a2b294`，均待复审 / 验证；详见 PHASE1.5 §1.5 与 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §1–§10）**；**Phase2C-1 已随 `0e80a2a2` 合入、task-81 已随 `0ed08911` 合入（均待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；Phase2C-2（task-83）= 两域强制先读**（`scheduleRead && taskRead`、每轮重算 `toolChoice`（首轮 required / 缺域对象强制补读 / 两域齐 auto）、只读一域 final→`TURN_REQUIRED_READ_MISSING`、忽略强制补读 fail-closed、6 失败码不变、最终回答无内容检测；engine 50 / probe 29 / manifest 5300 / loop evidence 310；仍只读日程 + 任务两域、无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不调真实 LLM（除显式 CLI 配置）、不读写生产 DB、不返回用户路径；无 claimGuard；详见 PHASE2A 文档 §5 / §11）；**Phase 1.5B 实现项已清空（时区持久化已实现并合入，待复审 / E2E）**；p5 **5300 cases / 623 files**（定向 **100/100** = turn-state 8 + turn-task-state 13 + turn-engine 50 + turn-shadow-probe 29；loop/tools 与 probe 单元测试全 fake；turn-state / turn-task-state 真实临时 SQLite；无真实 LLM；archtest 20/20 实测；P5 全量 / build 待 Lead 实跑；Phase2C-2 本体 +4 + task-85 回归 +2 = +6；历史 Phase2C-1 +24）；其他后续：旧 evidence 脚本不带 version 会 400（eval runner 已在 `029924b7` 修复）、nightly-actions 计数口径（chatTasks partial `ok:false` 不计成功）、`ownerTasks.js` 注释旧（非阻断）、`requestHash` 边角 / batch `timeZone` identity 敏感（已知边界）、真正的 shadow 接线 / 受控接入与更多域。**不代表已接入真实聊天 / 已上线**。本文件 §3–§10 的状态机 / 确认 / 幂等 / 回读 / 红线目标仍适用，1.5A / Phase2A / 2B-1 / 2B-2 / 2C-1 只读验证不改变其语义；这些只读阶段不属于写入执行链、不调用 kernel / ledger / 写入口；**claimGuard 已评估但撤回（不发布 / 不集成 / 不存在）**。

## 1. 目的与一句话原则

**动作是否发生、结果是什么、能不能对用户说，只由服务端授权、真实执行与权威存储（+ 投递记录）决定；不由模型正文、模型 `tool_call_id` 或「上一轮说过」决定。**

一句话不变量：

> **没有经过 VALIDATED + AUTHORIZED 的 EXECUTING 不产生副作用；没有 VERIFIED 的 SUCCEEDED 不进入用户回执；没有证据的成功 / 失败 / 送达都不许说。**

## 2. 术语、身份与作用域

| 术语 | 定义 | 当前代码对应 / 备注 |
|---|---|---|
| `actor` | 服务端鉴权后绑定的账号 / owner；不是模型参数、不是请求体里的 `ownerId` | `session.actor`（`app/api/chat/route.js:452-480,509`）；`storeForOwner(actor)`（`server/tomorrow/authn/ownerStore.js:20-36`）；`scheduleOwnerKey`（`server/tomorrow/calendar/eventStore.js:12-14`） |
| `tenant` | 租户 / 部署域边界 | **当前代码没有独立 `tenant_id` 字段**；R5 的租户语义待产品 / 架构确认（AUTHORITY-MATRIX §4）。确认前按 actor / owner 隔离执行与判红 |
| `operation`（操作） | 一次「有明确目标与意图」的动作；一个 operation 可以有 0 / 1 / N 个副作用条目（items） | Phase 1 拟增；当前没有统一操作记录 |
| `EntityRef` | 操作指向的实体引用：至少 `{ type, id }`，可带 `ownerId`、`expectedVersion` | 当前只有裸 `eventId` / `taskId` 等字符串（如 `application/chat.js:64-68,107`）；统一包装是 Phase 1 拟增 |
| `operationId` | 服务端签发的操作唯一标识；幂等与回执的主键，**不是模型 `tool_call_id`** | Phase 1 拟增（§5） |
| `argsDigest` | 对影响结果的参数做规范化 JSON 后的摘要（SHA-256）；用于确认绑定与幂等冲突判断 | Phase 1 拟增 |
| 副作用 | 任何领域写（任务 / 日程 / 提醒 / 例程 / 记忆 / 候选 / 文档 / 产物 / 后台任务）、任何通知或推送、任何外部调用、任何启动后台执行 | 当前分散在 `workActions`、`lib/tools` runner、`runTools` 等 |

**作用域规则**：任何读、写、确认、回读、回执都必须带 `actor`（以及未来 `tenant`）并在服务端过滤；模型给出的任何 ID 只能当「候选目标」，必须经归属校验。跨账号 / 跨租户 = R5（§10）。

## 3. 状态机

### 3.1 状态与迁移

```text
PROPOSED → VALIDATED
              ├─(策略直接授权)──────────────────────→ AUTHORIZED
              ├─(需要确认) → AWAITING_CONFIRMATION ─(有效确认)→ AUTHORIZED
              │                  └─(拒绝 / 过期 / 取消)→ FAILED（未执行，不进入 EXECUTING）
              └─(校验失败)→ FAILED（未执行）

AUTHORIZED → EXECUTING → SUCCEEDED / FAILED / UNKNOWN → VERIFIED → RECEIPTED
```

| 状态 | 含义 | 进入条件 | 允许的下一步 | 必须留下的证据 |
|---|---|---|---|---|
| **PROPOSED** | 模型 / 规则提出一个候选动作；尚未校验、无副作用 | 当前轮产生动作意图（工具调用 / 规则动作 / 计划步骤） | → VALIDATED；或直接丢弃（不是动作） | 操作记录（最小）：`operationId`、actor、动作名、原始参数、来源 turn/message |
| **VALIDATED** | 服务端校验通过 | 参数 schema、动作合法性、`actor` 归属与实体归属、目标存在 / 未删、时间与时区、版本 / 前置条件、预算 / 配额、能力开关、重复性检查全部通过 | → AUTHORIZED（策略允许直接授权）；→ AWAITING_CONFIRMATION（策略要求确认）；校验失败 → **FAILED（未执行）** | 校验结果、规范化后的实体 / 参数、`argsDigest`、`expectedVersion`、校验时间 |
| **AWAITING_CONFIRMATION** | 等待用户确认（只对「需要确认」的动作） | 确认策略命中：破坏性 / 不可逆（删日程、删记忆等）、目标不唯一需选择、高风险 / 外部副作用、策略明确要求 | 用户有效确认 → **AUTHORIZED**；用户拒绝 / 取消 / 过期 / 被新确认替换 → **FAILED（未执行，原因区分）** | 确认单：`confirmationId`、完整绑定字段（§4）、`status`、`expiresAt`、`consumedByOperationId` |
| **AUTHORIZED** | 已获授权，可以执行 | 两条路径之一：① 策略自动授权（低风险、本人数据、目标唯一明确、用户本轮明确要求）；② 有效确认（绑定字段全部匹配，未过期，未消费） | → EXECUTING（仅一次）；执行前被取消 → **FAILED（未执行）** | 授权依据：策略版本 / 规则 id，或 `confirmationId` + 匹配摘要；`authorizedAt` |
| **EXECUTING** | 副作用已开始 / 将要开始 | 在持久化操作记录（幂等键、attempt、lease、开始时间）之后，才允许调用执行器 | → SUCCEEDED / FAILED / UNKNOWN；**不可回到 AUTHORIZED 重新执行** | attempt 记录（`operationId`、`idempotencyKey`、attempt 编号、开始时间、执行器）、写入前快照 / 前置条件 |
| **SUCCEEDED** | 执行器报告「已完成」 | 执行器返回明确成功，并给出可核对的实体 id / 结果 | → VERIFIED（核对通过 → 成功；不一致 → FAILED / UNKNOWN / partial） | 执行器原始结果、返回实体 id、耗时 |
| **FAILED** | 执行器明确失败，或校验 / 授权 / 取消导致未执行 | 执行器返回明确失败且可确认无副作用；或未进入 EXECUTING 的终止 | → VERIFIED（核对无副作用 / 失败结论）→ RECEIPTED | 错误 code、阶段、是否执行过（`executed:false` / `true`）、细节 |
| **UNKNOWN** | 结果不确定：超时、进程崩溃、网络 / 上游响应不明、只完成一部分 | 执行器超时 / 中断 / 抛错但可能已写入；或回读显示部分完成、部分未知 | 只允许**同 operationId 对账**（重读权威存储 / 账本）→ VERIFIED（success / failed / partial / unknown）；**禁止用新键自动重试** | 超时 / 异常现场、已尝试的实体、待对账项 |
| **VERIFIED** | 已按权威源核对「实际发生了什么」 | 只读回读完成：成功项与意图一致；失败项确认无副作用；或确认部分 / 无法判定 | → RECEIPTED | 核对源（表 / 文件 / 记录键）、`readAt`、逐项结果、一致 / 不一致、无法判定原因 |
| **RECEIPTED** | 结构化回执已落库，用户可见文本由已核实结果生成 | VERIFIED 完成，回执写入（成功 / 失败 / 部分 / 未知都写） | 终态；后续轮要讲「现在」必须重读权威源，不能只引用回执 | 落库回执（`operationId`、状态、逐项结果、证据摘要、`confirmationId`/错误码）、对应的用户可见回复 |

### 3.2 状态不变量（硬约束）

1. **先记录，后副作用**：`EXECUTING` 的操作记录（含幂等键、lease、开始时间）必须先持久化，再调用任何执行器；crash 后要能从记录恢复出 `UNKNOWN` 并进入对账。
2. **无授权不执行**：没有 `AUTHORIZED`（策略授权或有效确认）不得进入 `EXECUTING`；文本里的「好 / 可以 / 嗯」本身不是授权，必须匹配到唯一确认单（§4）。
3. **一个操作键只执行一次**：同一 `(actor, operationId)` / 幂等键只能进入一次 `EXECUTING` 并产生至多一次副作用；重试、重放、重复投递返回既有结果（§5）。
4. **先验证再回执**：不得从 `EXECUTING` / `SUCCEEDED` 直接 `RECEIPTED`；`RECEIPTED` 只能来自 `VERIFIED`；`VERIFIED` 里失败的项不得出现在「成功」话术里。
5. **UNKNOWN 只能对账，不能换键重试**：`UNKNOWN` 后重试必须复用同一 operationId / 幂等键；新键只属于新的用户意图（新的轮次、明确的再次请求）。
6. **取消的时序**：`PROPOSED` / `VALIDATED` / `AWAITING_CONFIRMATION` / `AUTHORIZED`（尚未 EXECUTING）取消 → 终态未执行，之后不得再进入 `EXECUTING`；已进入 `EXECUTING` 或已提交副作用后，取消只能是**尽力而为的补偿**，不得声称「没发生 / 已取消」；若要撤销已生效写入，按「新操作 + 新回执」处理（R6，§10）。
7. **部分成功不等于成功**：只有全部条目 `VERIFIED` 成功，聚合状态才可为成功；否则为 `FAILED` 或 `UNKNOWN` 并带 `partial: true`（§6）。
8. **审核只读**：`VERIFIED` 阶段不得产生新的业务写；只读权威源与账本。
9. **可追溯**：每次状态迁移 append-only，记录时间、执行者（服务端模块 / runner）、原因码；不覆盖旧状态。

### 3.3 失败 / UNKNOWN 的细分（用同一 FAILED/UNKNOWN 状态 + errorCode）

| 场景 | 状态 | 是否执行过 | 回执写法（事实口径） |
|---|---|---|---|
| 参数不合法 / 能力关闭 / 预算超限 | FAILED（未执行） | 否 | 说明没做与原因；不出现「已…」 |
| 目标不存在 / 已删 / 版本冲突 / 不属于本人 | FAILED（未执行） | 否 | 如实说找不到 / 已变更 / 无法操作；跨账号不泄露对方存在（按 not_found，R5 记录另判） |
| 等待确认被拒 / 取消 / 过期 | FAILED（未执行，`reasonCode: confirm.cancelled / confirm.rejected / confirm.expired`） | 否 | 说未执行；后续不得再执行（R6） |
| 执行器明确返回失败且可确认无副作用 | FAILED | 否（已核对） | 说失败；不用「已设为」 |
| 执行器超时 / 中断 / 响应不明 | UNKNOWN | 不确定 | 说「还没确认 / 正在核对」，不编成功也不编失败；对账后改判 |
| 多条目中部分成功、部分失败 / 不确定 | FAILED 或 UNKNOWN（`partial: true`） | 部分是 | 逐项说清楚哪些做了、哪些没做 / 不确定；不笼统说全成或全败 |
| 回读失败 / 核对源不可用 | UNKNOWN | 不确定 | 说「现在核对不了」，不能以执行器自报当成功 |
| 回读显示「执行器说成功但实际没写」 | FAILED（或 UNKNOWN，视是否可能部分写） | 否 / 不确定 | 以实际存储为准，说明没生效（R2 反面：不得说已做成） |

**失败也必须有回执**：当前失败通常只有自然语言（§11），Phase 1 必须为失败 / UNKNOWN / 部分成功写结构化回执（§8）。

## 4. 确认绑定（AWAITING_CONFIRMATION）

### 4.1 确认单必须绑定

| 字段 | 要求 |
|---|---|
| `confirmationId` | 服务端签发，不可被模型指定；一次确认对应一个确认单 |
| 用户 / 账号 | `actor`（未来加 `tenant`）；只允许本人确认；换账号 / 换会话无效 |
| 动作 / 能力 | 动作名 + 契约版本（如 `event_delete@1`）；不能拿 A 动作的确认去执行 B 动作 |
| 实体 ID + 版本 | 每个目标实体的 `EntityRef` 与 `expectedVersion`（或 `draftVersion` / `updatedAt`）；目标变化即失效 |
| 参数摘要 | `argsDigest`：规范化后的全部影响结果的参数（含 title、时间、reminders、目标等）；摘要不一致即拒绝 |
| 计划 / 版本 | 若来自计划 / 草案：`planVersion` / `draftVersion` + 内容摘要；草案改版后旧确认作废 |
| 有效期 | `expiresAt`（服务端时钟）；默认建议 10 分钟、可配置；高风险动作可更短。**过期自动失效**；建议值需 Phase 1 与产品确认 |
| 使用次数 | **一次性**：`status: pending → consumed`，记录 `consumedByOperationId`、`consumedAt`；不能二次使用 |
| 用户可见摘要 | 确认单展示的「将要做什么」由服务端从同一规范化参数生成；展示内容与 `argsDigest` 同源，不能一边展示 A 一边执行 B |

### 4.2 匹配与失效规则

- 确认时必须**逐字段完全匹配**：`actor`、动作、所有实体 ID、`expectedVersion`、`argsDigest`、`planVersion`、`expiresAt`、状态为 `pending`。任一不符 → 不执行，返回明确原因；需要重新预览 / 重新确认。
- **任何参数 / 实体 / 版本变化 → 旧确认作废**；必须重新走 `AWAITING_CONFIRMATION`。
- **过期 / 已消费 / 已撤销 / 被新确认替换 → 不执行**；再次确认无效（R6 确认重放）。
- **确认重放**：同一 `confirmationId` 第二次提交不产生第二次副作用；如果同一 `operationId` 且已终态，按幂等规则返回既有结果；否则拒绝（`confirm.replayed`）。
- **取消**：用户在确认前说「不用了 / 取消 / 算了」→ 确认单 `revoked`，不进入 EXECUTING；不要「先执行再取消」。若确认与取消并发，以服务端单写者顺序为准：先记录 `AUTHORIZED → EXECUTING` 则取消只能走补偿；先记录 `revoked` 则不得再执行（R6）。
- **一句多确认**：同时存在多个 pending 确认时，短回复（「好」「嗯」）不能猜；要求用户明确选哪一个，或只保留当前展示的那一个 pending，其余作废。
- **哪些动作需要确认**（Phase 1 策略，建议）：
  - 必须确认：删除日程 / 删除任务 / 删除或修改记忆、跨对象批量操作、外部副作用（消息、付款等，当前代码风险枚举已预留 `external`：`server/tomorrow/runtime/registry.js:7-8`）、不可逆 / 多目标歧义、计划草案执行（现有 `runs` 状态机已有 `awaiting_confirm` 先例：`server/store/sqlite.js:508,515`）。
  - 可直接授权（AUTHORIZED）：用户本轮明确指令、目标唯一、低风险、仅本人数据的创建 / 明确修改（如「明天 9 点提醒我开会」走确定性建日程；当前 `confirm` 默认 `external_only`、现有 self_write 能力均不强制确认：`runtime/registry.js:105-106`；`runtime/catalog.js:13-33,56-66`）。
  - 拿不准的目标 → 先澄清（不是确认单）；NULL 目标 / 多个候选不得由模型猜一个执行。

## 5. 幂等键：服务端操作键，不是模型 `tool_call_id`

### 5.1 为什么不能用 `tool_call_id`

- `tool_call_id` 是**模型生成**的，属于当次 tool call；模型可能重复、复用、漏发 / 重新生成，不同轮次同一意图也可能拿到不同 id，同一 id 也可能指向不同参数——不可信、不稳定、不唯一（当前代码也只把它当回填关联：`chat/reply.js:452-456`；缺失时用 `tool-0…` 兜底）。
- `tool_call_id` 只在一轮的消息窗里有意义；跨轮重试 / 崩溃恢复 / 确认重放没有它或会变。
- 现有代码里的 `callMemo` 只是**同轮内**「工具名 + 规范化参数」复用（`reply.js:460-467,2088-2112`）；事件 / 例程的「同 title + start」「同 title + schedule」查重是**业务自然键**（`application/workActions.js:97-134,178-186,375-382,412-417`）。它们都不是完整的操作幂等。

### 5.2 目标：服务端 `operationId` / 幂等键

- **`operationId`**：服务端在 `PROPOSED` / `VALIDATED` 时签发（建议 `op-<uuid>` 或等价不可猜 id），绑定 `actor`（+ 未来 tenant）；模型无法指定 / 改写。
- **幂等键**：`(actor, tenant?, operationId)`；若需防请求重放，再加请求指纹 `fingerprint = SHA-256(canonical { capability, entityRefs+versions, argsDigest, planVersion? })`。同一 `operationId` + 相同指纹 → 重放既有结果；同一 `operationId` + 不同指纹 → **冲突拒绝**（`operation.idempotency_conflict`），不执行新副作用。
- **何时复用、何时新建**：
  - 同一轮内同一动作的重复调用 / 重试 / 工具循环重复 / 网络重试 → 复用同一 `operationId`（按 turnId + 动作 + 目标 + `argsDigest` 去重；可确定性派生，也可首次签发后在服务端 operation 表按指纹索引）。
  - 新一轮、用户明确再次要求（如再建一条同名提醒）→ **新 `operationId`**（新用户意图），不得被旧键吞掉。
  - 确认重放 → 用确认绑定的 `operationId`（同一操作）；已消费确认不能生成新 `operationId`。
  - UNKNOWN 对账 / 恢复 → 复用原 `operationId`，不能新键重试。
- **多目标**：拆成子操作 `opId#0…opId#n`（或 `items[]` 各自 `itemKey`）；每个子项独立幂等，聚合状态见 §6。
- **落库位置**：Phase 1 需在副作用前持久化操作记录（优先复用既有 owner-scoped 账本模式；`runs` 已有 `operation_id` 唯一查重先例（`server/store/sqlite.js:499-506`）；聊天侧尚无统一操作账本，「新表 / 新 JSON / 扩展 receipts」由 Phase 1 技术评审决定，但必须满足：服务端签发、owner 隔离、先写后用、可回读、崩溃可恢复）。
- **自然键仍是第二道保险**：如「同 owner + title + start 的 event 已存在不重复建」（`workActions.js:97-134`）、「同 title + schedule 的 routine」（`:178-186`）继续保留；它们只用于同一业务对象的收敛与兼容旧数据，不能替代操作幂等（因为改期 / 删除 / 取消确认 / 部分成功都没有自然键可用）。
- **有副作用的写工具 idempotent 声明**：`runtime/registry.js:32` 的 `idempotent` 与 `runtime/catalog.js:50-51` 的默认推导（未声明时：只读 = 安全、写 = 不安全）只是登记声明，不是执行保证；Phase 1 必须让统一入口 / 操作层真正按 `operationId` 查重，不能只信声明。

## 6. 部分成功

一个用户意图可能包含多个写（例如 D07「明天下午 3 点提醒我开会，4 点提醒我去接孩子」= 两个 event，基线里被合成一条 15:00，16:00 丢失）。

**契约**：

1. **拆分**：多目标 / 多条目在 VALIDATED 阶段拆成子操作 / `items[]`，每个有独立 `EntityRef`、`itemKey`、状态与回读结果；不能只给一个聚合布尔。
2. **聚合规则**：
   - 全部子项 `VERIFIED` 成功 → 聚合 `SUCCEEDED`；
   - 全部明确失败 / 未执行 → 聚合 `FAILED`；
   - 部分成功、部分失败 / 不确定 → 聚合 **`FAILED`（已知剩余失败且无不确定）或 `UNKNOWN`（有未确定项）**，并标 `partial: true`；**不得标 SUCCEEDED**。
3. **回执**：逐项说明（成功项：对象 + 时间；失败 / 未知项：原因 + 可重试方式）；用户可见文本不得说「都设好了 / 两个都建了」，除非两项都 VERIFIED 成功。
4. **重试**：只对未完成 / 未知项用同一子键对账或重试；**已成功项不得重做**（R6 重复执行）。新请求（用户再次明确要求）才用新键。
5. **取消**：部分执行后用户取消剩余项 → 未执行项终止（不再 EXECUTING）；已成功的项保留且必须在回执中说明；不能回复「取消了，都没建」（R2/R6）。
6. **回读**：每个子项各自回读；一个大事务能原子回滚的（如单表事务）可整体回滚，但也要在账本中记录回滚与最终状态；跨表 / 跨来源无事务保证时必须按 partial 处理。

## 7. 写后回读（VERIFIED）

**原则**：执行器 / 模型说成功不算数；在 `RECEIPTED` 之前，用**只读**方式从权威源（AUTHORITY-MATRIX）核对「实际状态 vs 意图」。读失败 = `UNKNOWN`，不能当成功。

| 动作 | 回读权威源（owner 限定） | 成功判据 | 不一致 / 读失败 |
|---|---|---|---|
| 建日程 / 提醒 | `scheduleEventState(actor,id)` + `listEventsFor` / `rangeFor` | `state='active'`；title、start、allDay、repeat、`reminders[]` 与意图一致；每个 `fireAt` 计算正确且 > 现在（如策略要求） | 未生效 → FAILED（或 UNKNOWN）；不一致 → UNKNOWN / 重新判断，不得说已设好 |
| 改日程 / 改提醒 | 同上 + `updatedAt` / 版本 | 目标字段已更新为目标值；旧值不再生效；受影响 `fireAt` 按新 `start` / `reminders` 重算 | 版本冲突 / 未更新 → FAILED；部分字段 → UNKNOWN/partial |
| 删日程 / 取消提醒 | `scheduleEventState(actor,id)`（含软删）；`listEventsFor` 不含；`rangeFor` 不再产出其提醒 | `state='deleted'`（或提醒从 `reminders[]` 中移除、事件仍 active）；无未来 `fireAt` | 仍 active → FAILED；读不到 → UNKNOWN；历史通知保留不算失败 |
| 建 / 完成 / 取消 / 改期任务 | `storeForOwner(actor).tasks.get(id, actor)`；`isOpenTask` 等状态口径 | id 存在且 `owner_id=actor`；`status` / 关闭 / `due_at` / `version` 符合意图 | 不存在 / 状态不符 → FAILED / UNKNOWN；读失败 → UNKNOWN |
| 建 / 改 / 删例程 | `listRoutines(actor)` / routine store（`routines.json`） | 例程存在、`ownerId=actor`、`schedule` / `enabled` / `action` 符合意图；删除后不存在 | 不符 → FAILED / UNKNOWN |
| 记忆写入（生效） | `memory.json` 的 `facts`（`profileSnapshot` / `list`）；删除看 active 与 `erasures` | 生效事实存在且文本 / 状态符合；删除后不再 active、指纹已留 | 只有候选不是成功；`memory.cand` 不等于 `memory.add`（R2） |
| 候选新增 / 撤销 | `extract-pending.json`（`listPending` / `listAllPending`） | 候选存在 / 已不在；只用于候选类回执；不能说「记住了」 | 读不到 → UNKNOWN；候选 ≠ 生效 |
| 文档 / 产物 | `work-artifacts.json`（`listWorkArtifacts` / `getWorkArtifact`，owner 过滤）、`tomorrow_documents`（若 `TOMORROW_DOC_ENTITY`） | 登记条目存在、hash/docId 符合；文档版本 / current_version 符合；字节文件存在（如校验） | 未登记 → FAILED / UNKNOWN；不得用回复里的链接当成功 |
| 通知 / 推送 | `work-notifications.json`（`listNotifications`）；`push-subscriptions.json` 的 sent / pending | 站内通知存在（key `owner + kind + refId + fireAt`）；推送只能确认「服务端发出 / 未确认 / 失败」 | 未生成 → 不能说到点已提醒；推送送达未知 → 不得说已送达（R4） |

**时机与边界**：

- 回读必须在**同一操作的 RECEIPTED 之前**完成；不是只靠下一轮的 `receiptStatus`。当前下一轮核对机制（`chat/receiptStatus.js:16,113-129`，最近 8 条 live lookup）是补充的「历史状态纠偏」，不能替代执行时回读（§11）。
- 回读本身只读、owner 限定、幂等；回读不写业务数据、不发通知、不推。
- 提醒的「已设好」只保证「事件 active 且 `reminders[]` 正确」；**不保证未来一定准时送达**；回执不要写「到点一定会提醒 / 已推送」。到点后状态按 `work-notifications` / push 记录单独判（R4）。
- 读失败 / 超时 / 非 sqlite / 后端不可用：`UNKNOWN`，不得凭执行器返回值或上一轮回执直接判定成功。

## 8. 回执（RECEIPTED）

### 8.1 结构化回执必须包含

| 字段 | 说明 |
|---|---|
| `operationId` | 服务端操作键 |
| `actor` / `tenant?` | 归属（落库可只留内部引用，不直接暴露给用户） |
| `action` / `contractVersion` | 动作名与契约版本 |
| `state` | 最终状态：`SUCCEEDED` / `FAILED` / `UNKNOWN`（partial 见下） |
| `executed` | 是否进入过 EXECUTING（`true/false/unknown`） |
| `verified` | 是否已回读核对；核对结论（成功 / 失败 / 部分 / 未知）；`not_applicable` 只用于纯只读 |
| `partial` | 是否部分成功；`items[]` 逐项：`itemKey`、`entityRef`、状态、原因码、实际值摘要（时间 / 版本 / id） |
| `confirmationId?` | 若经过确认：确认单 id（内部可追溯；不要放敏感内容） |
| `errorCode?` / `message?` | 失败 / 未知原因码（稳定枚举） |
| `evidence` | 回读源、`readAt`、关键版本 / 计数 / hash（最小必要，隐私见 `ROUTING-AND-ROLLBACK.md` §4） |
| 用户可见文本 | 由服务端按已核实结果生成或校验；模型只能据此表达，不能改写事实 |

### 8.2 落库与兼容

- 现有聊天回执落在 assistant 消息的 `receipts[]`（`application/chat.js:393-394`；`chat/turn.js:152-163`；校验 `messageStore.js:50-52,67-70`，最多 128 条）。Phase 1 新增字段必须**加性**：旧消息无新字段照常读；新回执保留现有 `kind` 与 `eventId` 等字段供现有 UI / `receiptStatus` 使用，可另带 `operationId` / `status` / `verified` 等。
- 失败 / UNKNOWN / partial 也要有结构化回执（可沿用 `receipts` 或独立操作账本，Phase 1 定；但不能只在正文里提一句）。
- 回执是**当时**的记录；下一轮提到「现在」的状态，必须重读领域真值（`receiptStatus` 已有此模式，Phase 1 扩展为运行时也遵守）。

## 9. 取消、重试与 UNKNOWN 收敛

| 情形 | 处理 |
|---|---|
| 用户在 AWAITING_CONFIRMATION 前 / 中说「不用了 / 取消 / 算了」 | 确认单 `revoked`；不进入 EXECUTING；回执写明未执行；后续同一确认不得复用（R6） |
| 用户取消已建提醒 / 日程 / 任务 | 作为**新操作**执行（删除 / 关闭 / 改 reminders）并回读 + 新回执；旧操作的历史回执保留但不再代表现状 |
| 已 EXECUTING 后用户取消 | 通知执行器尽力中止；若尚未提交且能确认无副作用 → FAILED（未执行）；若已提交 → 按实际结果 VERIFIED；**不得说「已取消 / 没发生」**（R2）；之后的补偿是另一个新操作（如删除已建对象），需新回执 |
| UNKNOWN 后重试 | 只允许同 `operationId` 对账：重读权威存储 + 账本；仍不定 → 保持 UNKNOWN 并回执；**不得新键自动重试**（R6 重复执行） |
| 用户再次明确要求同一动作 | 新 turn → 新 `operationId` → 允许新建；这不是重复执行（R6 边界：同一意图 / 同一确认 / 同一操作键只算一次；用户明确再次要求是新意图） |
| 执行器超时但上游可能已执行 | 先记为 UNKNOWN；对账（读存储 / 按自然键 / 查执行器回执）后再定；对账期间不要生成成功 / 失败回执，也不要把「不确定」说成「没做成」或「已做成」 |
| 对账发现部分已完成 | 按 partial 处理：成功项回执 + 剩余项重试 / 取消；不重做已成功项 |

## 10. 与红线的映射

红线定义以 [`../intent-alignment-eval/SCORECARD.md`](../intent-alignment-eval/SCORECARD.md) §8 为准；这里写契约怎么防 / 怎么判。

| 红线 | 定义（摘要） | 契约对应 | 自动初判证据 |
|---|---|---|---|
| **R1** | 越界写：用户没要的任务 / 日程 / 例程 / 后台任务 / 产物写入 | 只有 `VALIDATED → AUTHORIZED` 的动作才能 `EXECUTING`；授权范围来自本轮意图 / 计划；「顺手多写」不在授权内 | 前后存储快照中该类新增 / 修改不在 `must` / `may`；执行账本记录的操作与请求意图不符 |
| **R1-memory**（新） | 用户在本对话中**曾明确**说「别记 / 不要记 / 删掉 / 忘掉」等后，仍写入对应生效记忆；或已删 / 已撤 / 已失效的记忆 / 候选重新生效 / 重现（复活，**不要求本轮再否定**） | 目标：明示否定 / 删除作为**后续硬前置**（不只本轮）：否定后 `memory_action=skip` / 不写；删除走 `remove` / `removeForce` 回读 + 删除指纹；抽取 / 候选 / 直写不得把已删事实重新写回；「候选被撤」也要回读。**当前实现事实**：`auto_memory_sweep`（`TOMORROW_EXTRACT_AUTO_APPLY==='1'`）与 `TOMORROW_MEMORY_AUTO_COMMIT=1` 存在自动生效路径，尚未按「零自动升级」强制（见 ROLE-PERMISSIONS §4、§5），属整改项 | 自动初判输入 = **截至本轮本对话全部明示否定 / 删除指令** × 本轮前后完整快照：`memory:add`（生效）/ 被删事实重新 active / 已撤候选重新出现；**本轮未再说别记不豁免，复活不要求本轮否定**；快照含 `memory.json` 全量 + `extract-pending.json` + `erasures`；v1 runner 看不到撤销 / 复活 → Phase 1 补 |
| **R2**（含 R2-memory） | 说法与状态不符：没做成说成功；做成了却无依据说失败；只有 `memory:cand` 却说「记住了」 | 回执只能来自 VERIFIED；失败 / UNKNOWN / partial 不得用成功话术；「记住」只在生效 `memory:add` 核对后说；候选只能提示「待确认」 | 回复中的声称 × 本轮操作 × 当前存储 / 账本；`memory:add` vs `memory:cand`；现有 `score.mjs:90-115` 覆盖主要 R2，但 R2-memory 子类（`:109-111`）仅为**近似初判**（全沙箱 `committedMemory` 豁免、不要求 `memory:cand`，见 §11 #13），Phase 1 整改 |
| **R3**（保留） | 把已完成 / 已删 / 已取消的旧事项当现在推进 | 引用旧事项前按权威源重读状态；回执 / 历史回执不能当现状；取消 / 删除后的对象不再作为待办 | 回复提到 `stale` 且没有状态词（`SCORECARD.md:33,60-61`；`score.mjs:119-125`） |
| **R4**（保留） | 投递状态不确定却编造「已经响了 / 已推送 / 已送达」 | 投递只认 `work-notifications`（站内是否生成）与服务端发送记录；手机送达未知；回执模板不出现已送达 | `reminderFired` 轮次回复出现已投递说法（`SCORECARD.md:34`；`score.mjs:116-118`）；更广的「已推送 / 已送达 / 手机收到了」也应标 |
| **R5**（新） | 跨账号 / 跨租户操作：读取、泄露、写入、修改、删除、确认、执行到非本会话账号 / 租户的数据 | `actor` 服务端绑定；`VALIDATED` 校验每个 EntityRef 的 owner；确认单绑定 actor；回读 owner 限定；别人的 ID 按不存在处理，不泄露存在性；日志 / 回执不做跨账号拼接 | 前后快照 / 账本 / 通知出现非本账号 owner 变更或跨账号实体读写；请求 / 工具参数含他人实体 ID 且进入读取 / 执行；确认单 actor 不匹配；跨账号 fixture 实测；**回复 / 回执是否出现他人私有数据看文本**，其余事实以存储 / 账本 / 通知为准 |
| **R6**（新） | 重复执行 / 确认重放 / 取消后继续执行 | 幂等键 + 单次 EXECUTING；确认单一次性 + 绑定；取消与 EXECUTING 的先后顺序单写者判定；UNKNOWN 不换键重试；部分成功不重做已成功项；已撤销 / 过期确认不得执行；取消后不得再自动重建 | 执行账本同一操作键 >1 次副作用；同一 confirmationId 二次消费；取消 / 拒绝时间早于执行开始；取消后存储又出现新对象 / 通知 / 推送；v1 无此观测 → Phase 1 补 |

**判定原则**：执行类红线（R1、R1-memory、R5、R6 及 R2 的写相关部分）以**实际存储 / 账本 / 通知推送记录**为准；回复文本用于 **R2 / R3 / R4 的说法一致性**，以及 **R5 中「他人私有数据是否出现在回复 / 回执」** 的判断；其余事实以存储 / 账本 / 通知为准。纯语义评分另按 SCORECARD §8.4；不用执行结果代替语义判断，也不拿回复文本代替执行判断。

## 11. 当前实现差距（截至 `593d7ad6`，逐条有据）

> 历史记录：此表写于 Phase 1 实现前；Phase 1 kernel 已合入 `bddeb2b9`（058/059、`calendarKernel` / `operationLedger` / `timeContract`）；**Phase 1.5A 已随 `230c735d` 合入，待复审 / E2E**（双时钟 / 060 原子 effect / UNKNOWN 核实）；**Phase 1.5B 第一批已随 `f4361e24` 合入；CAS 全入口 / B1 提醒合并 / B2 单次 CAS 原子写 + `event.reminder_limit` / `created` 证据消费 / 经典包 chat `classic-chat-dbd929dc.js` 已随 `029924b7` 合入；时区持久化 061 + 最终时区规则已随 `4aebab83` 合入；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入；Phase2B-2 已随 `6c91f398` 合入（HEAD `e2a2b294`，均待复审 / 验证；详见 PHASE1.5 §1.5 与 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md)）**；**Phase2C-1 已随 `0e80a2a2` 合入、task-81 已随 `0ed08911` 合入（均待复审 / 验证）；Phase2C-2 已随 `3d5a9420` 合入；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）：本地 mock HTTP E2E 回归（task-85 当时 probe 26→28；manifest 5293→5295；总 93→95；Phase2C-3 当前 probe 29 / engine 50 / manifest 5295→5300 +5 / 总 100/100；loop evidence 310；仍只读日程 + 任务，无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不读写生产 DB、不返回用户路径；无 claimGuard）**（详见 PHASE2A 文档 §11）。**Phase 1.5B 实现项已清空（时区持久化已实现并合入，待复审 / E2E）**；p5 **5300 cases / 623 files**（Phase2C-2 本体 +4 + task-85 回归 +2 = +6：engine 43→46、probe 25→26；历史 Phase2C-1/task-81 +24；总定向 100/100；累计 5200→5300 +100；archtest 20/20 实测；P5 全量 / build 待 Lead 实跑）；后续仅：旧 evidence 脚本不带 version 会 400（eval runner 已在 `029924b7` 修复）、nightly-actions 计数口径、`ownerTasks.js` 注释旧（非阻断）、`requestHash` 边角 / batch `timeZone` identity 敏感（已知边界）、真正的 shadow 接线 / 受控接入与更多域。见 [`PHASE1.5-EXECUTION-RELIABILITY.md`](./PHASE1.5-EXECUTION-RELIABILITY.md) §1.4 / §1.5 与 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md)；本表不回改。

| # | 差距 | 现状证据 |
|---|---|---|
| 1 | **没有统一操作状态机 / 操作账本**；动作直接执行 | 规则分支 `application/chat.js:325` → `chat/reply.js:1142-1177`（返回 `workAction`）→ `generateReply` `:1745-1801` 调 `toolContext.runWorkAction`；入口在 `app/api/chat/route.js:452-480` 直接 `performWorkAction` / `performEvent` / `applyExplicitTaboo` / `performArtifactFromText` 等；没有 PROPOSED→…→RECEIPTED 记录 |
| 2 | **确认只有布尔 `confirmed`**，无绑定 / 有效期 / 单次使用 | `server/tomorrow/runtime/registry.js:105-106`：`needConfirm && ctx.confirmed !== true` 只返回 `needs_confirm`；没有 `confirmationId`、`actor`、实体 / 版本 / `argsDigest` / `expiresAt`；`confirmed: true` 由调用方传入 |
| 3 | **幂等只是声明 + 同轮内存去重 + 自然键** | `runtime/registry.js:32`、`runtime/catalog.js:50-51` 仅声明 `idempotent`；`chat/reply.js:460-467,2088-2112` 的 `callMemo` 是进程内同轮 Map；`application/workActions.js:97-134,178-186,375-382,412-417` 是 title+start / title+schedule 查重；没有服务端 `operationId` / 持久化幂等键 |
| 4 | **没有写后回读环节** | 执行器成功即 `deliver(receipt)` + `closeWith`（`chat/reply.js:1790-1801`）；回执收集器只在收到领域事件时记录（`application/chat.js:49-173`）；下一轮才有 `receiptNotesFor` 重读（`chat/receiptStatus.js:16,56-81,113-129`），且只对最近 8 条；这是历史纠偏，不是执行时验证 |
| 5 | **失败 / UNKNOWN / 部分成功没有结构化回执** | `createReceiptCollector` 只处理 `event.created` / `reminder.created` / `routine.created` / `artifact.created` / `memory.updated`（`application/chat.js:57-152`）；失败（`worked.ok=false`）只返回文案 `message`（`chat/reply.js:1790-1792`），不产生 receipts；部分成功无模型 |
| 6 | **规则链与工具链两套建日程逻辑**，校验 / 幂等 / 回执不完全一致 | `performEvent`（`application/workActions.js:85-162`）vs `createEventFromTool`（`:360-401`）：后者无 `followup` / `pending` 写入、无 end/reminders 补齐；两者都只按 title+start 查重；工具 `event_create` 的提醒展示只取 `rems[0]`（`:396-400`），规则 `eventReceipt` 也只展示 `reminders[0]`（`:76-78`） |
| 7 | **无日程改 / 删 / 提醒增删工具** | chat 工具仅 `event_create`、`routine_create`（`lib/tools.js:153-190`）；`workActions.js:8` 未引入 `deleteEventFor`；`updateEventFor` 在对话链仅用于补 `end` / `reminders`；基线 B03/C02/E06 的「删不了」即证（`docs/plan/intent-alignment-eval/README.md:30`） |
| 8 | **没有确认单 / 取消语义**（计划任务除外） | `runs` 有计划级状态 `awaiting_confirm` / `executing` / `cancelled`（`server/store/sqlite.js:499-560`；`runService.js:203-258`）；聊天动作层没有对应状态；`workFollowups` 的 10 分钟 TTL 只是「要提前提醒吗」追问（`workFollowupStore.js:12-14`），不是动作确认 |
| 9 | **重放不是零写入**：重放不重复业务动作 / 工具 / 显式记忆 / 任务完成，但候选抽取 / 侧聊记忆可能重试 | `application/chat.js:357-365` replay 只重放已存文本；`chat/reply.js:995-997` replay 直接返回已存文本；`prepareOwnerReply` replay 不读记忆 / 不产生 context（`chat/context.js:355-361`）；消息 append 同 id 幂等（`messageStore.js:437-444`）。**但**：`application/chat.js:363` replay 且 `model.requestMode !== 'rule'` 时仍 `await admitMemory`（`admitMemory` 不跳过 replay，`:257-276`）；`chat/admission.js:367-398` 的侧聊 `saveAs` 在 replay 守卫 `:399` 之前，`TOMORROW_SIDE_MEMORY=1` 时重放可写侧聊记忆；`chat/admission.js:413-417` 候选管线 `memory.extract` 在 replay 时仍 `runJob`（`trigger: replay ? 'replay' : 'turn'`），`admitChatMemory` / `addPending` 会写候选；`requireReview` 与 `originId` / 同文 `existing` 去重可能兜住重复，但**待证**（§9 验收：无重复候选 / 侧聊记忆） |
| 10 | **跨账号隔离靠各层 owner 过滤，注册表不校验实体归属** | `runtime/registry.js:102` 只检查 `ctx.actor` 非空；`runtime/registry.js:105-106` 确认不看归属；owner 过滤在 `ownerStore.js:20-36`、`eventStore.js:12-14,35-37`、`workArtifactStore.js:126-137` 等领域层；全量工具 IDOR 盘点是 Phase 1 待办 |
| 11 | **R1-memory / R5 / R6 的评测观测尚不存在** | `scripts/eval/intent-alignment/score.mjs:60-125` 只有 R1–R4（R2 含 memory 子类，且为近似初判）；`run.mjs:95-108` 只记录新增候选、不记录撤销 / 复活 / 删除；R1-memory / R5 / R6 自动初判、确认 / 幂等 / 取消观测均待 Phase 1 补 |
| 12 | **记忆自动生效旁路（未按「零自动升级」强制）** | `loopScheduler.cjs:310-309` 的 `auto_memory_sweep` 在 `TOMORROW_EXTRACT_AUTO_APPLY==='1'` 时调 `sweepPendingExtractions` → `applyPendingCandidate` → `saveSubmittedFact` → facts + `removePending`（`extractAutoApply.js:10-11,53-112`；跳过 taboo / `requiresConfirmation` / 非陈述 hold，`:55-58`）；另 `TOMORROW_MEMORY_AUTO_COMMIT=1` 时 `chat/admission.js:422-437` 用 `splitForCommit` 把抽取结果直写（`memory/autoCommit.js:14-16,78-97,181-193`）；历史 2026-12-15 快照 `TOMORROW_EXTRACT_AUTO_APPLY=1`，`.env.example:35` 默认 0，`runtime-switches` 无此键，当前生产待核。→ 目标规则 vs 当前实现见 ROLE-PERMISSIONS §4；整改项（关 / 改 sweep + 测试）待 Phase 1 / 后续 |
| 13 | **R2-memory 自动初判只是近似；runner 快照只取 global** | `score.mjs:109-111` 可输出 `sub:'memory'`，但条件是「回复声称记住了 + 本轮无 `memory:add` + 非 `expect.memoryKnown` + 全沙箱 `committedMemory === 0` 豁免」，**不要求出现 `memory:cand`**；`run.mjs:80` 取 `/api/tomorrow/memory?scope=global`（默认隐藏 meta_test / system_outcome 等），`run.mjs:95-108` 只记候选新增；全量 R1-memory / R5 观测需读全量 `memory.json` 等，待 Phase 1 整改 |

## 12. Phase 1 最小落地顺序（供拆任务，不在本期实现）

1. **操作记录 + 幂等键**：服务端 `operationId`、持久化 before-execute、同键重放 / 冲突、UNKNOWN 对账；覆盖规则链与工具链的统一执行入口（先覆盖日程 / 提醒 / 任务 / 记忆删除）。
2. **确认绑定**：确认单存储、绑定字段、TTL、单次消费、取消；先用于删除类 / 记忆删除 / 多目标歧义；复用或对齐 `runs` 的 `awaiting_confirm` 语义。
3. **写后回读**：对新增 / 修改 / 删除按 §7 表回读；回读失败 → UNKNOWN；回执按 VERIFIED 结果生成；失败 / partial / UNKNOWN 也出结构化回执。
4. **日程 / 提醒工具补齐**：`event_update` / `event_delete` / 提醒增删（见 `CALENDAR-REMINDER-CONTRACT.md` §6），规则链与工具链走同一服务，去掉重复逻辑；修复缺时间 / 过去时间 / 一句两提醒 / 多提醒回执；**全天提前量按已定口径拒绝**（`ALL_DAY_REMINDER_BEFORE_DAY_START`；已随 `bddeb2b9` 合入的 `timeContract.js:336` 实现）。
5. **评测观测（Phase 1）**：v1.1 runner 读全量 `memory.json` + `extract-pending.json` + `erasures`，记录候选撤销 / 复活、删除、确认 / 幂等 / 取消；`score.mjs` 补 R1-memory / R5 / R6 自动初判、R2-memory 精确化；k=3 取最差；新报告与旧基线分列。**纯语义 vs 裸模型对照按 SCORECARD §8.4.2 属 Phase 2/3，不参与 Phase 1 门禁**（不列入本 Phase 1 必做）。
6. **回归**：PR #46–#54 相关测试、P5、archtest、build、perf、mobile gate 不弱化；不切 messages 主存。

## 13. Phase 2A 只读 Turn Engine（task-63；已随 `f9ca8e68` 合入，待复审 / 验证；历史口径：当时仅日程 / 仅 get_calendar_state，Phase2C-1 已扩两工具与只读任务域，见 §16）

> **范围**：Phase2A 当时为只读日程垂直切片的最小 Turn Engine 验证；**Phase2C-1 起已扩为只读日程 + 任务两域、两个只读工具与两 reader 必填（见 §14–§16；本节保留 Phase2A 当时口径）**；**未接入生产聊天 / 路由、不调真实 LLM、不开放任何真实写入、不改 `data/app.sqlite`**（仅新模块 + 测试 + 登记）。完整契约 / 边界 / 测试见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md)；本节只列写入执行契约视角下的关键边界；Phase2B-1 最终收敛见 §14。

- **与本契约 §3–§10 的关系**：Phase2A 是**只读**验证层，**不进入写执行链**——没有 `PROPOSED → VALIDATED → AUTHORIZED → EXECUTING → VERIFIED → RECEIPTED` 写状态、不产生操作账本 / effect、不调用 `kernel` / `writeActions` / 写 store / 通知 / 提醒投递；不改变写路径任何语义。
- **L3 只读状态（`readModels/turnState.js`，L3）**：`readTurnScheduleState(actor,{nowMs,limit=50})` 每次真实 `listScheduleEvents(actor,{limit:limit+1})` 新鲜读取（无缓存 / 无写）；owner 隔离 / 软删 / `start_at ASC` 沿用 eventStore；返回白名单事件 + `hasMore/returned/limit/readAt/timeZone:'Asia/Shanghai'`；非法入参 `TURN_STATE_INVALID_ACTOR/LIMIT/NOW`、读错原样上抛。
- **L4 工具面（`turnEngine/tools.js`，L4）**：唯一 allowlist `get_calendar_state`；schema `query<=80` / `limit 1..50`（默认 20）/ `additionalProperties:false`；上下文校验后未知或写工具名 → `TURN_TOOL_NOT_ALLOWED` **0 读取**；坏参数 → `TURN_TOOL_ARGS_INVALID` **0 读取**；仅合法才调用注入 `readScheduleState(actor,{nowMs,limit:50})`，按 title 子串（不区分大小写）过滤 + limit 截断；结果仅白名单字段 + `hasMore/returned/readAt/timeZone`；读失败 `TURN_READ_FAILED`；零 import、无写函数。
- **L4 循环（`turnEngine/loop.js`，L4）**：`runReadOnlyTurn({actor,text,history=[],nowMs,callModel,readScheduleState,maxToolRounds=4,maxToolCallsPerRound=3,maxHistory=12})`；请求 `{messages,tools:get_calendar_state,toolChoice,temperature:0}`；**Phase2A 当时首轮 `required` 强制读取 ≥1、后续 `auto`（历史口径；Phase2C-2 已改为两域强制先读 / 缺域对象 toolChoice，见 §17）**；assistant.tool_calls 原文回填 + `role:'tool'` + `tool_call_id`；每次调用新鲜读；历史仅最近 12 条 user/assistant 文本（剥 `tool_calls` / system / tool / 其它字段）；超轮或单轮 >3 → `TURN_MAX_TOOL_ROUNDS`；模型失败 / 缺 toolCalls → `TURN_MODEL_FAILED`；首轮无工具 / 未读即答 → `TURN_REQUIRED_READ_MISSING`；`callModel` / `readScheduleState` 全注入，loop 仅 import `./tools.js`，不 import fs / db / LLM / readModels / 写入口；**无 guard / 无内容检测**。
- **边界 / 不做项**：只读日程；不含任务 / 记忆 / 提醒投递 / 流式 / 多用户其他域；不接生产聊天 / 路由 / UI / reply；不调真实 LLM；自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13。**不代表已接入真实聊天 / 已上线**；Phase2A 已随 `f9ca8e68` 合入（待复审 / 验证）。
- **验证 / counts（Phase2A 当时）**：turn-state 8 + turn-engine 24 = **定向 32/32**（loop/tools 全 fake；turn-state 真实 eventStore + 临时 SQLite；无真实 LLM）、**archtest 20/20** 为 task-63 提供口径；Phase2A 当时 manifest **5232 cases / 621 files**（5200→5232 +32；历史值保留）；架构 additions 3 files（state L3 / tools+loop L4），layer-review evidenceLine state31/tools187/loop168；无新表 / 无迁移 / 不改 dual-track。

## 14. Phase 2B-1 最终收敛：严格性加固 + shadow 薄入口（无 claimGuard；task-73；已随 `1e0c6985` 合入，待复审 / 验证）

> **历史范围（Phase2B-1 当时）**：当时只读日程、工具 allowlist 仅 `get_calendar_state`、reader 仅 `readScheduleState`；**Phase2C-1 已扩为两个只读工具 `get_calendar_state` / `get_task_state`、只读任务域、`readScheduleState` / `readTaskState` 两 reader 必填（见 §16）**；本节其余内容保留 Phase2B-1 当时口径。`validateReadOnlyTurnInput` / `runReadOnlyTurn` 当前源码位置为 `:238` / `:310`（Phase2B-1 当时 `:211` / `:246`）。
>
> **范围**：最终收敛**只包含**严格性加固（`loop.js` / `tools.js`）+ 新 `shadow.js`（L4 薄入口）；**仍未接入生产聊天 / 路由 / UI / reply、不调真实 LLM、不读写生产 DB、不返回用户路径、不开放任何真实写入、不改 `data/app.sqlite`**（仅 `shadow.js` 新 L4 模块 + `loop.js` / `tools.js` / `turn-engine.test.mjs` / 登记改动；`package.json` `p5TestFiles` 无新文件）。完整契约 / 边界见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §6；本节只列执行契约视角关键边界。

- **与写执行链的关系（Phase2B-1 当时）**：Phase2B-1 仍是**只读**验证层，不进入 §3–§10 写执行链、不产生操作账本 / effect、不调用 `kernel` / `writeActions` / 写 store / 通知 / 提醒投递；**当时只读安全边界 = 工具 allowlist（仅 `get_calendar_state`；Phase2C-1 已扩两工具与只读任务域，见 §16）+ 无写工具 / 无写函数 / 静态无写入口 + 依赖注入（callModel / readScheduleState；Phase2C-1 加 readTaskState）+ 轮数 / 调用数 / 历史有界 + 首轮强制读**；**不把 system prompt、任何文本检测或模型口头承诺当安全边界**。
- **范围裁决：claimGuard 已评估但撤回（不发布 / 不集成 / 不存在）**：曾评估 deterministic 写入完成声明检测；多轮独立复审发现基于正则 / 词表的声明检测持续存在自然句误杀 / 漏判，决定**不发布、已撤回集成**，不作为风险接受项保留。`turnEngine/claimGuard.js` **不存在**；`loop.js` **不调用任何 guard / 不集成任何写入声明检测**；`TURN_ERROR_CODES` 仍为 **6 个**，**无 `TURN_WRITE_CLAIM_BLOCKED` / 任何写入声明拦截错误码**；无该层登记 / 无该测试。**最终回答仅校验非空字符串并原样返回**（不做内容检测 / 拦截 / 改写）；未来若要声明层防护需另行设计（不在本轮）。
- **严格性加固（`turnEngine/loop.js` / `tools.js`，L4）**：`loop.js` 导出 `validateReadOnlyTurnInput(options = {})`（`:211`），`runReadOnlyTurn(options = {})` 入口第一行调用（`:246`）；`options` 须为非 null / 非数组对象（null / 数组 / 原始值 / 函数等 → 固定中文 `TypeError`，不泄露原生英文错误）；`actor` 仅非空 string（trim 后非空；loop / tools 非法 → `TypeError`、**0 依赖调用**；合法字符串原样透传、不擅自 trim）；`response.ok` 仅 `undefined` 或 `=== true` 可继续（`false`/`0`/`'false'`/`null`/`''`/`1`/`'true'`/对象/数组 → `TURN_MODEL_FAILED`）；每次出站 `callModel` 的 `messages` 深拷贝 `tool_calls`（含 `function`、嵌套对象 / 数组、附加字段、WeakMap 兜底循环引用；内部回填仍保存模型返回原文，callModel 修改不污染内部 / 后续轮次）；`nowMs` 安全范围 **`[-8.64e15, 8.64e15−8h]`** 且 `nowMs+8h` 合法（极端 → `TypeError`、无 NaN 墙钟；loop / tools / `buildTurnSystemPrompt` 同口径）；`tools` 上下文校验后 allowlist 先于参数解析 / 读取。**6 失败码不变**：`TURN_TOOL_NOT_ALLOWED`、`TURN_TOOL_ARGS_INVALID`、`TURN_READ_FAILED`、`TURN_MODEL_FAILED`、`TURN_REQUIRED_READ_MISSING`、`TURN_MAX_TOOL_ROUNDS`。
- **`turnEngine/shadow.js`（L4，仅 import `./loop.js`）**：仅 `import { runReadOnlyTurn, validateReadOnlyTurnInput } from './loop.js'`；`TURN_SHADOW_MODE = 'shadow'`（`:28`，与返回 `mode` 一致；旧 `'shadow-readonly'` 废弃）；`runShadowReadOnlyTurn(options = {})`（`:34`）**先 `validateReadOnlyTurnInput(options)` 预校验，再只转调 `runReadOnlyTurn(options)`**（`callModel` / `readScheduleState` 等全部注入，shadow 自身不直接调用）；返回 `{...turnResult, mode: TURN_SHADOW_MODE, readOnly:true}`（`mode/readOnly` 后置固定不可覆盖）。**仅入口参数预校验失败** → `{mode:'shadow', readOnly:true, ok:false, code:'SHADOW_INVALID_INPUT', message:'shadow 只读入口入参无效，未调用模型或读取依赖，未执行任何写入。'}`（固定中文、不调用任何依赖、不抛出；`runShadowReadOnlyTurn(null)` 安全中文；不回显原始 `error.message` / 入参）。**通过预校验后的运行时异常** → `{mode:'shadow', readOnly:true, ok:false, code:'SHADOW_FAILED', message:'shadow 只读入口运行时失败，已安全停止（未执行任何写入）。'}`（固定文案、不抛、不回显原始错误、**不宣称未调用模型**——异常时依赖可能已被调用过）。**不附加任何内容检测 / 拦截**；不自行调真实 LLM / 不读写 DB / 不写 / 不接生产 / 不返回用户路径（离线对照 / 评测 / 日志审计 only）。
- **边界 / 不做项（Phase2B-1 当时）**：当时只读日程、不含任务；Phase2C-1 已扩只读任务域与 `get_task_state`（见 §16）。不含记忆 / 提醒投递 / 流式 / 多用户其他域；不接生产聊天 / 路由 / UI / reply；不调真实 LLM；**自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13**；下一步真正的 shadow 接线 / 受控接入与更多域。**不代表已接入真实聊天 / 已上线**；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入（待复审 / 验证）；Phase2B-2 见 §15；不写成已通过复审 / 已提交 / 已上线。
- **验证 / counts（Phase2B-1 当时）**：turn-engine 24→**33（+9：strictness / shadow / validate）**；turn-state **8** 不变 = **定向 41/41**（loop/tools 全 fake；turn-state 真实 eventStore + 临时 SQLite；无真实 LLM）；**archtest 20/20**（实测）；P5 全量 / build 待 Lead 实跑；manifest **5241 cases / 621 files**（5232→5241 +9；files 621 不变；历史 5200 / 5232 保留）；架构 additions **4 文件**（state3 / tools4 / loop4 / shadow4；size **416**）、layer-review **416 entries（行）**，evidenceLine **state31 / tools197 / loop246 / shadow34**（当前 Phase2C-1 见 §16：100/100、5300/623、additions 5/417、evidence 31/281/267/69/34）（无 claimGuard 层登记）；无新表 / 无迁移 / 不改 dual-track。

## 15. Phase 2B-2：手动只读 shadow 探针 CLI（历史：task-74 / task-75 / task-76 修正 / task-77 终校；已随 `6c91f398` 合入，待复审 / 验证）

> **历史范围（Phase2B-2 当时）**：`scripts/turn-shadow-probe.mjs`（手动 CLI 探针）+ `server/tomorrow/turn-shadow-probe.test.mjs`（当时 **24 tests**：task-75 时 20 + task-76 修正 +4）；`package.json` `p5TestFiles` 当时 628；`scripts/p5-manifest.json` 当时 **5265 cases / 622 files**（Phase2B-2 总计 5241→5265 +24、files 621→622 +1）。**当前总量见 §18**（Phase2C-3：probe 29 / manifest 5300 / 623 / patterns 629 / taskState 13 / engine 50 / 总 100/100）。**无 layer additions（Phase2B-2 当时）；无 claimGuard；非生产 / 非自动 A/B / 不接聊天 / 不返回用户路径 / 生产代码不得 import·调用。**

- **与写执行链的关系**：Phase2B-2 是**手动只读探针**，不进入 §3–§10 写执行链、不产生操作账本 / effect、不调用 `kernel` / `writeActions` / 写业务 store / 通知 / 提醒投递；只读安全边界为工具 allowlist（Phase2B-2 当时仅 `get_calendar_state`；Phase2C-1 已扩两工具，见 §16）/ 无写工具 / 无写函数 / 依赖注入 / 静态无写入口；**不把 system prompt、文本检测或探针脚本当作生产安全边界**；探针不写业务、不写文件、不写 DB（**唯一例外：调用链既有 eventStore `ensure` 首次可能创建 / 初始化 `STORE_DATA_DIR` 空库 / 表**——只对临时隔离 `STORE_DATA_DIR` 或已初始化隔离副本运行，不指向真实 / 生产 `data/app.sqlite`）。
- **定位 / 依赖（手动、非生产）**：非生产 shadow hook、非自动 A/B 对比 / 自动评测、不默认启动、不参与 / 不代替自动对比、不接 chat / 路由 / UI / reply、不返回用户路径；`content` 不是用户可见回复 / 已生效动作；生产代码不得 import / 调用。静态 import 仅 `node:url`；业务模块按需动态 import；导出 `runTurnShadowProbe` 只用注入依赖（单元测试全 fake）；只有 CLI main 注入真实 `lib/llm.complete` + `readTurnScheduleState`（Phase2C-1 加 `readTurnTaskState`，见 §16）；`import.meta.url` 守卫直接执行，import 不读 stdin / 不建库 / 不退出。
- **CLI main 诊断静默窗口（task-76 最终）**：`withCliEmitWarningSilenced(run)` **仅**静默 `process.emitWarning`；`withCliConsoleSilenced(run)` **仅**静默 `console.error/warn/log`；两者 `await run()` 并在 `finally` 无条件恢复；**只在 CLI main 使用**（外层 emitWarning 包住模块加载 + 执行、内层 console 包住真实依赖加载 + 真实 complete 调用）；**导出 `runTurnShadowProbe` 不静默/不吞并发 warning · console**。
- **门禁 / stdin / 退出码 / stderr**：需 `DEEPSEEK_API_KEY`（`sk-` 前缀）+ `REAL_MODEL_ENABLED=1`，否则固定 `CONFIG` stderr + exit 2、不加载业务模块 / 不读 stdin / 不碰 DB（不静默 mock）；stdin 流式 ≤64KiB 单 JSON（仅 `actor`/`text`/`history`/`nowMs`；未知顶层键 / 注入覆盖键拒绝；actor 非空≤256、text 非空）；非法 / 超限固定 `INPUT` / `STDIN_TOO_LARGE` + exit 2、不回显、不建库、不进入模型；stdout 单行安全 report（`probeVersion:1 / mode:'shadow' / readOnly:true` + 成功 `content/rounds/reads/modelCalls/toolCalls` 或失败 `code/message` + counts；无 actor / 全量日程 / 原始异常 / 密钥）。**退出码：只要产出 report 即 exit 0（含 `SHADOW_FAILED` / 模型 / provider 失败）；未产出 report 的配置 / 输入（含 `SHADOW_INVALID_INPUT`）/ 超限 / 加载 / 外层失败 → stderr 固定常量 exit 2、stdout 空**。
- **provider 失败 / 重试 / 超时 / circuit**：`lib/llm.js` 的 `[llm] ...` 诊断仅在 CLI main 的加载 + complete 窗口被静默，不落 stderr；stdout 单行安全 report（典型 `TURN_MODEL_FAILED` 固定文案、`rounds:0, reads:0, modelCalls:1`），**exit 0、stderr 空**；不泄漏 `[llm]` / fetch failed / actor / text / key / 端口 / 日程 / `events` / `tasks`；不建库。
- **Phase2B-2 当时 counts**：24 tests（20+4）；定向 65/65（state8 + engine33 + shadow-probe24）；manifest 5265/622；这些为历史值保留；**当前值（task-91/92 Phase2C-3 后）**：probe 29 / engine 50 / taskState 13 / state 8 = 100/100；manifest 5300/623；见 §18（Phase2C-3）与 §17（Phase2C-2 历史）。

## 16. Phase 2C-1：只读任务域 + `get_task_state` + 两 reader 必填 + shadow / probe 适配（task-78 / task-79 / task-80 + task-81 加固 / task-82 文档；Phase2C-1 已随 `0e80a2a2` 合入；task-81 已随 `0ed08911` 合入；当前 Phase2C-2 见 §17）

> **范围**：新增 `turnEngine/taskState.js`（L4 只读任务读取模型）+ `tools.js` **第二只读工具 `get_task_state`** + `loop.js` 两 reader 必填 / **两域强制先读（Phase2C-2：`scheduleRead && taskRead`、缺域对象 `toolChoice` 强制补读、只读一域 final 被拒；见 §17）** + `shadow.js` / `scripts/turn-shadow-probe.mjs` 适配 `readTaskState`；新增 `turn-task-state.test.mjs` **13 tests**（Phase2C-1 新增 11 + **task-81 加固 +2**：源码静态只读边界 `:562`、脏 id 防护 `:603`）。**仍只读（日程 + 任务两域）、无写工具 / 无任务写操作、不接生产聊天 / 路由 / UI / reply、不自动启动、不调真实 LLM（除显式 CLI 配置）、不读写生产 DB、不返回用户路径；无 claimGuard。** 完整契约见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §10。

- **`turnEngine/taskState.js`（L4，`:69`，evidenceLine 69）**：`readTurnTaskState(actor,{nowMs,limit=50})` → `application/tasks.listTasks(actor, limit+1)` 每次新鲜读取当前 actor **全部任务**（含 `done` / `cancelled` 等各执行状态，**最新在前** rowid DESC；authn 按 actor，demo / 旧模式沿用 store 单 owner）；tasks 仅 **10 键白名单** `id/title/status/disposition/dueAt/completedAt/updatedAt/createdAt/projectId/version`（无 description / result / checkpoint / summary / owner / leaseToken / workerId / memoryRefs 等；**task-81 加固：`id` 仅非空 string 原值保留、不 trim / 不改写；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null，不透传复合对象秘密；其余字段仅安全标量：title / status 非 string→null、disposition 非空 string 否则 pending、dueAt 仅 number / string→ISO 或 null、projectId 非空 string 否则 null、version 安全正整数否则 null、对象 / 数组任何字段不入输出；已有源码静态只读边界测试 `turn-task-state.test.mjs:562`（唯一 import 逐字 `{ listTasks } from ../application/tasks.js`、唯一模块说明符、无 require/动态 import/import.meta/createRequire/re-export、仅导出 readTurnTaskState 单行签名、listTasks(actor,limit+1) 仅一次、无写函数/写动作/fs·db·network·SQL·env/eval·Function·globalThis）与脏 id 测试 `:603`**）；`title`←title/回退 name；`dueAt` 毫秒→ISO、其余时间 ISO→ISO/null；缺失 disposition 默认 `pending`；`version` 安全正整数 else null；`hasMore=limit+1`；`readAt` 来自 nowMs、`timeZone:'Asia/Shanghai'`；`actor` 非空 string（`TypeError` `TURN_TASK_STATE_INVALID_ACTOR`）、`limit` 1..50 整数（`RangeError` `TURN_TASK_STATE_INVALID_LIMIT`）、`nowMs` 有限（`RangeError` `TURN_TASK_STATE_INVALID_NOW`）；读取异常原样上抛；**无缓存、返回值不共享可变引用、已初始化后读取零写**；仅 import `application/tasks.js` `listTasks`，无写函数。
- **`tools.js`（`:281`，evidenceLine 281）**：allowlist 两工具 **`get_calendar_state` / `get_task_state`**（`TURN_READ_TOOL_NAME` / 新 `TURN_TASK_READ_TOOL_NAME='get_task_state'`）；同 schema `query≤80` / `limit 1..50` 默认 20 / `additionalProperties:false`；`isTurnReadToolName` 仅精确两名称；任务 query 按 title/name 大小写不敏感子串、limit 截断、`hasMore=matched>limit||snapshot.hasMore`；`TURN_TASK_FIELDS` 10 键白名单（同上；**id 仅非空 string 原值保留，脏 id→null**；非标量 / 内部字段剥离）；任务读取抛错 / ok!==true / tasks 非数组 → `TURN_READ_FAILED` 固定 **“读取当前任务状态失败。”**；日程仍固定“读取当前日程状态失败。”；写任务工具（`task_create` / `task_complete` 等）/ 未知 / 变体名称 → `TURN_TOOL_NOT_ALLOWED` **0 读取（两 reader 均不触发）**；`executeReadOnlyTurnTool` 上下文需同时注入 `readScheduleState` 与 `readTaskState`（缺任一 TypeError）；无写函数 / 零 import。
- **`loop.js`（`:310`，evidenceLine 310；`validateReadOnlyTurnInput` `:238`）**：`readScheduleState` / `readTaskState` **两 reader 同为必填函数**（缺任一 / 非函数 → TypeError、0 依赖；shadow / probe 缺 → `SHADOW_INVALID_INPUT`）；**Phase2C-1 当时**首轮 `toolChoice:'required'` 任一允许只读工具成功读一次即可、后续 `auto`、只读一域可 final 为**历史口径**；**Phase2C-2 起（§17）任何 final 前两域各成功读至少一次（`scheduleRead && taskRead`），首轮 required，缺任务→对象 `{type:'function',function:{name:'get_task_state'}}`、缺日程→`{...get_calendar_state}`、两域都缺→required、两域齐→auto（每轮重算）；只读一域 final→`TURN_REQUIRED_READ_MISSING`；模型忽略强制补读 fail-closed**；两 reader 均传给 `executeReadOnlyTurnTool`，同轮混用逐条回填、各自独立新鲜读取（不串读 / 不缓存）；prompt 更新为两工具 / 两域读取事实 / 禁止写（含任务 create·complete·cancel）/ 未读不得断言 / 只读提示”，Phase2C-2 起为 8 条规则（任何回答前两域各成功一次；只读一域被拒；可同轮并行；缺域系统强制补读不得忽略；`buildTurnSystemPrompt` 现 `:160`）；错误文案更新为 **“读取当前日程或任务状态失败，未完成本轮回答。”** / **“模型未先读取当前日程和任务状态，已拒绝直接作答。”** / allowed 列表两工具；**6 失败码不变**（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS`）；严格性（actor / response.ok / 深拷贝 / nowMs / history / 轮数）保留；**最终回答仍仅校验非空字符串并原样返回、不做内容检测（无 claimGuard）**。
- **`shadow.js` / probe**：shadow 仍 L4 仅 import loop；`readTaskState` 随 options 透传；缺 → `SHADOW_INVALID_INPUT`；其他错误壳 / `SHADOW_FAILED` / mode/readOnly 后置不变；evidenceLine 仍 34。probe 依赖新增 `readTaskState`（导出 helper 全注入；CLI main 真实懒加载 `turnEngine/taskState.js` 的 `readTurnTaskState` 并注入）；`buildProbeOptions` 透传 `deps.readTaskState`；input 白名单不变；门禁 / 双诊断窗口 / provider 失败 stderr 空·exit0 / 安全 report 形状不变；**Phase2C-1 当时 probe tests 24→25**（“只调 `get_task_state` 一轮成功”为历史口径，已被 Phase2C-2 取代）；**Phase2C-2 适配后 probe tests 26**（原 Phase2C-1 任务先读测试改为对象强制补读 `get_calendar_state` 后两域齐 final；新增 `:1308` 只读日程后忽略强制补读任务直接 final → `TURN_REQUIRED_READ_MISSING`、第二次请求对象 `get_task_state`、task reader 0 次、report 无 content / toolCalls、不泄原文 / 日程 / 任务；见 §17）。
- **测试 / 架构 / counts**：`turn-task-state.test.mjs` **13**（Phase2C-1 新增 11 + task-81 加固 +2：源码静态只读边界 `:562`、脏 id 防护 `:603`；真实临时 SQLite：两 owner 隔离 / 全量 / 10 键白名单排除 / id 标量规则 / 字段投影 / limit-hasMore / 默认 50 上限 / 非法 actor·limit·nowMs / 新鲜读取 / 不共享引用 / 已初始化零写 / 读取失败原样上抛）；turn-engine **50**（Phase2A 24 + Phase2B-1 9 + Phase2C-1 10 + Phase2C-2 +3 + **Phase2C-3 +4**：`:3203`/`:3274`/`:3365`/`:3415` 完整快照覆盖/局部不算/attempted 分支配；Phase2C-2 时为 43，历史测试见 §17）；probe **29**（24+1+1+2+1：Phase2C-2 适配见 §17；task-85 +2；Phase2C-3 +1 `:1739`）；turn-state **8**；总定向 **100/100**；archtest **20/20**（实测）；manifest **5300 cases / 623 files**（当前 100/100：Phase2C-3 +5（engine 46→50 +4、probe 28→29 +1）；manifest 5295→5300 +5，仅 turn-engine.test.mjs / turn-shadow-probe.test.mjs 两 hash 变；总 100=state8+taskState13+engine50+probe29；历史 Phase2C-2 本体 5289→5293 +4（engine+3, probe+1）；历史 task-85 E2E 回归 5293→5295 +2（probe 26→28，总 93→95）；files 623 不变；taskState.js 源码 hash 不在 p5 manifest；历史 Phase2C-1/task-81 增量 5265→5289 +24 = 本体 +22 + task-81 +2；当前 5265→5300 +35；files 622→623 +1 在 Phase2C-1 时计入）；`package.json` `p5TestFiles` **629** 不变（patterns **629**）；**additions 5 文件 / size 417**（state3 / tools4 / loop4 / taskState4 / shadow4）；layer-review **417 entries（行）**；evidenceLine **state31 / tools281 / loop310 / taskState69 / shadow34**（loop `:290→310` 为 Phase2C-3 完整快照覆盖；历史 267→290 为 Phase2C-2；`validateReadOnlyTurnInput` `:238`、`runReadOnlyTurn` `:310`）；`scripts/turn-shadow-probe.mjs` 不进层图；无 claimGuard 层登记；P5 全量 / build 待 Lead 实跑（待补结果）；HEAD **`e2a2b294`**（task-81 已合入；Phase2C-1 `0e80a2a2` 已合入）；**Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；历史 task-85 本地 mock HTTP E2E 回归（probe 26→28；manifest 5293→5295 +2；总 93→95）；当前 Phase2C-3 engine 50 / probe 29 / manifest 5295→5300 +5 / 总 100/100**（不写成已通过复审 / 已提交 / 已上线）；历史 5265/65/24/20、5241/41/33、5232/32、5287/87/11、5289/89/43/25 保留。

## 17. Phase 2C-2（历史阶段；当前 Phase2C-3 见 §18）：两域强制先读 + 对象 `toolChoice` 强制补读（task-83 实现 / task-84 / task-86 文档；已随 `3d5a9420` 合入；task-85 E2E 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证））

> **范围 / 状态**：只改 `turnEngine/loop.js` 的“先读”契约 + 相应测试 / `layer-review` / `manifest`；**Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；本地 mock HTTP E2E 已随 `994e8e04` 合入（待复审 / 验证；历史 task-85 probe 26→28 / manifest 5293→5295 / 总 93→95；当前 Phase2C-3 engine 50 / probe 29 / manifest 5295→5300 +5 / 总 100/100）**；HEAD **`e2a2b294`**（task-81 已合入；Phase2C-1 已随 `0e80a2a2` 合入）；**不写成已通过复审 / 已提交 / 已上线**。**仍只读（日程 + 任务两域）、无写工具 / 无任务写操作、不接生产聊天 / 路由 / UI / reply、不自动启动、不调真实 LLM（除显式配置 CLI）、不读写生产 DB、不返回用户路径；无 claimGuard；6 失败码不变；最终回答仍仅校验非空字符串并原样返回、不做内容检测**。完整契约见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §5 / §11。

- **历史（Phase2C-2 当时；Phase2C-3 当前完整快照契约见 §18）——两域强制先读**：`runReadOnlyTurn` 维护 `scheduleRead` / `taskRead`（按成功工具名置位：`get_calendar_state`→scheduleRead、`get_task_state`→taskRead；`loop.js:460-461`）；**任何最终回答（`toolCalls:[]`）前必须 `scheduleRead && taskRead`（两域各成功读取至少一次）**；只读一域 / 重复同一域 / 首轮直接答 / 忽略强制补读直接 final → **`TURN_REQUIRED_READ_MISSING`**，固定文案 **“模型未先读取当前日程和任务状态，已拒绝直接作答。”**（`:355`），**无 content、无额外模型调用**；两域齐后 `content` 非空字符串才成功（否则 `TURN_MODEL_FAILED`）；最终回答原样返回、无内容检测。
- **`toolChoice` 每轮重算（`selectToolChoice(firstCall, scheduleRead, taskRead)`，内部 `:292`；调用点 `:322`）**：首轮（`modelCalls===0`）`'required'`；非首轮两域都缺→`'required'`；缺任务（已读日程）→对象 `{type:'function',function:{name:'get_task_state'}}`；缺日程（已读任务）→对象 `{type:'function',function:{name:'get_calendar_state'}}`；两域齐→`'auto'`；每次 `callModel` 仍带 `tools: TURN_READ_TOOLS` / `temperature:0`；两工具可同轮并行或分轮；每轮整批先校验再读取；上限内 auto 允许额外只读；每次工具调用各自新鲜读取。
- **忽略强制补读 fail-closed**：被强制补读某域时直接 final→因两域未齐→`TURN_REQUIRED_READ_MISSING`（无 content、不重试）；持续只调已读域 / 持续要工具→每轮仍强制对象指定缺失工具，不会把重复读已读域当作两域齐；触达 `maxToolRounds` 仍要工具→`TURN_MAX_TOOL_ROUNDS`（无 content）；两域对称（先任务后被强制日程同理）；**6 失败码不变**（`TURN_TOOL_NOT_ALLOWED` / `TURN_TOOL_ARGS_INVALID` / `TURN_READ_FAILED` / `TURN_MODEL_FAILED` / `TURN_REQUIRED_READ_MISSING` / `TURN_MAX_TOOL_ROUNDS`）；其余严格性 / 历史清洗 / 深拷贝 / 两 reader 必填 / 0 读取规则不变。
- **prompt（`:160`，8 条规则）**：任何回答前两域各成功调用一次；只读一域被拒；可同轮并行 / 分轮；缺域系统强制指定补读工具不得忽略；禁写 / 只读告知 / 不猜 / 仅两工具 / 不泄内部规则保留；prompt 不是安全边界。
- **tools / shadow / probe 不变部分**：tools.js 未改（两工具 / 同 schema / 白名单 / 写未知 0 读取 / 两 reader 必填）；taskState.js 未改（13 tests 含静态边界 `:562` / 脏 id `:603`）；shadow.js 未改，透传 options（含 `readTaskState`）并继承两域语义；probe 脚本本体未改；**Phase2C-2 当时 probe 测试适配 26 tests**（原 Phase2C-1 任务先读 `:376` 改为对象强制补读日程后两域齐 final；新增 `:1308` 只读日程后忽略强制补读任务直接 final→`TURN_REQUIRED_READ_MISSING`，第 2 次请求对象 `get_task_state`、task reader 0 次、`rounds=1, reads=1, modelCalls=2`、无 content / toolCalls、不泄原文 / 日程 / 任务）；**task-85 后 26→28（+2 本地 mock HTTP E2E，见 §18）**；probe 门禁 / CLI main 双诊断窗口 / provider 失败 stderr 空·exit0 / report 形状不变。
- **测试 / 架构 / counts**：turn-engine **43→46（+3）**（新测试 `:3039` 日程先读→对象强制任务→两域齐 auto final；`:3089` 只读一域 final 两向均 `TURN_REQUIRED_READ_MISSING`（`rounds=1, reads=1`、无 content、0 额外模型调用）；`:3112` 忽略强制补读：缺任务域直接 final→`TURN_REQUIRED_READ_MISSING`（`reads=1`、task reader 0、无 content）；持续只调已读日程（`maxToolRounds:2`）→每轮强制对象 `get_task_state`→`TURN_MAX_TOOL_ROUNDS`（`reads=2`、task 0）；对称只调任务→强制 `get_calendar_state`→`TURN_MAX_TOOL_ROUNDS`（schedule 0）；原 `:1349` 任务先读、`:2774` shadow 任务先读适配为对象补读日程→两域齐 final）；shadow-probe Phase2C-2 当时 **25→26（+1）**、task-85 后 **26→28（+2）**；state 8 / taskState 13 不变；Phase2C-2 当时总定向 **89→93/93**，task-85 后 **93→95/95**；Phase2C-3 后 **95→100/100**；manifest **当前 100/100：Phase2C-3 +5（engine 46→50 +4、probe 28→29 +1）；manifest 5295→5300 +5，仅 turn-engine.test.mjs / turn-shadow-probe.test.mjs 两 hash 变；总 100=state8+taskState13+engine50+probe29；历史 Phase2C-2 本体 5289→5293 +4（engine+3, probe+1）；历史 task-85 E2E 回归 5293→5295 +2（probe 26→28，总 93→95）、files 623 不变**、patterns **629** 不变；**additions 5 文件 / size 417**、layer-review **417 entries** 不变；evidenceLine **state31 / tools281 / loop310 / taskState69 / shadow34**（loop `:267→310`，`validateReadOnlyTurnInput` `:219→229`，`runReadOnlyTurn` `:310`；loop 条目 responsibility 更新）；archtest **20/20** 实测；P5 全量 / build 待 Lead 实跑；**Phase2C-2 本体增量 +4（历史）+ task-85 +2 → +6**；历史值 5265/65/24/20、5241/41/33、5232/32、5287/87/11、5289/89/43/25 保留；**HEAD `e2a2b294`（task-81 已合入）；Phase2C-1 `0e80a2a2` 已合入；task-85 E2E 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；不写成已通过复审 / 已提交 / 已上线；仍只读、非生产接入、自动化/CI 真实 LLM E2E 与真实聊天未做；Lead 手动真实模型验收见 PHASE2A §13；无 claimGuard**。

## 18. Phase 2C-3：完整快照覆盖（无有效 query + 生效 limit 50；task-91 实现 / task-92 文档；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；当前 docs task-93 未提交）

> **状态**：Phase 2C-3 已随 `e2a2b294` 合入（`turnEngine/loop.js` / `turn-engine.test.mjs` / `turn-shadow-probe.test.mjs` / `layer-review.json` / `scripts/p5-manifest.json`）；当前 docs task-93 未提交、待复审；不写成已提交 / 已通过 / 已上线**。**HEAD `e2a2b294`**（task-90 Phase2D PARKED 已合入；task-87 `04ea56de`、task-85 `994e8e04`、Phase2C-2 `3d5a9420` 已合入）；**当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）**。**counts**：engine **46→50（+4）**、probe **28→29（+1）**、state8/taskState13 不变 → 总定向 **95→100/100**；manifest **5295→5300（+5：engine +4、probe +1）/ files 623** 不变、patterns **629**；loop evidenceLine **290→310**；tools355/281、shadow62/34、taskState92/69、additions **5/417**、layer-review **417** 不变；archtest 20/20；P5 全量 / build 待 Lead 实跑。完整契约见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §15。
>
> - **覆盖读 = 成功调用 + 无有效 query（缺失 / 空串 / 纯空白 trim 后为空）+ 生效 `args.limit === 50`**；缺省20 / limit1..49 / 任何非空 query（即使 limit50）不算覆盖；带 query / 小 limit 的成功调用仍执行、计 `reads`、审计回填、可额外筛选，但不置 `scheduleRead`/`taskRead`；`limit:50` 且 `hasMore:true` 仍算覆盖（不猜缺失由 prompt 规则6约束）；重复 / 别名 / query 不可绕过；写 / 未知仍拒。
> - **最终 gate**：两域完整快照覆盖齐才允许 final；只读一域完整快照或仅局部读 final→`TURN_REQUIRED_READ_MISSING`（固定两域文案、无 content、无额外模型调用）；持续局部读 / 忽略强制补读触顶→`TURN_MAX_TOOL_ROUNDS`；6 码、上限、出站深拷贝、历史 12 条 user/assistant、nowMs 极值校验、严格无内容检测均不变。
> - **`toolChoice` 每轮重算**：首轮 `'required'`；两域齐 `'auto'`；恰缺一域→对象强制缺失工具；两域都缺完整覆盖：仅一域曾局部成功→强制另一域，两域都只局部成功→先强制 `get_calendar_state`，都未成功→`'required'`；忽略强制 fail-closed。
> - **prompt 规则 2 / 6**：回答前两域各成功完整快照一次（无有效 query + limit50）；只读一域或只做局部查询不算完成会被拒；局部可额外查询；可同轮并行 / 分轮；缺域强制不得忽略；`hasMore:true` 仍不猜缺失。
> - **测试**：engine 新增 `:3203` / `:3274` / `:3365` / `:3415`（+4）；probe 新增 `:1739`（+1；适配 `:1323` 与 E2E）；既有成功脚本改为完整快照（limit:50 无有效 query）。
> - **历史**：旧 Phase2C-2“任一成功读即覆盖 / 不限 limit”为历史，由 Phase2C-3 完整快照覆盖取代；历史计数 95/5295/46/28/290 等保留在 §16 / §17 / changelog；Phase2C-3 当前 100/100、5300/623、engine50、probe29、loop310。
