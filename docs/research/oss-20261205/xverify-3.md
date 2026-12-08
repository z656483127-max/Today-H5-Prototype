# 核验：distill-3.md（MemoryOS / MemMachine / neo4j agent-memory）

> 核验方式：只读。GitHub API（repo/license/star/description）+ arXiv abs + raw 源码（memoryos.py、short_term.py、mid_term.py、README）+ MemMachine 官方文档（docs.memmachine.ai memory_types.md、databases.md、retrieval_agent_architecture.md）。未改本地代码。
> 核验日期：2026-12-05。抽查 9 条关键断言。

## 结论

**机制描述基本全部属实：8 条属实、0 夸大、0 错误、1 条本轮未核。** 报告里最容易编造的数值（容量默认值、热量公式与阈值、citations 外键级联）都逐字核到；MemoryOS 的 "EMNLP 2025 Oral" 也不是夸大——仓库 description 原文即 "[EMNLP 2025 Oral]"。

## 断言逐条

| # | 报告断言 | 结论 | 证据 |
|---|---|---|---|
| 1 | MemoryOS 存在；EMNLP 2025 Oral；arXiv:2506.06326；Apache-2.0；LoCoMo F1 +49.11%、BLEU-1 +46.18% | 属实 | API：license apache-2.0、stars 1,634、description 原文 "[EMNLP 2025 Oral] MemoryOS is designed to provide a memory operating system…"；arXiv abs 与 README 均写 49.11/46.18 |
| 2 | 容量默认：short 10 / mid 2000 / long 100 / retrieval_queue 7 | 属实 | `memoryos.py` 默认参数：`short_term_capacity=10`、`mid_term_capacity=2000`、`long_term_knowledge_capacity=100`、`retrieval_queue_capacity=7` |
| 3 | 中期"热量" H=α·N_visit+β·L_interaction+γ·R_recency，α=β=γ=1，R 为 24h 半衰期衰减；阈值 5.0 晋升 | 属实 | `mid_term.py`：`HEAT_ALPHA=HEAT_BETA=1.0`、`HEAT_GAMMA=1`、`RECENCY_TAU_HOURS=24`、`compute_segment_heat()` 即该公式；`memoryos.py`：`H_PROFILE_UPDATE_THRESHOLD = 5.0` 且作为 `mid_term_heat_threshold` 默认值 |
| 4 | 检索命中 +N_visit 加热（自强化）；短期 FIFO、中期 LFU、长期容量上限；摘要相似度 ≥0.6 归并；"淘汰=压缩归并不是删除" | 属实 | `mid_term.py` `search_sessions()` 命中即 `session["N_visit"] += 1` 并重算热量；`evict_lfu()`；`insert_pages_into_session(..., similarity_threshold=0.6)`（余弦 + 关键词 Jaccard）；`short_term.py` `deque(maxlen)` + `popleft()`；长期 `LongTermMemory(knowledge_capacity=100)` |
| 5 | MemMachine prof 表列 set_id/category/tag/feature/value/embedding/metadata；两级 KV（tag→feature→value）；换 embedding 维度必须重灌 | 属实 | 文档 memory_types.md 的 `prof` 表结构逐列一致，并明确 "two-level key-value structure (tag → feature → value)"；"Vector dimension in a memory table must never change… re-embed all existing memory data" |
| 6 | citations 表：`profile_id ↔ episode_id` 主键对，外键级联，可溯源到对话 | 属实 | memory_types.md：`citations_pkey PRIMARY KEY (profile_id, episode_id)`；`citations_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES prof(id) ON DELETE CASCADE`；"links each piece of knowledge back to its source conversations" |
| 7 | agent_mode 智能路由：ToolSelectAgent → MemMachineAgent / SplitQueryAgent / ChainOfQueryAgent；max_attempts/confidence_score 可配；遥测 selected_tool/queries/memory_search_called/confidence_scores | 属实 | 文档 retrieval_agent_architecture.md 的 taxonomy 与 telemetry 表逐项一致；"Use `agent_mode=true`" |
| 8 | MemMachine 分层：Working / Episodic（图或 event 后端+向量）/ Profile（SQL）；episode batch 由 reranker 排序+高频去重 | 属实 | README："Episodic Memory: Graph-based… Profile Memory… stored in SQL"；memory_types.md："A raw episode consists of 1 message… a batch of episodes… ranked using a Reranker and deduplicated for the most frequent hits"；databases.md：event 后端 + Qdrant/Milvus/SQLiteVectorStore |
| 9 | neo4j-labs/agent-memory：POLE+O、`:TOUCHED` 审计边、getContext 三档压缩（messages→observations→reflections）、MCP core 6/extended 16、`adopt_existing_graph` | 本轮未核 | 时间/抓取预算内未拉取 repo 与 neo4j.com/labs 文档，不能判真伪；报告作者的"待核/局限"也自认未逐行读部分文件 |

## 说明

- 报告自己标注的"待核"（episode batch 触发阈值、MemoryOS 热晋升调用点、NAMS token 阈值、star/口碑统计）与本轮独立判断一致，属于诚实的边界声明，不算缺陷。
- MemMachine 的 "5 行代码接入 / 8 框架集成 / MCP stdio+http" 与 README 一致（LangChain/LangGraph/CrewAI/LlamaIndex/AWS Strands/n8n/Dify/FastGPT）。

## 本轮未覆盖

- neo4j-labs/agent-memory 全部断言；MemoryOS Playground/Chromadb/Docker 变体的实际行为；MemMachine agent_mode 的运行时性能。
