# Tomorrow 真实结构化链路（代码级）

> 2026-12-03 · HEAD `3395986` · **从代码提取的真实调用链**（不是概念图）
> 每条链路：入口 → 函数调用序列（文件:行号）→ 数据读写

---

## 链路 A：对话（最关键）

```
POST /api/chat
  app/api/chat/route.js:77
    → beginChat()                    server/tomorrow/application/chat.js:7
    → runChat()                      server/tomorrow/application/chat.js:10
    → prepareOwnerReply()            server/tomorrow/application/chat.js:38
    → prepareReply()                 server/tomorrow/chat/reply.js:156
        ├─ judgmentGuidance()        reply.js:163
        │    ├─ screenVoice()        reply.js:77   ← application/voiceDetect.js（四声音·规则）
        │    ├─ trackTaskGaps()      reply.js:84   ← application/gapDetect.js（任务字段跟踪）
        │    ├─ screenGaps()         reply.js:141  ← application/gapDetect.js（六缺件·今天接）
        │    ├─ buildGapAsks()       reply.js:143  ← application/askUser.js（结构化选项卡·今天接）
        │    └─ buildCausalChain()   reply.js:123  ← application/causalChain.js（因果链）
        └─ fitChatContext()          reply.js:167  ← memory/chatContext.js（记忆注入）
    → generateReply()                reply.js:180
        ├─ complete() / visibleAnswer() reply.js:210 ← lib/llm.js → DeepSeek API
        └─ runTools()                reply.js:232  ← lib/tools.js（天气/资讯/建任务/文档/可视化/技能）
        → SSE: turn.started → (clarify.asks) → (tool.started→tool.result) → message.delta → turn.completed
    → storeCompletedTurnMemory()     server/tomorrow/chat/admission.js:46
        └─ admitChatMemory()         admission.js:48
            ├─ extractFacts()        admission.js:21/54 ← memoryExtract.js（记忆抽取）
            ├─ addPending()          admission.js:32/57 ← extractStore.js（候选入队）
            └─ extractRelations()    admission.js:36/53 ← extractStore.js（关系抽取·今天接）
```

**数据读写**：
- 读：memory（注入）、scene、history
- 写：extract-pending.json（记忆候选）、relations.json（关系）

---

## 链路 B：明天页卡片（feed）

```
GET /api/tomorrow/feed
  app/api/tomorrow/feed/route.js:11
    → readTodayFeed()                server/tomorrow/application/feed.js:128
    → readFeedBaseline()             application/feed.js:82/129
        ├─ readFeedInputs()          application/feed.js:83 → readModels/feed.js:15
        │    ├─ createSuppressionStore().list   （屏蔽规则）
        │    ├─ createSceneStore().get          （场景）
        │    ├─ storeForOwner(actor).tasks.list （任务）
        │    └─ defaultFeedbackStore().fresh    （反馈快照）
        ├─ reviewNotificationBrake() application/feed.js:91 → brakePolicy.js（刹车协商）
        ├─ readJudgedFeed()          application/feed.js:98 → readModels/feed.js:37
        │    └─ judge4()             （四态判断：give_now/give_brief/later/skip）
        └─ prepareDelivery()         application/feed.js:99
             ├─ rewriteRecipe()      application/feed.js:57 → recipeRewrite.js
             └─ applyScene()         application/feed.js:67 → contracts/scenes.js（通勤→短/休息→压后）
```

**数据读写**：
- 读：suppression-rules.json、scene-state.json、app.sqlite（任务）、feedback
- 写：无（GET；处置走 POST）

---

## 链路 C：主动开口（心跳）

