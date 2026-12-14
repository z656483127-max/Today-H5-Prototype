# P1-D 记忆 ↔ 工作 写入侧链接 · 本地证据（2026-12-14）

仓库：`C:\Users\Administrator\Desktop\Today-H5-Prototype`（分支 `dsh/memory-recall-compensation`，基线 `c354f8d7`；未 commit/push）。
生产目录 `C:\todaycap` **只读复制**，未写入；所有写操作都发生在 `D:\记忆工作台\p1d-evidence\copy-*` 临时副本。

## 1. 副本

- `copy-data` / `copy-authn`：`C:\todaycap\view-data` / `view-authn` 的 robocopy 副本（`/MIR` 重建）。
  - 写入原语演练（`drill.mjs`）：用与 chat 入口 `createTask` 相同的 `tasks.create + settleChatTask`、`generateWorkArtifact`、`agentTasks store.create` 写入；再用真实 GET 路由 handler 读取。
  - 模型：`drill.mjs` 不调模型（`REAL_MODEL_ENABLED=0`），只测写入原语 + 读口。
- `copy-chat-data` / `copy-chat-authn`：另一份全新副本。
  - 真实 chat 入口演练（`chat-drill.mjs`）：真实 `POST /api/chat` 路由 + 脚本化 `globalThis.fetch` 模型替身（只允许 `https://provider.invalid/chat/completions`，不联网）；第 1 轮走 `task_create` 工具（route 的 `createTask` 闭包），第 2 轮走 `artifact_generate` 工具（route 的 `generateWorkArtifact` 闭包）。
  - 账号：beta05 `own-29f1a908-8be1-4369-844e-5a1c565869ec`；owner 隔离对照 beta04 `own-87132b33-e445-47d8-83a0-74f9f88f7680`（临时会话只写入 authn 副本）。

## 2. 副本前/后（`drill.mjs`，60/60 checks）

见 `out/before.json`、`out/summary.json`、`out/checks.json`。

| 观察点 | before | after |
|---|---|---|
| beta05 work-artifacts 条数 / 带 sources 明细条数 | 1 / 0 | 2 / 1（新产物带 `sources` 20 条） |
| beta05 现有产物 taskId / projectId / conversationId | null / null / null | 旧条目不变（不迁移旧数据） |
| beta05 agentTasks 条数 / 带 linkedTaskId 条数 | 12 / 0 | 12（演练脚本新建 1 条后；含显式 linkedTaskId/projectId） |
| 探针 fact `fact-db731290-…` 的 anchors.workRefs | `[]` | 含 task + project + artifact |
| 新任务 `task-p1d-drill-1` | 不存在 | `result.memoryRefs` 3 条 + `result.memoryLinks` 3 条（label/excerpt/topic/type/source/matchedBy） |
| 新产物 | — | hash `NTUFH86Db6x…`；taskId=`task-p1d-drill-1`、projectId=`prj-b09ae3b5-…`，taskLinkBasis=`task_title_match`，projectLinkBasis=`task`；stored sources 20（含 memory factId 11；含 sectionRefs 未引用的来源） |
| 新 agentTask | — | `linkedTaskId=task-p1d-drill-1`、`projectId=prj-b09ae3b5-…`、`workLinkBasis=task_title_match`（conversation 与任务不同，仍被 explicit 关联） |
| `GET tasks/:id/work` | — | 200；`memoryRefs` 11（含落盘 factId；元素仍为旧 6 字段）；`artifacts[0].sourceDetailsCount=20`；`agentTasks` 含新 agentTask；`process` memory 事件 3 |
| `GET work/trace?taskId=` | — | 200；`sources` 内存来源 11 个 factId；`artifacts[0].sources.detailsStored=true`、`detailsCount=20` |
| `GET work/trace?artifactId=` | — | 200；`sources` 含落盘 factId；`artifacts[].sources.stored=false`（W2 旧字段保留）、`detailsStored=true` |
| `GET memory/:id/anchors`（每个落盘 factId） | workRefs 空 | workRefs 含 `task:… via task.result.memoryRefs`、`artifact:… via artifact.sourceRefs`、`project:… via task.result.memoryRefs`；无重复 |
| `GET projects/:id/work` | — | 200；memoryRefs 含落盘 factId；stats.agentTasks=1、artifacts=1；timeline 含 agent_task |
| `GET work/trace?taskId=<agentTaskId>` | — | 200；scope.kind=agentTask；taskActions 含显式关联任务（即使 conversation 不同） |
| 幂等 | — | 重发同产物请求 `duplicate=true` 同 hash；work-artifacts 条数 2→2；`sources` 完全不变；重复 `settleChatTask` 不改写 result；重复读 anchors workRefs 稳定 |
| owner 隔离 | — | beta04 读新 taskWork / trace artifact / anchors / projectWork 全部 404；响应不含任务/产物/factId/记忆原文；beta04 产物列表不含新产物 |

