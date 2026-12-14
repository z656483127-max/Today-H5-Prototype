# P0 coverage-scan 摘要（只读）

- generatedAt: 2026-12-14T21:37:09.839Z
- dataDir: D:\r3tmp\run7\r71-v2-dynamic-after-main（全量 accounts）
- rulesVersion: D1-r71-20261215（D1 conditional：必达节点=最终 curated 基线保留对象；归档/测试/owner=NULL 旧对象不计；保留旧 facts 允许 legacy 单列；fact.workRefs 仅工作引用事实必达；project.tasks 空壳归档；task 须真实来源）
- gate: **FAIL**（sourceOrphan==0, requiredEdges==100%）
- requiredNodes: 199；ownerOrphan: 0；sourceOrphan: 3；orphan: 3；legacy: 26；explicit: 57；derived: 113；crossOwner: 0
- requiredEdges: 253/260 = 97.3%（3 条未满）
- excluded（归档/测试/非保留，不计必达）: tasks=0, facts=0, factsArchived=0, retainedTestKindFacts=13, artifacts=0, calendar=0, scheduleEvents=11, routines=0, projects=1, documents=137, notifications=0

| 域 | total | ownerOk | orphan | ownerOrphan | sourceOrphan | legacy | explicit | derived | none | 必达 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| tasks | 47 | 47 | 0 | 0 | 0 | 0 | 47 | 0 | 0 | 是 |
| facts | 126 | 126 | 0 | 0 | 0 | 26 | 0 | 100 | 0 | 是 |
| artifacts | 4 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 是 |
| calendar | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 是 |
| scheduleEvents | 3 | 3 | 3 | 0 | 3 | 0 | 0 | 0 | 3 | 是 |
| routines | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 是 |
| projects | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 是 |
| agentTasks | 13 | 13 | 0 | 0 | 0 | 0 | 0 | 13 | 0 | 是 |
| notifications | 2 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 是 |
| documents | 3 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 是 |
| legacyEvents | 21 | 0 | 21 | 21 | 0 | 21 | 0 | 0 | 0 | 否(单列) |
| judgments | 52 | 52 | 0 | 0 | 0 | 52 | 0 | 0 | 0 | 否(单列) |
| relations | 36 | 36 | 0 | 0 | 0 | 0 | 36 | 0 | 0 | 否(单列) |
| messages | 461 | 461 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 否(单列) |
| followups | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 否(单列) |

## D1 conditional 明示

- **version**: D1-r71-20261215
- **scope**: final_curated_baseline_only
- **excludedFromRequiredNodes**: tasks: id in curate_archive (domain=task) 或 status=archived 或 disposition in (archived,ignored),facts: id in memory.archive 或 archivedAt 或 factKind in (meta_test,system_outcome),artifacts: archived/archivedAt/status=archived 或不在 work-artifacts.items,calendar: archived/archivedAt/status=archived 或不在 entries,scheduleEvents: deleted_at 非空 或 archived/archivedAt,routines: archived/archivedAt/status=archived,projects: status != active,documents: status != active,agentTasks: 无归档标记（全部保留对象）,notifications: archived/archivedAt/status=archived 或不在 items
- **legacyFacts**: 保留的旧 facts 允许 legacy（source/provenance/createdAt 或有 memory_event 投影）：basis=legacy 单列，不计 sourceOrphan；有 messageId/turnId/origin 且同 owner 可解析 → explicit；有 memory_event 投影 → derived。
- **factWorkRefs**: conditional：只对工作引用事实必达（task.result.memoryRefs/memoryLinks、task.result.memoryLinks、artifact.sources(memory)、artifact.sections[].sourceRefs(fact)、或 fact.taskId / 已有 workRefs）。反向 workRefs 必须是真实可达的保留 task/artifact/project 引用（同 owner）；其余事实不要求。
- **projectTasks**: 保留 active 项目须有 >=1 个保留 task（tasks.project_id=project.id）；空壳项目应归档；无真实项目的 task 以 inbox 计（不伪造 projectId）。
- **taskSource**: sourceText（derived）或 同 owner 真实 message/conversation/event_id/task_events（explicit）或写侧 sourceMessageId/sourceConversationId（须可解析）；裸 sourceKind/sourceBasis/source 标签不构成来源。
- **otherEdges**: artifacts/calendar/scheduleEvents/routines/notifications/documents 的保留对象须有可解析的真实来源/归属（同 owner、目标存在/保留）；悬空或跨 owner 引用 → gap/crossOwner，不通过。
- **fakeSourceGuard**: 写了 sourceMessageId/sourceConversationId/taskId/projectId/refId 等 id 但同 owner 目标不存在 → 不计覆盖并记 unresolved；mutation red-proof 覆盖删 owner、删来源、删 workRefs、伪造 messageId、伪造 refId、跨 owner、归档排除。

## 必达边