```
POST /api/tomorrow/proactive/tick
  app/api/tomorrow/proactive/tick/route.js:14
    → evaluateProactive()            server/tomorrow/proactiveSpeak.js（纯判断）
        ├─ readTasks/readActorFacts/readActiveRules/readQuotaUsed
        ├─ dueCandidates / memoryCandidates / stuckCandidates
        └─ checkSuppression（屏蔽规则）
    → enqueueProactive()             server/tomorrow/proactiveQueue.js（入队·幂等·24h TTL）

GET /api/tomorrow/proactive/inbox
  app/api/tomorrow/proactive/inbox/route.js:5
    → listProactive()                proactiveQueue.js（读队列·可标记已读）
```

**触发方式**（实际）：打开明天页时由前端调 tick（`tomorrow.html` renderToday 开头），**不是后台每 60 秒**。
**后台定时**：`routines-tick.ps1` 每 60 秒跑的是**例程 tick**（`/api/tomorrow/routines/tick`），不是主动开口。

---

## 链路 D：记忆（写入 + 确认）

```
POST /api/tomorrow/extract（手动抽取，前端不调）
  app/api/tomorrow/extract/route.js
    → extractFacts()                 server/tomorrow/application/extract.js → readModels/extract.js
    → addPending()                   extractStore.js（候选入队）
    → extractRelations()             extractStore.js（关系抽取）

POST /api/tomorrow/memory（用户点"确认，进记忆"）
  app/api/tomorrow/memory/route.js
    → ownerWriteSession → memoryRequest → normalize → 写入记忆库

GET /api/tomorrow/memory（记忆页列表）
  → readForOwner → 按 type（fact/taboo）过滤
```

---

## 链路 E：任务

```
对话建任务：lib/tools.js task_create → ctx.createTask（chat/route.js 注入）
  → storeForOwner(actor).tasks.create（owner 域 sqlite，id/name 必填）

GET /api/tomorrow/tasks
  → listTasks()                      server/tomorrow/application/tasks.js
  → storeForOwner(actor).tasks.list({limit})
  → projectTask()                    taskProjection.js（投影给前端）

处置：POST /api/tomorrow/tasks/[id]
  → changeTaskDisposition()          application/tasks.js
  → applyDisposition()               taskDisposition.js（complete/defer/restore）
```

---

## 链路 F：系统动力学（事件 → 回路）

```
写操作（memory confirm / feedback / proactive tick）
  → emit(event)                      app/api/*/route.js → server/tomorrow/dynamics/publish.js
  → bus.publish()                    dynamics/bus.js（订阅者隔离派发）
  → 回路 handler                     dynamics/register.js（R1 信任 / R2 学习 / B1 刹车）
  → bump(actor, signal)              dynamics-state.json（信号累积）

GET /api/tomorrow/dynamics
  → readDynamics()                   dynamics/register.js
  → listLoops() + stats()            dynamics/loops.js / bus.js
```

---

## 链路 G：例程（定时任务）

```
POST /api/tomorrow/routines/tick（routines-tick.ps1 每 60 秒调）
  app/api/tomorrow/routines/tick/route.js
    → service.js（L4）：扫描 due 例程 → claim（防双触发）→ 执行
    → 动作：建 task（taskType=plan）或写提醒消息
    → 更新 lastRunAt / nextRunAt
```

**实际状态**：机制完整（单测 11/11、tick 200），**暂无例程实例**（routines.json 不存在）。

---

## 真实链路 vs 概念图的差异（审视后修正）

| 概念图/文档曾说 | 实际 | 状态 |
|---|---|---|
| 关系抽取"对话自动落边" | 今天之前只在手动 POST /extract；**今天接进 admission.js** | ✅ 已修（实测对话→关系库+1） |
| 心跳"后台每 60 秒" | 打开明天页时触发；后台 60s 跑的是例程 tick | ✅ 已改口径 |
| 空白预判"在跑" | 夜间链路跑过 1 次，**0 产物**（built=[]） | ✅ 已标注 |
| B1"连续不理自动降频" | 只记录信号，**降频逻辑未实现** | ✅ 已标注 |
| 例程"✅" | 机制在，**0 实例** | ✅ 已标 🟡 |
