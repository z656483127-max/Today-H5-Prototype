# R7.1 P0-1 · 写侧来源 / 外键（p0-write）

> 分支 `dsh/ta-p0-write-r71`（基于 `afdb7434`，worktree `D:\r3tmp\wt-ta-p0-write`）。
> 范围：只做**新写入路径**的 additive 来源/外键字段；不改既有语义、不改 `server/tomorrow/memory/**` 规则（A2 owner）、不改 `memory/factKind.js`、不造来源、不改 registry/manifest、不动材料/R3 逻辑。
> 字段与 `p0-coverage` 2026-12-15 对齐口径一致：`result_json` / JSON 对象字段优先；有真实上下文才写，无则省略（不写 null 假值）。

## 1. 写入字段与入口（已落地）

### facts（`memory.json` fact 对象）
- 新增字段：`origin`（`user_statement` | `auto_commit` | `extract`）、`conversationId`、`messageId`、`turnId`、`sourceKind`（`explicit_remember` | `auto_commit` | `side_chat` | `extract`）；`workRefs: [{ type:'task'|'artifact', id, at, basis? }]`（仅真实工作引用投影）。
- 入口/文件：
  - `server/tomorrow/memory.js`：`store.save()` 只带调用方给出的来源字符串（更新未给时沿用旧值，不抹来源）；新增 `store.addWorkRefs(actor, factIds, ref)`（同 owner 校验、幂等去重，不改正文/版本/历史）。
  - `server/tomorrow/application/explicitMemory.js`：`rememberExplicit(actor, text, { source })` → `origin: 'user_statement'` + 真实 conv/message/turn；调用点 `application/chat.js`、`application/planRuns.js` 传入 `turn.conversationId / turn.user.id / turn.turnId`。
  - `server/tomorrow/chat/admission.js`：`commitStated(..., { source })`（autoCommit 直写 → `origin:'auto_commit'`）；侧聊直写带 `origin:'user_statement'/sourceKind:'side_chat'`；`addPending(...)` 透传 `conversationId/turnId/messageId:'user-'+turnId`。
  - `server/tomorrow/extractStore.js`：候选对象新增（有才写）`conversationId/messageId/turnId`；`application/extractAutoApply.js`：`applyPendingCandidate` 落 `origin:'extract'/sourceKind:'extract'` + 候选上下文。
  - `application/tasks.js`：`projectFactWorkRefs(actor, factIds, ref)`（导出，供 A3/artifact 写入方复用）；`settleChatTask` 在任务收口成功后对真实 `memoryRefs` 投影 `workRefs`（`{type:'task', id, basis:'task_memoryRefs'}`），失败不影响任务。
- 可核验：`messageId` 为 `openChatTurn` 固定生成的 `user-<turnId>`，或候选入队时携带的真实消息 id；`memoryExtract`/无上下文写入不写 messageId/turnId。
- 未引用事实不造 `workRefs`（测试断言）；`factKind` 仍由 A2 原规则产出（测试断言 `typeof fact.factKind === 'string'`）。

### tasks（`app.sqlite` `tasks` 行 + `result_json`）
- 顶层：`source_kind = 'chat'`（既有枚举列，仅 sqlite 后端；原有 `conversation_id` 保留），`source: 'tool'` 保留。
- `result_json` 新增（有才写）：`sourceConversationId`、`sourceMessageId`、`sourceMessageIds`（同 id 时自动补 `[id]`）、`sourceTurnId`、`sourceKind`（`tool` | `rule`）、`sourceBasis`（`chat_user_statement` | `deterministic_user_statement`）；既有 `sourceText` / `memoryRefs` / `memoryLinks` 原样保留。
- 入口：
  - `app/api/chat/route.js` `createTask` → `application/tasks.settleChatTask(..., { actor, source })`；`createRoutine` / `runWorkAction` 也注入同一来源上下文。
  - `application/chatTasks.js` 确定性规则建任务传 `sourceKind:'rule'`。
  - `application/tasks.js`：新增 `chatSourceContext(actor, { conversationId, turnId, text })`（L4，经 `messageStore.list` 只取本轮真实用户消息 id；查不到就省略，不编造）、`taskSourceFields(source)`（白名单/截断）。
- 未来源化：`planService` / `runService` / `skills/ownerTasks` / `p5/proposalService` 的建任务入口未改（本轮主新写入口=chat；旧任务归 P0-2 回填/归档）。

### routines（`routines.json`）
- 新增字段（有才写，字符串）：`origin`、`source`、`sourceKind`、`sourceBasis`、`sourceConversationId`、`sourceMessageId`、`sourceTurnId`、`conversationId`、`messageId`、`turnId`、`taskId`、`projectId`；读口 `projectRoutine` 同名字段回显（旧对象形状不变）。
- 入口：`application/workActions.js` `performRoutine` / `createRoutineFromTool({ context })` → `routines/service.js` `createRoutine(actor, input, { source })` → `routines/store.js` `create({ source })` 落盘；`app/api/chat/route.js` 注入真实来源上下文；`app/api/tomorrow/routines/route.js` HTTP 手动新建 → `origin:'manual'/sourceKind:'manual'/sourceBasis:'user_manual'`（外部 body 仍不接受 source 字段）。

