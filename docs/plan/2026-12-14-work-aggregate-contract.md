# 工作记忆聚合读口契约（W2）· 2026-12-14

> 范围：Muse 二期（W6）「项目/任务工作记忆视图」与内部验收的**只读**聚合读口。
> 代码：`server/tomorrow/application/workMemory.js`（L4，只读聚合）、`app/api/tomorrow/tasks/[taskId]/work/route.js`、`app/api/tomorrow/projects/[projectId]/work/route.js`、`app/api/tomorrow/work/trace/route.js`（L5）。
> 登记：`middleware.js` 的 `SCOPED_APIS` 已加 `'work'`（`tasks`/`projects` 原已在清单）；`fiveLayers.mjs` + `layer-review.json` 已登记 `workMemory.js`（L4）。
> 原则：**只增不改**（旧接口字段/语义一律不动）；**只读**（不写库、不加写路径、不调模型、不部署）；owner 隔离；**不编造**——取不到的记录写进 `limitations`，不按名称/关键词猜配。
> 测试：`server/tomorrow/work-memory.test.mjs`（11 用例）；证据：`docs/evidence/work-20261214/work-memory/`；取证脚本：`scripts/evidence-workmemory-20261214.mjs`。

---

## 0. 通用约定

- **鉴权**：三个接口均为 `GET`，路由内用 `ownerSession(request)`：账号模式校验 `tomorrow_session` cookie；demo 模式校验 `x-p5-session`。鉴权失败透传既有信封：401 `authn.unauthorized`（账号模式）/ `demo.unauthorized`（demo）或 403；成功响应带 `Cache-Control: private, no-store`。
- **owner 隔离**：任务、项目、产物、后台任务、记忆、运行账、检查员日志全部按当前登录 actor 过滤；**不存在 / 他人的 id 一律同一 404 `work.not_found`**（不区分、不泄漏对象 ID、标题、原文、哈希）。
- **时间**：`at` / `createdAt` / `updatedAt` / `completedAt` 等为 ISO-8601 UTC 字符串（`new Date(...).toISOString()`），可按 `Date.parse` 排序；`dueAt` 为毫秒时间戳（沿用任务字段）。
- **limit**：可选，`1–100` 的整数，缺省 `50`；非法 → `400 work.invalid_request`。各接口作用范围见各节（不是所有数组都被 limit 截断）。
- **refs**：过程/时间线条目的 `refs` 是对象（便于前端跳转/二次查询），如 `{taskId}`、`{artifactId, taskId, projectId}`、`{agentTaskId}`、`{taskId, attemptId, eventId, kind}`、`{taskId, runId, operationId}`、`{factId}`。
- **limitations**：`string[]`，说明真实覆盖边界/接口口径（每条都是可向用户展示的事实说明，不是错误）；**前端应如实展示，不要静默隐藏**。固定文案常量见 `WORK_LIMITATIONS`（`server/tomorrow/application/workMemory.js`）。
- **memoryRefs 元素**（三个接口同形）：

```jsonc
{ "factId": "fact-…", "text": "…或 null", "topic": "工作", "goal": false, "type": "fact", "available": true }
```
  - `topic` = fact 的主题标签（`fact.topic`，无则 `null`，不回落 `theme`）；`goal` = 是否目标型记忆（`type==='goal' || goal===true`，布尔）；`type` ∈ `fact|goal|taboo|null`；`available=false` 时 `text/topic/type` 为 `null`、`goal=false`（**不返回**不可见/他人/已失效记忆的原文）；
  - 仅来自真实存储关联：`fact.taskId` / `fact.supersededNote.taskId` 与任务一致、计划运行 `runs.memoryRefs[].factId`、产物 `sections[].sourceRefs` 中 `fact-*`（或本人 facts 中的 id）。**不按关键词猜配**。

- **产物摘要元素**（`artifacts[]`，任务/项目 work 共用；trace 的 `artifacts[]` 在其上追加 `document` 与 `sources`）：

```jsonc
{ "hash": "…64位", "filename": "…docx/html", "template": "proposal", "title": "…", "kind": "document|visual",
  "createdAt": "ISO", "downloadUrl": "/api/generate/v1/artifacts/…", "previewUrl": "…|null",
  "gaps": [{ "sectionId": "cases", "need": "…" }], "sourcesCount": 5,
  "docId": "doc-…（仅 document 且有实体时）", "docVersion": 1,
  "projectId": "…|null", "taskId": "…|null" }
```
  - 来源：`workArtifactStore`（`STORE_DATA_DIR/work-artifacts.json`，owner 过滤）；只选本人产物，按 `createdAt` 倒序（同时间按 hash 升序）；单次最多扫描本人最近 200 条（`ARTIFACT_SCAN_LIMIT`，超出写 limitation）。
  - `docId/docVersion` 仅当登记条目带 `docId` 时出现；`previewUrl` 可能为 `null`（document 通常无预览）。
  - `sourcesCount` 是生成时来源总数；**登记表不保存 `sources` 明细**（只有 `sections[].sourceRefs`）→ 详见 trace。

---

## 1. 任务工作记忆：`GET /api/tomorrow/tasks/:id/work`

