# OSS 记忆系统蒸馏报告（线 3）：MemoryOS / MemMachine / neo4j agent-memory

> 调研方式：只读 web_fetch（GitHub README、官方文档、源码文件、arXiv 摘要），未改本地任何代码。
> 日期：2026-12-05 ｜ 作者：agent-106（oss-distill child 3）
> 对照对象：Tomorrow 记忆五阶段（候选→确认→正式→画像→引用）+ 树形七刀（①采集 ②判断 ③分类 ④生成 ⑤存储 ⑥管理 ⑦呈现）

---

## 0. 一句话总览

三家在「分层」上高度趋同（都在做 working/episodic/semantic 三层），真正的差异化在三处：**MemoryOS 的"热量驱动晋升+容量淘汰"（最接近 Tomorrow 候选→正式的自动侧）、MemMachine 的"引用表+检索路由 Agent"（最接近 Tomorrow 画像→引用）、neo4j 的"POLE+O 图模型+TOUCHED 审计边"（最接近 Tomorrow 的图检索与整理）。** Tomorrow 独有的「用户确认门禁」三家都没有——这是我们的护城河，不是缺口。

---

## 1. ① BAI-LAB/MemoryOS（EMNLP 2025 Oral，arXiv:2506.06326，Apache 2.0）

**"记忆操作系统"概念**：借操作系统存储分层（寄存器→缓存→内存→磁盘）比喻，把记忆分成三级存储单元，四个核心模块：Storage（存储）/ Updating（更新）/ Retrieval（检索）/ Generation（生成）。LoCoMo 基准 F1 +49.11%、BLEU-1 +46.18%。

### 架构与数据模型（源码：memoryos-pypi/ 下 short_term.py / mid_term.py / long_term.py / updater.py / retriever.py）

| 层 | 单元 | 容量（默认） | 淘汰策略 |
|---|---|---|---|
| 短期 short_term | 原始 QA 对 | 10 | FIFO（弹出最旧） |
| 中期 mid_term | session（含 pages：QA 对+embedding+关键词+摘要） | 2000 | **LFU**（超容量淘汰最少访问 session） |
| 长期 long_term | 用户画像 profile + 用户私有知识 + 助手知识 | 100 | 容量上限 |

### 记忆机制（关键公式，源码实证）

- **晋升 1（短→中）**：短期满时批量弹出 → LLM 做「对话连续性判断」把页面链成 pre_page/next_page 链 → 多主题摘要+关键词（multi-summary）→ 按 **摘要 embedding 余弦 + 关键词 Jaccard** 计算与已有 session 的相似度，≥0.6 并入旧 session（同主题归并），否则新建 session。即：**淘汰=压缩归并，不是删除**。
- **晋升 2（中→长）**：segment「热量」`H = α·N_visit + β·L_interaction + γ·R_recency`（α=β=γ=1，R 为 24h 半衰期的时间衰减）。热量超阈值（默认 5.0）→ LLM 分析该段 → 更新用户画像 / 追加私有知识 / 追加助手知识。**检索命中会 +N_visit 加热——越被引用越"正式"，自强化闭环**。
- **遗忘**：FIFO（短期）+ LFU（中期）+ 热度时间衰减（中期变冷）+ 容量上限（长期）。无用户确认步骤。

### 检索与集成

- 检索：三路并行（中期 FAISS 内积找 top-k session → session 内逐 page 打分 → 堆选 top-N 页（检索队列容量 7）；用户知识；助手知识）+ 画像注入生成。阈值：segment 0.1 / page 0.1 / knowledge 0.01，可配 similarity_threshold。
- 集成：PyPI 类库（add_memory / get_response / get_user_profile 三个 API）+ **MCP Server 三工具**（add_memory / retrieve_memory / get_user_profile）+ ChromaDB 变体 + Docker + 可视化 Playground。全 LLM 走 OpenAI 兼容接口。

---

## 2. ② MemMachine/MemMachine（Apache 2.0，"universal memory layer"）

### 架构与数据模型

| 记忆类型 | 内容 | 存储 |
|---|---|---|
| Working（工作） | 当前会话上下文 | 进程内/会话 |
| Episodic（情节） | 跨会话对话，图结构 | Neo4j 图库（新版支持 event 后端+向量库） |
| Profile/Semantic（语义画像） | 用户事实/偏好 | PostgreSQL（pgvector） |

