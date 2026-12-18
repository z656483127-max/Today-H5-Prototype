# 路由与回滚（ROUTING-AND-ROLLBACK）

> Phase 0 · task-25。代码读取基线 `593d7ad6`。
> 本文定义 **Phase 1 引擎路由 / 重放 / 回滚 / 快照 / 消息存储** 的约束。
> 现状先说清楚：**当前代码没有「会话级引擎」字段或开关**；一轮对话里规则分支、模型工具分支、联网套件分支、回退与 handoff 可以在同一轮内组合（§1）。「会话级引擎固定 / 不复用旧链重放」是**目标约束**，不是现有能力。

## 1. 现状：一轮对话里实际发生什么

### 1.1 现有路由组成（都在同一轮内）

| 组成部分 | 现状 | 证据 |
|---|---|---|
| ResponsePlan（行为合约） | 每轮在 `prepareReply` 里调一次 `planResponse`，归并 `routeIntent` / `gapDetect` / 附件等信号，决定 `mode / needs_action / needs_clarification / memory_action / suggestion_action / artifact_allowed`；默认不问、不记、不推、不生成 | `server/tomorrow/chat/reply.js:11-12,950-982,1105-1106`；`server/tomorrow/responsePlan.js:1-22` |
| 规则分支（确定性动作） | `workAction` 命中 → `generateReply` 走 `runWorkAction`（建日程 / 例程 / 任务 / 禁忌 / 产出 / 追问跟进 / 过去陈述）；落库同步执行、发事件、规则文案、`mode:'rule'` | `reply.js:1139-1177,1743-1802`；`app/api/chat/route.js:451-480` |
| 规则回执 / 澄清 | `model.requestMode === 'rule'` 分支：`autoDispatch` 派后台任务、结构化提问、文本提问；不调模型 | `reply.js:1803-1844` |
| 模型 + 工具循环 | `model.requestMode === 'real'`：先模型决策；有 `toolCalls` → `runTools` → 回填多轮（`TOMORROW_CHAT_TOOL_LOOP=1` 才开循环，否则单轮 follow-up）；工具含 `task_*`、`event_create`、`generate_document`、`memory_*`、`agent_task_*` 等 | `reply.js:450-539,2024-2164,2250-2287`；`runtime/catalog.js:13-33`；`lib/tools.js` 工具清单 |
| 官方联网套件 | `suite` 命中先用 DeepSeek 服务端工具；失败且无 billing 预占时**回退**到普通工具链（`tools = reply.fallbackTools`） | `reply.js:1951-2004` |
| handoff（代理目标交接） | `handoff_to` 可把一个 **route target** 交给另一个目标；有 hop 上限 / 防环 / 失败显式回执（`route.failed`），不静默 | `reply.js:600-610,2059-2062,2127-2145`；`intentRouter` 的 `routeHandoffRequest / ROUTE_HANDOFF_LIMIT`（`reply.js:21`） |
| 安全门控 | `withoutArtifactTools(…, plan)` / `gateAskTool(…, plan)` 在工具下发前按 plan 剥掉产出工具 / 限制 `ask_user`；`judgmentGuidance` 按 plan 给追问引导 | `reply.js:747-882,882-915,1235-1236` |
| 语义影子 | `TOMORROW_SEMANTIC_JUDGE=shadow` 才调语义判断，只记录、不生效；默认关；`roleModel` 的 `chat.judge` stage=`observing` | `application/chat.js:26,319-326`；`judge/roleModel.js:22-25`；`registry` 无关 |
| 底座统一入口 | `TOMORROW_RUNTIME_V1=1` 时聊天工具经 `runtime/registry.js` 的 `invoke`（开关 / 参数 / 确认 / 预算 / 超时 / 记账 / 留痕）；否则走旧 `executeTool`。代码默认关（`runtimeV1Enabled` 仅 `=== '1'`） | `runtime/registry.js:13,90-134`；`application/chat.js:200-225`；`reply.js:475-479`；代码默认 vs 清单：`scripts/ops/runtime-switches.json:41`；`docs/deployment-flags.md:51,207`（生产要求显式 0） |

