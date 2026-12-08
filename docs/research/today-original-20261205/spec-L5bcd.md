# Today AI 交付包 · L5b / L5c / L5d 提取报告（数据模型 × API 契约 × Schema 绑定）

> **范围**：逐字读完三份 HTML（`11_L5b_API契约与数据模型.html` 81,227 B、`12_L5c_API契约全量清单.html` 29,748 B、`13_L5d_Schema绑定尝试.html` 14,785 B），并回查随包原始数据 `02_核心数据/zod_full.json`、`api_full.tsv`、`api_schema_bind.tsv` 复核关键数字。
> **出处写法**：（11 §5.1）＝《11_L5b》第 5.1 节；（12 §2.7）＝《12_L5c》第 2.7 节；（13 §1.4）＝《13_L5d》第 1.4 节。补充引用的《00_交付说明与技术交底》记作（00 §3.x）。
> **证据等级**：11/12 为 A（代码产物/静态提取）；13 为 A（代码提取）＋B（推断）。

---

## 摘要（400 字）

三册合读：11 册把 OpenAPI→zod 全量解析为 2,657 对象 / 22,012 字段行（含嵌套，复算 22,011）/ 1,736 枚举 / 305 变量，并逐字段展开判断管道（event 23、router 3、重要度 2、行动 9 态、feedback 双阶段三维、决策任务 24）与今日页、推荐、记忆、健康、连接器、套餐等模型；12 册列出 141 条 method+path（129 唯一路径；api.todayai.cn、全局 bearer、客户端不做 schema 校验）；13 册证明接口↔schema 无法高置信绑定（68/141 强匹配、48%；高置信仅 1、0.7%），因 zod 运行时被剥离、api-client 无 parse、抓包被代理封锁，作者定论"域对域有把握，点到点没有"，只能按域手工配对。可抄：字段定义、路径+method+security、状态机/枚举、包络/分页/幂等、判断管道数据结构；不可抄：5 项服务端算法、请求/响应体、prompt、router 阈值、anchor 定义、错误码全量、符号语义名。另：12 册正文只印 131 行（11 条仅在 api_full.tsv）；11 册 §2 统计表合计数与原始 JSON 不符。

---

## 0. 一句话总结（结论先行）

| 问题 | 结论 | 依据 |
|---|---|---|
| 数据模型拿到多少 | **schema 层 100%**：2,657 对象 / 22,012 字段行（含嵌套）/ 1,736 枚举 / 305 变量；但对象**全部匿名**，语义名不存在 | 11 标题、§1.1、§2、§15、§16 |
| API 契约有多少 | **141 条**（129 唯一路径）；但 12 册正文表格只列 131 行（含 1 重复行），**11 条只在 api_full.tsv** | 12 首页卡片、§2、§5；本次对账见 §2.4 |
| 接口 ↔ schema 能否绑定 | **不能**（接口级）。域级可归、点对点不可证；强匹配 68/141（48%），高置信 1/141（0.7%） | 13 首页 box、§1.2、§1.4、§3 |
| 能抄什么 | 字段定义、141 条路径+method+security、状态机/枚举、包络/分页/幂等约定、判断管道"数据结构" | 11 §3/§13/§14/§5；12 §1–2；00 §3.1–3.2 |
| 不能抄什么 | 5 项服务端算法、请求/响应体、prompt 正文、router 阈值、anchor 定义、错误码全量、导出符号语义名 | 11 §16；12 §5；13 §3；00 §0.2/§3.3 |

---

## 1. 数据模型（逐模型列字段）

### 1.0 口径、总账与匿名事实

**总账（11 §2 首页六张卡 + §15）**

| 指标 | 值 | 备注 |
|---|---|---|
| 对象总数 | 2,657 | 顶层 `b.object({...})` 个数 |
| 命名对象 | 258 | 有符号绑定（`I=object{...}` 之类） |
| 变量定义 | 305 | 压缩后的单字母符号（d–z、A–Z） |
| 枚举总数 | 1,736 | 原册误报 579，修正记录见 §1.12 |
| 字段行数 | 22,012 | 含嵌套展开；`zod_fields.csv` 22,012 行 |
| 响应包络 | 350 | 269 标准 + 81 带 info |

**匿名事实（11 §1.1，原文）**：

> 这份文件**没有 `export const XxxSchema = z.object({...})`**。所有 schema 都是内联表达式，名字被压缩器抹掉了。文件末尾只有 30 余个符号映射（`a.s(["z",0,v,"j",0,Y,…])`）。
>
> **所以"对象叫什么名字"这件事，材料里根本不存在。**

⇒ **字段可抄，"名字"不可抄**；册中出现的名称都是按字段特征做的语义标注（推断）。

**源文件**：`packages_api-client_src_generated_zod_gen_ts_0eqa0pq272kiz._.js`，370,514 B，Turbopack 压缩产物，从 OpenAPI 生成（11 §1.1）。生成时间 2026-11-26 01:03:21 CST；证据等级 A。

**变量表（305 个中的 6 个样例，11 §1.3）**

| 符号 | 内容 | 用途推断 |
|---|---|---|
| `I` | `object{connectorId: enum[gmail/google_calendar/google_drive/google_contacts], status: enum[active/reauthorization_required/disconnected], availableOperations: enum[disconnect_binding/replace_binding][]}` | 连接器绑定状态 |
| `r` | `enum[queued/pending/planning/running/pending_user_answer/completed/failed/stopped]` | **任务状态机 8 态** |
| `de` | `object{messageId, role: enum[user/assistant], content?, cardId?}` | 对话消息 |
| `aa` | `string.regex(/^gref\.v1\.[A-Za-z0-9_-]+$/)` | 全局引用 ID 格式 |
| `dB` | `object{campaignToken, supplierId, creatorId, campaignId, channelId, name, destinationUrl, parameterUrl, shortCode, shortUrl, …}` | 广告投放活动 |
| `ad` | `object{object:"connector", id, name, description, icon, platforms, authMethod, …, connectionState, accountSummary, guide}` | 连接器定义（24 字段） |

**重复签名 Top 10（跨接口通用约定，11 §2.3）**

| 次数 | 字段 | 含义 |
|---|---|---|
| 188 | `success, code, message, data` | 标准成功/失败包络 |
| 81 | `success, code, message, data, info` | 包络 + 附加信息（如 retryAfterMs） |
| 45 | `nextCursor, hasMore` | 分页游标 |
| 43 | `items, paging` | 列表响应 |
| 39 | `id` | 最小标识对象 |
| 34 | `messageType, content` | 消息体 |
| 24 | `suggestion, suggestionRevisionId, final, finalRevisionId, source, confidence`（原始签名更长，见 §5） | **建议-终稿双轨**（人工复核） |
| 24 | `kind, value` | 判别式键值对 |
| 21 | `id, question, collects, allowOther, otherMaxLength, type` | **问卷题目结构** |
| 19 | `Idempotency-Key` | 幂等键（写在 header 字段里） |

**业务域分布（按字段关键词归类 2,657 对象，11 §4；每对象只归主域）**

| 域 | 对象数 | 典型字段特征 |
|---|---|---|
| 对话 | 399 | `id, type, actor, at, message, field` ／ 包络 |
| 反馈/质量 | 203 | `id, key, title, summary, classification, severity` ／ `evidenceStatus, drilldownStatus, snapshotHash, sourceAdapter` |
| 连接器/渠道 | 176 | `name, connectorsFirst, steps` ／ `connectorId, status, availableOperations` |
| 任务/执行 | 129 | `traceUrl, evalCaseId, evalStatus, baselineRunId` ／ `freshnessLagMinutes` |
| 卡片/呈现 | 111 | `noticeId, slot, type, display, action, presentation` ／ `manifestVersion, sizes, engines` |
| 文件/附件 | 77 | `id, url, filename, contentType, sizeBytes, position` |
| 账号/认证 | 75 | `availableOperations, limits, accountSummary, items, paging` |
| 额度/计费 | 57 | `planId, offerType, trialEligible, priceText` ／ `accessPhase, accessSource` |
| 记忆 | 35 | `memoryBuildPhase, memoryBuildSource` ／ `chat, profile, today, tasks, memories` |
| 推送/通知 | 31 | `noticeId, event` ／ `securityNotice, instructions` |
| 健康 | 15 | `connected, comingSoon, showOnHealthHome, syncStatus, dataStatus` |
| 语音/录音 | 12 | `recordingId, state, phase, failure, retryKind` |

> 11 §4 box：**反馈/质量 203 个是第二大域**——"一个消费级产品，把大量接口投在内部质量治理上"。

**类型分布（11 §2.2 原文口径；与原始 JSON 复算不一致，见 §5 #5，仅作定性参考）**

| 类型 | 出现次数 | 备注 |
|---|---|---|
| `string` | 4,623 | — |
| `enum` | 1,671 | 业务状态与分类 |
| `object` | 1,277 | 嵌套结构 |
| `array` | 675 | — |
| `int` | 640 | 多带 `gte(0)` |
| `datetime` | 552 | 全部 ISO 字符串（`c.f.datetime()`） |
| `literal` | 474 | 多为 `literal(!0)` 即 `true` |
| `boolean` | 413 | — |
| `number` | 318 | 置信度、时长、金额 |
| `any`（`z.unknown()`） | 269 | **真实语义是"任意值"，不是解析失败** |
| `record` | 176 | 多为 `record(string, unknown)` 元数据 |
| `uuid` | 128 | — |
| `union` | 114 | 判别式联合 |
| `url` | 110 | — |
| `date` | 30 | 仅日期 |
| `email` | 17 | 带 `max(320)` |
| `tuple` | 13 | — |

---

### 1.1 响应包络体系（11 §3）

**A. 标准成功包络（269 个对象）**

```ts
b.object({
  success: b.literal(true),
  code:    b.enum(["common.ok"]),
  message: b.string(),
  data:    b.object({ … })
})
```

**B. 带 info 的包络（81 个对象）**

```ts
b.object({
  success: b.literal(true),
  code:    b.enum(["common.ok"]),
  message: b.string(),
  data:    b.object({ … }),
  info:    b.record(b.string(), b.unknown()).optional()
})
```

**C. 错误响应（失败分支）**

```ts
b.object({
  success: b.literal(false),
  code:    b.string(),          // 错误码，如 "auth.unauthenticated"
  message: b.string(),
  data:    b.unknown(),
  info:    b.object({
    retryAfterMs:   b.int().gt(0).optional(),
    retry_after_ms: b.int().gt(0).optional()   // 新旧两套字段并存
  }).optional()
})
```

**D. 已抓到的错误码（8 个，4 个域）**

```ts
b.enum([
  "auth.unauthenticated",
  "common.idempotency_conflict",
  "common.invalid_request",
  "recording_note.invalid_cursor",
  "recording_note.not_ready",
  "recording_note.retry_not_allowed",
  "recording_note.temporarily_unavailable",
  "resource.not_found"
])
```

> 错误码是"域.原因"两级结构，已发现 `auth` / `common` / `recording_note` / `resource` 4 个域；**未见全量错误码字典**（11 §3.4、§16 #3）。

---

### 1.2 判断管道（核心，11 §5）

> 11 §5 box：本节把管道的"每一个结构、每一个字段、每一条约束"全部展开——这是"它怎么想"最直接的证据。

#### 1.2.1 事件对象（23 字段）—— 管道输入（11 §5.1）

