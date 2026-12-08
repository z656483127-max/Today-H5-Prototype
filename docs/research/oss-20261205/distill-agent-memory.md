# 记忆系统调研蒸馏：awesome-agent-memory → Tomorrow 七刀对照

> 性质：只读调研（web_fetch GitHub README / REST API / 源码结构文档，未改本地任何代码）
> 日期：2026-12-05 · star/活跃度为当日 GitHub REST API 快照
> 对象：[mnemoverse/awesome-agent-memory](https://github.com/mnemoverse/awesome-agent-memory)（CC0 清单，分：托管 API / 开源框架 / 工作流模板 / MCP 服务器 / 基准 / 论文）

---

## 一、清单概况与调研方法

清单收录约 90+ 系统。按 star×活跃×个人助手记忆相关度筛选候选 → REST API 取 star/pushed_at → 深读 4 家 README（engram、cass_memory_system、Mem0、LangMem）。

**口径声明**：engram、cass_memory_system 不在清单内（清单内对应物：FTS5 路线的 Synapse/Keepfold；程序性记忆路线的 LangMem/Mem0 过程记忆），按用户点名作外部补充深读。

---

## 二、Top 10 记忆系统（star / 活跃 / 个人助手相关度）

| # | 项目 | ★ (2026-12-05) | 最近 push | 机制一句话 | 对 Tomorrow 的价值 |
|---|---|---|---|---|---|
| 1 | [Mem0](https://github.com/mem0ai/mem0) | 70,081 | 2026-12-04 | LLM 事实抽取 + 实体链接 + 多信号检索（语义+BM25+实体融合）+ 时间推理；ADD-only 累积 | 记忆抽取标准件；LoCoMo 92.5/LongMemEval 94.4 |
| 2 | [Cognee](https://github.com/topoteretes/cognee) | 33,847 | 2026-12-04 | 文档/代码/对话 → 知识图谱；remember/recall 两操作 | 图谱记忆路线参照 |
| 3 | [Graphiti/Zep](https://github.com/getzep/graphiti) | 33,318 | 2026-12-04 | 双时态知识图谱 + 混合检索（语义/关键词/图） | 时态事实"当时 vs 现在"口径 |
| 4 | [Supermemory](https://github.com/supermemoryai/supermemory) | 32,060 | 2026-12-05 | 向量+关键词混合、用户画像、连接器 | 画像+混合检索参照 |
| 5 | [MemOS](https://github.com/MemTensor/MemOS) | 12,580 | 2026-12-05 | 记忆 OS、混合检索、跨任务技能复用，**含 DeepSeek Harness 插件** | 同生态（DSH）可直接参照 |
| 6 | [engram](https://github.com/Gentleman-Programming/engram)（清单外·用户点名） | 8,414 | 2026-11-24 | 单 Go 二进制，SQLite + **FTS5**，MCP/HTTP/CLI/TUI | **FTS5 全文检索零依赖样板** |
| 7 | [Honcho](https://github.com/plastic-labs/honcho) | 8,392 | 2026-12-04 | 每条消息按 peer 存，后台推导用户画像；DSH 插件 | 画像闭环（≈我们 memorySummary 真空缺） |
| 8 | [Letta](https://github.com/letta-ai/letta-code) | 3,967 | 2026-12-05 | MemGPT 血统：自编辑记忆块 + Git 背书上下文（MemFS） | 记忆块自我更新口径 |
| 9 | [Memary](https://github.com/kingjulio8238/Memary) | 2,663 | 2024-10（停更） | Neo4j 知识图谱，实体按广度+新近度跟踪 | 仅机制参考，不建议依赖 |
| 10 | [LangMem](https://github.com/langchain-ai/langmem) | 1,808 | 2026-11-16 | 语义/情景/**程序性**三类记忆 SDK + 后台记忆管理器 | 程序性记忆 + 热路径/后台双通道 |

**荣誉提名**：MemoryOS（1,634★，EMNLP 2025 Oral，短/中/长期分层记忆 OS，最贴合"个人助手"）、[cass_memory_system](https://github.com/Dicklesworthstone/cass_memory_system)（490★，程序性记忆，用户点名）、ZenBrain（31★，FSRS 间隔重复 + 7 层神经科学分层——**半衰期遗忘的现成算法**）、Synapse/Keepfold（清单内 SQLite FTS5 同类）。

---

## 三、深度蒸馏（4 家 × 统一五维）

### 1. engram — SQLite+FTS5 本地记忆（架构/数据模型/记忆机制/判断路由/工具执行）

- **架构**：单 Go 二进制 + 一个 SQLite 文件（`~/.engram/engram.db`）；四入口同库（CLI / HTTP API / MCP stdio / TUI）；无 Node/Python/Docker。项目感知：显式项目 → `ENGRAM_PROJECT` → cwd 探测 → `--all` 全局；`project_transition_conflict` 防项目迁移静默改范围。
- **数据模型**：observation（内容 + 类型 + 时间线）+ 会话（session_start/end/finalize）+ **稳定 `topic_key`**（如 `architecture/auth-model`，演进主题复用同键更新而非新建竞争记忆）。结构化记忆模板：**What / Why / Where / Learned** 四段。
- **记忆机制**：无向量、无 LLM——纯 FTS5 全文索引 + 时间线 + 主题键；**冲突浮出**（保存时标记相关/冲突记忆让 agent 裁决）；`mem_consolidate` 合并需先预览+显式确认。
- **判断路由**：不判重要性；检索靠 agent 自觉执行"操作合同"：**先 orient → 检索防重复 → 渐进取回（search→timeline→get）→ 只存值得存的 → 会话末留 handoff → 压缩后恢复**。"策展记忆，不是转录水槽"。
- **工具执行**：27 个 MCP 工具按意图分组（确认项目/mem_current_project、恢复上下文/mem_context、检索/mem_search、存/更新/mem_save·mem_update·mem_suggest_topic_key、交接/mem_session_summary、审旧/mem_review·mem_judge·mem_compare、诊断/mem_doctor）。

### 2. cass_memory_system — 程序性记忆 + 置信衰减

- **架构**：三层认知架构 = **情景记忆**（cass 搜索引擎扫全 agent 原始会话 JSONL）→ **工作记忆**（Diary 结构化会话摘要：成果/决策/挑战/结果）→ **程序性记忆**（Playbook YAML 规则条）。ACE 管线：reflect（自动复盘）+ curate（LLM 提炼规则，LLM 可换 cli/ollama/网关，有日/月预算闸门）。**优雅降级**：无 cass→仅评分；无 LLM→确定性复盘；离线→缓存。
- **数据模型**：PlaybookBullet{id, content, category, scopeKey, feedbackEvents[{type:helpful|harmful, ts}], maturity, decay}；OutcomeEvent{outcome, rulesUsed, workspace, transcriptEvidence}；反模式条（AVOID:）。全局 playbook + 仓库级 playbook（仓库不能覆盖敏感路径/限额）。
- **记忆机制**：**effectiveScore = Σ decayedHelpful − 4×Σ decayedHarmful**，半衰期 90 天（每条规则可单独设 `confidenceDecayHalfLifeDays`）；成熟度状态机 candidate →(3+ helpful, 有害<25%) established →(10+ helpful, 有害<10%) proven；有害>25% → deprecated；**反模式反转**：有害≥3 且 >2× 有益 → 规则退役并反转成 PITFALL 警告。**证据闸门**：新规则须在历史会话中检索到独立佐证（例：5 个独立会话支持才 ACTIVE），scopeKey 不匹配的证据视为中性；Python 例子不能佐证 Rust 规则。内联反馈 `// [cass: helpful b-8f3a2c]` 自动解析入反馈账本；outcome 事件幂等重放（request-id）。
- **判断路由**：**开工前 `cm context "<task>"`** 返回 relevantBullets（effectiveScore+maturity+relevanceScore+reasoning）、antiPatterns、historySnippets（local/remote 标注）、suggestedCassQueries；relevance 决定检索、feedback 只做重排（feedbackWeight 有界）；token 预算（contextTokenBudget 4000、--limit、--min-score、--no-history）。
- **工具执行**：CLI/MCP 双入口，`--json` 机器可读（stdout=data, stderr=诊断，exit 0=成功，错误带 code+hint+retryable）；协议 START(context)→WORK(引用规则 id)→FEEDBACK(内联注释)→END(自动学习)；跨 agent/跨机器（SSH remoteCass，需显式 consent + 审计日志）。

### 3. Mem0 — 事实抽取 + 多信号检索 + 时间推理

- **架构**：memory.add(messages)/search(query, filters, top_k) 两原语；用户/会话/Agent 三级记忆；库/自托管 server/云三形态；LLM 必须（默认 gpt-5-mini + text-embedding-3-small）。
- **数据模型**：抽取后的事实记忆 + 实体 + 时间戳；**2026-04 新算法：单遍 ADD-only 抽取（无 UPDATE/DELETE，记忆只累积不覆盖）**，agent 确认过的动作作一等事实；实体跨记忆链接。
- **记忆机制**：**多信号检索** = 语义向量 + BM25 关键词 + 实体匹配三路并行打分融合；**时间推理**：对"当前状态/过去事件/未来计划"类查询排出正确的带日期实例；单遍检索（无 agent 循环），top_200 预算，约 7K token。基准：LoCoMo 92.5 / LongMemEval 94.4 / BEAM(1M) 64.1。
- **判断路由**：无判断层——检索时机由宿主 agent 决定；filters 按 user/session/agent 隔离。
- **工具执行**：SDK + CLI + MCP + skills（`mem0 add/search`，agent 可自助 mint key）。

### 4. LangMem — 语义/情景/程序性三库 + 双通道

- **架构**：核心 API 与存储解耦（任意 store + 语义索引）；**热路径**（agent 在对话中调 create_manage_memory_tool / create_search_memory_tool 自主存取）+ **后台记忆管理器**（自动抽取/合并/更新，debounce 式离线跑）。
- **数据模型**：LangGraph Store 命名空间分区记忆（(memories, user_id)），嵌入索引。
- **记忆机制**：程序性记忆（知识/规则/write_rules 指令）与语义（事实/偏好）、情景（过去对话）分库；后台 consolidation 做抽取-去重-更新三件套。
- **判断路由/工具执行**：agent 决定何时存/何时搜（"不用特殊指令，正常聊天即可"）；热路径可配成不显式搜索也自动注入。

---

## 四、对照 Tomorrow 七刀：缺口与差异

| 刀 | Tomorrow 现状（2026-12-04） | 调研系统对应机制 | 缺口判定 |
|---|---|---|---|
| ① 采集 | tomorrow_events 10 channel + identityKey + fourHashes（SHA-256）+ supersedes；Sample/Document 已契约未生产；实体归一仅 key 级 | engram 项目/session 双维度；cass 跨 agent 原始日志摄入 | 小缺口：**会话维 + 跨 agent 源**（我们只有事件链，无会话交接视图） |
| ② 判断 | 5 特征（imp/urg/novelty/actionable/evidence），decision 四态，红线无评分；userFacts 来源 null 槽位 | cass 开工前 context 检索（判断前先取记忆）；Mem0 时间推理（"此刻意味着什么"需 dated instance） | **中缺口：判断前无记忆检索钩子**；时间推理缺失 |
| ③ 分类 | 4 轴 + 路由表 inform/act+now/decide/record，unknown→待确认，AI 只打标签 | cass 证据闸门（新规则须历史佐证才转正）——分类的 record 动作可直接复用 | 小缺口：record 动作无"证据佐证"校验 |
| ④ 生成 | ❌ 契约未写 | 无直接对应（记忆域外） | 不在本次范围 |
| ⑤ 存储 | 三层齐表；中间层 memories/relations/**patterns**/insight_candidates/global_state；**memorySummary/userFacts 运行时零实现（真空缺）**；无 FTS、无向量 | **engram FTS5**；Mem0 实体链接+多信号检索；Honcho 后台画像推导；ZenBrain FSRS | **大缺口：①全文/语义检索 ②画像闭环 ③半衰期遗忘** |
| ⑥ 管理 | capabilities/偏好哈希/反馈回流（H3 影子+7 天降档） | **cass 置信衰减+成熟度+反模式反转**（90 天半衰期、有害×4）；反馈事件幂等账本 | **中缺口：patterns 无置信生命周期**；反馈账本可对齐 |
| ⑦ 呈现 | 批次流+卡片+多入口 ✅ | engram TUI 记忆浏览/审旧视图 | 小缺口：记忆审旧/冲突呈现无入口 |
| 横向 | 实时 WS 未接/复盘 diaries 无 job/全局关联缺 | LangMem 热路径+后台双通道 = 我们"实时/复盘"横行的现成结构 | 中缺口：双通道结构可借鉴 |

---

## 五、可复用点（按优先级，全部可"先契约→旁路→默认关"）

1. **FTS5 全文检索（最优先，零依赖零模型）**：engram 实证 SQLite+FTS5 即可支撑个人助手级记忆检索（无向量库）。落点：`memories`/`tomorrow_events` 建 FTS5 虚拟表（bm25 排序）+ `mem_search`/`mem_context` 两个工具。清单内 Synapse/Keepfold 同款路线佐证。**直接填补我们"检索只有 identityKey/表扫"的空白**。
2. **程序性记忆带置信生命周期**：cass 的 patterns 机制可 1:1 映射到我们已有的 `patterns` 表——补 4 字段：feedbackEvents、effectiveScore（内部排序，不外显，兼容红线）、maturity（candidate/established/proven）、decayHalfLife。反模式反转 + 证据闸门（新 pattern 须在 events 里检索到佐证才转正）对齐"AI 只打标签，程序执行动作"。
3. **画像闭环补完（memorySummary→userFacts）**：Mem0 的 ADD-only 累积 + 实体链接 + 时间推理 + Honcho 后台推导，正是我们真空缺的参考实现；userFacts 回喂判断层 = ②刀 5 维标注新增来源。
4. **判断前检索合同**：engram"search before repeating"与 cass"cm context before task"合成一条：decideFeed 前挂 `mem_context(task)`（BYPASS 默认关），返回候选记忆注入判断上下文——成本一次 FTS 查询。
5. **半衰期遗忘（ZenBrain FSRS / MemoryBank 遗忘曲线）**：SPEC 已列"记忆半衰期/禁忌记忆"为缺口；FSRS 是成熟调度算法，可在 ⑤存储旁路实现"半衰期降档→封存"，与 ⑥ 的 7 天降档统一成一条衰减配置。
6. **工具契约五件套**：engram 27 工具裁剪为 5（save/search/context/handoff/review），全部走现有旁路开关纪律与反例测试。

---

## 六、红线与纪律兼容性

- **"无评分/百分比/置信度"红线**：cass effectiveScore 属内部排序字段，不进入卡片/API 输出；沿 knife-order-review 口径——枚举（maturity）+ 来源标注 + confidence 默认 null。
- **"AI 只打标签，程序执行动作"**：cass/engram 同构（LLM 只做 reflect/curate，评分、衰减、反转、遗忘全在代码），无冲突。
- **旁路默认关**：所有复用机制先契约（STORE-MAP 补节）→ 独立模块 → `FEEDBACK_*_BYPASS` 默认关 → 反例全绿，不碰 judge4/decideFeed 签名与黄金 6/6。

## 七、一句话结论

**FTS5 全文检索（engram）、程序性记忆置信生命周期（cass）、画像闭环与时间推理（Mem0/Honcho）三大机制可复用，全部能按"先契约、旁路实现、默认关"落地在 ⑤存储/⑥管理/②判断，无需引入向量库，不触碰红圈与红线。**

## ⚠️ 交叉验证修正（2026-12-05，独立核验 7 条：6 属实/0 夸大/0 错误/1 无法验证）

| # | 原断言 | 修正 |
|---|---|---|
| 7 | MemOS 含 DeepSeek Harness 插件；Honcho 有 DSH 插件 | ⚠️ **无法验证**：本次未拉取 MemTensor/MemOS 与 plastic-labs/honcho 的 README/插件清单——"DSH 插件"是易编造的生态标签，**引用前需补证** |
| star | Mem0 70k/Cognee 33.8k/Graphiti 33.3k/engram 8.4k | ✅ **属实**：4/4 抽查一致（误差 0-2，同日快照时序） |

**核验结论**：star 数字与 engram 机制描述属实；唯一无法验证项（DSH 插件标签）已标注。
