# Today 行为清单（CLEAR LIST）· 2026-12-07

> 用途：作为「还原 Today」的**行为分母**（对应 `docs/plan/DSH-TASKS-20261207-还原Today.md §1.1` 的 Y0/T0/M0 行为清单）。
> 材料：**只读**誊抄 `docs/research/today-original-20261205/` 下的 **10 份链路分析报告**（4 份 audit + 6 份 xgap，见 §0.1）。
> 方法：逐条抄「用户做了什么 / 触发 → Today 怎么反应」，每条标 `文件:行号`；**只抄原文写到的，不推测**；报告自己标【推测】/低置信/待核的，原样保留在「报告标注」列或 §2。
> 基线：master `c943a68`（含 cc 合并），只读；未改任何代码/服务。
> 规模：主清单 **76 条**（L1 13 / L2 16 / L3 13 / L4 9 / L5 12 / L6 13）+ 附表「9 态逐态含义」**9 条** = **85 条行为**。
> 出处缩写：`audit-链路X.md` / `xgap-链路X.md` 均指 `docs/research/today-original-20261205/` 下的同名文件；`文件:行号` 为 2026-12-05 版报告行号。

## 0. 收录范围与口径

### 0.1 收录的 10 份分析报告（本清单全覆盖）

| # | 文件 | 性质 |
|---:|---|---|
| 1 | `audit-链路1.md` | 链路 1（采集→入库）审计 |
| 2 | `audit-链路2.md` | 链路 2（判断→Feed 排序）审计 |
| 3 | `audit-链路3-4.md` | 链路 3（聊天回复）+ 链路 4（任务调度）审计 |
| 4 | `audit-链路5-6.md` | 链路 5（推送提醒）+ 链路 6（计费配额）审计 |
| 5 | `xgap-链路1.md` | 链路 1「差距大」独立交叉验证 |
| 6 | `xgap-链路2.md` | 链路 2「差距大」独立交叉验证 |
| 7 | `xgap-链路3.md` | 链路 3「差距大」独立交叉验证（含 Today 1.28 解包产物） |
| 8 | `xgap-链路4.md` | 链路 4「差距大」独立交叉验证 |
| 9 | `xgap-链路5.md` | 链路 5「差距大」独立交叉验证 |
| 10 | `xgap-链路6.md` | 链路 6「差距大」独立交叉验证 |

### 0.2 口径

- **行为列标签**：`〔用户〕`=原文写到的用户动作/设置；`〔实机〕`=实机截图可见的界面事实；`〔系统〕`=报告写到的 Today 内部行为（没有用户动作，按原文的链路环节照抄，**不补造用户动作**）。
- **只收 Today 侧**：我方（Tomorrow）现状、差距评级、改造建议不属 Today 行为，不收录；个别条目保留"与 Today 对照"里 Today 侧的事实。
- **不拔高**：报告标【推测】、低置信度、D 级不可见的说法，进 §2「待核」，不写成硬结论。
- **xgap 修正优先**：同一事实 audit 与 xgap 结论不同时，以 xgap 的独立复核结论为准，并在条目里注明。

### 0.3 未收录的同目录文件（诚实边界）

`docs/research/today-original-20261205/` 目录共 20 个文件。除上述 10 份"链路分析报告"外的另外 10 份——`BLADE-COMPARISON-AUDIT-20261205.md`、`forensic-rest.md`、`orig-00.md`、`orig-13.md`、`orig-L4L7.md`、`orig-L5.md`、`spec-L0L1L2.md`、`spec-L3-L6.md`、`spec-L5bcd.md`、`spec-复盘.md`——是**原文提取/取证报告**，不在本任务「10 份分析报告」范围内，本轮**未收录**（如需扩展清单可再指定）。

---

## 1. Today 行为清单

### 1.1 链路 1 · 采集 → 入库（`audit-链路1.md`）

