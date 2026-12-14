# 第六轮 P0-2 · 新账号冷启动 + 多账号隔离 smoke · 运行手册

脚本：`scripts/evidence-r6-new-account-smoke-20261215.mjs`（纯 Node ESM，无新依赖；只用 `R6_OUT` 写证据，不改仓库/生产数据）
本手册配套证据：同目录 `r6-new-account-smoke.json`（如未跑/失败会带 `fatal` 或 `summary.fail>0`，见文末判读）。

## 1. 目标与边界

- 在**副本实例**（默认 `http://127.0.0.1:3821`，真实模型、三开关 + `TOMORROW_CHAT_TASK_RULE=1`）上，用**两个全新随机账号 A/B** 真跑：
  空态 → 冷启动 → 首条陈述/记住 → 规则待办 + 模型工具链待办 → 事件/提醒/例程/到点通知 → 任务面板材料（含 anchors）→ 聊天文档登记（R3）→ pending/judgments/relations → A↔B 与 B↔A 越权矩阵 → 列表/计数分离 → 对象完整性。
- **不写生产** `C:\todaycap\view-data` / `view-authn`；**不用 beta05**；不碰演示链；不登录生产；不删除/清空任何库。
- A/B 账号只建在**副本 authn DB**（`R6_AUTHN_DB`），随机用户名 `r6a-<runId>` / `r6b-<runId>`、随机密码仅存进程内存，不写证据（JSON 里只有 username/ownerId，`password: "<redacted>"`）。

### 安全护栏（脚本自带）

- `R6_BASE` 必须是回环地址（除非 `R6_ALLOW_NON_LOOPBACK=1`）；端口 3803/3804/3805 一律拒绝（除非 `R6_ALLOW_PROD=1`，正常绝不要设）。
- `R6_AUTHN_DB` 必须是 `*authn*.sqlite` 副本，且不得位于 `C:\todaycap` 或仓库 `data/.data`。
- 只读副本基线统计用 `node:sqlite` `readOnly:true` 打开 `R6_REPLICA_DATA_DIR` 下 `app.sqlite/tomorrow.sqlite/work-artifacts.json`；不做任何写入。
- 证据 JSON 不保存密码、cookie、`tomorrow_session` token；spoof 用例只用其做“伪造仍无效”的输入（不回显值）。

## 2. 前置：副本数据 + 副本实例（由 lead/运维执行）

> 3821 是 lead 管理的共享副本实例：**不要重启/构建 3821**；跑 smoke 时请避开 lead 的构建/R2 真机窗口（构建中的 `.next` 会让 dev 实例短暂 404/401）。

1) 复制（示例；以实际最新拷贝为准）：
```powershell
# 生产只读复制到新副本目录（不写回生产）
robocopy C:\todaycap\view-data D:\r3tmp\run6\final-smoke-data /E
Copy-Item C:\todaycap\view-authn\authn.sqlite D:\r3tmp\run6\final-authn.sqlite
```
2) 启动副本（见 `D:\r3tmp\start6.ps1`，端口 3821；lead 提供）。关键 env：
```text
PORT=3821  BIND_HOST=127.0.0.1
STORE_DATA_DIR=D:\r3tmp\run6\final-smoke-data
TOMORROW_SQLITE_PATH=D:\r3tmp\run6\final-smoke-data\tomorrow.sqlite
TOMORROW_AUTHN_DB=D:\r3tmp\run6\final-authn.sqlite
TOMORROW_AUTHN_ENABLED=1  TOMORROW_AUTHN_ORIGIN=http://127.0.0.1:3821
TOMORROW_AUTHN_SESSION_CHECK_BASE=http://127.0.0.1:3821
TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK=1
REAL_MODEL_ENABLED=1  TOMORROW_CHAT_TOOL_LOOP=1  TOMORROW_CHAT_TASK_RULE=1
TOMORROW_MEMORY_AUTO_COMMIT=1  TOMORROW_SIDE_MEMORY=1  TOMORROW_EXTRACT_AUTO_APPLY=1
TOMORROW_EXTRACT_MODEL=1  TOMORROW_RELATION_EXTRACT=1
TOMORROW_MEMORY_CONCEPT=1  TOMORROW_MEMORY_CATALOG=1  TOMORROW_MEMORY_STRUCTURE=1  TOMORROW_MEMORY_CONFLICT=1
SCHEDULER_ENABLED=1  TOMORROW_CHAT_DAILY_TOKEN_BUDGET=0  TOMORROW_CHAT_RATE_MAX=0
```
> 注：`TOMORROW_SIDE_MEMORY` 目前只在 `start-3803.ps1` 里显式设置；`inject-switches.ps1` 没有它（见 `r1-env-checklist.md`）。本次 smoke 主链路用 `conversationId=main`，侧聊 side 事实不在硬断言内。
3) `GET http://127.0.0.1:3821/api/health` → 200 `status:ok`；副本 `final-authn.sqlite` 内含 beta05/旧账号、`final-smoke-data` 非空（脚本记录 `replicaBaseline` 作为“非空库里的空账号”证据）。