### 1.2 现有「重放」：不重复业务动作 / 工具，但不是零写入（候选抽取 / 侧聊记忆可能重试）

- 用户消息落库后，若同轮已存在 assistant 回复（`missingItems` 命中 assistant），`openChatTurn` 标记 `replay`（`chat/turn.js:71-85`）；`seq < user.highWatermark` 且非 replay → `chat.turn_superseded` 409（`:83-85`，防旧请求覆盖新消息）。
- `runChatInner` 的 `replay` 分支：`emit('turn.started')` → 重放已存文本 `message.delta` → `turn.completed`；**不重新执行** `workAction`、工具调用、显式记忆（`rememberExplicit`）、`autoCompleteSpoken`、followup（这些都有 `!replay` 或不在 replay 分支）。**但**：当 `model.requestMode !== 'rule'` 时仍 `await admitMemory(turn, signal, emit, replay.text)`（`application/chat.js:357-365`；`admitMemory` 本身 `:257-276` 不跳过 replay）。
- `admitMemory` → `storeCompletedTurnMemory` 的现状（`chat/admission.js:361-417`）：
  - **侧聊记忆**：`TOMORROW_SIDE_MEMORY === '1'` 且 `conversationId !== 'main'` 且 `memoryGate.action !== 'skip'` 时，`createMemoryStore().saveAs('chat', …)` 在 `if (!replay)` 守卫**之前**（`:367-398`，守卫在 `:399`），所以 replay 也会尝试写侧聊记忆（历史 2026-12-15 快照 `TOMORROW_SIDE_MEMORY=1`；当前生产待核）；
  - **候选抽取**：候选管线开启时，`memory.extract` 在 replay 下仍 `runJob(..., { trigger: replay ? 'replay' : 'turn' })`（`:413-417`），`admitChatMemory` → `addPending` 会写候选（`admitChatMemory` 内 `addPending` 在 `:140`；`extractStore.addPending` 有同文 / `originId` 去重与 `requiresConfirmation`，但「重放不重复写候选」**待证**）；
  - legacy 分支的后台 `maintain/reconcile/gloss` 等被 `if (!replay)` 跳过（`:399-407,418` 起）；`autoCommit` 直写分支同样在 legacy `!replay` 内；`memoryGate.action === 'skip'` 时返回空（`:408-411`）。
- `prepareReply` 在 `replay` 时直接返回已存文本（`reply.js:995-997`）；`prepareOwnerReply` 在 replay 时不读记忆 / 不读上下文（`chat/context.js:355-361`）；`rememberExplicit` / `autoCompleteSpoken` / `prefetchSemanticRecall` 等均 `!replay` 守卫（`application/chat.js:312-324`）；消息存储同 id append 幂等（相同内容 `created:false`，不同内容 `messages.conflict`；`messageStore.js:437-444`）。
- 结论：**当前同轮重放不重复业务动作 / 工具 / 显式记忆 / 任务完成，这是可保留的基础；但它不是「零写入」——候选抽取 / 侧聊记忆可能重试（有 origin / 同文去重待证），另有回执 `receipts` 只在保存新回复时写（replay 不重存）。** 重放 / 重试 / 对账还没有统一操作键（见 EXECUTION-CONTRACT §5）。

## 2. 目标：会话级引擎固定

### 2.1 定义

- **引擎（engine）** = 一组固定的「路由 + 决策 + 执行」实现及其工具目录 / 提示 / 校验 / 回执策略。候选（命名仅为示例，以 Phase 1 实现为准）：
  - `legacy-v1`：当前 `593d7ad6` 语义（既有规则 + 工具 + handoff），作为回滚目标；
  - `gated-v1`：新引擎（ResponsePlan 强约束 + 统一操作层 + 日历提醒新工具 + 确认 / 幂等 / 回读 / 新回执），Phase 1 逐步上线。