## 3. 真实 chat 入口（`chat-drill.mjs`，22/22 checks）

见 `out-chat/summary.json`、`out-chat/taskwork.json`、`out-chat/trace-task.json`、`out-chat/anchors.json`、`out-chat/turn1-response.txt`、`out-chat/turn2-response.txt`。

- 第 1 轮用户原文：`帮我记一件待办：在「验收项目1797108966」里，周末带豆包去洗澡` → `POST /api/chat` 200 → 模型脚本调用 `task_create` → route `createTask` 落库：
  - 任务 `task-mxngdod9-r92h`：`conversationId=p1d-chat-drill-conv-1`、`projectId=prj-b09ae3b5-…`（原文完整唯一项目名）、`result.memoryRefs` 3 条 + `memoryLinks` 3 条（来自本轮原文检索命中的 active fact：含 `fact-3c4cde0e…`、`fact-db731290…`、`fact-2da7c5aa…`）。
- 第 2 轮用户原文：`帮我给豆包做一份照护清单，就是「周末带豆包去洗澡」那件事` → `POST /api/chat` 200 → `artifact_generate`：
  - 产物 hash `9xajxGyDewAW4X-…`：`taskId=task-mxngdod9-r92h`（taskLinkBasis=`task_title_match`）、`projectId=prj-b09ae3b5-…`（由任务带出 projectLinkBasis=`task`）；`sourcesCount=26`，落盘 `sources` 20 条（memory 来源 11 个 factId，前 3 个为任务落盘 memoryRefs）。
- 读回：`taskWork.memoryRefs` 11 个 factId、`artifacts[0].sourceDetailsCount=20`；`trace(task).sources` 含 11 个 memory 来源；3 个落盘 factId 的 anchors.workRefs 均含 task + project + artifact。
- 备注：脚本模型在第 2 轮机翻重复返回同一 `artifact_generate` 调用，被既有 tool-loop 去重（`same_tool_repeat action reused`），未生成重复产物；属脚本 key 判断问题，不影响链路结果。另 `[memory] summary rewrite unavailable: empty_summary` 是脚本替身对后台摘要调用的固定文本回执，不影响产物/任务。

## 4. 单测

- `node --test server/tomorrow/work-memory-links.test.mjs` → **8 pass / 0 fail**（`out/tests-work-memory-links.txt`）。
- 相关既有测试（同一命令一起跑）：`work-memory`、`work-generation`、`work-security`、`memory-anchors`、`agent-tasks`、`agent-tasks-sqlite`、`agent-tasks-workspace`、`work-receipts`、`work-health`、`work-round2`、`chat-tool-loop`、`chat-tool-loop-sideeffect` → **116 pass / 0 fail**（`out/tests-related.txt`）。另单跑 `task-board`、`task-detail`、`chat-task-change` → 23 pass / 0 fail。

## 5. 需要 lead 统一登记

- 新文件归层：`server/tomorrow/application/workMemoryLinks.js` → L4（建议在 `server/tomorrow/archtest/fiveLayers.mjs` 加 `additions.set('server/tomorrow/application/workMemoryLinks.js', 4);`）。当前 `scan()`：helper 是唯一新增 unclassified（另有一个既有的 `relationProfile.js` 非本任务）；未新增跨层边（complete edges 仍 31 / contractImports 0）。
- 新测试：`server/tomorrow/work-memory-links.test.mjs` 需在 `scripts/p5-manifest.json` / 测试登记处登记（未改该文件）。
- 未新增 env；未改 `docs/**`、`package.json`、`public`、`server/store/**`。