## 3. 账号来源（侦察结论）

- **没有公开注册接口**。`app/api/tomorrow/authn/**` 只有 `login/logout/password/session`；`POST /api/tomorrow/authn/login` 只登录。
- 建号有两条既有路径：
  1. **离线 provision（脚本采用；推荐用于副本）**：`server/tomorrow/authn/index.js` 的 `provisionAccount({username,password},{env})`（`provisionAccount` 内部 `withAuthDatabase(..., {create:true})`，会建 schema）；CLI 入口 `server/tomorrow/authn/provision.mjs <username>`（密码走 stdin，`TOMORROW_AUTHN_DB` 指向副本）。生产**不要**直接对 `view-authn` 跑。
  2. 管理 API：`POST /api/admin/users`（`server/tomorrow/application/admin.js:createUser`，需 admin 会话，且需同源 header；`scripts/open-accounts-20261214.mjs` 是批量开号脚本）。副本无 admin 时不如离线 provision 直接。
- 脚本自身在 `R6_AUTHN_DB` 上调用 `provisionAccount` 建全新 A/B；失败 `409 authn.account_exists` 仅在显式复用已有用户名/密码时发生（默认随机名不会）。
- `R6_SKIP_PROVISION=1` + 显式 `R6_A_USER/R6_A_PASS/R6_B_USER/R6_B_PASS`：脚本只登录，不建号（账号须已在服务端实际使用的 authn DB 中）。
- 登录：`POST /api/tomorrow/authn/login`（JSON；`origin`+`x-requested-with: fetch`）→ `Set-Cookie: tomorrow_session=…; HttpOnly; SameSite=Lax`；响应含 `ownerId`。后续请求带 cookie 与 `x-tomorrow-owner=<ownerId>`；`x-tomorrow-owner` 不一致 → 403 `authn.owner_mismatch`（脚本有 spoof 用例）。
- 隔离依据：所有读写按 `session.actor`（authn 模式下 `ownerId`）过滤；`x-p5-session`/`__tmSession`/query 参数在 authn 模式不参与鉴权（脚本逐项验证）。

## 4. 运行

```powershell
cd C:\Users\Administrator\Desktop\Today-H5-Prototype
$env:R6_BASE = 'http://127.0.0.1:3821'
$env:R6_AUTHN_DB = 'D:\r3tmp\run6\final-authn.sqlite'
$env:R6_REPLICA_DATA_DIR = 'D:\r3tmp\run6\final-smoke-data'
$env:R6_EXPECT_R3 = '1'      # 最终含 R3 的 build 必设：聊天 generate_document 未登记即 fail（默认不设时记 pending_r3）
# 可选：
# $env:R6_OUT = 'docs/evidence/memory-closure-r6-20261215/r6-new-account-smoke.json'  # 默认即此
# $env:R6_A_USER / R6_A_PASS / R6_B_USER / R6_B_PASS = 显式复用（配 R6_SKIP_PROVISION=1）
# $env:R6_CHAT_TIMEOUT_MS = '180000'
node scripts/evidence-r6-new-account-smoke-20261215.mjs
```

