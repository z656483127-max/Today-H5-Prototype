# 原版机制取证报告（线 13）

> 生成：agent-13 · 2026-12-05
> 通读材料（6 份，全部逐行读完，无跳读）：
> 1. `00_Today原版机制15问全对照_副本_20261130.md`（4,617 行全读）
> 2. `00_逐文件通读台账_20261130.md`（548 行全读）
> 3. `01_A3机制推导取证_第一批.md`（707 行全读）
> 4. `02_L5接口层取证_第二批.md`（326 行全读）
> 5. `14_缺口三分类台账_20261130.md`（154 行全读）
> 6. `15_Muse逆向精读台账_20261130.md`（271 行全读）
>
> 证据等级口径（原文自定）：A 确定 / B 可推 / C 不确定 / — 原文没有 / D 只见字段不见枚举值（L5）。
> 引注格式：文件名 + 章节（A3 行号为原文档 L 号，照抄原文标注）。

---

## 〇、总纲三句（全对照 开头「核心结论」）

1. **它有判断层，而且做得扎实。** 7 个源 → 路由（3 值 + 置信度）→ 重要度 → 选择（3 种策略）→ 9 种行动结果 → 中继。外加 9 种质量签、三档评级、期望路由。
2. **但它判断的是「信息」，不是「人」。** 管道里没有 user_state、没有 user_capacity、没有关系深度、没有人格档案。有 `important`，没有「这个人此刻需不需要」。
3. **记忆不在上下文里，在外部。** Markdown 文件持久存，每轮按 full/lean 模式注入，会降级、会标 truncated。存储无限（游标分页），注入有限（模式控制）。

出处：全对照 #开头 · 第 2–6 段。

---

## ① 15 问逐问权威答案

### Q1 一条信息怎么进来
**原版机制**：7 个源持续产出 → 标准化 + `identityKey` 去重 → router 判定（fast/queue/refuse）→ 分到 pool（等合并）/ merge（归入已有主题）/ fast（直接进）/ drop（丢弃记原因）。
- 七个源：connector / news / open / life_options / deep_work / **explorer（探索源，主动找用户没说过的东西）** / legacy_outreach（老架构残留）。
- 两套源集合：`sourceSet = legacy | five_source`、`pipelineVersion = v5`——「五源→七源」兼容式迁移。
**证据**：A3 §07 L637–702；第一批 Q1；全对照 #q1。

### Q2 怎么判断（该不该收 / 该不该推）
**原版机制**：三层判断——① router 三值 `fast/queue/refuse` + `reasonCode` + `confidence(0~1)`；② 重要度二分 `important/not_important`（可能三分，C 级）；③ 三个选择策略 `none / model_priority（准不准）/ aged_fairness（公不公平，等越久优先级越高）`。
- 五种签：路由签 / 原因签 / 置信签 / 重要度签 / 质量签（9 种见 Q3）。
- 两个反向清单：`pendingImportantEventIds`、`notImportantEventIds`——「不删证据」。
- 成本埋点：`durationMs / iterations / toolCalls`（「给每次推送算钱」）。
**证据**：A3 §08 L703–772、§06.1 L533–566；第一批 Q2；全对照 #q2。

### Q3 怎么打标签 / 怎么分类（分类机制权威定义之一）
**原版机制**：分类发生在**三个不同位置，不是一次**：
| 位置 | 分什么 | 输出 | 用途 |
|---|---|---|---|
| 准入时 | 走不走快车道 | `route` | 省算力 |
| 合并时 | 归到哪个主题 | `mergeTarget.topicId` | 聚合同一事 |
| 事后 | 质量好不好 | 9 种质量签 | 评自己 |

前两个是即时分类（跑到定），后一个是事后分类（跑完再看），**事后分类不影响单次结果，但影响下一轮规则——是 R 层的输入**。
- **9 种质量签（逐字）**：irrelevant / duplicate / stale / wrong_urgency_expression / **over_selected（选多了）/ under_selected（选少了）** / incoherent / unsupported_fact / poor_wording。
- 九签分组：① 三个输入问题（无关/重复/陈旧）② 一个表达问题（紧急度）③ **两个程度问题且成对（选多/选少）——说明它在评「筛选阈值本身偏松还是偏紧」，在评自己的尺度，不是评单个结果** ④ 三个质量问题（不连贯/事实无支撑/措辞）。
- 打签主体：`judge = llm | human | rule`（出现 24 次）——三种主体并列，但管哪些签无法确定（C 级）。
**证据**：A3 §09 L773–803、§06.1 L555–566；第一批 Q3；全对照 #q3。