- **会话级固定**：一个 `conversationId` 在创建（或首次有动作 / 回复的轮次）时由服务端分配一个 `engineId`，持久化在会话元数据（建议 `convos.json` 之外的服务端会话记录或会话级表；当前没有该字段，Phase 1 拟增）；此后该会话每一轮（含重试、重放、压缩前情、切换设备 / 刷新）都使用同一引擎，**不中途换引擎**。`engineId` 只由服务端写；模型、请求体、前端 `noTools` 等不能改它。
- **为什么固定**：同一会话里一半轮次走旧规则链、一半走新引擎，会出现同义不同行为（例如旧链仍静默 0:00、新引擎会追问）、同一操作两套幂等 / 回执、评测无法归因。会话级固定让行为可预测、可回滚、可分桶评测。
- **引擎决定什么**：
  - 每轮的路由与决策流程（ResponsePlan 是否强制、哪些意图走规则、工具目录与确认策略、回执格式）；
  - 工具 / 能力目录（引擎只暴露自己清单内的工具；不能调另一个引擎的内部工具）；
  - 提示 / 注入策略（可保留共享的静态人格与事实注入，但门控、工具、回执必须按引擎）；
  - 结果写入：仍写**同一套权威源**（`app.sqlite` 日程 / 任务、`memory.json`、`work-artifacts.json` 等），不因引擎不同而分库 / 分表；否则回滚和跨会话状态又会分裂。
- **不能固定的东西**：用户的 `noMemory` / 无痕、显式 `noTools` 等单轮请求约束仍需在引擎内被尊重（它们不是换引擎，而是本轮限制）；`noMemory` 仍以服务端开关为准（`application/chat.js:227-230`）。

### 2.2 分配与迁移规则

| 场景 | 规则 |
|---|---|
| 新会话 | 服务端按当前开关 / 灰度分流（例如 `TOMORROW_CHAT_ENGINE` 或等价 flag，必须在 Phase 1 明确并进 env 登记；当前没有该 flag，待核）分配 `engineId`，写入会话元数据；同会话之后始终读它 |
| 已有会话首次遇到新引擎上线 | 未分配 `engineId` 的旧会话按「回滚默认」处理：固定为 `legacy-v1`，不追溯改写成新引擎（避免旧会话历史与新门控不一致） |
| 会话内 | 不换引擎。重试 / 重放沿用同一 `engineId`；handoff 只在本引擎的目标集内交接，**不是**换引擎（现有 `handoff` 是 route target，有 hop / 环检测：`reply.js:600-610,2059-2062,2127-2145`） |
| 显式迁移（仅运维 / 灰度需要时） | 只允许在**轮次边界**、且没有 `AWAITING_CONFIRMATION` / `EXECUTING` / `UNKNOWN` 未决操作时；服务端记录迁移前后 engine、原因、时间、操作者；清空旧引擎的 pending 确认与未完成操作；不允许在 EXECUTING 中切换；迁移后下一轮起用新引擎 |
| 回滚 | 见 §4：默认只影响新会话；已固定在新引擎的会话不静默退回旧链 |

### 2.3 路由纪律（新引擎内）

1. 每轮只有一个决策出口（ResponsePlan / 其继任合约）；`routeIntent`、`composerRoute`、`gapDetect`、`materialIntentOf` 等只提供信号，不各自决定用户可见的提问 / 写入 / 生成（当前 ResponsePlan 注释即此目标：`responsePlan.js:1-11`；但旧链仍保留多个入口，Phase 1 需在 `gated-v1` 内收口）。
2. 规则支路与模型工具支路只在「谁执行」上不同，**执行 / 校验 / 幂等 / 回读 / 回执走同一操作层**（EXECUTION-CONTRACT）；不能一条支路有回读、另一条没有。
3. 动作请求先过 `ResponsePlan` / `VALIDATED`：`mode=action|deliver` 且 `artifact_allowed` / 确认策略允许才开对应工具；`chat|answer|memory` 不注入任务缺件、不产文档（`reply.js:1105-1106,1235-1236`；`planGuidance` 等）。
4. 失败回退不能成为「偷偷换旧链」：新引擎里校验失败 → 如实失败 / 澄清 / 安全回复；**不得**在 `gated-v1` 的轮次里回退到 `legacy-v1` 再执行写入。若产品要「旧链兜底」，那必须整个会话本来就是 `legacy-v1`。
5. 工具 / handoff 只在本引擎目录内；不得由模型指定另一引擎或隐藏的 legacy 动作。