- 默认耗时约 45–70s（真实模型；不含 3821 被构建干扰）。
- 退出码：`0` = 无 fail 且无 blocking findings；`1` = 有 fail/blocking；`2` = fatal（也写 partial JSON，含 `fatal.phase/message`）。
- 若跑的过程中看到大面积 404/401（连 `tasks/memory/quality/artifacts` 都 404）：几乎一定是共享 3821 正在被构建/重启或 final 副本被重置——等稳定后**重跑**（新随机 A/B 即可；不要复用旧 A/B）。
- `R6_AUTHN_DB` 必须是**正在运行的实例实际使用的那个 authn 副本**；否则建号在别处、登录会 401。

### 可选 env 一览

| env | 默认 | 说明 |
|---|---|---|
| `R6_BASE` | `http://127.0.0.1:3821` | 副本 origin；仅回环；拒绝 3803/3804/3805 |
| `R6_OUT` | `docs/evidence/memory-closure-r6-20261215/r6-new-account-smoke.json` | 证据输出路径（相对 repo 或绝对） |
| `R6_AUTHN_DB` | — | 副本 authn sqlite；给了才离线建 A/B。路径须匹配 `*authn*.sqlite`、不在 `C:\todaycap`/repo data |
| `R6_REPLICA_DATA_DIR` | — | 可选；只读统计副本基线（authnAccounts/hasBeta05/tasksTotal/tomorrowEventsTotal/tmMessages/workArtifacts） |
| `R6_A_USER/R6_A_PASS/R6_B_USER/R6_B_PASS` | 随机 `r6a-<runId>`/`r6b-<runId>` + 随机密码 | 显式指定账号（须与 R6_SKIP_PROVISION 搭配或确保密码正确） |
| `R6_SKIP_PROVISION` | 未设 | `1` = 不调 provisionAccount，直接登录 |
| `R6_EXPECT_R3` | 未设 | `1` = R3 最终 build 口径：聊天 `generate_document` 已执行但未进 work-artifacts → fail（否则 pending） |
| `R6_CHAT_TIMEOUT_MS` | `180000` | 单次 `/api/chat` 超时 |
| `R6_ALLOW_NON_LOOPBACK` / `R6_ALLOW_PROD` | 未设 | 仅显式授权时用；正常不要设 |

## 5. 脚本覆盖的检查（checks id 前缀）

