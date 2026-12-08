# orig-L5 —— 08_L5_接口层 推送判断管道 vs 我方 judge 实现 · 偏差清单

> 材料：`D:/wcheat/extract/交付包/_交付包/01_规格文档/08_L5_接口层.html`（全读，659 行）
> 对照：`C:/Users/Administrator/Desktop/Today-H5-Prototype/server/tomorrow/judge/decide.js`、`judge4.js`、`server/tomorrow/deliveryStates.js`
> 性质：只读审计，未改任何代码。全部引用逐字摘自原文/源码。

---

## ① 推送判断管道的完整机制（原文逐字还原）

来源：**08_L5_接口层.html §03.1「完整的推送判断管道（从 schema 逐字还原）」（L188–216）**；副标题同样概述（L61：`7 源 → 路由 → 重要度 → 选择 → 9 种行动`）。

**7 个数据源**（L191–193，逐字）：
```
connector · news · open · life_options · deep_work · explorer · legacy_outreach
pipelineVersion: "v5"   |   sourceSet: legacy / five_source
```

**每源跑一次任务 sourceRuns**（L195–196）：
```
taskId · traceId · iterations · toolCalls · candidatesFound · outcomeSummary
```

**候选事件 candidates**（L198–201）：
```
fact（事实陈述，≤32768 字符）
evidences[]（证据链，≤100 条，每条 statement+source+ref+url+occurredAt）
occurredAt · freshUntil（新鲜度截止）· createdInWindow
```

**路由 router**（L203–205）：
```
route: fast  /  route: queue  /  route: refuse
reasonCode（拒绝原因） + confidence（0–1 置信度）
```

**重要度分类 importance**（L207–208）：
```
classificationInputs → important / notImportant → selected / pendingImportant
```

**行动决策 act —— 9 种结果**（L210–212，逐字）：
```
push · noDelivery · deferredDnd · suppressed
pending · quarantined · canceled · notRun · unknown
```

**中继 relay**（L214–215）：
```
delivered / pending / quarantined / canceled / visibleMessages
```

### 9 态逐字列表与含义（§03.2，L220–231，逐字）

| 值（逐字） | 含义（逐字） | 推不推 |
|---|---|---|
| `push` | 推送 | 推 |
| `noDelivery` | 不投递 | 不推 |
| `deferredDnd` | 因勿扰模式延后 | 延后 |
| `suppressed` | 被抑制 | 不推 |
| `pending` | 待定 | 待定 |
| `quarantined` | 被隔离 | 不推 |
| `canceled` | 已取消 | 不推 |
| `notRun` | 未执行 | — |
| `unknown` | 未知 | — |

⚠ **原文自身矛盾（待核）**：§03.2 紧随表格的一句称「9 种结果里有 5 种是『不推』」（L233），但按上表「不推」仅 4 个（noDelivery、suppressed、quarantined、canceled）。原文计数与自家表格不符，非我方偏差。

### 两道拒绝关（§03.3，L237–241，逐字）
```
routingOccurrences[].outcome:
  ["refused_normalize", "refused_router", "router_no_result",
   "queue", "fast", "duplicate", "fast_inflight", "fast_suppressed", "failed"]
```
原文：「`refused_normalize` 和 `refused_router` 是两个不同阶段的拒绝。说明它在把信息送进管道之前，有两道关。」

### 9 种人工标注标签（§03.4，L245–249，逐字）
```
labels: ["irrelevant", "duplicate", "stale", "wrong_urgency_expression",
         "over_selected", "under_selected", "incoherent",
         "unsupported_fact", "poor_wording"]
rating: ["correct", "incorrect", "uncertain"]
expected.route: ["drop", "pool", "fast"] | { route: "merge", topicId }
```

---

## ② 判断的输入/输出契约（字段级）

来源：**08_L5_接口层.html §03.1（L188–216）**，逐字字段名。

