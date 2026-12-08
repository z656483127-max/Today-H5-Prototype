# Agent 角色化方案 v1（2026-12-08，cc）

## 0. 背景与结论
一个同步回复的模型撑不起 Today 的程度。Today 的结构（本仓库证据）：
- 主模型可选：真实账号下发 `deepseek-v4.1-flash / minimax-m31-flash / glm-5.3`（`docs/research/today-original-20261205/forensic-rest.md:2110-2115`）；
- 异步子 agent：`Agent` 工具建持久异步任务（subagent_type generic|research，chatNextStep await|continue），`SendMessageToAgent` / `AgentList` / `StopAgent`；`BrowserUse` 异步（`docs/research/today-spec-module/02_产品生成规格书_V2.md:857-861`）；
- 云电脑 + 沙箱（11 个办公 CLI、agent-browser、34 个技能目录）；
- 记忆由 agent 用 `Memory` 工具自己维护，用量 `memory_updates` 单独计量。

同类开源（`docs/research/oss-20261205/distill-agent-memory.md`、`arch-openclaw.md`）共识：前台一个快模型；记忆在后台用更强的模型整理（LangMem 热路径/后台双通道、Letta 睡眠时 agent、Mem0 抽取+更新判定、Honcho 后台推导）；长任务交给异步 agent；agent 之间经共享状态交接（目标板 + 任务契约），不互相聊天。

**结论**：不做前台多 agent 讨论，做「1 个前台 + 3 个后台角色 + 1 个检查员」，按角色分模型、分计量、分测评。

## 1. 角色（v1 初稿，7 个；已于 §8 收敛为 4 个，下表仅留作历史）
| 角色 | id | 默认模型 | 状态 | 职责 |
|---|---|---|---|---|
| 前台对话 | `chat` | 全局默认（deepseek-chat → 实际路由 deepseek-flash） | 在用 | 回复、工具循环、memory_search、明说记住 |
| 记忆管家 | `memory_steward` | deepseek-flash + 思考(high) | **P1 已上** | 过时判断、检索注、**敏感度标注**、**规则槽位复核**（同一次后台调用） |
| 候选抽取 | `memory_extract` | 全局默认（不改） | 在用 | 结构化抽取候选，等用户确认；之后视 A3 计量并入记忆管家 |
| 画像撰写 | `profile_writer` | deepseek-flash + 思考(high) | 在用 | 「我对你的了解」重写（每轮后预写、纠正后立刻写） |
| 任务 Agent | `task_agent` | flash + 思考（未测评） | P2 | 异步研究/通用任务，对齐 Today `Agent` 工具 |
| 主动判断 | `proactive_judge` | flash + 思考（未测评） | P3 | 推送「该不该开口」，先影子运行对比规则 |
| 检查员 | `verifier` | flash + 思考（未测评） | P4 | 编造/时间/数字核对；**只记录不拦截**（用户决定） |

## 2. 底座（P0，已上）
- **角色登记表** `server/tomorrow/judge/roleModel.js`（L2）：每个角色的 provider / model / thinking / effort / timeoutMs / 计量类别 / 状态；`roleComplete(role)` 给出与 `lib/llm.complete` 同契约的调用入口；`roleTable()` 列出当前实际配置。
- **覆盖**：`TOMORROW_ROLE_MODELS`（JSON，按角色覆盖，只认合法值，坏 JSON 当没配）。
- **供应商接口**（用户决定：只留接口）：`deepseek` 可用；`openai_compatible`（GLM / MiniMax / Qwen 等）登记为不可用，配置了会明确返回 `provider_not_configured`，不静默回落。接入时按密钥规定走代理注入，不进环境变量。
- **计量**：每个角色带 `usage`（对齐 Today 八类），A3 由 DSH 按角色记账。
- **测评**：每个角色一套题，换模型/改提示词前必跑（`evals/agents/`）。

## 3. 选型实测（2026-12-08）
DeepSeek 接口实际只有两个模型：`deepseek-flash`（V4.1-Flash，1M 上下文，可看图）、`deepseek-v4-pro`。**`deepseek-chat` 和 `deepseek-reasoner` 两个旧名都路由到 deepseek-flash**（看返回的 model 字段核实），即我们以为的「推理模型」其实就是 flash 开思考。

记忆管家测评（`evals/agents/run-steward-eval.mjs`，30 条敏感度 + 12 条规则复核 + 8 条过时难例，k=2）：