| phase/id | 内容 |
|---|---|
| `setup.*` | `/api/health`；副本非空基线；A/B 两个不同 ownerId 的全新账号（`setup.two_fresh_accounts`） |
| `empty.A` / `empty.B` | 各 19 个读口：`authn/session`、`memory?scope=global`、`memory?type=fact`、`memory/quality`、`memory/summary`、`memory/about-me`、`memory/relations/profile`、`relations`、`tasks`、`events`、`routines`、`notifications`、`extract`、`judgments`、`artifacts`、`projects`、`messages?conversationId=main`、`export`、`capabilities` → 200 + 空/合理，且响应不含对方 markers |
| `cold.greet` / `cold.question` / `cold.request` | 寒暄/问句/查天气请求：200 有回复、无 `memory.updated`、facts 仍 0、tasks 0 |
| `cold.statement_autocommit` | main 会话首条陈述「我平时喜欢喝美式咖啡，不加糖。」→ `memory.updated via:auto` + fact 落库（AUTO_COMMIT） |
| `cold.explicit_remember` | 「记住：我喜欢猫」→ `memory.updated via:explicit` + factId 非空 + `/memory/quality` 正常（total≥2、dupGroups 记录） |
| `cold.rule_task` | 「帮我记一件待办：周五前把报销单交给财务」→ rule/task 真建、`tool.started/task_create via:rule`、无 `loop.round`、无 `chat.claim`、任务在列表、耗时记录（目标带 0.4–0.9s；实测见 JSON，warm 可能更短） |
| `cold.model_task` | 无 marker 唯一标题句「周五前要把合同寄给客户，帮我安排一下」→ `loop.round` + `tool.started task_create`（非 rule）+ 落库（`conversationId=r6-a-model`，title 含「合同」）；失败记 high finding |
| `cold.card_example_pressure` | 任务卡示例「下周二中午和王师傅约看车位」：信息性；模型选 event_create/ask_user 未落 task → `warn` + 非阻断 `medium` finding（不阻断 Gate） |
| `cold.event_reminder` | 「明天8点半提醒我上课」→ `event.created`+`reminder.created`、事件 title=上课、start=次日 08:30（Asia/Shanghai）、`reminders=[0]` |
| `cold.routine` | 「以后每天9点提醒我上课」→ `routine.created`、routines 列表有、schedule daily 09:00 |
| `cold.notifications_due` | POST 一条已到点事件（start=now-120s, reminders=[0]）→ 首次 GET notifications `added≥1` 且含该条；第二次 GET `added=0` 且条数不变（去重） |
| `cold.task_panel_artifact` | POST `/api/tomorrow/artifacts`（weekly，`taskId` + `sources:{taskIds,memoryIds}`）→ 201 + hash；`/artifacts?taskId=`、`tasks/:id/work`（artifacts + memoryRefs）、`work/trace?taskId=`（artifacts + sources）、`memory/:factId/anchors`（`workRefs[].via=artifact.sourceRefs`）、A 本人下载 200 且字节>0 |
| `cold.chat_doc.task_context` | 聊天「给任务「把报销单交给财务」做一份照护清单」→ 真实 `generate_document` → **R3** 登记进 work-artifacts 且 `taskId`=规则任务、`taskWorkHas`/`traceHas`=true、`taskLinkBasis=task_title_match` |
| `cold.chat_doc.independent` | 聊天「把本周工作回顾写成一份 Word 文档，发我下载」→ 真实 `generate_document` → R3 登记为独立 artifact（`taskId=null`） |
| `cold.extract_initial` / `cold.extract_pending_seeded` | GET extract 合理（0 或 hold）；含 `pendingGovernance`（R2：ttlDays=7/maxHeld=50/…）；POST extract「记住：我周三晚上有瑜伽课」产生普通 pending（供 B 的 PATCH 越权与 auto-apply 验证） |
| `cold.judgments` | GET judgments：total>0、counts 各 kind 合法、记录 claim 计数（P1-E；真机 claim 常为 0） |
| `cold.relation` | 手动建关系边「我→王师傅」，`/relations` muse 可见（`/memory/relations/profile` people 可为 0：无 subject=other 事实，属合理空） |
| `iso.B.*` | **B 用 A 的 id/URL**：任务详情/模型任务详情/work/state、taskWork、work/trace(task/artifact/不存在)、artifacts?taskId、artifact 列表、artifact 下载 URL、fact、anchors、memory global/quality/summary、relations、relations/profile、notifications、extract、judgments、messages（main 与 A 会话）、export、trace?operationId=不存在、capabilities；写：PATCH/POST/DELETE task、PATCH task/work、POST artifacts 带 A taskId、PATCH/DELETE A memory、PATCH/DELETE A event、PATCH extract A pending。期望 401/403/404 或 200 空，且响应无 A marker（taskId/title/hash/factId/factText/王师傅/notifId/pendingId/…） |
| `spoof.*` | B cookie + `x-tomorrow-owner=A` → 403；B cookie + `x-p5-session=A` → 200 但只读 B；无 cookie + `x-p5-session=A` / `x-tomorrow-owner=A` / `__tmSession` → 401；B cookie + `x-tm-session`/`__tmSession`/`?__tmSession=` → 只读 B；无 cookie + `__tmSession=B` → 401；B 正常 cookie → 空 |
| `b.*` | B 自建：规则任务「去取干洗的衣服」、fact「我喜欢狗」、artifact「B 的独立周报」（带 taskId+memoryIds）、关系「李阿姨」、到点通知「B 的到点提醒」 |
| `iso.A.*` | 反向：A 用 B 的 id/URL 访问任务/工作/trace/artifact（含下载）/fact/anchors/relations/profile/notifications/judgments/messages/export + 写；期望同上且无 B marker |
| `sep.*` | 列表不混：A 的 tasks/memory/artifacts/relations/notifications/judgments/quality 不含 B；B 的 tasks/memory/artifacts/relations/notifications/judgments/quality 不含 A |
| `integrity.objects` | B 的越权写未改 A 的 task/disposition/fact/artifact/event/pending（pending 可被 auto_memory_sweep 合法落库）；A 的越权写未改 B 的 task/fact |
| `finding` | 阻断级自动标记：隔离/空态/列表分离失败；真实 HTTP 5xx（`status=/→ /HTTP 5xx`）；空账号继承旧数据（副本非空但 A/B 空态失败）。非阻断：卡示例句、模型未调 generate_document 等 |