**输入侧**：
| 层 | 字段 |
|---|---|
| 数据源 | `sourceId` ∈ 7 值（见①）；`pipelineVersion:"v5"`；`sourceSet: legacy|five_source` |
| 每源执行 | `sourceRuns[]`：`taskId`·`traceId`·`iterations`·`toolCalls`·`candidatesFound`·`outcomeSummary` |
| 候选事件 | `fact`(≤32768 字符)·`evidences[]`(≤100 条，每条 `statement`+`source`+`ref`+`url`+`occurredAt`)·`occurredAt`·`freshUntil`·`createdInWindow` |

**输出侧（管道各段产物）**：
| 段 | 字段 |
|---|---|
| router | `route: fast|queue|refuse`；`reasonCode`；`confidence: 0–1` |
| importance | `classificationInputs` → `important|notImportant` → `selected|pendingImportant` |
| act | 9 态（见①） |
| relay | `delivered|pending|quarantined|canceled|visibleMessages` |
| 路由轨迹 | `routingOccurrences[].outcome` 9 值（见①） |
| 人工标注 | `labels` 9 值 · `rating` 3 值 · `expected.route`（见①） |

---

## ③ router 的规则/优先级 —— 原文没有给出

如实结论：**原文只给了 router 的取值面（route 三值 + reasonCode + confidence 0–1），没有给出任何判定规则或优先级顺序。**

证据：
- §03.1（L203–205）只有 `route: fast/queue/refuse` + `reasonCode` + `confidence(0–1)`，无规则。
- §14「未确认与推测」自认 D 级（L605）：「router 的 reasonCode 全清单 —— 只知字段存在，未见枚举值」；同节（L603）「importance 分类器的算法 —— 知道有 classificationInputs，不知道判定逻辑」。
- 唯一可算"规则线索"的是 §03.3 的两道拒绝关（refused_normalize → refused_router，L241）与 outcome 九值，但各自的触发条件原文未写。

⚠ 词表不一致（原文内部）：标注侧期望路由是 `["drop","pool","fast"]`（§03.4，L249，用的是 **pool**），管道路由是 `fast/queue/refuse`（§03.1，L204，用的是 **queue**）。pool 与 queue 的对应关系原文未解释。

---

## ④ 与分类（importance）的关系

来源：**§03.1 流程图顺序（L203–215）** + **§03.5（L271–287）** + **§15 小结（L634–636）**。

1. **顺序**：candidates → **router（先路由）** → **importance（后分类）** → **act 九态** → relay。路由在分类之前。
2. **importance 内部两级**：`classificationInputs` 产生分类结果 `important/notImportant`，再产生选择结果 `selected/pendingImportant`（L208）。
3. **分类与 act 是解耦的两段**：importance 是"重不重要"的标签，act 九态是"要不要执行"的决策（§03.5 表，L282）。
4. **判断对象边界（§03.5，L274–287 逐字）**：它在判断 = 重不重要（importance）·新不新鲜（freshUntil）·重不重复（duplicate）·有没有依据（evidences）·要不要执行（act 九态）。它没有判断 = 「这个人现在状态如何」「今天能接住多少」「和这条信息什么关系」「会不会伤到人」「现在合不合适」。**「管道里没有 user_state，没有 user_capacity，没有关系深度，没有人格档案。」**（L286，逐字）
5. 分类器算法为 D 级未知（§14，L603）。

---

## 我方实现事实（对照材料）

**decide.js**（235 行全读）：
- 8 步优先级链（文件头注释 L3–12）：① 禁提 muted→不进 feed ② 执行未成功→skip ③ 显式反馈 dismiss/not_interested→skip ④ 显式信号：唤醒→keep（跳过⑤–⑦）、稍后→later、完成→一句话 ⑤ 四参数 judge4 ⑥ 偏好「简洁」keep→reform ⑦ 影子 keep→reform ⑧ 屏蔽链命中→skip（最后拦截、可撤回）。
- 红线（L12）：**零模型调用；GET 零写入；无评分/百分比/置信度字段**。
- 四态↔决策映射（L30）：`give_now→keep, give_brief→reform, later→defer, skip→drop`。
- 用户状态四参数 `capacity/context/relation/timing`，来源 `explicit/inferred/default`+`samples`（L47–72）；A5：仅 explicit 或 inferred 且样本≥10 才可筛，否则 defer 降为 reform（L75–79、L97–100）；REL_TOO_FAR 产品层 drop→defer 重映射（L96）。
- 输出字段：`decision/reason/executionStatus/disposition/taskState/deferredUntil/feedbackKinds/judgment{importance,order,engine,verdict,decision,form,code,group,woken,reasons,steps,params,tags}`；`deliveryAction: wait|withhold|present`（L187–217）。