### Q4 分类后干什么（除了记忆还进哪）
**原版机制**：进**四层容器**：events（原始）→ mergeTarget（同主题聚合）→ bundles（相关几件打捆）→ memories/tasks（长期）。同一信息可同时进多个。
- 三计数分层：`observationCount / evidenceEntryCount / uniqueEvidenceCount`。比值 `uniqueEvidenceCount/observationCount` 趋近 1 = 持续发酵（真热度）；趋近 0 = 反复广播（假热度/回音室）——「只靠计数分辨真热度假热度的廉价指标」。
- 打捆比合并高一层：`bundles[] + relationReason`（为什么放一起 = 可解释性）；例：航班延误+目的地暴雨+明天早会 → 捆成「明天你可能赶不上会」。
**证据**：A3 §10 L804–852；第一批 Q4；全对照 #q4。

### Q5 怎么存 / 存在哪
**原版机制**：三层存储——
- 事件带 `expiresAt`（出现 77+20 次）+ `freshUntil`（事件专用新鲜度截止）+ `expectedFreshnessAt` + `freshnessLagMinutes`——**整个系统按「会过期」设计，不是按「会积累」设计；过了期不是删掉，是不再被当成决策依据**。
- 记忆是 **Markdown 文件**：`memoryMarkdown + memoryRunId + memorySha256 + memorySource{...sha256} + memoryMarkdownVisible`——「不是向量库；适合给人看、给模型读、可版本化；每次构建可追溯」。
- 消息靠 cursor 分页 + 增量同步。
- 数据层：**1 库 7 表 8 索引**（10b §02；A3 说「9 个 IndexedDB 库」是错的，以 10b 为准）；多租户 `scopeKey` 四段前缀。
**证据**：A3 §14 L1139–1200、§03.3 L357–372、10b §02 L96–113；第一批 Q5；全对照 #q5。

### Q6 实时整理还是定时整理
**原版机制**：四个时间尺度并存——秒级（单条判断→分类→投递）/ 分钟级（合并→打捆→批量投递）/ 天级（规则样本→改打签阈值）/ 夜间（重建记忆，约凌晨 3 点）。
- 三条回路（**嵌套不是平行**）：快回路（秒–分钟，改这条信息的状态）/ 中回路（分钟–小时，改一批信息的命运）/ 慢回路（天–周，**改判断规则本身**）；「慢回路决定中回路怎么跑，中回路决定快回路怎么处置」。
- R 层是批处理（攒 n 条一次调用）——省成本的同时信号质量更高（结构信号）。
- 记忆构建：`taskType = background | automation | build_up_memory`——**独立任务，可单独调度/失败/重试**；原型 raw：「共 1,247 条 · 昨夜 3 点完成反思」「下次反思：今晚约 3 点」「系统会在夜间整理白天的对话、笔记与健康信号，形成长期记忆」。
**证据**：A3 §30 L2293–2360、§05 L461–528、§14.2 L1163–1181、原型 raw；第一批 Q6；全对照 #q6。

### Q7 整理时的关联、记忆、权重
**原版机制**：
- 「会记账的延迟」：`importanceDeferralCount`（被延后几次）+ `importancePendingSince`——延后且记账；「被延后 7 次 → 说明筛选规则有问题，不是这条信息有问题」；字段 A 级、阈值黑箱 B 级。
- 三个**正交**反馈维度：`helpfulness`（3 档 yes/partial/no——「部分有用」是真实中间态）/ `factualAccuracy`（2 档 yes/no——「事实没有部分对」）/ `timing`（2 档 good/bad）——**档位不对称是最细的一笔，逐维思考过**；单独只优化任一维会劫持系统。
**证据**：A3 §03.2 L339–356、§12 L923–976；第一批 Q7；全对照 #q7。

### Q8 通知方式（判断 9 态权威定义）
**原版机制**：
- **9 种投递结果（actOutcome，A 级）**：`push`（推送）/ `no_delivery`（不投）/ **`deferred_dnd`（因免打扰延后——改时间发，不是取消）** / **`suppressed`（被压制——主动抑住，不是评估不过）** / `pending`（挂着）/ **`quarantined`（被隔离——有问题但不能丢，隔离等事后查）** / `canceled` / `not_run` / `unknown`。
- **三个中间态对应三种「不发」的性质：时间不对 / 不应发 / 不能发**（A3 L580–589）。
- 9 种里有 5 种是「不推」——Omni-Life 那句「该说时说，不该说时沉默」的产品落点。
- 推送不是「发送」，是「中继」：`plannedRelay { title, body, pushedAt }`——发之前先拟好存库；`visibleMessages[]` 与 planned 可不同（截断/合并/撤回修正）。
- 通知策略**只有两个值**：`notifyPolicy = always | if_action`——「没有分级、没有学习、没有中间地带……是真实的产品缺口，不是没挖到」（A3 L1270–1277）。
- 8 个通知类别 = 8 个用量类别：tasks / conversation / scheduled_tasks / daily_brief / widgets / system_reminder / memory_updates / cloud_computer（「同一套分类贯穿计量与通知」）。
- 推送频次监控：`rollingSixHourUsers { atMostFour, overFour }`——**4 次 / 6 小时是自己设定的舒适上限**。
- 物理通道（第二批 Q15）：WebSocket 44 条实时事件、微信（channels/wechat/status+connect）、Telegram（扫码 @TodayAIBot）、桌面通知（免打扰 22:00–08:00）。「策略简单（二元），通道不少」。
**证据**：A3 §11 L853–922、§06.2 L567–597、L5 §10.2、§01、§02.4；第一批 Q8；第二批 Q15；全对照 #q8。