### 2.4 开关与灰度（Phase 1 设计，不实施）

- 需要一个明确的引擎开关 / 灰度策略（名称、取值、默认、是否进 `runtime-switches.json` / env 登记，待 Phase 1 定）；默认必须是**保守**（新引擎默认关或仅内部账号 / 白名单）。
- 当前 `TOMORROW_SEMANTIC_JUDGE`（语义影子 / 待 P2）与 `TOMORROW_RUNTIME_V1`（统一入口）都不是引擎开关：前者只记录不生效，后者只是工具统一入口且生产要求显式 0（`docs/deployment-flags.md:207`）；不能把它们当会话级引擎分流。
- 每个引擎 / 新能力必须有独立 flag 与独立回滚路径；禁止用一个总开关把多个未验证能力绑一起开。

## 3. 不复用旧链重放

### 3.1 三种「重放」要分开

| 类型 | 定义 | 规则 |
|---|---|---|
| **消息重放**（同 turnId 已有 assistant 回复） | 用户请求重试 / 刷新拉取，服务端已有该轮的 assistant 消息 | 只返回已存文本 / 事件；**不重新执行** workAction / 工具 / 显式记忆 / 任务完成（`application/chat.js:357-365`；`reply.js:995-997`）；回执 / 通知不重发。**但不是零写入**：非 rule 重放仍 `admitMemory`；侧聊记忆（`SIDE_MEMORY=1`）在 replay 守卫前可 `saveAs`；候选管线 `memory.extract` 仍跑、`addPending` 可能写候选（`application/chat.js:363`；`chat/admission.js:367-398,413-417`）。验收 = 无重复业务副作用、无重复候选 / 侧聊记忆、无新通知 / 推送（去重 / 幂等待证） |
| **操作重放**（同一 `operationId` 的重试 / 重复请求 / 工具循环重复 / 确认重放） | 执行可能已发生或未知，客户端 / 模型 / 用户再次提交同一动作 | 用幂等账本返回既有状态 / 结果；EXECUTING / UNKNOWN 只对账，不重跑副作用；确认单只能消费一次（EXECUTION-CONTRACT §4–§5） |
| **恢复重放**（崩溃 / 重启 / 超时后对账） | 上次执行到一半，进程重启或超时 | 从操作账本读未终态记录 → 查权威存储 / 投递记录 → 定档 VERIFIED / 继续 UNKNOWN；**不重新走一遍旧规则链**来「补做」 |

### 3.2 旧链不得用于重放 / 补做

- `legacy-v1` 的规则链（`performEvent` / `applyFollowupReply` / `performRoutine` / `applyExplicitTaboo` / `performArtifactFromText` 等）没有操作键、没有确认绑定、没有回读、没有失败结构化回执。**已进入新引擎（`gated-v1`）的轮次，重试 / 恢复 / 对账不得调用旧链来重做**——那会绕过幂等、确认、取消与 R6 约束。
- 旧链只在 `legacy-v1` 会话里继续按现状工作；它的修复（如 PR #46–#54）保持，不因为新引擎而上线「半新半旧」的混合重放。
- 「重放旧事件」只用于 UI 重建 / 历史回执：`receipts` 旧字段（`eventId` 等）继续兼容；但历史回执是「当时」，不是「现在」（AUTHORITY-MATRIX §0）。
- 若某轮 `replay` 命中但消息存储里没有旧链工具调用记录：回复仍只返回已存文本，**不补执行业务动作 / 工具**；但 `admitMemory` 的候选 / 侧聊记忆重试仍可能发生（见 §1.2），不能称「重放零写入」。当前 20261217-03 的 `receiptStatus` 已用「系统执行记录」注入下一轮来避免误否认（`chat/turn.js:116-121`；`chat/receiptStatus.js:1-9`），这是历史表达纠偏，不是重放执行。

