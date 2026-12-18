# 四角色写权限矩阵（ROLE-PERMISSIONS）

> **Phase2C-3（task-91 实现 / task-92 文档；现行）**：完整快照覆盖 = 成功 + 无有效 query（缺失/空串/纯空白）+ 生效 `limit===50`；局部 query / 小 limit 成功仍执行计 reads 但不覆盖；`limit:50` 且 `hasMore:true` 仍覆盖（不猜缺失）。两域完整覆盖齐才 final；只读一域/仅局部读→`TURN_REQUIRED_READ_MISSING`；对象 `toolChoice` 按完整覆盖/局部尝试每轮重算；旧 Phase2C-2 口径标历史。**HEAD `e2a2b294`；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）；counts 100/100（state8+taskState13+engine50+probe29）、manifest 5300/623、loop evidenceLine 310、additions5/417、layer417**；详见 [`PHASE2A-READONLY-TURN-ENGINE.md`](./PHASE2A-READONLY-TURN-ENGINE.md) §15；不写成已提交 / 已通过 / 已上线。

> Phase 0 · task-25 / task-34 修订版（回应 review-docs 最终 B1、B2 及第一条补充）。
> 代码读取基线：`593d7ad6`；2026-12-17 Phase 1 改动（如 `058_operation_ledger`、`059_schedule_event_version`、`eventStore`/`eventContract` 的 version/CAS）已随 `bddeb2b9` 合入（task-34 时点为在途补记），不是本矩阵（四角色）的现状来源，已在 README / PHASE0-ACCEPTANCE 另做基线补记。
> **Phase 1.5A / 1.5B（task-60 最终更新）边界**：Phase 1.5A 已随 `230c735d` 合入（待复审 / E2E）；Phase 1.5B 第一批（批量稳定项目身份 + Skills `writeTaskStep` 单一入口含 this 绑定）已随 `f4361e24` 合入；CAS 全入口 / B1 回执卡提醒合并 / B2 单次 CAS 原子写 + `event.reminder_limit` / `created` 证据消费 / 经典包 chat `classic-chat-dbd929dc.js` 已随 `029924b7` 合入；时区持久化 061 + 最终时区规则已随 `4aebab83` 合入；Phase2A 已随 `f9ca8e68` 合入；Phase2B-1 已随 `1e0c6985` 合入；Phase2B-2 已随 `6c91f398` 合入（HEAD `e2a2b294`，均待复审 / 验证）；**Phase2C-1 已随 `0e80a2a2` 合入、task-81 已随 `0ed08911` 合入（均待复审 / 验证）；Phase2C-2 已随 `3d5a9420` 合入（待复审 / 验证）；task-85 已随 `994e8e04` 合入（待复审 / 验证）；task-87 已随 `04ea56de` 合入；当前工作树仅 docs task-93（Phase2C-3 真实模型验收补充记录）未提交、待复审；Phase2C-3 已随 `e2a2b294` 合入（待复审 / 验证）（不代表已接入真实聊天 / 已上线）：本地 mock HTTP E2E 回归（历史 task-85 probe 26→28 / manifest 5293→5295 / 总 93→95；当前 Phase2C-3 engine 50 / probe 29 / manifest 5295→5300 +5 / 总 100/100）= 两域强制先读回归（`scheduleRead && taskRead`；缺任务→对象 `toolChoice` `get_task_state`；缺日程→对象 `get_calendar_state`；两域都缺→`required`；两域齐→`auto`；只读一域 / 重复同一域 / 忽略强制补读直接 final→`TURN_REQUIRED_READ_MISSING`，固定文案“模型未先读取当前日程和任务状态，已拒绝直接作答。”；6 失败码不变；最终回答原样返回无内容检测；engine 50 / probe 29 / state 8 / taskState 13 = 100/100；manifest 5300 / files 623 / patterns 629；loop evidence 310）；task-81 加固历史 = `taskState.js` id 仅非空 string 原值保留、不 trim / 不改写；对象 / 数组 / 数字 / 布尔 / 空串 / 纯空白 / null → null，不透传复合对象秘密；其余字段仅安全标量；`readTurnTaskState` 经 `application/tasks.listTasks` 新鲜读当前 actor 全部任务含 done/cancelled、最新在前、10 键白名单、无缓存 / 已初始化零写；`tools.js` 两个只读工具 `get_calendar_state` / `get_task_state`（同 schema、任务 10 键白名单、任务读失败固定文案、写 / 未知工具 0 读取）；`loop.js` 两 reader 必填、首轮 required 两域各成功读取至少一次（scheduleRead && taskRead；只读一域 final 被拒）、两 reader 均传 execute、prompt / 错误文案两工具两域、6 失败码不变、最终回答不做内容检测；shadow / probe 适配 `readTaskState`（门禁 / 双诊断窗口 / provider 失败 stderr 空·exit0 / report 形状不变；probe 24→25）；**仍只读日程 + 任务两域、无写工具 / 无任务写操作；不接生产聊天 / 路由 / UI / reply、不自动启动、不调真实 LLM（除显式 CLI 配置）、不读写生产 DB、不返回用户路径；无 claimGuard**；additions 5 文件 / size 417（taskState 进层图 L4）；CLI 脚本不进层图；详见 PHASE2A 文档 §10；当前 manifest 5300 / files 623 / patterns 629 / 定向 100/100 / turn-state 8 + turn-task-state 13 + turn-engine 50 + shadow-probe 29；additions 5 文件 / size 417；layer-review 417 entries；evidence state31/tools281/loop310/taskState69/shadow34；task-81 加固未提交、待复审；Phase2C-1 已随 `0e80a2a2` 合入（待复审 / 验证））****；**Phase 1.5B 实现项已清空（时区持久化已实现并合入，待复审 / E2E）**；后续仅：旧 evidence 脚本不带 version 会 400（eval runner 已在 `029924b7` 修复）、nightly-actions 计数口径、`ownerTasks.js` 注释旧（非阻断）、`requestHash` 边角 / batch `timeZone` identity 敏感（已知边界）。Skills 单一入口 / `createTask` 证据链 / CAS 写入口 / 时区持久化属任务写执行路径，不改变本矩阵四角色边界。详见 [`PHASE1.5-EXECUTION-RELIABILITY.md`](./PHASE1.5-EXECUTION-RELIABILITY.md) §1.4 / §1.5。
> **性质**：本文件写的是 **Lead 2026-12-17 已拍板的目标权限边界**，并逐角色列出**当前实现事实**与 gap。**目标规则 ≠ 已强制执行**；凡「当前实现事实」都以 `file:line` 为准，不把整改项写成现状。

