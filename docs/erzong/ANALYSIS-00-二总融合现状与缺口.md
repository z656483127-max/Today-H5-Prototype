# ANALYSIS-00 · 二总融合：现状与缺口（Phase 0，只读）

> 2026-12-19｜CC｜基线 master `16dfe40a`（= `02b0f7ea` + #89 文档）｜只读分析，未改代码。
> 读过：`docs/erzong/README_CC_二总融合任务.md`、`00_主链归属…`、`01_核心提示词融合…`、`02_v7 审计`（结论/机制表/勘误）、`03_v9 增量待核`（结论/矛盾/待核）、`04_prompt_outline`（前 512 行目录）、`05_TAIL`（头尾）、`06_Agent对比复审`（目录与证据分层）；`docs/product/*`；对照代码：`chat/reply.js`、`responsePlan.js`、`intentRouter.js`、`chat/admission.js`、`chat/context.js`、`application/chat.js`、`runtime/{registry,catalog}.js`、`judge/roleModel.js`、`application/workDelivery.js`、`pushGuardian.js`、`kernel/scheduler.js`。
> 证据标签：**[代码]** 读到 master 行号 · **[运行]** 本地真实模型评测/验收（`docs/plan/intent-alignment-eval`、`docs/plan/acceptance`）· **[未验]** 未验证 · **[设计]** 只在文档。

## 1. 二总形态要素 × master 现状

| 要素（00 §1.3 六件套） | master 现状 | 级 |
|---|---|---|
| ① 单主控（chat 唯一拍板） | **没有**。一轮里有 4 个独立判断者：`intentRouter.routeIntent`（规则路由，可直接走确定性动作，不经模型）、`responsePlan.planResponse`（`reply.js:1184`，记忆门/澄清/产出许可）、模型工具循环（自行选工具）、`admission.storeCompletedTurnMemory`（回复后再算一次记忆门）；外加 80+ 处事后说法守卫（`reply.js` 收尾 `closeWith`） | [代码] |
| ② 核心提示词 | 只有 Tomorrow 自己的 persona（`lib/prompts.js` `PERSONA`/`AUTO_COMMIT_RULE`）；无二总 core | [代码] |
| ③ 每轮工作集 + 共享板 | **半有**：`chat/context.js` 每轮拼「任务清单(≤8)/日程提醒(7 天≤12 + 过去 12h≤3)/情景原话/记忆注入/回执状态注」；但**无固定槽位 schema、无版本、无快照**，块按预算可让位；无共享板 | [代码] |
| ④ 即时可撤销记忆 | **已有（#79 口径 A）**：普通自述 `stated` 直写+回执；敏感/推断/愿望 pending；可删/可纠（#88 修更正轮）；k=3 验收 E03/E06/E07 通过 | [运行] |
| ⑤ 一条真 live 事件闭环 | **部分**：`task_due/reminder/routine → workDelivery → 站内通知/撤销` 是真的（DSH-0219 V2/V3 公网验过）；但**事件不经过主控**（不产生 Decision/WHY，不会「说一句」），系统推送判断层 `PUSH_JUDGE_DRYRUN=1` 只记录；主动开口 `roleModel.js:20` stage=observing | [代码]/[运行] |
| ⑥ 硬门/真值/审批/责任 | 鉴权/owner 隔离/typed facts 真；**审批不可达**：`registry.js:105` 只对 `risk='external'` 要确认，目录里没有 external 能力（#84 只补标注）；verifier `mode:'log'`（`roleModel.js:37`） | [代码] |
| Decision + WHY | 无统一 Decision 对象；`judgmentLog.captureChatJudgmentEvent` 只记事件枚举/ID（不含 WHY） | [代码] |
| 回执 | **有且已进下一轮**：receipts 落 assistant 消息 + `receiptStatusNote` 注入（#53）；规则动作回执=落库；T5 发前对账（#87） | [代码]/[运行] |
| 单轮可回放 | **没有**：prompt 不落快照（交接 §3.5）；只能凭 run-ledger + receipts 部分还原 | [代码] |
| 反馈 → 学习 | 今日卡「不想看」→14 天选题回避、任务 feed 降档是真的；时机反馈/策略层仍影子 | [代码] |

## 2. 旧审计（`81f6d341`）里已被 #79–#88 修掉的（不再当缺口）