| 编号 | 行为（用户做了什么 / 触发） | 反应（Today 怎么反应） | 出处 | 报告标注 |
|---|---|---|---|---|
| L1-01 | 〔用户〕用户授权连接第三方应用（connector 源） | 7 个源中**只有 connector 依赖用户授权**；其余五个源由 Today 自己找。原文引 11_L5b §5.1：'只有第一个依赖用户授权，后五个是它自己找的'——**按原文"后五个"与 7 源枚举差 1，口径存疑** | audit-链路1.md:32,50 | 高 / 口径存疑 |
| L1-02 | 〔系统〕每个源跑一次任务（sourceRuns） | 产出采集运行台账：`taskId · traceId · iterations · toolCalls · candidatesFound · outcomeSummary`（6 字段） | audit-链路1.md:33,53-54 | 高 |
| L1-03 | 〔系统〕源任务产出候选事件 | 候选对象为 **23 字段**：eventId / traceId / feedbackSubjectId / feedback / sourceId / sourceTaskId / pipelineVersion / sourceSet / sourceDefinitionVersion / watermarkCompatibilityKey / identityKey(8192) / phase / createdAt / createdInWindow / occurredAt / freshUntil / fact(≤32768) / evidences(≤100，每条 statement+source+ref+url+occurredAt) / router / mergeTarget / importanceDeferralCount / importancePendingSince / decisionTaskIds(≤100) | audit-链路1.md:35,71 | 高 |
| L1-04 | 〔系统〕候选事件进入准入校验 | 约束：fact 最长 32768、evidences 最多 100 条（每条带 statement/source/ref/url/occurredAt）、freshUntil 为 datetime；不满足不得入管道 | audit-链路1.md:36,58-60 | 高 |
| L1-05 | 〔系统〕候选进入 router 分流 | `route: fast / queue / refuse` + `reasonCode(max 128)` + `confidence(0~1)`；拒绝是显式合法选项。原文：'它不是"全都处理"，它有拒绝这个选项，而且拒绝要说明理由、要给出置信度。' | audit-链路1.md:37,75-77 | 高（结构） |
| L1-06 | 〔系统〕事件到过期时间 | `freshUntil` 是"这条信息什么时候过期"；**过期即失效，不是永久有效** | audit-链路1.md:72 | 高 |
| L1-07 | 〔系统〕同一件事再次到来（去重/合并） | `identityKey`(8KB) 用于判断"这是不是同一件事"；`mergeTarget{topicId, content≤32768, identityKeys≤1000, sourceIds≤7, observationCount, evidenceEntryCount, uniqueEvidenceCount, lastSeenAt, capturedAt}`；原文'观察次数 ≠ 证据条目数 ≠ 独立证据数'；另有 `watermarkCompatibilityKey`（流式水位线，防重复/漏处理） | audit-链路1.md:38,72,79-81 | 高 |
| L1-08 | 〔系统〕数据落库 | **服务端是唯一真相源**；本地 IndexedDB 全部是"服务端数据的缓存镜像"，方法名证据 `mirror()` / `mirror_skipped` / `cache_invalidated` | audit-链路1.md:39,89-90 | 高 |
| L1-09 | 〔用户〕用户切换账号 | `setActiveUserId` → `writeStoredUserId` → `invalidateConnections` → `deleteInactiveUserDatabasesInBackground([old], new, done)`，对 8 个 baseNames × 旧 userId 逐个 deleteDatabase；删除失败按 `[500, 2000, 8000]`ms 三次退避重试，每次先 `isActiveUserId(target)` 检查 | audit-链路1.md:97-99 | 高 |
| L1-10 | 〔系统〕IndexedDB 操作报错 | 立刻切换纯内存模式，**不重试、不阻塞**——'用户体验优先于数据完整性'；单次操作 1000ms 超时 → fallback + `markShortCircuited(dbName)` | audit-链路1.md:105-108 | 高 |
| L1-11 | 〔系统〕内存里保留消息 | 五个参数：`maxMessagesPerSegment=500 / hardMaxMessagesPerSegment=1000 / maxInactiveSegments=4 / maxTerminalOutbounds=50 / maxSuppressions=256`；'这套参数管的是「内存里放多少」，不是「数据库里存多少」' | audit-链路1.md:101-103 | 高 |
| L1-12 | 〔系统〕存储分层流向 | ① 服务端（唯一真相源）→ HTTP 分页 + WebSocket 增量 → ② 内存（受 5 参数约束）→ `mirror()` 串行写 → ③ IndexedDB（9 个库，按 userId 隔离）→ ④ localStorage（少量 UI 状态）→ ⑤ 云端沙箱 | audit-链路1.md:113-114 | 高 |
| L1-13 | 〔实机〕用户打开连接应用 / 连接设备 / 记忆 / 今日 / 用量页 | 连接应用：精选/办公协作/金融理财等分类的第三方应用市场；连接设备：已连接 WIN-37FQ9QLFHPN（在线）、云电脑（24 小时可用）、iPhone 13（iOS 18.7，24 小时可用）；记忆页："我对 george 的了解"摘要 + "更新于 20 小时前"；今日页："早间简报"卡片流 + "内容偏好设置"入口；用量页：剩余 88% + 重置用量 + 6 类明细**（截图只证明入口/结果可见，不证明后端管道）** | audit-链路1.md:117-121 | 实机（低：不可见后端） |

### 1.2 链路 2 · 判断 → Feed 排序（`audit-链路2.md` + `xgap-链路2.md`）