## 0. 角色来源、两类矩阵与「对外」口径

### 0.1 四角色来源

`server/tomorrow/judge/roleModel.js` 的 `ROLES`（`roleModel.js:16-38`）：

| 角色 id | 名称 | stage / mode | 任务（tasks） | 证据 |
|---|---|---|---|---|
| `chat` | 主控 | `live`；`reply`/`content` 常态；`proactive`、`judge` 为 `observing` | 对话回复 / 主动开口 / 卡片与洞察 / 语义判断（影子） | `roleModel.js:17-26` |
| `memory_steward` | 记忆管家 | `live` | 候选抽取 `extract` / 维护 `maintain` / 画像 `profile` / 夜间 `nightly` | `roleModel.js:27-34` |
| `task_agent` | 任务执行者 | `live` | 执行 `run` | `roleModel.js:36` |
| `verifier` | 检查员 | `observing`，`mode: 'log'` | 抽查 `check` | `roleModel.js:37` |

角色登记注释（`roleModel.js:1-10`）：`chat` 主控 = 对用户唯一的决策者；`memory_steward` = 抽取 / 维护 / 画像 / 夜间；`task_agent` = 只由主控派；`verifier` = 只记录；`stage`：`live` 常态可用、`observing` 只记录不动作、`planned` 不得调用。

配套登记 / 校验（**是登记 + 静态断言，不是运行期强制**）：

- `server/tomorrow/kernel/jobs.js`：每个后台 / 定时 / 按需作业登记 `role / task / lane / flag / writes / entry`；文件头「写权限（writes：只能写这些范围；只有主控能对用户说话 / 改任务日历）」（`kernel/jobs.js:1-7`）；写范围枚举 `WRITE_SCOPES`（`:17-28`）。
- `server/tomorrow/archtest/kernel.test.mjs:93-103`：静态断言 role/task 在 `ROLES`、`writes` 在 `WRITE_SCOPES`、只有 `role === 'chat'` 的作业可含 `push`（`:100`）。
- **本次检索未见运行期按 `spec.writes` 拦截**：`kernel/scheduler.js:1-9,41-44,82-86` 只做开关 / 预算 / 车道 / 超时；没有其他运行期消费者读 `spec.writes`。→ 登记值不等于强制权限。
- 旧设计文档 `docs/plan/AGENT-ROLES-V1-20261208.md:72-91,143-148,182-186` 是上述分工的设计来源（执行者之间不直接对话、对用户写入单线程只有主控、task_agent 不直接对用户说话、检查员只记录）。

### 0.2 另一张矩阵：`memory/writePermission.js` 的 `MEMORY_WRITERS`（不是四角色矩阵）

`server/tomorrow/memory/writePermission.js` 是**记忆存储层的写入方权限矩阵**，与四角色是两回事，不能混用：

- 写入方枚举 `MEMORY_WRITERS = ['chat', 'steward', 'nightly', 'import']`（`writePermission.js:16`），对应记忆写入方，**不是** `ROLES` 的 `chat / memory_steward / task_agent / verifier`。
- `WRITE_MATRIX` 按「意图 / 作用域 / 主体 / 置信 / 类型 / 来源性质」约束每个写入方（`writePermission.js:45-84`）：如 `chat` 仅 `user_statement`、`create/update`；`steward` 可 `create/update/label`、`user_statement/agent_accomplishment`；`nightly` 仅 `derive` + `nightly_inference`；`import` 仅 `create` + `user_statement/file_import`（`:46-83`）。
- **writer 缺省放行**：`checkMemoryWrite` 的 writer 为 `undefined/null/''` 时直接 `{ok:true, writer:null}`（`writePermission.js:133-138`）；`checkLabelWrite` 同样（`:162-164`）。`memory.js:795-825` 的 `save` 只在 `b.writer` 存在时才走表；`saveAs(writer, …)` 才强制传 writer（`memory.js:779-794`）。→ 未声明 writer 的旧调用 / 直接 `save` 仍放行，不能把「有矩阵」当「全路径强制」。
- 该矩阵只约束「声明了写入方的记忆写入」，不限制任务 / 日程 / 推送等其它域；四角色权限矩阵（本文）约束的是「哪个角色可写哪个域 / 能否对外」。

### 0.3 「对外」的精确口径

- **在 LLM 角色层，只有 `chat` 主控对用户回复 / 主动开口 / 做对外决策**（`roleModel.js:3,17-26`；`jobs.js:6,40`；`kernel.test.mjs:100` 只放行 chat 作业写 `push`）。
- **系统本身仍会发通知 / 回执 / 系统消息**，这些不是 LLM 角色发言：
  - 到点站内通知 / Web Push：`workDelivery` / `pushDueReminders` 规则 tick（`application/workDelivery.js:21-49,124-166`；`loopScheduler.cjs:206-225`），`proactive.push` 作业登记 role=chat、`model:false`（`jobs.js:40`），实际由系统规则驱动；
  - 规则模式 / 回执 / 错误文案：`application/chat.js`、`chat/reply.js` 的确定性分支（如 `reply.js:1745-1801,1803-1844`）；
  - `task_agent` 的**结果与提问**由系统 `application/agentTasks.js` 的 `deliver()` / `ask()` 写回派活会话（`agentTasks.js:2-6,43-62,78-94`），不是执行者 LLM 对外发言；
  - 检查员日志、执行账本、通知记录等系统记录。