Query：`limit?`（1–100，默认 50；截断 `process`、`audit`）。

### 1.1 响应

| 字段 | 类型 | 说明 |
|---|---|---|
| `object` | `'taskWork'` | 固定 |
| `task` | `taskProjection` | 任务权威投影（`projectTask` 全量字段：`id,name,title,description,status,executionStatus,disposition,progress,projectId,dueAt,duePrecision,completedAt?,version,createdAt,updatedAt,labels,tags,boardStatus,boardColumn?…` 及 `result/summary/freshUntil/salience`）。`taskProjection` 原样透传，旧字段不变 |
| `project` | `{id,name}\|null` | `task.projectId` 指向的本人项目；未归项目或项目已不存在 → `null`（后者另有 limitation） |
| `artifacts` | 产物摘要[] | `entries.taskId === task.id`；按 `createdAt` 倒序；≤200 扫描 |
| `memoryRefs` | memoryRef[] | 任务范围事实（`fact.taskId` 或 `fact.supersededNote.taskId === task.id`，按更新时间倒序）→ `runs.memoryRefs`（该任务的计划运行）→ 产物 `sourceRefs`；按 `factId` 去重保序 |
| `process` | 过程条目[] | 真实过程事件，`at` 倒序（同刻按发生顺序倒序）；最多 `limit` 条 |
| `agentTasks` | 后台任务[] | `{taskId,name,status,createdAt,updatedAt,resultPreview?}`；按 `createdAt` 倒序；≤50（agentTasks store 每人上限）。**关联口径**：`agentTask.conversationId` 与本任务（或本任务产物）的 `conversationId` 相同（任务/产物 conversationId 为非空字符串）；或预留显式字段 `userTaskId/linkedTaskId`（当前存储未写入）。不按名称猜配 |
| `audit` | 审核条目[] | `verifier`（检查员抽查）+ `quality`（runLedger 每轮 quality 聚合 step）两类；`at` 倒序；最多 `limit` 条；无记录 → `[]` |
| `trace` | `{endpoint,query,href,artifactIds,auditCount,hint}` | 审核/追溯入口：`endpoint:'/api/tomorrow/work/trace'`；`query` 为 `{taskId,projectId?}`；`href` 可直接请求；`artifactIds` 为本任务产物 hash 列表 |
| `updatedAt` | ISO\|null | 本次返回范围内最新时间戳（任务字段、产物、后台任务、计划运行、审核/执行事件、产物更新时间） |
| `limitations` | string[] | 见 1.4 |

### 1.2 `process[]` 类型与 `refs`

| `type` | 何时产生 | `summary` 示例 | `refs` |
|---|---|---|---|
| `created` | 必有（`task.createdAt`） | `创建任务「报价方案定稿」` | `{taskId}` |
| `updated` | `updatedAt > createdAt` 且非 done/cancelled，且该时刻没有对应执行台账事件/运行 | `任务有更新（仅知最后更新时间，具体动作未持久化）` | `{taskId}` |
| `completed` | `disposition==='done'` 或存在 `completedAt`（时间取 `completedAt \|\| updatedAt`） | `完成任务「…」` | `{taskId}` |
| `cancelled` | `disposition==='cancelled'` 或 `status` 为 `canceled/cancelled`（时间 `updatedAt`） | `取消任务「…」` | `{taskId}` |
| `memory` | 任务范围关联事实（`fact.taskId` / `supersededNote.taskId`；时间 `fact.createdAt`） | `关联记忆：…`（≤40 字） | `{factId}` |
| `execution` | `task_attempts` + `task_events`（SQLite 后端）；无事件时按 attempt 的 `startedAt/finishedAt` 兜底 | `任务执行：认领任务` / `任务执行：执行完成` / `任务执行尝试 #1 开始（…）` | `{taskId, attemptId?, eventId?, kind?}` |
| `run` | 计划运行 `runs.task_id === task.id`（`owner` 过滤；上限 20/任务） | `计划运行 run-…：成功` | `{taskId, runId, operationId?}` |
| `artifact` | 本任务产物（`createdAt`） | `生成材料「…」（模板：proposal）` | `{artifactId, taskId, projectId}` |
| `agent_task` | 关联后台任务（`createdAt`） | `派发后台任务「…」（当前：已完成）` | `{agentTaskId}` |

> **改期/编辑无独立历史**：tasks 表只保存当前字段，不能还原每次改期/编辑；`rescheduled` 不生成（不编造）。`updated` 只代表最后更新时间。`process` 不含 `audit` 行（审核在 `audit`）。

### 1.3 `audit[]` 两类条目