### 3.3 重放路径的验收

1. 同 turnId 重试：回复一致；**无重复业务副作用**（不重复建 / 改 / 删任务、日程、提醒、例程、产物，不重跑工具 / 显式记忆 / 任务完成）；**无重复候选 / 侧聊记忆**（重放后的 `extract-pending.json` / `memory.json` 与重放前一致；去重 / 幂等待证）；无新通知 / 推送；无新 receipts / 账本 EXECUTING。
2. 同 `operationId` 重试：只返回首次结果；不出现第二行 event / 第二个通知 / 第二次推送。
3. 确认重放：第二次确认不执行；返回原结果或明确拒绝。
4. 取消后重放 / 取消后自动重试：不得执行（R6）。
5. 旧链的历史回执 / 消息仍可读、UI 不炸（`validReceiptList` 兼容：`messageStore.js:50-52,67-70`）。

## 4. 回滚

### 4.1 总原则：**无副作用才可回滚**

- **可回滚（无业务副作用）**：
  - 尚未 EXECUTING 的 `PROPOSED` / `VALIDATED` / `AUTHORIZED` / `AWAITING_CONFIRMATION`：撤销确认单 / 丢弃操作记录，回执写「未执行」；
  - 只读查询、计划 / 草案、校验、确认单、未执行的提示：直接丢弃；
  - 配置 / 开关 / 引擎分桶：改回旧值 + 重启 / 重新读取（见 §4.3）；
  - 文档 / 评测集 / 代码：revert 对应提交（需 Lead / PR 流程）。
- **不可直接回滚（有副作用）**：
  - 已写入 `app.sqlite` / `memory.json` / `work-artifacts.json` / `routines.json` 等：**不能靠改开关 / 回滚代码让数据消失**；只能做**补偿操作**（例如新建一次 `event_delete` / 任务取消 / 记忆删除 / 候选撤回），补偿本身是新操作：走 VALIDATED → AUTHORIZED（若需确认）→ EXECUTING → VERIFIED → RECEIPTED；回执如实说明「之前做了什么、现在补偿了什么」，不得假装没发生。
  - 已生成站内通知 / 已发 Web Push / 已启动后台任务 / 已外部发送：**不可撤回**（Push 无撤回；任务可取消但可能已部分执行）。回执说「已发出 / 已执行；无法撤回」，不能承诺「当没发生」；R6 的「取消后继续执行」以取消后是否仍有副作用为准。
  - 已返回给用户的错误信息：不能追溯篡改历史消息；只能用后续轮按权威源纠正 / 说明（现有 `receiptStatus` 就是纠正路径），并避免 R2 再次误报。
- **数据恢复（备份还原）不是操作回滚**：属于 ops / Lead 决策，必须走既有备份恢复流程、影响与窗口确认；不在本期文档授权范围内，也不能用来掩盖单次操作的失败。

### 4.2 失败 / UNKNOWN 时不能「回滚」什么

- EXECUTING 后超时 / 崩溃 → 状态是 `UNKNOWN`，不是「回滚到未执行」；必须按 EXECUTION-CONTRACT §9 对账；如果实际已写入，回执不能写成失败。
- 部分成功 → 已成功项不能靠回滚「消失」；只能补偿（新操作）并逐项说明；不能重做已成功项（R6）。
- 禁止：`rollback` 时删除 / 修改审计账本、历史回执、通知记录来「抹掉痕迹」；账本是事实，只追加。

### 4.3 引擎 / 开关回滚规则