- 所以本文件里的「能否对外」列 = **该 LLM 角色能否作为发言者直接对用户输出 / 主动开口**，不是「系统不能发通知」。

---

## 1. 四角色写权限总表（B1 要求列：角色 / 任务 / 可写域 / 能否对外 / 禁止项 / 现状是否强制 / gap）

| 角色（ROLES） | tasks | 可写域（Lead 已定目标） | 登记 writes（`jobs.js`） | 能否对外（LLM 角色层） | 禁止项（目标） | 现状是否强制 | gap（当前实现事实） |
|---|---|---|---|---|---|---|---|
| `chat` 主控 | reply / proactive(observing) / content / judge(observing) | **无直接业务写**；经执行层请求动作；主控专属作业 `push / cards / reports / none` | `proactive.push→push`；`proactive.shadow→none`；`content.brief/cards/tck→cards`；`content.insight→none`；`content.review→reports`（`jobs.js:40-50`） | **是（LLM 层唯一）**；系统另发通知 / 回执 / 模板消息（§0.3） | 绕过执行层直接写业务；代其它角色；自扩权限 / 委托；未核实成功；跨账号；偷偷回退旧链；把 `memory:cand` 说成已记住 | **否**：无运行期 writes 拦截；存在直接写旁路（§5） | `rememberExplicit`、`admitMemory`/`storeCompletedTurnMemory`、侧聊 `saveAs`、`runWorkAction`→`perform*`、`autoCommit` 直写均绕过统一执行层；`writes` 仅登记 |
| `memory_steward` 记忆管家 | extract / maintain / profile / nightly | 仅记忆域、且仅授权范围：候选 `candidates`；授权后的 `memory / episodes / relations` 维护；**不得自动转正未授权候选** | `memory.extract→candidates`；`memory.maintain→memory, episodes, relations`；`memory.reconcile→memory`；`memory.gloss→episodes`；`memory.profile/diary→memory`；`memory.file→memory, candidates`；`memory.nightly→memory, relations`（`jobs.js:32-39`） | **否**（无用户回复 / 推送路径） | 对外回复 / 主动开口 / 推送；写任务 / 日程 / 提醒 / 例程 / 产物 / 后台任务 / 外部消息；自动把未授权候选升级为生效；用户删除 / 否定后复活；跨账号；改权限 | **否（仅部分）**：`writes` 仅登记；`writePermission.js` 仅对声明 writer 生效、缺省放行；**`auto_memory_sweep` 在 `TOMORROW_EXTRACT_AUTO_APPLY==='1'` 时会把 pending 候选 → facts（§4.1）** | `loopScheduler.cjs:310-309` + `extractAutoApply.js:53-112`；历史 2026-12-15 快照该键 = 1；`.env.example:35` 默认 0；`runtime-switches` 无此键；当前生产待核。另 `TOMORROW_MEMORY_AUTO_COMMIT=1`（`runtime-switches.json:35`）使 chat/admission 直写抽取结果（§4.2） |
| `task_agent` 任务执行者 | run | 仅 `agent_tasks` 域（过程 / 结果 / 检查点）+ 本次临时工作区；**无用户业务写** | `task.run→agent_tasks`（`jobs.js:51`） | **否**；结果 / 提问由系统 `agentTasks.js` 的 `deliver()`/`ask()` 写回派活会话（`agentTasks.js:43-62,78-94`） | 自行对外发言；创建日程 / 改提醒 / 删任务 / 建长期记忆 / 发外部消息；调写工具；超 brief / 步数 / 工具 / 时间 / 预算；跨账号；自动重跑 | **部分**：`EXECUTOR_TOOLS` 实际只有只读工具 + `ask_user` + `finish`（无写工具）；步数 / 工具 / 时间 / 并发 / 预算有代码兜底；但 `writes` 仍只登记、无运行期拦截 | 若未来加工具 / 改 `EXECUTOR_TOOLS` 必须同步角色/权限审计；结果与提问的消息写入在 `application/agentTasks.js`（系统），不是 executor；`ask_user` 在工具清单（`agentTasks/tools.js:22-27`），提问也由系统 `ask()` 写回（`agentTasks.js:91-94`） |
| `verifier` 检查员 | check | 业务写 **无**；仅审计日志 `verifier-log.json`（每人 200 条） | `verify.check→none`（`jobs.js:52`；业务写无，日志落盘另由 `appendVerifierLog` 负责） | **否** | 对外回复；执行工具；修改业务 / 任务结果 / 报告；当前置拦截 / 阻断 / 打回；写生效记忆 / 候选；触发重试 / 补偿 / 删除；把抽查说成已核实 | **部分（按设计只记录）**：只覆盖 `TOMORROW_VERIFIER=1` 时成功的**后台任务报告**（`agentTasks.js:135-141`），只写日志（`readModels/verifier.js:1-2,33-44`）；不是所有回复、不是前置门；不执行工具 | 覆盖率有限（仅后台任务报告）；`writes: none` 是登记；无运行期拦截（但代码路径确实只调模型 + 写日志 + 异步不阻断，`agentTasks.js:135-141`） |

> `ops.routines`（`jobs.js:53`）`role: null`、`model: false`，是规则驱动，不归任何 LLM 角色；不纳入四角色权限。`kernel.test.mjs:95-96` 要求 `role === null` 时 `model === false`。