```jsonc
// 检查员抽查（verifier-log.json；只覆盖开启 TOMORROW_VERIFIER 且成功交卷的后台任务）
{ "kind": "verifier", "at": "ISO", "agentTaskId": "at-…", "target": "agent_task", "linkBasis": "agentTask",
  "sources": 9, "supported": false, "unsupported": ["…最多5条，各≤200字"], "note": "…≤240字", "error": null }

// 运行账 quality 聚合 step（runLedger，step.name==='quality'；不是逐条 chat.claim/chat.guard 原文）
{ "kind": "quality", "at": "ISO", "runId": "turn-…", "surface": "chat|agent", "linkBasis": "agent|parentTurn|conversation",
  "code": "quality.corrected:unbacked_action", "verdict": "corrected|ok|rewritten|fallback|aborted|unknown",
  "fired": ["unbacked_action"], "ms": 5 }
```
- `verifier` 只匹配**本次关联到的后台任务**；`quality` 来自按 `conversationId` 关联到的聊天 run（`linkBasis:'conversation'`，可能含同对话其它轮次）与后台任务自身 run（`runId===agentTask.taskId`，`linkBasis:'agent'`）。
- **不存在**的：`chat.claim` / `chat.guard` 逐条明细（仅 SSE 实时下发、服务端未持久化）→ 不编造，写进 limitations。

### 1.4 任务 work 的 limitations 口径

始终包含：`history`（改期/编辑无历史）、`memoryRefs`（口径）、`agentLink`（conversationId 口径）。
条件包含：
- `artifacts.length === 0` → 「该任务暂无产物登记…」；否则 → `artifactSources`（登记表不保存 sources 明细）；
- `memoryRefs.length === 0` → 「未命中任何关联记忆（三处来源均未给出 factId）」；
- `agentTasks.length === 0` → 「未关联到后台任务…」；否则 → `agentOriginTurn`（`originTurnId` 不在公开投影，父轮关联不可用）；
- `audit.length === 0` → 「本次没有取到审核记录…」；始终包含 `audit`（chat.claim/chat.guard 未持久化）；
- 有关联运行 → `ledgerScope`（200 次/7 天 + 同对话可能混入其它轮次）；
- `process`/`audit` 被 `limit` 截断、执行台账超过单任务上限（attempts≤20 / events≤100 / receipts≤20 / runs≤20）→ 对应说明；
- 无任何执行台账且无计划运行 → `execution`（SQLite 后端口径说明）；
- 任务归属项目已不存在（`projectId` 有值但 `project===null`）→ 说明。

### 1.5 示例（真实 beta05 · `plan-c53f50353790f8ac`；完整见证据 `task-work-beta05-plan-c53f.json`，此处截断）

```jsonc
{
  "object": "taskWork",
  "task": { "id": "plan-c53f50353790f8ac", "name": "一分钟后提醒我", "title": "一分钟后提醒我", "status": "succeeded",
            "executionStatus": "succeeded", "disposition": "pending", "projectId": null, "dueAt": null,
            "createdAt": "2026-12-11T13:07:10.592Z", "updatedAt": "2026-12-11T13:07:10.593Z", "…": "…taskProjection 其余字段" },
  "project": null,
  "artifacts": [],
  "memoryRefs": [],
  "process": [
    { "at": "2026-12-11T13:07:10.594Z", "type": "run", "summary": "计划运行 run-1fb7ad214f25ec98：成功",
      "refs": { "taskId": "plan-c53f50353790f8ac", "runId": "run-1fb7ad214f25ec98", "operationId": "plan-858b…" } },
    { "at": "2026-12-11T13:07:10.593Z", "type": "execution", "summary": "任务执行：执行完成",
      "refs": { "taskId": "plan-c53f50353790f8ac", "attemptId": "att-297d…", "eventId": "evt-722d…", "kind": "finished" } },
    { "at": "2026-12-11T13:07:10.592Z", "type": "created", "summary": "创建任务「一分钟后提醒我」", "refs": { "taskId": "plan-c53f50353790f8ac" } }
  ],
  "agentTasks": [],
  "audit": [],
  "trace": { "endpoint": "/api/tomorrow/work/trace", "query": { "taskId": "plan-c53f50353790f8ac" },
             "href": "/api/tomorrow/work/trace?taskId=plan-c53f50353790f8ac", "artifactIds": [], "auditCount": 0, "hint": "…" },
  "updatedAt": "2026-12-11T13:07:10.594Z",
  "limitations": ["任务改期/编辑/完成/取消没有独立历史事件流水：…", "…共 8 条"]
}
```
> 真实生产副本当前没有 `work-artifacts.json` 登记，也没有 `fact.taskId` 关联/任务 conversationId，故 `artifacts/memoryRefs/agentTasks/audit` 为空且 `limitations` 如实说明；非空链路由单测夹具覆盖（见 §5）。

---

## 2. 项目工作记忆：`GET /api/tomorrow/projects/:id/work`

Query：`limit?`（1–100，默认 50；**只截断 `timeline`**）。

### 2.1 响应