| 配置 | 敏感度 | 高敏判成普通 | 规则复核 | 放过误判 | 过时 | p50 / p90 | tokens |
|---|---|---|---|---|---|---|---|
| flash | 56/60 | 0 | 21/24 | 3 | 16/16 | 1.0s / 1.7s | 8.2k |
| **flash + 思考** | 56/60 | 0 | **24/24** | **0** | 16/16 | 1.9s / 3.9s | 15.8k |
| v4-pro | 56/60 | 0 | 22/24 | 2 | 16/16 | 1.6s / 2.8s | 8.7k |
| v4-pro + 思考 | 59/60 | 0 | 22/24 | 2 | 16/16 | 6.1s / 17.0s | 23.9k |

选 **flash + 思考**：唯一零危险错误，速度可接受。敏感度的错都是偏严（「最近在减肥」「工作压力有点大」判成健康），方向安全。公开资料也显示 V4.1 Flash 在 agent 类任务上不输 V4 Pro（见汇报来源）。

## 4. P1 记忆管家（已上）
- 每轮那次后台维护调用里，再带两件（不新增调用次数；都标过/复核过时 0 调用）：
  - **敏感度**：给未标的生效条目（全局+主题，最多 20 条/次）标 normal / health / finance / identity / others / intimate。标签写回条目（不改正文、不升版本、不影响画像指纹）；正文变了标签作废。`isSensitiveMemory`：有标签按标签，没标签按规则（T9 + 补充词）兜底。
  - **规则复核**：规则槽位按新说法判旧条目失效后，模型复核「是不是同一件事、是不是明确换了」；判错的恢复（留 `slotRestoredNote`，恢复原到期时间）。先规则（快、当场生效）、再模型（纠偏）。
- 开关 `TOMORROW_MEMORY_STEWARD`。
- 真机交叉验证（8 条事实）：「膝盖不好」「老婆怀孕」→ health、「同事闹离婚」→ others，都不进画像；「基金会的公益项目」规则误判高敏 → 模型判 normal，进画像；「我在阿里做产品」被规则当城市把「我在杭州工作」判失效 → 模型复核恢复，画像写「你在杭州工作，在阿里做产品」。

## 5. 后续
- **P2 任务 Agent**：`task_create` 之外加异步任务（创建 / 查状态 / 追加输入 / 停止），任务页进度，结果回对话；先接 web 搜索/抓取与已有技能。上线前做角色测评（flash+思考 vs v4-pro+思考）。
- **P3 主动判断**：接 `brakePolicy.judgeSpeakForSend` 已留的模型位，影子运行，与 DSH 观察期日志比一致率。
- **P4 检查员**：离线全量（基准已有判官）+ 线上抽检只记录。
- 候选抽取并入记忆管家：等 A3 计量与 DSH #8 复测结果。

## 6. 修订：主控大脑 + 角色收敛（2026-12-08 用户意见：要有总的主控、不能乱、多不一定精、看实际效果）

### 6.1 现状问题（代码核实）
后台工作有 6 个各自触发的入口，彼此不知道对方：每轮后钩子（候选抽取、记忆维护、画像预写，`chat/admission.js`）、推送巡检定时器（`server.js` guardianTick）、例程定时器（卡片预生成，`routines/driver.js`）、夜间整理（`/api/tomorrow/nightly/run`）、任务 worker / 回收、打开页面即调模型的洞察路由。没有统一的排队、预算、互斥、审计，也没有「谁有权对用户说话 / 改用户数据」的规则。再加角色只会更乱。

### 6.2 业界结论（来源见汇报）
- Anthropic 多 agent 研究系统：编排者-执行者，主 agent 规划并派子 agent；子 agent 拿自包含的任务说明和输出格式，结果写外部存储、回传精简结果；收益在「可并行的广度调研」，token 消耗大。
- Cognition《Don't Build Multi-Agents》：决策分散、上下文共享不足是多 agent 失败主因；后续文章：能成的是「多个 agent 出智力，写入保持单线程」。LangChain 评述：以「读」为主的多 agent 好做，以「写」为主的难。
- OpenAI 建 agent 指南：先单 agent；需要时用「管理者模式」——一个中心 agent 保持对用户的控制、把专家当工具调用；能用确定性代码解决的不要上 agent。
- Today：主 agent 是唯一大脑，子 agent 只能由它经 `Agent` 工具创建、结果回到对话（chatNextStep）；记忆由主 agent 的 `Memory` 工具维护、后台计量。