| 编号 | 行为（用户做了什么 / 触发） | 反应（Today 怎么反应） | 出处 | 报告标注 |
|---|---|---|---|---|
| L2-01 | 〔系统〕判断对象 | Today 判断的是"**信息**"：7 个数据源产出的候选事件；管道里**没有** user_state / user_capacity / 关系深度 / 人格档案。原文：'全部是「关于信息」的判断。没有一条是「关于人」的判断。' | audit-链路2.md:49 | 高 |
| L2-02 | 〔系统〕判断触发与持久化 | 服务端管道：快回路"秒—分钟，新事件到达"逐条判断；中回路"分钟—小时"批量；慢回路"天—周"改判断规则本身；决策任务对象记录 `status / iterations / toolCalls / durationMs / actOutcome` | audit-链路2.md:50 | 高 |
| L2-03 | 〔系统〕候选进入 router 三路（准入） | `route: fast / queue / refuse`；fast=立即处理、queue=排队（配合 `importanceDeferralCount`）、refuse=拒绝不处理；**拒绝要说明理由、要给出置信度**（confidence=模型自评） | audit-链路2.md:52 | 高 |
| L2-04 | 〔系统〕进入决策任务后的路由 | 只剩 fast / queue——原文'因为能进到这一层的，说明已经被准入过了，refuse 发生在更上游' | audit-链路2.md:53 | 高 |
| L2-05 | 〔系统〕路由运行结果记录 | `routingOccurrences[].outcome` **9 值**：`refused_normalize / refused_router / router_no_result / queue / fast / duplicate / fast_inflight / fast_suppressed / failed` | audit-链路2.md:54 | 中（语义对照） |
| L2-06 | 〔系统〕重要度分类 | `assessments[].verdict: important / not_important`（二元）；`summary.importance = {tasks, classificationInputs, important, notImportant, selected, pendingImportant}`；决策任务另有 `pendingImportantEventIds / notImportantEventIds` 两个反向清单；原文'两份清单都存着，说明它不删证据' | audit-链路2.md:55 | 高（配对逻辑不明→§2） |
| L2-07 | 〔系统〕重要度不够 / 被延后 | 重要度不够 → 挂着 → 记一次延后 → `importanceDeferralCount + 1`；'到某个次数就强制插队'；'这条被延后 7 次 → 说明筛选规则有问题，不是这条信息有问题'（字段 A 级、阈值 B 级） | audit-链路2.md:56 | 高（字段）/中（阈值） |
| L2-08 | 〔系统〕选择策略 | `selectionStrategy: enum["none","model_priority","aged_fairness"]`；`aged_fairness`=按等待时长公平排期，专门解"被模型打低分→永远排不上→永远看不到"的死循环 | audit-链路2.md:57 | 高 |
| L2-09 | 〔系统〕判断执行主体 | 决策任务 `iterations`（迭代次数）+ `toolCalls`（工具调用次数）分记——'不是一次推理出结果。这是 agent 式决策'；打签主体 `judge: enum=llm/human/rule`（C 级） | audit-链路2.md:58 | 中（Today 内部算法 D 级） |
| L2-10 | 〔系统〕判定优先级链 | ① router 三值 → ② 重要度二分 → ③ 三个选择策略之一 | audit-链路2.md:59 | 高 |
| L2-11 | 〔系统〕行动决策（act） | `actOutcome` 9 态；三种"不发"性质：`deferred_dnd`=时间不对、`suppressed`=不应发、`quarantined`=不能发（逐态含义见附表 1） | audit-链路2.md:61; xgap-链路2.md:32 | 高 |
| L2-12 | 〔系统〕中继（relay） | `plannedRelay{title≤1024, body≤16384, pushedAt}` → `delivery{deliveryId, status, outcome, handedOffAt, settledAt, quarantineCode, visibleMessages[]≤10}`；relay 计数 = `{delivered, pending, quarantined, canceled, visibleMessages}`；原文'推送不是发送，是**中继**' | audit-链路2.md:62 | 高 |
| L2-13 | 〔系统〕判断后不给（不发） | `no_delivery`=判断为不重要（主动不推）；Today **不丢证据**：`notImportantEventIds` 反向清单保留 | audit-链路2.md:75 | 高 |
| L2-14 | 〔系统〕判断后内容的"改写" | Today **没有** keep/reform/defer/drop 这组词；改写不是行动态，而发生在合并（`bundles`+"为什么是一件事"的 `relationReason`）与中继（`plannedRelay` vs 实际 `visibleMessages` 可能不一致——原文只给'三个**可能**'，B/C 级） | audit-链路2.md:60,166 | 中 / 低（改写机制未证实） |
| L2-15 | 〔实机〕用户打开今日页 | `batches[]` 按 `pushedAt` **倒序**；batch=`{id,kind,pushedAt,isRead,isDebug,showInFeed,title,widgets[]}`；widget=`{id,order:0..N,manifest,bundle{hash,bytes}}`；页面按"昨天·早间简报"批次分组 + 内容偏好条 + 卡片；顶部有"筛选/排序"图标。**排序算法/aged_fairness 如何落到 order 是黑箱** | audit-链路2.md:63 | 高（观测事实）/算法黑箱 |
| L2-16 | 〔用户〕用户对卡片反馈 | 三个正交反馈维度 `helpfulness(yes/partial/no) / factualAccuracy(yes/no) / timing(good/bad)`；9 种质量签（含 `over_selected`/`under_selected` 成对）；`rating` 三档；`expected.route` 期望值 → 训练判断 | audit-链路2.md:64; xgap-链路2.md:31 | 高 |

**附表 1 · `actOutcome` 9 态逐态含义（原文）**

| 编号 | 行为（触发） | 反应（Today 怎么反应） | 出处 | 报告标注 |
|---|---|---|---|---|
| S1 | 〔系统〕信息进入 act 决策，结果为 `push` | 推送了（正常输出） | audit-链路2.md:85; xgap-链路2.md:32 | 高 |
| S2 | 〔系统〕结果为 `no_delivery` | 不投递（判断为不重要，正常不输出） | audit-链路2.md:86; xgap-链路2.md:32 | 高 |
| S3 | 〔系统〕结果为 `deferred_dnd` | 因免打扰而延后——**不是不发，是改时间发** | audit-链路2.md:87; xgap-链路2.md:32 | 高 |
| S4 | 〔系统〕结果为 `suppressed` | 被抑制（主动抑住，不是评估不过） | audit-链路2.md:88; xgap-链路2.md:32 | 高 |
| S5 | 〔系统〕结果为 `pending` | 待定，还在判断（中间态） | audit-链路2.md:89; xgap-链路2.md:32 | 高 |
| S6 | 〔系统〕结果为 `quarantined` | 隔离，疑似有问题（质量管控，"有问题但不能丢"） | audit-链路2.md:90; xgap-链路2.md:32 | 高 |
| S7 | 〔系统〕结果为 `canceled` | 取消（终态） | audit-链路2.md:91; xgap-链路2.md:32 | 高 |
| S8 | 〔系统〕结果为 `not_run` | 流程未执行（异常） | audit-链路2.md:92; xgap-链路2.md:32 | 高 |
| S9 | 〔系统〕结果为 `unknown` | 状态不明（异常兜底） | audit-链路2.md:93; xgap-链路2.md:32 | 高 |

### 1.3 链路 3 · 聊天回复（工具循环/交接/记忆注入）（`audit-链路3-4.md` + `xgap-链路3.md`）