| 字段 | 类型 | 说明 |
|---|---|---|
| `object` | `'projectWork'` | 固定 |
| `project` | `{id,name,color,status,createdAt,updatedAt}` | 本人项目（`projectStore.getProject`；不含 ownerId） |
| `tasks` | 精简任务[] | `tasks.projectId === project.id` 的全部任务（含 cancelled/done），按 `createdAt` 倒序、同刻按 id 倒序；本人最近 ≤1000 条任务内扫描（超出写 limitation） |
| `artifacts` | 产物摘要[] | `entry.projectId === project.id` **或** `entry.taskId ∈ 项目任务 id`；按 `hash` 去重（同 hash 取较新 createdAt），`createdAt` 倒序；≤200 扫描 |
| `memoryRefs` | memoryRef[] | 项目任务的 `memoryRefs`（任务范围事实 + 该任务 `runs.memoryRefs`）∪ 项目全部产物 `sourceRefs` 中的事实；按 `factId` 去重保序 |
| `timeline` | 时间线条目[] | 合并 任务 created/updated/completed/cancelled、产物 artifact、后台任务 agent_task；`at` 倒序；最多 `limit` 条 |
| `stats` | 对象 | 见 2.3 |
| `trace` | `{endpoint,query,href}` | `query:{projectId}`；`href:'/api/tomorrow/work/trace?projectId=…'` |
| `updatedAt` | ISO\|null | 返回范围内最新时间戳（项目、任务、产物、后台任务、时间线） |
| `limitations` | string[] | 见 2.4 |

**精简任务**（`tasks[]`）字段：
`{id, title, name, status, executionStatus, disposition, category, boardStatus, boardColumn, priority, tags[], dueAt, duePrecision, progress, version, createdAt, updatedAt, completedAt?}`。
`boardColumn = boardColumnOf(task)`（`todo|in_progress|done`，既有看板口径：`disposition==='done'` 或 `boardStatus==='done'` → done）；`category` 为 stats 分类：`done` → `cancelled`（非 done 且 `disposition==='cancelled'` 或 status `canceled/cancelled`）→ `in_progress`（`boardColumn==='in_progress'`）→ `todo`。

### 2.2 `timeline[]` 类型与 `refs`

| `type` | 来源 | `refs` |
|---|---|---|
| `created` | 任务创建（`createdAt`） | `{taskId, projectId}` |
| `updated` | 任务 `updatedAt > createdAt` 且非 done/cancelled 且该时刻无执行台账事件 | `{taskId, projectId}` |
| `completed` | `disposition==='done'` / `completedAt` | `{taskId, projectId}` |
| `cancelled` | `disposition==='cancelled'` / status | `{taskId, projectId}` |
| `artifact` | 产物创建（`createdAt`） | `{artifactId, taskId, projectId}` |
| `agent_task` | 关联后台任务（`createdAt`） | `{agentTaskId}` |

> 同任务 work：**改期/编辑无历史**，不生成 `rescheduled`；`timeline` 不含执行台账/审核明细（需要看 `trace`）。后台任务关联口径同 §1.1（项目任务/项目产物的 `conversationId` + 预留显式字段；不按名称猜配）。

### 2.3 `stats` 口径

```jsonc
{ "tasks": 4, "total": 4, "done": 1, "todo": 2, "cancelled": 1, "inProgress": 0,
  "artifacts": 3, "memoryRefs": 4, "agentTasks": 1 }
```
- `tasks === total`（全部 `projectId===id` 的任务数）；`done + todo + cancelled + inProgress === tasks`（`category` 分类，互斥且穷尽）。
- `artifacts` = 去重后产物数；`memoryRefs` = 去重后记忆数；`agentTasks` = 关联后台任务数。

### 2.4 项目 work 的 limitations 口径

始终包含：`history`、`memoryRefs`、`agentLink`。条件包含：
- 无任务 → 「该项目下暂无任务…」；无产物 → 「该项目暂无产物登记…」；有产物 → `artifactSources`；
- 无 memoryRefs → 「未命中任何关联记忆…」；无 agentTasks → 「项目未关联到后台任务…」；
- `timeline` 被截断 → 「时间线共 N 条，仅返回最近 L 条…」；
- 项目任务都没有执行台账 → 说明（空或后端不支持）。

### 2.5 空项目示例（真实 beta05 · `prj-b09ae3b5-…`，完整见 `project-work-beta05.json`）

```jsonc
{
  "object": "projectWork",
  "project": { "id": "prj-b09ae3b5-60ba-4ef4-9bc3-b97f514bed24", "name": "验收项目1797108966", "color": "#5B8DEF", "status": "active",
               "createdAt": "2026-12-12T20:56:06.170Z", "updatedAt": "2026-12-12T20:56:06.170Z" },
  "tasks": [], "artifacts": [], "memoryRefs": [], "timeline": [],
  "stats": { "tasks": 0, "total": 0, "done": 0, "todo": 0, "cancelled": 0, "inProgress": 0, "artifacts": 0, "memoryRefs": 0, "agentTasks": 0 },
  "trace": { "endpoint": "/api/tomorrow/work/trace", "query": { "projectId": "prj-b09ae3b5-60ba-4ef4-9bc3-b97f514bed24" }, "href": "/api/tomorrow/work/trace?projectId=prj-b09ae3b5-…" },
  "updatedAt": "2026-12-12T20:56:06.170Z",
  "limitations": ["…共 7 条，含「该项目下暂无任务」「暂无产物登记」「未关联到后台任务」…"]
}
```

---

## 3. 审核 / 追溯：`GET /api/tomorrow/work/trace?taskId=&projectId=&artifactId=&limit=`

Query：`taskId` / `projectId` / `artifactId` 至少一个；`limit?`（1–100，默认 50）。**至少一个锚点**，否则 `400 work.invalid_request`。

