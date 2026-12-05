# OpenAI Agents SDK 及开源 Agent 架构模式 — 架构蒸馏报告（调研线：openai-agents-sdk）

> 调研对象：① [ksmin23/agent-pattern-examples](https://github.com/ksmin23/agent-pattern-examples)（六模式教程仓，MIT，源自官方 examples，钉死 commit `25af629`、PyPI `openai-agents[docker]==0.22.1`）
> ② [openai/openai-agents-python](https://github.com/openai/openai-agents-python)（官方 SDK，MIT）
> ③ [Yusra-Saleem/openai-agent-sdk](https://github.com/Yusra-Saleem/openai-agent-sdk)（多 agent 实现参考，MIT）
> 调研方式：**只读** web_fetch（GitHub README / 官方 docs 全量：running_agents、multi_agent、handoffs、guardrails、sessions、tracing、streaming、human_in_the_loop、agents；`src/agents/` 与 `src/agents/run_internal/` 目录树；③ 仓库 02_handoffs / 04_guardrails 实码）。**未改任何本地代码。**
> 日期：2026-12-05 · 用途：对照 Today 十板块（①采集 ②判断 ③分类 ④生成 ⑤存储 ⑥管理 ⑦Feed ⑧任务与工具执行 ⑨主动服务与语音 ⑩身份/计费/运维），判断"判断/分类以外的 agent 基础设施"能补哪根。

---

## 0. 口径校正（先说三处与任务书不一致的事实）

1. **六种模式不是 "single agent / handoffs / guardrails"**。repo 实际六模式是：**① Workflow planning ② Triage hand-off ③ Parallel execution ④ Retry or fallback ⑤ Evaluator-optimiser ⑥ Sandboxed agent**。single agent / handoffs / guardrails 是 SDK 的**原语**，不是这六模式的名字。前 5 个是"执行流"模式，第 6 个是"执行环境"模式（repo 自己这么分类）。
2. **③ 号仓库不是"生产级实现"**。README 自述 "15 production-grade implementations"，实测每个模块只有 **1 个 ~3KB 的 .py + 1 个 ~7KB 的 .md**（如 `02_handoffs/handoffs.py` 2870B、`04_guardrails/guardrails.py` 3165B），且用 Gemini 兼容端点跑（`OpenAIChatCompletionsModel(base_url=generativelanguage.googleapis.com)`，且 `tracing_disabled=True`）。它的价值是**"SDK 能力面清单"**（15 个模块 = 15 个 SDK 表面），不是可抄的工程实现。
3. **SDK 没有"判断层"和"分类层"**。它把"该由哪个 agent 处理"交给 LLM 自决（handoff）；把"输入/输出是否合规"交给 guardrail；把"对话历史"交给 session。**Today 的判断/分类恰好是 SDK 的空白区**——这不是 SDK 更强，是设计中心不同（见 §10）。

---

## 1. 整体设计（一句话 + 分层）

**一句话：SDK 的设计中心是"LLM 自主 + 框架只提供机制"——框架不决定做什么，只保证一个 turn 怎么安全地转、怎么被观测、怎么被暂停与恢复。**

```
应用层     Agent(instructions/tools/handoffs/guardrails/output_type)    ← 纯声明，无行为
驱动层     Runner.run / run_sync / run_streamed + RunConfig              ← 循环、预算、策略总闸
循环层     run_internal/run_loop.py(147KB) turn_preparation → turn_resolution(173KB)
           └ 一次 LLM 调用 = 一个 turn；turn 内裁决：final / handoff / tool_calls
执行层     tool_execution(111KB) / tool_planning(49KB) / tool_actions(43KB)
           guardrails(12KB) / approvals(3KB) / handoffs(目录)
状态层     RunResult ─(to_state)→ RunState ─(序列化)→ 恢复；Session 横向叠加
观测层     tracing/（Trace→Span，contextvar 当前栈）+ lifecycle hooks + stream_events
```

关键分层事实：**run.py(158KB) 只是门面，真正循环在 `run_internal/`**——`run_loop.py`、`turn_preparation.py`、`turn_resolution.py`、`tool_execution.py`、`session_persistence.py`(87KB)。**"一次 Runner.run = 一个逻辑 turn（可含多次 LLM 调用）"，这个 turn/step 词汇表是它最值得借的抽象。**

---

## 2. 核心抽象（9 个）

| 抽象 | 形状（实测/文档） | 作用 |
|---|---|---|
| **Agent** | dataclass：name/instructions(可函数)/prompt/handoff_description/handoffs/model/model_settings/tools/mcp_servers/input_guardrails/output_guardrails/output_type/hooks/tool_use_behavior/reset_tool_choice。`clone()` 用 `dataclasses.replace`（**浅拷贝，list 属性共享**，文档明示） | 纯声明；**agent 是"指令+工具+护栏"的命名容器**，不是进程 |
| **Runner** | 3 入口：`run` / `run_sync` / `run_streamed`；入参 input 可为 str / input items / **RunState** | 唯一驱动器；循环只在它里面 |
| **RunResult** | final_output + new_items + `last_agent` + `last_response_id` + `to_input_list()` + `to_state()` + interruptions | 一次 run 的完整产物；**同时是"下一轮输入的构造函数"** |
| **RunState** | 可 `to_json/to_string`，`from_json/from_string` 还原；含 approvals、usage、tool_input、nested resumptions、trace metadata | **可暂停/可持久化/可跨进程恢复的 run 快照**——审批与崩溃恢复的地基 |
| **Session** | Protocol 4 方法：`get_items(limit)` / `add_items` / `pop_item` / `clear_session` + `session_settings` | transcript 存储；**只存对话项，不存事实** |
| **Guardrail** | 函数 `(ctx, agent, input|output) → GuardrailFunctionOutput{tripwire_triggered, output_info}`；agent 级 + Tool 级（`ToolGuardrailFunctionOutput.allow()/.reject_content()`） | 三段式校验器；触发即 tripwire 异常 |
| **Handoff** | `handoff(agent, tool_name_override, on_handoff, input_type, input_filter, is_enabled, nest_handoff_history)`；**对 LLM 呈现为工具 `transfer_to_<agent>`** | 控制权移交（换 agent，不是调工具） |
| **Tool** | 谱系：function_tool / `Agent.as_tool()` / hosted(WebSearch·FileSearch·HostedMCP·CodeInterpreter·ImageGeneration) / builtin-exec(Computer·Shell·ApplyPatch·LocalShell) / MCP | 能力面；不同谱系走**不同管线**（见 §7） |
| **Trace/Span** | Trace{workflow_name, trace_id`trace_<32alnum>`, group_id, metadata}；Span{started_at, ended_at, trace_id, parent_id, span_data} | 观测单元 |

---

## 3. 关键数据流：一次 `Runner.run` 的时序

```
Runner.run(agent, input, run_config, session)
 ├─ 0. run 级 trace / task_span 开启；session.get_items(limit) 取历史
 ├─ 1. 组装 model input = session history ⊕ new input
 │     └ 钩子①session_input_callback(history, new_input)  ← 合并策略
 │     └ 钩子②call_model_input_filter(ModelInputData)      ← 最后一刻改写（裁剪/注入/脱敏）
 ├─ 2. input guardrails（仅 chain 首个 agent）：parallel(默认) 或 blocking
 │     └ tripwire → InputGuardrailTripwireTriggered，run 结束（blocking 模式下模型从未启动）
 ├─ 3. turn 开始（turn_span）：
 │   ├ 3.1 调 LLM（generation_span）→ 输出被裁决为三类之一：
 │   │      (a) final output：有目标类型的文本 且 无 tool call   → 循环结束
 │   │      (b) handoff 请求（模型调 transfer_to_X）           → 换 current_agent + 换 input，重跑
 │   │      (c) tool calls                                    → 执行工具、追加结果、重跑
 │   └ 3.2 turn 数 > max_turns → MaxTurnsExceeded（可 error_handlers['max_turns'] 兜成受控输出）
 ├─ 4. tool 执行管线（每个 call）：审批判定 → tool input guardrail → 执行 → tool output guardrail
 │     └ 需审批且无既有决定 → 挂起到 result.interruptions（不抛错，run 停在可恢复态）
 ├─ 5. 终止裁决（turn_resolution）：final? 还是再转一轮
 ├─ 6. output guardrails（仅产出 final output 的 agent）→ tripwire 拒绝候选输出
 │     └ **副作用语义**：session 仍持久化已完成的 tool call/output + 重放所需 reasoning，
 │        但**排除被拒的 final output**（见 §6 落地件①）
 └─ 7. session.add_items(...)；trace flush（或 flush_traces() 强刷）
```

**三条容易被忽略的顺序语义**（都是可直接搬的工程契约）：
- **handoff 在 tool call 之前被识别**（文档裁决顺序 final → handoff → tool calls），且 handoff **走独立 pipeline，不受 tool guardrail 约束**（官方明示："Handoffs run through the handoff pipeline rather than the function-tool pipeline"）。
- **审批与 tool input guardrail 的默认顺序是"先审批、后校验"**；要"先校验、再让人看"必须显式 `ToolExecutionConfig(pre_approval_tool_input_guardrails=True)`，且通过后**再校验一次**（时间敏感检查防漂移）。
- **流式 run 在最后一个 token 之后还没结束**：session 持久化、审批记账、history 压缩都在 `stream_events()` 迭代器结束前完成；`is_complete` 才是终态。

---

## 4. 事件与插件机制（三层，互相独立）

| 层 | 机制 | 形状 | 特性 |
|---|---|---|---|
| **流式事件**（给 UI） | `stream_events()` 三类事件 | ① `raw_response_event`（原始 API 事件，如 text delta）② `run_item_stream_event`（语义级：`message_output_created` / `tool_called` / `tool_output` / `handoff_requested` / `handoff_occured`（故意拼错保兼容）/ `reasoning_item_created` / `mcp_approval_requested` / `tool_search_*`）③ `agent_updated_stream_event{new_agent}` | **只有 handoff_requested、不重复发 tool_called**；取消有 `cancel()` 和 `cancel(mode="after_turn")` 两档；消费者提前 break **不会**停 run，必须显式 cancel + 消费清理流 |
| **生命周期钩子**（给业务） | `RunHooks`（全局）/ `AgentHooks`（绑 agent 实例） | on_agent_start/end、on_llm_start/end、on_tool_start/end、on_handoff | 两级作用域；钩子拿 `RunContextWrapper`（tool 钩子给 `ToolContext` 带 tool_call_id） |
| **Tracing**（给运维） | TraceProvider → BatchTraceProcessor → BackendSpanExporter；`add_trace_processor`(并联) / `set_trace_processors`(替换) / `flush_traces()` | **默认 span 谱系**：task → turn → agent → generation / function / guardrail / handoff / transcription / speech(+speech_group)；`include_task_and_turn_spans=False` 可压平 | **contextvar 维护"当前 trace/当前 span"** → 并发天然安全、无需手工传 parent；`trace_include_sensitive_data`（默认 True）可关掉 generation/function 的输入输出 |

**事件机制里最重要的一条架构教训（可直接用于 Today 的 event journal）**：
> 文档明示 "**Trace processors 是独立观察者**"：默认 provider 吞掉单个 processor 的异常并继续调用其它 processor；**"先注册一个脱敏 processor、再注册 exporter"不构成保护**——脱敏失败时 exporter 照样收原始数据。要保证"先脱敏后外发"必须 `set_trace_processors()` 把脱敏与投递放进**同一个应用自有 exporter 内部**，且失败即丢弃整批（日志不含 payload/异常文本/栈）。
> 这正是"多处理器旁路"的通用陷阵：**旁路处理器不能承担主链路的安全职责。**

---

## 5. 记忆与会话（SDK 只做 transcript，不做事实）

### 5.1 四种状态携带策略（互斥，文档明确警告不要混用）

| 策略 | 状态在哪 | 下一轮传什么 | 适用 |
|---|---|---|---|
| `result.to_input_list()` | 应用内存 | 全量 list + 新消息 | 小会话、完全手工控制、任意 provider |
| `session` | 你的存储 + SDK | 同一 session（或同 ID 同后端实例） | 持久会话、可恢复 run |
| `conversation_id` | OpenAI Conversations API | 只传新 turn | 跨 worker/服务共享命名会话 |
| `previous_response_id` | OpenAI Responses API | `result.last_response_id` + 新 turn | 最轻的续链 |

**硬约束**：`session` 不能与 `conversation_id` / `previous_response_id` / `auto_previous_response_id` 同 run 使用（SDK 会在本地 session 模式下尽力回滚已持久化 item 以免重复）。
**这就是一个明确的设计决策点**：Today 目前是纯客户端托管历史；若将来要接服务端托管，必须**每个会话只选一种**。

### 5.2 Session 抽象的三个高价值细节

1. **`pop_item()` 可撤回**——文档给的正是"用户说错了/要改问题"场景：pop assistant → pop user → 重问。这是我们"记错了→correctFact"在**会话层**的同构物。
2. **`SessionSettings(limit=N)` 限取 + `session_input_callback(history, new_input)` 控合并**——两件事分开：取多少 vs 怎么拼。再往外还有 `call_model_input_filter` 做"进模型前最后一刀"（裁剪/脱敏/注入系统提示）。
3. **信任边界显式声明**（罕见但正确）：`SQLiteSession` 不校验行、不检测外部改/删/重排/重放；**`session_id` 只选择历史，不认证用户、不授权访问**；`EncryptedSession` 只加密、**不校验完整性与顺序**。要防篡改只能换存储控制或自实现 Session。

### 5.3 会话维护的厂牌谱

后端 10 种（SQLite / AsyncSQLite / Redis / SQLAlchemy / MongoDB / Dapr / OpenAI Conversations / ResponsesCompaction / AdvancedSQLite / Encrypted）。两个值得注意的：
- **`OpenAIResponsesCompactionSession`**：每 turn 后按阈值自动压缩历史；**压缩会阻塞流式**（要等 clear+rewrite 完成才认为 run 结束）；用 wrapper generation 防"压缩期间另一个 run 改了历史"（stale 压缩直接跳过）；替换失败会尝试恢复旧历史再抛原异常。
- **`AdvancedSQLiteSession`**：**从第 N 个 turn 分叉**（conversation branching）+ 用量统计入库 → 对应"同一次对话的多个候选分支"，正是 parallel/评估器模式的落地件。

### 5.4 与 Today 的关系（重要）

- SDK `Session` = **turn 项（user/assistant/tool call/tool output）流水**；
- Today `convos/记忆` = **事实层（候选→确认→正式，certainty/CAS/profile）**；
- **两层不同，SDK 没有事实层**（没有任何 fact/certainty/taboo/profile 概念，memory 模块只是 Session 的一种实现）。所以：**会话层可借，记忆事实层不可借、也无需借**。

---

## 6. 工具执行（谱系 → 管线 → 策略开关）

### 6.1 谱系差异是硬约束（不是配置问题）

| 谱系 | 走 function-tool 管线？ | 可加 tool guardrail？ | 可 needs_approval？ |
|---|---|---|---|
| `function_tool` / `@tool` | ✅ | ✅ | ✅ |
| `Agent.as_tool()` | ✅（嵌套 run） | ❌ 不暴露 tool-guardrail 选项 | ✅（`needs_approval=`） |
| hosted（WebSearch/FileSearch/HostedMCP/CodeInterpreter/ImageGeneration） | ❌ | ❌ | 仅 HostedMCP（`require_approval: always/never`） |
| builtin-exec（Computer/Shell/ApplyPatch/LocalShell） | ❌ | ❌ | Shell/ApplyPatch ✅（默认 `needs_approval=False`，opt-in） |
| 本地 MCP server | ✅ | ✅（SDK 把 guardrail 列表套到该 server 每个工具） | ✅（`require_approval`） |
| **handoff** | ❌（独立 pipeline） | ❌（文档明示） | ❌ |

### 6.2 四个"该分别管"的旋钮（容易混，SDK 特意拆开）

1. `ModelSettings.parallel_tool_calls` —— **模型**能不能一次吐多个 tool call；
2. `ToolExecutionConfig.max_function_tool_concurrency` —— **SDK** 实际并发跑几个本地 function tool（默认 None = 全跑）；
3. `Agent.tool_use_behavior` —— 工具结果怎么收：`run_llm_again`(默认) / `stop_on_first_tool` / `StopAtTools([...])` / 自定义 `ToolsToFinalOutputFunction`；
4. `Agent.reset_tool_choice`(默认 True) —— 工具调用后把 `tool_choice` 复位成 auto，**防无限工具环**（这是"循环安全"的关键一行配置）。

### 6.3 错误面（可观测 + 可自救，双档）

- `tool_not_found_behavior`：默认抛 `ModelBehaviorError`（fail-closed）；`"return_error_to_model"` 则把错误作为 `function_call_output` 回喂、让模型换工具（fail-soft/自救）。**默认是抛错——这一点与 Today 纪律一致。**
- `tool_error_formatter(ToolErrorFormatterArgs{kind, tool_type, tool_name, call_id, default_message, run_context})`：可自定义回给模型的话术，`kind` 至少含 `approval_rejected` / `tool_not_found`。
- `tool_name_collision_policy`：默认 `"warn"`，可选 `"error"`（模型调用前就 UserError）。

### 6.4 审批（human-in-the-loop）—— 与"循环/状态"强耦合的一套

- 声明：`needs_approval=True` 或 `async def f(ctx, params, call_id) -> bool`。
- **fail-closed 铁律**：参数"无法安全检查"时（缺失/空/纯空白/非法 JSON/合法 JSON 但不是对象/含 NaN·Infinity）→ **不调用判定函数，一律转人工审批**。
- 暂停而非阻塞：run 停下来 → `result.interruptions`（`ToolApprovalItem{agent.name, tool_name, arguments}`）→ `result.to_state()` → `state.approve()/reject()` → `Runner.run(agent, state)` 恢复（**恢复用顶层 agent**，嵌套 as_tool 的审批也在外层 RunState 上处理）。
- 作用域：per-call（绑 call_id）vs `always_approve=True`（粘性，绑工具身份）；
  - function tool 的粘性决定**绑 agent**；
  - **Shell/ApplyPatch 的粘性决定不绑 agent**（同名同类型即共享）——文档专门发警告：换执行权限时要新建 `RunContextWrapper`，或只用 per-call 决定。
- 超时/串行化：每次审批都是**幂等消费一个待办**；`RunState` 里含 tool 参数 → 文档要求"快照只从可信存储反序列化；鉴权、授权、校验决策 id、原子消费防重放"。
- 崩溃语义（诚实且重要）：**审批通过 ≠ 恰好一次执行**；外部副作用要靠**目标端幂等键**，无法幂等就**先对账再重试**，对不上就记 unknown 禁止自动重放。

---

## 7. 多 agent 协作（两条路 + 一个决策表）

**官方立场：LLM 编排 vs 代码编排是两条路，可混用。** 代码编排的四种形态文档也给了：结构化输出分类→选下一个 agent；链式（研究→提纲→正文→评审→改进）；`while` 评估-改进；`asyncio.gather` 并行。

| 维度 | **Agents as tools**（`Agent.as_tool()`） | **Handoffs** |
|---|---|---|
| 控制权 | 管理者**始终持有**，专家只交结果 | 专家**接管本轮剩余部分** |
| 用户可见 | 管理者叙述/汇总 | 专家直接回复用户 |
| 指令切换 | 不切（管理者指令不变） | **换 active agent**（instructions/model/tools 全换） |
| 何时用 | 专家做有界子任务、要统一裁决/统一护栏 | 路由本身是流程的一部分 |
| 可组合 | 可 | 可（triage 后专家再 as_tool 调别人） |

**Handoff 机制的 6 个细节（官方明示）**：
1. 对 LLM 暴露为工具 `transfer_to_<agent>`；`handoff_description` 会拼进默认描述。
2. `input_type` = **模型在 handoff 时决定的元数据**（reason/priority/language），只喂 `on_handoff`，**不替换下一 agent 主输入、不能选不同目的地**（要选目的地就注册多个 handoff 让模型挑）。
3. `is_enabled` 在"准备可用 handoff"时求值（**早于模型返回参数**）→ **不能用它做参数级授权**；参数级授权必须在 `on_handoff` 开头做，失败要 raise（返回则继续转移）。
4. `input_filter(HandoffInputData{input_history, pre_handoff_items, new_items, input_items, run_context})` 控下一 agent 看到什么；`agents.extensions.handoff_filters.remove_all_tools` 是现成件（**但只删结构化 tool 项，不脱敏已进普通消息/摘要的 tool 参数**）。
5. `nest_handoff_history`（beta，默认关）：把历史压成有序的 `<CONVERSATION HISTORY>` 摘要段 + 原位保留无损消息；**明确声明"不脱敏"**——tool 参数/output 可能留在摘要里。服务端托管会话（conversation_id/previous_response_id）**不支持** handoff input filter。
6. 作用域：**handoffs 不离开同一个 run**；input guardrail 只跑链首 agent、output guardrail 只跑产出 final 的 agent——所以"每次专家调用都要校验"必须用 **tool guardrails**，不能靠 agent 级护栏。

---

## 8. 六种架构模式：核心流 / 适用场景 / Today 映射

| # | 模式（repo 原文） | 核心流（官方 examples 源） | 适用场景 | Today 对应 |
|---|---|---|---|---|
| 1 | **Workflow planning** | 搜索计划 → 并行检索 → 汇总报告（`research_bot/manager.py`） | 开放式多步任务、需要"先规划后执行"、子任务可并行 | ⑧ 任务执行：`planService` 有 plan，但执行器是 `runOne` 单步；**缺"计划编排器"** |
| 2 | **Triage hand-off** | 输入语言判定 → 委派专家 agent（`routing.py`） | 明确分域、专家 prompt 需专精、路由本身是流程一环 | ③ `intentRouter` 的同类，但**我们是正则前置、单 agent 续跑**（见 §9.2） |
| 3 | **Parallel execution** | 生成 3 个候选 → 选优（`parallelization.py`） | 质量优先于成本、可比较选优、子任务独立 | ④ 生成是"单稿"；`AdvancedSQLiteSession` 的分叉思路可补"多候选" |
| 4 | **Retry or fallback** | 错误判定 → 退避 → 重试（`basic/retry.py`） | 瞬时错误、外部依赖抖动 | ⑩ 稳定性 / 模型网关；**该 repo 备份模型切换未实现**（README 自认） |
| 5 | **Evaluator-optimiser** | 草稿 → 评估 → 反馈 → 迭代（`llm_as_a_judge.py`） | 有可判定质量标准、需迭代收敛 | ② 判断层有 judge4，但缺"改进回路"（evals 是离线集，不是在线 loop） |
| 6 | **Sandboxed agent** | 准备文件 → 建沙箱 → shell 调查 → 应答（`sandbox/basic.py`，Docker/Modal） | 需执行不可信代码/文件、要资源隔离 | ⑧ 工具执行；**Today 无沙箱**，且"清单外对外写故意无执行器"是更保守的等价物 |

> 注：repo 自述"前 5 个是执行流模式，第 6 个是执行环境模式"；"状态保活/恢复超出本示例范围"是 README 明写的范围边界。

---

## 9. 三处深挖（与 Today 直接对撞）

### 9.1 Agent 循环：SDK 的"循环"其实只有 3 条规则 + 1 个计数器

- 规则：**(a) 有目标类型文本且无 tool call → 终**；(b) 请求 handoff → 换 agent 重跑；(c) 有 tool call → 跑工具、追加结果、重跑。
- 计数器：`max_turns`（每个 LLM 调用算一个 turn），超限抛 `MaxTurnsExceeded`；可 `max_turns=None` 关闭，也可用 `error_handlers["max_turns"]` 兜成受控输出（`RunErrorHandlerResult(include_in_history=False)` 还能选择"不入历史/不落 session"）。
- 其他三条"兜底出口"：`invalid_final_output`（结构化输出不合 schema → 应用级 fallback，**不重试模型、不重放工具副作用**）、`model_refusal`（模型拒答 → 应用 fallback）。
- **Today 的现状**：chat 链路是 `prepareReply → 条件开工具 → 模型 → 回复`，任务链路是 `confirmRun → runOne`，简报是 `briefJobs` —— **每条链自己写"什么时候停、停在哪、失败怎么办"，没有共享的 turn 语义与计数器**。SDK 能补的正是"**把终止判定显式化 + turn 计数 + 三种兜底出口**"这三件，而不是"帮我们决定做什么"。

### 9.2 Handoffs vs 我们的 intentRouter：**不是同一层，不能互相替代**

| 维度 | Today `intentRouter.js` | SDK Handoff |
|---|---|---|
| 时机 | **模型调用之前**（pre-model） | **模型输出之后**（post-model：模型主动调 `transfer_to_X`） |
| 判定者 | **正则/规则**（`TASK_EXPLICIT_RE` 等；`intentRouter.js:84-99` 四类 + `ask`） | **LLM** |
| 结果 | 返回 `{intent, reasonCode, reason}`；决定**同一 agent 的 tool 开关与引导语**（`reply.js:186 routeIntent`） | **换 active agent**（instructions/model/tools 全换），控制权移交 |
| 失败模式 | 歧义 → `ask` 反问，**不叫模型**（`ak7-ask-time-only`） | 模型可能永不 handoff（提示词工程问题）或乱 handoff（无确定性兜底） |
| 可解释 | 每次返回 `reasonCode`（可审计、可测） | 只有 trace 里的 `handoff_span` + prompt |
| 成本 | 零 token | 多一次 LLM 决策 |

**结论**：intentRouter 是"**便宜的确定性前置闸**"，handoff 是"**贵的语义后置委派**"。二者的正确关系是**串联**，不是替换：
```
输入 → intentRouter(确定性、可解释、歧义即问、零 token)   ← 我们的护城河，保留
        └ 若 intent=document/task 且模型自认需专精 → 允许 handoff 到专家 agent（换指令集）
```
Today 现在真正缺的不是"路由"，而是 **Agent 作为一等公民**（name/instructions/model/tools 可切换）——没有它，handoff 无处可去，只能把"专家"写成工具（现状：`tools.js` 白名单 `generate_document/visual/task_create/ask_user` 就是"agents as tools 但专家不是 agent"）。**这决定了 handoff 是"半根"（要投入建 agent 抽象），而循环/护栏/可观测是"整根"（可直接补）。**

### 9.3 Guardrails vs 我们的 fail-soft / fail-closed / 审批：**SDK 把三种策略做成了显式参数，我们散落在各模块**

| SDK 机制 | 失败语义 | Today 现物 | 差距 |
|---|---|---|---|
| input guardrail `run_in_parallel=True`(默认) | **fail-soft**：先放模型跑，tripwire 再取消（可能已花 token、已产生副作用） | 无（chat 前无输入校验闸） | 缺"进模型前的可配置闸" |
| input guardrail `run_in_parallel=False` | **fail-closed**：模型根本不启动 | 无 | 缺 blocking 档（省钱/免副作用） |
| output guardrail tripwire | **拒绝候选输出，但保留已完成 tool call/output**（session 持久化排除被拒 final） | "判断只出建议 `executed:false`" 是同类语义，但**是产品口径不是机制** | 缺"拒绝输出但保住副作用"的显式契约与脱敏占位（SDK 会把被判拒的终态工具输出替换成固定占位文本，原 payload 不进 session/RunState/流状态） |
| **tool guardrails**（input/output，`allow()`/`reject_content()`/tripwire） | 逐工具调用级的放行/替换/中止 | `tools.js` 白名单（静态能力闸）+ `riskGuards.js`（风险拦截） | **完全缺失的一层**：缺"每次调用前校验参数、调用后校验输出"的管线 |
| `needs_approval` + interruptions + RunState | **ask**：暂停、可序列化、可跨进程恢复、超时/重放防护 | 确认门禁（任务确认、记忆候选确认、审批截图流程） | 机制可借；**哲学不能借**（SDK 允许 `always_approve` 粘性授权与 `on_approval` 自动放行，与"必须人确认"冲突 → 引入时必须裁剪掉这两个口子） |

**一句话**：SDK 的 guardrail 是"**否决权（veto）**"，Today 的 judge4 是"**评价权（evaluate）**"。Today 有评价、有静态风险拦截，**缺一条统一的"可否决、可暂停、可解释、可配置 fail-soft/fail-closed/ask"的护栏管线**。

---

## 10. 对照 Today 十板块：能补哪根 / 不能补哪根

### 10.1 逐板块对照

| # | 板块 | Today 现状（证据口径） | SDK 对应机制 | 判定 |
|---|---|---|---|---|
| ① | 采集与事件层 | 三类型信封 `Event/Sample/Document`（`collect/index.js:10`，**只有 Event 落库**）；`eventId=f(actor,identityKey)` + `ON CONFLICT DO NOTHING` + `observation_count`；探测/入库/判断三事分离 | **Tracing 的 trace/span 两层 + parent_id**（把"一条事件"升格为"某 turn 某 span 的产物"） | **可借结构**：给 journal 加 `trace_id/parent_span` 语义（不接 OpenAI 后端）。⚠️ 现存问题（UTC 日界、probe 吞错、status 被丢弃）与 SDK 无关 |
| ② | 判断层 | `decide.js` 八级优先级链 + `judge4` 五步纯函数；`JUDGE_IMPORTANCE_V2` 三态开关默认关；`withStoreProfile` 已接入但**全链无消费者**（画像对判断零影响）；evals 是"契约一致性检验"（自认真值表恒等式） | **无**（SDK 没有判断层） | **不能补**：这是 Today 的核心资产，SDK 的"LLM 自决"方向相反 |
| ③ | 分类与意图路由 | `intentRouter.js`（四类 + ask + `reasonCode`，`reply.js:186` 决策工具开关）；`classify/index.js` 45 行只读 `p5/labels`、无裸文本推断（Proxy 毒丸测试）；`CLASSIFY_BYPASS` 默认关 | **Handoffs**（模型后置自决、换 agent） | **不能替代 / 可串联**：见 §9.2。classify 的文本标注能力缺口（material 1/34、轴级 9.6%）**SDK 帮不上** |
| ④ | 生成与产物交付 | 内容寻址产物 + 多入口/开关/生命周期未统一验收 | **Parallel execution + Evaluator-optimiser**（多候选 + 评估回路）；`AdvancedSQLiteSession` 分叉 | **可借模式**（非基础设施）：先补"计划编排"再谈多候选；⚠️ 引入前先解决 ④ 已知的入口不统一 |
| ⑤ | 存储、记忆、画像 | 候选→确认→正式三段 + CAS(factId+version) + certainty/taboo；"记住了"话术与真实状态有落差；摘要/画像闭环无生产者 | **Session（transcript 层）**，且明确**无事实层** | **会话层可补，事实层不能补**：SDK 没有 fact/certainty/CAS/profile，这里我们是上游 |
| ⑥ | 管理、偏好、反馈 | capabilities 28 flags / 偏好哈希 / 反馈三维 12 码 / 连接器授权 6 态（开态未验） | **审批作用域模型**（per-call vs always、绑 call_id vs 绑工具身份、粘性决定跨 run 存续） | **可借机制**：把"授权 6 态"对齐"作用域 × 过期 × 是否绑 agent"三个轴；⚠️ 但必须裁掉 sticky auto-approve |
| ⑦ | Feed/批次/简报 | `stableBatchId(day,offset)`；游标 AES-GCM 密封绑定 actor+dayKey+指纹；简报 08/21 幂等；"能浏览≠该主动给"语义分离 | **无直接对应**；最接近的是 `RunState` 的可恢复语义 | **不能补**（SDK 不管批次/简报）；⚠️ 7-5"未到期侧薄弱"是自有问题 |
| ⑧ | 横向·任务与工具执行 | `planService` 幂等建 plan + `runOne`；`runService.confirmRun`（claimDraft→runOne→succeeded）/`resumeRun`；`taskWorker` lease_token fencing + receipt 台账；工具白名单 4 个 | **Agent 循环 + 工具执行管线 + `tool_use_behavior` + `max_turns` + `reset_tool_choice` + 并发旋钮** | **最该补的一根**：把 `confirmRun→runOne` 包成"turn 驱动"，补终止判定/计数器/兜底出口；把白名单升级为"per-call 护栏管线" |
| ⑨ | 横向·主动服务与语音 | 站内收件箱路由 + 前端消费属实；推送/日历真机未验；语音稳定性未验 | 无（Realtime/Voice 是另一条产品线，不适用） | **不能补** |
| ⑩ | 横向·身份/计费/运维 | authn + 多设备会话 schema + usage/billing ledger + release.cjs + p5 门禁 | **Tracing + Usage 聚合 + error_handlers** | **可补一根**：`Usage`（SDK 有 token/请求账，集成到 context 的 shared usage）+ trace 级观测；**tracing 后端不接**（数据出境/ZDR 限制，官方明写 ZDR 组织不可用） |

### 10.2 结论：能补 3 整根 + 1 半根，4 根不该补

**能补（整根，判断/分类以外的基础设施）**
1. **Agent 循环骨架**（Runner 化）：终止判定三规则 + turn 计数 + 三种兜底出口（max_turns / model_refusal / invalid_final_output）+ 可暂停可序列化状态（RunState）。→ 落 ②⑧（turn 驱动）+ ④（多步生成）。
2. **护栏三层 + 审批暂停恢复**：input/output/tool 三层 guardrail + `needs_approval` + interruptions + RunState Pause/Resume + 参数不可解析即 fail-closed 的铁律。→ 落 ⑥⑧。
3. **可观测 span 体系**：trace/span 两层 + 默认谱系（task/turn/agent/generation/function/guardrail/handoff）+ contextvar 当前栈 + 处理器可插拔 + `trace_include_sensitive_data` 开关 + "脱敏必须在 exporter 内部"的教训。→ 落 ①⑩。

**半根（值得做但要先付代价）**
4. **Handoffs**：要先建 **Agent 一等公民**（name/instructions/model/tools 可切换、可审计）。没有它，handoff 无处落地；有了它，才能把"专家"从事具升级为 agent。→ 落 ③⑧。

**不能补 / 不该补（4 根）**
- **② 判断 / ③ 分类**：SDK 无此层；其"LLM 自决 handoff"与"确定性判断 + `reasonCode` 可解释"方向相反 → **只串联不替换**。
- **⑤ 记忆事实层**：SDK 只有 transcript（Session），无 fact / certainty / taboo / profile / CAS → **这是我们的护城河，不是缺口**。
- **人确认门禁的"哲学"**：SDK 的 interruption 是 run 状态机，允许 `always_approve` 粘性与 `on_approval` 自动放行——**机制可借，"必须人确认"的口径不可借**，引入护栏时必须显式禁用 sticky auto-approve。
- **Tracing 后端 / Sandboxed agent**：前者数据出境且 ZDR 不可用；后者 Today 无沙箱，且"清单外对外写故意无执行器"已是更保守的替代物，引沙箱只增攻击面。

---

## 11. 最小侵入落地建议（不改代码，仅排序）

| 优先级 | 动作 | 落点 | 依据 |
|---|---|---|---|
| **P0** | 定义统一 `turn` 语义：`turn = 一次"准备→模型/工具→裁决"`，显式三出口（final/tool_continue/handoff_excluded）+ `max_turns` 计数 + `invalid_final_output` 兜底 | ②⑧ 现有 `reply.js`/`runService` | §9.1；SDK 只用 3 规则 + 1 计数器 |
| **P0** | 把 `riskGuards.js` 升级为**逐调用护栏管线**（前置参数校验 / 后置输出校验 / allow·reject·tripwire 三态） | ⑧ `tools.js` | §9.3；`04_guardrails` 实码 + tool guardrails 文档 |
| **P1** | 审批"参数不可解析即 fail-closed"落进现有确认路径；显式禁用 sticky auto-approve | ⑥ 审批 / ⑤ 记忆候选 | §6.4 铁律 + §9.3 边界 |
| **P1** | 在 event journal 上加 `trace_id` + `span`（task/turn/agent/tool/guardrail 五类足够），**只落库不外发** | ① `eventJournal` | §4；不接 OpenAI 后端 |
| **P2** | 引入 `Session` 式 transcript 抽象（4 方法 + `pop_item` 更正 + `limit` + merge 回调），与记忆事实层**分开** | ⑤⑥ | §5.2；`pop_item` 与 `correctFact` 同构 |
| **P2** | 建 "Agent 一等公民" 最小版（name/instructions/tools 三字段够用），再谈 handoff | ③⑧ | §9.2；否则 handoff 无处可去 |

---

## 12. 未覆盖 / 不确定（明确写出，勿当"没问题"）

1. **未读实现细节**：`run_loop.py`(147KB)、`turn_resolution.py`(173KB)、`run_state.py`(248KB)、`session_persistence.py`(87KB) 只读了**目录树与文档**，未逐行读源码 → "turn 内裁决的精确顺序（handoff vs tool call 的交错）""RunState 的字段完整性"属**文档口径**，未经源码复核。
2. **未执行任何代码**：全部结论来自 README/docs/目录树/两个 3KB 示例文件；**未安装 SDK、未跑 demo、未验证 0.22.1 的行为**。`openai-agents` 当前 PyPI 版本较 repo main 可能已有差异（repo 文档提到 `gpt-6.2-sol`、`gpt-realtime-2.1` 等型号，说明 main 已远新于 0.22.1）。
3. **③ 仓库未验证"15 模块是否都能跑"**：只读了 2 个模块；其 README 的 "production-grade" 自述与实测体量不符，其余 13 模块未逐个核。
4. **ksmin23 六模式的细节只到 README 表格 + 来源映射**：未读各 pattern 的 README/notebook，模式内部实现（如 workflow planning 的 manager 具体结构）未核。
5. **Today 十板块的现状证据来自同日 `board-verify-*.md` 等报告的行号引用**，我**未重新跑测试/复验代码**；若这些报告有时间差，以主仓 HEAD 为准。
6. **未评估成本**：SDK 的 guardrail 若用"小模型做校验 agent"，会引入额外 token 成本；本文只说机制，未做成本测算。
7. **未评估许可**：三仓均 MIT（③ LICENSE 1069B 已见），但 `openai-agents` 的 tracing 后端为 OpenAI 服务，使用时涉数据出境，未做合规判断。

## ⚠️ 交叉验证修正（2026-12-05，独立核验 11 条：9 属实/1 夸大/1 错误）

| # | 原断言 | 修正 |
|---|---|---|
| O7 | ksmin23 仓标注 **MIT** | ⚠️ **夸大**：根目录**无 LICENSE**（10 项均无）；GitHub API license:null；README 仅说"复制的官方示例以 MIT 提供"——**部分内嵌，非整仓 MIT** |
| O9 | Yusra 仓"每个模块 1 个 ~3KB py + 1 个 ~7KB md" | ❌ **错误**：实际 **14 个模块目录**（编号缺 12）；11 个模块有 .py 其中 **4 个 0 字节**（06_exception/07_lifecycle/…）；**9 个模块没有 .md**——比原描述**更空**；结论（"不是生产级、只当能力清单"）成立且应更严厉 |
| 补 | 六模式 | 属实：名称/顺序/核心流/官方源文件映射（manager.py/routing.py/parallelization.py/retry.py/llm_as_a_judge.py/sandbox/basic.py）与 README 逐字吻合 |

**核验结论**：六模式命名/内容与对任务书的纠错均成立；错误仅在单个参考仓的"实测"概括失真（唯一实质错误）。