| 回滚对象 | 做法 | 对已固定引擎的会话 | 数据影响 |
|---|---|---|---|
| 新引擎（如 `gated-v1`）总开关 | 置回关 / 旧值（+ 重启，按 env 注入路径；当前开关机制见 `scripts/ops/runtime-switches.json:4`；运维由 Lead / ops 执行） | **新会话**一律分到 `legacy-v1`；已有会话保持原 `engineId`，不静默换链（§2.2）。若必须立即止损：关闭新引擎的写入口（新动作直接拒绝 / 仅只读回复），并在会话 / 操作账本记录；不要让新引擎会话偷偷回退旧链执行。用户新开会话即走旧引擎 | 无数据迁移；已有数据留在同一权威源，旧引擎可读（同一表 / JSON） |
| 单个新能力 flag（如新日程工具、确认策略） | 置回旧值 / `0` + 重启 | 已固定 `gated-v1` 的会话：该能力关闭后返回 `capability.disabled` / 降级为澄清（不执行写）；不得回退到旧链补做 | 不删已产生数据；未执行操作无副作用 |
| `TOMORROW_RUNTIME_V1` | 置 `0` + 重启 → 聊天工具回旧 `executeTool` 路径（`runtime/registry.js:13`；`application/chat.js:200-225`；`reply.js:475-479`） | 只影响工具是否经统一入口；不改变会话引擎、不改变幂等 / 确认要求（新引擎若依赖统一入口，需把「runtime 关」视为不满足 → 不执行新写） | 运行账已有记录保留，不再新增（`runtime-switches.json:4-5` 的自述口径） |
| `TOMORROW_QUALITY_V1` / `TOMORROW_SEMANTIC_JUDGE` 等 | 关 / 保持默认；`TOMORROW_SEMANTIC_JUDGE` 不得从 shadow 直接开到生效（P2 另审） | 不影响引擎分配；新引擎若依赖语义判断，失败按安全回退（不执行写） | 无数据迁移 |
| 代码 revert | 仅 revert 到已验证的旧提交（如 `587fb65f` / `593d7ad6` 的 docs+eval）；走 PR / CI | 旧提交不会识别新引擎字段 / 操作记录；若已写新 schema 数据，revert 前必须确认兼容（不能降级迁移文件；SQLite 迁移是前滚 `server/store/sqlite.js:33-49`） | 回滚代码前需评估新表 / 新列 / 新 JSON 字段的兼容；不自动删数据 |
| 文档 / 评测基线 | revert docs / 新开版本；**不覆盖** `baseline-v1-587fb65f.*`、`review-v1.json` | 无 | 无 |

> 注：表内「回滚操作由谁执行」——本任务只写文档，不改 env、不重启、不部署；实际回滚由 Lead / ops 按既有发布流程执行。

### 4.4 回滚的验收

1. 关新引擎后新会话只用旧引擎，旧引擎行为与 `587fb65f` 的已验证基线一致（不因新代码改变旧行为）。
2. 已有新引擎会话不静默换链；未决确认 / EXECUTING 不被旧链接管。
3. 回滚不删数据、不改历史回执 / 账本、不清通知 / 推送记录。
4. 取消 / 回滚后无「幽灵副作用」：旧请求晚到、确认晚到、定时任务重启后不补做（R6）。
5. 回滚演练只在隔离副本 / 测试环境；生产回滚由 Lead / ops 按窗口执行。

## 5. messages 双存：本期不切主存

### 5.1 结论

**`TOMORROW_STORE_MESSAGES` 保持 `dual`。在 `createMessageStore` 路径内，JSON（`messages.json`）是权威、`tm_messages` 是镜像 / 对账对象；但仓库存在已知绕过 store 的直读 / 直写例外（见 §5.4），因此不能称「JSON 是唯一真相 / 所有读写都经 store / tm 只镜像」。本期不切 `sqlite`，不改写读主源，不做迁移 / resync。**

### 5.2 依据

- 仓库开关清单：`scripts/ops/runtime-switches.json:54` = `"TOMORROW_STORE_MESSAGES": "dual"`；2026-12-15 历史 env 快照也是 `dual`（`docs/evidence/memory-closure-r6-20261215/r1-env-3803-peb-readonly.json`，历史快照非当前生产）。
- 语义：`createMessageStore` 的 `dualStore` 中 JSON 先写、JSON 返回 / 读为准，SQLite 只镜像 + 对账（`messageStore.js:117-129,142-175`；AUTHORITY-MATRIX §2.1）。**这只覆盖经 store 的读写，不覆盖已知直读例外。**
- 20261217-03 的 `receipts` / `receiptStatus` 依赖消息存储与回执字段（`messageStore.js:50-52,67-70`）；切主存会让回执可读性、旧消息兼容、对账路径、以及下述直读例外同时变化，风险与本轮稳定性目标无关。
- 迁移工具 `importMessagesToSqlite({resync})` 是显式一次性导入 / 覆盖，不是切主存的同义词（`messageStore.js:326-343`）；`sqlite` 模式只读写 `tm_messages`（`:117-129,179-183`），切换需要 migration → resync → 对账 0 差异 → 稳定观察 → 回滚预案，不是本 Phase 0/1 的事。