| 编号 | 行为（用户做了什么 / 触发） | 反应（Today 怎么反应） | 出处 | 报告标注 |
|---|---|---|---|---|
| L3-01 | 〔用户〕用户发消息 | 请求体 `body.parts`；Part **只有 5 种**：`text/image/file/voice/link`；`parts` 限 1..100；**发送侧"无 tool-call / tool-result"**（1.28 zod 产物确认 5 类 + 1..100） | audit-链路3-4.md:32,82; xgap-链路3.md:28,44 | 高 |
| L3-02 | 〔系统〕一轮对话的归属 | **无 LLM 补全端点**：'a turn is one user message sent to the vendor's agent, which owns the system prompt, the model choice and any tool use'；能力位**无 tools / function-calling** | audit-链路3-4.md:33,81,84; xgap-链路3.md:27 | 高（产物级） |
| L3-03 | 〔系统〕生成回复过程（伪流式） | 服务端把"正在生成"的 **完整快照** 作为 `event.push` 推下来；客户端每帧重读快照、**只报新增文本**；轮询 700ms/50 条 | audit-链路3-4.md:34,83 | 高 |
| L3-04 | 〔用户〕用户看工具执行轨迹 | canonical 响应消息另有 `messageType:"turn"` part：`toolCalls:[{toolCallId,toolName,status,durationMs}]`（1..100）+ `toolCallStatus`——客户端**可见**服务端工具调用轨迹（只展示，不能回灌）；原报告"回填不存在"需收窄为"发送侧无 tool-call/tool-result 通道" | xgap-链路3.md:28,44 | 高（1.28 产物） |
| L3-05 | 〔系统〕工具生命周期事件 | `chat.tool_started.v2 / tool_completed.v2 / chat.run_completed.v2 / run_failed.v2`；任务侧 `task.run.tool_started / tool_completed / agent_turn_completed / completed / failed` 等 | audit-链路3-4.md:37,87; xgap-链路3.md:31 | 高 |
| L3-06 | 〔系统〕agent 工具循环 | agent 内部多轮，**客户端不可见、不可配**；事件面 `task.run.agent_turn_completed` 证明"多轮 agent 决策" | audit-链路3-4.md:35 | 高（我方）/中（Today 无 max_turns 证据） |
| L3-07 | 〔用户〕用户选择人格/助手风格 | `characters` **六选一**：`balanced / warm / direct / concise / playful / sassy`；另有 `describeHowAgentShouldSoundBehave` 自由文本可配 | audit-链路3-4.md:42,88; xgap-链路3.md:50 | 高 |
| L3-08 | 〔系统〕每轮回复开始前注入记忆 | 4 个记忆文件；**3 份整段内联**（`about-user/profile.md`、`agent-character/character.md`、`preferences/tools.md`），其余只给一行元数据；记忆索引作为独立系统信息插在对话最前面、与用户消息分开 | audit-链路3-4.md:40,89 | 高 |
| L3-09 | 〔系统〕记忆条目很多时 | '索引有预算上限，条目多了会省略，这时我靠检索去找' | audit-链路3-4.md:41,90 | 高 |
| L3-10 | 〔系统〕记忆的组织 | 记忆被分成五段：`chat / profile / today / tasks / memories`（对话/画像/今日/任务/记忆本身） | audit-链路3-4.md:90; xgap-链路3.md:50 | 高 |
| L3-11 | 〔用户〕用户长时间等待回复 / 连接空闲 | 取证文档：单次回复最长等待 **30 分钟**；空闲超时（无事件即断流）**90 秒**；WS 建连 **8 秒**。**xgap 复核：Today 1.28 本机产物里找不到对应常量（1800000/90000 命中均无关），只有第三方客户端 magpie 的 constants 佐证 → 降为"第三方常量（中置信），未获 Today 1.28 产物佐证"** | audit-链路3-4.md:44,92; xgap-链路3.md:30,37-42 | 中（第三方）/待核 |
| L3-12 | 〔用户〕用户跨域动作 / handoff | Today 消息面、能力位均**无 handoff**；跨域动作由远端 agent 自己决定（【推测】，客户端不可见）——属"产物中未见"级负证据，不能证明 Today 服务端内部无类似机制 | audit-链路3-4.md:39,101; xgap-链路3.md:29,46 | 低（负证据） |
| L3-13 | 〔系统〕事件契约 | Today 有 **44 条实时事件**（08_L5 §01）；聊天/任务事件与推送域 23 字段 outreach 事件**不是同一套契约**（11_L5b §5.1 是推送域，聊天另走 44 条实时事件） | audit-链路3-4.md:22,45; xgap-链路3.md:31 | 高 |

### 1.4 链路 4 · 任务调度与重试（`audit-链路3-4.md` + `xgap-链路4.md`）