| 旧审计缺口 | 现状 |
|---|---|
| 普通陈述全 pending / 0 新 fact（00 C3、H4） | **已修** #79：口径 A；敏感/推断才 pending |
| prompt 说「已记下」↔ G7 不纠错 ↔ requireReview 相反（C3） | **大部分已修**：#79 统一直写口径；#88 更正轮；剩余：`reply.js:1820` 直写开着时「说记住了却没写」守卫仍关（只剩敏感/愿望类风险） |
| autoDispatch 绕 runtime（C7） | **已修** #84（runtime 开时走 `invokeTool`） |
| 5 写能力误标 read（C7） | **已修** #84（标注）；**confirm 仍不可达**（见 §3 C7） |
| 别记被建日程、陈述当指令、愿望建日程、记一下建任务、空内容生成文件 | **已修** #81/#83 |
| 对话里改/删提醒做不到、只能另建 | **已修** #85 |
| 0:00 提醒、过去时间、两提醒合一、空标题提醒 | **已修** #87 T3 |
| 说「会提醒」而系统里没有 / 没要求就建 | **已修** #87 T5（发前对账 + 写工具越界闸） |
| 四个 bug（一次性例程/重复日程截断/PDF 澄清/引导竞态） | **已修** #80 |

意图对齐 v1.1 k=3：0.939 → **0.994、52/52、红线 0**；对话验收 18/18、存储断言 78/78 [运行，合成集，待 Lead 抽查、待 v2 真实素材]。

## 3. 10 个真冲突在 master 的现状

| # | 冲突 | 仍存在？证据 | 影响 | 建议裁决 |
|---|---|---|---|---|
| C1 | 决策主权 | **存在**。`intentRouter.routeIntent`→`reply.js` 确定性动作分支（`reply.workAction`，绕过模型）；`responsePlanFor`（`reply.js:1021/1184`）；模型工具循环；`admission.js` 回复后再判 `memoryActionOf`；我在 T5 又加了 `writeRequested` 闸（`reply.js` `runTools` 前）——**规则层越来越多** | 二总 core 进 chat 后与规则「双拍板」，效果无法归因 | 同意 00 C1：规则收为**前置 PolicyGate + 后置 Validator**，`ResponsePlan` 升级为**唯一 Decision**（含 WHY），路由/记忆门/工具闸只读它（= 我提的 S2） |
| C2 | 真值/记忆 | **基本已对齐**：typed facts 是真值，WorkingSet 不存在→不会成第二真值；**风险**：记忆「写入」与「判过时」是两个异步作业（`admission.js` legacy job vs `maintainMemory`），曾导致删旧不写新（#88 修触发点，结构仍在） | 更正/并发/恢复时不一致 | 写入+过时判定合并为一个事务（S3）；WorkingSet 只做投影并回指 factId |
| C3 | 写入语义 | **已修主体**（#79/#88）；残留：`preAdmitAuto` 等待回执（`application/chat.js:436`，`autoCommitWaitMs` 默认 6s，`admission.js:524`）拖长轮次；`reply.js:1820` 守卫在直写模式关闭 | 时延；敏感类仍可能说「记住了」 | 回执改为异步追加（不阻塞回复）；守卫改为「本轮写入结果」对账而非开关 |
| C4 | 旧平台声明 | **未发生**（尚无二总 prompt）；但 `05_TAIL`/outline 里「八条」「节点存档」「心跳」等需清洗 | core 引入时会冲突 | 走 01 的 A/B/C/D；**须 raw prompt 才能逐段判** |
| C5 | 角色/成本 | **不存在**（只有 chat 用 persona）；`roleModel` 已分 chat/memory_steward/task_agent/verifier/judge/proactive，背景角色不带 persona | — | 同意：完整 core 只给 chat/event main |
| C6 | 多用户/隐私 | owner 隔离真（T2 测试再锁一次）；**风险点**：core 若含二总旧个人数据/示例进共享前缀 | 跨用户泄漏 | core 零用户数据为硬门；进 core 前做 PII 清洗+人工确认 |
| C7 | 审批/幂等 | **存在**：confirm 不可达（`registry.js:105`）；目前**没有对外副作用能力**，所以没有实际越权，但一旦加发消息/邮件即裸奔 | 上 external 能力前必须补 | 「无 external 能力上线前补审批」写入门禁；二总 2 审批只借「小而真」 |
| C8 | 调度 | **存在**：`kernel/scheduler.js` + `loopScheduler` + 各 tick（routines/workDelivery/pushGuardian/nightly）；`pushGuardian` 判断层 dry-run；无 durable outbox | 事件→main 时会出现多源触发 | event→main 只接 **workDelivery 一条**，不新建第 3 调度 |
| C9 | 成本/上下文 | **未测**：当前每轮 prompt token/cache hit 有 `prompt.cache` 事件但无基线报告；29 万 token core 未实测 | 预算 | P1 前先出现状基线（我可从 run-ledger/usage 读） |
| C10 | 责任/评测 | 有意图对齐 + 验收 harness（k=3、复核、存储断言）[运行]；**无**prompt 版本/hash、决策快照、盲评 | 融合后无法 A/B | 盲评集、prompt_version/hash、决策快照是 P2 前置 |