### 1.1 角色 × 任务 × 登记 writes（来自 `kernel/jobs.js` 全量）

| 作业 kind | 角色 / task | 登记 writes | 入口 | 行 |
|---|---|---|---|---|
| `memory.extract` | `memory_steward` / extract | `candidates` | `chat/admission.js` | `jobs.js:32` |
| `memory.maintain` | `memory_steward` / maintain | `memory`、`episodes`、`relations` | `chat/admission.js` | `:33` |
| `memory.reconcile` | `memory_steward` / maintain | `memory` | `chat/admission.js`、`application/memorySummary.js` | `:34` |
| `memory.gloss` | `memory_steward` / maintain | `episodes` | `chat/admission.js` | `:35` |
| `memory.profile` | `memory_steward` / profile | `memory` | `memory/summaryService.js` | `:36` |
| `memory.diary` | `memory_steward` / profile | `memory` | `memory/diaryService.js` | `:37` |
| `memory.file` | `memory_steward` / extract | `memory`、`candidates` | `application/memoryFiles.js` | `:38` |
| `memory.nightly` | `memory_steward` / nightly | `memory`、`relations` | `app/api/tomorrow/nightly/run/route.js` | `:39` |
| `proactive.push` | `chat` / proactive | `push` | `app/api/tomorrow/push/tick/route.js` | `:40` |
| `proactive.shadow` | `chat` / proactive | `none` | `application/proactiveShadow.js` | `:41` |
| `content.brief` | `chat` / content | `cards` | `application/briefJobs.js` | `:42` |
| `content.cards` | `chat` / content | `cards` | `application/tckPregen.js`、`server/tck/pregenerate.mjs` | `:43` |
| `content.tck` | `chat` / content | `cards` | `app/api/tomorrow/tck/generate/route.js` | `:44` |
| `content.insight` | `chat` / content | `none` | 洞察路由 + `application/layoutProfile.js` | `:45-47` |
| `content.review` | `chat` / content | `reports` | `review/reportService.js` | `:50` |
| `task.run` | `task_agent` / run | `agent_tasks` | `application/agentTasks.js` | `:51` |
| `verify.check` | `verifier` / check | `none` | `application/agentTasks.js` | `:52` |
| `ops.routines` | `null`（非角色、不调模型） | `tasks` | `routines/driver.js` | `:53` |

`WRITE_SCOPES` 定义见 `kernel/jobs.js:17-28`。`proactive.push` 是唯一登记 `push` 的作业（`kernel.test.mjs:100`），但 `model:false`，实际由规则 tick 驱动（§0.3）。

---

## 2. 逐角色权限表（已拍板目标 + 当前实现事实）

### 2.1 `chat` 主控（`roleModel.js:17-26`）

| 维度 | 已拍板口径（目标） | 当前实现事实 / 证据 |
|---|---|---|
| **可做** | ① LLM 角色层唯一对外回复 / 决策者：理解、回复、提问 / 澄清、决定是否行动 / 记忆 / 建议 / 产出；② **通过 registry / 工具层请求执行**；③ 读所需上下文与权威状态；④ 主控名下作业 `proactive.push` / `content.*`（`jobs.js:40-50`）；⑤ 向 `task_agent` 派活 / 停止 / 追加要求 | `roleModel.js:3,17-26`；主回复链路 `chat/reply.js`、`application/chat.js`、`app/api/chat/route.js:509`；`jobs.js:40-50`；`lib/tools.js` 主控工具 |
| **不可做** | ① **不得绕过执行层直接写业务**；② 不得代 `memory_steward` / `task_agent` / `verifier`；③ 不得自定权限 / 扩大委托 / 把专家建议当用户回复；④ 不得说未核实成功，不得编造失败 / 送达；⑤ 不得跨账号 / 跨租户；⑥ 不得在 `gated-v1` 会话偷偷回退旧链执行 | **当前存在直接写旁路**（未整改，见 §5）：`application/chat.js:314-318` 直接 `rememberExplicit`；`:412` → `admitMemory` → `storeCompletedTurnMemory`；`chat/admission.js:367-388` 侧聊直接 `saveAs`；`chat/reply.js:1745-1801` → `runWorkAction`；`app/api/chat/route.js:451-480` 直接 `perform*`；`chat/admission.js:422-437` autoCommit 直写 |
| **写入范围** | 目标：无直接业务写；一切业务写只能作为执行层 operation，经 `VALIDATED → AUTHORIZED（需要时确认）→ EXECUTING → VERIFIED → RECEIPTED`；主控只写会话消息 + 主控作业 `push / cards / reports / none` | `kernel/jobs.js:40-50`；**当前** `application/chat.js`、`chat/admission.js`、`workActions` 仍直接写业务（见 §5） |
| **授权来源** | `session.actor`（不是模型参数）+ 用户请求 / 确认 + ResponsePlan / 权限策略 + 能力 / 工具开关 + 作业登记 role=chat + 主控对 task_agent 的委托 brief | `app/api/chat/route.js:452-480,509`；`chat/reply.js:950-982,1105-1106,1235-1236`；`runtime/registry.js:90-134`；`agentTasks.js:2-6,166-172` |
| **失败时** | 唯一对外说明失败 / UNKNOWN / 部分结果的人；按 VERIFIED 回执；不编造成功 / 失败；`memory:cand` 不说记住了；投递未知不说已送达；失败 / UNKNOWN 不换键自动重试、不偷偷换旧链 | `chat/receiptStatus.js:56-111`；`chat/reply.js:2383-2337`；EXECUTION-CONTRACT §3.3、§9 |

### 2.2 `memory_steward` 记忆管家（`roleModel.js:27-34`）