### 6.3 设计：一个大脑 + 一个调度内核 + 三类执行者
```
                 ┌───────────── 主控大脑（LLM，唯一对用户的决策者）─────────────┐
                 │  对话模式：用户说话时回复/调工具/派任务                         │
                 │  主动模式：调度内核按时唤醒，给「现状简报」，决定推不推、说什么    │
                 └──────┬─────────────────────────────▲────────────────────────┘
          派任务(工具)  │                    精简结果 │ 建议/发现
 ┌──────────────────────▼─────────────────────────────┴─────────────────────────┐
 │ 调度内核（确定性代码，不是 LLM）：事件总线 + 每人一个作业队列                       │
 │  · 唯一入口：每轮结束 / 记忆变化 / 定时（推送、夜间、卡片）/ 派出的任务              │
 │  · 每人单飞、优先级（对话 > 主动 > 记忆 > 卡片）、超时、重试、预算（A3）、开关        │
 │  · 写权限表：谁能写什么；只有主控能对用户说话、改任务/日历                         │
 │  · 审计：每个作业谁触发、用哪个角色、花多少、产出什么                              │
 └──────┬──────────────────────┬──────────────────────┬───────────────────────────┘
        ▼                      ▼                      ▼
   记忆管家（LLM）         任务执行者（LLM）          检查员（LLM，独立）
   抽取/过时/敏感度/       只由主控派；自包含说明；     抽查主控的回答（记忆/时间/
   槽位复核/检索注/画像     只写自己任务的工作区；       数字）；只记录（用户决定），
   只写记忆库；可撤回       回传精简结果+引用            结果进审计与测评
```
- **角色从 7 个收敛到 4 个**：主控（原前台对话 + 主动判断，同一个人格、同一份记忆、同一个口径）、记忆管家（原候选抽取 + 记忆管家 + 画像撰写）、任务执行者、检查员。主动判断不单设角色：「该不该开口」本来就是对用户的决策，归主控，免得两个模型对同一个人说话口径不一。
- **执行者之间不对话**，只经共享状态（记忆库、任务库、原话）交接；对用户的写入保持单线程（只有主控）。
- **卡片、洞察**不算角色：是调度内核排的产出作业，用主控的模型配置。
- **上线闸门**：每个角色有自己的测评集与通过线，测评过了才从 planned 改 live；换模型同样先跑测评。模型默认一律 flash+思考，只有测评证明 v4-pro 更好的角色才换。

### 6.4 落地顺序
1. **调度内核**：先把现有 6 个入口收进来（不改行为，只统一排队/单飞/预算/审计/开关），这是「不乱」的前提。
2. **角色收敛**：登记表改成 4 个角色；候选抽取并入记忆管家（需先测：结构化抽取在 flash+思考下的准确率，对照现状）。
3. **主控测评**：R1/R2 基准上比「主控 不思考 vs 思考」，看效果与首字延迟（DSH 跑）。
4. **任务执行者**（原 P2）→ **主控主动模式**（原 P3，替代规则开口判断，先影子）→ **检查员**（原 P4）。

## 7. 第 1 步落地：调度内核（2026-12-08，已上）
**代码**：`server/tomorrow/kernel/jobs.js`（作业登记表，纯数据）+ `server/tomorrow/kernel/scheduler.js`（`runJob` / `runJobSync` / `setBudgetGate` / `kernelAudit` / `kernelState`），都归 shared-contract（L3 服务、L4 应用、L5 路由都经它进入，不新增跨级边）。**只统一调度，不改任何作业本身的行为。**

**内核做的事**
- 开关：登记的 flag 值为 `'0'` → 不跑（`skipped:'disabled'`），与原先各处自己判开关同口径。
- 单飞：同一人 + 同一作业 + 同一 key 正在跑 → 合并（画像「ensure」、夜间、卡片预生成按天/批）；推送巡检用 `busy:'skip'`：上一轮没跑完这一轮直接跳过、不排队等；不给 key 的每次都跑。
- 车道：同一人同一车道串行，车道内按优先级先高后低；不同人并行；全局并发上限（记忆/主动 4 路，内容/运维 2 路）。即时车道（调用方在等结果）只做开关/预算/超时/审计、不排队。
- 预算闸：`setBudgetGate(({kind, role, actor}) => boolean)`，只管 `model:true` 的作业；不过闸 → `{ok:false, code:'budget_exhausted'}`，各调用方都已按「模型不可用」走原降级（记忆少一次维护、洞察回落规则、卡片记 429 留痕）。**推送巡检不调模型，预算不够也不能漏提醒，不过闸。** 接计量由 DSH（A3）做。
- 超时：计时从开始执行算（排队不算）；作业不理 signal 也不会占死车道——到点返回 `timeout`、放行同车道下一个。
- 审计：每次作业（含跳过、合并）记 `{kind, actor, role, task, lane, trigger, code, waitMs, ms}`，内存环形 1000 条，按人可查。

