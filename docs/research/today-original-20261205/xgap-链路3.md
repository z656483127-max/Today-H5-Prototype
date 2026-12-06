# 交叉复核：链路 3（聊天协议层 + 时间边界）"差距大"结论

> 复核对象：`C:/todaycap/audit-链路3-4.md` 链路 3 的 5 条"差距=大"（3.2/3.5/3.8/3.13/3.14）
> 方式：**只读**。原报告用「SPEC 原文 + 我们代码行号」；本次换独立路径：
> ① **Today 1.28 本机安装包解包产物**（asar/web 产物里的 zod API 契约与实时事件字典，属"实机产物"而非规格文档）；
> ② **我们仓库的测试断言**（node:test 冻结契约），而非再读同几行代码。
> 时间：2026-12-05。未改任何代码/配置。

## 0. 独立证据源（新增，见文末路径）

| 编号 | 文件 | 作用 |
|---|---|---|
| T1 | `C:\todaycap\desktop-1.28.0\prod-extract\apps\web\.next\server\chunks\ssr\packages_api-client_src_generated_zod_gen_ts_0eqa0pq272kiz._.js` | Today 1.28 客户端 API 契约（zod schema，370KB）：消息 part、任务状态、计费枚举、沙箱控制面等 |
| T2 | `...\ssr\packages_realtime-contract_src_1e6saersj2i4-._.js` | 消息实时契约（canonical message / 事件 payload） |
| T3 | `...\ssr\packages_realtime-contract_src_socket_0gk0jm4j3r1n-._.js` | 实时事件名字典（task/chat/pricing/automation…） |
| W1 | `server/tomorrow/chat-tool-loop.test.mjs` | 工具循环/回填/max_turns 断言的冻结测试 |
| W2 | `server/tomorrow/chat-handoff-loop.test.mjs` | handoff 四不变量/换 agent/回填成对 |
| W3 | `lib/chat-guard-g7.test.mjs` | 工具语法/内部机制串摘除 |
| W4 | `lib/chat-sse-heartbeat.test.mjs` | SSE 事件名与字段集冻结、心跳 |

> 实测 curl 长时间流：**不可行**（无 Today 运行账号与 WS ticket；且本任务只读、不允许发消息），按任务要求改用测试断言/产物替代。限制：Today 侧只能看到**客户端产物**，服务端超时/端点行为无法从本机证明，只能证明"客户端未实现/未出现"。

## 1. 逐条结论（5 条）

| 编号 | 原结论 | 原证据 | 本次独立路径与发现 | 判定 |
|---|---|---|---|---|
| 3.2 对话归属 | 大：Today 无补全端点、agent 拥有 system/模型/工具；我们本地拼 system 调 chat/completions | 11_第五轮 §二/§十 + reply.js 行号 | **一致**。T1 里消息请求体只有 `body.parts`（5 类）+ `clientMessageId`/`replyTo`/`target`，**无 model/tools/function-calling 字段**；`messageCapabilities` 仅 `canonical-v1/supportsTypedBody/supportsSequencePull/supportsLongPoll/longPollWaitMaxMs/supportsAtomicCardContinuation`，**无 tools/handoff 能力位**；全 1.28 包 grep `chat/completions` **0 命中**。我方：`lib/llm.js:199` 调 `${BASE}/chat/completions`、`reply.js:549` 本地 `fitChatContext({persona,history,memory,tools})`、`reply.js:640` 带 `tools/toolChoice:'auto'` 调模型 | **一致（补强）** |
| 3.5 工具结果回填 | 大：Today 消息面无 tool-call，"回填"概念不存在；我方自建 assistant.tool_calls + role:tool 回填 | 11_第五轮 §四 + reply.js 292-384 | **实质一致，但原措辞需收窄**。T1 的 **POST 请求 parts** 确为 5 类：`text`(≤1e6) / `image,file,voice`(uploadedFile) / `link`，`.min(1).max(100)`，**无 tool-call/tool-result**；**但 canonical 响应消息**（`cW`）另有 `messageType:"turn"` part：`toolCalls:[{toolCallId,toolName,status,durationMs}].min(1).max(100)` + `toolCallStatus`，说明 Today 客户端**可见服务端工具调用轨迹**（只展示，不能回灌）。我方：`reply.js:363-384 buildToolBackfill` 造 `assistant.tool_calls` + 每条 `role:'tool'/tool_call_id`；W1 T1 断言两轮工具链后消息窗仅 2 条、回填不落中间消息 | **一致（表述需限定为"无发送侧 tool-call/tool-result 通道"）** |
| 3.8 handoff | 大：Today 无 handoff；我方 handoff_to + 四不变量（默认关） | 11_第五轮 §十 + reply.js 326-353 | **一致**。T1 能力位无 handoff；请求面无 handoff 字段；T3 事件字典也无 handoff 事件（只有 task/chat/pricing/automation/connector 等）。我方：`reply.js:326-337` 双开关、`:346-353` 追加交接段、`:710-749` 四不变量校验；W2 断言 hop/via/maxHops/routeId 盖戳、回环/未知目标 `route.failed`、换 agent 后工具集重选且**不绕过 max_turns** | **一致（属"产物未见"级证据；不能证明 Today 服务端内部无类似机制）** |
| 3.13 等待/空闲边界 | 大：Today 单次回复最长 30 分钟、空闲 90 秒断流；我方 `llm.js:204` 单次请求 90 秒硬超时，无 30 分钟预算 | 13_边界值 §六 + llm.js:198-206 | **我方一致、Today 侧待核（分歧点见 §2）**。我方：`lib/llm.js:204` = `AbortSignal.timeout(90000)`（每次 HTTP 请求总超时，含读流）；全仓无 30 分钟回复预算（grep `1800000/30*60/1800000` 命中均为无关计时）。另：W4 显示我方 SSE **有**服务端心跳帧（缺省 15s 间隔、`heartbeat{t}`），但**没有**"90 秒无事件断流"的空闲中止。Today 侧：30 分钟/90 秒**在 Today 1.28 全部 JS 产物里没有对应常量**（`1800000` 命中均为 `0x1800000` 缓冲上限、react-query `gcTime`；`90000` 仅是崩溃上报超时），仅在第三方客户端 `magpie` 的 constants（13_边界值 的原引）中出现 | **部分一致；数值部分不成立为 Today 独立证据** |
| 3.14 事件对象契约 | 大：Today 有 44 条实时事件 + 23 字段 outreach 对象；我方事件就地构造无统一 schema | 11_L5b §5.1 + 08_L5 §01 + reply.js 行号 | **一致（补强）**。T3 给出完整事件名映射：`chat.message_ready(.v2)/message_updated.v2/chat.tool_started.v2/tool_completed.v2/run_completed.v2/run_failed.v2`、`task.run.tool_started/tool_completed/agent_turn_completed/completed/failed`、`task_recommendations.ready.v1`、`pricing.notices.changed.v1/status.changed.v1` 等；T1 里 outreach 事件对象独立确认 `freshUntil`/`evidences[≤100]`/`router{fast,queue,refuse + reasonCode + confidence 0-1}`/`mergeTarget`/`importanceDeferralCount` 字段存在（23 字段的核心项）。我方：`reply.js:582-587` 只发 `message.delta{delta}`，循环/护栏事件 `loop.round/warn/hard_stop`、`tool.started/result`、`chat.guard` 等均就地构造、无统一 schema；W4:156-164 断言 `turn.started`/`message.delta{delta}`/`turn.completed` 字段集冻结（说明我方有"字段集"，但非全事件统一契约） | **一致（补强）** |