### 5.3 本期允许 / 不允许

| 允许 | 不允许 |
|---|---|
| 正常读 / 写继续走 `createMessageStore()`（当前模式 `dual`）；回执 / 私有标记等走既有字段与校验 | 改 `TOMORROW_STORE_MESSAGES` 为 `sqlite`；新增绕过 store 的直写 `tm_messages` / `messages.json` |
| 观察 `messageStoreParity()` / `/api/health?detail=1` 的 `storeParity` 对账（只读） | 为「性能」私下切主存、删 JSON、只写 SQLite |
| 在明确维护窗口、Lead 批准后做 `migrate-messages-sqlite.mjs` 的 dry-run / 副本演练（不属于本期代码） | 本期跑 `importMessagesToSqlite({resync:true})`、改 `messages.json` 或 `tm_messages` 存量、清理旧消息 |
| 修 `messages.json` 读路径之外的稳定性问题（不改变主存）；既有直读例外保持原行为并登记 | 假设 `tm_messages` 是唯一 / 当前真相，或假设所有读路径都经 store（dual 下都不是） |

### 5.4 如果将来要切（仅作为后续独立任务的前置清单）

1. **先收敛已知直读 / 直写例外（AUTHORITY-MATRIX §2.1）**：
   - `server/tomorrow/application/memoryAnchors.js:42-55`（`:47-50`）直接 `SELECT … FROM tm_messages` 取原话锚点；
   - `server/tomorrow/application/workOverview.js:136` 直接读 `messages.json`、`:228-229` 直接 `select count(*) from tm_messages`；
   - `server/tomorrow/conversationsIndex.js:22-23,84-89` 直接读 `messages.json` 派生会话列表；
   - `server/tomorrow/application/admin.js:240-250,308-318,331` 账号清除直接按路径读写 `messages.json`（并直接清 SQLite）；
   - 上述例外在切换前必须改为经 `createMessageStore` / 按模式读（或明确只读备份口径）；是否还有其它直读路径需全量扫描。
2. 全量 / 增量导入并逐会话对账 0 差异（`messageStore.js:326-343` 的 `mismatched`）；
3. `dual → sqlite` 切换演练 + 回滚（保持 JSON 只读备份，可切回）；
4. 稳定观察期；
5. 独立任务 / PR / 部署窗口。**这些都不在本期执行。**

## 6. 隐私最小快照

### 6.1 适用场景

- 评测 runner / 复核 / 回归对比的前后存储快照；
- 回滚 / 补偿 / 对账时的最小审计快照；
- 执行账本 / 回执证据；
- 灰度 / 事故排查时的观察记录。

### 6.2 最小化清单

| 可以记 | 不记 / 禁止 |
|---|---|
| 实体 ID（eventId / taskId / factId / hash / docId / operationId / confirmationId） | 用户原文、完整回复正文、模型思维 / prompt 原文 |
| 类型 / 状态 / 计数 / 是否 active / open / deleted | 记忆正文、画像内容、日记 / 健康 / 关系等敏感内容 |
| 时间（start / fireAt / createdAt / readAt）、版本 / 哈希 | 附件正文、文档 / 产物正文、文件名里的个人隐私（除非已脱敏） |
| 规则 / 枚举 code、短模板理由、owner（内部） | 手机号 / 地址 / 证件 / 车牌 / 账号 / 姓名等可识别信息；Cookie / token / 密码 / Secret |
| 必要的对比摘要（标题仅合成或脱敏后；通常用 hash / 类型代替） | 跨账号数据、生产真实用户数据、原始数据库整表导出（评测沙箱只允许临时副本） |

