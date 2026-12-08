# 链路 3（聊天回复：工具循环/交接/记忆注入）+ 链路 4（任务调度与重试）对照审计

> 审计对象：Today AI 1.28（账号 george／助手 yeezy）↔ Tomorrow-H5 原型仓库
> 方式：**只读**。逐环节核对 Today 侧取证与仓库实现，每条结论标注来源；无来源判断标【推测】
> 产出：本文件（`C:/todaycap/audit-链路3-4.md`）；未改任何代码/配置
> 时间：2026-12-05

---

## 0. 证据口径（严格三源）与来源校正

本报告只用三类证据，逐条在"证据"列标注：

- **① 实机取证**：`C:\todaycap\shots\live-app\` 截图 + `target/REVIEW-实机取证补充-1.28现场.md` 现场记录。
- **② SPEC/REVIEW 原文**：`D:\wcheat\extract\交付包\_交付包\01_规格文档\`（文件名+章节）与 `C:\Users\Administrator\Desktop\agent编排\target\`。
- **③ 我们仓库**：必须 `read` 读到真实行号后引用，格式 `文件:行`。
- **指定取证文档**（任务方指定输入，非②所列路径，单列）：`D:\wcheat\extract\原版机制取证\13_实测边界值_第七轮取证.md`（下称"13_边界值"）、`11_GitHub逆向工程实证_第五轮取证.md`（下称"11_第五轮"）。

**来源校正（重要，4 条）**

1. **`08_L5_接口层.html` 全文没有"消息平面五 part／无 tool-call／伪流式"任何字样**（已用 grep 全文件核对：仅 44 事件、推送判断管道、人格、额度、任务状态机等）。该三项结论的原文实际在 **`原版机制取证/11_GitHub逆向工程实证_第五轮取证.md` §四（Part 只有五种）、§五（伪流式）、§二/§十（无补全端点、无 tools 能力位）**。08_L5 对本审计的可用部分是 **§01 的 44 条实时事件清单**（含 `task.run.*`、`chat.tool_started.v2`）。
2. **`11_L5b` 的"事件对象 23 字段"是「推送判断管道」的 outreach 事件对象**（`eventId/freshUntil/fact/evidences/router` 等），**不是聊天事件**；聊天走 `chat.message_ready.v2` 等（08_L5 §01）。比较事件契约时不能混域。
3. **`live-app` 截图确为 Today 1.28 现场**（REVIEW-1.28 开篇："直接操作桌面正在运行的 Today AI 1.28（账号 george / 助手 yeezy）"），但 `screen-now.png` 画面左侧混入 DSH 窗口（"deepseek HARNESS"侧栏），**不作为 Today 界面证据**；本报告采用 `04-today-page.png`（今日页+聊天）与 `02-tasks.png`（任务页），二者与 REVIEW §一/§二 记载逐项吻合。
4. `13_边界值`、`11_第五轮` 属任务方指定取证文档；其中"30 分钟/90 秒"等数值的二次来源是 GitHub 逆向代码注释+实测日期，按原文引用，标"中"置信度。

---

## 1. 链路 3 对照表（聊天回复：工具循环／交接／记忆注入）

| 链路环节 | Today行为 | 我们现状 | 差距(无/小/中/大) | 证据 | 置信度(高/中/低) |
|---|---|---|---|---|---|
| 3.1 消息发送面（part 模型） | 发消息 `body.parts`；Part **只有 5 种**：`text/image/file/voice/link`；`parts` 限 1..100；**"❌ 无 tool-call / tool-result"** | 消息窗用 OpenAI 形态 `messages`；工具调用以 `assistant.tool_calls`+`role:'tool'` 进入消息窗（reply.js:363-384）；对用户可见流**隐藏** `<tool_call>`/`<\|tool_call\|>` 标记（reply.js:204-233）；SSE 面只发 `message.delta`（reply.js:582-587） | 小（用户可见一致；协议层不同） | 11_第五轮§四 L93-101；③reply.js:204-233,363-384,582-587 | 高 |
| 3.2 一轮对话归属（谁拥有系统提示/工具） | **无 LLM 补全端点**："a turn is one user message sent to the vendor's agent, which owns the system prompt, the model choice and any tool use"；能力位**无 tools/function-calling** | 本地拼 system（persona+guidance+memory）后调 chat/completions；工具在本地执行（reply.js:245-268、640；lib/tools.js:101-110） | 大（职责归属相反：Today 远端 agent 拥有工具，我们本地自持） | 11_第五轮§二 L30、§十 L243；③reply.js:506-562,640 | 高 |
| 3.3 文本输出方式（伪流式） | 服务端推"正在生成"的 **完整快照** `event.push`；客户端每帧重读快照、**只报新增文本**；轮询 700ms/50 条 | 默认：先 `complete()` 拿全文，再 **8 字/8ms** 分片下发（reply.js:797-804、241-243）；真 token 流仅 `TOMORROW_CHAT_NATIVE_STREAM='1'` 且无工具时启用（reply.js:613-620）；可见流剥离工具标记（reply.js:235-239） | 小（默认路径同为"先完整后分片"，观感一致；打开开关后为真流式，Today 无对应） | 11_第五轮§五 L136-137；13_边界值§六 L135；③reply.js:797-804,613-620 | 高 |
| 3.4 工具循环 max_turns | agent 内部多轮，客户端不可见、不可配；事件面有 `task.run.agent_turn_completed` 证"多轮 agent 决策" | `toolLoopPolicy`：`TOMORROW_CHAT_TOOL_LOOP='1'` 才开（默认关）；`maxTurns` 默认 3、钳 1..8（reply.js:298-304）；循环条件 `rounds < (enabled?maxTurns:1)`（reply.js:692）；关闭时单轮后 break（reply.js:750） | 中（机制更显式；默认关闭使多轮能力在默认配置下不存在） | 08_L5 §01 L100；③reply.js:270-304,692,750 | 高（我们）/中（Today 无 max_turns 证据→待核） |
| 3.5 工具结果回填 | **无此概念**（消息面无 tool-call，不存在"回填"） | `buildToolBackfill` 造 `assistant{tool_calls}`+每 call 一条 `tool{tool_call_id,content}`（reply.js:363-384）；call id 缺失用 `'tool-i'` 兜底（reply.js:251）；单条回填 ≤1MiB 中段截断（reply.js:288-291） | 大（协议层自建，Today 不存在） | 11_第五轮§四 L101；③reply.js:363-384,251,288-291 | 高 |
| 3.6 工具生命周期事件 | `chat.tool_started.v2 / tool_completed.v2 / chat.run_completed.v2 / run_failed.v2`；任务侧 `task.run.tool_started/tool_completed` 等 | `tool.started`/`tool.result`（reply.js:260、264）；循环面 `loop.round`/`loop.warn`/`loop.hard_stop`（reply.js:698、703、707、790、792）。事件对象就地构造，无统一 schema | 中（有事件面对齐，但命名/字段不同，且缺 run 级 completed/failed 事件） | 08_L5 §01 L100、L106；③reply.js:260-264,698-707,790-792 | 高 |
| 3.7 循环护栏（warn／hard stop） | 无证据（agent 内部）；可证的运行时兜底是"单次回复最长等待 30 分钟／空闲 90 秒断流" | 同集工具重复→`loop.warn`；末轮→`approaching_limit`；超限→`loop.hard_stop` 且**不再调模型**，规则文案兜底（reply.js:780-794、805-812、396-402）；`HARD_STOP='0'` 仅降级事件、机械封顶仍在（reply.js:296-303） | 中（自建 fail-closed 护栏，Today 无对照，属偏差但偏安全） | 13_边界值§六 L132-133；③reply.js:270-304,780-812 | 中 |
| 3.8 交接 handoff | **无对应**：消息面、能力位均无 handoff；跨域动作由远端 agent 自己决定（【推测】，客户端不可见） | `handoff_to` 工具 + 四不变量（hop/maxHops/via/routeId）；需 `TOMORROW_CHAT_HANDOFF='1'` **且** `TOOL_LOOP='1'`（reply.js:326-337）；换 agent 时向 system 追加交接段并按目标重选工具（reply.js:346-353、741-749）；失败显式 `route.failed`+回执、不硬走（reply.js:724-727、775-779）；交接占一轮 max_turns（reply.js:738） | 大（Today 无对应；自建机制，默认关） | 11_第五轮§十 L243；③reply.js:326-337,346-353,710-749,775-779 | 高（我们）/低（Today 无证据） |
| 3.9 记忆注入结构 | 4 个记忆文件；**3 份整段内联**（about-user/profile.md、agent-character/character.md、preferences/tools.md），其余只给一行元数据；"每轮回复开始前，系统会把一份记忆索引作为独立的一段系统信息插进上下文，位置在对话最前面，和你发的消息分开" | `inject.js` 常驻三桶【关于我自己】【工具偏好】【关于你】+【记忆索引】≤40 行/行≤50 字+本轮检索≤5 条，动态段≤3500 字（inject.js:9-15、67-103、124-180、183-191）；`chat/context.js:43-92` 装配后交 `reply.js:549` 拼进 system；全链路 ③ 可读 | 小（结构同构：常驻段+索引+按需检索；差异是我们索引在单条 system 内） | 02_产品生成规格书_V2 §8.3 L760-771；11_L5b §8.3 L806-810；③inject.js:9-15,67-103,124-180；context.js:73-90；reply.js:549 | 高 |
| 3.10 记忆预算/省略/降级 | "索引有预算上限，条目多了会省略，这时我靠检索去找" | 省略数上报 `indexOmitted/truncated` + "另有 N 条未列出"（inject.js:178、226-238）；上下文预算不足 full→lean→none 并上报 `memories.mode/fallbackReason`（chatContext.js:27-62；reply.js:550-553） | 无 | 02_V2 §8.3 L770；③inject.js:226-238；chatContext.js:27-62；reply.js:550-553 | 高 |
| 3.11 人格/风格注入 | `characters` **六选一**：balanced/warm/direct/concise/playful/sassy；另有 `describeHowAgentShouldSoundBehave` 自由文本可配 | 4 档中文 style（温和/直接/幽默/默认）+ 恒定守卫（reply.js:22-90）；从 persona 域读 style（context.js:35-41）；未知档 fail-closed 不注入（reply.js:86-90） | 中（6 档 vs 4 档、语义不同；自由文本描述在本三文件内未见） | 08_L5 §06 L346-347、L367；③reply.js:22-90；context.js:35-41 | 高 |
| 3.12 输出侧护栏（自建） | 无对应证据（消息面无工具语法，客户端只渲染 assistant 文本） | G7：过滤内部机制串与工具语法串，流式跨分片前缀暂扣，命中摘除+`chat.guard` 事件（reply.js:101-188、575-597） | 无（自建，Today 无此问题域） | ③reply.js:101-188,575-597 | 中 |
| 3.13 等待/空闲边界 | **单次回复最长等待 30 分钟**；**空闲超时（无事件即断流）90 秒**；WS 建连 8 秒 | 单次 provider 请求 **90 秒**硬超时（lib/llm.js:204）；无 30 分钟回复预算；本三文件内无"90 秒无事件断流"心跳/空闲计时 | 大（30min vs 90s；90s 语义错位：我们卡单次请求，Today 卡流空闲） | 13_边界值§六 L132-134；③lib/llm.js:198-206 | 高 |
| 3.14 事件对象契约 | 推送管道事件对象 **23 字段**（`eventId/traceId/sourceId/pipelineVersion/freshUntil/fact/evidences[≤100]/router{route,reasonCode,confidence}/mergeTarget/importanceDeferralCount…`）；聊天另走 44 条实时事件 | 聊天/循环事件就地对象：`message.delta{delta}`、`tool.started`、`loop.round` 等，无统一 schema、无 `freshUntil/evidences/router` 字段（reply.js:586、260-264、707、790） | 大（事件模型不同；注意 23 字段是 outreach 域，聊天事件是另一套，不构成同域可比） | 11_L5b §5.1 L284-315；08_L5 §01 L83-113；③reply.js:582-587,260-264,698-707 | 高（文档）/高（我们） |

---

## 2. 链路 4 对照表（任务调度与重试）

| 链路环节 | Today行为 | 我们现状 | 差距(无/小/中/大) | 证据 | 置信度(高/中/低) |
|---|---|---|---|---|---|
| 4.1 任务状态机 | **8 态**：`queued/pending/planning/running/pending_user_answer/completed/failed/stopped`；且"任务执行到一半会停下来等用户回答…执行中遇到需要决策的地方就停下来问"；事件面 `task.created/started/completed/failed/stopped/updated` | **5 态**：`queued/running/succeeded/failed/needs_reconciliation`（taskStatus.js:3）；流转白名单（taskStatus.js:5-11）；`finishRun` 非法流转 409 拒绝（sqlite.js:544-550） | 大（缺 planning/pending_user_answer/stopped；命名 succeeded vs completed；"执行中提问"无承载） | 08_L5 §11 L493-501；02_V2 §9.3 L806；③taskStatus.js:3-11；sqlite.js:544-550 | 高 |
| 4.2 调度类型 | `schedule` 两种：`{type:"cron",cron,timezone,displayText}` 与 `{type:"once",executeAt,timezone,displayText}`；实机任务页=「定时任务」+「+ 创建定时任务」 | taskWorker 是"认领-执行"模型：`claimQueued` 原子 `UPDATE…RETURNING`（sqlite.js:504-523）；本三文件内**无 cron/once/timezone 解析**；仅租约过期回收（sqlite.js:598-623、taskReaper.js） | 大（缺时间触发/时区/显示文案这一整面） | 08_L5 §11.1 L504-509；①live-app/02-tasks.png；②REVIEW-1.28 §二 L20-32；③sqlite.js:504-523,598-623 | 高 |
| 4.3 任务触发来源 | `task_recommendations.ready.v1` 事件；实机 7 个「为你推荐」模板（每日优先事项简报/邮件今日速览/待回复事项检查/今日会议准备/每周项目进展汇总/截止事项提前检查/未完成事项跟进） | 本三文件内无推荐模板/推荐事件；任务由聊天工具 `task_create` 或 API 创建（lib/tools.js:71-83） | 大（推荐/触发面缺失；注：仅证明本三文件缺失，仓库其他层未审） | 08_L5 §01 L98；①live-app/02-tasks.png；②REVIEW-1.28 §二 L22-32；③lib/tools.js:71-83 | 高 |
| 4.4 认领/租约/fencing/心跳 | 无证据（服务端内部）；旁证：云端 `today-daemon` 8.39MB supervisor 守护、任务执行在 `/tmp/task-agent-runs/<uuid>/work`（【推测】由 daemon 侧驱动） | `lease_token` fencing + `attempt+1` + `lease_until`（sqlite.js:504-523）；默认租约 60s（taskWorker.js:17、37）；心跳周期 `max(5000, leaseMs/3)`（taskWorker.js:76、88-99）；心跳失租→abort（L80-84、92-96）；到期回收 reaper 写 `lease_expired`（sqlite.js:601-621） | 中（机制完备；但无 Today 对照证据，不能判定贴合/偏离） | 08_L5 §01 L100；L6 §08 L399-411、L418-436；③taskWorker.js:17,37,76-99；sqlite.js:504-523,598-623 | 高（我们）/低（Today） |
| 4.5 重试判定与退避 | 错误包络带 `info.retryAfterMs`（及旧版 `retry_after_ms`）；限流响应 `retryAfterMs` 上界 2^53-1；429 频控"读 Retry-After，不重试" | `computeBackoffMs = min(cap, base*2^(attempt-1))` 再 equal jitter `[d/2,d]`，base=1000/cap=60000（taskWorker.js:8-15）；**退避默认关**，仅 `TASK_RETRY_BACKOFF='1'` 或显式 backoff 生效（taskWorker.js:24、118-121）；未到 `retryAt` 不认领（L28-36）；仅 `safeRetry && attempt<maxAttempts` 回落 queued（L115-122） | 中（Today 有 retryAfterMs 信号但**无退避算法证据**；我们算法完备却默认关＝默认立即重排） | 11_L5b §3.3 L233-236、§14.3 L1126-1130；11_第五轮§八 L208-210；③taskWorker.js:8-15,24,28-36,115-122 | 高（我们）/中（Today 策略未知） |
| 4.6 重试上限 | 无证据 | `maxAttempts` 默认 3（taskWorker.js:17）；attempt 闸 `COALESCE(attempt,0)<max`（sqlite.js:512-515）；达上限→`failed{exhausted:true}`（taskWorker.js:123-125） | 大（自建，无 Today 对照） | ③taskWorker.js:17,123-125；sqlite.js:512-515 | 高（我们）/低（Today） |
| 4.7 未知结果对账 | 无证据（未见 needs_reconciliation/对账语义）【推测】Today 失败多半直接落 failed | F4 fail-closed：写类动作（actionClass='write' 或异常带 writeClass）或异常无 `safeRetry` 标记→`needs_reconciliation`，不自动重试（taskWorker.js:108-131）；receipt 落 `unknown`（L129-133）；对账态无出边（taskStatus.js:10） | 大（自建增强，Today 无对照） | ③taskWorker.js:102-143；taskStatus.js:10 | 高（我们）/低（Today） |
| 4.8 执行环境（L6 微沙箱） | Debian 12 云端沙箱：**microsandbox 6 组件** + `/var/lib/sandbox` 状态根 + `envd` 23MB（E2B 风格）+ `docker-entrypoint.sh`；**34+34 技能目录**；**11 个办公 CLI**；Chromium 296MB+Xvfb+反检测补丁双浏览器栈；任务执行落 `/tmp/task-agent-runs/<uuid>/work` | `runOne` 在 **Node 进程内**直接 `handler(t,{signal,guard})`（taskWorker.js:102-105），无沙箱/隔离/技能目录/浏览器栈；工具集 6 个内置+skills（lib/tools.js:3-86、101-110） | 大（隔离级别与执行能力不在一个量级） | L6 §02 L124-189、§05 L276-312、§06 L315-344、§08 L418-436；③taskWorker.js:102-105；lib/tools.js:3-86 | 高 |
| 4.9 执行痕迹/审计台账 | `/tmp/task-agent-runs/<uuid>/work/` **空**——"跑完之后是删了？归档了？留在那儿？从目录结构看不出来"；实时事件面有 `task.run.*` | 三层台账：`task_attempts`（sqlite.js:566-578）、`task_events`（L579-585）、`receipts`（L723-729）；`checkpoint` 内容变化才升 version（L530-543）；reaper 补 `lease_expired` 事件（L613-619） | 中（我们留痕更完整；Today 更依赖实时事件，落盘策略不可知） | L6 §08 L418-436、§09 M3 L515-521；③sqlite.js:530-543,566-585,613-619,723-729 | 高（我们）/中（Today 落盘不可知） |
| 4.10 失败/停止语义 | `task.failed`、`task.stopped` 事件；8 态含 failed/stopped | failed 可回 queued（taskStatus.js:8）；succeeded→failed 允许（L9）；本三文件内**无 stopped/取消**语义；取消只存在于 SSE 循环（`signal.aborted`→`{cancelled:true}`，reply.js:645、799） | 中（缺任务级停止/取消态） | 08_L5 §01 L97；§11 L495-496；③taskStatus.js:5-11；reply.js:645,799 | 高 |
| 4.11 运行时等待边界 | 单次回复最长等待 **30 分钟**；空闲 **90 秒**断流；轮询 700ms/50 条；WS 建连 8 秒 | 任务租约 60s + 心跳（taskWorker.js:76；sqlite.js:525-528）；无单任务 30 分钟上限；reaper 60s tick 由部署入口驱动（sqlite.js:600 注释） | 中（口径不同：我们 60s 租约≠任务执行上限；30min/90s 在任务侧无对应实现） | 13_边界值§六 L132-136；③taskWorker.js:76；sqlite.js:525-528,600 | 中 |

---

## 3. 差距汇总

- **大（10 条）**：3.2 对话归属、3.5 工具回填、3.8 handoff、3.13 等待/空闲边界、3.14 事件对象契约；4.1 状态机、4.2 调度类型、4.3 触发来源、4.6 重试上限、4.8 执行环境。
- **中（9 条）**：3.4 工具循环、3.6 工具事件、3.7 护栏、3.11 人格档位；4.4 租约（无法对照）、4.5 重试退避、4.9 留痕、4.10 停止语义、4.11 边界口径。
- **小／无（5 条）**：3.1 part 面（用户可见层）、3.3 伪流式、3.9 记忆注入、3.10 记忆预算、3.12 输出护栏。

**一句话**：链路 3 的**用户可见行为**已相当接近 Today（默认就是"先完整生成再分片"、工具语法不可见、记忆"常驻+索引+检索"同构）；差距集中在**协议层与运行时边界**（无补全端点/无 tool-call 面/30min+90s vs 90s）。链路 4 差距最大：Today 是"8 态 + 定时任务 + 云沙箱 agent 执行 + 实时事件"，我们是"5 态 + 认领租约 + Node 进程内 handler + 自建重试/对账"，其中租约/退避/对账机制**没有 Today 侧证据**，属自建增强而非还原。

**建议优先核对（不属本轮结论，仅排序）**：① `pending_user_answer`/`planning` 两态与我方任务详情的承载；② 30 分钟回复预算与 90 秒空闲断流的实现位置；③ 定时任务（cron/once）触发面；④ 工具循环/退避/交接三个默认关开关是否符合产品口径。

---

## 4. 关键原文摘抄（②/指定取证文档，供复核）

1. **无补全端点**（11_第五轮 §二 L30）："Today exposes no completion endpoint: a turn is one user message sent to the vendor's agent, which owns the system prompt, the model choice and any tool use."
2. **Part 只有五种**（11_第五轮 §四 L93-101）："`text`（text ≤1e6）／`image`/`file`/`voice`（uploadedFile 需先上传）／`link`（url, displayName?）"；"**❌ 无 tool-call / tool-result。** `parts` 限 1..100。"
3. **伪流式**（11_第五轮 §五 L136-137）："Today pushes the assistant message it is building as event.push frames carrying a **complete snapshot**; this module re-reads the snapshot on every frame and reports only the newly appended text."
4. **无 tools 能力位**（11_第五轮 §十 L243）："❌ 没有 tools / function-calling 能力位。"
5. **任务 8 态 + 中途提问**（08_L5 §11 L495-501）："task.status: [queued, pending, planning, running, pending_user_answer, completed, failed, stopped]"；"任务执行到一半会停下来等用户回答…执行中遇到需要决策的地方就停下来问。"
6. **调度两型**（08_L5 §11.1 L506-509）："{ type: "cron", cron, timezone, displayText } / { type: "once", executeAt, timezone, displayText }"
7. **任务/聊天工具事件**（08_L5 §01 L100、L106）："task.run.tool_started / tool_completed / agent_turn_completed / completed / failed"；"chat.tool_started.v2 / tool_completed.v2 · chat.run_completed.v2 / run_failed.v2"
8. **人格六选一**（08_L5 §06 L346-347）："characters: ["balanced","warm","direct","concise","playful","sassy"]"
9. **记忆注入原文**（02_产品生成规格书_V2 §8.3 L760-771）："内联的三份：about-user/profile.md、agent-character/character.md、preferences/tools.md 是整段原文放进去的。"；"每轮回复开始前，系统会把一份记忆索引作为独立的一段系统信息插进上下文，位置在对话最前面，和你发的消息分开。"；"索引有预算上限，条目多了会省略，这时我靠检索去找。"
10. **记忆五段**（11_L5b §8.3 L806-810）："chat, profile, today, tasks, memories"；"记忆被分成五段：对话 / 画像 / 今日 / 任务 / 记忆本身。"
11. **retryAfterMs**（11_L5b §3.3 L233-236、§14.3 L1126-1130）："info: { retryAfterMs: int >0 optional, retry_after_ms: int >0 optional }"；"retryAfterMs / retry_after_ms（旧版）"。
12. **运行时边界**（13_边界值 §六 L132-136）："单次回复最长等待 30 分钟"；"空闲超时（无事件即断流）90 秒"；"WS 建连超时 8 秒"；"轮询间隔 / 每页 700ms / 50 条"。
13. **微沙箱与任务执行**（L6 §02 L127、L134-141；§08 L403、L420-435）：microsandbox 6 组件；`today-daemon` 8,388,770 B；`/tmp/task-agent-runs/01a2116a…/work/`（空）；"task-agent-runs = 「任务 → agent → 多次运行」。每次任务执行在 /tmp/task-agent-runs/<uuid>/ 下开一个沙盒工作区，结束后清理。"
14. **实机任务页/聊天页**（①）：`live-app/02-tasks.png` 显示「定时任务」+「+ 创建定时任务」+「为你推荐」7 模板；`live-app/04-today-page.png` 显示聊天面板（助手 yeezy、附件文件卡、输入框）与 Today/任务/记忆 标签。与 REVIEW-1.28 §一/§二 记载一致。

---

## 5. 未覆盖 / 待核（避免误判为"没问题"）

1. **未读链路下游**：`server/tomorrow/application/chat.js`、聊天 HTTP/SSE 路由层、任务触发 API、`server-3803.js` 部署入口（reaper tick 的驱动方）。因此"事件如何真正推送到前端""任务如何被定时拉起"本轮未闭环。
2. **Today 侧无证据的项**：工具循环 max_turns 上限、handoff、租约/心跳/退避算法、未知结果对账、执行痕迹保留策略、失败重试上限。凡此类均标低/中置信度，不能当作"Today 也这样"。
3. **① 实机覆盖有限**：live-app 只有 22 张页面截图（无抓包/日志），伪流式帧率、90 秒断流、50 条/700ms 轮询等运行时行为**无实机数据点**，仅有取证文档的代码注释级证据。`screen-now.png` 因混入 DSH 窗口未采用。
4. **11_L5b 23 字段事件属 outreach 推送域**，与聊天/任务事件不同域；本表 3.14 已注明不可同域直接类比。
5. **仓库覆盖面**：现状列仅覆盖任务指定的 `reply.js`/`taskWorker.js`/`sqlite.js`，另按需读取了 `taskStatus.js`/`chatContext.js`/`context.js`/`inject.js`/`lib/tools.js`/`lib/llm.js`/`runStream.js` 以定位证据；其余实现（如任务详情页、SSE 路由）未审。