> 状态机口径提醒（勿混）：9 态 = **投递结果**；任务另有**八态机**（queued→pending→planning→running→pending_user_answer→completed/failed/stopped）；消息**三态**（in_progress/completed/interrupted）；Realtime-Venus 工作**五态**（Queued→Running→Completed→Delivering→Delivered/Failed）。出处：全对照「39 项功能」D/B 板块、#venus 四。

### Q9 记忆有多少个 / 分类记什么位置（记忆机制权威定义之一）
**原版机制**：
- 数量：**千条级**（原型演示数据「已使用 487 天 · 1,247 条记忆」；真实量级千条不是几十条）。
- 分**两个方向**：关于你（偏好/习惯/关系/重要日期）；关于 Spark（它记得自己说过什么、承诺过什么）——「双向记忆，不只记你，也记自己」。
- 5 个 tab：全部 / 对话 / 语音 / 文档 / 关于我。
- 标签维度至少三层：来源类型（对话/语音/通话/文档）+ 主题（家庭/工作/健康/计划）+ 时间。
- 物理位置：`about-user/profile.md`，Markdown；笔记内容 text/markdown；文件上限 50 MB（文案写 100 MB，实际校验 50 MB）。
- 三个时间窗：`lookbackDays / maxTasks / windowLocalStart/End / windowUtcStart/End / truncated`——truncated = 「记忆构建有上限，且系统自己知道什么时候超了上限……诚实标记缺失」。
- 本质是叙事还是索引：C 级未定（A3 倾向叙事）。
**证据**：A3 §14 L1139–1210、原型 raw（memories 页）、L5 §09；第一批 Q9；第二批 Q16；全对照 #q9。

### Q10 记忆实时更新吗（记忆机制权威定义之二）
**原版机制**：**不是实时的。白天累积 → 夜间（约凌晨 3 点）批量重建 → 形成长期记忆。不是每说一句就写一条。**
- `taskType = build_up_memory` 独立任务——「大部分系统把存记忆写在请求里顺手做了。做成任务说明它是**重操**，需要单独的可靠性保障」（A3 L1175–1180）。
- `memoryBuildPhase = onboarding_full`（引导时全量构建）。
**证据**：A3 L1170–1181、原型 raw；第一批 Q10；全对照 #q10。

### Q11 权重怎么拟合
**原版机制**：**算法在黑箱里。字段全公开（A 级），数值/公式拿不到（C 级）。**
- A3 §0.3 声明不回答：环节内部算法、状态转移打分函数、循环触发阈值。
- A3 §25.1「确定拿不到的」：各阶段 prompt 正文、打签阈值、场景选取完整算法、记忆构建 prompt、aged_fairness 公式、重试判定、judge 枚举归属。
- L5 §14 标 D 级的：importance 分类器算法、router reasonCode 全清单、suppressed 与 noDelivery 区别。
- 结论：「字段全公开，数值全黑箱。『不知道它怎么想』和『不知道它有哪些部件』是两件事……而后者已经够了。」
**证据**：A3 §0.3 L178–188、§25.1、L5 §14；第一批 Q7 末段；全对照 #q11。

### Q12 上下文刷新后记忆清空吗？怎么实时注入（记忆机制权威定义之三）
**原版机制**：**「记忆清空」不成立——记忆不在上下文里。** 记忆（Markdown 文件，持久）→ 每轮对话读取 → 拼进 prompt → 模型（无状态）。
- 两种模式：`modes { full: {...promptChars}, lean: {...} }`、`systemPromptUsed = default|custom`——「lean 模式用更小的 prompt」是成本控制机制。
- 降级记录五字段：`requestedMode / resolvedMode / fallbackApplied / fallbackReason / unavailableReason`——「请求一种模式，实际用了另一种，并记录为什么……退而求其次并说明」。
- 注入机制（B 级推断、A 级字段支撑）：读文件 → 按 requestedMode 选 full/lean → full 太贵太长则降级 lean（记 fallback）→ 拼 prompt → 调模型。
**证据**：A3 §27.2 L1995–2008、§29.6 L2230–2245、L5 §09；第二批 Q12；全对照 #q12。

