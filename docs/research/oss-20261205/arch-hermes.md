# ARCH-蒸馏 · Hermes 生态（agent 框架）— 四仓架构对照 Today 十板块

> 线：**hermes（Hermes 生态 agent 框架）** · 只读调研（GitHub README / docs / 源码结构与关键文件）· 2026-12-05
> 调研对象：①[Harsh-2909/hermes-go](https://github.com/Harsh-2909/hermes-go) ②[schnetzlerjoe/hermes](https://github.com/schnetzlerjoe/hermes)（Hermes Financial）③[InfiniteWhispers/HermesAgent-MultiModel](https://github.com/InfiniteWhispers/HermesAgent-MultiModel) ④[magnus919/agent-skills](https://github.com/magnus919/agent-skills)
> 原始留档（README/树/关键源文件）：`C:\todaycap\arch-hermes-research\`
> 对照物：Today 十板块（①采集与事件 ②判断 ③分类与意图路由 ④生成与产物 ⑤存储/记忆/画像 ⑥管理/偏好/反馈 ⑦Feed/批次/简报 ⑧任务与工具执行 ⑨主动服务与语音 ⑩身份/计费/运维），依据 `board-verify-三板块.md` / `-456.md` / `-78.md` / `-9.md` / `-10.md` 的同名口径。

---

## 0. 结论速览

| 问题 | 结论 | 一句话 |
|---|---|---|
| ①Hermes 的 memory/knowledge/tools 三层？ | **名义三层，代码只有一层半** | hermes-go 只有 `model × messages × tools` 的 ReAct 内核；memory/knowledge 写在 README「Future Plans」里，三个仓各占一层，**不是单体三层** |
| ②MoA 混合编排 | **是配置层/编排范式，不是算法实现** | ③仓 8 个文件全是配置与运维手册；MoA = N 个 reference 并行起草 → 匿名化 → 单 aggregator 合成，`enabled:false` 默认关，`/moa` 手动触发 |
| ③skill 定义机制 | **唯一可整段抄的机制** | Skill = 目录 + `SKILL.md`(frontmatter `name`/`description`) + 渐进披露三层 + `scripts|references|assets|evals` + 发布清单（marketplace/plugin.json） |
| ④RAG 实现 | **"按域隔离 collection"的薄 RAG** | Chroma 持久化 + `{doc_type}_{ticker}` 一域一 collection + top_k=5 + metadata filter + 回填 `similarity_score`；无 rerank/无 hybrid/无 chunk 策略文档 |
| 对照 Today 能补哪根 | **能补 ⑧工具执行、⑤①知识检索/证据链、③路由（机制级）**；**多模型协作只能补"旁路/生成层"，不能进主裁决** | 详见 §11/§12 |
| 不能补哪根 | **②判断内核、①采集探测、⑦Feed 批次、⑤两段记忆契约、⑨语音桥、⑩身份计费** | Hermes 生态里没有对应物，硬抄会破坏 Today 的 fail-closed 与留痕 |

---

## 1. 四个仓其实不是同一种东西（先定证据等级）

| # | 仓 | 语言/规模 | 形态 | 证据等级 | 在生态里的位置 |
|---|---|---|---|---|---|
| ① | Harsh-2909/hermes-go | Go，73 文件（源码 ~9 个包） | **可运行的最小 agent 内核库** | A（代码实读） | "LangChain/Agno 极简 Go 版"：model 适配 + 工具 + 循环 |
| ② | schnetzlerjoe/hermes | Python，126 文件（`hermes/` 34 个模块 + 340+ 测试），v0.2.0 | **投资研究 agent 参考架构**（LlamaIndex 之上） | A（代码 + docs 实读） | 唯一给出"多 agent 分工 + 溯源 + 产物 + 存储"全链路的仓 |
| ③ | InfiniteWhispers/HermesAgent-MultiModel | 配置/文档仓（**仅 8 个文件**：README、LICENSE、`.hermes/config.yaml` 45KB、`docs/optimization-guide.md` 51KB） | **Hermes(NousResearch) 运行时的调参与 MoA 配方** | B（配置与文档，非实现） | 说明"多模型/多专家"在真实 agent runtime 里长什么样；**MoA 本体在上游 Hermes 运行时，不在本仓** |
| ④ | magnus919/agent-skills | 5870 文件 / **219 个 SKILL.md** | **Agent Skills 开放格式的技能目录 + 打包/校验链** | A（规范 + 样本 + 脚本） | skill 定义机制的权威样本（agentskills.io 规范快照） |

> 诚实标注：③仓 README 称"MoA orchestration"，但仓库内没有编排代码，只有 `moa.presets` 配置与调参章节；把 ③ 当"MoA 实现"引用会失真。本报告对 MoA 的机制描述来自 ③ 的配置语义（`config.yaml:957-1000`）与 ② 的 handoff 编排（可运行代码），两者互补。

---

## 2. 整体设计：四副面孔，一条共同骨架

```
④ 技能层（分发/触发面）        skill 目录 + SKILL.md(frontmatter) + 渐进披露 + evals + marketplace/plugin
      │  按 description 激活（意图路由）
③ 运行时层（路由/配额/记忆）    providers(+fallback) → personality 路由规则 → toolsets → aux 槽(廉价模型) → MoA preset
      │  会话/上下文/压缩/审批/委派
② 编排层（多 agent 工作流）     root orchestrator ⇄ specialists（handoff 拓扑） + 共享 state + 溯源 + 产物/存储协议
      │  每个 agent 是一次"受约束的 tool-calling 循环"
① 内核层（单 agent 循环）       Model.Init/SetTools/ChatCompletion(+Stream) → 消息历史 → tool_call → 执行 → 回填 → 直到 complete
```

**共同骨架 = "一次循环 + 三个可替换点"**：

1. 循环：`model 返回 tool_call ⇒ 执行工具 ⇒ 以 tool 消息回填 ⇒ 再问`，直到无 tool_call（① `agent/agent.go:218-266`；② 交给 LlamaIndex `FunctionAgent/ReActAgent` 的隐式循环；③ 由 Hermes runtime `agent.max_turns:150` + `tool_loop_guardrails` 约束）。
2. 可替换点 A（模型）：① `models.Model` 接口（OpenAI/Anthropic 两实现）；② `llm_providers.py`（10 内置 + `openai_compatible`/`openrouter`）；③ providers + `fallback_providers` + 每槽位 pin 模型。
3. 可替换点 B（工具）：① `tools.Tool` 结构体 + `ToolKit` 接口；② LlamaIndex `FunctionTool/QueryEngineTool` + registry 按名解析；③ 19 个 toolset + `tool_search` 动态注入。
4. 可替换点 C（上下文/记忆）：① 无（只有 `Messages []Message` 切片，进程内）；② 无跨会话记忆，只有 `ResearchStore/ArtifactStore` 存 run；③ `memory` 块 + `context.engine: compressor` + `session_search` toolset + `curator` 技能策展。

---

## 3. 核心抽象（逐仓拆解）

### 3.1 hermes-go —— 只有"内核 + 工具"，memory/knowledge 是空头支票

| 抽象 | 定义 | 关键事实 |
|---|---|---|
| `models.Model` | `Init() / SetTools([]Tool) / ChatCompletion(ctx, []Message) / ChatCompletionStream(ctx, []Message) (chan ModelResponse)` | `models/base.go:13-18`；模型层自己负责把 `Tool` 转成 provider 格式（`docs/design-docs/tool_call.md`） |
| `models.Message` | `Role / Content / ToolCalls / ToolCallID / Images / Audios` | 工具结果靠 `ToolCallID` 与请求配对 |
| `models.ModelResponse` | `Event`（`chunk|complete|end|tool_call|error`）+ `Data` + `Usage` + `Thinking` + `ToolCalls` | 事件化返回，天然可流式 |
| `agent.Agent` | `Model / Messages / SystemMessage|Description|Goal|Instructions|Role / Markdown / Tools / DebugMode` | `agent/agent.go:19-45`；system prompt 由模板拼装（`<your_goal>/<your_role>/<instructions>/<additional_information>`，`:120-175`） |
| `tools.Tool` | `{Name, Description, Parameters map[string]any(JSON Schema), Execute(ctx, args string) (string, error)}` | `tools/base.go:9-14`；`ToolKit` 接口 = `Tools() []Tool`，agent 展平（`:86-100`） |
| **不存在** | `memory`、`knowledge`、`RAG`、`session/store` | 全树无对应包；README「Future Plans」明确写 "Database integration for persistent data storage (Memory Layer)" 与 "Built-in support for Knowledge structs" |

**判定**：① 的"三层"是**路线图**，不是抽象。真正可借鉴的只有两条：**Tool 的 `JSON Schema + Execute(ctx, JSON string)` 最小契约**、**`tool_call → 回填 tool 消息 → 再循环` 的事件化内核**。
另：工具执行失败被写成 `"Error: ..."` 的 tool 消息回喂模型（`agent.go:244-248`）——**fail-open**，与 Today 的 fail-closed 相反，不能照搬。

### 3.2 schnetzlerjoe/hermes —— 唯一完整的"研究型 agent 架构"

| 抽象 | 定义 | 关键事实 |
|---|---|---|
| `HermesAgent`(ABC) | 类属性 `name / description / system_prompt / agent_type("function"|"react") / can_handoff_to / tool_names` | `agents/base.py:92-137`；`description` 供 orchestrator 路由判断，`tool_names` 从 registry 按名取工具（缺则 warn 跳过） |
| `build()` | `FunctionAgent`（工具型）或 `ReActAgent`（推理型） | `:172-255`；Gemini 兼容补丁（剥 `additionalProperties`）是少见的生产级细节 |
| `HermesWorkflow`(Protocol) | `name` + `build(llm, registry) -> 可 run 的对象` | `workflows/base.py:31-57`；只依赖 `.run(user_msg, max_iterations)` duck-type |
| `ResearchWorkflow` | root orchestrator + N specialists；**specialist 只能 handoff 回 root，root 可 handoff 到任意 specialist** | `:199-231`；shared `initial_state` 桶：`sec_data/macro_data/market_data/news_data/model_outputs/report_outputs/research_notes`（`:62-70`） |
| 7 个内置 agent | SEC/宏观/行情/新闻（function）+ 建模/报告（react）+ orchestrator | README §Specialist Agents；orchestrator prompt 里写死三阶段（采数→建模→成文）与委派约束 |
| `Registry` | 工具/agent/工作流三类注册，per-Hermes 实例 | `registry.py`；`register_tool(name, tool, tags)` / `register_agent` / `register_workflow` |
| **溯源**（本仓最有价值的抽象） | `Source`（id/source_type/title/url/ticker/filing_type/accession/section/retrieved_at/metadata）+ `Evidence`（source_id/text/value/locator） | `schemas/source.py`；`locator` 故意留自由字符串（章节/页码/表名/XBRL concept/段号） |
| **运行记录** | `ResearchRun`（query/workflow/provider/model/status/timestamps/agents/sources/artifacts）+ `ResearchResult` | `run_structured()` 失败**不抛异常**，返回 `status=failed` 的结构化结果（`core.py:543-581`） |
| 可替换点 | `ResearchStore` / `ArtifactStore` 协议（内存/本地实现示例） | 下游可换 S3/Postgres；默认内存 |

### 3.3 HermesAgent-MultiModel（③）—— 运行时的"槽位"抽象

③ 的 `config.yaml` 把 agent runtime 拆成**可 pin 的槽位（slot）**，这是它真正的贡献：

- `providers.<name>.models[]`：每模型 `ollama_num_ctx/num_gpu/num_batch/keep_alive`（本地显存预算显式化）。
- `auxiliary.*`：**17 个后台槽位**——`vision / web_extract / compression / skills_hub / approval / mcp / title_generation / triage_specifier / kanban_decomposer / profile_describer / curator / monitor / background_review / moa_reference / moa_reference_2 / moa_aggregator / tts_audio_tags`（`config.yaml:677-784`）。
  → 主模型贵、琐事便宜：分类/审批/标题/压缩全走 12B 小模型。**这是"多模型协作"最便宜的一层**，比 MoA 收益确定。
- `delegation.*`：子 agent 专用模型 `qwen3-14b-think`、`max_iterations:20`、`max_concurrent_children:3`、`max_spawn_depth:2`、`child_timeout_seconds:600`、`orchestrator_enabled`（`:937-953`）。
- `agent.personalities.<name>`：把**路由决策树写成 prompt**（first-match-wins 规则 + 上下文压力阈值 + 升级路径 + 降级/崩溃回退协议 + 一句话切换提示），`config.yaml:205-557`。
- `delegate.multimodel`：`enabled:true / detection_threshold:0.5 / max_retry_context:3`（`:1210-1214`）——委派时检测"模型不匹配"并换模型重试，属于模型自检回路。

### 3.4 agent-skills（④）—— skill 抽象（详见 §9）

`Skill = 目录`，`SKILL.md` 的 YAML frontmatter 只有 2 个必填（`name`、`description`），其余可选（`license/compatibility/metadata/allowed-tools`）。**skill 与传统 tool 的分工：tool 是"可执行函数"，skill 是"加载到上下文的方法论 + 可选脚本"**，触发靠 description 语义匹配，不靠函数签名。

---

## 4. 关键数据流（4 条，与 Today 对照）

### 4.1 ①单 agent 工具循环
```
user → Messages(+system 模板) → Model.ChatCompletion
   ↳ Event=tool_call → findTool → tool.Execute(args) → Messages += {role:tool, content, ToolCallID}
   → 再问 → Event=complete → 返回（toolCalls 一并带回）
```
流式版把 tool_call delta 先聚成完整 ToolCall 再执行（`agent.go:296-359`）。**没有审批、没有超时、没有护栏**。

### 4.2 ②研究型多 agent 工作流
```
query → Hermes.run_structured
  → ResearchRun(query/workflow/provider/model)  +  ProvenanceCollector(contextvar) 装上
  → workflow.build(llm, registry) → LlamaIndex AgentWorkflow(root=orchestrator, initial_state 桶)
  → orchestrator handoff(specialist, reason) → specialist 工具调用（工具内 current_collector().add(Source)）
  → specialist handoff back root（prompt 后缀强制"必须交回"）→ 建模/报告产出 artifact
  → run.mark_completed → collector.sources() 折进 run.sources → ResearchStore.save_run
  → StreamEvent 派发到 sinks → ResearchResult{run, response, artifacts}
失败：mark_failed + 仍保存已收集 sources + WORKFLOW_FAILED 事件（rate-limit/transient 有指数退避重试）
```

### 4.3 ③模型路由（运行时）
```
msg → personality 规则(fast-match) → 选定 provider/model
     ↳ 工具调用需求/上下文>50%/>75% → 强制 gpt-oss-20b
     ↳ 失败/限流 → fallback_providers[0]=本地 → [1]=cloud(haiku)
     ↳ 委派 → delegation.model；后台杂事 → auxiliary.*；显式 /moa → MoA preset
```

### 4.4 ④skill 激活（渐进披露）
```
启动：扫 external_dirs + 内置目录 → 只加载 name+description（~100 tok/个）
命中：description 语义匹配（或显式 /skill）→ 加载整个 SKILL.md（<5000 tok）
执行：按正文指令 → 需要时读 references/<x>.md（≤60k 字符）或跑 scripts/<x>
```

### 4.5 与 Today 的流对照
| Today 现流 | Hermes 对应 | 差异（要点） |
|---|---|---|
| chat → intentRouter → 工具白名单(4 个) → SSE | ①/② 的 tool-calling 循环 | Hermes 工具循环有**护栏/输出预算/动态 tool_search**，Today 没有 |
| extract-pending → memory 两段契约 | ③ `memory` 块 + `curator`（候选→正式之外靠策展） | Hermes 是**字符预算 + 周期压缩/归档**，不是"候选确认态" |
| decide.js 规则判 → 四堆处置 | ❌ 无对应 | Hermes 系**没有判断引擎**，只有"模型说" |
| generate/artifacts（SHA-384 内容寻址） | ② `ArtifactStore` + `FILE_CREATED` 事件 | ② 的产物无内容寻址/无 owner 隔离（Today 更强） |
| feedBatches（dayKey + 密封游标） | ❌ 无对应（③ 只有 cron/kanban 调度） | Today 独有 |
| proactive inbox/tick | ③ `cron` + `background_review` + `monitor` 槽 | Hermes 只给"定时 + 后台审阅"骨架，不给产品化"该不该开口"策略 |

---

## 5. 事件与插件机制

| 层 | 机制 | 证据 |
|---|---|---|
| ②编排层 | **事件词表**：`WORKFLOW_START/COMPLETE/FAILED`、`AGENT_START/OUTPUT/COMPLETED/FAILED`、`TOOL_CALL/RESULT/COMPLETED/FAILED`、`TOKEN/TOKEN_DELTA`、`FILE_CREATED/ARTIFACT_CREATED/SOURCE_RETRIEVED`、`ERROR`；`StreamEvent{type, run_id, workflow_name, agent_name, tool_name, text, file_path, metadata, timestamp}` | `docs/events.md` |
| ②编排层 | **sink 扇出**：`Hermes(event_sinks=[...])`，同步阻塞/异步 `ensure_future`；**sink 抛异常只记日志，不中断 run**；两路：`stream()` 生成器 + 所有 sink | `docs/events.md`；`core.py:_dispatch_event` |
| ②编排层 | **插件点**：registry（tool/agent/workflow）、storage 协议、event sinks、LLM provider 注册（`register_provider(ProviderSpec)`） | README §Extending |
| ③运行时 | `hooks: {}`（空）、`plugins:`、`known_plugin_toolsets`、`platform_toolsets`（cli/telegram 各自可用 toolset 白名单）、MCP discovery timeout | `config.yaml:1104-1105,1220-1301,620` |
| ④技能层 | **分发即插件**：`.codex-plugin/plugin.json`（219 条 skills 路径）、`.claude-plugin/marketplace.json`(130KB)、`.agents/plugins/marketplace.json`；生成脚本 `gen-codex-plugin.rb / gen-claude-marketplace.rb / gen-llms-txt.rb` | 仓根 |
| Today 对照 | Today 有 SSE 事件 + 落库 journal，但**没有统一事件词表与 sink 抽象**；② 的 `StreamEvent` 词表可直接借为 Today 的"运行事件契约"（对应 ⑦/⑩ 可观测性缺口） |

---

## 6. 记忆与会话

| 维度 | ②（唯一"记录型"记忆） | ③（运行时记忆配置） | ①（无） |
|---|---|---|---|
| 短期 | LlamaIndex 对话内存（隐式） | `context.engine: compressor`；`compression{enabled,threshold:0.25,target_ratio:0.35,protect_last_n:12,protect_first_n:5,protect_tool_calls:true}` | `Messages []Message` |
| 长期 | `ResearchStore` 存整次 run（query/sources/artifacts/status）；可换本地/S3/PG | `memory{memory_enabled,user_profile_enabled,write_approval:false,memory_char_limit:4000,user_char_limit:2000,provider:'',nudge_interval:10,flush_min_turns:10}` | ❌ |
| 检索 | ❌（run 级，不可检索） | `session_search` toolset；`honcho` 外部记忆服务（配置留空） | ❌ |
| 整理 | ❌ | `curator{enabled,interval_hours:168,min_idle_hours:2,stale_after_days:14,archive_after_days:60,consolidate:false,prune_builtins:true,backup{keep:5}}` | ❌ |
| 会话 | 无 | `sessions{auto_prune,retention_days:30,vacuum}`、`session_reset{mode/idle_minutes:1440/at_hour:4}`、`checkpoints{max_snapshots:20,max_total_size_mb:500,retention_days:7}` | ❌ |

**判定（对照 Today ⑤）**：
- Today 已有**两段契约**（`extract-pending` 候选 → 用户确认 → `memory.json` facts+profiles+histories）与 `retrieve.js` R1-R5 主题键检索；缺口是**画像无生产者 / 摘要缺失 / 无衰减与策展**。
- Hermes 能给的是**记忆生命周期策略**：`nudge_interval`（每 N 轮提示模型记）→ `flush_min_turns`（攒够轮次才落盘）→ `char_limit`（硬预算）→ `curator`（周任务：stale 14 天、archive 60 天、backup 5 份）。这正好补 Today 记忆"只增不减、无形态阶梯"的洞。
- **不能给**：候选确认态（Today 的 fail-closed 记忆合约更强）；画像推导算法（Hermes `user_profile_enabled` 只是开关，无算法）。

---

## 7. 工具执行（Today 最该补的一根）

| 机制 | ②编排层 | ③运行时 | ①内核 |
|---|---|---|---|
| 工具定义 | LlamaIndex `FunctionTool/QueryEngineTool`，`agent_type=function/react` 二选一 | toolset 插件（19 类） | `Tool{Name,Description,Parameters(JSON Schema),Execute}` |
| 工具解析 | registry 按 `tool_names` 解析，缺则 warn 跳过 | `tool_search{enabled:auto,threshold_pct:15,search_default_limit:5,max_search_limit:10}`（工具多时先搜后注入） | 扁平表线性查找 |
| 循环护栏 | `max_iterations=100` + 重试退避 | `tool_loop_guardrails{warn_after{exact_failure:3,same_tool_failure:5,idempotent_no_progress:3}, hard_stop_after{7,10,7}}`；`verify_on_stop` | ❌ 无 |
| 输出预算 | ❌ | `tool_output{max_bytes:200000,max_lines:8000,max_line_length:4000}`；`file_read_max_chars:50000` | ❌ |
| 执行后端 | 进程内 | `terminal{backend:local|docker|modal|daytona|singularity,persistent_shell,lifetime_seconds:300}`；`code_execution{mode:project,max_tool_calls:100}` | 进程内 |
| 审批/白名单 | ❌ | `approvals`、`command_allowlist`（15 条只读命令）、`security{tirith_enabled,redact_secrets,allow_private_urls:false}`、`auxiliary.approval` 小模型审 | ❌ |
| 并发 | LlamaIndex 自带 | `parallel_tool_call_guidance:true` | ❌ |

**对照 Today ⑧**：Today 现状 = 4 个白名单工具（`generate_document/visual/task_create/ask_user`）+ 高风险审批卡 + p5 测试；**缺的是"护栏 + 输出预算 + 后端抽象 + 动态 tool_search"**，这四项 ③ 可直接抄配置语义，② 可抄"tool 失败降级 + registry 按名取"的工程写法。
**不能抄**：① 的 `fail-open`（错误写回模型继续跑）。

---

## 8. 多 agent 协作与 MoA（含与双档 deepseek 的关系）

### 8.1 三种"多模型/多 agent"形态（别混为一谈）

| 形态 | 机制 | 代表 | 成本 | 适用 |
|---|---|---|---|---|
| **A. 委派/分工**（delegation / handoff） | 一个 root 把子任务交给 specialist（② handoff 拓扑；③ `delegation` 子 agent；③ `kanban` 任务派发） | ② `ResearchWorkflow`；③ delegation/kanban | 1× 串行/并行 token | 任务可分解、需要不同工具/提示 |
| **B. 角色路由**（routing） | 同一请求按类型选一个模型（personality 规则树） | ③ `agent.personalities.multimodel` + `fallback_providers` | 1× | 异构模型（工具/视觉/规划/编码）各有所长 |
| **C. 混合专家合成**（MoA） | N 个 reference **并行**各出一稿 → 匿名化 → 1 个 aggregator 合成终稿 | ③ `moa.presets` | **≈(N+1)×，延迟 2 段** | 开放性问题、要"多视角+抗单模型偏置" |

### 8.2 MoA 的真实语义（③ `config.yaml:957-1000` + README）

- `presets.local`：reference = `qwen3-14b-think`(规划/推理视角) + `ornith-9b`(agentic/分析视角) → aggregator = `gpt-oss-20b`（"合成 + 工具调用最强"）。
  `reference_temperature:0.6`、`aggregator_temperature:0.4`、`max_tokens:32768`。
- `presets.cloud`（默认关，标注 expensive）：reference = `gpt-5.5` + `deepseek-v4-pro` → aggregator = `claude-opus-4.8`。
- **`enabled:false` 只控制"自动激活"**（每条 prompt 都静默走 MoA），`/moa` 手动永远可用。
- **匿名化**：README「MoA Synthesis: Responses from reference models are anonymized to prevent aggregator bias. Aggregator sees only the anonymous drafts + original question.」——去掉模型身份是防"aggregator 偏爱自家模型"。
- 三个 aux 槽 `moa_reference / moa_reference_2 / moa_aggregator` 各 pin 一个模型，MoA 的"槽位化"让不同 provider/超时可独立调。
- 本地约束：drafters 之间 **Ollama 会卸载换模型**，故是"顺序起草"而非真并行；显存峰值 = max(drafter)+aggregator。

### 8.3 与"我们的双档 deepseek"的关系（判定：**形态不同，不能直接套**）

Today 现状（`lib/llm.js:12-14`，`llm-matrix.test.mjs:21`）：
```
MODEL      = deepseek-chat                 // 兼容导出
CHAT_MODEL = deepseek-chat                 // 主对话/记忆抽取/分类标签生产者
REASONER_MODEL = deepseek-reasoner         // 仅在"判断旁路评估"用于对照，不接主裁决
MODEL_MATRIX = { chat:'deepseek-chat', reasoner:'deepseek-reasoner' }
```
即：**双档 = 两个角色 + 串行 + 一主一旁路**，且 `reasoner` 明确"不接主裁决"（fail-closed 纪律）。

| 维度 | 我们的双档 | ③ 的 MoA | 结论 |
|---|---|---|---|
| 拓扑 | 串行（主 chat ⇄ 旁路 reasoner） | 并行 N 稿 → 聚合 | 不同族 |
| 多样性来源 | **同一模型家族的两档**（chat vs reasoner） | 不同厂商/不同训练目标的异构模型 | **我们的多样性低**，MoA 增益主要来自"异构"，同族两档 ≈ 同模型两次采样 |
| 成本 | ≈1.2–1.5×（旁路只评不生成） | ≈3×（2 稿 + 1 合成） | MoA 贵一倍以上 |
| 失败模式 | 旁路失败不影响主链 | aggregator 编造/合并冲突、延迟尖峰、成本失控 | 对 Today 的"确定性+留痕"是负资产 |
| 可审计 | 有 hash 留痕/四堆处置 | 草稿通常不落库（② 的 run 记录才有 sources） | MoA 需额外补"草稿入证据链" |

**建议（不引入 MoA 到主链）**：
1. **只学 8.1-B（角色路由）**：把 Today 已有的 `chat/reasoner` 两档扩成"角色表"（对话/抽取/分类/判断旁路/成文），像 ③ 的 aux 槽一样**每角色 pin 模型 + 独立超时**——这是 0 风险、立刻可用的"多模型协作"。
2. **判断层不 MoA**：②/③ 都没有判断引擎，MoA 也不能提供"确定性规则"；Today 的 fail-closed + 四堆处置是资产，不能换成"多模型投票"。
3. 若要试 MoA，只在**生成层/报告层**做**离线实验**：reference = chat 稿 + reasoner 稿，aggregator = chat，**草稿与聚合过程写入证据链**，并用同批样本对比"单档 vs MoA"的胜率/成本（预期胜率提升有限，因为同族）。
4. 真要多视角，缺的是**异构模型**（如 ③ 的 planning 模型 + agentic 模型），不是"再调一次 deepseek"。

---

## 9. Skill 定义机制（③④ 的核心，Today 可整段借鉴）

### 9.1 格式（agentskills.io 规范 + ④ 落实）

```
<skill-name>/
├── SKILL.md          # 必填：YAML frontmatter + Markdown 指令
├── scripts/          # 可选：可执行代码（非交互、有错误信息、相对路径调用）
├── references/       # 可选：按需加载的文档（单文件 ≤60,000 字符）
├── assets/           # 可选：模板/图片/数据
└── evals/            # ④ 自定要求：evals.json ≥5 条输出质量用例
```

frontmatter 约束：`name`（≤64，小写+数字+连字符，**必须等于父目录名**，不得首尾/连续连字符）、`description`（≤1024，**必须写"做什么 + 何时用"，并写"何时不用 + 最近替代 skill"**）；可选 `license / compatibility(≤500) / metadata(字符串 kv) / allowed-tools`（实验性，空格分隔预授权工具）。

### 9.2 渐进披露（token 预算的硬设计）

| 阶段 | 加载内容 | 预算 |
|---|---|---|
| 启动（全部 skill） | 只 `name` + `description` | ~100 tok/个 |
| 激活（命中一个） | 整个 `SKILL.md` | <5000 tok（正文 <500 行） |
| 执行（按需） | `references/*`、`scripts/*`、`assets/*` | 单文件 ≤60k 字符 |

### 9.3 触发面 = description（Today ③ 可直接借）

- ④ 的 `references/skill-triggers.md`（156 行）是**「用户这么说 → 加载哪个 skill」的索引**，逐条列举意图短语；并注明"description 才是规范的路由契约，此表只是便利索引"。
- 触发设计三件套：**正向例子（should-trigger ≥3）** + **近似反例（near-miss ≥2）** + **最近替代 skill（negative boundary）**；`## When not to use` 是规范推荐章节。
- `activation-gates.md` 把"装了/可用/被选中/加载成功/执行成功"拆成**五种独立状态**——对应 Today 的"技能清单可见 ≠ 会话可用 ≠ 真的被调用"。

### 9.4 目录工程化（④ 的护城河，非 Today 必需）

- 219 个 skill，每仓一个目录 + `evals/evals.json`（≥5 用例，含 risky/ambiguous 边界）+ 人工向 `README.md`（Why Install / What You Get / Quick Start / Triggers / Requirements）。
- **校验链**：`validate-skills.rb`（frontmatter/行数/链接/README 章节）→ `validate-skill-quality.rb --base`（描述质量）→ `validate-evals.py` / `eval-coverage.py --modified-from`（覆盖率棘轮）→ `check-skill-tests.py --check`（发现/注册）→ `skill_security_scan.py`（第三方技能供应链扫描）→ 生成器 `gen-codex-plugin.rb / gen-claude-marketplace.rb / gen-llms-txt.rb`（清单与 llms.txt 派生，禁止手改）。
- 安全立场：**skill = 可执行能力**，"激活后其指令与脚本以 agent 权限运行"，故 adoption 前必须读 body + 每个 script + 外联面（`vetting-third-party-skills.md`）。

**对照 Today（③/⑥）**：Today 设置页已有"技能 6 个（含 wecom 未授权）"，但只是清单；④ 给出的是**"技能=目录+触发描述+渐进披露+eval清单+打包清单+安全扫描"** 的完整机制。可补：`skill 目录化 + description 触发表 + near-miss 用例 + 授权状态四态`；不必补：219 个领域技能内容。

---

## 10. RAG 实现（② 的 ingestion，薄但边界清楚）

| 环节 | 实现 | 证据 |
|---|---|---|
| 依赖 | 可选：`pip install hermes-financial[rag]`（ChromaDB + llama-index-vector-stores-chroma）；缺依赖时**清晰 ImportError 提示** | `ingestion/index_manager.py:1-45` |
| 切分 | `SecFilingParser.parse(html, metadata)` / `TranscriptParser` → `TextNode`（章节标签进 metadata，如 `section_name: "Risk Factors"`） | `ingestion/sec_parser.py` |
| 索引 | **一域一 collection**：`{doc_type}_{ticker}`（`sec_filings_AAPL`、`transcripts_AAPL`）→ **防跨公司污染**；`PersistentClient(persist_dir)` 进程重启不丢；`VectorStoreIndex` 按 collection 缓存 | `:12-120` |
| 检索 | `query(collection, text, top_k=5, filters={metadata})` → `index.as_retriever(similarity_top_k=top_k)` → 结果回填 `node.metadata["similarity_score"]`（透明化） | `:120-165` |
| 与 agent 集成 | agent 覆写 `get_query_engines()`，把 query engine 包成 `QueryEngineTool` 交给 Function/ReAct agent | `agents/base.py:139-149` |
| **没有** | chunk 大小/重叠策略文档、rerank、hybrid(BM25)、多路召回、query rewrite、评测集 | 全仓无 |

**判定（对照 ⑤/①/③）**：这是"够用级 RAG"——**唯一值得抄的是两条纪律**：①**隔离粒度 = 业务域**（Today 可按 `domain/actor` 分 collection，天然满足 owner 隔离）；②**检索结果显式带 score 与 locator**（接 Today 已有证据链）。Today 现在是"主题键 R1-R5 检索"（无向量），若要加语义检索，②的"分域 collection + 回填 score"是最小改动路径；但要补 ② 缺的 chunk/rerank/评测，否则只是"能跑不通用的 demo RAG"。

---

## 11. 对照 Today 十板块：能补 / 半补 / 不能补

| # | 板块 | Today 现状（据 board-verify） | Hermes 可给什么 | 判定 | 落点建议 |
|---|---|---|---|---|---|
| ① | 采集与事件 | 三信封 Event/Sample/Document、eventJournal、identityKey 去重、探测/入库/判断三事分离 | ② `Source`（含 url/ticker/filing_type/accession/section/retrieved_at）+ `Evidence.locator`；② 的 `SOURCE_RETRIEVED` 事件；②infra cache/rate_limiter/retry | **半补（证据层）** | 借 `Source/Evidence` 字段模型补"证据链 locator"；不动采集探测（Today 更强） |
| ② | 判断层 | decide.js 规则 + 四堆处置 + 六缺件/因果链/关系代价 + fail-closed | ❌ 无判断引擎；MoA 只能提供"多稿" | **不能补** | 不要引入 MoA 主裁决；最多用 reasoner 旁路做对照（已有） |
| ③ | 分类与意图路由 | intentRouter + labelProducer(chat 档) + 9 质量签 | ④ `description` 触发表 + near-miss + `When not to use` + 触发索引；③ personality first-match 规则树 | **能补（机制）** | 引"技能/意图触发表 + 负向边界 + 触发 eval"；标签本体仍用 Today 自己的 |
| ④ | 生成与产物 | docx/xlsx/pptx/pdf 四格式、卡片 v2 五层、SHA-384 内容寻址 + owner 隔离 + 受控下载 | ② documents/excel/charts 工具（python-docx/openpyxl/matplotlib）；② artifact 事件 | **弱补** | 工具实现可参考；产物契约 Today 已更强，别替换 |
| ⑤ | 存储/记忆/画像 | 双轨 version+CAS、两段契约、retrieve R1-R5、**画像无生产者** | ③ memory 预算/nudge/flush/compress、curator stale/archive/consolidate、session_search | **能补（生命周期）** | 补"记忆衰减/策展/字符预算"；候选确认态别换 |
| ⑥ | 管理/偏好/反馈 | manage 层、偏好、反馈 v1→v2、suppression | ③ approvals + command_allowlist + hooks + quick_commands；③ kanban 派发（failure_limit/auto_decompose） | **半补** | 借"审批/白名单/钩子"形态；反馈学习无对应 |
| ⑦ | Feed/批次/简报 | dayKey 稳定 batchId、AES-GCM 密封游标、08/21 简报幂等、浏览 vs 推送语义 | ③ cron（max_parallel_jobs:5/output_retention:50）+ kanban dispatch + background_review 槽 | **半补（调度骨架）** | 只借"定时任务 + 幂等 + 并行上限"；批次/游标 Today 独有 |
| ⑧ | 任务与工具执行 | 4 个白名单工具 + 审批卡 + p5 | ③ toolset 19 类、**tool_loop_guardrails(3/5/3 warn, 7/10/7 hard)**、tool_output 预算、tool_search、terminal 后端抽象、多工具并行 | **能补（最确定的一根）** | 优先补"护栏 + 输出预算 + 后端抽象 + 动态工具可见性" |
| ⑨ | 主动服务与语音 | proactive inbox/tick、心跳、push 供应商/设备两层、voice-bridge | ③ tts/stt/voice 配置、messaging 平台（slack/discord/telegram/whatsapp/mattermost/matrix）、cron/monitor/goals | **弱补（通道）** | 通道矩阵可参考；"该不该开口"策略与语音桥不能补 |
| ⑩ | 身份/计费/运维 | authn sqlite 多设备、billingLedger 三维、release.cjs、p5 2604、备份/回滚、**无告警/无守护/无 soak** | ③ checkpoints/sessions retention/secrets(bitwarden)/updates/gateway scale-to-zero；③ VRAM-token 成本核算法 | **半补（运维形态）** | 借"checkpoint/session 保留/密钥托管"；身份计费本体不能补 |

**合计**：能补 3（⑧、⑤、③机制）· 半补 5（①④⑥⑦⑨⑩ 中的弱项）· 不能补 2（②判断、⑦的批次语义/⑤的两段契约/⑩本体——按"整板块"记则不能补 ②；按"关键机制"记则 4 项不能补）。

---

## 12. "能补哪根"的三个根（回答任务问题）

| 根 | 判定 | 补什么（最小集） | 来源 | 成本/风险 |
|---|---|---|---|---|
| **工具执行** | ✅ **能补、最该补** | ①工具循环护栏（exact/same-tool/no-progress 三级 warn+hard stop）；②工具输出预算（bytes/lines/line-length）；③执行后端抽象（local/容器）；④工具多时"先搜后注入"（tool_search）；⑤审批 aux 槽（便宜模型预审） | ③ `config.yaml:621-635,1134-1139`；② `agents/base.py`；① `tools/base.go` | 低（纯本地逻辑，不依赖外部） |
| **知识检索** | ✅ **能补、但要限范围** | ①"业务域 = collection"的隔离粒度；②检索结果带 `score` + `locator` 回填证据链；③可选的"每域一向量库"作为主题键检索的补充通道（不替换 R1-R5） | ② `ingestion/index_manager.py` + `schemas/source.py` | 中（要 embed + 存储 + 评测；无 rerank/chunk 策略需自建） |
| **多模型协作** | 🟡 **能补"角色路由"，不能补"MoA 主链"** | ①每角色 pin 模型 + 独立超时（aux 槽化）；②fallback 链（本地→云/或 chat→reasoner）；③显式 `/moa` 式旁路开关（默认关）；④草稿入证据链 + 成本计量 | ③ `auxiliary`/`fallback_providers`/`moa.presets`；② per-agent LLM override | 低（路由）；高（MoA：≈3× token、延迟、审计负担、同族多样性低） |

---

## 13. 明确"不能补"的五件事（防止误抄）

1. **判断内核（②）**：Hermes 四个仓都没有"判断/九态/质量签/四堆处置"。② 的 orchestrator 是"任务分派"，不是"判断该不该给用户看"。抄了会破坏 Today 的 fail-closed 与四堆语义。
2. **采集探测与源集迁移（①）**：② 的工具是"拉取型 API 工具"（SEC/FRED/Yahoo/RSS），没有 Today 的 Event/Sample/Document 三信封、identityKey、sourceSet legacy/five_source 迁移。
3. **Feed 批次语义（⑦）**：dayKey 稳定 batchId、AES-GCM 密封游标、`?dayKey=` 历史、浏览 vs 推送双语义——Hermes 只有 cron/kanban 调度，无"批次即身份"。
4. **两段记忆契约（⑤）**：`extract-pending` 候选 → 用户确认 → `memory.json`；Hermes 的 memory 是"模型直接写 + 字符预算 + write_approval 总开关"，没有"候选待确认 + 气泡提示"的产品态。
5. **身份/计费/语音桥（⑩⑨）**：authn 多设备会话、billingLedger 三维对账、release.cjs 版本门禁、voice-bridge 均不在 Hermes 生态内。

---

## 14. 若推进会话要用：5 个最小落地（按性价比排序）

1. **工具循环护栏**（半人日）：在 Today 工具循环里加 `warn_after{exact:3,same:5,no_progress:3}` + `hard_stop{7,10,7}`，超限落 `tool_loop_guard` 事件并终止本轮（fail-closed）。
2. **工具输出预算**（半人日）：`max_bytes/lines/line_length` 截断 + 截断标记写入工具结果（避免把 200KB 日志塞进上下文）。
3. **技能/意图触发表**（1–2 人日）：仿 ④ 给 Today 的 6 个技能各写 `description`（含何时不用 + 最近替代）+ 3 正例/2 反例触发用例；运行时按 description 匹配，而非关键词硬编码。
4. **记忆生命周期**（2–3 人日）：给 `memory.json` 加 `char_limit` 硬预算 + `curator` 周任务（stale 14d / archive 60d / backup 5）+ `nudge_interval` 提示；先解决"只增不减"。
5. **角色路由表**（1 人日）：把 `chat/reasoner` 两档扩成"角色 → 模型 + 超时 + 是否可失败"表（对话/抽取/分类/判断旁路/成文），并把 fallback 链写死；**不上 MoA**。

**反例（不要做）**：把 MoA 接进主对话链；把 skill 数量当能力；用 Hermes 的 `fail-open` 工具错误回喂；把 `ResearchStore` 的内存默认实现当持久化。

---

## 15. 证据索引

| 主题 | URL / 本地留档 |
|---|---|
| ①内核与工具 | `https://raw.githubusercontent.com/Harsh-2909/hermes-go/main/agent/agent.go`（:19-45/:120-175/:206-267/:269-374）· `tools/base.go`(:9-41) · `models/base.go`(:13-43) · `docs/design-docs/tool_call.md` → `arch-hermes-research\Harsh-2909__hermes-go__*` |
| ②编排/溯源/产物 | `https://raw.githubusercontent.com/schnetzlerjoe/hermes/main/hermes/agents/base.py`(:92-255) · `hermes/workflows/base.py`(:31-231) · `hermes/core.py`(:452-601) · `hermes/schemas/source.py` · `docs/events.md` · `docs/provenance.md` → 本地同名 `.txt` |
| ②RAG | `hermes/ingestion/index_manager.py`（一域一 collection / top_k / metadata filter / score 回填） |
| ③MoA/路由/槽位 | `https://raw.githubusercontent.com/InfiniteWhispers/HermesAgent-MultiModel/main/.hermes/config.yaml`（:8-178 providers/toolsets、:181-557 personality、:609-659 checkpoint/compress/kanban、:677-784 auxiliary、:926-1015 memory/delegation/moa/skills、:1119-1214 cron/delegate） · `docs/optimization-guide.md` §6-§9 |
| ④skill 规范 | `agent-skills/SKILL.md` · `agent-skills/references/specification.md`（frontmatter/渐进披露）· `agent-skills/references/activation-gates.md`（五态）· `references/skill-triggers.md`（触发表）· `.codex-plugin/plugin.json` · `.claude-plugin/marketplace.json` · `scripts/{validate-skills.rb,validate-evals.py,eval-coverage.py,skill_security_scan.py}` |
| Today 十板块口径 | `C:\todaycap\board-verify-三板块.md`（①②③）· `board-verify-456.md`（④⑤⑥）· `board-verify-78.md`（⑦⑧）· `board-verify-9.md`（⑨）· `board-verify-10.md`（⑩） |
| 双档 deepseek | `Today-H5-Prototype\lib\llm.js:9-28`（chat/reasoner 矩阵 + thinking/reasoning_effort）· `lib\llm-matrix.test.mjs:18-21` |

---

## 16. 未覆盖 / 待核

- ③仓的 MoA **实现代码不在仓内**（在上游 NousResearch Hermes runtime），本报告只能确认其配置语义、默认值与"匿名化"声明，**未验证其并行度/失败降级/草稿是否落库**——标"待核"。
- ②仓未读：`tools/sec_edgar.py`(24KB)、`core.py` 前 450 行、`ingestion/sec_parser.py` 的章节切分细节、`infra/{cache,rate_limiter,retry}.py` 的具体策略——只按 README/docs 与已读代码的结论，不外推。
- ④仓 219 个 skill 只抽读 3 个（`agent-skills` 元技能、`code-review`、`multi-agent-coordination`），未做全量质量判定；其 `evals.json` 的 grader 语义未验证。
- ①仓未读 `models/openai/openai_chat.go`（工具 schema 转换细节），故"Tool→provider 格式"的实现细节标"待核"。
- Today 侧未复核：本轮只引用既有 board-verify 结论，**未重跑 p5/未实机回归**；若要把 §14 落地，需推进会话按 Today 的 `archtest/fiveLayers` 与 p5 门禁补测。
- 本报告为**只读调研**：未改任何本地代码/规格；原始下载物在 `C:\todaycap\arch-hermes-research\`（可删）。

## ⚠️ 交叉验证修正（2026-12-05，独立核验 9 条：6 属实/2 夸大/1 错误）

| # | 原断言 | 修正 |
|---|---|---|
| H4 | hermes-go "73 文件（源码 ~9 个包）" | ⚠️ **夸大**：GitHub tree=73 **entries（48 文件+25 目录）**；`.go` 39 个，**库包仅 6 个**（agent/models/models.anthropic/models.openai/tools/util） |
| H6 | hermes-financial "126 文件（34 模块+340 测试）" | ⚠️ **夸大**：tree=126 entries=**105 文件+21 目录**；`hermes/` 下 `.py` 49 个（非 `__init__` 40 个）；"34 模块"无对应口径 |
| H8b | ④仓 "5870 文件 / 219 条 skills" | ❌ **错误**：tree=5870 entries=**4807 文件+1062 目录**（虚高 22%）；plugin.json 实际 **192 条** skills 路径 |
| 补 | 工具执行 | 修正：**hard_stop_enabled 默认 false**（非 true） |

**核验结论**：机制层（fail-open 循环/handoff 拓扑/SharedState 桶名/Source-Evidence/event_sinks/MoA 配置）**逐行吻合**；问题集中在规模类数字（tree entries 当文件数），"能补⑧工具执行"结论成立。