| 维度 | 已拍板口径（目标） | 当前实现事实 / 证据 |
|---|---|---|
| **可做** | ① 记忆**候选抽取**（`extract`）；② 记忆**维护**（过时 / 检索注 / 敏感度 / 槽位复核 / 对账 / 画像 / 日记 / 夜间 / 文件抽取）；③ **授权后的维护**：只对已生效 / 已授权事实做整理、失效、合并、画像重写；④ 产出结构化候选 / 维护结果交回主控 / 内核 | `roleModel.js:3-4,27-34`；`jobs.js:32-39`；调用入口 `chat/admission.js:97,156,193,215,423`、`memory/summaryService.js:48`、`memory/diaryService.js:80`、`application/memoryFiles.js` |
| **不可做** | ① **不得对外回复 / 主动开口 / 推送 / 写用户可见消息**；② 不得写任务 / 日程 / 提醒 / 例程 / 产物 / 后台任务 / 外部消息；③ **不得自动把未经授权的候选升级为生效事实**（候选 → 生效只能经用户确认 / 明确「记住」/ 明确授权规则）；④ **用户删除 / 明确否定后，历史消息不得自动复活**；⑤ 不得改权限 / 绕执行层；⑥ 不得跨账号 | **目标规则（Lead 拍板），当前未强制**：`auto_memory_sweep` 在 `TOMORROW_EXTRACT_AUTO_APPLY==='1'` 时会把部分 pending 候选直接落 facts（`loopScheduler.cjs:310-309`；`extractAutoApply.js:53-112`），另有 `TOMORROW_MEMORY_AUTO_COMMIT=1` 的 chat/admission 直写（§4.2）；`writePermission.js` 仅对声明 writer 生效、缺省放行。详见 §4.1、§5 |
| **写入范围** | 目标：仅记忆域、仅授权范围：`candidates` + 授权后的 `memory / episodes / relations`；不含 `push / tasks / cards / agent_tasks / reports` | 登记 `jobs.js:32-39`：`memory.extract→candidates`；`memory.maintain→memory,episodes,relations`；`memory.reconcile→memory`；`memory.gloss→episodes`；`memory.profile/diary→memory`；`memory.file→memory,candidates`；`memory.nightly→memory,relations`。**`memory.file`/`memory.nightly` 等直写 `memory` 是否一律属于「授权后维护」待 Phase 1 核** |
| **授权来源** | 主控 / 主对话入口派发 `memory.*` 作业 + 开关；用户明确「记住」/ 确认候选；已生效已授权事实；`actor`；`autoCommit` 仅现有直写开关，不是自行转正候选的授权；`EXTRACT_AUTO_APPLY` 是现有自动落库开关（见 §4.1），**若拍板为零自动升级，该开关路径必须整改** | `chat/admission.js:350-437`；`memory/autoCommit.js:1-3,14-16,78-97,181-193`；`chat/admission.js:357-363`；`extractStore.js:88-140` |
| **失败时** | 抽取 / 维护失败、超时、解析失败 → 不写 / 不升级 / 不转正；不阻断主回复；不得把失败包装成已记住；失败留日志 / 计数；不得「失败后回退旧候选」复活 | 现有：抽取失败只 warn（`chat/admission.js:424-426`）；直写/侧聊写失败 warn（`:389-396`）；`addPending` 失败 warn（`:452-453`）；`applyPendingCandidate` 失败计入 failed，不写 facts（`extractAutoApply.js:79-82,105-109`） |

### 2.3 `task_agent` 任务执行者（`roleModel.js:36`）

| 维度 | 已拍板口径（目标） | 当前实现事实 / 证据 |
|---|---|---|
| **可做** | 仅在主控明确委托的范围 / 预算 / 次数内执行一个后台任务；带只读工具循环（`web_search`、`web_fetch`、`memory_search`、`list_memory_topics`、`ask_user`、`finish`）；写自己的 `agent_tasks` 记录与本次临时工作区；结果 / 提问交回主控侧由系统回写派活会话 | `roleModel.js:36`；`jobs.js:51`；`agentTasks/tools.js:1-35`；`agentTasks/executor.js:1-18,82-101`；`application/agentTasks.js:2-6,43-62,78-94` |
| **不可做** | 不得自行对外发言；不得自行创建日程 / 改提醒 / 删任务 / 建长期记忆 / 发外部消息；不得调用 / 伪造写工具；不得超出 brief / 步数 / 工具 / 时间 / 预算；不得跨账号；不得自动重跑 | 工具集只有只读工具 + `ask_user` + `finish`，无任何写工具（`agentTasks/tools.js:2-3,13-35`）；`executor.js:1-9`「不写任何用户数据」；`executor.js:18,123` 上限；结果 / 提问写入在 `application/agentTasks.js:78-94`（系统，不是 executor） |
| **写入范围** | 仅 `agent_tasks` 域 + 本次临时工作区（`result.json`、`report.md`、`error.json`）；无 `tasks / events / memory / cards / push / reports` | `jobs.js:51`；`executor.js:88-101`；`agentTasks.js:4,78-86,106-109` |
| **授权来源** | 仅主控通过 `agent_task_create` 明确委托（brief + 范围 + 预算/次数）+ 内核 `task.run` 作业 / 开关 `TOMORROW_AGENT_TASKS`（仓库清单 = 1：`runtime-switches.json:15`；历史快照 = 1；当前生产待核）+ 预算 / 并发 / 10 分钟超时 | `agentTasks.js:2-6,166-172,192`；`chat/context.js:388-392`；`chat/reply.js:1216-1217`；`kernel/jobs.js:13,51`；`kernel/scheduler.js:41-44`；`runtime-switches.json:15` |
| **失败时** | 不直接对用户说话；由系统主控侧 `deliveryText` 确定性模板如实回报失败 / 超时 / 中断；停止 / 超时立即 cancelled / failed、不自动重跑；不改业务数据、不伪造来源 / 结果 | `agentTasks.js:43-55,78-90,125-147,166-172`；`executor.js:59-79`（sources  sanitize）；`tools.js:28-29` |