```ts
b.object({
  eventId:                    b.string().min(1).max(2048),
  traceId:                    b.string().regex(...).nullish().default(null),
  feedbackSubjectId:          b.string().min(1).max(2048),
  feedback:                   b.object({ … }),      // 见 1.2.8
  sourceId:                   b.enum(["connector","news","open","life_options","deep_work","explorer","legacy_outreach"]),
  sourceTaskId:               b.string().min(1).max(2048),
  pipelineVersion:            b.enum(["v5"]),
  sourceSet:                  b.enum(["legacy","five_source"]),
  sourceDefinitionVersion:    b.string().max(256),
  watermarkCompatibilityKey:  b.string().max(256),
  identityKey:                b.string().max(8192),
  phase:                      b.string().max(128),
  createdAt:                  datetime,
  createdInWindow:            b.boolean(),
  occurredAt:                 datetime,
  freshUntil:                 datetime,          // 新鲜度截止
  fact:                       b.string().max(32768),  // 事实陈述，最长 32KB
  evidences:                  b.array(b.object({
                                statement: b.string().max(16384),
                                source:    b.string().max(128),
                                ref:       b.string().max(8192),
                                url:       b.string().max(16384),
                                occurredAt: datetime
                              })).max(100),          // 最多 100 条证据
  router:                     b.object({ … }),      // 见 1.2.2
  mergeTarget:                b.object({ … }).nullish().default(null),  // 见 1.2.3
  importanceDeferralCount:    b.int().gte(0),
  importancePendingSince:     datetime,
  decisionTaskIds:            b.array(b.string()).max(100)
})
```

**关键字段解读（11 §5.1 表）**

| 字段 | 作用 | 为什么重要 |
|---|---|---|
| `sourceId` | 7 个数据源 | connector（用户连接）／news／open／life_options／deep_work／explorer／legacy_outreach；**只有第一个依赖用户授权，后五个是它自己找的** |
| `freshUntil` | 新鲜度截止时间 | **有"这条信息什么时候过期"的概念**，过期即失效 |
| `fact` | 事实陈述，32KB 上限 | 把原始混乱数据**压缩成一句话事实** |
| `evidences[]` | 最多 100 条证据 | 每条带 statement+source+ref+url+时间，**每条结论都能追溯** |
| `identityKey` | 8KB 身份键 | 判断"是不是同一件事"，去重基础 |
| `importanceDeferralCount` | 重要度延迟计数 | **重要度判断可被推迟且记录推了几次**，队列机制 |
| `watermarkCompatibilityKey` | 水位线兼容键 | 流式处理防重复/漏处理 |

#### 1.2.2 router —— 三路分流（11 §5.2）

```ts
router: b.object({
  route:      b.enum(["fast", "queue", "refuse"]),
  reasonCode: b.string().max(128),
  confidence: b.number().gte(0).lte(1)
})
```

> 11 §5.2 box：**这是整册最重要的一个结构**。fast 快通道／queue 排队（配合 importanceDeferralCount）／**refuse 拒绝不处理**；每次分流带 reasonCode（人类可读原因）与 confidence（模型自评 0~1）。"它不是'全都处理'，它有拒绝这个选项，而且拒绝要说明理由、要给出置信度。"

#### 1.2.3 mergeTarget —— 同一件事的聚合（11 §5.3）

```ts
mergeTarget: b.object({
  topicId:              b.string().min(1).max(2048),
  content:              b.string().max(32768),
  identityKeys:         b.array(b.string().min(1).max(8192)).max(1000),
  sourceIds:            b.array(b.enum([7 个源])).max(7),
  observationCount:     b.int().gte(0),      // 观察次数
  evidenceEntryCount:   b.int().gte(0),      // 证据条目数
  uniqueEvidenceCount:  b.int().gte(0),      // 独立证据数
  lastSeenAt:           datetime,
  capturedAt:           datetime
}).nullish().default(null)
```

> 三个计数分开：**观察次数 ≠ 证据条目数 ≠ 独立证据数**——"同一来源转发五遍"和"五个独立来源"不是一回事（11 §5.3）。

#### 1.2.4 assessments[] —— 重要度二元判定（11 §5.4）

```ts
assessments: b.array(b.object({
  eventIds:   b.array(b.string().min(1).max(2048)).min(1).max(100),
  verdict:    b.enum(["important", "not_important"]),   // 二元，无中间态
  reasonCode: b.string().max(128),
  title:      b.string().max(1024),
  body:       b.string().max(16384)
})).max(100)
```

配套枚举：

```ts
selectionStrategy: b.enum(["none", "model_priority", "aged_fairness"])
```

> `aged_fairness`＝按老化公平：一条信息等太久，即使模型判断不够重要也要给机会——**防"模型永远只推它喜欢的那几条"**（11 §5.4）。

#### 1.2.5 bundles[] —— 多条信息打成一捆（11 §5.5）

```ts
bundles: b.array(b.object({
  eventIds:       b.array(b.string()).min(1).max(100),
  relationReason: b.string().max(4096),    // 关联原因
  title:          b.string().max(1024),
  body:           b.string().max(16384),
  selected:       b.boolean()
})).max(100)
```

#### 1.2.6 actOutcome —— 九种行动结果（11 §5.6）

```ts
actOutcome: b.enum([
  "push",          // 推送了
  "no_delivery",   // 不投递（判断为不重要）
  "deferred_dnd",  // 因免打扰延后
  "suppressed",    // 抑制
  "pending",       // 待定
  "quarantined",   // 隔离（有问题）
  "canceled",      // 取消
  "not_run",       // 未运行
  "unknown"        // 未知
])
```

| 状态 | 含义 | 归类 |
|---|---|---|
| `push` | 推送出去 | 主动 |
| `no_delivery` | 判定不重要，不推 | **主动不推** |
| `deferred_dnd` | 免打扰时段，延后 | **主动延后** |
| `suppressed` | 被抑制 | **主动抑制** |
| `pending` | 待定，还在判断 | 中间态 |
| `quarantined` | 隔离，疑似有问题 | **质量管控** |
| `canceled` | 取消 | 被动 |
| `not_run` | 流程未执行 | 异常 |
| `unknown` | 状态不明 | 异常 |

> 11 §5.6 必须承认的修正（原文）："L4/L5 原册里我说'它全部是能不能，没有该不该'……**这句话错了。九种行动状态里有四种（no_delivery / deferred_dnd / suppressed / quarantined）是'主动不做'。**"

#### 1.2.7 delivery / plannedRelay（11 §5.7、§5.8）

```ts
delivery: b.object({
  deliveryId:      b.string().min(1).max(2048),
  status:          b.string().max(128),
  outcome:         b.string().max(128),
  handedOffAt:     datetime,
  settledAt:       datetime,
  quarantineCode:  b.string().max(1024),    // 隔离码
  visibleMessages: b.array(b.object({
                     messageId: b.string().min(1).max(2048),
                     threadId:  b.string().min(1).max(2048),
                     content:   b.string().max(64000),
                     createdAt: datetime
                   })).max(10)                    // 最多 10 条可见消息
})

plannedRelay: b.object({
  title:    b.string().max(1024),
  body:     b.string().max(16384),
  pushedAt: datetime
})
```

#### 1.2.8 feedback —— 双阶段、三正交维度（11 §5.9）

**阶段一：`stage: "admission"`（准入评估）**

```ts
b.object({
  stage:     b.enum(["admission"]),
  subjectId: b.string().min(1).max(2048),
  rating:    b.enum(["correct", "incorrect", "uncertain"]),
  expected:  b.union([b.unknown()]),
  labels:    b.array(b.enum([9 种标签])).optional().max(20),
  note:      b.string().max(4096),
  savedAt:   datetime
})
```

**阶段二：`stage: "decision"`（决策评估）**

```ts
b.object({
  stage:     b.enum(["decision"]),
  subjectId: b.string().min(1).max(2048),
  rating:    b.enum(["correct", "incorrect", "uncertain"]).optional(),
  expected:  b.union([b.unknown()]).optional(),
  relayQuality: b.object({
    helpfulness:     b.enum(["yes", "partial", "no"]),      // 维度1：有用吗
    factualAccuracy: b.enum(["yes", "no"]).optional(),      // 维度2：事实对吗
    timing:          b.enum(["good", "bad"]).optional(),     // 维度3：时机对吗
    detail:          b.string().optional().min(1).max(4000),
    details:         b.object({
                       helpfulness:     b.string().optional(),
                       factualAccuracy: b.string().optional(),
                       timing:          b.string().optional()
                     }).optional()                                    // 每个维度可单独写说明
  }),
  labels:    b.array(b.enum([9 种标签])).optional().max(20),
  note:      b.string().max(4096),
  savedAt:   datetime
})
```

| 维度 | 取值 | 问的是什么 |
|---|---|---|
| `helpfulness` | yes / partial / **no** | 这条推送有用吗（**三值，有中间态**） |
| `factualAccuracy` | yes / **no** | 说的事实对吗（**二值，非黑即白**） |
| `timing` | good / **bad** | 推送时机合适吗（**二值**） |

**九种人工标注标签（labels）**

```ts
labels: b.array(b.enum([
  "irrelevant",                // 不相关
  "duplicate",                 // 重复
  "stale",                     // 过期
  "wrong_urgency_expression",  // 紧迫感表达不当
  "over_selected",             // 选多了（噪声）
  "under_selected",            // 选少了（漏报）
  "incoherent",                // 逻辑不连贯
  "unsupported_fact",          // 事实无支撑
  "poor_wording"               // 措辞差
])).optional().max(20)
```

> 11 §5.9 box："**over_selected 和 under_selected 成对出现**，说明这个团队清楚：一个只会'多推'的系统和一个只会'少推'的系统，都是坏的。他们同时监控两个方向。"

#### 1.2.9 决策任务对象（24 字段）—— 管道执行记录（11 §5.10）

```ts
b.object({
  taskId:                  b.string().min(1).max(2048),
  traceId:                 b.string().regex(...).nullish(),
  feedback:                b.object({ … }),
  status:                  b.string().max(128),
  route:                   b.enum(["fast", "queue"]),      // 注意：没有 refuse
  policy:                  b.string().max(128),
  createdAt:               datetime,
  completedAt:             datetime,
  durationMs:              b.number().gte(0),
  iterations:              b.int().gte(0),          // 迭代次数
  toolCalls:               b.int().gte(0),          // 工具调用次数
  inputEventIds:           b.array(b.string()).max(100),
  inputItems:              b.array(b.object({ … })).optional().default([]).max(100),
  importanceOutcome:       b.string().max(128),
  selectionStrategy:       b.enum(["none", "model_priority", "aged_fairness"]),
  assessments:             b.array(...).max(100),
  bundles:                 b.array(...).max(100),
  selectedEventIds:        b.array(b.string()).max(100),
  contributingSourceIds:   b.array(b.enum([7 源])).optional().default([]).max(7),
  pendingImportantEventIds: b.array(b.string()).max(100),   // 重要但还没处理的
  notImportantEventIds:    b.array(b.string()).max(100),   // 判定为不重要的
  actOutcome:              b.enum([9 态]),
  plannedRelay:            b.object({ … }),
  delivery:                b.object({ … })
})
```

> 两个细节（11 §5.10）：① **route 在这里只有 fast/queue，没有 refuse**——能进"决策任务"说明已过准入，refuse 发生在上游 router，这是**两级路由**；② **iterations 与 toolCalls 分开记**——决策是"多轮迭代+工具调用"，agent 式决策而非分类器式。

#### 1.2.10 运营看板 summary（11 §5.11；原文为缩写，原始 JSON 实为 12 字段）

```ts
summary: b.object({
  sourceRuns: b.object({ total, completed, failed }),
  candidates: b.object({
    total, linkedHistorical, queue, fast, refused, pending, delivered, noDelivery
  }),
  importance: b.object({
    tasks, classificationInputs, important, notImportant, selected, pendingImportant…
  }),
  act: b.object({
    total, push, noDelivery, deferredDnd, suppressed, pending,
    quarantined, canceled, notRun, unknown
  }),
  relay: b.object({ delivered, pending, quarantined, canceled, visibleMessages })
})
```

**本次复核**：`zod_full.json` 中 pos 301332 的完整对象是 12 字段——`kind, version, generatedAt, window{from,to,hours}, units{sourceRuns,candidates,classificationInputs,bundles,relays}, summary{sourceRuns,candidates,importance,act,relay}, sourceRuns[…16 字段], candidates[23 字段], decisions[24 字段], currentPool{topics,truncated}, warnings[{code,message}], truncated{sourceRuns,candidates,linkedHistoricalCandidates,decisions}`。**册中只给了 summary 内层的 5 组缩写**，抄全需回 JSON。

#### 1.2.11 用户反馈统计（含三维度计数，11 §5.12）

