# 核验：distill-openbot-vs-tomorrow.md（nightly-labs/openbot + CopilotKit/OpenBot）

> 核验方式：只读。GitHub REST API（两个 repo 的 star/license/pushed_at）+ raw README/LICENSE/docs（ARCHITECTURE.md、architecture.md、architecture/agents.md、automatic-learning.md）+ 源码 src/backend/agent/memory-review.ts、memory-review-prompt.ts、agent-memories.ts。未改本地代码。
> 核验日期：2026-12-05。抽查 10 条关键断言。

## 结论

**高保真，但有 1 条计量夸大、1 条细节无法证实。8 条属实、1 条夸大、1 条无法验证、0 条错误。** 最值得采信的硬细节（20 turn/15 分钟记忆复审、12k 字符记忆选择预算、work_items 队列、initiator_kind、四不变量交接）都被源码/文档逐字证实；唯一查无出处的是"换 provider 交接 32k 字预算"的四段拆分。

## 断言逐条

| # | 报告断言 | 结论 | 证据 |
|---|---|---|---|
| 1 | nightly-labs/openbot 存在，14.4k★ | 属实 | API：`stargazers_count: 14438`，created 2026-08-12，TypeScript，pushed 2026-12-05 |
| 2 | 许可证 PolyForm Noncommercial（0.1.11 及以前 Apache-2.0） | 属实 | `LICENSE` = PolyForm Noncommercial 1.0.0（"Required Notice: Copyright 2026 Synthetify Labs…"）；README：Versions up to and including 0.1.11 remain available under Apache-2.0 |
| 3 | ACP 进程适配器，接 Codex/Claude/Grok/… 十余家 CLI；OpenAI 兼容端点 + 探测 Ollama/LM Studio | 属实 | README 列表：Codex App Server、Claude Code、Grok、OpenCode、Gemini、Cursor、Cline、Kimi、Devin、Copilot、Mistral、Hermes，多数以 `acp` 启动；"Custom OpenAI-compatible endpoints … detection of local model servers (Ollama, LM Studio)" |
| 4 | SQLite 事件日志 + 读投影（projection_*），Electron main 只管生命周期/IPC | 属实 | README 架构图："SQLite command log and read projections"；src/backend/agent 文档出现 `projection_turns`、`projection_agents`、`projection_agent_threads`、`projection_agent_tasks`、`projection_deleted_thread_messages` |
| 5 | 后台记忆复审：满 20 turn 或闲置 15 分钟触发，模型一次性回 add/update/forget JSON | 属实 | `src/backend/agent/memory-review.ts`：`MEMORY_REVIEW_INTERVAL = 20`、`MEMORY_REVIEW_IDLE_MS = 15 * 60_000`、`MEMORY_REVIEW_IDLE_TURNS = 3`；`memory-review-prompt.ts` 的 `MemoryReviewOperationSchema` = add/update/forget，最多 20 条操作。细微修正：闲置路径还要求累计 ≥3 个未复审 turn |
| 6 | 记忆选择预算 12k 字 + 按相关度排序 | 属实 | `memory-review-prompt.ts`：`MEMORY_REVIEW_SEARCHABLE_CHARACTERS = 12_000`；`reviewedMemories()` 按与聊天词重叠数降序、同分按 updatedAt 降序，未超预算者入选（12k 字符，非"字"数语义需注意） |
| 7 | CopilotKit/OpenBot 14.7k★、MIT 模板 + Intelligence 单独许可、AG-UI、OPENAI_BASE_URL、Idempotency-Key 24h、Cedar fail-closed、网关"resolve→policy→先写审计→执行→失败补审" | 属实 | API：`stargazers_count: 14719`、license mit；README："template is open source under the MIT license… CopilotKit Intelligence, which is separately licensed"；"Every write takes an `Idempotency-Key` header… within 24 hours does it once"；"Forbid is evaluated before permit, a missing policy permits nothing, and a rule that can't be evaluated refuses"；docs/architecture.md 的 gateway 5 步与报告一致 |
| 8 | 交接协议四不变量（谁被寻址/答案落哪/谁在问/链深）；`message_bot`；`BOT_HANDOFF_MAX_DEPTH/MAX_PER_RUN`；失败 hop 显式说出 | 属实 | docs/architecture.md「One Bot handing work to another」逐条对应；cap "refuse rather than truncate"；"A hop that fails for good is said out loud" |
| 9 | "发问方用四字段结构化提问（任务/边界/好答案长什么样）" | **夸大（计数错误）** | 原文只有三项："The asking model names the task, anything that bounds it and what a good answer looks like"。作者很可能把"四不变量（部署端决定）"与"结构化提问字段数"混为一谈 |
| 10 | work_items 一表双用（routine 扫描＋空闲电脑回收）、`select ... for update skip locked`、DB 时钟租约、尝试上限、advisory lock 选唯一 leader；审计行 `initiator_kind`（person/routine/responsibility/memory/handoff/deployment/unknown） | 属实 | docs/architecture.md「Routines」与「What started a run」逐条对应；enum 实际还包括 `directory`（报告漏列，非错误） |

## 查无出处（需降级为"待核"）

- **"换 provider 交接手写 32k 字预算（24k 近期 + 4k 摘录 + 2k 工作步 + 2k 指令）"**：README/docs 只说 "per-agent context monitoring with automatic compaction"；按可能命名尝试 `handoff.ts`、`provider-handoff.ts`、`handoff-render.ts`、`context-handoff.ts` 均 404；在已抓 docs/architecture/agents.md 中只找到 routine handoff 的 8,000/1,500/6,000 字符常量，无 24k+4k+2k+2k 结构。**判定：无法验证，不应作为事实引用。**

## 本轮未覆盖

- nightly "11 个直连工具 + 3 个发现工具（tool_search/tool_describe/tool_call）"的具体计数（仅确认 `tool_search` 机制存在）；lane 五分类的枚举；CopilotKit 的 8 种 app grant 状态、gVisor/runsc 运行时实际行为；两个 repo 的 release 二进制。