### 2.4 `verifier` 检查员（`roleModel.js:37`）

| 维度 | 已拍板口径（目标） | 当前实现事实 / 证据 |
|---|---|---|
| **可做** | 只做事后抽查：读报告 + 当时工具真实证据，输出 JSON 判定；只写 `verifier-log.json`（每人 200 条）；供审计 / 评测 / 读模型使用。**当前只覆盖** `TOMORROW_VERIFIER=1` 时成功后台任务交卷后的**报告**抽查（不是全部回复） | `roleModel.js:10,37`（`observing` + `mode:'log'`）；`readModels/verifier.js:1-2,22-44`；`application/agentTasks.js:22-23,135-141`；`kernel/jobs.js:52` |
| **不可做** | 不得对外回复；不执行工具；不修改业务（任务结果 / 报告 / 记忆 / 候选 / 日程 / 任务 / 消息）；不当前置拦截 / 阻断 / 打回；不写生效记忆 / 候选；不触发重试 / 补偿 / 删除；不把抽查结论当用户可见答复 | `readModels/verifier.js:1-2`（只记录、不拦截、不改结果）；`agentTasks.js:133-141`（`done`/`deliver` 先执行，verifier 后台异步 `runJob`，`.catch(() => {})`，只 `appendVerifierLog`）；`verifierPrompt` 只传 report+evidence 文本（`:14-20`） |
| **写入范围** | 业务写 **无**（`jobs.js:52` `writes:['none']`）；唯一落盘 `verifier-log.json`（审计日志，不是业务数据） | `jobs.js:17-28,52`；`readModels/verifier.js:10-12,33-44`；`agentTasks.js:135-141` |
| **授权来源** | 主控派活的后台任务成功交卷后由 `application/agentTasks.js:135-141` 触发 `runJob('verify.check')`；开关 `TOMORROW_VERIFIER=1`（仓库清单 = 1，`runtime-switches.json:17`；历史快照 = 1；当前生产待核）；日预算 `TOMORROW_VERIFIER_DAILY_RUNS` / `_TOKENS`（`budget/agentTaskBudget.js:87-88`）；只看当前任务 report+evidence | `application/agentTasks.js:135-141`；`runtime-switches.json:17`；`budget/agentTaskBudget.js:18,87-88` |
| **失败时** | 模型失败 / 超时 / 解析失败 → `ok:false`，只写含 error 的日志或不写；不改任务结果、不阻断回报、不改状态、不升级为拦截 / 重试；日志写失败不影响任务（`appendVerifierLog` catch）；只少一条检查记录 | `readModels/verifier.js:22-30,33-44`；`agentTasks.js:135-141`；`judgments.js:310-307` 只读日志 |

---

## 3. 关键边界

### 3.1 对外单一出口（LLM 层）

- 只有 `chat` 主控在 LLM 角色层对外回复 / 决策；唯一登记 `push` 的 `proactive.push` 属 chat 作业（`jobs.js:40`），但 `model:false`，到点通知/推送由系统规则 `workDelivery`/`pushDueReminders` 发出（`workDelivery.js:21-49,124-166`；`loopScheduler.cjs:206-225`）——不会因此把系统通知算成「某专家角色对外发言」。
- `task_agent` 结果与提问由系统 `application/agentTasks.js` 的 `deliver()` / `ask()` 写入派活会话（`agentTasks.js:43-62,78-94`）；执行者只 `finish` 交卷（`executor.js:1-9,123,167-172`）。
- `memory_steward` 无用户回复 / 推送路径（`jobs.js:32-39`）。
- `verifier` 只写 `verifier-log.json`（`readModels/verifier.js:33-44`），只进审计 / 读模型（`judgments.js:310-307`）。

### 3.2 `task_agent` 的委托边界

- 主控写自包含 `brief` / 任务名 / 类型，任务记录带 `originTurnId` / `conversationId`（`agentTasks.js:2-6,192`）；`TOMORROW_AGENT_TASKS=1` 且本轮像派活 / 有在跑任务时主控才拿到 `agent_task_*` 工具（`chat/context.js:388-392`；`chat/reply.js:1216-1217`）。
- 限制：`EXECUTOR_LIMITS`（MAX_STEPS 10、MAX_TOOL_CALLS 16、MAX_ASKS 2，`executor.js:18`）；每人最多 3 个、单个最长 10 分钟（`agentTasks.js:4,132`）；内核 `task` 车道每人并行 2、全局 3（`jobs.js:13`）；预算闸（`scheduler.js:41-44`）；超时 / 停止立即中止。
- 工具只读：`EXECUTOR_TOOLS` 仅 `web_search` / `web_fetch` / `memory_search` / `list_memory_topics` / `ask_user` / `finish`（`agentTasks/tools.js:13-35`），无写工具；执行器不写用户数据（`executor.js:1-9,88-101` 仅 store 步骤 / workspace 附加物）。
- 失败：不自动重跑；25 分钟无动静标「中断」并如实回报（`agentTasks.js:87-90`）；失败由系统模板 `deliveryText` 回报（`:43-55`）。

### 3.3 `verifier` 只记录