### Q13 无限上下文机制
**原版机制**：**Today 没有「无限上下文」这个概念。它解决的是「无限消息存储 + 有限上下文注入」——两件事。**
- 消息全存靠游标分页：单条 text 最大 **1e6 字符**、parts min 1 max 100、`cursor`、`paging{nextCursor,hasMore}`、`sync{changeCursor, highWatermark}`（「我读到哪」vs「服务端写到哪」，中间有空隙客户端知道要补）、`PUT /v1/conversations/read-position` 客户端主动上报。
- 增量补漏：`POST /v1/messages/batch` 带 `missing: max 50`。
- 关键区别：**存储可以无限，上下文必须有边界——「存储无限、注入有限」**。
**证据**：A3 §29.2–29.3 L2131–2180、L2276–2283；第二批 Q13；全对照 #q13。

### Q14 提取全量还是部分
**原版机制**：**不是「全量 or 部分」二选一，是「按模式选：full 或 lean，会降级，超限标 truncated」。**
- 记忆本体全量存文件（不限）→ 注入时按模式（full 注入更多但有上限 / lean 更少省 token）→ 超上限 `truncated = true`（诚实标记）。
**证据**：A3 L1995–2008、L2233–2236、L1194、L1183–1186；第二批 Q14；全对照 #q14。

### Q15 AI 自己迭代自己的信息
**原版机制**：三个层次，只有两层算真做了：
1. 记自己说过什么 ✅ —— 双向记忆（关于 Spark）。
2. 用 Agent 视角写日记 ✅ —— `agentProfile.diaries`，`%s的日记`（%s 填 Agent 名）；「记忆不只有『我对你的认识』，还有『我对我们之间发生过什么的认识』」；这仍是记录不是自我改进。
3. 自己改自己的判断规则 ❌ **没有** —— R 层是「人机协同的经验固化流水线」（用户反馈→内部议题→评测对比 baseline→固化回归用例→规则/提示词更新→回到推送管道），不是 AI 自主迭代。
4. 自己调整表达/人格 ❌ 没有（材料里完全没有）。
**证据**：原型 raw、A3 §24 L1728–1802、§22 L1557–1618；第一批 Q11；全对照 #q15。

### 8 条查不到的（诚实边界，材料里确定没有）
1. full/lean 各自具体字数；2. 一轮对话带几轮历史；3. 上下文窗口上限；4. 记忆裁剪具体规则；5. 超长对话具体处理；6. router reasonCode 全清单（L5 §14 D 级）；7. importance 分类器算法（D 级）；8. suppressed 与 noDelivery 具体区别（D 级，差异在服务端）。
**统计**：15 问 A 级原文答案 10 个、B 级可推 3 个、C 级不确定 1 个、原文没有 8 个子项。
出处：第一批末、第二批「仍然查不到的」、全对照 #gap。

---

## ② A3 机制（推导取证结论）

**材料**：`_交付包/A3_TodayAI第4层机制推导.html`（3,472 行 / 452 KB；纯文本 2,222 行），为第 1 批取证主源。

**A3 的核心结论（推导层面）**：
1. **判断层存在且扎实**（见总纲①），但**判断的是「信息」不是「人」**——管道无 user_state / user_capacity / 关系深度 / 人格档案。
2. **记忆在外部不在上下文**（见总纲③）。
3. 关键结构性推导（台账「A3 本次重读发现」19 条中的重点）：
   - 主链路**不是多智能体**（B 级论证）：mode.fast/balanced/power 是模型档位不是 Agent 角色；任务记录只有 iterations+toolCalls，无 sibling/merge/委派；今日页是串行 sceneSelection→recipeRewrite。
   - `aged_fairness` 是为了打破「低分→永远排不上→永远看不到→永远没机会重评」的死循环。
   - 三个中间态精确语义：deferred_dnd=时间不对 / suppressed=不应发 / quarantined=不能发。
   - 9 质量签核心洞察：over_selected/under_selected 成对 = 在评筛选阈值（评自己的尺度）。
   - plannedRelay 命名 = 中继不是消息；两套计数对不上（源头 fast/queue/refused vs 输出 push/deferredDnd/suppressed/quarantined/canceled，「不是 1:1 映射」）。
   - 反馈档数不对称 3/2/2；build_up_memory 是重操；raw_payload_only「不假装能理解自己不懂的东西」；七个中断原因分「谁的错」；fail_open_dependency 额度服务挂了放行不拦；评测六步链 not_started→draft→linked→reviewed→merged→regression_verified；Cheer 是唯一无事件的主动行为；日历判的是「离你多远」（calendarRelation+calendarDayOffset）不是几点；asst_proactive 把推送缝进对话（数据层是 role=assistant 的对话消息）；三条回路嵌套；八个多路径（重要度判定/打签主体/记忆形态/场景选取/打捆依据/反馈影响规则/成本入策略/单多智能体）。
   - 附录 81 页分档：A 47 / B 5 / C 15 / S 14，每页有字节数+机制章节+testid 证据。