**judge4.js**（109 行全读）：
- `VERDICTS = ['keep','reform','defer','drop']`（L11）；六步顺序 relation→timing→capacity→context→tight→later，码：REL_TOO_FAR/TIMING_NO/CAP_OVER(_IMPORTANT)/CTX_MISMATCH(_IMPORTANT)/CAP_TIGHT/TIMING_LATER/ALL_FIT（L45–96）。
- importance 仅 `important|not_important`（legacy）或 tristate 加 `unknown`（L39–43）。
- `FORMS=['full','one']`，reform→one（L99–102）。
- L104 注释原文：「**投递九态不在此层（见 deliveryStates）**」。

**deliveryStates.js**（310 行全读）：
- 九态（snake_case，L27–37）：`push/no_delivery/deferred_dnd/suppressed/pending/quarantined/canceled/not_run/unknown`；终态仅 canceled；对账态 unknown/quarantined（L49–50）。
- 概念依据注释（L3–4）引用的是 **B1 §5.1「A3 的九种结果」（B1:368–378）**，不是 L5 原文。
- 四态映射（L81–86）：`give_now→push(card)、give_brief→push_reform、later→deferred_dnd、skip→no_delivery`。
- feed 接线（L298–310）：`give_now→push、give_brief→pending、later→deferred_dnd、skip或suppressed→suppressed、无judgment→unknown`。
- 口径注释（L16–17）：「drop 不给→no_delivery；suppressed 专指屏蔽链/禁提压住，由 suppression 产生，与决策映射分离」。

---

## 偏差清单（9 态 vs 4 verdict）

### A. 状态集合与命名

| # | 项 | 原文（L5 §03.1/3.2） | 我方 | 判定 |
|---|---|---|---|---|
| A1 | 判断层状态数 | act **9 态** | judge4 **4 verdict**（keep/reform/defer/drop，judge4.js L11） | 结构差异：我方九态拆到了独立的下游层 deliveryStates |
| A2 | 命名风格 | camelCase：`noDelivery`/`deferredDnd`/`notRun` | snake_case：`no_delivery`/`deferred_dnd`/`not_run`（deliveryStates.js L27–37，依据 B1:368–378） | 命名来源不同（B1 而非 L5） |
| A3 | 「不推」粒度 | 4–5 种不推（noDelivery/suppressed/quarantined/canceled，原文自述 5 种与表格 4 种矛盾） | judge 层只有 drop=不给、defer=延后 两档；suppressed 由屏蔽链另产 | 我方 judge 层粒度粗 |
| A4 | 运维态 | pending/quarantined/canceled/notRun/unknown 是 act 一等结果 | judge4 无法输出这 5 态；它们只存在于 deliveryStates 转移表（L69–79），且 feed 接线实际只产 push/pending/deferred_dnd/suppressed/unknown 5 值 | 我方有九态机但判断层不产九态 |
| A5 | relay 层 | 5 值 delivered/pending/quarantined/canceled/visibleMessages（L215） | 无 relay 层 | 缺失 |

### B. 管道结构与字段