```ts
feedback: b.object({
  total, app, admin,
  helpfulness:     b.object({ yes: int, partial: int, no: int }),
  factualAccuracy: b.object({ yes: int, no: int }),
  timing:          b.object({ good: int, bad: int })
}),
rollingSixHours: b.object({
  delivered, previousDelivered, uniqueUsers, appFeedbacks
}),
insights: b.object({ pushFrequency: b.object({ distribution… }) })
```

> 三个维度都有独立计数器——不只是打分界面，是**持续性质量监控**；`rollingSixHours` 含 `uniqueUsers`，在监控推送频率分布，防止对少数用户过度打扰（11 §5.12）。

---

### 1.3 今日页生成管道（29 字段，11 §6）

```ts
b.object({
  selectionSource:          b.enum(["model", "fallback"]),
  stageASelections:         b.array(b.object({ … })),   // 实际嵌套 {sceneId, source, stageASubtitle}（本次复核）
  modelSceneIds:            b.array(b.string()),      // 模型选的场景
  finalSceneIds:            b.array(b.string()),      // 最终场景
  memorySceneIds:           b.array(b.string()),      // 记忆驱动的场景
  defaultSceneIds:          b.array(b.string()),      // 默认场景
  healthInjected:           b.boolean(),              // 是否注入健康数据
  healthInjectedReason:     b.enum(["already_present", "fallback_fill", "replaced_default", "all_memory"]),
  invalidSceneCount:        b.int().gte(0),
  duplicateSceneCount:      b.int().gte(0),
  subtitleFallbackCount:    b.int().gte(0),
  correctionReasons:        b.array(b.string()),
  generatedSceneGroups:     b.int().gte(0).lte(5),      // 最多 5 个场景组
  generatedTasks:           b.int().gte(0).lte(25),     // 最多 25 个任务
  degradedReasons:          b.array(b.string()),      // 降级原因
  retries:                  b.object({ … }),
  timingsMs:                b.object({ … }),
  timeoutsMs:               b.object({ … }),
  stageFailures:            b.object({ … }),          // 各阶段失败
  models:                   b.object({ … }),
  traces:                   b.object({ … }),
  capabilitySnapshotOutcome: b.enum(["succeeded", "empty", "partial", "timeout", "unavailable", "invalid"]),
  capabilityLookupDurationMs: b.number().gte(0),
  connectedConnectorCount:  b.int().gte(0),
  expectedAnchorCount:      b.int().gte(0),          // 期望锚点
  acceptedAnchorCount:      b.int().gte(0),          // 接受锚点
  rejectedAnchorCount:      b.int().gte(0),          // 拒绝锚点
  missingAnchorCount:       b.int().gte(0),          // 缺失锚点
  inputDigests:             b.object({ … })
})
```

**场景四来源（11 §6.1）**：`modelSceneIds`（LLM 生成）／`memorySceneIds`（长期记忆提取）／`defaultSceneIds`（预设兜底）／`healthInjected` + 4 种原因（健康数据单列）。`selectionSource: model | fallback`——要么模型主导，要么降级兜底。

**锚点机制（11 §6.2）**：`expectedAnchorCount / acceptedAnchorCount / rejectedAnchorCount / missingAnchorCount` 四个数字构成完整质量指标（期望锚点 → 接受/拒绝/缺失）。原文："这是衡量'生成内容有多少是凭空编的'的定量机制。缺失锚点越多，说明幻觉越多。"

**六阶段记录（11 §6.3）**：`retries / timingsMs / timeoutsMs / stageFailures / models / traces` 六维独立记录每个阶段——多阶段串行，任一步可重试、超时、失败且可追溯。本次复核嵌套键：`{sceneSelection, recipeRewrite}`（`timingsMs` 另有 `total`）。

**硬上限（11 §6.4）**：`generatedSceneGroups lte(5)`、`generatedTasks lte(25)`——"不管模型多想生成，硬卡 5 个场景组、25 个任务。"

---

### 1.4 任务推荐体系（11 §7）

**推荐对象（12 字段，11 §7.1）**

```ts
recommendations: b.array(b.object({
  object:      b.enum(["task_recommendation"]),
  id:          b.uuid(),
  batchId:     b.string(),
  title:       b.string(),
  description: b.string(),
  type:        b.enum(["one-off", "routine"]),        // 一次性 / 例程
  domain:      b.enum(["health", "life", "work"]),  // 三个域
  instruction: b.string(),                          // 执行指令
  status:      b.enum(["active", "adopted"]),      // 活跃 / 已采纳
  orderIndex:  b.int().gt(0),
  createdAt:   b.string(),
  acceptedAt:  b.string()
})).optional()
```

> `instruction` 是关键：推荐的不只是"该做什么"，而是**可执行的指令**；`status: active | adopted`——"推荐了"和"用户采纳了"分开记，这是采纳率的分子分母（11 §7.1）。

**任务推荐执行轨迹（21 字段，11 §7.2）**

```ts
b.object({
  status:                            b.enum(["pending", "ready", "failed", "skipped", "expired"]),
  runId:                             b.string().optional(),
  connectorIds:                      b.array(b.enum([
                                       "google_workspace", "google_calendar", "apple_calendar",
                                       "android_calendar", "apple_reminders", "apple_health",
                                       "notion", "slack", "file_system_macos"
                                     ])).optional(),
  createdAt:                         b.string().optional(),
  expiresAt:                         b.string().optional(),
  memory:                            b.object({
                                       available:         b.boolean().optional(),
                                       unavailableReason: b.string().optional(),
                                       requestId:         b.string().optional()
                                     }).optional(),
  taskContext:                       b.object({
                                       taskIds:         b.array(b.string()).optional().default([]),
                                       count:           b.int().gte(0).optional(),
                                       lookbackDays:    b.int().gt(0).optional(),
                                       maxTasks:        b.int().gt(0).optional(),
                                       userTimezone:    b.string().optional(),
                                       windowLocalStart: b.string().optional(),
                                       windowLocalEnd:   b.string().optional(),
                                       windowUtcStart:  b.string().optional(),
                                       windowUtcEnd:    b.string().optional(),
                                       truncated:       b.boolean().optional()
                                     }).optional(),
  connectorResults:                  b.array(b.object({ … })).optional(),
  timings:                           b.record(b.string(), b.number()).optional(),
  model:                             b.string().optional(),
  taskRecommendationSystemPromptUsed: b.enum(["default", "override"]).optional(),
  staticSectionIds:                 b.array(b.string()).optional(),
  langfuse:                          b.object({ … }).optional(),
  sourceCount:                       b.int().gte(0).optional(),
  inputTokens:                       b.int().gte(0).optional(),
  outputTokens:                      b.int().gte(0).optional(),
  totalTokens:                       b.int().gte(0).optional(),
  output:                            b.unknown().optional(),
  error:                             b.string().optional(),
  inputSnapshot:                     b.unknown().optional(),
  recommendations:                   b.array(...).optional()
})
```

**四个字段暴露 LLM 调用方式（11 §7.2）**

| 字段 | 暴露了什么 |
|---|---|
| `taskRecommendationSystemPromptUsed: default \| override` | 系统提示词有两套（默认/覆盖），且记录这次跑哪套 |
| `staticSectionIds[]` | 系统提示词由多个静态段落拼装，每段有 ID |
| `langfuse: {…}` | 用了 Langfuse（LLM 可观测性平台）——追踪和评估 |
| `inputTokens / outputTokens / totalTokens` | 逐次记录 token 消耗 |

**时间窗口+截断**：`lookbackDays, maxTasks, userTimezone, windowLocalStart/End, windowUtcStart/End, truncated`——"明确记录'数据被截断了'，不让下游误以为拿到了全量"（11 §7.2）。

**任务推荐实际连接器（9 个，11 §7.3）**：

```ts
b.enum([
  "google_workspace", "google_calendar", "apple_calendar",
  "android_calendar", "apple_reminders", "apple_health",
  "notion", "slack", "file_system_macos"
])
```

> **只有 9 个，不是宣传的"70+"**——这是任务推荐这一个功能实际用到的数据源；70+ 是连接器总数（含 Composio/Terra 托管）。平台分布：Google 3、Apple 3、Android 1、Notion、Slack、macOS 文件系统；**Windows 只出现在 L2 本地工具里，不在这个连接器清单中**（11 §7.3）。

---

### 1.5 记忆体系（11 §8）

**Memory 条目（20 字段，11 §8.1）**

```ts
b.object({
  id:              b.uuid(),
  domain:          b.enum(["chat", "link", "file", "image"]),  // 4 种记忆域
  conversationId:  b.string().min(1),
  messageId:       b.string().min(1),
  cursor:          b.string().min(1),
  // ↓ 以下为 snake_case，与上面的 camelCase 并存
  message_id:      b.string(),
  thread_id:       b.string(),
  sender:          b.object({ type: b.enum(["user", "agent"]) }),
  text:            b.string(),
  title:           b.string().optional(),
  summary:         b.string().optional(),
  filename:        b.string().optional(),
  url:             b.string().optional(),
  favicon_url:     b.url().optional(),
  download_url:    b.string().optional(),
  preview_url:     b.string().optional(),
  storage_path:    b.string().optional(),
  message_created_at: datetime,
  metadata:        b.record(b.string(), b.unknown()),
  highlights:      b.array(b.object({ … })).optional()
})
```

> **camelCase 与 snake_case 并存 = 迁移中的直接证据**：`messageId` 与 `message_id`、`conversationId` 与 `thread_id` 同对象共存——"数据结构正在迁移，且新旧兼容期还没结束。这不是设计缺陷，是活系统的痕迹"（11 §8.1）。

**profileMode —— 七种画像加载策略（11 §8.2）**

```ts
profileMode: b.enum([
  "first_usable_profile",      // 第一个可用的画像
  "first_fast_memory",         // 第一个快速记忆
  "first_non_empty_profile",   // 第一个非空画像
  "latest_profile",            // 最新画像
  "explicit_version",          // 指定版本
  "generated_preview",         // 生成的预览
  "override"                   // 强制覆盖
]).optional().default(...)
```

> "读哪一版用户画像"不是固定逻辑而是可选策略；`first_fast_memory` 说明有"快记忆"通道，优先于完整画像（首屏体验不等待）（11 §8.2）。

**记忆五段与双向结构（11 §8.3）**：`chat / profile / today / tasks / memories` 五段；加上 L3 发现的 `aboutUser` / `aboutSpark` 双向结构。记忆相关字段线索：`memoryBuildPhase, memoryBuildSource` / `input, memorySource, prompt`。

---

### 1.6 健康指标体系（11 §9）

**指标定义（21 字段，171 个健康指标共用；11 §9.1）**

```ts
b.object({
  id:                      b.string().min(1).max(2048),
  dataType:                b.enum(["activity", "body", "daily", "hormone", "menstruation", "nutrition", "sleep", "athlete"]),
  path:                    b.string().min(1).max(2048),
  label:                   b.string().min(1).max(512),
  labelZh:                 b.string().max(512),          // 中文标签单独字段
  aliases:                 b.array(b.string()).max(100),  // 最多 100 个别名
  valueType:               b.enum(["number", "integer", "string", "boolean", "object", "array", "unknown"]),
  nullable:                b.boolean(),
  description:             b.string().max(16384),
  rawUnit:                 b.string().max(128),
  unitMode:               b.enum(["per_sample"]).optional(),
  unitPath:                b.string().optional(),
  shape:                   b.enum(["summary_scalar", "sample_value", "sample_dimension", "score", "event_state", "metadata", "device", "profile", "object"]),
  arrayAncestors:          b.array(b.string()).max(32),
  graphable:               b.boolean(),                  // 能否画图
  allowedIntervals:        b.array(b.enum(["auto", "raw", "1m", "5m", "15m", "1h", "1d", "1w", "1mo"])),
  defaultAggregation:      b.enum(["latest", "sum", "avg", "min", "max", "count"]),
  allowedAggregations:     b.array(b.enum(["latest", "sum", "avg", "min", "max", "count"])),
  implementationStatus:    b.enum(["queryable", "raw_payload_only", "not_projected"]),
  i18n:                    b.object({ … }),
  semanticRole:            b.enum(["health_metric", "record_field"])
})
```