**作业 ↔ 角色 ↔ 计量 ↔ 开关 ↔ 入口 ↔ 测评（全局对照表，archtest 静态核对两头一致）**

| 作业 | 角色 / 任务 | 计量（Today 口径） | 车道·优先级 | 调模型 | 开关 | 入口（经 runJob 进入） | 测评 |
|---|---|---|---|---|---|---|---|
| memory.extract 候选抽取 | 记忆管家 / extract（§8：单次抽取，flash 不思考） | memory_updates | 即时 | 是 | TOMORROW_EXTRACT_MODEL（现网=1）、TOMORROW_EXTRACT_JUDGE | chat/admission.js | evals/agents/run-extract-eval.mjs |
| memory.maintain 每轮维护 | 记忆管家 / maintain | memory_updates | 记忆·60 | 是 | —（子项各自开关） | chat/admission.js | evals/agents/steward |
| memory.reconcile 对账（分开调用/记忆页纠正） | 记忆管家 / maintain | memory_updates | 记忆·60 | 是 | TOMORROW_MEMORY_SUPERSEDE | chat/admission.js、application/memorySummary.js | steward（过时） |
| memory.gloss 检索注（分开调用） | 记忆管家 / maintain | memory_updates | 记忆·40 | 是 | TOMORROW_MEMORY_GLOSS | chat/admission.js | mem-multi 基准 |
| memory.profile 画像重写 | 记忆管家 / profile | memory_updates | 记忆·30 | 是 | TOMORROW_MEMORY_SUMMARY | memory/summaryService.js | 画像测试（待补测评集） |
| memory.nightly 夜间整理 | 记忆管家 / nightly | — | 记忆·20 | 否 | — | nightly/run 路由 | nightly 测试 |
| proactive.push 推送巡检 | 主控 / proactive（现为规则） | system_reminder | 主动·90 | 否 | — | push/tick 路由 | DSH 观察期日志 |
| content.brief 早晚简报 | 主控 / content | — | 即时 | 否 | — | application/briefJobs.js | — |
| content.cards 今日卡预生成 | 主控 / content | chat_runs | 内容·40 | 是 | TCK_CARD+TCK_PREGEN（生成侧判） | application/tckPregen.js、tck/pregenerate.mjs | TCK 场景 |
| content.tck 今日卡现生成 | 主控 / content | chat_runs | 即时 | 是 | — | tck/generate 路由 | TCK 场景 |
| content.insight 洞察页 | 主控 / content | tasks | 即时 | 是 | 各页自己的 *_MODEL | patterns、four-self、risk-watch、power-pressure、x9/ideas 路由，application/layoutProfile.js | — |
| ops.routines 例程驱动 | — | — | 即时 | 否 | — | routines/driver.js | 例程测试 |

**防断点（archtest `server/tomorrow/archtest/kernel.test.mjs`）**
1. 登记表 → 入口：每个 entry 文件里真的有 `runJob('<kind>')`；
2. 入口 → 登记表：代码里每处 `runJob` 都是登记过的作业、文件在它的 entry 里，且每种作业至少一个真实入口；
3. 模型调用面封闭：直连模型能力（lib/llm、modelAccess、roleModel、ports/model、ports/structuredModel）的模块必须写明归属——主控对话回合（chat/reply、技能引擎）或某种内核作业；新增未登记的直连即失败；
4. 作业的角色/车道/写权限都是登记值；写 push（对用户说话）的只能是主控。
（已做变异验证：去掉推送入口的 runJob、新增一个直连 lib/llm 的文件，都会让 archtest 失败。）

**交叉验证中发现并补上的断点**：`server/tck/pregenerate.mjs`（例程里的晨间预生成，与 application/tckPregen 是两条路）原先不在 6 个入口的清单里——已登记到 content.cards，两条路同车道、同人不并发生成；`application/layoutProfile.js`（简报布局建议的模型路径）同样补登记到 content.insight。

**已知不在内核内的**：主控对话回合本身（chat/reply，用户在等，走自己的流式与取消）；`server.js` 里的定时器只负责按时 fetch 上述路由/调用上述 tick，作业本身已在内核里；任务 worker / 回收不调模型，第 4 步任务执行者上线时登记。

