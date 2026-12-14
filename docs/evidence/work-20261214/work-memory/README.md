# W2 工作记忆聚合读口 · 生产副本证据（2026-12-14）

> 分支：`verify/workmemory`（基于 `origin/master` `240fc6b9`，含 W2 原始提交 `72b5aeed`）
> 契约：`docs/plan/2026-12-14-work-aggregate-contract.md`
> 代码：`server/tomorrow/application/workMemory.js` + 三个只读路由（`tasks/[taskId]/work`、`projects/[projectId]/work`、`work/trace`）
> 测试：`server/tomorrow/work-memory.test.mjs`（11 用例）

## 怎么跑（只读；不写生产）

1. 复制生产数据副本与 authn 副本到隔离目录（脚本默认路径）：
   ```
   robocopy C:\todaycap\view-data  C:\todaycap\copy-wm-verify-data  /E
   robocopy C:\todaycap\view-authn C:\todaycap\copy-wm-verify-authn /E
   ```
2. 在 worktree 根目录（`C:\todaycap\wt-workmemory`）运行：
   ```
   node scripts/evidence-workmemory-20261214.mjs
   ```
   脚本只做 GET（直接调用已合并的 route handler；走 `ownerSession` → `authenticateRequest` → owner 过滤），
   仅在 authn **副本**里临时插入 beta05 / beta04 的两条会话行（43 位 base64url token，脚本结束删除）；
   `STORE_DATA_DIR` 指向数据副本，不连接生产 3803、不写 `view-data`。
3. 产物：本目录 `*.json`（见下表）；脚本重新运行会覆盖。

## 环境

- 数据副本：`C:\todaycap\copy-wm-verify-data`（来自 `C:\todaycap\view-data`，含 `app.sqlite`/`memory.json`/`agent-tasks.json`/`run-ledger.json`/`verifier-log.json` 等；**无 `work-artifacts.json`**）
- authn 副本：`C:\todaycap\copy-wm-verify-authn\authn.sqlite`（来自 `view-authn`；beta05=`own-29f1a908-…` 为 admin/active；beta04=`own-87132b33-…`）
- 环境：`STORE_BACKEND=sqlite`、`TOMORROW_AUTHN_ENABLED=1`、`SCHEDULER_ENABLED=0`、`REAL_MODEL_ENABLED=0`（不调模型、不启后台循环）

## 结果（真实 beta05 数据）

| 用例 | 结果 | 摘要 |
|---|---|---|
| `GET /tasks/plan-c53f50353790f8ac/work`（beta05） | 200 `taskWork` | 任务「一分钟后提醒我」；`project:null`；`artifacts:[]`、`memoryRefs:[]`、`agentTasks:[]`、`audit:[]`；`process` 5 条：`run`(run-1fb7ad…, 13:07:10.594Z)、`execution`×3（finished/started/claimed）、`created`（倒序）；`limitations` 8 条如实说明空态与口径 |
| `GET /tasks/task-mxkh0l06-1yyj/work`（空态任务） | 200 `taskWork` | 「睡觉」；`process` 5 条（updated/execution×3/created）；artifacts/memoryRefs/agentTasks/audit 全 `[]`，不报错 |
| `GET /projects/prj-b09ae3b5-…/work`（beta05 项目） | 200 `projectWork` | 「验收项目1797108966」；`tasks:[]`、`artifacts:[]`、`memoryRefs:[]`、`timeline:[]`；`stats` 全 0；`limitations` 7 条（含「暂无任务」「暂无产物登记」） |
| `GET /work/trace?taskId=plan-c53f50353790f8ac` | 200 `workTrace` | `scope.kind:'task'`；`taskActions[0]`：attempts 1 / events 3 / receipts 2 / runs 1（run-1fb7ad…）；artifacts/documents/agentTasks/runs/audit 空；limitations 5 条 |
| `GET /work/trace?taskId=at-e2129930062b`（后台任务锚点） | 200 `workTrace` | `scope.kind:'agentTask'`；`agentTask`=「Muse记忆结构调研」；`audit[0]` 为真实 `verifier` 抽查：`supported:false`、`sources:9`、5 条 unsupported、note；`runs:[]`（生产 run-ledger 无该 agent run）；limitations 5 条（含「后台任务锚点」说明） |
| `GET /work/trace?projectId=prj-b09ae3b5-…` | 200 `workTrace` | `scope.kind:'project'`；空任务/空产物/空审核；limitations 4 条 |