**八个数据域（11 §9.2）**：`activity` 活动／`body` 身体测量／`daily` 日常汇总／`hormone` 激素／`menstruation` 月经周期／`nutrition` 营养／`sleep` 睡眠／`athlete` 运动表现。

**九种数据形状（11 §9.3）**：`summary_scalar` 汇总标量／`sample_value` 采样值／`sample_dimension` 采样维度／`score` 评分／`event_state` 事件状态／`metadata` 元数据／`device` 设备／`profile` 用户档案／`object` 复合对象。原文："这个分类说明它不是在'存健康数据'，是在'建健康数据模型'。"

**实现状态三档（11 §9.4）**

```ts
implementationStatus: b.enum([
  "queryable",        // 可查询（已实现）
  "raw_payload_only",  // 只有原始载荷
  "not_projected"      // 未投影（未实现）
])
```

> 明确区分"定义了的指标"和"能查的指标"——171 个指标里可能相当一部分是后两档（11 §9.4）。

**健康数据域枚举（11 §9.5；标题写"15 类"，实际枚举 14 个值，见 §5）**

```ts
b.enum([
  "sleep", "recovery", "activity", "workout", "cycle",
  "vitals", "strain", "body", "mobility", "nutrition",
  "mind", "symptoms", "medications", "profile"
])
```

**HRV 算法（11 §9.6）**

```ts
hrv: b.object({
  method:      b.enum(["rmssd", "sdnn"]).optional().default("rmssd"),
  pastNights:  b.array(b.object({
                 localDate: b.string().regex(/^(\d{4})-(\d{2})-(\d{2})$/),
                 value:     b.number().gte(0)
               })).min(1).max(14),
  value:       b.number().gte(0)
}).optional()
```

> 支持 RMSSD 和 SDNN 两种 HRV 算法，默认 RMSSD，最多回溯 14 晚（11 §9.6）。

---

### 1.7 连接器体系（11 §10）

**连接器定义（24 字段，11 §10.1）**

```ts
b.object({
  object:              b.enum(["connector"]),
  id:                  b.string(),
  name:                b.string(),
  description:         b.string(),
  icon:                b.string(),
  platforms:           b.array(b.string()),
  authMethod:          b.enum([
                         "native_oauth",        // 自建 OAuth
                         "composio_managed",      // Composio 托管
                         "terra_managed",         // Terra 托管（健康）
                         "vault",                  // 凭证保险箱
                         "partner_delegated",     // 合作方代理
                         "none"
                       ]),
  authorization:       b.unknown().optional(),
  manualCredentialForm: b.object({ … }),
  connectable:         b.boolean(),
  connected:           b.boolean(),
  oauthConnected:      b.boolean(),
  managedConnected:    b.boolean(),
  deviceConnected:     b.boolean(),      // 设备连接（本地）
  isOnline:            b.boolean(),
  labels:              b.array(b.string()).optional(),
  comingSoon:          b.boolean().optional(),
  isHiddenFromCatalog: b.boolean().optional(),
  connectorFamily:     b.enum(["google_workspace"]).optional(),
  authProvider:        b.enum(["google"]).optional(),
  connectionState:     b.enum(["connected", "not_connected", "reauthorization_required", "account_conflict"]).optional(),
  multiAccountEnabled: b.boolean().optional(),
  accountSummary:      b.object({ … }),
  guide:               b.object({ … })
})
```

**五个独立连接标志（11 §10.1 表）**

| 标志 | 含义 |
|---|---|
| `connectable` | 这个连接器是否可连 |
| `connected` | 总体是否已连 |
| `oauthConnected` | OAuth 是否已连 |
| `managedConnected` | 托管服务是否已连 |
| `deviceConnected` | 设备是否已连 |
| `isOnline` | 是否在线 |

> "一个连接器可能通过多种方式同时连接。这不是'连没连'的布尔值，是多通道状态。"`account_conflict` 说明遇到过"用户有多个账号，连错/冲突"的真实问题（11 §10.1）。

**六种认证方式（11 §10.2）**：`native_oauth` 自建 OAuth／`composio_managed` Composio 托管／`terra_managed` Terra 托管（健康数据）／`vault` 凭证保险箱／`partner_delegated` 合作方代理／`none`（如本地文件系统）。"六种里只有 1 种是自建，其余 5 种都是借力。"

**连接器绑定状态（3 字段，`I` 变量；11 §10.3）**

```ts
b.object({
  connectorId: b.enum(["gmail", "google_calendar", "google_drive", "google_contacts"]),
  status:      b.enum(["active", "reauthorization_required", "disconnected"]),
  availableOperations: b.array(b.enum(["disconnect_binding", "replace_binding"]))
})
```

---

### 1.8 套餐、额度与定价（11 §11）

**十三种套餐（11 §11.1）**

```ts
b.enum([
  "free_none", "free_weekly", "trial_7d",
  "pro_monthly", "ultra_monthly",
  "internal_staff",                          // 内部员工
  "manual_pro_1x", "manual_pro_3x", "manual_pro_6x",     // 人工授予 ×1/3/6
  "manual_ultra_1x", "manual_ultra_3x", "manual_ultra_6x",
  "custom_grant"                                  // 自定义授予
])
```

> 13 种里 8 种是"人工授予"和"内部员工"；`manual_pro_1x/3x/6x` 是运营手动补偿/赠送通道——"需要手动补偿，说明有真实的售后场景"（11 §11.1）。

**十四个访问阶段（11 §11.2）**

```ts
b.enum([
  "pricing_selection",            // 定价选择中
  "trial_started",                  // 试用开始
  "trial_ending",                   // 试用即将结束
  "trial_expired",                  // 试用已过期
  "trial_usage_locked",             // 试用额度用尽
  "authorized_trial_usage_locked",  // 授权试用额度用尽
  "pro_active",                      // Pro 生效
  "pro_usage_warning",              // Pro 额度预警
  "pro_usage_locked",               // Pro 额度用尽
  "payment_past_due",               // 逾期未付
  "payment_locked",                 // 因欠费锁定
  "ultra_active",                    // Ultra 生效
  "ultra_usage_locked",             // Ultra 额度用尽
  "account_paused"                   // 账号暂停
])
```

**额度单位（11 §11.3）**

```ts
amountMicroUsd: b.string().max(9).regex(/^[1-9]\d*$/)
```

> 微美元计（microUSD），字符串传输防精度丢失——金融级做法（11 §11.3）。

**十二种额度事件（11 §11.4）**

```ts
b.enum([
  "trial_started", "trial_ending",
  "pro_usage_warning", "ultra_usage_warning",
  "trial_expired", "trial_limit_reached",
  "authorized_trial_limit_reached",
  "pro_limit_reached", "ultra_limit_reached",
  "subscription_ended", "account_paused",
  "free_chat_limited"
])
```

**定价展示面（11 §11.5；标题写"二十二个"，实际枚举 14 个值，见 §5）**

```ts
b.enum([
  "pricing_page", "onboarding", "plan_details",
  "web_onboarding", "settings_subscription",
  "admin_payments_playground",
  "chat_trial_started", "profile_trial_started",
  "chat_trial_ending", "profile_trial_ending",
  "chat_pro_usage_warning", "profile_pro_usage_warning",
  "chat_trial_expired", "profile_trial_expired"
])
```

> "同一个营销动作在不同界面位置有不同文案——chat 里和 profile 里的'试用即将结束'是两条不同的提示"（11 §11.5）。

**模型选择（5 个，11 §11.6）**

```ts
b.enum([
  "mode.fast", "mode.balanced", "mode.power",
  "model.deepseek-v4.1-flash", "model.glm-5.3"
])
```

---

### 1.9 引导流程（12 步，11 §12）

```ts
b.enum([
  "user-name",               // 用户名
  "user-goal",               // 用户目标
  "characters",              // 角色设定
  "agent-name",              // Agent 名字
  "agent-avatar",            // Agent 头像
  "connectors",              // 连接器
  "channels",                // 渠道
  "notification",            // 通知权限
  "connectors-supplemental", // 补充连接器
  "memory",                  // 记忆
  "allset",                  // 全部就绪
  "plan-selection"           // 选套餐
])
```

> 中间 3 步是角色/名字/头像——**先建立关系，再要权限，再要记忆，最后收钱**；`notification` 排在 `connectors` 之后、`memory` 之前（11 §12）。

---

### 1.10 状态机全表（11 §13，28 行）

| 对象 | 状态数 | 取值 |
|---|---|---|
| 任务 | 8 | `queued · pending · planning · running · pending_user_answer · completed · failed · stopped` |
| 路由 | 3 | `fast · queue · refuse` |
| 行动结果 | 9 | `push · no_delivery · deferred_dnd · suppressed · pending · quarantined · canceled · not_run · unknown` |
| 选择策略 | 3 | `none · model_priority · aged_fairness` |
| 重要度判定 | 2 | `important · not_important` |
| 人工评分 | 3 | `correct · incorrect · uncertain` |
| 推荐状态 | 2 | `active · adopted` |
| 推荐执行 | 5 | `pending · ready · failed · skipped · expired` |
| 能力快照 | 6 | `succeeded · empty · partial · timeout · unavailable · invalid` |
| 连接器 | 4 | `connected · not_connected · reauthorization_required · account_conflict` |
| 绑定 | 3 | `active · reauthorization_required · disconnected` |
| 访问阶段 | 14 | 见 11 §11.2 |
| 健康实现 | 3 | `queryable · raw_payload_only · not_projected` |
| 健康类型 | 8 | 见 11 §9.2 |
| 画像模式 | 7 | 见 11 §8.2 |
| 反馈阶段 | 2 | `admission · decision` |
| 反馈标签 | 9 | 见 11 §5.9 |
| 反馈三维 | 3×2 | helpfulness(y/p/n) · factualAccuracy(y/n) · timing(g/b) |
| 数据源 | 7 | `connector · news · open · life_options · deep_work · explorer · legacy_outreach` |
| 记忆域 | 4 | `chat · link · file · image` |
| 反馈分类 | 4 | `bug · effect · unresolved · non_actionable` |
| 反馈严重度 | 4 | `P0 · P1 · P2 · P3` |
| 工单状态 | 7 | `new · triaged · in_progress · verifying · monitoring · resolved · closed` |
| 工单来源 | 3 | `client_feedbacks · conversation_negative_signal · manual` |
| 套餐 | 13 | 见 11 §11.1 |
| 额度事件 | 12 | 见 11 §11.4 |
| 定价展示面 | 14+ | 见 11 §11.5 |
| 引导步骤 | 12 | 见 11 §12 |

> 注：反馈分类/严重度/工单状态/工单来源这 4 行在 11 册中**只有状态表、没有对应 schema 展开**（见 §5）。

---

### 1.11 分页、幂等与限流约定（11 §14）

**游标分页（81 个对象；45 个用此结构）**

```ts
b.object({
  nextCursor: b.string().optional(),
  hasMore:    b.boolean()
})
```

**旧新并存（10 个对象）**

```ts
b.object({
  nextCursor:  b.string(),
  next_cursor: b.string(),   // snake_case 旧版
  hasMore:     b.boolean(),
  has_more:    b.boolean()     // snake_case 旧版
})
```

**标准列表响应（43 个对象）**

```ts
b.object({
  items:  b.array(...),
  paging: b.object({ nextCursor, hasMore })
})
```

**幂等（26 个对象）**：`Idempotency-Key: b.string()` 写在 header 里——"说明它有真实的'用户点两次''网络重试'场景"（11 §14.2）。

**限流响应（11 §14.3）**

```ts
b.object({
  retryAfterMs:   b.int().gte(0).lte(0x1fffffffffffff),
  retry_after_ms: b.int().gte(0).lte(0x1fffffffffffff)   // 旧版
})
```

> `0x1fffffffffffff` = 2^53-1（JS 安全整数上限），防溢出（11 §14.3）。

---

### 1.12 提取方法与三轮纠错（11 §1.2，作者方法论）