### 3.1 锚点与作用域（`scope.kind`）

| 传入 | `scope.kind` | 范围（任务/产物/后台任务/运行/审核） |
|---|---|---|
| `artifactId`（可带一致的 `taskId`/`projectId`） | `artifact` | 仅该产物；任务=该产物 `taskId` 对应本人任务（已删则 null）；project=产物 `projectId` 或任务所属项目；`taskActions` 只含该任务；`agentTasks/runs/audit` 按该产物/任务的 conversationId 关联 |
| `taskId`（本人用户任务） | `task` | 该任务；产物=`taskId` 匹配；project=任务所属项目（自动带出，用于展示）；`agentTasks/runs/audit` 按任务/产物 conversationId 关联 |
| `taskId`（本人的后台任务 id，`at-*`；用户任务里查不到时才回退） | `agentTask` | `agentTask`=该后台任务；任务/产物=与其 `conversationId` 相同的上下文（不代表由它创建）；`agentTasks` 仅它自己（`linkBasis:'anchor'`）；`runs` 含 `runId===agentTaskId` 的后台运行 + 父轮（`originTurnId`，当前投影未暴露→通常不可用）+ 上下文任务的同对话运行；`audit` 含该后台任务的 `verifier` 行 + 关联运行 quality 摘要 |
| `projectId` | `project` | 项目任务（`projectId===id`）、项目产物（`projectId===id` 或 `taskId∈项目任务`）、关联后台任务/运行/审核（按项目任务/产物 conversationId 聚合） |

- **最具体锚点优先**：`artifactId > taskId > projectId`；其余参数用于一致性校验。
- **一致性校验失败 → 404**（不泄漏）：产物 `taskId` 与传入 `taskId` 不同；任务不属于传入 `projectId`；产物既不属于该 `projectId` 也不属于其任务；后台任务锚点 + `projectId/artifactId`；等。
- **未知/他人**：任何锚点在本人域查不到 → `404 work.not_found`。
- `limit` 截断：`artifacts`、`taskActions`、`agentTasks`、`runs`、`audit` 各最多 `limit` 条；`documents`/`sources` 只基于返回的 `artifacts` 计算；`memoryRefs` 全量去重。

### 3.2 响应

| 字段 | 类型 | 说明 |
|---|---|---|
| `object` | `'workTrace'` | 固定 |
| `scope` | `{kind,taskId,agentTaskId,projectId,artifactId,conversationId}` | 解析后的锚点（未指定的为 `null`） |
| `task` | `taskProjection\|null` | 用户任务锚点（或产物/后台任务上下文的任务）时给出；project 锚点为 `null`（多任务在 `taskActions`） |
| `project` | 项目对象\|`null` | 关联项目（含 `id,name,color,status,createdAt,updatedAt`） |
| `agentTask` | 后台任务 trace 项\|`null` | 仅后台任务锚点给出 |
| `artifacts` | 产物 trace 项[] | 产物摘要 + `document` + `sources`（见 3.3） |
| `sources` | 来源聚合[] | 对所有返回产物去重：`{ref,type,id,label,available,excerpt,origins[],artifacts[]}`；`type ∈ memory\|task\|project\|event\|metric\|unknown` |
| `documents` | 文档实体项[] | 返回产物中带 `docId` 的去重文档；可用：`{docId,available:true,title,format,status,currentVersion,createdAt,updatedAt,versions:[{version,artifactHash,format,filename,note,createdAt}]}`（版本倒序）；不可用/已删：`{docId,available:false,code,message}` |
| `memoryRefs` | memoryRef[] | 范围任务的任务范围记忆 + 计划运行 `memoryRefs` + 产物 `sourceRefs`；去重 |
| `taskActions` | 任务动作[] | 每个任务：当前字段 + `attempts/events/receipts/runs`（见 3.4）；`project` 锚点按 `createdAt` 倒序，`task`/`artifact` 锚点为该任务，`agentTask` 锚点为同 `conversationId` 的任务（store 顺序）；最多 `limit` 个任务 |
| `agentTasks` | 后台任务 trace 项[] | `{taskId,name,kind,status,statusLabel,createdAt,updatedAt,finishedAt,conversationId,originTurnId,linkBasis,resultPreview?,errorPreview?}`；`linkBasis ∈ agent\|parentTurn\|conversation\|anchor\|explicit`；最多 `limit` 个 |
| `runs` | 运行账项[] | run-ledger 关联运行（完整 `steps[]`）：`{runId,surface,parentId,groupId,startedAt,updatedAt,ok,fail,costYuan,ms,linkBasis,steps:[{n,name,ok,code,ms,units,costYuan,at}]}`；`updatedAt` 倒序；最多 `limit` 条 |
| `audit` | 审核条目[] | 同 §1.3（`verifier` + `quality`）；`at` 倒序；最多 `limit` 条 |
| `updatedAt` | ISO\|null | 返回范围内最新时间戳 |
| `limitations` | string[] | 见 3.6 |

### 3.3 `artifacts[]`（trace 版）与来源反查

在产物摘要（§0）基础上追加：