### notifications（`work-notifications.json` items）
- 新增字段：`sourceKind`（`event_reminder` | `routine_run`）、`sourceBasis`（`derived_from_event_reminder` | `derived_from_routine_lastRun`）、`sourceObject: { type:'scheduleEvent'|'routine', id }`；`recordNotifications` 亦支持透传 `source/origin/sourceObject`。既有 `refId` / `meta` / 去重键 `owner|kind|refId|fireAt` 不变。
- 入口：`application/workDelivery.js` `collectDueDeliveries`（提醒=真实日程 id + 同 owner；例程=真实 `lastRun.ok` + 例程 id）→ `workDeliveryStore.recordNotifications`。

### documents（`tomorrow_documents` + `work-artifacts.json`）
- 无 schema 变更；来源归属通过**真实产物登记外键**：`documents/entityService.createDocument` 成功后调用 `registerChatArtifact({ kind:'document', hash, docId, docVersion, downloadUrl, ... })` 写入 `work-artifacts`（`docId` 命中 → coverage `document.registration` explicit；`origin` 使 `artifact.source` derived 达标）。失败 fail-open，不改文档回执。
- **归属锚点（R7.1 补充，additive）**：`createDocument` body 可带可选真实上下文 `conversationId` / `taskId` / `projectId`（旧 body 不改；未知字段仍拒绝），透传给登记 → `artifact.anchor` 可解析。`conversationId` 仅在**同 owner 该会话真实有消息**时才落（否则省略，不编造）；`taskId/projectId` 在写侧校验同 owner 真实存在（无效丢弃）。chat 文档路径原本就带 `conversationId`（A3 未动）。
- **无真实锚点不登记 work-artifacts（采纳 p0-coverage 建议 (a)）**：`createDocument` 若没有可解析的真实锚点（task/project/conversation 至少其一），**只建 doc、不登记 artifact**（回执 additive 字段 `workArtifactRegistered:false, registrationSkipped:'no_anchor'`）——绝不静默产出 `artifact.anchor` gap 的 artifact。该手动无锚点文档属 **known residual**：active doc 无 registration → 不进最终 curated 基线即可；若产品需要手动独立文档进基线，应由 lead+V2 决定 API 边界强制锚点或扩展 conditional anchor（不改本轮规则）。
- chat 文档生成路径原有 `work-artifacts` 登记（A3）保留未动；`updateDocument` 新版本登记不在本轮（D6/A3）。

## 2. 未做 / 需迁移 / 需登记（如实）

- **scheduleEvents（未做，需 schema 迁移）**：`tomorrow_schedule_events` 无任何 source/origin 列，`calendar/eventContract.normalizeEventInput` 是严格白名单；按 lead 指示本轮**不做 ALTER/迁移**故未改 events 写侧。建议迁移列：`source_kind / source_basis / source_conversation_id / source_message_id / source_turn_id / derived_from_json`（并在 `eventStore.insertScheduleEvent`/`eventView` 透传）。**新 events 目前仍会被 coverage 记 sourceOrphan，直到列/迁移落地。**
- **projects（未做，需 schema 迁移）**：`tomorrow_projects` 无 source/origin 列；未改 `projectStore.createProject`。新项目只有挂真实 task 才能满足 `project.tasks`；空壳新项目仍不符合。建议迁移 `source / origin / source_kind / source_basis / source_conversation_id / source_message_id`。
- **artifacts → fact.workRefs 投影**：artifact 写侧已有 origin/sources（A3 `chatArtifactRegistry`，未改）。本轮未在 `chatArtifactRegistry` 内接反向投影（属 A3 文件）；已将 `projectFactWorkRefs` 从 `application/tasks.js` 导出，A3/lead 可在登记成功后调用 `projectFactWorkRefs(actor, memoryFactIds, { type:'artifact', id: hash })`。存量 artifact 入边由 p0-coverage 回填。
- **无锚点的手动文档（known residual，不进最终 curated 基线）**：`POST /api/tomorrow/documents/entity` 若调用方未给真实 `conversationId/taskId/projectId`：只建 doc、**不登记 work-artifacts**（不造 anchor-gap artifact；回执 `workArtifactRegistered:false`）；因此该 active doc 若留在基线会缺 `document.registration`。收口按 p0-coverage 建议：无锚点手动文档不进最终 curated 基线 / 归档，或在 API 边界要求至少一个真实锚点（后续项，本轮不改既有 API 语义）。chat/工作管线文档路径自带 `conversationId`/`taskId`，不受影响且 `artifact.anchor` 1/1。
- **tasks 其他入口**：见上（planService/runService/skills/ownerTasks/proposalService 未接 source*；主聊天入口已接）。
- **新文件/测试登记**：新增 `server/tomorrow/p0-write-source.test.mjs`（需归层/测试清单登记）；**无新增运行时模块**（`factWorkRefs` 已并入已登记的 `application/tasks.js`，架构测试 20/20 绿）；未改 registry/manifest。新增读口字段（fact 来源字段/workRefs、task result source*、routine 来源字段、notification 来源字段）均为 additive，无需改 manifest 行，若清单要求列出请 lead 登记。
- **未跑全量 p5**（按 lead 指示只跑新测试+定向）；未 commit 生产/未部署/未 push master。