| 轮次 | 问题 | 发现方式 | 修正 |
|---|---|---|---|
| 1 | 只报了 579 个枚举，实际 1736 个 | 全量扫描对比 | 补 1157 个 |
| 2 | 305 个赋值型定义（`I=b.object({…})`）只记了符号 `I`，内容丢失 | 字段类型里出现裸变量名 | 建变量表，支持引用展开 |
| 3 | **所有嵌套对象解析为空 `{}`** | 深挖 `router` 字段发现输出 `{}` | `parseObjectBody` 未剥外层花括号——修后 JSON 从 2.4 MB 涨到 6.44 MB |

> 11 §1.2 box：第三轮最严重——"如果没做'深挖嵌套'这一步，本册会交付一份**顶层字段全对、所有嵌套内容全空**的文件……`router`（路由决策）、`assessments`（重要度判定）、`evidences`（证据链）——**判断层最核心的三个结构——全是空的**。"发现路径：深挖脚本看到 11 个目标字段全部输出 `{}`，直接读源码原文才发现是解析器 bug。

### 1.13 与 `zod_full.json` 的逐模型核对（本次复核，证据：02_核心数据/zod_full.json）

| 模型 | 册中字段数 | JSON 匹配（字段名集合完全一致） | pos |
|---|---|---|---|
| 事件对象 | 23 | ✅ 唯一命中 | 303605 |
| 决策任务 | 24 | ✅ | 305737 |
| 今日页管道 | 29 | ✅（最多字段对象） | 85144 |
| 健康指标定义 | 21 | ✅ | 240394 |
| 连接器定义 | 24 | ✅（符号 `ad`） | 64753 |
| Memory 条目 | 20 | ✅（2 处：49825 / 104020） | 49825 |
| 任务推荐执行轨迹 | 21 | ✅ | 275799 |
| 推荐对象 | 12 | ✅（160853 / 277694） | 160853 |
| router | 3 | ✅ | 304992 |
| mergeTarget | 9 | ✅ | 305123 |
| assessments 项 | 5 | ✅ | 307798 |
| bundles 项 | 5 | ✅ | 308029 |
| delivery | 7 | ✅ | 308815 |
| plannedRelay | 3 | ✅ | 308716 |
| feedback admission | 7 | ✅（4 处命中） | 303785 |
| feedback decision | 8 | ✅（4 处命中） | 305870 |
| 运营看板 summary | 12（册中只画了 5 组） | ✅ 完整对象 12 字段 | 301332 |
| 连接器绑定 `I` | 3 | ✅（符号 `I`） | 53261 |
| HRV | 3 | ✅ | 336002 |

**结论**：册中逐字段展开的模型**全部能在 `zod_full.json` 中按字段名集合精确召回**——字段定义可 1:1 抄；但 11 册多处用 `{ … }`/`…` 省略（如 summary、今日页 6 个 stage 对象、feedbackStats），这些省略内容 JSON 里有，抄时以 JSON 为准。

---

## 2. API 契约全量清单（141 条逐条）

### 2.0 口径与总体事实

| 项 | 值 | 依据 |
|---|---|---|
| 契约总数 | **141**（method+path 唯一对） | 12 首页卡片；`api_full.tsv` 142 行＝表头+141 |
| 唯一路径 | 129 | 12 首页；本次复算 TSV 唯一 path＝129 |
| 方法分布 | 74 GET / 44 POST / 9 PUT / 9 DELETE / 5 PATCH | 12 首页卡片（只列了 GET/POST/DELETE）；TSV 复算全量一致 |
| 提取风格 | A. OpenAPI 客户端 `.get({url,security})` 命中 132；B. 直接 `fetch()` 命中 28；C. 封装 0 | 12 §1.1 |
| 服务端基址 | `https://api.todayai.cn` | 12 §1.2 |
| 认证 | 全局 `security: [{ scheme:"bearer", type:"http" }]` | 12 §1.2 |
| 是否校验 schema | **不做**：方法体只有 url/security/headers，无 `.parse()`/`.safeParse()` | 12 §1.2、§3 |
| 三层 API | 服务端直连 `/v1/ /v2/ /v3/` ~110；BFF 代理 `/api/` ~28；TCK 专用 `/__tck/` 3 | 12 §4.1 |
| 正文表格 vs 卡片 | 正文 §2.1–§2.18 共 **131 行**（其中 1 行重复＝客户端卡片 revisions 在 §2.7/§2.8 各列一次）⇒ 130 条唯一；**11 条只在 `api_full.tsv`**；4 条 BFF 行在 TSV 里规整为 `{param}` | 本次对账，见 §2.4 |

### 2.1 逐条清单（141 条；以 12 册 §2 顺序为主，末 11 条由 `api_full.tsv` 补齐）