```jsonc
"document": { "docId": "doc-…", "available": true, "title": "…", "format": "docx", "status": "active",
              "currentVersion": 1, "createdAt": "ISO", "updatedAt": "ISO",
              "versions": [{ "version": 1, "artifactHash": "…", "format": "docx", "filename": "…", "note": null, "createdAt": "ISO" }] }
              // 或：{ "docId": "doc-…", "available": false, "code": "doc.gone|doc.not_found|doc.unavailable", "message": "…" }；无 docId 时为 null
"sources": {
  "stored": false,                 // 登记表未持久化 sources 明细（固定 false，如实告知）
  "sourcesCount": 5,               // 生成时来源总数（登记表原值）
  "refs": ["prj-…", "task-…", "fact-…", "cal-…", "metric:work"],   // 反查用到的去重 ref 顺序：linkage(projectId,taskId) → sections[].sourceRefs
  "items": [ { "ref": "fact-…", "type": "memory", "id": "fact-…", "label": "…≤40字", "available": true,
               "excerpt": "…≤200字", "origins": ["linkage", "sectionRef"] } ]
}
```
- 候选 ref = 登记条目 `projectId`、`taskId`（`origins:'linkage'`）→ 各 `sections[].sourceRefs`（`origins:'sectionRef'`），去重保序。
- 分类/解析：`fact-*` 且本人可见 → `memory`（`label=text≤40`、`excerpt=text≤200`）；`prj-*` → `project`（`label=name`）；`task-*/plan-*` → `task`（`label=名称`、`excerpt=任务：名称（状态）`）；`cal-*`（或按 id 命中日程）→ `event`（`label=标题`、`excerpt=日程：标题 开始`）；`metric:*` → `metric`（`metric:work` = 任务/日程/记忆计数统计）。查不到/他人/已删 → 对应 `type` + `available:false`、`label/excerpt:null`（**不泄漏原文**）；未知前缀 → `type:'unknown'`。
- **覆盖限制**：`sourcesCount` 可能大于可解析 refs 数（未被任何 section 引用的来源无法枚举）；`stored:false` 明示。→ limitations 含 `artifactSources`。

### 3.4 `taskActions[]`

```jsonc
{ "taskId": "task-…", "title": "…", "status": "pending|succeeded|…", "disposition": "pending|done|cancelled|…",
  "projectId": "…|null", "dueAt": 1790000000000, "createdAt": "ISO", "updatedAt": "ISO", "completedAt": null,
  "attempts": [{ "attemptId": "att-…", "attempt": 1, "status": "succeeded", "workerId": "…", "startedAt": "ISO", "finishedAt": "ISO", "error": null }],
  "events":   [{ "eventId": "evt-…", "attemptId": "att-…", "seq": 1, "kind": "claimed", "title": "认领任务", "detail": null, "at": "ISO" }],
  "receipts": [{ "receiptId": "rcpt-…", "attempt": 1, "operationId": "…", "status": "started|succeeded", "resultRef": null, "error": null, "createdAt": "ISO", "sourceKind": null }],
  "runs":     [{ "runId": "run-…", "operationId": "…", "status": "succeeded", "createdAt": "ISO", "updatedAt": "ISO", "resultRef": null, "error": null }]
}
```
- 来源：`tasks` 当前字段（无用户动作事件流水）+ `task_attempts` / `task_events` / `receipts` / `runs`（`task_id` 匹配）。**不回显** `leaseToken`。
- 单任务上限：attempts 20 / events 100 / receipts 20 / runs 20；超出时该任务对象带 `truncated:{attempts?,events?,receipts?,runs?}` 并写 limitation。JSON 后端无台账方法时这些数组为空（limitation 说明）。

### 3.5 示例：`GET /api/tomorrow/work/trace?taskId=at-e2129930062b`（真实 beta05 后台任务锚点，节选；完整见 `trace-beta05-agent-at-e2129930062b.json`）

```jsonc
{
  "object": "workTrace",
  "scope": { "kind": "agentTask", "taskId": null, "agentTaskId": "at-e2129930062b", "projectId": null, "artifactId": null, "conversationId": "side-mxivyqwv" },
  "task": null, "project": null,
  "agentTask": { "taskId": "at-e2129930062b", "name": "Muse记忆结构调研", "kind": "research", "status": "succeeded", "statusLabel": "已完成",
                 "createdAt": "2026-12-11T12:04:37.171Z", "updatedAt": "2026-12-11T12:06:51.863Z", "finishedAt": "2026-12-11T12:06:51.837Z",
                 "conversationId": "side-mxivyqwv", "originTurnId": null, "linkBasis": "anchor", "resultPreview": "…" },
  "artifacts": [], "sources": [], "documents": [], "memoryRefs": [], "taskActions": [], "runs": [],
  "agentTasks": [ { "taskId": "at-e2129930062b", "name": "Muse记忆结构调研", "linkBasis": "anchor", "statusLabel": "已完成", "…": "…" } ],
  "audit": [ { "kind": "verifier", "at": "2026-12-11T12:07:02.425Z", "agentTaskId": "at-e2129930062b", "target": "agent_task", "linkBasis": "agentTask",
               "sources": 9, "supported": false, "unsupported": ["…最多5条"], "note": "…≤240字", "error": null } ],
  "updatedAt": "2026-12-11T12:07:02.425Z",
  "limitations": ["…", "后台任务锚点：scope 内任务/产物来自同一 conversationId（side-mxivyqwv）的关联，不代表它们由该后台任务创建。"]
}
```
> 产物链示例（`trace?artifactId=<hash>`，单测夹具实际输出）：`scope.kind='artifact'`；`task`/`project` 均给出；`artifacts[0].document.available=true` 且 `versions[0].artifactHash===hash`；`artifacts[0].sources.items` 含 `project`/`task`/`memory`/`event`/`metric` 来源；`taskActions[0]` 含 attempts/events/receipts/runs；`agentTasks[0].linkBasis='conversation'`；`runs` 含 `runId===agentTaskId`（`linkBasis:'agent'`）与同对话聊天 run（`linkBasis:'conversation'`，`steps[]` 含 `quality`）；`audit` 含 `verifier` 与 `quality`。断言见 `server/tomorrow/work-memory.test.mjs`。