- `stage:'observing'` + `mode:'log'`（`roleModel.js:10,37`）；`readModels/verifier.js:1-2`。
- 只在成功后台任务交卷后触发：`if (done.ok && to === 'succeeded' && verifierEnabled(env)) runJob('verify.check', …)`（`application/agentTasks.js:135-141`），异步、不 await、不阻断；只 `appendVerifierLog`。
- 不执行工具：`verifierPrompt` 只传 report + evidence（`readModels/verifier.js:14-20`）；`checkReport` 只调 `roleComplete('verifier')` 做 JSON 判定（`:22-30`）。
- 不改结果 / 不拦截 / 不阻断：`done` / `deliver` 在 verifier 触发前已完成（`agentTasks.js:133-135`）；verifier 返回只决定日志里的 `ok`/`code`（`:139-140`）。
- 局限：只覆盖后台任务报告、不是所有回复；`TOMORROW_VERIFIER=1` 才开（仓库清单 = 1；当前生产待核）；`writes:['none']` 指业务写无，`verifier-log.json` 是唯一落盘。

### 3.4 跨账号 / 跨租户（R5）

所有角色只能访问 `actor` 范围数据：`memory_search` / `list_memory_topics` 绑定 `actor`（`agentTasks/tools.js:53-54`）；任务记录按 owner；`verify.check` 只读当前任务 report/evidence；`memory_steward` 的 actor 由调用方传入；`chat` 的 actor 来自 `session.actor`（`app/api/chat/route.js:509`）。代码没有独立 `tenant_id`，跨租户映射待产品/架构确认；当前按跨 actor / owner 执行与判红（SCORECARD §8.3）。

---

## 4. 记忆写入：两条现存自动生效路径（B2 重点）

### 4.1 `auto_memory_sweep`（`TOMORROW_EXTRACT_AUTO_APPLY === '1'`）：候选可直接落 facts

**当前实现事实**（不是目标）：

- `loopScheduler.cjs:310-309` 注册作业 `auto_memory_sweep`：`gate: () => env.TOMORROW_EXTRACT_AUTO_APPLY === '1'`，每 30s 调 `sweepPendingExtractions({env})`；注释「自动记忆：抽取候选由后台直接走『确认入库』同一写入原语落库；禁忌仍留待确认」。
- `application/extractAutoApply.js`：
  - `extractAutoApplyEnabled` = `env.TOMORROW_EXTRACT_AUTO_APPLY === '1'`（`:10-11`）；
  - `applyPendingCandidate(store, actor, candidate)`（`:53-83`）：跳过 `taboo`、`requiresConfirmation`、非陈述 hold（`:55-58`）；其余走 `saveSubmittedFact(store, actor, body, {project:true})` 写 facts（`:79`），成功后 `removePending(actor, candidate.id)`（`:81`）；
  - `sweepPendingExtractions` 遍历待确认队列调 `applyPendingCandidate`（`:85-112`）。
- 旗标来源：
  - `.env.example:34-35`：注释「自动记忆（对齐 Today：候选不等确认直接落库；禁忌仍待确认）」，`TOMORROW_EXTRACT_AUTO_APPLY=0`（示例默认 0）；
  - `scripts/ops/runtime-switches.json` **没有** `TOMORROW_EXTRACT_AUTO_APPLY` 键（本次检索 0 命中）；
  - 历史只读快照 `docs/evidence/memory-closure-r6-20261215/r1-env-3803-peb-readonly.json`（2026-12-15）中 `TOMORROW_EXTRACT_AUTO_APPLY=1`——**历史快照，不是当前生产**；
  - **当前生产 env / build 实际值待核**（PHASE0-ACCEPTANCE U1/U2）。
- 因此：**不能写「memory_steward 不能自动把候选升级为生效」是当前现状**。若 Lead 拍板是「零自动升级」，则 `auto_memory_sweep`（以及下述 autoCommit）属于 **Phase 1 / 后续整改项**：关闭 / 改写该路径（例如缺省关、移除自动落库、只留待确认；或明确哪些授权规则例外），并补「候选不得自动转 facts / 删除不复活」测试；本次只登记，**未改代码**。

### 4.2 `TOMORROW_MEMORY_AUTO_COMMIT=1`：chat/admission 直写抽取结果（另一条路径）

- `runtime-switches.json:35` 当前清单 `TOMORROW_MEMORY_AUTO_COMMIT=1`；`memory/autoCommit.js:14-16` 定义 `autoCommitEnabled`（`=== '1'` 且候选管线未开）；历史 2026-12-15 快照也是 1；当前生产待核。
- `chat/admission.js:422-437` legacy 分支：抽取后 `splitForCommit(freshAll, text)` 把 `autoCommitEligible` 的抽取结果直接 `commitStated` 写进生效记忆（`:434,437`），其余进 pending（`:451-452`）；候选管线开时 `admitChatMemory` 把全部候选标 `requiresConfirmation:true` 入 pending（`chat/admission.js:140`）。`memory/autoCommit.js:1-3` 的既有口径是「他亲口说的 → 直接记；推断的 → 待确认」。
- 这是 chat / admission 层直写，不是 `memory_steward` 自己调 `saveAs`，但它意味着 **steward 抽取结果可未经用户逐条确认进入生效**。它是否属于拍板口径的「已授权规则」需 Lead/Phase 1 明确；若拍板为「零自动升级」，同样列为整改项（收紧 / 仅保留用户明确「记住」与确认转正）。
- 记忆存储层 `writePermission.js` 的 `writer` 缺省放行（`:133-138,162-164`；`memory.js:795-825`）意味着未声明 writer 的直接 `save` 不受该矩阵约束；不能把 `writePermission.js` 当四角色权限或自动升级的强制闸。

### 4.3 用户删除后不得复活

**目标规则**：用户删除 / 明确否定后，历史消息不得自动复活；不得从已删原话 / 已撤候选 / 旧摘要重新抽回、写回或让失效事实重新生效（SCORECARD §8.2 R1-memory）。