- 既有先例：`judgmentLog` 只取枚举 / ID / 计数 / 短模板 / 引擎静态理由，不碰用户原文、回复正文、产物标题正文、密钥（`server/tomorrow/judgmentLog.js:103-109`；固定 claim code `:117-118`）；`run-ledger` 只记元数据不存参数与结果正文（`runtime/runLedger.js:4`）；基线 v1 全部合成文本（`PLAN.md:27`），但 runner 仍会存用户句 / 回复在 raw 报告里用于复核——那是合成数据；**真实素材 v2 必须由 Lead 脱敏后提供（`PLAN.md:31-36`），CC 不回看 / 不保存原文**。
- 快照落盘：仅存于受控数据目录 / 评测临时目录；owner 隔离；不进公开日志 / 前端 / 群聊；保留期与访问权限按既有数据目录与运维口径（Phase 1 可定 TTL；不在本期写实现）。生产数据快照 / 备份仍按 `C:\todaycap` 既有流程，不因本契约新增导出。
- 对比时只比最小字段（ID + 状态 + 版本 + 计数 + hash）：R1-memory / R6 的「复活 / 重复」判定可以用「ID 集合变化 + 状态 + 删除时间」做到，不必把正文写入报告；需要人工看原文时，只在本地合成 / 脱敏样本或受控复核中进行，不进入自动报告。

### 6.3 评测报告里的隐私边界

- raw / 报告中的「用户话、回复摘要」：v1 全是合成 / 事故派生（无真实原文）；v2 用 Lead 脱敏素材；报告只出摘要（基线失败清单截断 160 字符，`report.mjs:101` 可核）；不含 secrets。
- 失败清单里的回复截断 / 打码按既有报告脚本；新增 R5/R6 证据只写 ID / 状态 / 时间 / 规则码，不把他人账号内容带进报告。
- 日志 / 回执 / 评测产物都不写完整电话号码、token 等；需要展示时脱敏（可复用既有 `sanitizeArtifactSources` 等脱敏口径，但不强制）。

## 7. 待核与验收

**待核**

- 当前生产 `TOMORROW_STORE_MESSAGES` 实际值（仓库清单 dual；历史快照 dual；当前进程未读）。
- 引擎开关名称 / 灰度策略 / 会话元数据落点尚未定义（Phase 1 设计项）；当前不存在 `engineId`。
- 切换主存的直读 / 直写例外：已核实 `memoryAnchors.js:47-50`、`workOverview.js:136,229`、`conversationsIndex.js:22-23,85-88`、`admin.js:240-250,308-318,331`（§5.4；`adminMetrics` 已按 `messageStoreMode`：`application/adminMetrics.js:111-113`）；是否还有其它绕过 `createMessageStore` 的路径未全量扫描（待核）。
- 生产回滚窗口、备份恢复流程与责任人由 Lead / ops 定；不在本文授权范围。

**Phase 1 验收**

1. `engineId` 按会话固定、可审计、不可被模型 / 客户端篡改；新会话分配与回滚分流有测试。
2. 回滚只影响新会话；已固定会话不静默换链；开关关闭后旧引擎行为与基线一致。
3. 重放三类（消息 / 操作 / 恢复）各有测试：无重复业务副作用、无重复候选 / 侧聊记忆、无旧链补做、无幽灵通知 / 推送（重放 admission 的候选 / 侧聊写入去重必须被测试证明，不能按「零写入」假定）。
4. 取消 / 补偿 / 部分成功按 EXECUTION-CONTRACT 有回执、有回读；无「回滚掩盖写入」。
5. `TOMORROW_STORE_MESSAGES` 仍为 `dual`；未出现绕 store 的直写；回执 / 私有标记 / 旧消息兼容测试通过。
6. 快照 / 回执 / 日志无原文 / 敏感内容泄露；R5 跨账号测试不留他人数据到自己的回执 / 报告。