4. **A3 自我声明的边界**（§0.3、§25.1）：环节内部算法、打分函数、触发阈值、prompt 正文、打签阈值「确定拿不到」；「已经确定：所有环节的名字、顺序、状态码、降级路径、数据结构、接口形状。仍然缺失：每个环节内部的算法和阈值」（全对照 #gaps 缺口4 引）。
5. **判断管道事件对象 obj#2099 完整 23 字段**（台账二「02_核心数据」发现 1）：
   `router{route:fast|queue|refuse, reasonCode(max128), confidence(0~1)}`、`mergeTarget{topicId, content(max32768), identityKeys[](max1000), sourceIds[](max7), observationCount, evidenceEntryCount, uniqueEvidenceCount, lastSeenAt, capturedAt}`、`evidences[max100]{statement(max16384), source(max128), ref(max8192), url(max16384), occurredAt}`、`feedback{stage:admission, rating:correct|incorrect|uncertain, expected:union[{route:drop|pool|fast},{route:merge,topicId}], labels:9种, note, savedAt}`、`fact(max32768)/freshUntil/identityKey(max8192)/importanceDeferralCount/importancePendingSince/decisionTaskIds[max100]`。
6. 三条硬边界（02 规格书读出）：服务端 5 项算法不存在于规格；原始符号名已压缩（128 个 .map 全是 53 字节空壳）；接口级 schema 绑定不可确证。

**证据出处**：01_A3机制推导取证_第一批.md（Q1–Q11 + 「还缺什么」）；00_逐文件通读台账_20261130.md（一、根目录 A3 + 二、02 核心数据发现 1）。

---

## ③ L5 接口层（9 态 / 管道）

**材料**：`01_规格文档/08_L5_接口层.html`（654 行），为第 2 批取证主源。

**L5 对判断管道（pipeline）的结论**：
1. **管道事件对象 23 字段**（obj#2099，见上 ②5）——router/mergeTarget/evidences/feedback/fact/freshUntil/identityKey/importanceDeferralCount 等全字段拿到。
2. **两级路由**：决策任务的 route 只有 `fast/queue`，**没有 refuse**——「能进到决策任务这一层的，说明已经被准入过了。refuse 发生在更上游的 router」（台账二「11_L5b 读出」5）。
3. **iterations 与 toolCalls 分开记**——「多轮迭代+工具调用，是 agent 式决策，不是分类器式决策」（同上 6）。
4. **L4/L5 原册的自我修正**：原话「它全部是能不能，没有该不该」「架构里压根没有判断层这个位置」——**这句话错了：九种行动状态里有四种是『主动不做』**（同上 7）。→ 9 态（Q8）因此同时是「判断层存在」的接口级证据。
5. **9 态权威定义**：同 Q8（actOutcome 九值 + 三个中间态语义 + notifyPolicy 二元）。
6. 44 条实时事件（L5 §01）；8 通知类别 = 8 用量类别（L5 §10.2）；状态指示器通道 `agent_indicator.status.v1` / `user_indicator.changed.v1`——「把『状态』当成一等公民」。
7. profileMode 七种画像加载策略（含 first_fast_memory 快记忆通道，为首屏体验）。
8. camelCase 与 snake_case 并存 = 活系统迁移痕迹；13 种套餐 8 种人工授予；14 个访问阶段状态机（pricing_selection→…→account_paused）；额度用微美元字符串（金融级）；5 个独立连接标志（connectable/connected/oauthConnected/managedConnected/deviceConnected/isOnline——多通道状态不是布尔值）。
9. **L5 完备度修订**：原册 76% → 91%；schema 层 100%（2,657 对象 / 22,012 字段 / 1,736 枚举，零跳过）/ 路径层 40% / 服务端实现层 0%。
10. L5 §14 明确标 D 级的 3 项：importance 分类器算法、router reasonCode 全清单、suppressed 与 noDelivery 的区别。