## 6. 判读证据 JSON

- `summary`: `{pass, fail, pending, warn, findings, blockingFindings}`；`fail=0 && blockingFindings=0` 才可作 Gate 证据；`pending` 在 `R6_EXPECT_R3=1` 时不应存在（否则说明 R3 未登记/工具未触发，按 fail/medium finding 判读）。
- `meta`（base/runId/at/expectR3/safety）、`accounts`（A/B username+ownerId；`password:"<redacted>"`；`source` 记录离线建号方式与 authnDb 副本路径）、`replicaBaseline`（副本 authn 账号数/是否含 beta05/旧 tasks/events/…，证明“副本非空”）、`accountLogins`（仅 ownerId/username）。
- `emptyState.A/B[]`（19 读口逐项 status/ok/summary/leaks）、`coldStart`（各步骤原文/耗时/事件名/关键对象 ID/请求与结果）、`isolation`（`aObjects`/`bObjects` 标记对象；`matrix[]`/`reverse[]`/`spoof[]`/`listSeparation[]` 逐项 method/path/status/ok/leaks/bytes；`integrity.checks[]`）、`findings[]`（severity/blocking/title/detail）、`checks[]`（全部断言）。
- **本次最终运行（2026-12-15，3821 生产 build，R6_EXPECT_R3=1，runId=`20261214185124-2ae0`）**：`summary {pass:106, fail:0, pending:0, warn:0, findings:1, blockingFindings:0}`，exit=0；A=`r6a-20261214185124-2ae0`/`own-3d8d710e-ccfb-4dc2-bd00-6519457c1a0c`，B=`r6b-20261214185124-2ae0`/`own-8eb33b3e-29e4-40f2-91aa-5bc7322b7a8f`；副本基线 authnAccounts=45、hasBeta05=true、tasks=134（非空库里的空账号）。
  - `empty.A/B`：各 19 读口 failed=0；
  - `cold.greet/question/request`：facts 保持 0、无 `memory.updated`；`cold.statement_autocommit` → `memory.updated via:auto`、fact「用户平时喜欢喝美式咖啡，不加糖。」；`cold.explicit_remember` → `via:explicit`、`factId=fact-00fc0bae-65ae-4c9e-82ca-8a01d7e0d13c`、quality.total=2/dupGroups=0；
  - `cold.rule_task`：290ms、noLoop=true、`taskId=task-mxnmpz26-9uxj`、无 chat.claim；`cold.model_task`：「周五前要把合同寄给客户，帮我安排一下」→ loop 1 次、`tool=task_create`、`taskId=task-mxnmq0tz-m05w`、tasksTotal=2；
  - 事件：`start=2026-12-16T00:30:00Z`（CST 08:30）/`reminders=[0]`/`eventId=cal-68788803-ab38-4c75-9eec-573c3e95d031`；例程 `daily 09:00`；到点通知 `added 1→0`、`notifId=ntf-19gf34s`；
  - `cold.task_panel_artifact`：hash `v2_hy0t3au79…`，taskWork.artifacts=1、taskWork.memoryRefs=1（fact-00fc0bae…）、trace.artifacts=1、sourcesHasHash=true、anchors.workRefs=1（via=artifact.sourceRefs）、下载 200/2596B；
  - **R3 聊天文档**：`task_context`（「给任务「把报销单交给财务」做一份照护清单」）→ registered=true、`hash=0N8oJbr5-xE1…`、taskId=`task-mxnmpz26-9uxj`（taskLinkBasis=`task_title_match`）、taskWorkHas=true、traceHas=true；`independent`（「把本周工作回顾写成一份 Word 文档，发我下载」）→ registered=true、`hash=qR078awrvJBp…`、taskId=null；
  - `extract`：`pendingGovernance={ttlDays:7,maxHeld:50,heldCount:0,expiredNonStatement:0,droppedNonStatement:0}`；pending 种子 `ex-33c26dfc…`（普通 pending，「用户每周三晚上有瑜伽课」）；`judgments`：total=30（memory 9/task 5/event 3/artifact 5/claim 0/route 8）；`relations`：王师傅边可见（profile people=0 合理）；
  - **隔离矩阵 77 行全部 ok**（B→A 空/拒绝 + A→B + spoof + 列表分离），状态只出现 200/401/403/404/405，全部 `leaks=[]`；`integrity.objects`：A_task/A_fact/A_artifact/A_event/A_pending（未被 B PATCH 删除，后由 auto_memory_sweep 合法落库）/B_task/B_fact 均 ok；
  - 唯一 finding：`card_pressure_sentence_not_task`（medium，非阻断）——示例句「下周二中午和王师傅约看车位」模型选 `event_create`（2 次）；已由 `cold.model_task` 唯一标题句验证 `task_create` 路径。
