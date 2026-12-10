# 运行时基座 × 同构开源 交叉验证蒸馏（2026-12-11）

只选 4 个、且只用**实际读到的一手源码/规范**（未读到的标"未验证"，不凭记忆补）。

| 源 | 实读文件 | 对标我们的 |
|---|---|---|
| MCP 2025-06-18 | `schema/2025-06-18/schema.ts` | catalog META（risk/confirm）、invoke 返回 |
| OpenAI Agents SDK | `docs/guardrails.md`、`docs/tracing.md` | invoke 管线护栏、runLedger/trace |
| LLMCompiler | `task_fetching_unit.py`、`planner.py`、`llm_compiler.py` | runtime/plan 并行执行 |
| LangGraph | `libs/langgraph/langgraph/types.py`、README | plan 续跑/重试/人工确认 |
| 未验证 | LangGraph 超步事务性、并行分支失败时 pending writes 语义（文档站不可达） | — |

## 维度 1：能力元数据
- MCP：`readOnlyHint`(默认 false) / `destructiveHint`(默认 **true**) / `idempotentHint`(默认 false) / `openWorldHint`(默认 true)；且注明"不可信服务器的注解不能作为决策依据"。
- 我们：`risk: read|self_write|external` + `confirm`；`risk` 缺省 = `read`。
- **结论**：① 缺省方向相反——MCP 默认最坏，我们默认最好。**采纳**：未声明 risk 的能力缺省按 `self_write` 处理（校验期报警）。② 缺 `idempotent`——它恰好是"并行/重试是否安全"的判据。**采纳**：META 加 `idempotent`，plan 重试只对 `read` 或 `idempotent:true` 开放。③ `openWorld` 对应我们"外部网络"（web_search/fetch），可用于 trace 标记与日配额，**可选**。

## 维度 2：调用错误语义
- MCP：工具内错误放在结果里 `isError:true`（给模型看，可自愈）；找不到工具等才是协议错误。
- 我们：invoke 已把失败规范为 `capability.failed` 等 code 返回给模型 —— **已对齐**，无需改。

## 维度 3：护栏
- Agents SDK：input / output / **tool 级** guardrail；input 默认与 agent **并行**（可能已花 token/已跑工具后才被取消），`run_in_parallel=False` 才阻断；工具护栏可 allow / reject_content / 触发 tripwire。
- 我们：invoke 内串行前置检查（flag→surface→actor→schema→confirm→日配额→超时），等价于"阻断式工具输入护栏"；**没有工具输出护栏**。
- **结论**：前置串行是对的（个人助理写操作不能"先跑后取消"）。**可选采纳**：工具输出护栏（如 web_fetch 结果的注入/超长裁剪）做成 invoke 的 post 钩子，统一而不是散在各工具里。

## 维度 4：追踪
- Agents SDK：trace(workflow_name, trace_id, **group_id**=会话) → span(parent_id, started/ended, span_data)，span 类型 agent/generation/function/guardrail/handoff；`trace_include_sensitive_data` 开关控制是否记录输入输出。
- 我们：runLedger 按 runId(turnId/taskId) 记 `capability.invoked` 事件，扁平、无父子。
- **结论**：**采纳两点**：① 事件加 `parentId`（plan 步骤 → 能力调用）和 `groupId`（会话 id），并行以后没有父子关系时间线会乱；② 明确"不记录参数原文"的敏感开关（现在是否记参数需核对，默认应不记，与 noMemory/隐私一致）。不引入外部 tracing 导出。

## 维度 5：计划 → 并行 DAG
- LLMCompiler：计划为 `idx. tool(args)`，依赖写 `$1`；TFU 每 10ms 轮询，依赖事件都 set 的任务立即 `create_task` 并发；`join()` 决定 Finish 或 Replan（受 `max_replans` 限制）。**反面教材**：工具抛错时没有 try/except，依赖者永不就绪，调度可能死循环；无超时无重试。
- 我们：execute.js 串行；已有 依赖失败→skipped、用户停→stopped、时间预算→stopped、verify 判 retryable 后重试、续跑跳过已完成步。
- **结论**：
  1. 原计划的"按波次（wave）并行"成立，且比 LLMCompiler 的事件驱动更适合我们：可预测、易审计、一波内失败不影响同波其它步骤。**保留** max 3/波、写操作串行。
  2. 把 LLMCompiler 的缺陷当验收用例：任一步抛错/超时 → 必须落 `failed` 并让下游 `skipped`，**全部步骤必须有终态**（加"无悬挂"不变式测试）。
  3. 并行资格 = `risk==='read'`（或 idempotent），不是看工具名。
  4. 暂**不做** Replan（joiner）：先单次计划+确认，避免模型自行扩张写操作。

## 维度 6：重试 / 续跑 / 人工确认
- LangGraph `RetryPolicy`：initial 0.5s、backoff ×2、max 128s、max_attempts 3（含首次）、jitter、`retry_on` 可配；durability `sync|async|exit`；`interrupt()` 恢复时**从节点开头重跑**，所以节点内中断前的副作用必须幂等。
- 我们：maxAttempts + verify.retryable，无退避无抖动；续跑跳过 done 步。
- **结论**：**采纳**：重试加退避+抖动（小参数：0.5s ×2，最多 3 次，受总时间预算约束）；只对幂等步骤重试。确认流程**保持"确认在步骤开始前"**，不学 LangGraph 的"节点中途中断再重跑"，因为我们写操作不全幂等。每步完成即落盘（相当于 durability=sync），现状已是，保持。

## 汇总：下一步改动清单（按优先级）
| # | 改动 | 来源 | 量级 |
|---|---|---|---|
| 1 | META 加 `idempotent`；未声明 risk 缺省按写处理 | MCP | 小 |
| 2 | 波次并行执行（仅 read/idempotent，≤3/波，flag `TOMORROW_PLAN_PARALLEL` 默认关）+ "全步骤有终态"不变式测试 | LLMCompiler 正反两面 | 中 |
| 3 | 重试退避+抖动，仅幂等步 | LangGraph RetryPolicy | 小 |
| 4 | runLedger 事件加 parentId / groupId；确认不记参数原文 | Agents SDK tracing | 小 |
| 5 | invoke 输出后置钩子（可选） | Agents SDK tool output guardrail | 小 |
| 6 | 5 个新能力 date_calc/calc/unit_convert/list_tidy（read，可并行）、task_batch（写，预览+确认） | — | 中 |

明确不做：Replan/joiner、外部 trace 导出、节点内 interrupt 重跑。