### 越权 / 未知 / 参数校验（`isolation-and-errors.json`，19/19 通过）

- 未登录 / 伪造 cookie：三个接口 `401 authn.unauthorized`。
- beta04 访问 beta05 的任务 work / 项目 work / trace(task/project/agent)：全部 `404 work.not_found`；响应体不含 beta05 的对象 id、任务名、项目名、后台任务名（脚本做泄漏标记扫描）。
- beta05 访问 beta04 的任务 work / trace(task)：`404`。未知 task/project/artifact：`404`。trace 缺锚点 / `limit=0`：`400 work.invalid_request`；任务不属于传入项目（`taskId=plan-c53f…` 无 project + `projectId=…`）：`404`。

### 不写库（`no-write.json`）

- 全部 route 调用（含越权/未知/空态与 6 个真实读取）前后，数据副本目录 **803 个文件**整体摘要与关键文件（`app.sqlite`、`memory.json`、`agent-tasks.json`、`run-ledger.json`、`verifier-log.json`）sha256 完全一致：`identical:true`、`changedFiles:[]`（先做一次只读预热让 SQLite WAL/SHM 落定；authn 副本的临时会话行不计入数据目录并在脚本结束删除）。

### 部署只读探测（3803，未登录）

- `GET http://127.0.0.1:3803/api/tomorrow/tasks/plan-c53f50353790f8ac/work`、`/projects/prj-b09ae3b5-…/work`、`/work/trace?taskId=plan-c53f50353790f8ac` 均返回 `401 {"object":"error","code":"authn.unauthorized",…}` → 三条路由已在 3803 上线且被 `SCOPED_APIS` 放行（不再是 404 `authn.route_unavailable`）；未做任何写入/登录尝试。

## 覆盖限制（如实）

1. **生产副本当前没有 `work-artifacts.json`**（`view-data` 中不存在；W0/W5 尚未在生产生成材料登记），也没有 `fact.taskId` / 任务 `conversationId` 关联 → 真实副本上 `artifacts`、`documents`、`sources`、`memoryRefs`（任务范围/产物）、`agentTasks`（按对话）、`audit.quality` 均为空；这些非空链路由 `server/tomorrow/work-memory.test.mjs` 的隔离夹具覆盖（含 task+project 去重、产物事件/记忆/统计来源反查、docId 版本、quality `corrected:unbacked_action`、verifier、runLedger agent/chat 关联、limit 截断、只读快照）。
2. 真实副本上可追溯到的审核记录是 `verifier-log.json` 的后台任务抽查（如 `at-e2129930062b`）；`chat.claim/chat.guard` 逐条明细服务端未持久化（仅 SSE），`runLedger` 只有每轮 `quality` 聚合 step。
3. `agentTask.originTurnId` 不在 `agentTasks/store.js` 的公开投影（`list/get` 恒为 `null`）→ 父轮聊天运行/quality 无法按 `originTurnId` 关联；后台任务自身运行仍按 `runId===agentTaskId` 关联（真实副本 run-ledger 无 `surface:'agent'` 运行）。对应口径已写入 `limitations`。
4. 真实普通任务 `conversationId` 均为 `null` → 任务 work 的 `agentTasks`/quality 审计为空（不按名称猜配）。

## 文件

- `summary.json`：结构化摘要（各响应计数/字段/状态/limitations 数/不写库结论）。
- `task-work-beta05-plan-c53f.json`、`task-work-beta05-empty-task.json`：任务 work 真实响应全文。
- `project-work-beta05.json`、`trace-beta05-project.json`：项目 work / 项目 trace 真实响应全文。
- `trace-beta05-task-plan-c53f.json`：任务 trace（attempts/events/receipts/runs）。
- `trace-beta05-agent-at-e2129930062b.json`：后台任务锚点 trace（真实 verifier 审核）。
- `isolation-and-errors.json`：19 个越权/未知/参数用例的状态与响应体。
- `no-write.json`：数据目录文件数、目录摘要、关键文件前后 sha256、changedFiles（空）。
