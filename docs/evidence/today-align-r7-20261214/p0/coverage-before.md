# P0 coverage-scan 摘要（只读）

- generatedAt: 2026-12-14T20:38:53.258Z
- dataDir: D:\r3tmp\run7\a1-before-data（全量 accounts）
- gate: **FAIL**（ownerOrphan==0, sourceOrphan==0, requiredEdges==100%）
- requiredNodes: 345；ownerOrphan: 8；sourceOrphan: 74；orphan: 82；legacy: 65；explicit: 44；derived: 154；crossOwner: 0
- requiredEdges: 389/617 = 63.0%（10 条未满）

| 域 | total | ownerOk | orphan | ownerOrphan | sourceOrphan | legacy | explicit | derived | none | 必达 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| tasks | 129 | 121 | 65 | 8 | 57 | 0 | 35 | 29 | 65 | 是 |
| facts | 152 | 152 | 0 | 0 | 0 | 65 | 0 | 87 | 0 | 是 |
| artifacts | 7 | 7 | 1 | 0 | 1 | 0 | 4 | 2 | 1 | 是 |
| calendar | 4 | 4 | 1 | 0 | 1 | 0 | 0 | 3 | 1 | 是 |
| scheduleEvents | 6 | 6 | 6 | 0 | 6 | 0 | 0 | 0 | 6 | 是 |
| routines | 1 | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 1 | 是 |
| projects | 1 | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 1 | 是 |
| agentTasks | 13 | 13 | 0 | 0 | 0 | 0 | 0 | 13 | 0 | 是 |
| notifications | 2 | 2 | 1 | 0 | 1 | 0 | 1 | 0 | 1 | 是 |
| documents | 30 | 30 | 6 | 0 | 6 | 0 | 4 | 20 | 6 | 是 |
| legacyEvents | 21 | 0 | 21 | 21 | 0 | 21 | 0 | 0 | 0 | 否(单列) |
| judgments | 28 | 28 | 0 | 0 | 0 | 28 | 0 | 0 | 0 | 否(单列) |
| relations | 36 | 36 | 0 | 0 | 0 | 0 | 36 | 0 | 0 | 否(单列) |
| messages | 440 | 440 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 否(单列) |
| followups | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 否(单列) |

## 必达边

| 域 | 边 | covered/total | 覆盖率 | 必达 | 说明 |
|---|---|---:|---:|---|---|
| tasks | task.source | 64/121 | 52.9% | 是 |  |
| tasks | task.projectOrInbox | 121/121 | 100.0% | 是 | explicit project links=0; 其余 owned task 归账号级 inbox（未归类，非真实项目） |
| tasks | task.memoryRefs | 1/35 | 2.9% | 否 | 仅统计带 result.memoryRefs 字段（result 载体）的任务；空数组=无证据可挂，不计必达缺口；非空引用逐条校验存在/同 owner |
| tasks | task.event | 33/33 | 100.0% | 否 | 对带 event_id 的任务校验事件存在且同 owner |
| tasks | task.conversation | 1/1 | 100.0% | 否 | conversation_id 需在 messages.json 同 owner 会话中存在 |
| tasks | task.artifact | 3/3 | 100.0% | 否 | 被 artifact 引用的 task 数（按存在校验） |
| facts | fact.source | 152/152 | 100.0% | 是 | 所有 owner 在的 fact 都有 provenance/source 标签或事件投影；legacy=只有旧来源标签（无 messageId/turnId/origin） |
| facts | fact.memoryEvent | 87/152 | 57.2% | 否 | fact ↔ memory_event 投影（source_id/identity_key） |
| facts | fact.messageId | 0/152 | 0.0% | 否 | 旧 facts 无 messageId/turnId/origin（只能 legacy 或 memory_event） |
| facts | fact.workRefs | 0/152 | 0.0% | 是 | 必达双向：fact.anchors.workRefs 反向锚点（当前全部缺失） |
| facts | fact.artifactRefs | 11/11 | 100.0% | 否 | 被 artifact.sources / sections.sourceRefs 引用的 fact（存在性已校验） |
| artifacts | artifact.source | 6/7 | 85.7% | 是 |  |
| artifacts | artifact.anchor | 5/7 | 71.4% | 是 | 产物可定位到 task/project/conversation（至少其一，存在且同 owner） |
| artifacts | artifact.sourcesExpanded | 4/7 | 57.1% | 否 | sources[] 已展开的产物数（客户提案需从 sections.sourceRefs 回填 5 条） |
| artifacts | artifact.task | 2/7 | 28.6% | 否 | taskId 显式且解析为同 owner task |
| artifacts | artifact.doc | 4/7 | 57.1% | 否 | docId 指向仍存在的文档 |
| calendar | calendar.derivedFrom | 3/4 | 75.0% | 是 | derivedFrom 必须解析到同 owner 的 tomorrow_events |
| scheduleEvents | scheduleEvent.source | 0/6 | 0.0% | 是 | tomorrow_schedule_events 旧行无来源列；只能在写侧新增来源后回填 |
| routines | routine.source | 0/1 | 0.0% | 是 | routines 旧行无来源字段；仅 action.type/task，无 taskId |
| projects | project.tasks | 0/1 | 0.0% | 是 | 至少挂 1 个真实 task；0 个=空壳项目（应归档/不进内测基线） |
| agentTasks | agentTask.conversation | 13/13 | 100.0% | 是 | conversationId 必须指向同 owner 真实存在的会话 |
| agentTasks | agentTask.taskOrProject | 0/13 | 0.0% | 否 | 仅可从上下文确定时必填（explicit）；当前全部无 userTaskId/linkedTaskId/projectId → needs-review，不猜 |
| notifications | notification.source | 1/2 | 50.0% | 是 |  |
| documents | document.registration | 24/30 | 80.0% | 是 | 旧文档库：有 work-artifacts.docId（explicit）或 artifact_hash→doc_id 迁移记录（derived）；无登记=legacy/needs-review，不伪造 |