| 编号 | 行为（用户做了什么 / 触发） | 反应（Today 怎么反应） | 出处 | 报告标注 |
|---|---|---|---|---|
| L4-01 | 〔用户/系统〕任务在跑，中途需要用户决策 | 任务状态机 **8 态**：`queued / pending / planning / running / pending_user_answer / completed / failed / stopped`；'任务执行到一半会停下来等用户回答……执行中遇到需要决策的地方就停下来问'；事件面 `task.created/started/completed/failed/stopped/updated`；1.28 zod 两处独立确认 8 值 | audit-链路3-4.md:53,85; xgap-链路4.md:19 | 高 |
| L4-02 | 〔用户〕用户创建定时任务 | `schedule` 两种：`{type:"cron", cron, timezone, displayText}` 与 `{type:"once", executeAt, timezone, displayText}`；1.28 zod 另有 `crons?` / `dailyMulti?`；实机任务页='"定时任务" + "+ 创建定时任务"' | audit-链路3-4.md:54,86; xgap-链路4.md:20 | 高 |
| L4-03 | 〔用户〕用户打开任务页看"为你推荐" | 7 个「为你推荐」模板：每日优先事项简报 / 邮件今日速览 / 待回复事项检查 / 今日会议准备 / 每周项目进展汇总 / 截止事项提前检查 / 未完成事项跟进；事件 `task_recommendations.ready.v1` | audit-链路3-4.md:55,94; xgap-链路4.md:21 | 高 |
| L4-04 | 〔系统〕任务失败 / 被限流 | 错误包络带 `info.retryAfterMs`（旧版 `retry_after_ms`）；限流响应 `retryAfterMs` 上界 2^53-1；429 频控"读 Retry-After，不重试" | audit-链路3-4.md:57,91; xgap-链路4.md:22 | 高 |
| L4-05 | 〔系统〕任务失败 / 停止 | `task.failed`、`task.stopped` 事件；8 态含 `failed` / `stopped` | audit-链路3-4.md:62 | 高 |
| L4-06 | 〔系统〕任务执行环境（服务端取证） | Debian 12 云端沙箱：microsandbox 6 组件 + `/var/lib/sandbox` 状态根 + `envd` 23MB + `docker-entrypoint.sh`；34+34 技能目录；11 个办公 CLI；Chromium 296MB+Xvfb+反检测补丁双浏览器栈；任务执行落 `/tmp/task-agent-runs/<uuid>/work`。**xgap：方向有客户端契约佐证，但 L6 细节属服务端产物、本机 1.28 安装包内无 microsandbox/envd 文件，无法独立复核** | audit-链路3-4.md:60,93; xgap-链路4.md:23,31 | 中 / 待核 |
| L4-07 | 〔系统〕云端沙箱控制面（1.28 客户端产物） | `{sandboxKey, lane, userId, spec:{desiredState:"active" / "stopped", runtimeProfile}, status:{phase:["Provisioning","Ready","Terminating","Terminated"], sandboxInstanceId, runtimeSessionId, runtime:{provider,region,agentRuntimeArn,qualifier,template,apiEndpoint}}}` | xgap-链路4.md:23 | 高（产物级） |
| L4-08 | 〔系统〕任务执行痕迹 | `/tmp/task-agent-runs/<uuid>/work/` **空**——'跑完之后是删了？归档了？留在那儿？从目录结构看不出来'；实时事件面有 `task.run.*` | audit-链路3-4.md:61,93 | 中（落盘不可知） |
| L4-09 | 〔系统〕任务执行方式 | 'task-agent-runs = 「任务 → agent → 多次运行」'；每次任务执行在 `/tmp/task-agent-runs/<uuid>/` 下开一个沙盒工作区，结束后清理 | audit-链路3-4.md:93 | 中（服务端取证） |

### 1.5 链路 5 · 推送与提醒（`audit-链路5-6.md` + `xgap-链路5.md`）

| 编号 | 行为（用户做了什么 / 触发） | 反应（Today 怎么反应） | 出处 | 报告标注 |
|---|---|---|---|---|
| L5-01 | 〔用户〕用户看通知设置 / 决定打扰策略 | `notifyPolicy: ["always","if_action"]` 二元；原文'没有「安静模式」、没有「按重要性分级」、没有「学你的作息」……它的通知策略是一个二元开关'；实机通知页只有 2 开关：消息通知、入会提醒 | audit-链路5-6.md:33,78; xgap-链路5.md:76 | 高 |
| L5-02 | 〔用户〕用户调简报 | brief 只有 `morning / evening / health` 三种；capabilities 只有 `toggle`、`schedule{time,weekday}`、`contentPreference`；`cadence` 只有 daily/weekly；时间格式 `HH:MM` | audit-链路5-6.md:34 | 高 |
| L5-03 | 〔系统〕推送判断管道（7 源 → …） | 7 个数据源 → 候选（`fact≤32768`、`evidences≤100`、`freshUntil`）→ router `fast/queue/refuse` + reasonCode + confidence(0~1) → importance 二分类 → act 九态 → relay；原文'这不是「没有判断」，这是一个做得相当扎实的信息准入系统' | audit-链路5-6.md:35,79 | 高（结构） |
| L5-04 | 〔系统〕推送结果 | `actOutcome` 九值；'9 种结果里有 5 种是「不推」' | audit-链路5-6.md:36,80; xgap-链路5.md:83 | 高 |
| L5-05 | 〔系统〕最终要推给用户的那段话 | `plannedRelay{title≤1024, body≤16384, pushedAt}`——'这是「最终要推给用户的那段话」'；16KB 正文上限说明它可以写相当长的内容，不是一句话推送 | audit-链路5-6.md:37,81 | 高 |
| L5-06 | 〔系统〕推送投递归宿 | `delivery{deliveryId≤2048, status, outcome, handedOffAt, settledAt, quarantineCode≤1024, visibleMessages≤10{messageId, threadId, content≤64000, createdAt}}` | audit-链路5-6.md:38,82 | 高 |
| L5-07 | 〔用户〕用户接收主动消息（渠道） | 默认聊天工具=**微信**，页面文案'**主动消息也会在这里推送给你**'，已连接微信；onboarding 硬前提：channels 连聊天工具 + notification 开通知——'缺了，「主动帮你」这件事在物理上做不到' | audit-链路5-6.md:39,93; xgap-链路5.md:60 | 高 |
| L5-08 | 〔系统〕实时事件与轮询 | 44 条 WS 实时事件，含 `notification.deliver`；pricing 域 `pricing.notices.changed.v1` / `pricing.status.changed.v1`；轮询间隔/每页 700ms/50 条、WS 建连 8s | audit-链路5-6.md:41,90 | 高（文档）/部分 |
| L5-09 | 〔用户〕用户开通知权限（onboarding） | 通知页 2 开关；onboarding 12 步含 `notification`（权限）；原文'至少 2 个连接器 + 通知权限……缺了，「主动帮你」这件事在物理上做不到' | audit-链路5-6.md:42 | 高 |
| L5-10 | 〔用户〕用户开启入会提醒 | 实机通知页「入会提醒：检测到会议时显示通知」 | audit-链路5-6.md:43; xgap-链路5.md:76,103 | 高 |
| L5-11 | 〔实机〕用户打开今日页（右栏 Today） | '昨天·早间简报'批次分组 + '内容偏好设置'条 + 简报卡片（"产品页"/"命名与定位"）；可见的是批次/卡片，**没有** push/pending/suppressed 等投递态标签（服务端字段本就不上屏） | xgap-链路5.md:48 | 实机 |
| L5-12 | 〔系统〕推送/简报生成上限 | 页面生成硬上限：`generatedSceneGroups≤5`、`generatedTasks≤25`（11_L5b §6.4）；**每日推送上限：08/11_L5b 均无公开数值（无证据）** | audit-链路5-6.md:40,99 | 高（硬上限）/低（每日上限） |

