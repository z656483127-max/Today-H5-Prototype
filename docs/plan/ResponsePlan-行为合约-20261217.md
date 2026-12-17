# ResponsePlan 行为合约（任务卡 20261217-01 · Phase 0 + Phase 1 最小门控）

> 状态：**已实现于本分支**（代码 + 测试），未部署。生产数据未改动。
> 代码：`server/tomorrow/responsePlan.js`（shared-contract，纯函数）
> 黄金用例：`server/tomorrow/response-plan.test.mjs`（已登记 p5）

## 1. 目的

每轮先决定「该不该问、该不该记、该不该推、该不该生成」，再由程序按字段机械执行。
规则层（`routeIntent` / `composerRoute` / `gapDetect` / `materialIntentOf`）只产出**信号**，
由 chat 主控在 `prepareReply` 里调用一次 `planResponse()` 归并为决策；不新增服务、端口、黑板，不多调 agent。

默认值：**不问、不记、不推、不生成**；只有命中明确证据才放开。

## 2. 字段

| 字段 | 取值 | 含义 |
|---|---|---|
| `version` | `1` | 合约版本 |
| `mode` | `chat` / `answer` / `memory` / `action` / `deliver` | 本轮回应类型 |
| `needs_action` | bool | 是否进入行动链（确定性动作或派活） |
| `needs_clarification` | bool | 是否必须先问 |
| `blocking_question` | string \| null | **最多 1 个**；有它 ⇔ `needs_clarification=true` |
| `context_needed` | ⊆ `weather/schedule/tasks/memory/attachment/date` | 本轮需要的上下文 |
| `memory_action` | `skip` / `candidate` / `profile` | 本轮记忆上限（逐条仍过 autoCommit 资格校验） |
| `suggestion_action` | `skip` / `consider` | 是否允许结尾附建议 |
| `artifact_allowed` | bool | 只有 `mode=deliver` 才可能为 true |
| `confidence` | `high` / `medium` / `low` | |
| `reason` | string | 机器可读原因码 |

`validateResponsePlan(plan)` 返回违规列表（空 = 合法），测试对每条黄金用例都跑一遍。

## 3. 决策顺序（`planResponse`）

1. **确定性动作**（task / event / routine / routine_update / 过去时间 / 问日期 / 禁忌）→ `action`，原样交给
   workTime / workActions / scheduleEvents / workDelivery，plan 不改其解析与执行。
2. **交付**：document 路由、显式「动词 + 交付物」、修订、接受上一轮的产出提议、或非问句的材料意图 → `deliver`，`artifact_allowed=true`。
3. **重复附件**（内容指纹相同、且没有新问题）→ `answer`，`flags.repeatAttachment`，记忆 skip。
4. **记忆陈述**（偏好 / 愿望）→ `memory`；单纯「我想换 / 买…」→ `chat`（`wish_not_task`），不是派活。
5. **派活缺件**：gapDetect 触发且原句不是自言自语 / 求建议 / 反思 → `action`，只问第一个阻塞槽（标准 → 执行人）；
   多个同类任务需选择时，那句选择题就是唯一的阻塞问题。
6. 问候 / 一次性口令 / 对上一句提问的短回答 → `chat`。
7. **看不懂的裸词**（≤6 个汉字、无动作字、无附件）→ `chat` + `needs_clarification`，问「你说的「X」是指什么？」，`confidence=low`，记忆 skip。
8. 其余：问句 → `answer`，否则 `chat`。

## 4. 代码层门控（不是只改 prompt）

| 门 | 位置 | 约束 |
|---|---|---|
| 提问门 | `chat/reply.js judgmentGuidance` | 只有 `action + needs_clarification` 才注入【任务缺件】/【当前任务范围】；问题列表只含 `blocking_question`（≤1） |
| 生成门 | `chat/reply.js withoutArtifactTools` / materialHint | `artifact_allowed=false` 时摘掉 `generate_document / generate_visual_page / artifact_generate`，不注入材料/交付引导 |
| 记忆门（轮级） | `chat/admission.js storeCompletedTurnMemory` | `memoryActionOf(text)`：skip → 不抽取不写；candidate → 强制 requireReview |
| 记忆门（条级） | `memory/autoCommit.js splitForCommit` | `isOneOffDirective`（做成pdf吧 / 自己看 / 默认都 …）既不直写也不进待确认 |
| 建议门 | `application/suggestions.js suggestionValueGate` | 项目/对话「下一步清单」模板、无缺口材料、非目标类记忆一律 skip；原因在 `dropped.byValue` |
| 派活识别 | `application/gapDetect.js isTaskRequest` | 「我想换 / 买 / 入手…」不算派活 |
| 重复附件 | `application/chatFiles.js` | 上传时记 sha256 `digest`；同会话近期同内容 → `repeated: true` |

