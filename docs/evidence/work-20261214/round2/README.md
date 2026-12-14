# 工作域第二轮（查漏补齐与加固）· 真机证据（2026-12-14）

> 任务卡：`docs/handover/任务卡-创造模式DSH-工作域第二轮-20261214.md`
> 缺口审查：`docs/plan/2026-12-14-工作域缺口-第二轮.md`
> 契约增补：`docs/plan/2026-12-14-工作域契约.md` §8
> 分支：`dsh/work-20261214`（已 merge origin/master `d45bc6ef` / 含 Muse 前端卡与第一轮）

## 隔离与运行方式（不写生产）

- **数据副本**：`C:\todaycap\view-data` + `view-authn` → `D:\记忆工作台\.tmp\evidence-r2-data`（804 文件，24.5MB）。
- **隔离实例**：`PORT=3809 BIND_HOST=127.0.0.1 node server-3803.js`（**真实入口 + loopScheduler**），环境：
  `STORE_DATA_DIR=<副本>`、`TOMORROW_SQLITE_PATH=<副本>/tomorrow.sqlite`、`TOMORROW_AUTHN_DB=<副本>/authn/authn.sqlite`、`TOMORROW_AUTHN_ENABLED=1`、`TOMORROW_AUTHN_ORIGIN=http://127.0.0.1:3809`、`TOMORROW_AUTHN_SESSION_CHECK_BASE=http://127.0.0.1:3809`、`TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK=1`、`ROUTINES_TICK=1`、`ROUTINES_TICK_INTERVAL_MS=5000`、`TOMORROW_WORK_DELIVERY_TICK=1`、`TOMORROW_WORK_DELIVERY_INTERVAL_MS=5000`、`REAL_MODEL_ENABLED=0`（`today天气`/`要` 等非规则句为 mock 回复；本轮真机用例全走确定性规则，不依赖模型）、`SCHEDULER` 其它作业门控关闭。
- **脚本**：`EVIDENCE_BASE=http://127.0.0.1:3809 EVIDENCE_DATA_DIR=<副本> node scripts/evidence-work-round2-20261214.mjs`
  → `evidence.json`（12 例结构化证据 + 时间线）；另 `restart-check.json`（重启后核对）、`ops-drill.json`（P0-6 演练）。
- **隔离核对**（`restart-check.json.isolation`）：副本 `app.sqlite` 中证据日程查询命中 **9**（`投递证据%` + 本轮新增标题，去重 6）；生产 `C:\todaycap\view-data\app.sqlite` 同查询 **0|0**；生产 `tomorrow.sqlite` mtime 保持 `2026-12-14T10:30:57.357Z`（= 02:30 PST）未变；生产 `work-notifications.json` 不存在。生产 3803 仍在跑（health 200）。

## 结果（12/12 通过）

| # | 用例 | 结果 | 证据摘要 |
|---|---|---|---|
| P0-1-a | 我明天7点15分体检 →（回执「要提前提醒吗？」）→「要」 | ✅ | `event.created`（体检 12-15 07:15）→ `reminder.created`；Event `reminders=[15]`；事件总数只 +1（不新建第二个）；回执「已设提醒：提前 15 分钟（12月15日（周二） 7:00） 体检。」 |
| P0-1-b | 新事件 →「提前半小时提醒我」 | ✅ | 上一条日程 `reminders=[30]`；不建任务；`intent.route.reasonCode=ak7-followup-lead`；回执提前 30 分钟 |
| P0-1-c | 新事件 →「提前15分钟提醒我」（裸句） | ✅ | 上一条日程 `reminders=[15]`；不再落 `task` |
| P0-1-d | 新事件 →「不用」 | ✅ | `reminders=[]`；回执「好，不设提醒。」 |
| P0-1-e | 新事件 → 换话题「今天天气怎么样」→ 再说「要」 | ✅ | 无关话清 pending；「要」走普通 chat（`intent=ak7-chat-fallback`），无 `event.created`/`reminder.created`，该事件 `reminders=[]`（不劫持） |
| P0-2 | 7 个实测缺口的真机行为 | ✅ | ①「下个月5号上午9点体检」→ Event `2027-01-05 09:00 +08`（回执「1月5日（周二） 9:00 体检」）；②「每两周周五9点提醒我」→ 明确回执「『每两周』这种间隔的定时任务暂不支持，先没建…」且无 event/routine/task；③「昨天9点上课」→「这已经是过去的时间了（12月13日（周日） 9:00 上课）…」无新建；④「明天6点45分到7点45分培训」→ `start/end` 都落库，回执「6:45–07:45」；⑤「9点半提醒我」/⑥「9点到10点开会」（缺日期）→ 反问「没说是哪天…」，不建 task/event；⑦「明天9点提醒我交报告」→「已设提醒：明天 9:00 交报告」；事件净增 3（体检 2027-01-05、培训、交报告），例程 0 增 |
| P0-3-reminder | 真实到点提醒（now+70s） | ✅ | 创建 21:15:23+08 事件、`reminders=[15]` → fireAt `13:05:46.384Z`；**firstSeenAt `13:05:49.104Z`（到点后 ~2.7s，poll 14）** → `/api/tomorrow/notifications` 出现 `{kind:'reminder', refId, title:'投递证据-提醒', fireAt}`；再 GET 仍 1 条（去重） |
| P0-3-routine | 真实到点例程（loopScheduler 真跑） | ✅ | daily 21:06 例程 → tick 到点执行：`lastRun={at:13:06:01.442Z, ok:true, kind:'message', targetId:'routine-msg-…'}`；`/api/tomorrow/notifications` 出现 `{kind:'routine', text:'投递证据-例程提醒', fireAt}`（到点后 ~6s，poll 3）；主会话 `GET /api/tomorrow/messages?conversationId=main` 可见 assistant 文本「投递证据-例程提醒」 |
| P0-3-missed | 错过补发一次 | ✅ | 建一条 fireAt 已在 20 分钟前（窗口 3h 内）、从未记过的提醒 → 第一次 GET `notifications` 补记 1 条；再 GET 仍 1 条（不重复） |
| P0-4 | 历史回执 receipts（GET messages） | ✅ | `GET /api/tomorrow/messages?conversationId=evidence-r2` 共 36 条，**11 条 assistant 带 `receipts`**（真机本轮覆盖 `event`、`reminder`；`routine/artifact/taboo/memory` 由 `work-receipts.test.mjs` 12 例单测覆盖）；旧消息（无 receipts 键）读取正常；分页 `limit=20` + nextCursor 正常 |
| P0-5-http | 越权/不存在（HTTP） | ✅ | `POST /api/tomorrow/artifacts` 带不存在 taskId/projectId → 404 `artifact.not_found`；`PATCH /api/tomorrow/events/cal-does-not-exist` → 404；XSS/并发/上限/跨账号 owner 见 `work-security.test.mjs` 16 例 |
| P0-6-health | `/api/health?detail=1` 的 work 观测 | ✅ | `work={events:13,eventsDue:9,routines:1,routinesDue:1,artifacts:0,reminderDeliveries:3,reminderDeliveryFailures:0,modelErrors:0,pendingExtraction:1}`（只增字段，旧字段未改） |