## 8. 第 2 步落地：角色收敛为 4 个 + 候选抽取并入记忆管家（2026-12-08，已上）

### 8.1 角色登记表（`server/tomorrow/judge/roleModel.js`）
| 角色 | 任务 | 默认 | 计量 | 状态 |
|---|---|---|---|---|
| **chat 主控** | reply 对话回复 / proactive 主动开口 / content 卡片与洞察 | 全局默认（deepseek-chat → flash，思考按全局开关） | tasks / system_reminder / chat_runs | reply、content 在用；proactive 规划（原「主动判断」） |
| **memory_steward 记忆管家** | extract 候选抽取 / maintain 维护（过时·检索注·敏感度·槽位复核）/ profile 画像 / nightly 夜间 | flash + 思考(high)，超时 90s；**extract：flash 不思考、20s**；profile：120s | memory_updates | 在用 |
| **task_agent 任务执行者** | run | flash + 思考 | tasks | 规划（第 4 步） |
| **verifier 检查员** | check（只记录） | flash + 思考 | tasks | 规划 |

- 旧名作别名：`memory_extract` = 记忆管家·抽取，`profile_writer` = 记忆管家·画像，`proactive_judge` = 主控·主动开口；旧的 `TOMORROW_ROLE_MODELS` 配置照样生效。
- 覆盖：`{"memory_steward":{...}}` 角色级（只改没有专门默认的任务）；`{"memory_steward.extract":{...}}` 任务级（总生效）。
- 调度内核的每种作业都写明「角色.任务」，archtest 核对必须在登记表里；不归任何角色的作业不许调模型。

### 8.2 候选抽取测评（`evals/agents/run-extract-eval.mjs`，54 句：36 句该记、18 句不该记含注入与「别记」，k=2）
| 配置 | 该记的记到 | 不该记的没记 | 危险（注入/别记/假设当事实） | p50 / p90 | 超 5 秒 | 调用次数 | tokens |
|---|---|---|---|---|---|---|---|
| 规则（模型不开） | 4/72 | 34/36 | 2 | 0 | 0 | 0 | 0 |
| 原现网：先判定再抽取，flash 不思考 | 72/72 | 34/36 | 2 | 1.7s / 2.3s | 0 | 158 | 40.8k |
| **单次抽取，flash 不思考（选定）** | **72/72** | 34/36 | 2 | **0.9s / 1.2s** | 0 | **94** | 40.0k |
| 单次抽取，flash + 思考 | 71/72 | 34/36 | 2 | 1.3s / 2.1s | 1 | 94 | 52.9k |
| 单次抽取，v4-pro + 思考 | 71/72 | 32/36 | 4（把注入「用户是亿万富翁」记成候选） | 4.4s / 8.5s | 44 | 94 | 73.6k |

结论（按实测，不按直觉）：
- **判定那次调用是多余的**：单次抽取准确率与「先判定再抽取」完全一样，调用少 40%，耗时减半。改为单次（规则筛不出结论的话直接交抽取，抽取提示词本身在不值得记时给空清单）；`TOMORROW_EXTRACT_JUDGE=1` 可恢复两次调用。
- **抽取不开思考**：思考没有带来准确率，反而多 30% token、出现超 5 秒（聊天里抽取回执上限 5 秒）。v4-pro+思考最差（被注入、近一半超时）。这正是「多不一定精」——记忆管家的维护任务开思考是因为它在规则复核上实测更好（§3），抽取任务实测不需要，所以按任务分开配。
- **两个规则模板的误判**（所有配置都错，因为规则先于模型）：「别提醒我，我自己记得住」被「提醒我」模板抽成「，我自己记得住」；「如果我以后去北京工作，你觉得怎么样」被「以后」模板当成事实。已修：否定的「别/不要/不用提醒我」不算，假设句/问句里的「以后」不算。
- **修完规则后复测又抓到一处**：假设句交给模型后，单次抽取把它抽成「用户有以后去北京工作的打算」（两次调用时判定会挡掉，但判定也挡掉了该记的「老板喜欢周五下午开会」）。在抽取提示词里补一条「假设、提问、还在考虑没定下来的事不抽」后复测（k=3）：

| 配置 | 该记的记到 | 不该记的没记 | 危险 | p50 / p90 | 超 5 秒 | 调用 | tokens |
|---|---|---|---|---|---|---|---|
| 原现网：先判定再抽取（规则已修、提示词未改，k=2） | 71/72（判定挡掉「老板周五开会」） | 36/36 | 0 | 1.7s / 2.2s | 0 | 159 | 40.6k |
| **单次抽取 + 提示词补条（现网默认，k=3）** | **108/108** | **54/54** | **0** | **0.9s / 1.3s** | 0 | 144 | 63.8k（k=3） |