**证据出处**：02_L5接口层取证_第二批.md（Q12–Q16 + 小结）；00_逐文件通读台账_20261130.md（二「11_L5b 本次读出」）。

---

## ④ 缺口三分类（哪三类 / 每类内容）

**三类定义**（全对照 #gaps）：**① 搜得到**（网上一定有）· **② 可反推**（从前端功能逆向推导）· **③ 需调参**（咱俩协作定）。台账 14 号同口径。

**① 搜得到（继续挖就有）**：
- 1.1 18 个消息类型完整 DTO 字段（APK 逆向已拿 35 个 DTO，需补字段级）；
- 2.1–2.5 实时全模态 5 项工程实现（Omni-Life + Realtime-Venus 论文已全拿，A 级已有，只差工程落地）；
- 5.4 53 工具里缺的 26 个（服务端下发，需真账号，卡权限）；
- 5.5 广告/商业化机制（官网+行业页）；
- muse / dots / claude-duet 的同类实现（skyao 库全套，未读，价值极大）；
- Today 其余 7 个分析专题（security/privacy/access-pricing/business/reliability）。

**② 可反推（从功能逆向）**：
- 1.4 tool 描述与 inputSchema 写法（PUT /registry/devices/{id}/tools 已知，服务端自动补 additionalProperties:false + riskLevel:medium）；
- 4.4 模型选型策略（何时切档；前端模型选择器+套餐页）；
- 5.2 19 个内容功能域细节（37 张卡 summary 反推，名单已有）；
- 作用域分类（全局/单元/独立/分层；三法：开关粒度/波及范围/菜单层级；#scope 已列 9 条初步推测：importance 阈值→全局、延迟 7 次上限→全局、新鲜度衰减→单元、免打扰时段→全局、单卡 schedule→单元、通知渠道→独立、模型档位→全局、记忆 tag→单元、呈现优先级链→分层）；
- 记忆三类生命周期的判定阈值。

**③ 需调参（咱俩后期定）**：
- **4.1 importance 公式**（五因素框架已知，权重分配+阈值待定）；
- **4.2 夜间记忆构建规则**（「昨夜 3 点」+主动遗忘/压缩/更新已知，压缩比/淘汰规则待定）；
- **4.3 prompt 组装**（full/lean+降级已知，字数分配/注入顺序/常驻 vs 检索待定）；
- 1.3 设备进 agent 可见列表最后一步（连接器握手）；1.5 云端调本地工具完整链路（超时/重试/并发）；2.6 40ms 帧级实时判定；3.1–3.3 AI 自我迭代（原版也没有，全新增）；主动性降频阈值（双信号已知，降多少待定）；交易类边界（原版主动不做，我们做不做待定）。

**五个缺口域 + 状态**（全对照 #gaps）：
- 缺口 1 工具层（1.1–1.5；1.2 **已解决**：55 云集成含 17 Soon + 22 设备能力 vs asar 98 内部连接器，两口径分清）；
- 缺口 2 实时全模态（H5 物理边界，**交 Codex**，H5 只做占位+接口定义）；
- 缺口 3 AI 自我迭代（Next Step，不在本次逆向范围）；
- 缺口 4 原版自己也不清楚的（4.1–4.4：importance/夜间构建/prompt 组装/模型选型）；
- 缺口 5 知道有但还没挖的（5.1 Skills 清单 **❌ 确认查不到**；5.2 19 内容域；5.3 Bench 12 维度 **✅ 已解决**；5.4 缺 26 工具；5.5 商业化）。

**证据出处**：14_缺口三分类台账_20261130.md（二、三类缺口）；全对照 #gaps、#deepdata、#scope。

---

## ⑤ Muse 逆向结论（Today 的对标对象）

**材料**：15_Muse逆向精读台账_20261130.md（6 份 Muse 材料全读：官方技能文档+连接器开发者指南+Poppy 协议+3 分析专题）；全对照 #muse。

**结论清单**：
1. **Skills 真相**：两家定义完全不同——Muse = Meta 内置能力（播客/图片/研究/文档/仪表盘/浏览），**无需安装自动可用**，消费版无第三方技能入口；Today = 「社区 Skills」装一次继承一套工作流（可装但无清单无实测）。→ 修正缺口 5.1 的前提；Today 具体清单仍查不到。
2. **连接器三档权限模型 + HITL**（可直接借用）：读取 / 写入（不敏感）/ **敏感写入**（购买、发邮件等不可逆或重大后果）。
   - 三条硬规则：① 敏感写入**永远不能设为「始终允许」**（包括通过设置页）；② 同时含读写的工具**强制归为写入**（绝不把发送/分享/发布/付款藏在「读取」里）；③ 获批后价格/接收方/范围任何一项变了 → **重新批准**。
   - 机制名：HITL（human-in-the-loop，人在环路）。