| # | 方法 | 路径 | 业务域（出处章节） | 备注 |
|---|---|---|---|---|
| 1 | POST | `/v1/account/otp/send` | §2.1 账号与用户（6） | 发送验证码 |
| 2 | POST | `/v1/account/otp/verify` | §2.1 账号与用户（6） | 校验验证码 |
| 3 | POST | `/v1/account/delete/confirm` | §2.1 账号与用户（6） | 注销账号确认 |
| 4 | GET | `/v1/users/me` | §2.1 账号与用户（6） | 当前用户 |
| 5 | PATCH | `/v1/users/me` | §2.1 账号与用户（6） | 更新资料 |
| 6 | GET | `/v1/users/me/protocol-capabilities` | §2.1 账号与用户（6） | 协议能力 |
| 7 | GET | `/v1/connectors` | §2.2 连接器（12） | 列表 |
| 8 | GET | `/v1/connectors/{connectorId}` | §2.2 连接器（12） | 单个 |
| 9 | GET | `/v1/connectors/{connectorId}/authorization-notice` | §2.2 连接器（12） | 授权提示 |
| 10 | GET | `/v1/connectors/{connectorId}/credential-form` | §2.2 连接器（12） | 凭证表单 |
| 11 | GET | `/v1/connectors/{connectorId}/oauth/status` | §2.2 连接器（12） | OAuth 状态 |
| 12 | POST | `/v1/connectors/{connectorId}/oauth/start` | §2.2 连接器（12） | **启动 OAuth** |
| 13 | POST | `/v1/connectors/{connectorId}/device-connect-event` | §2.2 连接器（12） | 设备连接事件 |
| 14 | PUT | `/v1/connectors/{connectorId}/credentials` | §2.2 连接器（12） | 存凭证 |
| 15 | DELETE | `/v1/connectors/{connectorId}/credentials` | §2.2 连接器（12） | 删凭证 |
| 16 | DELETE | `/v1/connectors/{connectorId}/connection` | §2.2 连接器（12） | 断开 |
| 17 | GET | `/api/integrations/v1/providers` | §2.2 连接器（12） | 服务商列表（BFF） |
| 18 | POST | `/api/integrations/v1/connectors/{connectorId}/authorize` | §2.2 连接器（12） | 授权（BFF） |
| 19 | GET | `/v1/channels` | §2.3 渠道（10） | 列表 |
| 20 | POST | `/v1/channels/connect` | §2.3 渠道（10） | 连接 |
| 21 | POST | `/v1/channels/default` | §2.3 渠道（10） | 设默认 |
| 22 | DELETE | `/v1/channels/default` | §2.3 渠道（10） | 取消默认 |
| 23 | DELETE | `/v1/channels/disconnect` | §2.3 渠道（10） | 断开 |
| 24 | POST | `/v1/channels/telegram/connect` | §2.3 渠道（10） | Telegram 连接 |
| 25 | POST | `/v1/channels/telegram/redeem` | §2.3 渠道（10） | Telegram 兑换码 |
| 26 | GET | `/v1/channels/telegram/status` | §2.3 渠道（10） | Telegram 状态 |
| 27 | POST | `/v1/channels/wechat/connect` | §2.3 渠道（10） | 微信连接 |
| 28 | GET | `/v1/channels/wechat/status` | §2.3 渠道（10） | 微信状态 |
| 29 | GET | `/v1/conversations/messages` | §2.4 对话与消息（7） | 消息列表 |
| 30 | GET | `/v1/conversations/messages/{messageId}` | §2.4 对话与消息（7） | 单条 |
| 31 | GET | `/v1/conversations/presentation` | §2.4 对话与消息（7） | **呈现层数据** |
| 32 | PUT | `/v1/conversations/read-position` | §2.4 对话与消息（7） | 阅读位置 |
| 33 | GET | `/v1/conversations/unread-status` | §2.4 对话与消息（7） | 未读状态 |
| 34 | POST | `/v1/messages` | §2.4 对话与消息（7） | 发消息 |
| 35 | POST | `/v1/messages/batch` | §2.4 对话与消息（7） | **批量发消息** |
| 36 | GET | `/v1/tasks/{taskId}` | §2.5 任务与自动化（7） | 任务详情 |
| 37 | GET | `/v1/tasks/templates/types` | §2.5 任务与自动化（7） | 模板类型 |
| 38 | GET | `/v1/tasks/templates/{type}` | §2.5 任务与自动化（7） | 按类型取模板 |
| 39 | GET | `/v1/automations` | §2.5 任务与自动化（7） | 自动化列表 |
| 40 | GET | `/v1/automations/{automationId}` | §2.5 任务与自动化（7） | 单个 |
| 41 | PATCH | `/v1/automations/{automationId}` | §2.5 任务与自动化（7） | 修改 |
| 42 | DELETE | `/v1/automations/{automationId}` | §2.5 任务与自动化（7） | 删除 |
| 43 | GET | `/v1/skills` | §2.6 技能（4） | 列表 |
| 44 | GET | `/v1/skills/{skillName}` | §2.6 技能（4） | 单个 |
| 45 | PATCH | `/v1/skills/{skillName}` | §2.6 技能（4） | 修改 |
| 46 | DELETE | `/v1/skills/{skillName}` | §2.6 技能（4） | 删除 |
| 47 | GET | `/v1/today-pages/latest` | §2.7 今日页与简报（12） | v1 |
| 48 | POST | `/v1/today-pages/send-message` | §2.7 今日页与简报（12） | v1 |
| 49 | PUT | `/v2/today-pages/batches/{batchId}/read` | §2.7 今日页与简报（12） | v2 |
| 50 | GET | `/v3/today/batch` | §2.7 今日页与简报（12） | **v3** |
| 51 | GET | `/v3/today/batch/{batchId}` | §2.7 今日页与简报（12） | v3 |
| 52 | GET | `/v3/today/client-cards/{cardId}/revisions/{dataRevision}` | §2.7 今日页与简报（12） | v3 |
| 53 | GET | `/api/today-pages/v2/briefs/preferences` | §2.7 今日页与简报（12） | BFF |
| 54 | GET | `/api/today-pages/v2/card-feedback/options` | §2.7 今日页与简报（12） | BFF |
| 55 | PUT | `/api/today-pages/v2/briefs?kind=` | §2.7 今日页与简报（12） | BFF；TSV 规整为 {param} |
| 56 | PUT | `/api/today-pages/v2/briefs/{id}/enabled` | §2.7 今日页与简报（12） | **单条开关**；TSV 规整为 {param} |
| 57 | PUT | `/api/today-pages/v2/briefs/{id}/preference` | §2.7 今日页与简报（12） | **单条偏好**；TSV 规整为 {param} |
| 58 | PUT | `/api/today-pages/v2/briefs/{id}/schedule` | §2.7 今日页与简报（12） | **单条定时**；TSV 规整为 {param} |
| 59 | POST | `/v1/cards/{cardId}/submit` | §2.8 卡片与 Live Widget（9） | 提交卡片 |
| 60 | POST | `/v1/cards/{cardId}/connector-auth/start` | §2.8 卡片与 Live Widget（9） | 卡片内授权 |
| 61 | POST | `/v1/cards/{cardId}/connector-auth/authorize` | §2.8 卡片与 Live Widget（9） | 卡片内授权（BFF） |
| 62 | DELETE | `/v1/live-widgets/widgets/{widgetId}` | §2.8 卡片与 Live Widget（9） | 删除 |
| 63 | POST | `/v1/live-widgets/widgets/{widgetId}/regenerate` | §2.8 卡片与 Live Widget（9） | **重新生成** |
| 64 | POST | `/v1/live-widget-automations/create` | §2.8 卡片与 Live Widget（9） | 建自动化 |
| 65 | POST | `/v1/live-widget-automations/plan` | §2.8 卡片与 Live Widget（9） | **规划** |
| 66 | GET | `/v1/live-widget-automations/templates` | §2.8 卡片与 Live Widget（9） | 模板 |
| 67 | GET | `/v1/health/overview` | §2.9 健康（6） |  |
| 68 | GET | `/v1/health/metrics` | §2.9 健康（6） |  |
| 69 | GET | `/v1/health/metric-groups` | §2.9 健康（6） |  |
| 70 | GET | `/v1/health/connectors` | §2.9 健康（6） |  |
| 71 | GET | `/v1/health/html-reports` | §2.9 健康（6） |  |
| 72 | GET | `/v1/health/notes` | §2.9 健康（6） |  |
| 73 | GET | `/v1/file-links` | §2.10 文件（5） |  |
| 74 | DELETE | `/v1/file-links/{id}` | §2.10 文件（5） |  |
| 75 | POST | `/v1/files` | §2.10 文件（5） |  |
| 76 | POST | `/v1/files/{fileId}/versions/{versionId}/links` | §2.10 文件（5） |  |
| 77 | POST | `/v1/files/share-links` | §2.10 文件（5） |  |
| 78 | GET | `/v1/recording-notes` | §2.11 录音与语音（6） |  |
| 79 | GET | `/v1/recording-notes/{recordingId}` | §2.11 录音与语音（6） |  |
| 80 | POST | `/v1/recording-notes/{recordingId}/retry` | §2.11 录音与语音（6） |  |
| 81 | POST | `/v1/recording-notes/{recordingId}/share-link` | §2.11 录音与语音（6） |  |
| 82 | POST | `/v1/voice-captures/{captureId}/segment-batches` | §2.11 录音与语音（6） |  |
| 83 | GET | `/v1/voice-captures/{captureId}/transcripts` | §2.11 录音与语音（6） |  |
| 84 | GET | `/v1/pricing/plans` | §2.12 定价与额度（14） | 套餐列表 |
| 85 | GET | `/v1/pricing/status` | §2.12 定价与额度（14） | 订阅状态 |
| 86 | GET | `/v1/pricing/billing` | §2.12 定价与额度（14） | 账务 |
| 87 | GET | `/v1/pricing/notices` | §2.12 定价与额度（14） | 通知 |
| 88 | POST | `/v1/pricing/notices/ack` | §2.12 定价与额度（14） | 确认通知 |
| 89 | GET | `/v1/pricing/resets` | §2.12 定价与额度（14） | 额度重置 |
| 90 | POST | `/v1/pricing/resets` | §2.12 定价与额度（14） | 用重置 |
| 91 | PUT | `/v1/pricing/model-option` | §2.12 定价与额度（14） | 模型选项 |
| 92 | POST | `/v1/pricing/purchase-intent` | §2.12 定价与额度（14） | 购买意向 |
| 93 | POST | `/v1/pricing/trial/skip` | §2.12 定价与额度（14） | 跳过试用 |
| 94 | GET | `/v1/pricing/live-celebrations` | §2.12 定价与额度（14） | 实时庆祝 |
| 95 | POST | `/v1/pricing/live-celebrations/ack` | §2.12 定价与额度（14） | 确认 |
| 96 | GET | `/v1/pricing/contact-us` | §2.12 定价与额度（14） | 联系销售 |
| 97 | POST | `/v1/pricing/contact-us` | §2.12 定价与额度（14） | 提交咨询 |
| 98 | GET | `/v1/onboarding/v2/steps/init` | §2.13 引导（5） |  |
| 99 | GET | `/v1/onboarding/v2/steps/{step}` | §2.13 引导（5） |  |
| 100 | POST | `/v1/onboarding/v2/steps/{step}` | §2.13 引导（5） |  |
| 101 | POST | `/v1/onboarding/v2/connectors/fast-fetch-results` | §2.13 引导（5） |  |
| 102 | GET | `/v1/onboarding/celebration` | §2.13 引导（5） |  |
| 103 | GET | `/v1/ongoings` | §2.14 进行中的事（Ongoings，5） |  |
| 104 | GET | `/v1/ongoings/{ongoingId}` | §2.14 进行中的事（Ongoings，5） |  |
| 105 | GET | `/v1/ongoings/{ongoingId}/automations` | §2.14 进行中的事（Ongoings，5） |  |
| 106 | GET | `/v1/ongoings/{ongoingId}/history` | §2.14 进行中的事（Ongoings，5） |  |
| 107 | POST | `/v1/ongoings/{ongoingId}/lifecycle` | §2.14 进行中的事（Ongoings，5） |  |
| 108 | POST | `/v1/object-feedbacks` | §2.15 反馈与评分（5） |  |
| 109 | GET | `/v1/object-feedbacks/{feedbackId}` | §2.15 反馈与评分（5） |  |
| 110 | PATCH | `/v1/object-feedbacks/{feedbackId}` | §2.15 反馈与评分（5） |  |
| 111 | GET | `/v1/object-feedbacks/config` | §2.15 反馈与评分（5） |  |
| 112 | POST | `/v1/object-ratings/{ratingId}/submit` | §2.15 反馈与评分（5） |  |
| 113 | GET | `/v1/growth/invitations/config` | §2.16 增长与邀请（3） |  |
| 114 | GET | `/v1/growth/invitations/me/link` | §2.16 增长与邀请（3） |  |
| 115 | POST | `/v1/growth/invitations/me/link` | §2.16 增长与邀请（3） |  |
| 116 | GET | `/v1/devices` | §2.17 设备（2） |  |
| 117 | DELETE | `/v1/devices/{deviceId}` | §2.17 设备（2） |  |
| 118 | GET | `/v1/config` | §2.18 其他（13） | 配置 |
| 119 | GET | `/v1/guides` | §2.18 其他（13） | 引导内容 |
| 120 | GET | `/v1/bff/profile` | §2.18 其他（13） | 画像（v1） |
| 121 | GET | `/v2/bff/profile` | §2.18 其他（13） | **画像（v2）** |
| 122 | PATCH | `/v1/agents/default` | §2.18 其他（13） | Agent 配置 |
| 123 | GET | `/v1/memories/overview` | §2.18 其他（13） | 记忆总览 |
| 124 | GET | `/v1/diaries` | §2.18 其他（13） | 日记 |
| 125 | GET | `/v1/search` | §2.18 其他（13） | 搜索 |
| 126 | GET | `/v1/scheduled-actions` | §2.18 其他（13） | 定时动作 |
| 127 | GET | `/v1/chat-recommendations` | §2.18 其他（13） | 聊天推荐 |
| 128 | GET | `/v1/user-indicators` | §2.18 其他（13） | 用户指标 |
| 129 | POST | `/v1/user-indicators/ack` | §2.18 其他（13） | 确认指标 |
| 130 | GET | `/v1/browser/sessions` | §2.18 其他（13） | 浏览器会话 |
| 131 | GET | `/api/feature-flags` | TSV补·基础设施/开关 | B 直 fetch；**12 册正文未印出** |
| 132 | GET | `/api/public/android-apk-download` | TSV补·公共/下载 | B 直 fetch；**12 册正文未印出** |
| 133 | GET | `/api/public/dingtalk/cli-access-request/{param}` | TSV补·公共/钉钉 | B 直 fetch；原字面量 ${b}；**12 册正文未印出** |
| 134 | POST | `/api/token` | TSV补·认证/Token | B 直 fetch；**12 册正文未印出** |
| 135 | PUT | `/v1/campaign/registration-attribution` | TSV补·增长/投放 | A OpenAPI 客户端；**12 册正文未印出** |
| 136 | POST | `/v1/campaign/registration-source` | TSV补·增长/投放 | A；**12 册正文未印出** |
| 137 | POST | `/v1/client/feedbacks` | TSV补·反馈/客户端 | A；**12 册正文未印出** |
| 138 | POST | `/v1/client/logs` | TSV补·诊断/日志 | A；**12 册正文未印出** |
| 139 | GET | `/v1/ongoing-recommendations` | TSV补·进行中的事/推荐 | A；**12 册正文未印出** |
| 140 | GET | `/v1/phone/calls` | TSV补·电话 | A；**12 册正文未印出** |
| 141 | POST | `/v2/cheers/{cheerId}/read` | TSV补·增长/庆祝 | A；**12 册正文未印出** |

> 表注：① 第 52 行（`GET /v3/today/client-cards/{cardId}/revisions/{dataRevision}`）在 12 册 §2.7 与 §2.8 重复出现，此处只保留一次；② 第 55–58 行 BFF 路径按 12 册原文写（`?kind=`、`{id}`），`api_full.tsv` 规整为 `/api/today-pages/v2/briefs`、`/api/today-pages/v2/briefs/{param}/...`；③ 第 131–141 行是 12 册正文未印出的 11 条（见 §2.4）；④ 完整 141 条另有 security 字段在 `api_full.tsv`（只有 A 类带 security；B 类直接 fetch）。

### 2.2 与 L5b 的 2,657 个 schema 的关系（12 §3）

> 12 §3 box 原文：
> **「必须诚实说清：两者目前无法自动配对。」**
> **路径有了（141 条），schema 有了（2657 个），但它们之间没有显式的映射关系。**
> 原因：这个 api-client **不做 schema 校验**——方法体里只有 `url` / `security` / `headers`，没有 `.parse()` 或 `.safeParse()`。zod schema 是**类型生成物**，用于编译期类型检查，运行时被剥离了。

**三条推断路径（都是 B 级，12 §3.1）**

| 方法 | 依据 | 信度 |
|---|---|---|
| 字段特征匹配 | schema 字段名含 `amountMicroUsd` → 对应 `/v1/pricing/*`；`recordingId` → `/v1/recording-notes/*` | 中 |
| 枚举值交叉 | `accessPhase` 的 14 个取值 ↔ `/v1/pricing/status` 的响应 | 中高 |
| 顺序对齐 | zod 对象出现顺序＝OpenAPI 生成顺序，与 api-client 方法顺序有一定对应 | 低 |

**已确认的一处配对（12 §3.2）**：`PATCH /v1/automations/{automationId}` ↔ zod 变量 `r = enum([queued,pending,planning,running,pending_user_answer,completed,failed,stopped])`（任务状态，出现在任务/自动化相关响应里）——注意这仍是"域内合理"，不是接口级确证。

### 2.3 新发现：三层 API 与多版本并存（12 §4）

| 层 | 前缀 | 数量 | 作用 |
|---|---|---|---|
| 服务端直连 | `/v1/` `/v2/` `/v3/` | ~110 | 直打 `api.todayai.cn`，Bearer 认证 |
| BFF 代理 | `/api/` | ~28 | Next.js 路由，转发+加工 |
| TCK 专用 | `/__tck/` | 3 | 卡片包上传与分发 |

**同一功能多版本共存（迁移中实证，12 §4.2）**

```
今日页：/v1/today-pages/latest ← 最老；/v2/today-pages/batches/x/read；/v3/today/batch ← 最新；/api/today-pages/v2/briefs/... ← BFF 转发层
画像：  /v1/bff/profile；/v2/bff/profile ← 新
```

> "四套路径指向同一件事，全部保留……这与 L5b 发现的「camelCase 与 snake_case 并存」是同一个现象——**活系统的迁移痕迹**。"（12 §4.2）

### 2.4 本次对账：141 vs 正文 131（重要）