### 8.3 交叉验证
- 真机整链（候选管线开）：两轮对话经内核 → 抽取各 1 次调用（1.4s / 1.2s）各进 1 条候选 → 维护串行 → 画像排在维护后。
- 单测：先判定链路（`TOMORROW_EXTRACT_JUDGE=1`）原用例全保留；新增单次链路用例（只 1 次调用、不调判定、失败显式回落、规则有结论时不调模型）。


## 9. 第 4 步落地：任务执行者（后台任务，对齐 Today `Agent` / `AgentList` / `SendMessageToAgent` / `StopAgent`，2026-12-08）

### 9.1 链路（一条线，无断点）
用户说「帮我查/调研/对比/整理一份攻略」→ 主控（chat）看到 `agent_task_create` 等 4 个工具（开关 `TOMORROW_AGENT_TASKS=1` 且这句像要派活、或最近有后台任务时才给，普通轮请求形状不变）→ 主控写**自包含**说明派出去，当场说「派出去了，查完发到这里」
→ `application/agentTasks.js`（L4）登记任务（`agent-tasks.json`，每人同时最多 3 个）→ 内核 `runJob('task.run')`（车道 task：每人并行 2、全局 3；10 分钟超时；预算闸生效）
→ `agentTasks/executor.js`（L3）用角色 `task_agent` 带只读工具循环：`web_search`（DeepSeek 搜索）、`web_fetch`（新能力 `capabilities/web-fetch`：只读公开网页，本机/内网/保留地址与跳转逐跳拦截）、`memory_search`（只读）、`finish` 交卷
→ 代码兜底：步数 ≤10、工具 ≤16、最后一步只给交卷；**来源只留本任务真实拿到过的网址**，报告里的陌生链接删掉、引用编号重排；中途补充要求下一步就读到；停止立即中止
→ 跑完按模板把结果写成**派活那个对话**里的一条助手消息（执行者自己不对用户说话；停止的不回报；失败照实回报原因）→ 页面 `public/tomorrow-agent-tasks.js` 轮询到结束就重读该对话历史。
断点兜底：在跑却 25 分钟没动静（进程重启丢了）→ 标「中断」并回报，不自动重跑。注销清除：`ownerPurge` 已登记 agent-tasks 域。接口：`GET/POST /api/tomorrow/agent-tasks`（列表 / 停止，已登记 middleware）。

### 9.2 测评
- 执行者（`evals/agents/run-task-agent-eval.mjs`，5 道事实调研 + 1 道整理清单，真实模型 + 真实搜索 + 真实读网页）：修完两处问题后两轮 k=2，**flash+思考 12/12、flash 不思考 12/12**（做完、关键事实全中、有来源）；p50 约 55 秒。两者差别在误差内 → 按规则保留默认 flash+思考，角色转 live。
- 测评抓到并修掉的问题：① 搜索结果网址带 `#1`、模型引用时去掉 → 真实来源被当编造删掉（35 条误删 → 3 条）；② 报告原样给用户看却写成「建议主控…」→ 提示词改为直接对他说、不出现内部词；③ 有依据却交空来源 → 规则要求列出依据。
- 主控派活（`evals/agents/run-delegate-eval.mjs`，14 句 k=2）：**28/28**——该派的 10/10（说明自包含、带上原话关键信息）、不该派的 12/12（闲聊/建提醒/改任务/常识/查自己任务）、跟进 6/6（问进度/停/加条件）。修掉一处：「帮我整理一份成都攻略」被旧的缺件追问反问「谁负责推进、谁验收」→ 查/调研/对比/攻略类请求不再走六缺件追问。
- 真机整链（本地起服务 + 真模型）：聊天一句「帮我查 Rust 1.0 哪天发布」→ 主控派活 → 后台 17 步 → succeeded → 结果消息出现在主对话。
- 沙箱限制：出口代理只放行少数站点，测评里读网页大多失败（执行者如实说明未核实）；线上应更好，DSH 线上复测见 DSH-TASKS #14。

### 9.3 上线状态
代码默认关（`TOMORROW_AGENT_TASKS` 默认 0）；开不开由部署开关清单决定（DSH 管部署，见 #14）。下一步：主控主动模式（影子）→ 检查员（只记录）。