3. **记忆完整文件结构**（缺口 4.1/4.2/4.3 最接近的答案）：**可读 Markdown 源头 + Postgres 只做索引**——
   - 用户可读可改：`~/MEMORY.md`（事实/偏好/承诺）、`~/Soul.md`（信条与个性）、`~/Identity.md`、`~/USER.md`；
   - 按日期日志 `~/memory/`；分类档案 `memory/bank/`（境况/经历/偏好）、`memory/people/`（人物页）、`memory/groups/`、`memory/shopping/PROFILE.md`；
   - 数据库索引：`memory.entries`（文本块）、`memory.embeddings`（**384 维向量**）、`memory.claims`（证据/置信度/状态）；
   - 版本机制：**`supersedes_claim_id`——新说法取代旧说法，不删除旧记录**；
   - 检索：**混合检索 + 重排（rerank）；嵌入用盒内 MiniLM（本地小模型，不调外部 API）**。→ 缺口 4.3 的答案：**不是全量注入，是混合检索+重排后选择性注入**。
4. **记忆形成四个后台任务**（缺口 4.2 的答案）：对话中写入（实时）/ **核对（每小时：新说法与原始消息核对，记引文+消息 ID+说法 ID）** / **做梦（每晚：写指导，文字本身不注入提示）** / Studying（每天：建议「暗示过从未明说」的目标）/ **Relationships（每小时：为生活中每个人建页面——含不用 Muse 的人，最大隐私争议点）**。
5. **遗忘边界**（官方自己写明）：删消息/对话/文件「可能仍然记得」；「遗忘」技能「尽其所能」；断连接器不清已取得信息；记忆**没有关闭开关**；完全清除只有两条路（重置 Muse 或删 Meta 账户）。
6. **运行环境**（一人一台 VM，计算不常驻）：Linux→KVM→Cloud Hypervisor（非 Firecracker）；Ubuntu 2vCPU/约 8GB/无 GPU；只有 100GB LUKS 加密 btrfs 用户卷持久；**空闲 3–28 分钟回收；两天换 9 台机器；约 80% 内存被 virtio-balloon 回收**；「常驻是产品体验，计算并不常驻」。
7. **连接器四条接入路径**（权限强度递减）：目录连接器（Meta 三阶段审核，读/写/敏感写分档）> 自定义连接器（不审核）> 云端浏览器（无范围屏、无只读开关）> 用户 Chrome（操作前批准+活动日志+可撤销）。只有目录连接器有分档。
8. **Poppy 协议（Personal Agent Protocol 1.0，2026-11-13）**：商家 `/.well-known/poppy.json` 声明；三种对接路径（网站/API/商家智能体）；OAuth 授权智能体不接触密码；三个能力（识别真实客户/引导智能体/客户旅程统一视图）。落地核查：9 家 Shopify 的 poppy.json 相同且版本 0.4 非 1.0；1.0 未解决支付；无 Muse 应用内实证。
9. **平台封堵**：亚马逊（9-20 切断代购）、嘉信、加拿大五大银行、eBay、美联航（禁 AI 订票改票）；沃尔玛反例（自建 Agent Gateway）。封堵三理由：不表明身份/持有凭证/绕开平台广告与客户关系。
10. **横向对比最关键**：Muse = 每用户一台云 VM；**Today = 云端调度 + 设备网关（借用用户已登录浏览器与本地文件）**——路线根本不同；好处直接用登录态，代价部分任务需设备在线。

**对 Today 的价值**：4.2 → 每小时核对+每晚做梦+每小时人际关系页；4.3 → 混合检索+重排+MiniLM；4.1 → memory.claims+supersedes_claim_id；权限模型 → 三档+HITL；5.1 → 确认两家定义不同。
**可直接落地 H5 的三件（全对照 #impl，状态：已记录未实施）**：I-1 连接器三档权限+HITL；I-2 记忆「检索式注入」替代「全量注入」（常驻层 ≤10 条/检索层/近期层压缩 3–5 句摘要/本地 MiniLM/supersedes_id）；I-3 记忆后台任务化（核对挂 1h 回路、做梦挂每日定时）。

---

## 附 A：特别要求的三项权威定义汇总