- **prof 表**（SQL 实证）：`set_id / category / tag / feature / value / embedding / metadata`——两级 KV（tag→feature→value），如 tag=Preferences, feature=likes_pizza, value=Margherita。**维度变更即失效，换 embedding 模型必须重灌**（对我们换模型是同样教训）。
- **citations 表**（SQL 实证）：`profile_id ↔ episode_id` 主键对，外键级联。**每一条画像事实都能溯源到产生它的那条对话**——这是 Tomorrow「画像→引用」五阶段的现成落地模板。
- Episode store：原始 1 消息 = 1 episode；长期记忆 = 从短期生成的 episode 批次，经 **reranker 排序 + 高频去重**。
- Neo4j 图：User/Discussion/Fact/Product 等节点，DISCUSSED/ABOUT/RELATED_TO 关系；「衍生洞察」（如 User--EXPRESSED_FRUSTRATION_ABOUT-->Bug）也入图可查。

### 记忆机制（提取/确认/整理/遗忘）

- 提取：embedder 把用户/agent 语言拆成可计算派生 → reranker 与长期桶比对 → 入对应库；LLM 分析对话抽结构化知识入 prof（带 embedding 与引用）。
- 确认：**无用户确认**，全自动；"去重高频命中"充当弱确认（多证据自动合并）。
- 遗忘：文档明确「低相关/过时信息选择性降权或遗忘，防记忆膨胀」；检索 Agent 计划用 RL 微调持续优化（愿景层）。

### 检索（判断路由亮点）

- 普通路径：向量检索 + reranker，返回 top 匹配。
- **agent_mode=true 智能路由**：`ToolSelectAgent` 判复杂度 → `MemMachineAgent`（直查）/ `SplitQueryAgent`（拆子查询并行）/ `ChainOfQueryAgent`（多跳证据链，逐跳查"CEO→配偶→公司"并做 sufficiency 校验，max_attempts/confidence_score 可配）。**遥测可解释**：selected_tool、queries、memory_search_called、confidence_scores。
- 集成：Python/TS SDK + REST + MCP（stdio/http）；LangChain/LangGraph/CrewAI/LlamaIndex/AWS Strands/n8n/Dify/FastGPT；5 行代码接入；group/agent/user/session 四级租户作用域。

---

## 3. ③ neo4j-labs/agent-memory（Apache 2.0，Neo4j Labs，graph-native）

### 架构：三层记忆（明确"层名指角色，不代表自动过期"，生命周期是策略选择）

| 层 | 存什么 | 检索 |
|---|---|---|
| Short-term | 会话/消息（保序、持久化，非进程内） | 向量+文本 |
| Long-term | 知识图谱：实体/偏好/事实 | 图遍历+向量候选 |
| Reasoning | 任务步骤/工具调用/观察/结果（执行记录） | 相似任务检索 + 审计 |

- **数据模型 POLE+O**：Person/Object/Location/Event/Organization 五大类 + 子类型升级为图标签（如 `:Entity:Object:Vehicle`）；`:MENTIONS` 连 Message→Entity，`:RELATED_TO` 带关系名属性；trace 经 `:INITIATED_BY` 连触发消息。类型与身份两分：同名不同类不算重复（防错误归并）。

### 记忆机制

- 提取管线可插拔三档：spaCy（训练标签）/ **GLiNER2.5（零样本，标签+描述当标注指南）**/ LLM（schema+prompt），**同一次解析带出类型化关系**；后台富化（Wikipedia/Diffbot）；实体解析与去重（Bolt 0.7.0 起消息摄入默认解析实体，跨 POLE+O 类型永不比较）。
- 整理：`client.consolidation.dedupe_entities(...)` 合并实体对；buffered 写（fire-and-forget）不阻塞 agent 响应。
- 审计：**:TOUCHED 边**从推理步骤显式指到实体——"这个结论摸了哪些记忆"，可索引审计；TraceOutcome 记录失败工具调用。
- 遗忘：无自动遗忘；有 dedup（归并）与多租户作用域，明确"持久期是策略选择"。

### 检索（三层上下文压缩漏斗，NAMS）

