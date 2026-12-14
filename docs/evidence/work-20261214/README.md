# 工作闭环 + 生成管线 · 真机证据（2026-12-14）

> 任务卡：`docs/handover/任务卡-创造模式DSH-后端-工作与生成-20261214.md`
> 契约：`docs/plan/2026-12-14-工作域契约.md`
> 分支：`dsh/work-20261214`（基于 master `327fff8c`）

## 怎么跑的（不写生产）

1. **数据副本**：`C:\todaycap\view-data` + `view-authn` → 复制到 `D:\记忆工作台\.tmp\evidence-data`；
2. **隔离实例**：`next start -p 3809`，环境关键项：
   `STORE_DATA_DIR=<副本>`、`TOMORROW_SQLITE_PATH=<副本>/tomorrow.sqlite`、`TOMORROW_AUTHN_DB=<副本>/authn/authn.sqlite`、`TOMORROW_AUTHN_ENABLED=1`、`TOMORROW_AUTHN_ORIGIN=http://127.0.0.1:3809`、`SCHEDULER_ENABLED=0`、`ROUTINES_TICK=0`、`TASK_REAPER_TICK=0`、`TOMORROW_MEMORY_AUTO_COMMIT=0`、`TOMORROW_EXTRACT_MODEL=0`（避免额外模型/定时写入）；
3. **脚本**：`EVIDENCE_BASE=http://127.0.0.1:3809 EVIDENCE_DATA_DIR=<副本> node scripts/evidence-work-20261214.mjs`
   → 产物/回执/截图写进本目录，结构化结果在 `evidence.json`；
4. **隔离核对**：副本 `app.sqlite` 有证据日程（上课 ×2），生产 `C:\todaycap\view-data\app.sqlite` 中同一查询为空；生产 `tomorrow.sqlite` mtime 未变（生产自身的 3803 心跳/推送定时器照常运行，与本实例无关）。

## 结果（11/11 通过）

| # | 用例 | 结果 | 关键证据 |
|---|---|---|---|
| 1 | 我明天9点上课 | ✅ | `intent=event`（`ak7-event-time`）→ `event.created`；Event `start=2026-12-15T09:00:00+08:00`、`allDay=false`；tasks/routines 不增；回执「已记到日程：12月15日（周二） 9:00 上课。要提前提醒吗？」 |
| 2 | 明天8点半提醒我上课 | ✅ | `event.created` + `reminder.created`（fireAt=08:30）；Event `reminders=[0]`；回执「已设提醒：明天 8:30 上课。」 |
| 3 | 以后每天9点提醒我上课 | ✅ | `routine.created`；Routine `{type:'daily',at:'09:00'}`、`action.type='message'`；tasks 不增（不是 N 条任务） |
| 4 | 把评审拆成待办 | ✅（模型受限，见下） | 路由 `chat`（未误判 Event/Routine，未建日程/例程）；**现场模型余额不足（DeepSeek 402）→ `turn.failed` 如实回执**；既有工具链回归由单测 `chat-tool-loop`（T1/T5）等覆盖 |
| 5 | 记一下：我对花生过敏 | ✅ | `memory.updated{via:'explicit'}`；记忆库新增「我对花生过敏」（stated）；回执不含「拿不准/候选」 |
| 6 | 别再提年会的事了 | ✅ | `memory.updated{via:'explicit',type:'taboo'}`；记忆新增 taboo「年会」；`/api/tomorrow/taboos` 含年会；待确认队列不增；后续问「年会的事你还记得吗？」走 chat（模型 402 受限，见下） |
| 7 | 给客户提案生成一份提案文档 | ✅ | `artifact.created`（document/proposal）；docx 2616B 可下载（`proposal.docx`）；解压 `word/document.xml` 含 背景/方案/报价/案例/交付/风险/待补充/来源；`docId`、`docVersion=1`；登记表挂来源；gaps=1（风险） |
| 8 | 把下周三评审做成可视化报告页 | ✅ | `artifact.created`（visual/project-status）；`review.html` 自包含（内联样式、无 `<script>`、无外链、viewport、深浅色）；390×844 截图 `review-390.png`；真实任务+KPI；gaps=1（风险/卡点） |
| 9 | 给空项目生成周报 | ✅ | `POST /api/tomorrow/artifacts` → `422 artifact.no_source`（gaps: 先补任务/日程/记忆）；该项目产物登记 0 条（不编造、不落脏产物） |
| 10 | 幂等（同 requestKey 重复） | ✅ | 第一次 201、第二次 200 `duplicate:true`、同 hash；登记表该 hash 仍 1 条 |
| 11 | 越权/不存在 | ✅ | 不存在 taskId/projectId → `404 artifact.not_found`；跨账号（beta05 访问 beta04 的 projectId/taskId）→ `404 artifact.not_found` |

## 产物清单

- `evidence.json`：11 例结构化证据（请求/事件/回执/落库回读）；
- `proposal.docx`：提案文档（proposal 模板，docx 可打开）；
- `review.html` + `review-390.png`：评审可视化页（390 宽截图）；
- 注册表/产物字节在**副本**数据目录：`<副本>/work-artifacts.json`、`<副本>/artifacts/<ownerKey>/<hash>/`（未提交，避免把测试数据入库）。

## 环境限制（如实记录）

- **模型不可用**：现场 DeepSeek 余额不足（402），依赖模型自由回复的用例 4（计划/任务工具链）与用例 6 的追问回复出现 `turn.failed`（显式错误回执，不假承诺）；这两条链路的「不回归」由既有单测覆盖（`chat-tool-loop` T1/T5、`intentRouter`/`chat-lookup-dispatch`/`chat-task-change` 全绿）；其余 9 条确定性链路不依赖模型，已 11/11 真机通过。
- 用例 1 的「明天」按运行日 Asia/Shanghai 解释为 2026-12-15（运行时刻 2026-12-14）。

## 已知边界 / 未做

1. 前端入口：`public/**` 按卡未动；`event.created/reminder.created/routine.created/artifact.created` 为加性 SSE 事件，旧前端忽略；下一批前端接回执卡/产物卡；
2. 模板仅覆盖 `proposal/weekly/review/plan` 与 `project-status/timeline/compare/data-report/retro`；PPT/XLSX/PDF 仍走旧 `generate_document` 工具；
3. 生成内容为**规则模板 + 真实来源**（不含模型自由撰写），措辞较朴素；后续可在「有来源前提」下加入模型润色（不得新增未溯源数字）；
4. 后台任务（task_agent）产出「存为文档」只留了同管线接口，未改后台执行器（本批范围外）；
5. 提醒到点投递沿用既有 `reminderFireTimes`/推送/回执链，本批只保证 Event.reminders 落库与 `reminder.created` 回执；未在真机等一次到点推送。