## 3. 测试与结果（均在 `D:\r3tmp\wt-ta-p0-write`，2026-12-15）

- 新测试：`node --test server/tomorrow/p0-write-source.test.mjs` → **12 tests / 12 pass / 0 fail**（final 重跑见提交前输出）。
  覆盖：seed 真实消息 → 明说记住 / autoCommit 直写 / extract 自动入库三类 fact 来源字段；task `settleChatTask` source* 落 result_json + `sourceMessageId` 真实可核验 + `fact.workRefs` 只投影真实引用、未引用不造；无来源 task 不写 source*（不编造）；routine（tool→routines.json→读口回显）；notification（到点提醒→refId/sourceKind/sourceObject/sourceBasis 落盘且 ref 可解析）；document（新建→work-artifacts docId 登记）；“新建对象→P0 新 coverage 口径逐域可达”断言；`addWorkRefs` 非法/不存在 no-op + 幂等；`chatSourceContext` 命中/未命中/空上下文。
- 定向回归：
  - `work-memory-links / explicit-memory / memory-auto-commit / routines / calendar-events / documents-entity / chat-doc-artifact-register / due-provenance / plan-split / active-materials` → **105 pass / 0 fail**
  - `memory / memoryExtract / memory-sqlite / chat-memory-injection / work-memory / o14-notify-hold / *plan*` → **84 pass / 0 fail**
  - `chat-task-rule / chat-task-change` → **23 pass / 0 fail**
  - `server/tomorrow/archtest/*.test.mjs` → **20 pass / 0 fail**
  - 重构后关键重跑（`p0-write-source / work-memory-links / chat-task-rule / routines / documents-entity`）→ **61 pass / 0 fail**
- **新 D1 coverage 实测（p0-coverage 分支 `dsh/ta-p0-r71 @ 6924e578` 的 `scanWorkCoverage`，只读 import 其 worktree）**：
  `node docs/evidence/today-align-r7.1-20261215/p0-write/validate-with-p0-coverage.mjs`（输出 `validation-new-coverage.txt`）→ **GATE true**；11 节点 / ownerOrphan 0 / sourceOrphan 0 / `requiredEdges 14/14 = 100%`；`tasks.source 1/1`、`facts.source 6/6`（4 explicit + 2 legacy 成就）、`facts.workRefs 1/1`、`artifact.source 1/1`、`artifact.anchor 1/1`、`routine.source 1/1`、`notification.source 1/1`、`document.registration 1/1`；unresolved 0。
  - 该验证 owner 范围内通知走「例程到点执行→routine-run 通知」；`reminder` 通知路径（event→notification）另用 OWNER_B 在同一脚本验证字段+ref 可解析（scheduleEvents 写侧未落列属已知待迁移域，不计入 OWNER gate）。

## 4. 风险 / 备注

- `app/api/chat/route.js` 未做端到端 HTTP 走查（未起服务/模型）；其 `createTask` 只新增 `chatSourceContext` 取来源 + `settleChatTask({actor,source})` 透传，函数级行为由新测试覆盖；`sourceMessageId` 仅当 `messages.json` 真能找到本轮同文本 user 消息时才写（否则 omitted），不会触发 coverage 的假来源校验失败。
- `app/api/chat/route.js` 现静态 import `application/tasks.js`（L5→L4，架构测试绿）；避免 L5→L3 `messageStore` 直连。
- `memory.js` 仅新增来源字段携带 + `addWorkRefs` 方法（lead 已同意）；与 A2 的 `memory/**`/curate 无文件重叠；`commitStated`/`rememberExplicit` 签名仅新增可选参数，旧调用不变。
- `tasks.source_kind='chat'`：既有枚举/既有 adminMetrics 口径（`!== 'routine'` 仍计主动新建），仅对新建聊天任务生效。
- `sourceBasis/sourceKind` 的值域为本轮约定（p0-coverage 只校验非空/真实引用）；若后续统一枚举可在此表调整。
- 对照新 D1 scanner 发现并修复：`artifact.anchor` 为必达边 —— 新文档登记时若不带 task/project/conversation 锚点会记 gap；已在 `createDocument` 增加可选真实锚点参数并验证（带 `conversationId` 的文档 artifact.anchor 1/1）；无真实锚点时不再登记 artifact（只建 doc，known residual，不静默造 gap）。已与 p0-coverage 对齐：规则侧维持 anchor 必达、不放宽。
- 验证脚本 `validate-with-p0-coverage.mjs` / `validation-new-coverage.txt` 仅为证据（不属 p5 套件、不依赖测试夹具）；p5 新测试仍为自包含临时目录流。
- 旧数据不受影响（读口形状仅在新增字段存在时多字段；旧对象逐字不变）。