- **getContext 三档压缩**：recent messages（原文）→ **observations**（消息窗口摘要）→ **reflections**（观察的再综合，跨压缩阈值才生成）。不同集成用不同档：Vercel AI SDK 把 reflections+observations 折叠成一条系统消息，重放 recentMessages；失败则回退平铺历史。
- 混合检索哲学（文档原话级）："向量相似给出候选，图关系给出上下文——相似文本未必同一实体，邻近节点未必相关"。
- MCP：core 6 工具 / extended 16 工具两档 profile，按上下文开销选择；`adopt_existing_graph` 可把已有生产图直接当长期记忆；Python+TS 双 SDK 同模型，跨语言行为一致性用 TCK 规范套件强制。
- 集成：LangChain/PydanticAI/Google ADK/Strands/CrewAI/LlamaIndex/OpenAI Agents/Microsoft Agent/Vercel AI SDK（provider/middleware/tools/lifecycle-hooks 四种模式）。

---

## 4. 横向对照表（五问）

| 维度 | MemoryOS | MemMachine | agent-memory | **Tomorrow 现状** |
|---|---|---|---|---|
| 分层 | 短/中/长三级（OS 存储类比） | 工作/情节/画像三类 | 短/长/推理三层 | 候选/正式/画像 + 引用（状态机而非存储层） |
| 提取 | LLM 摘要+关键词（晋升时） | LLM 抽结构化事实 | 三档可插拔抽取器+同解析出关系 | 规则模板+模型双通道，候选入队 |
| 确认 | 无（自动晋升） | 无（rerank+高频去重） | 无（去重+审计） | **用户确认门禁（独有）** |
| 整理 | 主题归并（相似度0.6）+页面链 | episode 批+去重 | dedupe_entities+TOUCHED | 候选 ack/纠正、正式化 |
| 遗忘 | FIFO+LFU+热度衰减+容量 | 降权过时信息（弱） | 无自动遗忘，策略选择 | 基本无（内测未做） |
| 检索 | 三路并行向量+热量加权 | 向量+reranker+多跳路由 Agent | 向量候选+图上下文+三档压缩 | 语义召回（当前） |
| 集成 | PyPI+3 工具 MCP | SDK×2+REST+MCP+8 框架 | SDK×2+MCP 两档+10+框架 | 自有 API/feed |

---

## 5. 对照 Tomorrow 七刀的可复用点（重点）

### 5.1 五阶段映射结论

- Tomorrow 的「候选→确认」在 OSS 生态里是**稀缺设计**：三家全部全自动入正式库，唯一近似确认的是 MemoryOS 热量（多证据累积才晋升）和 MemMachine 高频去重。**建议保留用户确认门禁，但在"候选"上加自动证据强度**（热量/频次/引用次数），让"确认"从用户唯一动作变成"用户确认 + 系统建议已就绪"双通道。
- 「画像→引用」：**MemMachine citations 表是五阶段末尾的现成 schema**——Tomorrow 的引用阶段可以落地为 profile_id↔源记录 id 的联结表（含外键级联删除）。
- 「整理」：**agent-memory 的 dedupe_entities + TOUCHED 是 Tomorrow 整理刀缺的审计闭环**；MemoryOS 的主题归并（相似度阈值并入 session）可直接用于正式记忆去重。

### 5.2 对照七刀的具体可复用清单

| Tomorrow 刀 | 可学机制 | 来源 | 优先级 |
|---|---|---|---|
| ① 采集 | 可插拔抽取器管线（spaCy/GLiNER2.5/LLM）+ 同解析出类型化关系 | agent-memory | P0（补 classify material≈0 的文本标签缺口） |
| ② 判断 | **热量公式 H=αN_visit+βL_interaction+γR_recency** 作为候选→正式的证据强度；检索路由复杂度判定（direct/split/chain + confidence） | MemoryOS / MemMachine | P1 |
| ③ 分类 | POLE+O 实体五类+子类型标签；prof 的 tag→feature→value 两级结构 | agent-memory / MemMachine | P1（先文本标签器再谈） |
| ④ 生成 | 晋升时才生成摘要/关键词（而非每轮）；三档压缩漏斗（messages→observations→reflections，跨阈值才生成上层）——省 token 的"生成刀"接法 | MemoryOS / agent-memory | P0（生成刀生产接线正是当前缺口 P0-1） |
| ⑤ 存储 | 按访问模式分库：图存情节、SQL 存画像、向量存检索；每层显式容量+淘汰策略 | 三家一致 | P1（STORE-MAP 补容量/淘汰语义） |
| ⑥ 管理 | **遗忘机制**：LFU+热度衰减+容量上限（MemoryOS）+ 持久期策略化（agent-memory）+ TOUCHED 审计边 + citations 溯源表 | 三家 | P0（⑥是七刀最虚的一刀，抄现成最划算） |
| ⑦ 呈现 | 检索遥测可解释（selected_tool/confidence_scores）；记忆可视化 Playground；溯源引用随卡片展示 | MemMachine / MemoryOS / agent-memory | P2 |

