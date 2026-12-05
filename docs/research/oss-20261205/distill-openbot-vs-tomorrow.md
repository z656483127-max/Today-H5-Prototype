# OpenBot 双仓机制蒸馏 · 对照 Tomorrow 可复用点

> 性质：只读调研（web_fetch GitHub README / 源码结构 / docs），未改任何本地代码。
> 日期：2026-12-05 · 调研对象：
> ① [nightly-labs/openbot](https://github.com/nightly-labs/openbot)（14.4k★，PolyForm Noncommercial，Electron+SolidJS+Bun+SQLite，local-first 桌面）
> ② [CopilotKit/OpenBot](https://github.com/CopilotKit/OpenBot)（14.7k★，MIT 模板 + CopilotKit Intelligence 单独许可，React+Hono+PostgreSQL+K8s，自托管）
> 对照物：Tomorrow（Go/React 决策工作台）+ 本会话 DSH 运行态（lead + 内部 subagent + team_task 任务板 + workflow 扇出）+ DeepSeek API 接入规划。
> 口径注：任务书"Tomorrow 七刀"在本工作区无既有定义，本文按七个对比轴执行：架构 / 数据模型 / 记忆机制 / 判断路由 / 工具执行 / 任务调度 / 多 agent 协作与 DeepSeek 接入。

---

## 一、两仓速览

| 维度 | nightly-labs/openbot | CopilotKit/OpenBot |
| --- | --- | --- |
| 定位 | 单机/桌面：持久 AI 队友工作台，接各家 CLI（Codex/Claude/Grok/OpenCode/Gemini/Cursor/Cline/Kimi/Devin/Copilot/Mistral/Hermes） | 团队/企业：自托管 AI coworker 平台，any agent / any model / any tool |
| 核心抽象 | **ACP（Agent Client Protocol）进程适配器** + 本地 CLI 会话 | **AG-UI 端点即 Bot** + CopilotKit Intelligence（durable thread/记忆/学习/治理） |
| 存储 | SQLite 事件日志 + 读投影（projection_*），本地 `openbot.db` | PostgreSQL（agents/工作队列/审计/策略）+ Intelligence 独立服务 |
| 模型接入 | 每 provider 一适配器；支持自定义 OpenAI 兼容端点，自动探测 Ollama/LM Studio | `OPENAI_BASE_URL` 任意 OpenAI 兼容端点（**DeepSeek 可直接挂**）、ANTHROPIC/GOOGLE base URL、responses/chat 双 API 开关 |
| 执行环境 | 每 agent 一本地工作目录 + 共享目录 + 常驻内嵌浏览器 | 每 bot 一台容器化"电脑"（Chromium+shell+工作区），supervisor 管理 |
| 许可证 | PolyForm Noncommercial（0.1.11 及以前 Apache-2.0） | 模板 MIT；Intelligence 单独许可（本地免费个人版 / 生产需 license） |
| 安全基调 | 显式 danger-full-access 全放行（首启授权后不逐条确认） | 网关 fail-closed：resolve→策略→审计行→才执行；Cedar 策略；审批/接管 |

---

## 二、机制蒸馏（五个轴）

### 1. 架构：事件日志 + 投影，进程适配器 + 网关

- **nightly**：`src/backend` 全拥有 provider 适配器、持久化、消息调度、文件传输、浏览器宿主；Electron main 仅生命周期/安全/IPC。SQLite 为**唯一真相源（事件日志）+ 读投影**双结构；队列/会话/反应/附件索引全部落投影。agent 的 provider 会话是"绑定"（binding），换 provider（Codex→Claude）保持**同一条本地会话**，原生会话 ID 私有。
- **CopilotKit**：服务器网关是唯一入口（"The gateway is the only way in"）：①解析目标 ②评估策略 ③**先写审计行** ④才调电脑 ⑤失败再写一行。策略= Ceder（forbid 先于 permit、缺失即拒绝、不可评估即拒绝）。多副本共享库用 PG `LISTEN/NOTIFY` 广播事件（通知从来不是记录，收通知后重读行）。
- **复用点**：Tomorrow 已有 middleware/审计雏形，缺"审计先行、策略 fail-closed、网关单入口"三个硬约束；DSH 的 team_task 板本质已是事件板，缺读投影（列表每次全量读）。

### 2. 数据模型：队列行 + 幂等键 + 溯源列

- **nightly**：mailbox = 投递（delivery）表，**幂等键**覆盖重启重投；run 行在触发器前进先提交（崩溃恢复不丢 run）；传输文件带 `.openbot-transfer.json` 清单（属主/收件人/大小/SHA-256）；每 agent 一 workspace + `~/OpenBot/Shared` 共享区。
- **CopilotKit**：**work_items 一张表**同时服务"到期 routine 扫描"与"空闲电脑回收"：`select ... for update skip locked` 认领 + 按 DB 时钟计时租约 + 尝试上限；advisory lock 选唯一 leader 扫描。每个写请求带 `Idempotency-Key`（24h 内同键只执行一次）。审计行带 `initiator_kind`：person / routine / responsibility / memory / handoff / deployment / unknown——回答"**这动作发生时有没有人在场**"。
- **复用点**：work_items（skip-locked 认领 + 租约续期 + 尝试上限）可直接搬进 Tomorrow 的调度层；Idempotency-Key 对 DSH 任务板（防重复投递/重复完成）直接可用；initiator 列对应 Tomorrow 24h guardian"无人值守"审计诉求。

### 3. 记忆机制：分层记忆 + 人审闸门 + 后台批量复审

- **nightly**：每 agent 记忆（remember / search_memories / forget_memory 工具），注入顺序 = 稳定规则→profile→workspace→**记忆最后**；**后台记忆复审**：会话满 20 turn 或闲置 15 分钟触发，模型一次性回 add/update/forget JSON，经与手工工具相同的校验提交；复审还能沉淀"技能"（procedure+pitfalls）。上下文保护：换 provider 交接手写 32k 字预算（24k 近期 + 4k 摘录 + 2k 工作步 + 2k 指令）；自动压缩。
- **CopilotKit**：**人级记忆**（Intelligence 存内容+做召回排序）+ **OpenBot 表存出处**（来源/审核态/哪个 bot 形成）；**只有人审过的记忆才进 bot 上下文**；bot 形成的记忆默认只回给它自己；Intelligence 不可用时回退自建表，恢复后镜像回填。自动学习：Learning 容器 + routine 从已连 app（邮件等）抽事实，人确认后入记忆。
- **复用点**：对 Tomorrow E 跨会话记忆最关键的三件：①"人审闸门"（bot 自发记忆先待审，不直接污染判断上下文）②记忆选择预算（12k 字+按相关度排序）③后台复审批量 add/update/forget（把"记忆资产化"从会话内动作变成后台扫批）。

### 4. 判断路由：意图路由 + 四不变量交接协议

- **nightly**：聊天**不自动路由**，人选 agent；agent 之间用 `openbot.list_agents`（300 字简介/状态/排队数/waitingFor）+ `openbot.send_message`（带 expectsReply）。共享开发者指令即"协作协议"：先试完所有路径再拒单、找专家队友委派、**绝不把任务发回来源**、回复固定四行（Status/Result/Evidence/Unblock）、禁止确认式回声循环。channel = 一个任务 owner + 显式委派 + 共享历史 + Stop/Resume/Reassign/Archive/Restore。
- **CopilotKit**：消息未点名 bot 时**意图路由**从 roster 选，低置信度落到唯一 app 持有者；群聊中 `@Name` 显式移交。**handoff 协议**（最可借鉴部分）：`message_bot` 工具是普通授权（grant）；发问方**用四字段结构化提问**（任务/边界/好答案长什么样），拒绝自由文本转发；**四件事永远由部署端决定、模型不可自定**——①被寻址的是谁（按发起人可见的 roster，防枚举）②答案落在哪条会话（签名 run assertion）③谁在问（行戳）④链深（assertion，防 A→B→C→A 死循环）；被问 bot 在**自己的 scratch thread**跑，答案逐字写回提问会话、署被问 bot 的名；**失败的 hop 要"说出口"**（用尽尝试后明说没结果，杜绝"问了不回=慢"的不可区分）；hop 是**队列上认领的工作**（跨 pod 安全，租约随 run 续期）；`BOT_HANDOFF_MAX_DEPTH / MAX_PER_RUN` 封顶，超限拒绝而非截断。
- **复用点**：DSH 现状是"自由文本 send_message + lead 人工收集"，缺 ①结构化 ask ②部署端盖戳 ③防环深度 ④失败显式回执四件；照抄四不变量即可，无需引入新协议。意图路由（roster 兜底）可作为 Tomorrow 多 bot 版的最小版。

### 5. 工具执行：上下文收窄 + 审批注意力 + 人机接管

- **nightly**：工具目录 11 个直连工具 + 3 个发现工具（`tool_search`/`tool_describe`/`tool_call`）——**工具 schema 延迟加载控上下文**；注意力注册表统一承载提问/审批/浏览器接管卡片；busy-message 双模式（steer 插入进行中的 turn / queue 排队）；每 agent 任务上限（默认 4）与 lane（chat/task/channel/messaging/routine 各自车道）。
- **CopilotKit**：组件即生成式 UI（前端工具）；每 run 按**技能命中**收窄工具面（offer = grants ∩ skill_tools，写技能永远送不出工具）；>50 工具藏到 `search_tools` 后面（Chat Completions 128 工具上限的工程解）；审批三类审计事件（help_requested / control_taken / control_released），人接管期间 bot 动作**拒绝而非排队**；密钥永不进 transcript。
- **复用点**：Tomorrow 判断器 + DSH agent 的工具面会随 DeepSeek 接入膨胀，tool_search 延迟加载 + 技能收窄是现成答案；"人接管期间拒绝动作"是 24h guardian 的必须语义。

---

## 三、对照 Tomorrow 七刀 · 可复用点清单

> 判据：Tomorrow 现状（Go/React、判断层=「这条信息，对这个人，此刻，意味着什么」、24h guardian、DeepSeek SSE 直连 + mock 回退、DSH lead+subagent 团队、team_task 板）。

| # | 刀 | 可复用点 | 落点 | 优先级 |
| --- | --- | --- | --- | --- |
| 1 | 架构 | ①事件日志+读投影（DSH 任务板已有事件语义，补投影列表）②网关单入口：resolve→policy→审计先行→执行→失败补审③策略 fail-closed（forbid 先于 permit，不可评估=拒绝） | Tomorrow gateway 层 / middleware | P1 |
| 2 | 数据模型 | ①work_items 一表双用（skip-locked 认领 + DB 时钟租约 + 尝试上限 + advisory lock 选 leader）②每写带 Idempotency-Key③审计行 initiator_kind（person/routine/handoff/memory/deployment）——「有没有人在场」进审计 | Tomorrow 调度表 / 审计 schema | P1 |
| 3 | 记忆机制 | ①人审闸门：bot 自发记忆先待审，不进判断上下文②记忆出处+审核态+形成 bot 三列（可归因、可撤回）③后台批量复审（20 turn / 闲置触发，一次性 add/update/forget JSON）④记忆选择预算（~12k 字按相关度） | Tomorrow E 跨会话记忆（现为空壳） | P1 |
| 4 | 判断路由 | ①意图路由：无点名→roster 打分→低置信兜底持有者②handoff 四不变量：结构化 ask（任务/边界/好答案）、部署端盖戳（谁问/答落哪/寻址谁）、防环 depth 封顶、失败 hop 显式回执③绝不回发来源 + 禁回声循环（写成 agent 共享指令即可，零代码） | DSH send_message 语义增强 / Tomorrow 多 bot 路由 | P1（③当天可用） |
| 5 | 工具执行 | ①tool_search/tool_describe 延迟 schema（控 DeepSeek 上下文成本）②技能=指令收窄（offer = grants ∩ skill_tools）③人机接管期间动作拒绝而非排队④密钥不进 transcript + 审批卡片注册表 | Tomorrow LLMPort 工具面 / 24h guardian 交互 | P2 |
| 6 | 任务调度 | ①FIFO 队列 + 暂停/恢复/取消 + 崩溃安全（run 行先于 trigger 提交）②lane 化 + 每 agent 任务上限（默认 4）③busy-message steer/queue 双模式④routine 护栏：15 分钟地板 / 20 条上限 / 10 连败自停 | Tomorrow 24h guardian / keepalive；DSH team_task 加租约+尝试上限 | P1 |
| 7 | 协作+DeepSeek | ①**DeepSeek 直接挂 OpenAI 兼容端点**（OPENAI_BASE_URL→api.deepseek.com，chat/reasoner 即插即用）——我们 adapters/llm/deepseek 已同构，补齐 per-agent 模型/推理档位切换即可②修 lib/llm.js mock 静默回退（已判 P0）③quiet-turn 约定（routine_no_update）：无人等待的后台 run 不通知不刷屏④每 agent 独立模型+独立预算（倍率表已有，扩为 per-agent）⑤AG-UI 是中立协议：Tomorrow 的 agent 端点可后包装成 AG-UI 兼容，现阶段不必换 DSH 内部协议 | DeepSeek 接入规划 / DSH 任务板 / Tomorrow agent 接口 | P1（①②）/P3（⑤） |

**不可复用/风险（照抄会踩的坑）：**
1. **许可证**：nightly-labs 现版 PolyForm Noncommercial——机制可借鉴，代码不可进 Tomorrow 商业产品；CopilotKit 模板 MIT，但其核心价值（durable threads/记忆/学习）在单独许可的 Intelligence 里，自研替代成本被隐藏。
2. **重型电脑模型**：两仓都是"每 agent 一台电脑"（Chromium/容器/gVisor），Tomorrow 现阶段不需要；需要的是队列/交接/审计三个**轻量件**，勿把容器编排当核心。
3. **A2A 成本是结构性的**：每个 hop = 一次完整 agent run（可能唤醒一台机器）；封顶 depth/次数是必选项不是打磨项；DeepSeek 便宜也不能让 24h guardian 无上限扇出。
4. **自由文本转发是 A2A 第一失败源**（CopilotKit 原话：接收方猜错约束时会自信地答错而非失败）——Tomorrow 的 agent 间消息先定型化再放行。

**一句话结论**：两仓恰好是同一件事的两种答案——nightly 是"本地持久会话+队列+消息信箱"，CopilotKit 是"网关+审计+四不变量交接+意图路由"；Tomorrow 可直接拿走五件轻量机制（work_items 队列、幂等键、initiator 审计、记忆人审闸门、四不变量交接协议），DeepSeek 接入照 OpenAI 兼容端点路线零改造，**唯一不要照搬的是重型容器电脑与自由文本转发**。

## ⚠️ 交叉验证修正（2026-12-05，独立核验 10 条：8 属实/1 夸大/1 无法验证/0 错误）

| # | 原断言 | 修正 |
|---|---|---|
| 9 | "发问方用**四字段**结构化提问（任务/边界/好答案长什么样）" | ⚠️ **夸大（计数错误）**：原文只有**三项**——"The asking model names the task, anything that bounds it and what a good answer looks like"；作者把"四不变量（部署端决定）"与"结构化提问字段数"混了 |
| 补 | "换 provider 交接 32k 字预算"的四段拆分 | ⚠️ **无法验证**：查无出处 |
| 硬细节 | 20 turn/15min 记忆复审、12k 字选择预算、work_items 队列、initiator_kind、四不变量 | ✅ **属实**：源码/文档逐字证实（MEMORY_REVIEW_INTERVAL=20、MEMORY_REVIEW_IDLE_MS=15min、SEARCHABLE_CHARACTERS=12_000） |

**核验结论**：高保真（8/10 属实，硬细节全对）；唯一夸大是"四字段"计数，唯一无法证实是 32k 拆分。