- 早期基线（`deploy-demo` 旧 build / 非最终）：`cold.rule_task` ms 229–440、`cold.model_task` 用同标题句会与规则任务撞幂等（模型回“已在任务页”），因此最终脚本改用唯一标题「周五前要把合同寄给客户，帮我安排一下」；旧基线 `extract` 无 `pendingGovernance`（R2 前）属预期。
- 清理：脚本不删副本；测试后丢弃 `final-smoke-data`/`final-authn.sqlite`（或保留供复核）。A/B 账号是随机新号，不覆盖旧账号；生产数据未触碰。

## 7. 已知非阻断风险（本次实测）

1. 任务卡示例压力句「下周二中午和王师傅约看车位」：无 marker 时 3821 真机模型选择 `event_create`（建日程）而非 `task_create`（最终 run 2 次 event_create）；已用唯一标题句「周五前要把合同寄给客户，帮我安排一下」验证模型 `task_create` 路径（`cold.model_task` pass）。该示例句仅作为 `warn` + `medium` finding 记录，建议 lead/产品明确“日程还是任务”的预期。
2. `/api/tomorrow/memory/relations/profile` 仅由 `subject=other` 事实聚合；只手工建关系边时 `people=0`（`/relations` 能看到边）。空/合理，非阻断。
3. 新账号首个硬断言依赖真实模型（模型可能反问/换工具）：`cold.model_task` 若因模型波动失败会记 high finding；重跑或换句。`cold.chat_doc.*` 若未触发 `generate_document` 记 pending+medium（不计 fail）；最终 `R6_EXPECT_R3=1` 时“工具已执行但未登记”才 fail。
4. 时间：`cold.rule_task` 目标带 0.4–0.9s，warm 实测可 0.27–0.32s（更快，通过）；脚本判 `ms≤3000 && 无 loop && 真落库`，并在 `withinTargetBand_400_900` 记录是否落入原目标带。
5. 端口 3821 为共享 dev 实例：lead 构建/R2 真机期间可能短暂 404/401；请避开窗口重跑（非产品问题）。