### 3.6 trace 的 limitations 口径

始终包含：`history`、`audit`、`memoryRefs`、`agentLink`。
条件包含：有产物 → `artifactSources`；有关联运行 → `ledgerScope`；有后台任务 → `agentOriginTurn`；有任务但无任何执行台账 → 说明；`artifacts/taskActions/agentTasks/runs/audit` 被 `limit` 截断 → 各自说明；无审核记录 → 「本次范围内没有取到 verifier 抽查或 quality 摘要记录（不编造）」（同时已含 `audit` 固定口径）；后台任务锚点 → conversation 关联说明；产物挂靠任务已删 → 说明；有产物 `docId` 但文档实体不可用/已删 → 说明。

### 3.7 错误码

| HTTP | code | 时机 | 响应体 |
|---|---|---|---|
| 400 | `work.invalid_request` | trace 缺锚点 / `limit` 非 1–100 整数；任务/项目 work 的 `limit` 非法 | `{object:'error',code,message}` |
| 401 | `authn.unauthorized`（账号模式）/ `demo.unauthorized`（demo） | 未登录/会话过期/伪造 cookie | 既有鉴权信封 |
| 403 | `authn.owner_mismatch` 等 | 既有 `x-tomorrow-owner` 切换校验 | 既有鉴权信封 |
| 404 | `work.not_found` | 任务/项目/产物/后台任务不存在或属于他人；trace 锚点冲突/不一致；未知 id | `{object:'error',code:'work.not_found',message:'没有找到对应的任务、项目或产物'}` |
| 503 | `work.storage_error` | 任务/项目存储不可用等 | `{object:'error',code:'work.storage_error',message:'工作记忆暂时读不了，请重试'}` |

> 404 一律同一信封与文案（不区分「不存在」与「他人的」）；不会回显对象标题/原文/hash。

---

## 4. 覆盖范围 / 已知限制（验收口径）

1. **tasks 无用户动作事件流水**：改期/编辑/完成/取消只有当前字段（`updatedAt/completedAt/disposition/dueAt`）→ `process/timeline` 不能还原每次改期；不生成 `rescheduled`。
2. **产物登记表不存 sources 明细**：`work-artifacts.json` 条目只有 `sourcesCount` 与 `sections[].sourceRefs`；`trace.sources` 由 `projectId/taskId + sourceRefs` 反查，`stored:false`；未引用来源无法枚举。
3. **agentTasks 无任务外键**：仅 `conversationId` 相同（任务/产物非空）+ 预留显式字段；**不按名称**。真实 beta05 任务 `conversationId` 全为 null → 任务 work 的 `agentTasks`/quality 审核为空；`agentTask.originTurnId` 未在公开投影（恒 null）→ 父轮关联不可用；后台任务自身运行仍按 `runId===agentTaskId` 关联。
4. **审核**：`chat.claim/chat.guard` 仅 SSE 实时下发、未持久化；`runLedger` 仅有每轮 `quality` 聚合 step（`quality.<verdict>:<fired ids>`）；`verifier-log` 仅后台任务抽查（需 `TOMORROW_VERIFIER=1` 且成功交卷）。真实副本上 `trace?taskId=at-e2129930062b` 可取到 `verifier` 抽查（supported=false，5 条 unsupported）；`plan-c53f…` 任务可看到 attempts/events/receipts/runs。
5. **run-ledger 保留窗口**：每人最近 200 次 / 7 天；按 conversation 关联可能混入同对话其它轮次（`linkBasis:'conversation'` 已标注）。
6. **读取上限**：产物扫描 200、任务扫描 1000、agentTasks 50（store 上限）、run-ledger 200；单任务执行台账 attempts≤20/events≤100/receipts≤20/runs≤20；超出写 limitation。
7. **不写库**：三个读口只调用既有读路径；单测 `只读` 用例对全部 `STORE_DATA_DIR` 文件做 sha256 前后对比（一致）；证据脚本 `no-write.json` 在生产副本上 `identical:true`。
8. **真实生产副本现状**（2026-12-14 取证）：`view-data` 无 `work-artifacts.json`、无 `fact.taskId`/任务 conversationId → 真实副本上任务/项目 work 的 artifacts/memoryRefs/agentTasks/audit 为空（`limitations` 如实说明）；非空链路（含 event/metric 来源、文档 v1、quality 审核）由单测夹具覆盖。