### 判断 9 态（权威定义）
- 出处：A3 §06.2 L567–597、§11 L853–922；第一批 Q8；全对照 Q8。
- 定义：投递结果 `actOutcome` 九值 = push / no_delivery / deferred_dnd / suppressed / pending / quarantined / canceled / not_run / unknown。
- 三中间态语义（A3 原话）：deferred_dnd=「不是不发，是改时间发——现在不行不等于永远不行」；suppressed=「主动抑住，不是评估不过」；quarantined=「有问题但不能丢，隔离等事后查」。三词 = 时间不对/不应发/不能发。
- 相关但不同的状态机：任务八态、消息三态、Venus 工作五态（见 Q8 尾注）。

### 记忆机制（权威定义，五条并集）
1. 存储：Markdown 文件 `about-user/profile.md`（不是向量库），SHA256+runId 可追溯，50MB 上限，memoryMarkdownVisible 可给用户看（A3 §14；L5 §09）。
2. 更新：非实时——夜间约凌晨 3 点批量重建，`build_up_memory` 独立任务（A3 L1170–1181；原型 raw）。
3. 注入：每轮读文件→full/lean→降级记录→拼 prompt，模型无状态；超限 truncated（A3 §27.2、§29.6）。
4. 分类：双向（关于你/关于 Spark）+ 5 tab + 标签三层（来源/主题/时间）；官方术语 **Living Memory** 四类：your days / your people / your preferences / goals you keep coming back to（官网原文，全对照 #official）；**三类生命周期**（①只服务当次交互·用完即弃 ②有时效·任务结束前保留 ③长期保留·习惯/关系/目标/偏好）+ 管理（主动遗忘/压缩/更新）+ 规则五因素（类型·时效·潜在价值·重要程度·用户偏好）+「细节可逐步降级、需要时再检索」（团队口述/品玩，全对照 #deepdata、14 台账）。
5. 数量：千条级（原型 1,247 演示）。

### 分类机制（权威定义，并集）
1. 三个分类位置（准入/合并/事后）+ 9 质量签 + 成对「选多/选少」=评尺度（A3 §09）。
2. `judge = llm|human|rule`（C 级，归属不明）（A3 L618–635）。
3. 五个行为标签 inform/warn/feedback/answer/**wait**（Omni-Life 论文 L291/L314/L317：f:(P,S,D)→A；[wait]=显式行为不是缺少响应）——「该说不该说」的语义基础（全对照 #omni2）。
4. 555 节点三功能分类：预防 68 / 纠正补救 157 / 常规支持 330（论文 Table，全对照 #omni2 六）。
5. 前端可观测分类：Today 板块 12 业务领域枚举 work/coding/learning/career/health/finance/schedule/family/travel/content/shopping/files（台账四「核心发现 5」）；memories 标签三层（Q9）。

## 附 B：与我们实现（H5）的偏差（材料原文口径）

材料自带的「H5 状态」总账：**102 项功能 = 17 已实现（16.7%）/ 22 部分简化（21.6%）/ 63 未做（61.8%）**（全对照 #funclist 最终账）。
材料明写的核心偏差（Q1/Q2 差距表 + 总表状态列）：
1. 信息入口：原版 7 源 + identityKey 去重 + 探索源；我们只有 1 个源（用户手打）、无去重键——「我们没有『信息进来』这件事」。
2. 判断层：原版 router 3 值+置信度、3 选择策略（含 aged_fairness）、重要度、反向清单、成本埋点；我们 ingest 只接手动投递，其余无。
3. 分类层：9 质量签、A9 五行为标签（inform/warn/feedback/answer/wait）——我们 ❌ 未做，五行为标签是 P0 缺口。
4. 记忆：原版夜间批量（build_up_memory）+ full/lean 注入 + truncated + 7 命令 + 版本历史；我们「实时写入」+「全量注入」+ 仅 create/read——C3/C5/C6/C7 未做或不全，**记忆超过 200 条全量注入必崩**（P0）。
5. 通知：原版 9 态投递；我们 A8 已实现 9 态（✅），但 notifyPolicy 二元、4 次/6h 上限未提。
6. 整层缺失：H7 技能层、D5/D6 模板目录、M 域实时全模态 6 项（100% 缺失）、B4 打电话、K 认证流、J3 模型切换等。
7. 三个最大的洞（材料结论）：① M 域实时全模态整层未覆盖；② A9 五行为标签缺失；③ C5 full/lean 注入缺失。
8. 结构已对齐项：N1 数据管道三层、N2 三回路、N3 7 表 8 索引、N4 scopeKey 隔离（✅）。
优先级建议（材料）：P0 = A9 五行为标签 + C5 full/lean；P1 = M5 异步委派（双环）+ H7 技能层；P2 = M1–M4 + K/L 商业化。

---

**报告完。** 全部事实均注明出处（文件名+章节/行号）；未在材料中出现的内容一律标注「原文没有 / C 级 / 待定」，无臆测。未改动任何代码。
