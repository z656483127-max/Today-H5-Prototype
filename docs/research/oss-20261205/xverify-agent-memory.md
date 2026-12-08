# 核验：distill-agent-memory.md（Top10 star 数字 + engram 机制）

> 核验方式：只读。GitHub REST API（mem0ai/mem0、topoteretes/cognee、getzep/graphiti、Gentleman-Programming/engram、BAI-LAB/MemoryOS）+ engram README。未改本地代码。
> 核验日期：2026-12-05。抽查 7 条关键断言（其中 star 数字 4 个，超过任务要求的 3 个）。

## 结论

**star 数字 4/4 属实（误差 0–2，属同日快照时序）；engram 机制描述属实；1 条 DSH 插件断言无法验证。合计 6 属实、0 夸大、0 错误、1 无法验证。**

## 断言逐条

| # | 报告断言 | 结论 | 证据（2026-12-05 GitHub API / README） |
|---|---|---|---|
| 1 | Mem0 70,081★ | 属实 | API `stargazers_count: 70083`，pushed 2026-12-04（报告快照早数分钟，差 2） |
| 2 | Cognee 33,847★ | 属实 | API 33,849（差 2）；pushed 2026-12-04 |
| 3 | Graphiti/Zep 33,318★ | 属实 | API 33,319（差 1）；pushed 2026-12-04 |
| 4 | engram 8,414★，最近 push 2026-11-24 | 属实（精确） | API 8,414；`pushed_at: 2026-11-24T07:41:10Z`；MIT；Go |
| 5 | engram = 单 Go 二进制 + SQLite + FTS5；MCP/HTTP/CLI/TUI 四入口；项目感知（显式 project→ENGRAM_PROJECT→cwd）；稳定 topic_key；What/Why/Where/Learned 四段模板；27 个 MCP 工具；"策展记忆不是转录水槽"；mem_consolidate 需预览+确认 | 属实 | README：`SQLite + FTS5 (~/.engram/engram.db)`；"exposed through CLI, HTTP API, MCP, and an interactive TUI"；"an explicit project, then `ENGRAM_PROJECT`, then cwd detection"；"stable `topic_key` such as `architecture/auth-model`"；四段模板代码块；文档锚点 `DOCS.md#mcp-tools-27-tools`；"Treat Engram as a curated project memory, not a transcript sink"；"Consolidate observations after preview and explicit confirmation"；conflict surfacing、progressive retrieval 均在 |
| 6 | MemoryOS 1,634★、EMNLP 2025 Oral | 属实 | API 1,634；repo description 原文带 "[EMNLP 2025 Oral]" |
| 7 | MemOS 含 DeepSeek Harness 插件；Honcho 有 DSH 插件 | 无法验证 | 本次未拉取 MemTensor/MemOS 与 plastic-labs/honcho 的 README/插件清单；不排除属实，但"DSH 插件"是易编造的生态标签，引用前需补证 |

## 说明

- 报告开头声明 "star/活跃度为当日 GitHub REST API 快照"，与实测的 ±2 误差完全吻合，不是估算或编造。
- 其余 Top10 项（Supermemory 32,060、Honcho 8,392、Letta-code 3,967、Memary 2,663、LangMem 1,808、cass 490、ZenBrain 31）本轮未逐个查，但已抽的 4 个全中，整体可信度高。
- "Mem0 2026-04 新算法 ADD-only""LoCoMo 92.5 / LongMemEval 94.4" 等机制/跑分来自 Mem0 README，本轮未独立复核。

## 本轮未覆盖

- Mem0/Cognee/Graphiti/Supermemory/MemOS/Honcho/Letta/Memary/LangMem 的机制细节与 benchmark 数字；cass_memory_system、ZenBrain、Synapse/Keepfold；awesome-agent-memory 清单本身的收录数（"90+ 系统"）。