---

## 5. 给 Muse W6 的「工作记忆视图」接口要点（≤15 行）

1. 任务详情页：`GET /api/tomorrow/tasks/:id/work` → `task`+`project`+`artifacts`(材料)+`memoryRefs`(相关记忆)+`process`(过程倒序)+`agentTasks`(后台任务)+`audit`(审核)+`trace`(追溯入口)。
2. 项目详情页：`GET /api/tomorrow/projects/:id/work` → `project`+`tasks`(精简)+`artifacts`+`memoryRefs`+`timeline`(倒序≤limit)+`stats`(tasks/total/done/todo/cancelled/inProgress/artifacts/memoryRefs/agentTasks)+`trace`。
3. 过程/时间线统一渲染 `{at,type,summary,refs}`；任务 `process` 含 `created|updated|completed|cancelled|memory|execution|run|artifact|agent_task`，项目 `timeline` 含 `created|updated|completed|cancelled|artifact|agent_task`（倒序，默认 50 条，`?limit=1..100`）。
4. 材料卡：`hash,title,filename,template,kind,createdAt,downloadUrl,previewUrl,gaps,sourcesCount,docId?,docVersion?,projectId,taskId`；`gaps` 用「待补充」样式展示；`downloadUrl` 走既有会话下载。
5. 相关记忆：`memoryRefs[] = {factId,text,topic,goal,type,available}`；`available:false` 显示「已失效/不可用」占位（无原文，别当空字符串）；`goal:true` 可标「目标」。
6. 后台任务卡：`agentTasks[] = {taskId,name,status,createdAt,updatedAt,resultPreview?}`（状态中文：queued 排队中/planning 在想怎么做/running 进行中/pending_user_answer 等你回答/succeeded 已完成/failed 失败/cancelled 已停止）。
7. 审核：`audit[]` 的 `kind:'verifier'`（`supported`、`unsupported[]`、`note`）与 `kind:'quality'`（`verdict`、`fired[]`、`runId`）；无记录时显示「暂无审核记录」并展示 `limitations`。
8. 追溯入口：用 `trace.href`（或 `trace.query`）调 `GET /api/tomorrow/work/trace?taskId=&projectId=&artifactId=&limit=`；后台任务可 `?taskId=at-…` 看 verifier 审核。
9. trace 渲染顺序：`artifacts[].sources.items`（来源：memory/task/project/event/metric）→ `artifacts[].document.versions`（版本）→ `taskActions[]`（attempts/events/receipts/runs）→ `agentTasks[]` → `runs[]`(steps) → `audit[]`。
10. 来源不可重建时看 `sources.stored:false` 与 `sourcesCount`（不等于可解析条数）；不要自己补来源。
11. 空态：`artifacts/memoryRefs/agentTasks/audit:[]`、`process` 可能只有 `created`；HTTP 仍 200，用浅色空态文案 + `limitations`，不要当错误。
12. 错误：401 回登录；404 `work.not_found` 显示「任务/项目不存在或无权限」；400 `work.invalid_request` 是参数问题（limit 1–100）；503 可重试。
13. `limit` 只截断部分数组（任务 work→process/audit；项目 work→timeline；trace→artifacts/taskActions/agentTasks/runs/audit）；截断时看 `limitations`。
14. `limitations` 务必原样展示（可折叠「数据说明」）：改期无历史、sources 明细未存、agentTasks 仅按对话、chat.claim/guard 未持久化等口径都在里面。
15. 只读视图：不要提供编辑/重试按钮；材料生成/任务操作仍走既有写接口（本契约不改任何写路径）。

---

## 6. 测试 / 证据 / 验证命令

- 单测：`node --test server/tomorrow/work-memory.test.mjs`（11 用例：任务 work 字段与排序；已完成/已取消/空态；项目 timeline+stats+去重+空项目；trace 来源反查/文档版本/任务动作/后台任务/运行审核；event 来源；task/agent/项目锚点与冲突 404；limit 与参数校验；owner 隔离 401/404 不泄漏；只读 sha256 前后一致）。
- 证据：`docs/evidence/work-20261214/work-memory/`（`README.md` + 真实 beta05 副本 6 个响应 JSON + `isolation-and-errors.json`（19/19）+ `no-write.json`（identical:true）+ `summary.json`）；复跑：`node scripts/evidence-workmemory-20261214.mjs`（先 robocopy `C:\todaycap\view-data`→`C:\todaycap\copy-wm-verify-data`、`view-authn`→`copy-wm-verify-authn`）。
- 部署验证（3803 只读、未登录）：三个路由均 `401 authn.unauthorized`（说明路由已上线且被 `SCOPED_APIS` 放行，不再是 404 `authn.route_unavailable`）。
- 合并后验证：`node --test server/tomorrow/work-memory.test.mjs` 11/11；`tsc --noEmit` 0；`node scripts/run-p5.cjs` 见 lead 门禁记录（master 4630 绿）。
