# 链路 2 审计：判断（保留/改写/推迟/丢弃）→ Feed 排序

- 审计时间：2026-12-05
- Today 侧：原版判断管道（`router` 三路 → `importance` → 选择策略 → `actOutcome` 9 态 → `relay`）
- 我们侧：仓库 `C:\Users\Administrator\Desktop\Today-H5-Prototype`，**HEAD `b506dbd`，工作区 `git status --porcelain` 为空（干净）**
- 性质：**只读审计**。未修改任何仓库文件；本报告是唯一写入（`C:\todaycap\audit-链路2.md`）。
- 证据口径（严格遵守）：
  - **①Today 实机取证**：`C:\todaycap\shots\live-app\*`（截图）、`C:\todaycap\cloudprobe\*`（实机 BFF 抓包，由 `target/SPEC-第4层机制规格-v2.md §六` 登记为证据）
  - **②SPEC/REVIEW 原文**：`D:\wcheat\extract\交付包\_交付包\01_规格文档\` 与 `C:\Users\Administrator\Desktop\agent编排\target\`（引用文件名+章节+行号，抄原文）
  - **③仓库 File:Line**：全部用 read 工具实读，不凭记忆
  - 无来源的判断标 **【推测】**
- 全链路范围：判断前输入（候选/信息）→ 判断中（路由/重要度/选择/四裁决/九态）→ 判断后（Feed 可见集合/排序/中继）

---

## 0. 结论速览（先看这 6 条）

1. **两层不是同一层**：Today 判断"**外部信息**该不该进准入管道"（路由三路→重要度→选择→9 态行动）；我们判断"**你名下 plan 任务**此刻该以什么形态给"（四参数→4 裁决）。按 `target/VOCAB-判断与呈现状态词汇分层规格-v1.md` 的口径，Today 的 9 态是**投递状态轴（L4）**，我们的 4 裁决是**呈现决策轴（L3）**，不能等价（VOCAB L6-13/L23-32）。
2. **准入/路由我们已有**：`admission.js` + `router.js`（fast/queue/refuse + reasonCode + confidence）+ `candidatePipeline.js` 持久队列，2026-12-01 接线（git `cb5cb24`）。但 **opt-in 默认关闭**（`candidatePipeline.js:8`），feed 默认仍从任务表直读（`readModels/feed.js:65,68,72`）——文档（15 问 L1868"重要度无"、VOCAB L10"L1 未实现"）已滞后于代码。
3. **9 态投递只落地了"枚举"**：`server/tomorrow/deliveryStates.js` 有 9 态枚举与转移表，但 **feed 只产出 5 个值**（push/pending/deferred_dnd/suppressed/unknown，`deliveryStates.js:298-309`），`no_delivery/quarantined/canceled/not_run` 不产生；且 `give_brief→pending`、`skip→suppressed` 是语义错位。
4. **同一文件内两套 4→9 映射互相冲突**：`mapDecisionToState`（`deliveryStates.js:81-86,135-148`，skip→no_delivery、give_brief→push_reform）与 `feedToDeliveryState`（`deliveryStates.js:298-309`，skip→suppressed、give_brief→pending）并存；前者只被测试引用，feed 实际走后者（`application/feed.js:6,77`；`deliveryStates.test.mjs:44-67`；`hot.test.mjs:15-31`）。
5. **重要度是二元的、只做"形态修饰"**：`judge4.js:39-43` 二态；只影响容量/情境分支的 reform/defer（`judge4.js:63-88`），没有 Today 的 `selected / pendingImportant` 选择状态与反向清单；延迟记账 `deferralCount` 只在用户手标 deferred 时累计（`feedback.js:307-308`），**判断链不消费**。
6. **Feed 排序机制不同但都成立**：Today = 批次（`pushedAt` 倒序）+ 批内 `widgets[].order`（实机抓包 `cloudprobe/batches_v2.json`）；我们 = 6 键排序（延后/丢弃沉底→时机窗→形态→偏好→到期→原序，`valueOrder.js:59-71`）。Today 的**排序算法/选择策略怎么落到 order 上**是黑箱（08_L5 §14 L604-607 标 D 级；15 问 L2297 明确 aged_fairness 公式不可见）。

---

## 1. 本报告引用的证据清单

| 编号 | 证据 | 位置 | 类型 |
|---|---|---|---|
| E1 | L5 接口层（判断管道叙事 + 9 态 + 9 签 + "判断信息不判断人"） | `01_规格文档/08_L5_接口层.html` §03.1 L190-216、§03.2 L220-233、§03.3 L237-241、§03.4 L245-249、§03.5 L271-287、§14 L601-611 | ② |
| E2 | L5b API 契约（zod 逐字段：router/assessments/selectionStrategy/actOutcome/delivery/plannedRelay/决策任务对象/summary） | `01_规格文档/11_L5b_API契约与数据模型.html` §5.1 L284-315、§5.2 L329-346、§5.4 L369-383、§5.6 L395-426、§5.7 L428-442、§5.8 L444-449、§5.9 L495-522、§5.10 L524-555、§5.11 L558-572、§5.12 L574-586 | ② |
| E3 | 15 问全对照（三层判断/五签/三策略/反向清单/延迟记账/9 态/relay/时间回路） | `原版机制取证/00_Today原版机制15问全对照_副本_20261130.md` Q0 L1750、Q2 L1826-1872、Q6 L2036-2046、Q7 L2093-2123、Q8 L2135-2169；L664 产品哲学；L2297、L4475 未知边界 | ② |
| E4 | 第 4 层机制规格 v2（Today 批次结构 + 判断两段式规格 + 证据索引） | `target/SPEC-第4层机制规格-v2.md` §3.1 L86-99、§4.1 L125-142、§4.2 L144-151、§六 L176-185 | ② |
| E5 | 实机取证补充 1.28（今日页批次分组/内容偏好条/筛选排序入口） | `target/REVIEW-实机取证补充-1.28现场.md` §一 L9-18（截图目录 L4） | ② |
| E6 | Today 今日页实机截图（批次"昨天·早间简报"、内容偏好条、卡片） | `C:\todaycap\shots\live-app\04-today-page.png` | ① |
| E7 | Today BFF 实机抓包（batches：pushedAt 倒序、widgets[].order 0..N、10 批次） | `C:\todaycap\cloudprobe\batches_v2.json`（`SPEC-第4层 §六 L183` 登记） | ① |
| E8 | 我们仓库代码（下文逐条 File:Line） | `server/tomorrow/**`、`app/api/tomorrow/feed/route.js` | ③ |
| E9 | 词汇分层规格（4 态≠9 态、L1/L3/L4 分轴） | `target/VOCAB-判断与呈现状态词汇分层规格-v1.md` L6-13、L15-24、L26-32 | ② |

---

## 2. 判断 → Feed 主链路对照表

> 差距标尺：**无**=等价；**小**=有对应机制、语义基本一致、缺边界字段；**中**=有机制但语义/位置/接线不同，需改造；**大**=无对应机制或语义相反/缺失关键状态。

| # | 链路环节 | Today 行为 | 我们现状 | 差距 | 证据 | 置信度 |
|---|---|---|---|---|---|---|
| 1 | **判断对象** | 判断"信息"：7 个数据源产出的候选事件（connector/news/open/life_options/deep_work/explorer/legacy_outreach）；管道里**没有** `user_state / user_capacity / 关系深度 / 人格档案`。原文："全部是「关于信息」的判断。没有一条是「关于人」的判断。" | 判断"你名下的 plan 任务"：四参数 `capacity/context/relation/timing`（`judge4.js:12-17`），参数来源显式/推断/默认（`decide.js:47-72`）。恰好补上 Today 缺的"人"维度，但**不判断信息的新鲜度/重复/证据**（这些在 L1 准入层，默认关闭） | 中（方向不同，非缺失） | ②08_L5 §03.5 L285-286 / §3.1 L192；③judge4.js:12-17、decide.js:82-102；②VOCAB L6-13 | 高 |
| 2 | **判断触发与持久化** | 服务端管道：快回路"秒—分钟，新事件到达"逐条判断；中回路"分钟—小时"批量；慢回路"天—周"改判断规则本身（15 问 Q6）。有决策任务对象记录 `status/iterations/toolCalls/durationMs/actOutcome`（L5b §5.10） | **读时判断**：GET `/api/tomorrow/feed` 时同步跑 `readJudgedFeed→decideFeed`（`app/api/tomorrow/feed/route.js:25-31`；`readModels/feed.js:102`；`decide.js:221-228`）。无后台判断循环、无决策任务落库（除 deliveryStates 的 JSON 域未接 feed） | 中 | ②15 问 L2036-2046；②L5b §5.10 L524-550；③route.js:25-31、readModels/feed.js:102、decide.js:221-228 | 高 |
| 3 | **候选输入字段（证据链/新鲜度/去重键）** | 事件对象 23 字段：`fact≤32768`、`evidences[]≤100`（每条 statement+source+ref+url+occurredAt）、`freshUntil`、`identityKey`、`importanceDeferralCount/importancePendingSince`（L5b §5.1） | `admission.js:16-25` 强制 fact 非空 + evidences 非空且每条带 observedAt/url/text/source + freshUntil；`router.js:22` fact≤32768；`candidatePipeline.js:88` SHA-256 冻结、`:95-111` 同 source 身份冲突→409。**但 evidences≤100、identityKey/新鲜度计数未照搬；且默认 pipeline 关闭** | 小 | ②L5b §5.1 L284-315；③admission.js:4-25、router.js:16-24、candidatePipeline.js:88-111 | 高 |
| 4 | **路由三路（准入）** | `router: {route: enum fast/queue/refuse, reasonCode: string≤128, confidence: 0~1}`；fast=立即处理、queue=排队（配合 `importanceDeferralCount`）、refuse=拒绝不处理；**拒绝要说明理由、要给出置信度**（confidence=模型自评） | `router.js:4,16-49`：ROUTE_LANES 三路；refuse 码 `refused_invalid / refused_invalid_context / refused_taboo / refused_suppressed / refused_duplicate / refused_stale / refused_low_quality`，fast=`fast_high_value`，queue=`queue_normal`；阈值 `fastScore:80 / queueScore:30`（`:5`）；confidence 被重新定义为"规则证据 1 / 缺值 0"（`:2-3,18,48`） | 小 | ②L5b §5.2 L329-346；③router.js:2-5,16-49 | 高 |
| 5 | **两级路由** | 上游 router 有 refuse；进入"决策任务"后 `route` 只剩 fast/queue（"因为能进到这一层的，说明已经被准入过了，refuse 发生在更上游"，L5b L530/L554） | 同样是两级：`admission.js` 拒绝（empty_fact/no_evidence/no_freshness）→ `router.js` refuse；`candidatePipeline.js:120-127` 仅 fast/queue 入 `tomorrow_route_queue`；`readRoutedTasks` 按 fast→queue、queued_at 排序（`:139-181`） | 小 | ②L5b §5.10 L530,L552-555；③admission.js:28-51、candidatePipeline.js:120-127,153 | 高 |
| 6 | **路由结果分类学（9 种 routingOutcome）** | `routingOccurrences[].outcome` 9 值：`refused_normalize / refused_router / router_no_result / queue / fast / duplicate / fast_inflight / fast_suppressed / failed`（08_L5 §3.3） | 只有 `{candidateId, lane, reasonCode, confidence}` 四字段（`router.js:18`）+ 队列 lane；没有 `router_no_result / fast_inflight / fast_suppressed / failed` 这类运行结果码；duplicate 靠 hint/queue 表约束近似（`candidatePipeline.js:95-111`） | 中 | ②08_L5 §3.3 L237-241；③router.js:16-49、candidatePipeline.js:95-127 | 中 |
| 7 | **重要度分类（含 selected/pendingImportant）** | `assessments[].verdict: enum["important","not_important"]`（二元，无中间态）；`summary.importance = {tasks, classificationInputs, important, notImportant, selected, pendingImportant}`；决策任务另有 `pendingImportantEventIds / notImportantEventIds` 两个反向清单；15 问："pendingImportantEventIds // 重要但还在等的"、"notImportantEventIds // 判为不重要的"，"两份清单都存着，说明它不删证据" | `judge4.js:39-43`：`item.imp==='high'?'important':'not_important'`（tristate 仅在 `JUDGE_IMPORTANCE_V2=1` 时走 importanceFeature，`decide.js:111,126`）。importance **只做分支修饰**：容量超→important 改一句/reform、否则 defer（`judge4.js:63-67`）；情境不符同理（`:72-76`）；容量紧/可延后只对 not_important 减量（`:79-86`）。输出 `judgment.importance`（`decide.js:208`）。**无 selected/pendingImportant 状态、无反向清单** | 大 | ②L5b §5.4 L369-383、§5.11 L564-566、§5.10 L545-546；②15 问 Q2 L1833-1841,L1857-1860；③judge4.js:39-43,63-88；decide.js:111,208 | 高 |
| 8 | **延迟记账（importanceDeferralCount）** | 事件对象带 `importanceDeferralCount:int`、`importancePendingSince:datetime`；"重要度不够 → 挂着 → 记一次延后 → 计数+1"；"到某个次数就强制插队"；"这条被延后 7 次 → 说明筛选规则有问题，不是这条信息有问题"（字段 A 级、阈值 B 级） | `feedback.js:19,128-135,307-308` 有 `deferralCount`：仅当用户把任务 `setTaskState` 改成 deferred 时 +1，恢复不重置；**判断层/排序层未消费**（grep 全仓：只在 feedback.js 与其测试命中）。无 pendingSince、无强制插队 | 中 | ②L5b §5.1 L312-313；②15 问 Q7 L2093-2105；③feedback.js:128-135,305-308；feedback.test.mjs:108-139 | 高 |
| 9 | **选择策略（三选一）** | `selectionStrategy: enum["none","model_priority","aged_fairness"]`；`aged_fairness`=按等待时长公平排期，专门解"被模型打低分→永远排不上→永远看不到"的死循环 | `proactiveScheduler.js:6` `SELECTION_STRATEGIES=['none','model_priority','aged_fairness']`、`:9-26` `selectByStrategy`（overdue 优先、等得久的优先、再按 score）；`pushCandidates.js:8,11,33` 接线。**但只在推送道（push）使用；feed 判断链没有选择步骤** | 中 | ②L5b §5.4 L381、§5.10 L540；②15 问 Q2 L1843-1855；③proactiveScheduler.js:6,9-26、pushCandidates.js:8,33 | 高 |
| 10 | **判断执行主体** | 决策任务带 `iterations`（迭代次数）+ `toolCalls`（工具调用次数）分记；"说明它的决策是多轮迭代 + 工具调用的——不是一次推理出结果。这是 agent 式决策"；打签主体 `judge: enum=llm|human|rule`（C 级）；importance 算法明确 D 级看不到 | **纯规则、零模型、零 IO**（红线）：`decide.js:12`"零模型调用（静态审计锁定）"、`judge4.js:2-3`"纯函数、零 IO、零模型调用"；四参数五步规则表 | 大（有意为之：红线） | ②L5b §5.10 L535-536,L552-555；②15 问 Q3 L1913-1915、L4475；③decide.js:4-12、judge4.js:2-8 | 中（Today 内部算法 D 级） |
| 11 | **判定优先级链** | 三层判断：① router 三值 ② 重要度二分 ③ 三个选择策略之一（15 问 Q2 原版答案） | 双层链：**显式硬门 ①禁提→②执行未成功→③显式反馈→④唤醒/稍后/已完成**（`decide.js:4-12` 注释，实现 `:124,139-142`）→ **judge4 五步 ①关系→②时机不行→③容量超出→④情境不符→⑤容量减量**（`judge4.js:53-88`）→ 修饰器（A5 状态未确认 `:96-100`、简洁 `:165`、影子 `:166-168`、举报 `:170`、屏蔽 `:172-173`、关系证据 `:175-179`） | 中 | ②15 问 Q2 L1826-1831；③decide.js:4-12,119-218；judge4.js:53-88 | 高 |
| 12 | **四裁决（保留/改写/推迟/丢弃）** | Today 没有"keep/reform/defer/drop"这组词：行动结果是 9 态投递（push/no_delivery/deferred_dnd/…）；"改写"不是行动态，而发生在合并（bundles）/中继（plannedRelay→visibleMessages，且"规划好的≠实际看到的"是三个**可能**，B/C 级） | `judge4.js:11` VERDICTS=`['keep','reform','defer','drop']`；`:100-102` `formOf`：reform→`one`（一句话）、其余 `full`；`:105` `VERDICT_TO_DECISION={keep:give_now, reform:give_brief, defer:later, drop:skip}`。改写另有 recipe 层：`recipeRewrite.js:6-48`（场景→槽位）+ 可选 LLM 改写 `:86-113`（含防篡改护栏 `:76-84`） | 中 | ②L5b §5.5 L385-393、§5.8 L444-449；②15 问 Q8 L2166-2169；③judge4.js:100-105、recipeRewrite.js:6-48,76-113 | 高（代码）/低（Today 改写推断） |
| 13 | **九态投递（actOutcome）** | 9 态：`push / no_delivery / deferred_dnd / suppressed / pending / quarantined / canceled / not_run / unknown`（L5b §5.6 原文枚举+归类表）；三种"不发"性质：deferred_dnd=时间不对、suppressed=不应发、quarantined=不能发（15 问 Q8 L2149-2155）；`delivery` 另有 `quarantineCode`、`visibleMessages[]≤10`。**服务端字段，客户端抓包不含**（E7 只有 batches/widgets），`suppressed 与 noDelivery 的区别`被 08_L5 §14 标 D 级"差异在服务端" | 枚举与转移表俱全（`deliveryStates.js:27-37,69-79`）；feed 端只由 4 态映射出 5 个值（`:298-309`）：give_now→push / give_brief→**pending** / later→deferred_dnd / skip（或 suppressed）→**suppressed** / 无 judgment→unknown。**no_delivery/quarantined/canceled/not_run 在 feed 端永不产生**；`pending` 被当"give_brief"用，语义与"还在判断"相反 | 大 | ②L5b §5.6 L395-426、§5.7 L428-442；②15 问 Q8 L2135-2155；②08_L5 §14 L607；③deliveryStates.js:27-37,69-79,298-309 | 高 |
| 14 | **中继（relay）** | `plannedRelay{title≤1024, body≤16384, pushedAt}` → `delivery{deliveryId,status,outcome,handedOffAt,settledAt,quarantineCode,visibleMessages[]}`；`relay` 计数 = `{delivered,pending,quarantined,canceled,visibleMessages}`；"推送不是发送，是**中继**" | **无 relay 层**：全仓 `git grep plannedRelay|visibleMessages|quarantineCode` 零命中（仅 `deliveryStates.js` 注释里出现过 quarantined 枚举）。feed 只在 item 上带计算出的 `deliveryState` 字符串（`application/feed.js:77`），不落投递结果、不记 visibleMessages、无"规划 vs 实际"差异 | 大 | ②L5b §5.7 L428-442、§5.8 L444-449、§5.11 L571；②15 问 Q8 L2157-2169；③application/feed.js:77；deliveryStates.js:27-37 | 高 |
| 15 | **Feed 可见集合与排序** | 实机抓包：`batches[]` 按 `pushedAt` **倒序**（11-25→11-23→11-22→…)；batch=`{id,kind,pushedAt,isRead,isDebug,showInFeed,title,widgets[]}`；widget=`{id,order:0..N,manifest{...},bundle{hash,bytes}}`。实机截图：今日页按"昨天·早间简报"批次分组 + 内容偏好条 + 卡片；顶部有"筛选/排序"图标。**排序算法/aged_fairness 如何落到 order 是黑箱** | `sortFeed` 6 键（`valueOrder.js:59-71`）：①`decision` 为 later/skip 的一律沉底 ②时机窗 urgent<near<far<none ③`DEC_RANK` ④偏好倾向（家人/健康）⑤`dueAt` ⑥原序。rankFeed 输出 `counts{keep,reform,defer,drop}` + `silent`（按 reason group 的"今天没说的"，`decide.js:225-235`、`reasons/catalog.js:37-46`）。应用层再加：`finalizeFeed` 反馈降档（`feedPolicy.js:22-31`）→ 风险护栏 give_now→give_brief（`riskGuards.js:253-254`）→ 场景改判（通勤 give_now→give_brief、休息→later，`scenes.js:8-14`、`application/feed.js:64-71`） | 中 | ①E7 batches_v2.json；①E6 04-today-page.png；②E5 L13-15；②08_L5 §14 L604-607；③valueOrder.js:59-71、decide.js:225-235、feedPolicy.js:22-31、riskGuards.js:253-254、scenes.js:8-14 | 高（我方）/中（Today 排序算法） |
| 16 | **反馈回流（判断的输入侧）** | 三个正交反馈维度 `helpfulness(yes/partial/no) / factualAccuracy(yes/no) / timing(good/bad)`；9 种质量签（含 over_selected/under_selected 成对）；`rating` 三档；`expected.route` 期望值 → 训练判断 | 有反馈回流但形态不同：`feedPolicy.js:4-19` 同主题负反馈把 give_now 降 give_brief；`decide.js:164-168` 影子降形态；`decide.js:169-170` 举报降形态（`reportPolicy.js:6-14`，受 `MANAGE_BYPASS=1` 门控）；**无三维度计数、无 9 质量签、无 expected route、无 over/under 统计** | 中（回流有、标签/训练体系缺） | ②L5b §5.4 L369-383、§5.9 L495-522、§5.12 L574-586；②15 问 Q3 L1893-1911、Q7 L2107-2123；③feedPolicy.js:4-19、decide.js:164-170、reportPolicy.js:6-14 | 高 |

---

## 3. 特别对照 A：四裁决在 Today 的落点

| 我们裁决 | 我们代码 | Today 最接近的落点 | 判读 | 差距 |
|---|---|---|---|---|
| **keep（保留）** | `judge4.js:91-95` `ALL_FIT`；`:105` → `give_now` | `push`（"推送了"，L5b §5.6 L397）；前置是 `selected`（选中的事件，L5b §5.10 L543） | 语义等价：判为"现在给" | 无 |
| **reform（改写）** | `judge4.js:100-102` form=`one`；`decide.js:210` `judgment.form`；`recipeRewrite.js:86-113` 文本改写 | 9 态里**没有**"改写"态。Today 的内容改写/压缩发生在：合并（`bundles`+"为什么是一件事"的 `relationReason`，L5b §5.5）、中继（`plannedRelay` 与实际 `visibleMessages` 可能不一致，15 问 Q8 L2166-2169 是"三个**可能**"） | 我们是"形态/文案维度"，Today 把它放在生成/合并/中继层，没有独立判定值 | 中 |
| **defer（推迟）** | `judge4.js:84-86` TIMING_LATER；decide.js:139-141 显式稍后；`:202` `deferredUntil` | `deferred_dnd`（因免打扰延后，"不是不发，是改时间发"）；`pendingImportant`（重要但还在等的，反向清单字段，L5b L545） | 语义对齐"推迟"，但 Today 区分"等排期（pendingImportant，还会再选）"与"改时间发（deferred_dnd）"；我们统一是 later→deferred_dnd | 中 |
| **drop（丢弃）** | `judge4.js:53-56` REL_TOO_FAR（**被产品层重映射为 defer**，`decide.js:96`）；显式忽略/不感兴趣/执行未成功→drop（`notificationPolicy.js:12-14`）；屏蔽链→drop（`decide.js:172-173`） | `no_delivery`（判断不重要，主动不推）+ `suppressed`（抑制）+ `not_run`（未运行）；Today **不丢证据**：`notImportantEventIds` 反向清单保留 | 我们 drop 一律投影成 `suppressed`，把"不重要不推/未运行/用户忽略"都叫成"被压制"；而 Today 真正"判断后不给"的 no_delivery 在 feed 端缺失 | 大 |

---

## 4. 特别对照 B：Today 9 态 ↔ 我们 4 verdict 逐态映射（核心）

> 前置口径：**这不是等价映射，是"最接近落点"投影**。Today 9 态在**投递轴（L4）**，我们 4 裁决在**呈现决策轴（L3）**；VOCAB 规格明令禁止"我们 4 态对齐材料 9 态"的说法（E9 L23-32）。下列"我们最近裁决"用于找落点，不代表等价。

| # | Today actOutcome | Today 含义/性质（原文） | 我们最接近的裁决 | 我们实际标出的 9 态（feed 端） | 我们代码落点 | 判读 | 差距 | 置信度 |
|---|---|---|---|---|---|---|---|---|
| 1 | `push` | 推送了（正常输出） | **keep** | `push` | `judge4.js:91-95,105`；`deliveryStates.js:306` | 等价：判"现在给"→推 | 无 | 高 |
| 2 | `no_delivery` | 不投递（判断为不重要）（L5b L398） | **drop** | ✗ 不产生（feed 端）；另一种映射 `mapDecisionToState` 里 skip→`no_delivery`（:85）但**未接线** | `deliveryStates.js:85（未接线）`、`:298-309（实际）` | **feed 端没有任何"判断后正常不给"的状态**；drop 全被投影成 suppressed | 大 | 高 |
| 3 | `deferred_dnd` | 因免打扰延后（不是不发，是改时间发）（L5b L399,L412） | **defer** | `deferred_dnd` | `deliveryStates.js:308`；`judge4.js:58-60` TIMING_NO 等 | 状态名对齐；但我们的原因聚合了时机不行/容量超/情境不符/关系远/用户稍后/场景休息，**没有真正的"DND 时段"来源** | 中 | 高 |
| 4 | `suppressed` | 被抑制（主动抑住，不是评估不过）（L5b L400,L413；15 问 L2152） | **drop**（部分） | `suppressed` | `deliveryStates.js:305`；`decide.js:172-173` | 我们把所有 drop 都标 suppressed（含执行失败/用户忽略/不感兴趣；关系远已重映射为 defer），**语义被扩大化**，Today 的 suppressed 仅屏蔽链 | 中 | 高 |
| 5 | `pending` | 待定，还在判断（中间态）（L5b L401,L414） | **reform** | `pending` | `deliveryStates.js:307` | 我们把**已经决定要给、只是压成一句**的 give_brief 标为 pending——语义与"还在判断"相反 | 中 | 高 |
| 6 | `quarantined` | 隔离，疑似有问题（质量管控，"有问题但不能丢"）（L5b L402,L415；15 问 L2143） | ✗ 无 | ✗ 不产生（仅枚举/转移表/对账名单，`deliveryStates.js:33,50,71`） | — | 缺"质量隔离"状态；最接近的是举报降形态（`decide.js:170`→reform），但不是隔离、不落库 | 大 | 高 |
| 7 | `canceled` | 取消（终态）（L5b L403,L416） | ✗ 无 | ✗ 不产生（仅枚举，`deliveryStates.js:34,49`） | — | 我们无终态取消概念（延后可撤回、完成→reform）；只有 deliveryStates 里预留 | 中 | 高 |
| 8 | `not_run` | 流程未执行（异常）（L5b L404,L417） | **drop**（EXEC_FAILED 近似） | ✗ 不产生；该场景被投影成 `suppressed` | `notificationPolicy.js:12`（status!=succeeded→EXEC_FAILED→drop）；`deliveryStates.js:305` | 我们"没跑/跑失败"直接不投且叫 suppressed，没有 not_run 记账 | 中 | 高 |
| 9 | `unknown` | 状态不明（异常兜底）（L5b L405,L418） | ✗ 无 | `unknown` 只在"无 judgment"时出现（`deliveryStates.js:309`），而 decideTask 恒产出 judgment → **实际不可达** | `deliveryStates.js:298-309` | 状态存在但不可达；异常兜底未设计 | 小 | 高 |

### 4.2 反查：我们 4 裁决 → Today 9 态

| 我们 verdict | decision（`judge4.js:105`） | feed 实际 9 态 | 对应 Today 9 态 | 精确度 |
|---|---|---|---|---|
| keep | give_now | push | push | ✅ 精确 |
| reform | give_brief | pending | **无对应态**（Today 改写不在 9 态里；若硬套是 push 的另一种形态） | ❌ 错位 |
| defer | later | deferred_dnd | deferred_dnd（但原因被窄化/泛化） | ⚠️ 名对义偏 |
| drop | skip | suppressed | no_delivery / suppressed / not_run（三沾一） | ❌ 错位 |

**结论：4 裁决只精确覆盖 Today 9 态中的 2 个（push、deferred_dnd），另外 2 个是错误投影（give_brief→pending、skip→suppressed），5 个 Today 状态没有归属（no_delivery、quarantined、canceled、not_run、unknown 实际不可达）。**

### 4.3 同一文件两套 4→9 映射自相矛盾（本仓事实）

| 映射函数 | give_brief | skip | 使用方 | 证据 |
|---|---|---|---|---|
| `mapDecisionToState`（deliveryStates.js:81-86,135-148） | → `push`+`reform`（组合别名 `push_reform`） | → `no_delivery` | 仅测试（`deliveryStates.test.mjs:44-67`），**运行时无调用点** | ③deliveryStates.js:81-86,135-148；deliveryStates.test.mjs:16,44-67 |
| `feedToDeliveryState`（deliveryStates.js:298-309） | → `pending` | → `suppressed`（suppressed 标记优先） | **feed 实际消费**（`application/feed.js:6,77`），测试锁定（`hot.test.mjs:15-31`；`judge.test.mjs:489-504` 期望 `pending`） | ③application/feed.js:6,77；hot.test.mjs:15-31 |

VOCAB 规格（2026-11-27）当时写"材料 9 态未实现，冻结为规划"（E9 L13），但代码在 2026-11-30 已落九态枚举与双映射（git `95f1eee`）——**规格文档滞后于代码**；`deliveryStates.js:11-18` 注释自承 B1b→B2 已把 skip→suppressed 修成 skip→no_delivery，但 feed 端实际消费的 `feedToDeliveryState` 仍把 skip 映射为 suppressed（两套口径未收口）。

---

## 5. 我们侧判定链逐步 File:Line（读侧调用顺序）

1. **入口**：`app/api/tomorrow/feed/route.js:25-31` `GET` → `readTodayFeed(v.actor, stateHeader, feedViewOptions(request))`；查询参数 `view=today/all=1/mode=...` → 今日浏览视图（`:11-23`）。
2. **应用层**：`server/tomorrow/application/feed.js:130-133` `readTodayFeed` → `readFeedBaseline`（有 options 时再跑 `rewriteFeedText`）。
3. **读输入**：`application/feed.js:82-105` → `readFeedInputs`（`:83`）、刹车协商循环（`:89-97`）、`readJudgedFeed`（`:98`）、`prepareDelivery`（`:99`）、`feedResponse`（`:100`）、`view=today` 标记（`:103`）、P6 截断（`:104`）。
4. **取数**：`server/tomorrow/readModels/feed.js:54-82` `readFeedInputs`：屏蔽规则（`:57`）、场景（`:62`）、显式状态头（`:63,parseStateHeader`）、候选管道开关（`:65,68`）、反馈快照（`:70`）、任务集合（`:72-78`；默认只取 `taskType==='plan' && result.title`；browsing 放宽为全部 plan）。
5. **判断上下文**：`readModels/feed.js:85-95` → `buildDecideContext`（`server/tomorrow/judge/decide.js:106-116`）：importance 模式（`:111`）、简洁偏好（`:112`）、四参数状态（`:113,resolveUserState`）、日状态（`:114,buildDayState`）。
6. **四参数来源**：`decide.js:47-72` `resolveUserState`：context（显式头>场景>null）、capacity（显式>推断 `inferCapacity`:61-64>默认）、relation（显式>null）、timing（显式>推断>默认 yes:70）；`source ∈ explicit/inferred/default`。
7. **A5 筛选权限**：`decide.js:75-79` `canFilter`（仅 explicit 或 inferred 且样本≥10 才有权筛掉信息）。
8. **引擎入口**：`decide.js:82-102` `judgeWithState`：`judge4(tags,P,importanceOptions)`（`:89`）→ `REL_TOO_FAR drop→defer` 产品重映射（`:96`）→ 状态未确认的 defer→reform（`:97-100`）。
9. **四参数五步**：`server/tomorrow/judge/judge4.js:49-96` `evaluateVerdict`：①关系（`:53-56`，drop/REL_TOO_FAR）②时机不行（`:58-60`，defer/TIMING_NO）③容量超出（`:63-67`，important→reform / 否则 defer）④情境不符（`:72-76`）⑤容量减量（`:79-81`，reform/CAP_TIGHT）与可延后（`:84-86`，reform/TIMING_LATER）→ 否则 keep/ALL_FIT（`:91-95`）。
10. **单条裁决**：`decide.js:119-218` `decideTask`：禁提→null（`:124`）；显式 drop（`:139`）；唤醒→keep（`:140`）；稍后→defer（`:141`）；已完成→reform（`:142`）；judgeWithState（`:151`）；窗口/形态合成（`:153-156`）；简洁偏好（`:165`）；影子降形态（`:166-168`）；举报降形态（`:169-170`）；屏蔽链 drop（`:172-173`）；关系证据收窄（`:175-179`）；输出 `deliveryAction`（`:193`，present/wait/withhold）、`decision`（`:197`）、`judgment.order/form/code/group/steps`（`:207-215`）。
11. **整批裁决**：`decide.js:221-223` `decideFeed` = `decideTask` 全量映射.filter(Boolean) → `rankFeed`。
12. **排序与汇总**：`decide.js:225-228` `rankFeed` → `sortFeed` + `summarizeFeed` + `state`；`valueOrder.js:59-71` 六键排序；`decide.js:230-235` counts 四态 + silent 分组。
13. **终审**：`readModels/feed.js:110` `finalizeFeed`（`judge/feedPolicy.js:22-31`：反馈降档 `:23`→`downgradeForFeedback` `:4-19`；`applyFeedGuards` `:24`→`riskGuards.js:238-266`，G1-G4 触发 give_now→give_brief `:253-254`）。
14. **今日浏览过滤**：`readModels/feed.js:116-122` `view==='today'` 时按"今日相关"放宽（`todayBrowsingVisible` `:44-52`：give_now/give_brief 或 createdAt/dueAt 落在今天；排除 suppressed/done），并重算 counts。
15. **投递准备**：`application/feed.js:55-80` `prepareDelivery`：eligible=give_now/give_brief 且未 suppressed（`:56`）→ `rewriteRecipe`（`:57`）→ 场景改判（`:64-71`，通勤→give_brief、休息→later）→ 每卡 `deliveryState: feedToDeliveryState(...)`（`:74-79`）。
16. **投递状态映射**：`server/tomorrow/deliveryStates.js:298-309` `feedToDeliveryState`（suppressed 优先；give_now→push、give_brief→pending、later→deferred_dnd、其余 unknown）。
17. **场景规则**：`server/tomorrow/contracts/scenes.js:8-14` `applyScene`（commute+give_now→give_brief；rest+give_now→later；work/home 与 give_brief/later/skip 不变）。
18. **响应**：`server/tomorrow/presentation/feedResponse.js:13-24` 组装 `{object:'feed', items, judgment, guards, recipe, mode:'rule', ...}`；`presentation/feed.js:4-19` 每卡 `presentCardContract`（actions 仅 eligible 可用）。

---

## 6. 差距汇总与建议（按优先级）

**P0（语义错位，会直接误导前端/用户）**
1. `feedToDeliveryState` 的 `give_brief→pending`、`skip→suppressed` 与 Today 9 态语义冲突（§4.3）。建议：feed 端只暴露 Today 语义对齐的子集（push / no_delivery / deferred_dnd / suppressed），`give_brief` 归 `push`（形态另设 `form:one`），`skip` 按原因分 `no_delivery`（判断不重要/执行未成）与 `suppressed`（屏蔽链）；并统一两套映射为一套、删除未接线分支。
2. `quarantined` 无落点：举报/质量问题只降形态（`decide.js:169-170`），没有质量隔离与"有问题不能丢"。建议补 `quarantined` 产生点与可查可对账（对应 `deliveryStates.js:50` 的 RECONCILE_STATES）。

**P1（能力缺口）**
3. 缺 relay 层（`plannedRelay`/`visibleMessages`/投递结果）——判断完没有"实际投没投出去"的账；建议按 L5b §5.7-5.8 最小落 plannedRelay + delivered/failed 两态，先不接真推送。
4. `importance` 只有"形态修饰"，没有 selected/pendingImportant 与反向清单；建议把 judge4 的 `important/not_important` 提升为选择维度：selected（give_now/give_brief）、pendingImportant（defer 但重要）、notImportant（defer/drop 且不重要），并保留两张 id 清单（不删证据）。
5. `deferralCount` 已有但判断链不消费；建议把 `feedback.js:307-308` 的计数接进 `judge4`/`sortFeed`：同一任务累计延后 N 次→强制提档（对应 Today "到某个次数就强制插队"，15 问 Q7 L2103），并补 `pendingSince`。
6. feed 无公平排期：`sortFeed` 会按窗口把"远"的一直压后（饿死风险），而 `aged_fairness` 只在 push 道（`proactiveScheduler.js:9-26`）。建议把 aged_fairness 的"overdue 优先"逻辑并入 feed 排序或选择步骤。
7. L1 准入/路由默认关闭（`candidatePipeline.js:8`），生产 feed 仍直接吃任务表；建议默认开启或至少让 feed 读侧显式标注"未经 L1 准入"（诚实口径）。

**P2（形态/观测）**
8. `confidence` 语义漂移：Today=模型自评 0~1（L5b L344），我们=规则证据 0/1（`router.js:2-3`）。建议改名 `confidenceBasis` 或注明"非概率"，避免后续误当概率用。
9. 无三维反馈计数/9 质量签/expected route（Today 用于训练判断），建议至少落 over_selected/under_selected 两个运营计数（对应 Today "同时监控推多/推少"）。
10. `unknown` 在 feed 不可达（`deliveryStates.js:309` 前置条件恒不成立）；建议对异常路径显式产出 unknown（fail-closed 对账）。

---

## 7. 诚实边界（未取证 / 不明 / 文档矛盾）

1. **Today 9 态是服务端字段**：实机抓包（E7）只有 batches/widgets，不含 actOutcome/importance/router；本文 Today 侧 9 态/重要度/选择策略全部来自 SPEC 原文（②），不是实机观测。08_L5 §14 自述 importance 算法、reasonCode 全清单、suppressed 与 noDelivery 的区别是 **D 级**（L604-607）。⇒ 涉及 Today 内部判定的结论置信度上限=中。
2. **文档内部口径不一致**：08_L5 §3.2 说"9 种结果里有 5 种是「不推」"（L233）；11_L5b §5.6 说"九种行动状态里有四种（no_delivery/deferred_dnd/suppressed/quarantined）是「主动不做」"（L424）。按 08_L5 表内标记是 4 个「不推」+1 个「延后」合计 5，其统计口径为【推测】。本文按 L5b 的 zod 枚举与归类表为准，08_L5 的数字只作旁证。
3. **重要度二分/三分**：L5b §5.4 的 `assessments[].verdict` 只有 important/not_important 两值（L372,L379）；15 问 Q2 写"重要度二分（可能三分）"（L1828）；`selected/pendingImportant` 是 summary 计数（L565）与决策任务字段（L545），不是第三档 verdict。⇒ "important/notImportant→selected/pendingImportant"的精确配对关系，原文只给箭头与计数器，**具体配对逻辑不明**；本文按"重要→可能 selected 也可能 pendingImportant，不重要→notImportantEventIds"理解，属【推测】（置信度 中）。
4. **Today 排序 algorithm**：实机只能看到 batches 按 pushedAt 倒序 + 批内 order 字段；order 与 `model_priority/aged_fairness` 的对应关系不可见（15 问 L2297 明说 aged_fairness 公式不可见）。本文"Today 排序=批次+order"是观测事实；"如何生成 order"未取证。
5. **Today "改写"**：9 态无改写态；15 问 Q8 L2166-2169 对 plannedRelay 与 visibleMessages 的差异只给"三个可能"，本文没有把它当作已证实的改写机制。
6. **我们侧范围**：本审计按任务书聚焦 `judge/decide.js`、`application/feed.js`、`readModels/feed.js`，并顺链只读到 `judge4.js/valueOrder.js/feedPolicy.js/riskGuards.js/scenes.js/deliveryStates.js/briefForm.js/router.js/admission.js/candidatePipeline.js/proactiveScheduler.js`；未审计前端渲染消费与其它端点（`/delivery` 等）如何消费这些状态。
7. **未运行测试/服务**：本轮未启动 dev server、未跑测试（只读）；仓库 HEAD `b506dbd` 的 `git status` 干净，行号即当前工作区。