## 缺口 Top / 样本

- **tasks** orphan=65（owner 8 / source 57）gapCount=15
  - `01a21268-7f68-7f76-bd7d-e3deb2098e22` [owner_missing] 输出 Today 全功能复刻结构清单
  - `01a2125e-9018-77d4-b1bb-e68ea4dbfea7` [owner_missing] 查 Today 云端运行环境
  - `01a20bdd-1b06-7559-8fab-18d8ddd9628c` [owner_missing] 设今天下午买白板提醒
  - `01a1eed9-2528-7528-923e-6ae05b11474b` [owner_missing] 做「你眼中的我」个人画像页
  - `01a1ddeb-18a6-7386-b7c3-f47d13089f74` [owner_missing] 确认图片与视频生成能力
- **scheduleEvents** orphan=6（owner 0 / source 6）gapCount=6
  - `cal-c3704fb5-12fd-4fec-92ae-697a1285130c` [no_source_field] 验收日程1797108966
  - `cal-b4f42622-c758-4d47-8645-943b2bc12416` [no_source_field] 风险一验证1797109302
  - `cal-4db7431b-d5ee-4490-aaea-924f287a15c0` [no_source_field] 上课
  - `cal-1ca862ab-3f62-4546-8063-5e5ac23dd47f` [no_source_field] 上课
  - `cal-66021f36-7319-4046-8e90-72e71186d79e` [no_source_field] 上课
- **documents** orphan=6（owner 0 / source 6）gapCount=6
  - `doc-3acaef0c-3aa1-4f8d-acd4-166ed76af9f6` [not_registered_in_work_artifacts_or_migration] 测试聊天归并
  - `doc-342adc51-d455-4390-a649-891a210a2a72` [not_registered_in_work_artifacts_or_migration] 聊天归并验证B
  - `doc-a3c21413-fb19-4b12-ab06-aa839b02a93e` [not_registered_in_work_artifacts_or_migration] bug-hunt-concurrent-1797088247
  - `doc-be615d87-304a-4283-80d7-45b6583f11ce` [not_registered_in_work_artifacts_or_migration] 产品评审
  - `doc-28e3daf6-2c38-4863-b8a0-b47cda9c8914` [not_registered_in_work_artifacts_or_migration] 产品评审
- **artifacts** orphan=1（owner 0 / source 1）gapCount=3
  - `6Q4741Asdx6uB-VB` [no_source_refs] 把下周三评审
  - `HIroE9SQuEMtikRR` [sources_unexpanded_but_recoverable] 客户提案 (sections.sourceRefs)
  - `4yjZGnu6KoEzDtWA` [sources_unexpanded_but_recoverable] 今日AI动态 · 2026年12月15日 (sections.sourceRefs)
- **calendar** orphan=1（owner 0 / source 1）gapCount=1
  - `cal-cb57412e-96b5-4f63-b6f6-43235bbd12ca` [no_derivedFrom] 验收用日程·可删除
- **routines** orphan=1（owner 0 / source 1）gapCount=1
  - `routine-f54611ab-a1f6-4696-be24-05dd8ffe05e1` [no_source] 做简报
- **projects** orphan=1（owner 0 / source 1）gapCount=1
  - `prj-b09ae3b5-60ba-4ef4-9bc3-b97f514bed24` [no_source+empty_shell] 验收项目1797108966
- **notifications** orphan=1（owner 0 / source 1）gapCount=1
  - `ntf-ib8wm5` [ref_dangling] 验收例程-到点提醒
- **agentTasks** orphan=0（owner 0 / source 0）gapCount=13
  - `at-880bf4dc67d8` [no_task_or_project_link] Rust 1.0 发布公告
  - `at-0d6bb808ed30` [no_task_or_project_link] Rust 稳定版查询
  - `at-e6553b967b56` [no_task_or_project_link] Rust 1.0 公告链接
  - `at-2d15baa2f42e` [no_task_or_project_link] 核实 Rust 1.0 公告
  - `at-8cde64202ec1` [no_task_or_project_link] Rust 1.0 公告重抓