### 1.6 链路 6 · 计费与配额（`audit-链路5-6.md` + `xgap-链路6.md`）

| 编号 | 行为（用户做了什么 / 触发） | 反应（Today 怎么反应） | 出处 | 报告标注 |
|---|---|---|---|---|
| L6-01 | 〔用户〕用户订阅/被授予套餐 | **13 种套餐**：`free_none / free_weekly / trial_7d / pro_monthly / ultra_monthly / internal_staff / manual_pro_1x/3x/6x / manual_ultra_1x/3x/6x / custom_grant`；'13 种套餐里，有 8 种是「人工授予」和「内部员工」'；套餐维度 free/pro/ultra/internal，额度档 pro_1x/3x/6x、ultra_1x/3x/6x；1.28 zod 恰好 13 值 | audit-链路5-6.md:51,84; xgap-链路6.md:22 | 高 |
| L6-02 | 〔系统〕访问阶段/锁定状态机 | **14 个访问阶段**（pricing_selection → trial_started/ending/expired/usage_locked → authorized_trial_usage_locked → pro_active/usage_warning/usage_locked → payment_past_due/payment_locked → ultra_active/usage_locked → account_paused）；订阅状态 none/active/past_due/cancelled/expired；访问状态 normal/trial_expired_locked/payment_locked。**术语修正：1.28 代码里该 14 值字段名是 `scenario`（定价调试态机），`accessPhase` 本身只有 none/trial/normal** | audit-链路5-6.md:52,85; xgap-链路6.md:23,42 | 高（术语需注） |
| L6-03 | 〔系统〕额度单位与金额精度 | `amountMicroUsd: string().max(9).regex(/^[1-9]\d*$/)`——'额度以微美元计（microUSD），且用字符串传输防止精度丢失。这是金融级做法'；配额快照另有 usedAmount/warningAmount/hardLimitAmount/remainingAmount 为定点 6 位小数字符串 | audit-链路5-6.md:53,86; xgap-链路6.md:24 | 高 |
| L6-04 | 〔系统〕用量计量类别 | **8 类**：`tasks / conversation / scheduled_tasks / daily_brief / widgets / system_reminder / memory_updates / cloud_computer`；'与用量类别完全一致——同一套分类贯穿计量与通知'。xgap 注：1.28 枚举 8 key，捕获 fixture 为 5 付费+3 免费=8 行，但**两套 8 类 key 命名不完全一致，具体类目随版本/地区有差异** | audit-链路5-6.md:54,83; xgap-链路6.md:26 | 高（数字）/类目有版本差异 |
| L6-05 | 〔系统〕用量展示结构 | `usage{title / progress / progressText / resetAt / breakdown.items[].usedPercent / display / freeServices}`；`progress` 是已用百分比、`progressText` 是剩余；`freeServices` 是「Free」那些、不算额度 | audit-链路5-6.md:53,55; xgap-链路6.md:25 | 高 |
| L6-06 | 〔用户〕用户看用量页 | 实机：剩余 **88%** + 按月刷新 + 可用重置 0 次 + 6 类明细（日常对话 5% / 任务执行 0% / 建议与提醒(免费) / 高复杂度任务 0% / 定时任务 0% / 每日简报 5%）；捕获 fixture 与截图**数值精确互证**（progress=12、progressText="88% left"、period=monthly、resetAt=2026-12-14…） | audit-链路5-6.md:55,92; xgap-链路6.md:25 | 高（强互证） |
| L6-07 | 〔系统〕额度事件与定价展示面 | **12 种额度事件**（trial_started … free_chat_limited）；**22 个定价展示面**；实时事件 `pricing.notices.changed.v1` / `pricing.status.changed.v1`。xgap：22 面已由 1.28 产物精确确认；**12 事件在客户端未见枚举（noticeTypes:string[]）→ 待核** | audit-链路5-6.md:56,87; xgap-链路6.md:27 | 高（22 面）/待核（12 事件） |
| L6-08 | 〔用户〕用户看价格/地区策略 | 全球版：Pro **$20/月**、Ultra **$200/月**；国内版：基础版**永久免费**、注册送 **3 亿 tokens + 3 个月 Pro**；'订阅面向海外，国内版现阶段不准备收费'；国内/国外是两套完全独立服务。xgap：1.28 客户端不携带价格数字（服务端 `priceText` 下发），无法独立复核 | audit-链路5-6.md:57,88; xgap-链路6.md:28 | 中（唯一来源 16_台账） |
| L6-09 | 〔用户〕用户在模型页选模型/看倍率 | 11 个模型带 quota 倍率：DeepSeek/MiniMax/GLM Flash **1×**、GLM 5.3/5.4 **4×**、Qwen3.8 Max **5×**、Kimi K3.1 Pro Highspeed **16×**；实机行文案'消耗 N 倍｜对话、任务执行免费'；fixture 另含 HY4 Flash 0.5×、HY4 3×。xgap：实拍确认 1×/4×/5×，8×/16× 在折叠区外未拍到 | audit-链路5-6.md:58,89; xgap-链路6.md:29 | 高（1/4/5×）/中（8/16×） |
| L6-10 | 〔系统〕token 计量 | 逐次记录 `inputTokens / outputTokens / totalTokens`；token 估算算法：CJK **1.6 字≈1 token**、其余 **4 字≈1 token**；实机底部状态栏累计 `399M tok`、缓存命中 98% | audit-链路5-6.md:59,91; xgap-链路6.md:45 | 高 |
| L6-11 | 〔用户〕用户使用额度重置 / 邀请奖励 | 实机用量页「重置用量｜可用重置 0 次｜立即重置」+ 侧栏「邀请好友」；邀请 1/3/7 位好友注册，每档一次**重置机会**、最多 3 次；新用户 1 次；'奖励是「重置额度」，不是「新增额度」'；1.28 zod 确认 `rewards{grantedResetCount,pendingResetCount,milestones[requiredInviteCount…]}`、`successfulInviteCount` | audit-链路5-6.md:61,92; xgap-链路6.md:30 | 高 |
| L6-12 | 〔系统〕额度耗尽/锁定态生效 | 错误码 **402 QUOTA**；访问状态含 `trial_expired_locked / payment_locked`；12 额度事件含 `pro_limit_reached / free_chat_limited`。xgap：402 仅 11_第五轮第三方文档，1.28 客户端错误包络 `code:string` 非枚举，无法从产物复核 → **待核** | audit-链路5-6.md:62; xgap-链路6.md:31 | 待核 |
| L6-13 | 〔用户〕用户进设置页：订阅 / 模型 / 用量 | 设置-订阅/模型/用量三页 + 22 个定价面 + `pricing.status.changed` 事件；实机三页（10/11/12 截图）；页面注释显示 pricing/channels 等为实测响应 fixture 只读镜像 | audit-链路5-6.md:63 | 高（Today 侧展示） |