**事实链**：
1. `api_full.tsv` 共 141 条（表头+141 行），method 分布 74/44/9/9/5，与 12 册首页卡片完全一致；唯一路径 129 亦一致。
2. 12 册正文 §2.1–§2.18 表格逐行相加 = **131 行**；其中 `GET /v3/today/client-cards/{cardId}/revisions/{dataRevision}` 在 §2.7 与 §2.8 各出现一次 ⇒ **130 条唯一契约**。
3. 与 TSV 差集：
   - **11 条正文未印出**（全部在 TSV 中，证据等级 A）：`GET /api/feature-flags`、`GET /api/public/android-apk-download`、`GET /api/public/dingtalk/cli-access-request/{param}`、`POST /api/token`、`PUT /v1/campaign/registration-attribution`、`POST /v1/campaign/registration-source`、`POST /v1/client/feedbacks`、`POST /v1/client/logs`、`GET /v1/ongoing-recommendations`、`GET /v1/phone/calls`、`POST /v2/cheers/{cheerId}/read`。
   - **4 条 BFF 只是占位符口径不同**（同一接口）：`PUT /api/today-pages/v2/briefs?kind=` ↔ TSV `/api/today-pages/v2/briefs`；`.../briefs/{id}/enabled|preference|schedule` ↔ TSV `.../briefs/{param}/...`。
4. 结论：**141 是真值（method+path），12 册正文是 130 条的不完全展开**。抄 API 清单必须用 `api_full.tsv`，不能只用 H5 表。11 条缺口以基础设施/公共/客户端日志/活动增长类为主，容易被误认为"产品没有这些接口"。

### 2.5 未闭合项（12 §5）

| # | 项 | 状态 |
|---|---|---|
| 1 | 路径总数：本册 141 vs 老二报告 375 | 差距 234——老二扫的是运行时流量，含动态拼接路径；静态代码只能看到字面量 |
| 2 | 请求体/响应体 ↔ schema 配对 | 未建立——需推断，非确证 |
| 3 | 导出符号语义名（`Yr`/`rn`/`KP`） | 不可得——压缩器抹掉 |
| 4 | 动态拼接的路径（如 `/v1/${resource}/${id}`） | 部分——只在 `scan_paths` 的 634 条里 |
| 5 | WebSocket / SSE 端点 | 部分——`/api/ws/ws-ticket` 已知，事件流未展开 |

---

## 3. Schema 绑定为什么失败（作者结论原文）

### 3.1 作者结论（13 §0，原文）

> **「API 路径 ↔ 具体 schema」的精确绑定，用现有材料做不出高置信度结果。**
>
> 原因不是方法不对，是**材料缺一个必要环节**：api-client 运行时不做 schema 校验，zod 是编译期类型产物，运行时被剥离。**两者之间原本的绑定关系在编译时就被抹掉了。**
>
> 可做的是**域级归类**：把 2657 个对象按业务域分组，再把 141 条路径按域分组。**域对域有把握，点到点没有。**

（13 首页 box；同结论见 12 §3 与 11 §1.1、§16。）

### 3.2 绑定实验：做了什么、得到什么（13 §1）

**方法（13 §1.1，原文五步）**

```
① 为每个 object 收集全部字段名（含嵌套，最深 10 层）
② 建立 20 个业务域的关键词表（强特征 + 弱特征两级）
③ 对每条 API 路径，从路径段提取所属域
④ 对该域的每个 object，按字段命中打分
⑤ 取 top-3 作为候选
```

**结果（13 §1.2；本次用 `api_schema_bind.tsv` 复核，逐项一致）**

| 指标 | 值 | 说明 |
|---|---|---|
| 参与匹配的 API | 141 | 排除 `/_next` 静态 |
| 有强匹配（score≥20） | **68（48%）** | 域内找到候选 |
| 高置信（score≥40） | **1（0.7%）** | 几乎不可用 |
| 无匹配 | 73（52%） | 路径域不在词表，或对象无特征 |

**唯一的高置信样本（13 §1.3）**

```
POST /v1/recording-notes/{recordingId}/share-link
  → obj@186105   score 46
  命中字段: fileId, versionId, mimeType, path, transcript
// 合理：录音分享要生成文件，所以同时有录音和文件的字段
```

> **本次复核**：pos 186105 根对象只有 3 个字段（`id, type, uploadedFile`），`uploadedFile` 嵌套含 `path, mimeType`，但**不含 `fileId/versionId/transcript`**；说明这唯一"高置信"也是聚合多个嵌套结构后的弱匹配。这进一步支持作者"点到点没有"的结论。

### 3.3 三条失败原因（13 §1.4，作者原文）

**① 字段名高度通用化**

```
高频字段（前 10）:
  id (463x) · message (345x) · data (320x) · code (310x)
  status (305x) · success (279x) · source (228x)
  type (202x) · title (187x) · hasMore (177x)
```

> "这些字段出现在几乎所有对象里，**不携带任何域信息**。真正的指纹字段（如 `amountMicroUsd`）出现次数大多只有 1-3 次。"

**② 2657 个对象里，大量是内部系统**

| 类别 | 对象数 | 指纹字段 |
|---|---|---|
| 内部 QA / 评测 | 70 | `evalCaseId` `baselineRunId` `regressionRunId` `pendingTriage` `badCaseDecision` |
| 审核 / 修订 | 40 | `suggestionRevisionId` `finalRevisionId` `reviewRequired` `overrideActor` |
| 推送判断 | 18 | `router` `assessments` `evidences` `actOutcome` `quarantineCode` |

> "**这是一份完整的内部工程治理 schema，不只是一份 C 端 API spec。**"

**③ zod 文件是按 spec 顺序生成的，不是按接口分组**

> "对象位置（`pos`）从 72 到 300 万，线性递增。这说明它是一次性从 OpenAPI spec 展开的**扁平列表**，没有保留「哪个接口用哪个 schema」的层级。"

### 3.4 为什么不能改走运行时抓包（13 §3）

> **如果要做接口级绑定，唯一可行的方法是运行时抓取：**
> 启动客户端 → 拦截 HTTPS 流量 → 记录 (method, path, requestBody, responseBody) → 用 responseBody 的字段集合去匹配 2657 个 object → field 完全一致即为确证绑定。
>
> **但这条路当前走不通**：L6 已确认客户端用 `--disable-features=NetworkServiceSandbox,LocalNetworkAccessChecks` + Electron 层硬编码 proxy bypass，**所有 HTTP(S) 代理失效**。老二当时 `mitmdump` 抓不到东西就是这个原因。

### 3.5 作者给的替代路径（13 §3.1、§3.2）

| 路径 | 可行性 | 产出 |
|---|---|---|
| A. 从 `packages_api-client` 的 360 KB chunk 里找函数级绑定 | 中 | 如果 generator 把 path 和 schema 放在同一函数里，能直接读出来 |
| B. 用模块特征表反查（`module_features.tsv`：2,755 模块 / 102 带 API 路径 / 386 带事件名） | 中高 | 102 个模块带 API 路径，从这些模块提取它们引用的 zod 符号 |
| C. 运行时抓包 | 低（代理被封） | 需要绕过 NetworkServiceSandbox |

> "**A 和 B 是下一步该做的**。B 尤其有希望：我们已经知道哪个模块调用哪条 API，只要看那个模块里 `a.i()` 引用了哪些模块，再查那些模块是不是 schema 定义，就能建立「API → schema」的间接绑定。"（13 §3.2）

### 3.6 作者对"正确做法"的最终口径（00 §3.2，同交付包补充证据）

> **不要试图去找这个绑定。** 已经验证过：api-client 的方法体只有 `url`/`security`/`headers`，没有 `.parse()`。141 条路径里只有 68 条能找到域内候选，高置信的只有 1 条。
>
> **正确做法**：按业务域手工配对。字段一样的就是一对，这是可控的工作量（约 2 天）。

### 3.7 失败结论的完整因果链（汇总）

```
OpenAPI spec
  → 生成 zod（编译期类型；运行时被剥离）            ← 绑定信息在此丢失（12 §3）
  → 同时生成 api-client（只保留 url/security/headers，无 .parse）
  → 压缩器抹掉所有 schema 名与导出符号名（11 §1.1、12 §1.2）
  → 尝试静态绑定：字段名太通用 + 对象大量内部系统 + 按 spec 扁平顺序（13 §1.4）
  → 141 条里高置信 1 条（0.7%）（13 §1.2）
  → 运行时抓包被 NetworkServiceSandbox + proxy bypass 封死（13 §3）
  → 结论：接口级绑定做不出，只能按域手工配对（约 2 天）（00 §3.2）
```

---

## 4. 哪些能抄、哪些不能抄

> 口径来源：11 §16、12 §3/§5、13 §1–3，并以交付包《00_交付说明与技术交底》§03"抄与不抄核心矩阵"作交叉印证。

### 4.1 能照抄（A 级，直接复用）

| 资产 | 具体内容 | 抄自哪里 | 依据 |
|---|---|---|---|
| **数据模型字段定义** | 2,657 对象 / 22,012 行字段（含嵌套）/ 1,736 枚举：类型、必填性、可选、约束（min/max/gte/lte/regex）、枚举值 | `02_核心数据/zod_full.json`（6.44 MB）；H5 11 册作索引 | 11 §1–2、§15；00 §3.2"2,657 个 schema 的字段定义可抄" |
| **API 路径 + method + security** | 141 条（74/44/9/9/5），129 唯一路径；A 类带 `security:[{scheme:"bearer",type:"http"}]`；B 类为直 fetch | `02_核心数据/api_full.tsv`；12 册作索引 | 12 §1–2；00 §3.1"路径+method+security 声明"（"只有路径，没有请求/响应体"） |
| **响应包络** | 标准成功（4 字段）/带 info（5 字段）/错误（5 字段，含 retryAfterMs 与 retry_after_ms 双写） | 11 §3 | 11 §3 |
| **分页/幂等/限流约定** | 游标 `{nextCursor,hasMore}`、新旧双写、`{items,paging}`、`Idempotency-Key`（26 接口）、`retryAfterMs` 上限 2^53-1 | 11 §14 | 11 §14 |
| **状态机/枚举** | 28 组状态机全表（任务 8 态、行动 9 态、访问 14 阶段、套餐 13、健康 8/9/3、画像 7、反馈三维…） | 11 §13（逐条见 §1.10） | 11 §13 |
| **判断管道"数据结构"** | event 23、router 3、mergeTarget 9、assessments 5、bundles 5、delivery 7、plannedRelay 3、feedback 双阶段、decisionTask 24、summary | 11 §5（逐字段见 §1.2） | 11 §5；00 §3.2"数据结构可抄"（明确列出 5 条） |
| **健康指标元数据 schema** | 21 字段、8 数据域、9 shape、3 实现状态、HRV(RMSSD/SDNN, ≤14 晚) | 11 §9 | 11 §9 |
| **连接器体系** | 定义 24 字段、6 个连接标志、6 种 authMethod、绑定 3 字段、任务推荐实际 9 连接器 | 11 §10、§7.3 | 11 §10 |
| **套餐/额度/定价/模型选择** | 13 套餐、14 访问阶段、microUSD、12 额度事件、14 定价展示面、5 模型枚举 | 11 §11 | 11 §11 |
| **引导 12 步顺序** | user-name→…→plan-selection | 11 §12 | 11 §12 |
| **域级归类结果** | 141 条 API × top-3 候选对象 + 分数 + 命中字段（`api_schema_bind.tsv`）；590/2657 对象可归域（22%）清单 | `api_schema_bind.tsv`；13 §2 | 13 §1–2（注意：该分类是 B 级推断） |
| **API 分层事实** | v1/v2/v3+BFF+TCK 并存；baseUrl `api.todayai.cn`；全局 bearer；客户端**不做** schema 校验；三层调用链实证（客户端 240830→BFF 156313→服务端） | 12 §1.2、§4；13 §4 | 12、13 |

### 4.2 半抄（骨架照抄，逻辑/绑定自己写）