## 4. 与当前 CC 队列的冲突（会碰的文件）

| 我的在途/计划 | 会碰 | 与二总融合的关系 |
|---|---|---|
| T1/T2/T3/T5（已合） | `intentRouter.js`、`reply.js`（`writeRequested`、`futureReminderClaim`、`deterministicTaskEligible`）、`admission.js`（`partitionTurnFacts`、`correctionContext`）、`cardTaskSync.js`、`workTime.js` | 都属于「规则层」——**C1 收口时会被吸收为 Policy/Validator**；不改语义，只改归属 |
| S1 回执由系统生成 | `reply.js` 收尾 `closeWith`、`lib/tools.js` 结果文案 | **与二总「做了有回」一致**，且是 Decision→Action→Receipt 的 Receipt 段；建议并入切片 |
| S2 ResponsePlan 唯一决策 | `responsePlan.js`、`reply.js` prepareReply、`admission.js` | **就是 C1 的落地**；与二总 Decision(SAY/PASS/…+WHY) 合并设计，避免做两遍 |
| S3 记忆单事务 | `admission.js`、`memory.js` | 与 C2 一致；与融合正交 |
| T6/T7（反馈/主动最小版） | `pushGuardian.js`、`workDelivery.js`、`proactive*` | **T7 与 event→main 切片重叠**：建议 T7 直接按二总形态做，不再单独做一版 |

需要和 Lead 对齐：S2/T7 改为按融合设计做（避免先做一版规则式再推翻）。

## 5. 第一个最小垂直切片（建议）

**切片 E1：`task_due/reminder 到点 → PolicyGate → chat 主控（event mode）→ Decision(SAY/PASS + WHY) → 站内通知/回执 → 工作集`**，只走现有 `workDelivery` 一条源。

- **范围**：① 定义 `Decision` schema（`kind: SAY|PASS|DEFER, why, text?, refs[]`）与 `PolicyGate`（静默时段/频控/偏好/已完成/已删 → 直接 PASS，代码判，fail-closed）；② workDelivery 到点时，过门的事件交 chat 在 event mode 产 Decision（1 轮、无工具、短上下文）；③ SAY → 站内通知正文用主控的话（现为模板），PASS → 只记录；④ Decision+WHY+输入快照落库（回放雏形）；⑤ 下一轮对话工作集里带「刚提醒过 X / 选择没说 X 及原因」。
- **不做**：不引入二总 prompt（用现 persona，隔离变量）；不改 T1/T2/T3/T5；不新建调度/outbox；不做系统推送判断层（仍 dry-run）；不做 ACT（不建/改任何东西）。
- **验收**：10 条脚本（到点该说/静默时段不说/已完成不说/已删不说/同事 24h 不重复/偏好关不说/WHY 可读/回放可重建/工作集下一轮可见/模型失败 fail-closed 回退模板通知）；P5 绿；kill switch（开关关 = 现状模板通知逐字不变）；成本：每次 event 调用 token/时延记录。
- **估时**：4–6 人日（含测试与本地验收）；之后才进 core prompt。
- 备选切片 P：`prompt_core_map` 只读审计——**依赖 raw prompt 私有通道**，且要你/负责人逐段确认，宜与 E1 并行由你侧准备。

## 6. 要你拍板的 3 件事

1. **raw prompt 通道**：`prompt_core_map`/`core_v1` 需要原文。选私有 repo / 受控上传 / 你本地脱敏后给分段文件？在此之前我只能基于 04/05 做结构计划，不会把任何原文写进本公开仓库。
2. **先做哪个**：推荐 **E1（task_due→main）先**、prompt map 由你侧并行准备；并同意**我把 S2（ResponsePlan 唯一决策）与二总 Decision schema 合并设计**、T7 不再单独做规则版。
3. **规则层归属**：同意 T1/T2/T3/T5 的语义**保持不变**，但在 C1 收口时把它们从 `reply.js` 内联逻辑迁成 PolicyGate/Validator（行为由现有测试与 k=3 评测锁住，不改结果）？这会动 `reply.js`/`intentRouter.js`/`admission.js`，需你点头。

## 7. 未验证 / 风险

- 二总效果、29 万 token 成本/时延均未实测；v8/v9 无源码（03）——本分析不据此判断效果。
- 本仓库测评是合成集 + 本地；公网复验等 DSH 卡 03。
- 我只读了 04 的前 512 行目录与 05 的头尾；没有原文就不做 A/B/C/D 归类。