---

## 2. 原文明确标「待核 / 不可见 / 低置信」的说法（不写成硬结论）

> 这些是 10 份报告自己声明未取证、D 级不可见或被 xgap 降级的 Today 侧说法；列在这里避免被当成已证实行为。

| 编号 | Today 侧说法 | 原文状态 | 出处 |
|---|---|---|---|
| T1 | Today 的 7 个源 | 仍是 **SPEC 单一来源**；实机截图不可见、本轮未独立复核 | xgap-链路1.md:18,100 |
| T2 | 服务端数据库选型 | **D 级：完全不可见** | audit-链路1.md:23,110-111 |
| T3 | 9 态 / 重要度 / relay 的实机证据 | 9 态是**服务端字段**，实机抓包只有 batches/widgets，不含 actOutcome/importance/router | audit-链路2.md:162 |
| T4 | importance 算法、reasonCode 全清单、suppressed 与 noDelivery 的区别 | 08_L5 §14 自述 **D 级**（"差异在服务端"） | audit-链路2.md:162 |
| T5 | "9 种结果里有 5 种不推" vs L5b "四种主动不做" | 两文档统计口径不同；按 L5b 的 zod 枚举与归类表为准，08 的数字只作旁证（统计口径属【推测】） | audit-链路2.md:163 |
| T6 | `important/notImportant` → `selected/pendingImportant` 的配对 | 原文只给箭头与计数器，**具体配对逻辑不明**（本文理解属【推测】） | audit-链路2.md:164 |
| T7 | 排序算法 / aged_fairness → `widgets[].order` | 实机只能看到批次按 pushedAt 倒序 + order 字段；**如何生成 order 未取证**（公式不可见） | audit-链路2.md:165 |
| T8 | "改写"机制 | 9 态无改写态；`plannedRelay` vs `visibleMessages` 的差异原文只给"三个**可能**"，未当作已证实 | audit-链路2.md:166 |
| T9 | 单次回复最长 30 分钟 / 空闲 90 秒断流 / WS 建连 8 秒 | Today 1.28 本机产物**找不到**对应常量；仅第三方客户端 magpie constants 佐证 → 降为"第三方常量（中置信），未获 Today 产物佐证" | audit-链路3-4.md:44,92; xgap-链路3.md:30,37-42 |
| T10 | Today 无 handoff | 负证据仅到"1.28 产物中未见"级（请求面/能力位/事件字典均无），不能证明服务端内部无类似机制 | audit-链路3-4.md:39,101; xgap-链路3.md:29,46 |
| T11 | 租约/心跳/fencing、重试退避算法、未知结果对账、重试上限 | Today 侧**无证据**（我方自建增强，不能当"Today 也这样"） | audit-链路3-4.md:56,58,59,101-102 |
| T12 | Today 的重试上限（maxAttempts） | 1.28 客户端产物 grep `maxAttempts` **0 命中**；只有错误包络 `retryAfterMs`（属 4.5 重试信号）→ 无法证明有/没有 | xgap-链路4.md:22 |
| T13 | L6 执行环境细节（microsandbox 6 组件 / envd 23MB / 34+34 技能目录 / Chromium+Xvfb 双栈） | 属**服务端产物**；本机 1.28 安装包内无 microsandbox/envd 文件，**无法独立复核** | xgap-链路4.md:23,31 |
| T14 | 今日页没有投递态标记 | 既不能证明 Today"没有 9 态"（服务端字段本就不上屏），也不能证明 relay 实现；只能验证上屏事实 | xgap-链路5.md:96 |
| T15 | Today 7 源 / 9 态 / relay / 700ms 轮询 | 均为 **SPEC/取证文档来源**，无新增实机抓包；对 Today 侧的"独立"仅限换原文出处/截图，不是新的运行观测 | xgap-链路5.md:100 |
| T16 | 每日推送上限 | 08 / 11_L5b 均**无公开数值（无证据）** | audit-链路5-6.md:40,99 |
| T17 | 全球 $20/$200、国内免费+3 亿 tokens | 唯一来源 `16_台账 §三`；1.28 客户端不携带价格数字（服务端 `priceText`），本次未联网核实官网 | xgap-链路6.md:28 |
| T18 | 12 种额度事件 | 客户端未见枚举（`noticeTypes: string[]`）；仍只有 11_L5b §11.4 文档证据 | xgap-链路6.md:27 |
| T19 | 402 QUOTA 错误码 | 仅 11_第五轮第三方逆向文档；1.28 客户端错误包络是自由 `code:string`，无法枚举复核 | xgap-链路6.md:31,40 |
| T20 | Kimi 8× / 16× 倍率 | 实机 `11-model.png` 只拍到 1×/4×/5×，8×/16× 在折叠区外；只有 11_第五轮 §七文档 | xgap-链路6.md:29 |
| T21 | "14 个访问阶段"的字段名 | 1.28 代码里字段名是 `scenario`（定价调试态机），不是 `accessPhase`（后者只有 none/trial/normal）——数字对、字段名不精确 | xgap-链路6.md:23,42 |
| T22 | "8 类计量"具体类目命名 | 数字稳定，但 fixture 免费项（chat/generic/proactive）与 1.28 枚举（conversation/widgets/system_reminder 等）不完全一致，类目随版本/地区有差异 | xgap-链路6.md:26 |