小计：**4 条保留（3.2/3.5/3.8/3.14，其中 3.5 需收窄措辞），1 条（3.13）Today 侧数值对不上——见 §2。**

## 2. 对不上的点（单独列出，不强行下结论）

**分歧 1（3.13，主分歧）："Today 30 分钟/90 秒"无法由 Today 1.28 自身产物复核。**
- 原报告口径："Today 行为：单次回复最长等待 30 分钟；空闲超时（无事件即断流）90 秒"（证据 13_边界值 §六）。
- 13_边界值 文件头自述来源是 `Souitou-iop/magpie-plugin-today-auth` 的 constants.mjs/chat.mjs（**第三方客户端**，非 Today 官方产物），属"代码注释 + 实测日期"级证据。
- 本次独立路径（Today 1.28 实机产物）：客户端 JS 里**找不到** 30 分钟等待 / 90 秒空闲断流的常量或逻辑；能证实的只有"客户端侧没有"。
- 另：两者**语义不同域**（原报告已指出）：我方 90s 是**单次 provider HTTP 请求超时**，Today（据第三方）90s 是**流空闲断流**、30min 是**整轮回复预算**。
- 结论：**"我方 90s 硬超时、无 30 分钟预算"成立**；**"Today 30min/90s"应降为"第三方客户端常量（中置信），未获 Today 1.28 产物佐证"**。"差距大"方向可保留，但数值对比不建议当高置信事实引用，除非补抓包/造长流实测。

**分歧 2（3.5/3.1，措辞级，不影响定级）：** 原报告称"消息面无 tool-call，不存在回填"→ 前半句应限定为**发送侧**：1.28 canonical 消息响应侧存在 `turn/toolCalls` 轨迹（toolCallId/toolName/status/durationMs，≤100）。用户可见的仍是"工具执行轨迹"，不存在的是"客户端把 tool-result 回灌给远端 agent"的通道；且 Today 能力位确实无 tools/function-calling。3.5 的"大"（回填协议完全不同）实质成立。

**分歧 3（3.8，置信度级）：** "Today 无 handoff"是"产物中未见"的负证据；本次同样只能负向证（请求面/能力位/事件字典均无）。原报告已标 Today 侧低置信，本次维持，不升级。

## 3. 未覆盖
1. Today 服务端：无补全端点、30min/90s、WS 空闲断流均为服务端/运行时行为，本机只有客户端产物，未抓包、未实测。
2. 3.11（人格 6 档）、3.9（记忆五段）非"大"项未展开；顺带在 T1 确认 `characters:["balanced","warm","direct","concise","playful","sassy"]` 与记忆五段 `{chat,profile,today,tasks,memories}` 与文档一致（不影响本报告结论）。
3. 本报告未复核链路 4/6（另见 `xgap-链路4.md`、`xgap-链路6.md`）。