### 4.1 同类问题审计后的补强（PR #47 复查）

| 编号 | 补强 |
|---|---|
| F1 | 未知词只认 ≤4 字裸名词（不含人称/疑问词/状态尾/祝福语）；不再因未知词强制不记；引导改为「认识就正常接，不认识才问」 |
| F2 | 材料分析要求只在**本轮**真带了材料、且不是原样重发时注入（`chatFilesContext` 加性键 `currentCount` / `earlierDocsCount`，`hasCurrentAttachment`）；ResponsePlan 的附件判断同样只看本轮 |
| F3 | 「周报做好了 / 我刚写完一份报告」等完成陈述不进交付 |
| F4 | 灵感 memory-next 不再把愿望（想换车、打算创业）套成「下一步清单」 |
| F5 | 自我宣告（我要换工作了 / 我们要装修了）不算派活；有委托壳（帮/你/替）照旧 |
| F6 | ask_user 只在 action/deliver 轮提供，且 schema 与执行时都限 1 题 |
| F11 | 人设提示「最多三个」改为「只问最关键的一个」 |
| F16 | plan 缺失降级时也最多 1 问；旧三问提示删除 |

### 4.2 审计第二批（独立 PR，叠在 PR #47 之上）

| 编号 | 补强 |
|---|---|
| F7 | 灵感对库存模板加价值门：会前清单只给会议类日程（评审/面试/汇报…）；时间线/拆步骤只给需要准备的事（报告/方案/考试/搬家…），一次性琐事（买牛奶、倒垃圾）不套；可视化页至少 2 项安排 |
| F9 | 宾语前置的交付请求（「今天的日报帮我写一下」「会议纪要整理一下」）进交付；明说不要（「周报不用写」「别写了」）整条不进交付 |
| F10 | 「重复附件」须同时满足：同一文件（有摘要比摘要，都没摘要才比名称+大小+格式）、30 分钟内、上一次那条后面真有助手回复；上次失败/没回的重发按重试正常处理 |

### 4.3 审计第三批

| 编号 | 补强 |
|---|---|
| F8 | 「真产出动词 + 攻略/行程安排/行程表/旅行计划…」走文档，不再建日程/任务；「帮我排一下/规划一下明天的行程」（整理已有安排）、「提醒我…行程」、「明天去杭州旅游」、「帮我订明天的机票」照旧 |
| F12 | 省主语的愿望（「明年想换个房子」「最近想减肥」）进待确认；「发我/传我/寄我」算请求壳；长期偏好（「以后都用PDF」「以后回复简短点」）按用户决定进待确认（candidate），不直写也不丢；带提醒/钟点/周期的不算 |
| F13 | 事实层补挡单条一次性口令：用Word吧 / 用PPT / 改成英文 / 再来一版 / 详细一点 / 用中文 / 就用这个 / 不要了 |
| F14 | 被记忆门判为问候/应答、一次性口令、明说别记的轮次，不拿这句去判「旧事实是否过时」、不抽关系（防御性收紧；「不用了 → 误标过时」未用真模型复现）；与本句无关的维护照旧 |
| F15 | 交付轮给模型一句引导：有确实不认识、猜错会做错的词，先只问这一个词；代码层不拦 |

## 5. 必须保留（回归由既有测试守住）

秒级提醒 now+10s、不虚构 1 分钟区间、非零秒显示、workDelivery 5 秒默认、R8.8c；
不重写 workTime / workActions / scheduleEvents / workDelivery。

## 6. 未做 / 待决定

- 灵感接口在真实数据不足时仍用起步句补足 3 条（前端把空列表当「没连上」）；是否改为真正返回空需前端配合，待用户决定。
- persona prompt 中「实时天气你暂时够不着」一句未改；普通聊天尊重前端 noTools，天气只有本轮有工具时才查，否则不提不编。
- 已存在的垃圾记忆未清理（需用户确认、先备份）。
- 提醒回执文案自然度未改。
- Phase 2（模型参与 plan 判定、跨轮置信度）未做。