| 资产 | 能抄的部分 | 必须自己做的部分 | 依据 |
|---|---|---|---|
| **数据模型整体** | 字段定义（名称/类型/约束/枚举） | **接口↔schema 绑定**；对象语义名；域归类 | 11 §1.1、§16 #1/#2；12 §3；13 §0 |
| **判断管道** | 数据结构（event/router/assessments/actOutcome/delivery/feedback 双阶段…） | **判定逻辑本身**（什么算重要、何时该推、何时该沉默）；router 阈值/prompt/selectionStrategy 算法 | 11 §5；00 §3.2 |
| **健康体系** | 指标元数据 schema + 8 域/9 shape/3 状态 + HRV 参数 | **171 个指标本体清单**（运行时返回）；健康域对象归类（13 册健康域 0 个可识别） | 11 §9、§16 #7；13 §2 |
| **记忆体系** | Memory 条目 20 字段 + 7 种 profileMode + 5 段结构 | 记忆抽取规则、长期/短期分界、反思 prompt（服务端） | 11 §8；00 §3.3 |
| **运营看板/反馈统计** | summary 的 5 组语义 + feedback 三维计数结构 | 册中是缩写，完整结构需从 `zod_full.json` 提取（summary 实为 12 字段） | 11 §5.11/§5.12；本次复核 |
| **反馈与工单状态机** | 28 组状态表中的 4 组（feedback 分类 4、严重度 P0–P3、工单状态 7、工单来源 3） | **无对应 schema 展开**，需回原始数据或自行定义 | 11 §13（见 §5） |
| **API 契约** | method+path+security | **请求体/响应体**；导出符号语义；动态拼接路径；WS/SSE 事件流 | 12 §3、§5；00 §3.1 |

### 4.3 不能抄（材料里没有 / 服务端）

| 项 | 为什么拿不到 | 依据 |
|---|---|---|
| 简报筛选算法（router 判定） | 判定阈值与模型在服务端 | 00 §0.2/§3.3；11 §16 #5（reasonCode 仅自由 string max128，无枚举） |
| 记忆抽取 | 抽取规则、长短期分界、反思 prompt 全在服务端 | 00 §0.2/§3.3 |
| 卡片生成 | 生成 prompt 与模板选择逻辑在服务端；只能抄 .tckb 包格式与渲染运行时 | 00 §3.3 |
| 任务编排 | 多步任务拆分、失败重试、步骤间传值在云端调度层 | 00 §3.3 |
| Prompt 组装 | `staticSectionIds` 只有 ID，正文在服务端 | 11 §16 #6；00 §0.2 |
| 请求体/响应体 | api-client 方法体只有 url/security/headers；12 册口径"只有路径，没有请求/响应体" | 12 §1.2、§3；00 §3.1 |
| anchor 的具体定义 | 只有 4 个计数，anchor 本身 schema 未单独定义 | 11 §16 #4 |
| 错误码全量字典 | 只抓到 4 域 8 码 | 11 §3.4、§16 #3 |
| 导出符号语义名 | 压缩器抹掉（`Yr`/`rn`/`KP`） | 12 §1.2、§5 #3 |
| 2,657 对象的语义名 | 匿名 schema，名字材料里不存在 | 11 §1.1、§16 #2 |
| 269 处 `z.unknown()` 的实际结构 | schema 层面就是任意值，可能服务端动态定义 | 11 §16 #8 |
| 运行时抓包绑定 | NetworkServiceSandbox + proxy bypass 使所有 HTTP(S) 代理失效 | 13 §3 |
| 375 条运行时路径 | 静态代码只见字面量，与 141 差 234 | 12 §5 #1 |
| 健康指标本体（171 个） | 有元数据 schema，指标本体在运行时返回 | 11 §16 #7 |

### 4.4 抄用建议（按证据优先级）

1. **字段一律抄 JSON，不抄 H5 摘要**：`zod_full.json` 是唯一完整源；H5 11 册有缩写（`{ … }`）且 §2.1/§2.2 统计表有口径问题（见 §5）。可用本次"逐模型核对表"（§1.13）验证抄写完整性。
2. **API 清单抄 TSV，不抄 H5 表**：`api_full.tsv` 141 条；H5 12 册正文只有 130 条唯一契约。BFF 4 条注意 `{id}` vs `{param}` 归一口径。
3. **绑定不要花时间找**：按域手工配对（作者估约 2 天）；从 `api_schema_bind.tsv` 的 top-3 候选与域名提示起步；高频域优先：pricing 14、connector 10+2、channel 10、brief 8、file 7、growth 6、rating 6、conversation 6（本次按 TSV domains 列统计）。
4. **判断层从第一天就是自己的**：只抄数据结构（11 §5），判定逻辑用自家 Tomorrow 方案替换（00 §4 顺序：管道照抄、判断层自建）。
5. **验收口径**：字段层 100%、路径层 40%、服务端实现层 0%（11 §16 末 box）；不要向业务承诺"141 条即全量 API"（12 §5 #1）。
6. **不要抄"名字"**：所有非文档标注的对象名都是推断；我们自己的实现应使用自建命名，仅以字段集合对齐。

---

## 5. 内部不一致与坑（本次复核，引用前必看）

| # | 位置 | 现象 | 处理建议 |
|---|---|---|---|
| 1 | 12 首页卡片 vs §2 | 声称 141 条，正文表格合计 131 行（含 1 行重复）⇒ 130 条唯一 | 以 `api_full.tsv` 141 为准；缺的 11 条见 §2.4 |
| 2 | 12 §2.8 | 标题"卡片与 Live Widget（9）"、实列亦为 9 行，但其中 `client-cards revisions` 与 §2.7 末行**同一契约重复**（全册因此 131 行→130 条唯一） | 该域唯一 8 条；全局按 130 条计 |
| 3 | 12 §4.1 | "BFF `/api/` ~28"与清单中 /api 路径数不符（清单仅 12 条 /api 前缀） | ~28 是 634 条路径字面量口径，不是契约口径 |
| 4 | 11 §2.1 | 字段数分布合计 473+612+358+451+258+577+112+16=**2,857 ≠ 2,657**；6–10/11–19/20+ 三档与 `zod_full.json` 复算不符（原始为 353/135/17） | 以 `zod_full.json` 复算为准（本次） |
| 5 | 11 §2.2 | 类型分布合计 **11,500 ≠ 22,012**；与 `zod_full.json` 递归复算差异大（本次复算：string 8,918 / enum 3,015 / object 1,865 / int 1,496 / array 1,458…） | 该表只能定性参考；字段类型以 JSON 为准 |
| 6 | 11 §2.3 vs 原始 JSON | 重复签名计数有偏差：188 vs JSON 顶层 181；81 vs 80；45 vs 42；43/39/34/24(kind,value)/19(Idempotency-Key) 可对上；建议-终稿 6 字段简写与问卷题目签名在顶层 JSON 中无同签名命中（原文可能按嵌套/变体计） | 引用时写"≈"或直接写 JSON 复算值 |
| 7 | 11 §9.5 | 标题"健康数据域（15 类）"，枚举只有 **14 个值** | 按 14 个值抄 |
| 8 | 11 §11.5 | 标题"二十二个定价展示面"，枚举只有 **14 个值**（§13 状态表写"14+"，与枚举一致） | 按 14 个值抄 |
| 9 | 11 §13 | "反馈分类/严重度/工单状态/工单来源"4 组状态只有表、无 schema 展开 | 抄状态值可以，抄结构需另找来源或自定 |
| 10 | 11 §5.11/§5.12 | 用 `{total, completed, failed}`、`…` 缩写；summary 真实对象 12 字段、今日页 6 个 stage 对象均被省略 | 从 `zod_full.json` 补全 |
| 11 | 11 §16 #1 | "API 路径未拿到·这份文件 0 个路径字面量"——**只对 zod 文件成立**，已被 12 册推翻 | 引用时以 12 册为准（12 首页 box 明确修正） |
| 12 | 13 §2 表 | "占比"列全空；`classify_objs.txt` 未随包（02_核心数据 中无此文件） | 只能引用 590/2067 数字，无法复核分类明细 |
| 13 | 13 §1.3 | 唯一高置信样本根对象实为 3 字段（id/type/uploadedFile），命中字段来自嵌套聚合 | "高置信"实为弱匹配；结论更支持作者 |
| 14 | 11 总账 vs `zod_full.json` | 11 称 22,012 字段行；JSON `stats.totalFields` 只有 10,759（顶层口径）；本次递归复算 **22,011**（含嵌套） | 22,012 是含嵌套口径，差 1 可接受；引用时注明口径 |
| 15 | 11 §16 末 | 完备度修订：schema 层 100%、路径层 40%、服务端实现层 0%，综合 91% | 引用 91% 时须同时给出三层分解，避免误读 |
| 16 | 11 §10.1 | 标题"五个独立的连接标志"，表实际 6 行（connectable/connected/oauthConnected/managedConnected/deviceConnected/isOnline） | 按 6 个标志抄 |

---

## 附录 A：11 册 §16 未闭合项（9 条原文）

| # | 项 | 状态 | 原因 |
|---|---|---|---|
| 1 | API 路径未拿到 | 缺（已被 12 册修正） | 这份文件 0 个路径字面量，只有 schema |
| 2 | 对象名称（语义名） | 推断 | 压缩器抹掉所有名字，只有 30 余符号映射 |
| 3 | 错误码全量字典 | 缺 | 只抓到 4 个域 8 个码，未见全量 |
| 4 | `anchor` 的具体定义 | 部分 | 有 4 个计数，但 anchor 本身 schema 未单独定义 |
| 5 | `router.reasonCode` 取值 | 缺 | 自由 string（max 128），无枚举约束 |
| 6 | 模型 prompt 正文 | 缺 | `staticSectionIds` 只有 ID，正文在服务端 |
| 7 | 171 个健康指标完整清单 | 部分 | 有元数据 schema，指标本体运行时返回 |
| 8 | `z.unknown()` 的 269 处实际结构 | 缺 | schema 层面任意值，可能服务端动态定义 |
| 9 | 写入型接口的请求体 | 部分 | 响应体清晰，请求体需按路径配对 |

**L5 完备度修订（11 §16 末）**：原册 76% → 本册 91%；分解：schema 层 **100%**（2657 对象/22012 字段/1736 枚举，零跳过）、路径层 **40%**（本文件不提供，需另配）、服务端实现层 **0%**（不在客户端代码里，永远拿不到）。综合 91% 是按 schema 层权重更高算的。

## 附录 B：13 册 §4 本轮其他产出（可直接用）

| 产出 | 内容 | 状态 |
|---|---|---|
| 1.26.0 双包全解 | app.asar 1,892 文件 / 39.62 MB；prod.asar 3,932 文件 / 59.06 MB；零失败 | ✅ |
| 路由依赖树 | 128 路由 → chunk 列表 + 主模块 ID | ✅ |
| 模块特征表 | 2,755 模块 · 102 带 API 路径 · 386 带事件名 | ✅ |
| 三层调用链实证 | 客户端 240830 → BFF 156313 → 服务端 | ✅ |
| 工程规格书 | 17 章 / 292 行表格 / 60 KB | ✅ |
| Schema 接口级绑定 | — | ❌ 材料限制 |

## 附录 C：相关原始数据文件（02_核心数据/）

| 文件 | 体积 | 内容 |
|---|---|---|
| `zod_full.json` | 6.44 MB | 2,657 对象 + 305 变量 + 1,736 枚举，含嵌套（`objects[].fields` 递归） |
| `api_full.tsv` | 18.3 KB | 141 条契约：method/path/style/files/raws |
| `api_paths.csv` | 135 KB | 634 条路径字面量（含静态资源） |
| `api_schema_bind.tsv` | 11.1 KB | 141 API × top-3 候选对象 + 分数 + 命中字段 |
| `route_chunks.tsv` | 163 KB | 128 路由 → chunk 依赖 |
| `chunk_graph.tsv` | 175 KB | 2,755 模块依赖图 |
| `all_i18n_keys.tsv` / `i18n_zh.json` | 51 KB / 97 KB | 1,775 文案 key / 1,740 条中文全文 |

> 11 册 §15 提到的 `zod_fields.csv` / `zod_objects.csv` / `zod_enums.csv` / `zod_stats.json` **未随交付包**（02_核心数据 中没有）；对应信息可从 `zod_full.json` 重新导出。

---

**报告完**｜读取范围：11、12、13 三册全文（HTML 逐节，含表/代码块/box），外加 00 册 §0/§3 作为"抄与不抄"交叉印证、02_核心数据 原始文件用于复核｜复核脚本与中间转换文件在 `C:\todaycap\tmp-l5\`｜本报告只陈述材料与复核结果，不替代产品决策。