| # | 项 | 原文 | 我方 | 判定 |
|---|---|---|---|---|
| B1 | 输入对象 | 7 源 → sourceRuns → **candidates（fact+evidences 证据链+freshUntil）** | 输入是**任务 task**，无 candidates/evidences/freshUntil/occurredAt | 输入模型完全不同 |
| B2 | router 层 | fast/queue/refuse + reasonCode + **confidence 0–1** + routingOccurrences 9 值 | **无 router、无 reasonCode、无 confidence**；且红线明文禁止置信度字段（decide.js L12） | 缺失 + 红线反向约束 |
| B3 | importance | classificationInputs→important/notImportant→**selected/pendingImportant** | 仅 important/not_important（或 tristate+unknown），无 classificationInputs/selected/pendingImportant | 缺失两级选择语义 |
| B4 | 人工标注面 | 9 标签 + rating 三档 + expected.route（训练判断的数据面） | 无任何标注/评级/期望路由 schema；反馈面是 dismiss/not_interested/稍后/唤醒/完成+影子+举报 | 缺失 |
| B5 | 通知策略 | `notifyPolicy: ["always","if_action"]` 二元开关（§02.4，L161，原文称「最要紧」） | decide.js 无 notifyPolicy | 缺失 |

### C. 判断对象与优先级来源

| # | 项 | 原文 | 我方 | 判定 |
|---|---|---|---|---|
| C1 | 判断对象 | **只判断信息**：importance/freshUntil/duplicate/evidences/act；「没有 user_state、没有 user_capacity、没有关系深度、没有人格档案」（§03.5，L286 逐字） | judge4 核心正是**四参数用户状态** capacity/context/relation/timing（含推断+样本约束 A5） | **方向相反**：我方是主动扩展（价值排序设计 2026-11-30，decide.js L94 注释），不是原文还原 |
| C2 | 规则/优先级出处 | router/importance 规则原文**未给出**（§14 D 级：reasonCode 全清单、分类器算法、five_source 构成、suppressed vs noDelivery 区别均未知，L603–608） | 8 步显式优先级链（decide.js L3–12）+ judge4 六步顺序 | 我方优先级为自定，无原文依据可对照 |

### D. 我方内部不一致（供 lead 复核）

| # | 项 | 事实 |
|---|---|---|
| D1 | 同一四态两处映射不同 | mapDecisionToState：give_brief→`push_reform`、skip→`no_delivery`（deliveryStates.js L82–85）；feedToDeliveryState：give_brief→`pending`、skip/suppressed→`suppressed`（L306–308） |
| D2 | suppressed 语义 | 我方口径为「仅屏蔽链产生」（deliveryStates.js L16–17），但原文 suppressed 与 noDelivery 的区别自认 D 级未知（§14，L607）——我方区分是 B2/B1b 口径，非原文依据 |
| D3 | 九态依据 | 我方九态引用 B1:368–378（deliveryStates.js L3–4），与 L5 的 camelCase 拼写不一致，两份材料自身就有拼写差 |

---

## 证据出处索引

| 事实 | 出处 |
|---|---|
| 7 源/管道流程/9 态逐字 | `08_L5_接口层.html` §03.1 L190–216；§03.2 L220–233 |
| 两道拒绝关 outcome 9 值 | 同上 §03.3 L237–241 |
| 9 标签/rating/expected.route | 同上 §03.4 L245–249 |
| 判断对象边界（无人维度） | 同上 §03.5 L274–287；§13 [M1] L556–565；§15 L634–636 |
| notifyPolicy 二元 | 同上 §02.4 L159–164；§13 [M2] L567–575 |
| router 规则缺失/D 级未知 | 同上 §14 L601–610 |
| 8 步优先级链/红线 | `decide.js` L3–12 |
| 四态映射/用户状态/A5 | `decide.js` L30、L47–79、L96–100 |
| 4 verdict/六步/码表/FORMS | `judge4.js` L11、L25、L45–96、L99–105 |
| 九态机/转移表/四态→九态映射 | `deliveryStates.js` L1–22、L26–50、L68–86、L290–310 |

---

## 结论（一句话）

原文是一条「信息准入管道」（7 源→证据链→路由→重要度→9 态行动→中继），9 态是 act 的终态集合；我方把判断收窄为 4 verdict（keep/reform/defer/drop）、把九态放到独立下游状态机，缺失 router/confidence/classificationInputs/人工标注面/relay，且核心参数（用户四态）恰恰是原文明确"没有"的维度——我方实现是"以人为中心"的重设计，不是原文管道的还原。