### 重启后核对（`restart-check.json`）
杀掉实例 → 用同一副本重启 `server-3803.js` → 登录 beta05 → `GET /api/tomorrow/notifications?limit=100`：
- `notificationsTotal=3`，`reminderAfterRestart=1`（投递证据-提醒）、`missedCatchUpAfterRestart=1`（投递证据-错过补发）、`routineAfterRestart=1`（投递证据-例程）；**duplicates=[]**（按 `kind|refId|fireAt` 无重复）。
- `healthWork` 重启后一致（`reminderDeliveries=3`）；`ok=true`。
- 结论：投递记录落盘持久、重启不丢不重；错过补发只补一次；`GET /notifications` 惰性补收与 tick 去重一致。

### 真机覆盖不到的（由单测锁定）
- 过窗（TTL 10 分钟）/取消 pending：`work-round2.test.mjs`（「TTL 过窗：getPendingFollowup → null」「无关话清 pending」）；
- 非法提前量（提前 99 小时早于现在 → 保留 pending 追问）：同上；
- receipts 全 kind（routine/artifact/taboo/memory + 工具分支 + followup reminder + 旧消息/SQLite 回读/非法拒绝）：`work-receipts.test.mjs` 12 例；
- XSS 全分支（visual 5 模板 + docx + 旧 htmlVisual + 预览 CSP）、事件 PATCH/DELETE 他人 404、artifact 下载/列表 owner、并发同 requestKey（1×201+4×200、登记 1 条、entity 版本 1）、500 上限 409 `artifact.limit`、登记失败 503/orphan：`work-security.test.mjs` 16 例；
- 成本闸 429（`chat.daily_token_budget_exceeded` / `chat.rate_limited`，JSON + Retry-After）：`chat-gate-ops.test.mjs` 3 例 + `ops-drill.json.costGate`；
- health work 9 字段口径：`work-health.test.mjs` 3 例；
- 备份/恢复/开号：`scripts/backup-data-20261214.test.mjs` 2 例、`scripts/open-accounts-20261214.test.mjs` 2 例 + `ops-drill.json.backupRestore/accounts`（PASS，详见 `docs/plan/2026-12-14-备份恢复-第二轮.md`、`docs/plan/2026-12-14-内测运维-第二轮.md`）。
- 20+ 句式表（parseWorkTime 38 例 + routeIntent 30 例）：`work-round2.test.mjs`。

## 证据文件
- `evidence.json`：12 例结构化结果（含 `delivery` 时间线：requestedAt/fireAt/firstSeenAt/polls、routineSeenAt、missedCatchUp、restartCheck 指针）；
- `restart-check.json`：重启后通知/健康/隔离核对；
- `ops-drill.json`：成本闸 429、备份→破坏→恢复→校验、开号演练（无密码）；
- 说明：`docs/plan/2026-12-14-工作域缺口-第二轮.md`（审查）、`docs/plan/2026-12-14-备份恢复-第二轮.md`、`docs/plan/2026-12-14-内测运维-第二轮.md`。

## 已知限制 / 未做（详见交付回报）
- 模型 402/余额：本轮真机用 `REAL_MODEL_ENABLED=0`（规则路径不需要模型），`今天天气怎么样/要` 为 mock 文本；真实模型下的自然语言兜底（P1 402 兜底/TCK422/生成质量）未做。
- P1：task_agent 存文档、任务/项目 work 聚合读口、记忆↔工作 links、生成质量/版本、402 兜底、TCK422 未做（见回报）。
- 跨进程并发同一 requestKey 的 entity 版本：进程内已合并（in-flight map，5 并发 entity 版本 1）；跨进程仅登记表文件锁 + 重试（3s），极端并发仍可能重复 entity 版本（记录为剩余风险）。
- `previewUrl` 语义沿用既有（visual 的 previewUrl 带 `?dl=1`；内联预览用裸 hash URL）；Muse 若用 previewUrl 内联展示需注意。