---

## 3. 跨报告口径分歧（原文对不上/判级不同，并列保留）

| 编号 | 分歧 | 两方原文 | 复核意见 | 出处 |
|---|---|---|---|---|
| D1 | 九态投递的差距判级 | `audit-链路2.md` #13 判"**大**"（feed 只产 5 值、两套映射矛盾、语义错位）；`audit-链路5-6.md` 5.4 判"**小**"（枚举/转移表/UI 对齐；真实推送只产 sent/skipped） | 两方各自成立：**枚举/状态机层**齐全（支持"小"），**判断轴映射/生产点**缺失或语义错误（支持"大"）；建议汇总时注明分层（L4 状态机 vs L3→L4 投影） | xgap-链路2.md:82-86; xgap-链路5.md:90-95 |
| D2 | 推送链"有无 router/置信度/重要性二分类" | `audit-链路5-6.md` 5.3 写"无 7 源、无 router/置信度、无重要性二分类、无候选证据链对象"；`audit-链路2.md` #4/#5/#7 写"router.js 三路已有（默认关）、admission.js 已有、importance 二元已实现" | 准确口径应为"**推送路径未接 L1 判断管线；L1 代码存在但默认关闭**"；按运行态能力判"大"成立，按"全仓无 router"字面不成立 | audit-链路5-6.md:35; audit-链路2.md:52,55; xgap-链路5.md:17,91-94 |
| D3 | Today 30 分钟 / 90 秒 | `audit-链路3-4.md` 当 Today 行为（证据 13_边界值）；`xgap-链路3.md` 用 1.28 产物复核后认为数值无 Today 产物佐证，应降为第三方客户端常量 | 采用 xgap：**"我方 90s 硬超时、无 30 分钟预算"成立；"Today 30min/90s"降为中置信第三方常量，未获 1.28 产物佐证** | audit-链路3-4.md:44; xgap-链路3.md:30,37-42 |
| D4 | "14 个访问阶段"字段名 | `audit-链路5-6.md` 用 `accessPhase` 表述；`xgap-链路6.md` 指出 1.28 代码里该 14 值字段名是 `scenario` | 数字（14）与产品概念成立；引用字段名时用 `scenario`，`accessPhase` 只有 none/trial/normal | audit-链路5-6.md:52; xgap-链路6.md:23,42 |
| D5 | 8 类计量的差距评级 | `audit-链路5-6.md` 表内 6.4 判"**中**"；§3 一句话与任务摘要按"差距大/重点"引用 | 独立复核：8 类本身为真（1.28 枚举 8 key + fixture 5+3=8 行）；"中"更贴近实际，按"差距大"引用会高估 | audit-链路5-6.md:54,70; xgap-链路6.md:26,38 |

---

## 4. 覆盖边界与诚实声明（避免误判为"没问题"）

1. **只读誊抄**：本清单全部内容来自上述 10 份报告的原文；未重新抓包、未运行 Today、未新增任何 Today 侧证据。
2. **Today 侧实机证据有限**：报告自述 Today 实机只有 22 张 `live-app` 截图（无抓包/日志）；"投递送达、relay 行为、额度扣减、700ms 轮询、30min/90s"等运行时行为没有运行时数据点（audit-链路5-6.md:100; xgap-链路5.md:100）。
3. **D 级不可见项不硬写**：Today 内部算法与数据（importance 算法、router reasonCode 全清单、9 态服务端字段、服务端数据库选型等）在报告中标 D 级不可见，本清单未把它们写成已证实行为（见 §2）。
4. **同目录其余 10 份文件未收录**（见 §0.3）；如需覆盖 `orig-*` / `spec-*` / `forensic-rest` / `BLADE-COMPARISON-AUDIT` 中的 Today 事实，请另行指定（预计清单会显著变长）。
5. **行号时效**：出处为 2026-12-05 版报告行号；若报告后续修订，引用行号需重核。

---

## 附：本清单实际读取的 10 份文件

`audit-链路1.md`（248 行）、`audit-链路2.md`（168 行）、`audit-链路3-4.md`（104 行）、`audit-链路5-6.md`（104 行）、`xgap-链路1.md`（111 行）、`xgap-链路2.md`（92 行）、`xgap-链路3.md`（51 行）、`xgap-链路4.md`（36 行）、`xgap-链路5.md`（106 行）、`xgap-链路6.md`（46 行）——10 份全文逐行读完（合计 1,066 行），未抽样。