### 5.3 不建议照搬的

1. **全自动入正式库**（三家一致）——个人助理场景信任风险高，Tomorrow 的确认门禁更有价值。
2. **MemMachine 的 RL 微调检索 Agent**——愿景层，无成熟实现，投入产出比低。
3. **MemoryOS 三工具 MCP 粒度太粗**（add/retrieve/profile 三个工具）——Tomorrow 已有更细的 API 面，不必对齐。

---

## 6. 给 lead 的三条建议（按性价比）

1. **P0：给 ⑥管理刀补"遗忘+审计"契约**——抄 MemoryOS 淘汰语义（容量+LFU+热度衰减，公式简单可测）+ agent-memory 的 TOUCHED 边与 citations 溯源表；两者都是"先契约后实现"模式，符合 Tomorrow 纪律，且能同时补五阶段"引用"的落地 schema。
2. **P0：生成刀接"阈值触发+分层压缩"**——feed/brief 生成不必每轮全量，学 NAMS 三档漏斗（原文→观察→反思），跨阈值才生成上层，直接服务 P0-1 生成刀生产接线。
3. **P1：候选侧加"热量/证据强度"评分**——保留用户确认，但让候选队列自带多证据排序（出现次数/检索命中/交互长度/时间衰减），确认页按强度排序，把"待确认"变成"建议确认"。

---

## 7. 来源清单（本次只读抓取）

- MemoryOS：https://github.com/BAI-LAB/MemoryOS（README、memoryos-pypi/{updater.py, mid_term.py, retriever.py} 源码）、https://arxiv.org/abs/2506.06326、https://bai-lab.github.io/MemoryOS/docs
- MemMachine：https://github.com/MemMachine/MemMachine、https://docs.memmachine.ai/{open_source/memory_types, open_source/databases, open_source/retrieval_agent_architecture, core_concepts/agentic_memory, core_concepts/agentic_workflow}.md
- agent-memory：https://github.com/neo4j-labs/agent-memory、https://neo4j.com/labs/agent-memory/explanation/{poleo-model, memory-types, context-tiers}/

## 8. 待核/局限

- MemMachine 的 episode batch 生成触发条件（何时短→长）文档未给出精确阈值，标注"待核"。
- MemoryOS 中期热度在检索命中时更新、晋升分析在 memoryos.py 主类触发，本次未逐行读 memoryos.py 与 long_term.py（12KB/8KB），热晋升的精确调用点以文档描述为准。
- agent-memory 的 NAMS 三档压缩阈值参数（token 阈值）未在公开页列出。
- 三家 star 数与"高评分"口碑未做社区数据统计（本线以官方文档/源码为准）。

## ⚠️ 交叉验证修正（2026-12-05，独立核验 8 属实/0 夸大/0 错误/1 未核）

| # | 原断言 | 修正 |
|---|---|---|
| 9 | neo4j-labs/agent-memory：POLE+O、`:TOUCHED` 审计边、getContext 三档压缩、MCP core 6/extended 16 | ⚠️ **本轮未核**：抓取预算内未拉取该仓详情——引用前需补证 |
| 机制 | MemoryOS 热量晋升/遗忘、MemMachine prof+citations | ✅ **属实**：容量默认值/热量公式与阈值/citations 外键级联逐字核到；"EMNLP 2025 Oral" 是仓库 description 原文非夸大 |

**核验结论**：三家记忆系统机制描述高保真；唯一未核项已标注。