**现有基础设施**：`memory.js:1169` `rememberErasure`、`:1211` `erasures`、`:1216-1218` `remove`/`removeForce`；`application/messages.js:30-60` `forgetUtterance`（墓碑原话 + 删除指纹 + 撤同原文候选）；`chat/context.js:337-338` 情景检索前读 `erasures`；`memory/episodes.js:95-104` `erasedBy`/`selectEpisodes` 过滤；`memory/diary.js:16-21` 过滤。

**现状缺口**：上述两条自动生效路径（sweep / autoCommit）与候选抽取、维护 / 画像 / 夜间、`memory_search` 等是否**全部**尊重 `erasures` 与候选撤销，本次未全量验证；v1 runner 只记 `after.cand` 新增、看不到撤销 / 复活（`run.mjs:95-108`）。→ 列为 Phase 1 整改 + 测试 + 评测观测项，不能宣称已强制。

---

## 5. 现状差距（Phase 1 / 后续整改清单，本次只写文档）

| # | 差距 | 证据 | 后续动作 |
|---|---|---|---|
| 1 | `kernel/jobs.js` 的 `writes` 仅登记 + archtest 静态断言，**无运行期拦截** | `jobs.js:17-28,31-54`；`kernel.test.mjs:93-103`；`scheduler.js:1-9,41-44,82-86` 不读 `spec.writes` | Phase 1：执行层 / 调度层按 `writes` 强制（或等价能力目录），越界拒绝并测试 |
| 2 | `chat` 直接写业务旁路（绕执行层） | `application/chat.js:314-318,412`；`chat/admission.js:367-388,422-437`；`chat/reply.js:1745-1801`；`app/api/chat/route.js:451-480` | Phase 1：收口到统一 operation 层；确认 / 幂等 / 回读覆盖规则链与工具链 |
| 3 | `memory_steward` 的「不得自动转正候选」**当前未强制**：`auto_memory_sweep` 可把 pending → facts；另有 autoCommit 直写 | `loopScheduler.cjs:310-309`；`extractAutoApply.js:10-11,53-112`；`chat/admission.js:422-437`；`memory/autoCommit.js:14-16,78-97,181-193`；历史快照 `TOMORROW_EXTRACT_AUTO_APPLY=1`；`.env.example:35` 默认 0；`runtime-switches` 无该键 | Phase 1 / 后续：按拍板「零自动升级」关闭或改写 sweep + 收紧 autoCommit，补测试；若保留授权例外，必须逐一列明并测；不得宣称已强制 |
| 4 | `memory/writePermission.js` 是记忆写入方矩阵（chat/steward/nightly/import），**不是四角色矩阵**；writer 缺省放行 | `writePermission.js:16,45-84,133-138,162-164`；`memory.js:795-825` | 文档已分开说明；Phase 1：关键写入路径必须声明 writer，评估是否移除缺省放行 |
| 5 | 删除后复活全路径未验证 | `memory.js:1169,1211,1216-1218`；`messages.js:30-60`；`context.js:337-338`；`episodes.js:95-104`；`run.mjs:95-108` | Phase 1：全路径测试（抽取 / autoCommit / 管线 / 维护 / 夜间 / memory_search）+ 评测观测撤销 / 复活 |
| 6 | `verifier` 仅 `mode:'log'`，只覆盖成功后台任务报告 | `roleModel.js:10,37`；`agentTasks.js:135-141`；`readModels/verifier.js:1-2` | 保持「只记录、不拦截」；不要把它当全量覆盖或前置门 |
| 7 | 生产实际值待核 | 仓库清单：`TOMORROW_AGENT_TASKS=1`（`runtime-switches.json:15`）、`TOMORROW_VERIFIER=1`（`:17`）、`TOMORROW_MEMORY_AUTO_COMMIT=1`（`:35`）；历史快照同 + `TOMORROW_EXTRACT_AUTO_APPLY=1`、`TOMORROW_SIDE_MEMORY=1`；`.env.example:35` 默认 0 | 不把仓库 / 历史值写成当前生产；核实方式见 PHASE0-ACCEPTANCE §4 U1/U2 |

> 与 SCORECARD 红线：`memory_steward` 自动转正 / 复活路径可能触发 **R1-memory**（用户曾明确否定 / 删除后仍写入或复活）；`chat` 直接写旁路可触发 **R1 / R1-memory / R6**；`memory:cand` 被说成「记住了」是 **R2**（唯一对外说法责任在 `chat`）；跨账号违 **R5**；重复执行 / 确认重放 / 取消后继续执行违 **R6**。红线自动初判与评分均按 SCORECARD §8、EXECUTION-CONTRACT §10。

---

## 6. 本文件验收

- 已覆盖 B1：四角色来源 `roleModel.js:16-38`；`jobs.js:32-52`；`writes` 仅登记 + archtest 非运行期；`memory/writePermission.js` 的 `MEMORY_WRITERS` 是另一矩阵且 writer 缺省放行；chat 唯一对外限定 LLM 角色层（系统仍发通知 / 回执）；task_agent 结果 / 提问由系统回写；verifier 只覆盖后台任务报告且只写日志。
- 已覆盖 B2：`auto_memory_sweep` 真实路径、`TOMORROW_EXTRACT_AUTO_APPLY` 的 `.env.example` / runtime-switches / 历史快照 / 生产待核；与 `TOMORROW_MEMORY_AUTO_COMMIT` 分开；目标规则 vs 当前实现事实分开，整改列为 Phase 1 / 后续，不宣称已强制。
- 未核实项继续标「待核」：当前生产 env / build、`TOMORROW_EXTRACT_AUTO_APPLY` / `TOMORROW_SIDE_MEMORY` / `TOMORROW_MEMORY_AUTO_COMMIT` / `TOMORROW_VERIFIER` / `TOMORROW_AGENT_TASKS` 生产实际值、跨租户字段、`writes` 运行期强制、删除复活全路径、v1 runner 撤销观测。