| 域 | 边 | covered/total | 覆盖率 | 必达 | 说明 |
|---|---|---:|---:|---|---|
| tasks | task.source | 47/47 | 100.0% | 是 | sourceText=derived；同 owner 真实 message/conversation/event/task_events=explicit；裸 sourceKind/sourceBasis 标签不算来源 |
| tasks | task.projectOrInbox | 47/47 | 100.0% | 是 | explicit project links=0; 无 project_id 的 task 归账号级 inbox（未归类，不伪造项目）；无效 project_id=0 |
| tasks | task.memoryRefs | 1/18 | 5.6% | 否 | 带 result.memoryRefs 载体的任务：空数组=无证据可挂；非空引用须逐条解析到同 owner 保留 fact；无效引用计入 gap |
| tasks | task.event | 17/17 | 100.0% | 否 | event_id 须解析到同 owner tomorrow_events |
| tasks | task.conversation | 7/7 | 100.0% | 否 | conversation_id 须在 messages.json 同 owner 会话存在 |
| tasks | task.artifact | 3/3 | 100.0% | 否 | 被保留 artifact 引用的 task 数（存在性校验） |
| facts | fact.source | 126/126 | 100.0% | 是 | 旧保留 fact 允许 legacy（source/provenance/createdAt 或 memory_event 投影），单列不计 sourceOrphan；假 messageId/conversationId |
| facts | fact.workRefs | 8/10 | 80.0% | 是 | D1 conditional：total=工作引用事实数（task.memoryRefs/memoryLinks、artifact.sources/sections.sourceRefs、fact.taskId 或已有  |
| facts | fact.memoryEvent | 100/126 | 79.4% | 否 | fact ↔ memory_event 投影（source_id/identity_key） |
| facts | fact.messageId | 0/126 | 0.0% | 否 | 带 messageId 的 fact 数（旧 facts 无 messageId 允许 legacy） |
| facts | fact.artifactRefs | 7/7 | 100.0% | 否 | 被保留 artifact.sources/sections.sourceRefs 引用的保留 fact 数 |
| artifacts | artifact.source | 4/4 | 100.0% | 是 | 保留 artifact 须有可解析同 owner 来源；悬空/归档引用不算来源 |
| artifacts | artifact.anchor | 2/4 | 50.0% | 是 | 产物可定位到保留的 task/project/conversation（至少其一，同 owner 可解析） |
| artifacts | artifact.sourcesExpanded | 4/4 | 100.0% | 否 | sources[] 已展开的产物数 |
| artifacts | artifact.task | 3/4 | 75.0% | 否 | taskId 显式且解析为同 owner 保留 task |
| artifacts | artifact.doc | 3/4 | 75.0% | 否 | docId 指向保留 active 文档 |
| calendar | calendar.derivedFrom | 1/1 | 100.0% | 是 | derivedFrom 须解析到同 owner tomorrow_events；新写侧可带真实 message/event 来源 |
| scheduleEvents | scheduleEvent.source | 0/3 | 0.0% | 是 | 保留日程须有可解析同 owner 来源（message/conversation/event/task/memory 等）；旧无来源日程应归档 |
| routines | routine.source | 0/0 | n/a | 是 | 保留例程须有可解析同 owner 来源/关联 task；旧无来源例程应归档 |
| projects | project.tasks | 0/0 | n/a | 是 | 保留 active 项目须挂 >=1 个保留真实 task；空壳项目应归档（D1 conditional）；无真实项目的 task 归 inbox，不伪造 projectId |
| agentTasks | agentTask.conversation | 13/13 | 100.0% | 是 | conversationId 必须指向同 owner 真实存在的会话 |
| agentTasks | agentTask.taskOrProject | 0/13 | 0.0% | 否 | 可从上下文确定时必填（explicit）；当前无 userTaskId/linkedTaskId/projectId → needs-review，不猜 |
| notifications | notification.source | 2/2 | 100.0% | 是 | refId 须解析到同 owner 保留对象/活跃 routine；或真实 source 字段；归档/悬空引用不算 |
| documents | document.registration | 3/3 | 100.0% | 是 | active 文档须有 work-artifacts.docId（explicit）或 artifact_hash→doc_id 迁移记录（derived）；无登记且不保留的归档，不伪造 |

## 缺口 Top / 样本

- **scheduleEvents** orphan=3（owner 0 / source 3）gapCount=3
  - `cal-594b9128-618b-4359-b786-00ba14df77d4` [no_verifiable_source] V2越权探针提醒-mxnsk6dfeb2b
  - `cal-1241d9c3-4f7d-4650-a86b-2c9e7e8fb71e` [no_verifiable_source] V2越权探针提醒-mxnskxs9b19a
  - `cal-ddc88ec2-aa22-4148-b98f-409503fbe11e` [no_verifiable_source] 交方案
- **agentTasks** orphan=0（owner 0 / source 0）gapCount=13
  - `at-880bf4dc67d8` [no_task_or_project_link] Rust 1.0 发布公告
  - `at-0d6bb808ed30` [no_task_or_project_link] Rust 稳定版查询
  - `at-e6553b967b56` [no_task_or_project_link] Rust 1.0 公告链接
  - `at-2d15baa2f42e` [no_task_or_project_link] 核实 Rust 1.0 公告
  - `at-8cde64202ec1` [no_task_or_project_link] Rust 1.0 公告重抓

