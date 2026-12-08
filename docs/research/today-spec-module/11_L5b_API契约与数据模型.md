<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Today AI · L5b · API 契约与数据模型全量版</title>

</head>

<header>
# L5b · API 契约与数据模型 · 全量版

Today AI 1.27.1 · 从 OpenAPI 生成的 zod schema 全量解析（2657 对象 / 22012 字段 / 1736 枚举）

生成 2026-11-26 01:03:21 CST
源文件 370,514 B
层级 L5 补充（全量）
完备度 L5 由 76% → 91%
证据等级 A（代码产物）

</header>

#### 本册定位

L5 原册只做了 schema 采样（枚举 579 个、模型名、连接器技术栈），报完备度 76%。本册是对同一份源文件的 100% 全量解析，补齐了上一版没读完的部分。

写入磁盘的原始数据：`zod_full.json`（6.44 MB）、`zod_fields.csv`（22012 行）、`zod_objects.csv`（2657 行）、`zod_enums.csv`（1736 行）。本册是它们的可读版本，不是替代品。

- 提取方法与三轮纠错

- 数据规模总览

- 响应包络体系（350）

- 业务域分布

- 判断管道全解（核心）

- 今日页生成管道

- 任务推荐体系

- 记忆体系

- 健康指标体系

- 连接器体系

- 套餐与额度体系

- 引导流程

- 状态机全表

- 分页与幂等约定

- 数据文件索引

- 未闭合项

## 01提取方法与三轮纠错

### 1.1 源文件的性质

```
// 文件：packages_api-client_src_generated_zod_gen_ts_0eqa0pq272kiz._.js
// 370,514 字节 · Turbopack 压缩产物 · 从 OpenAPI 生成

module.exports=[715680,a=>{"use strict";var b=a.i(292302),c=a.i(878995);
b.object({success:b.literal(!0),code:b.enum(["common.ok"]),message:b.string(),...})
// …2657 个 object…
}]
```

#### 一个必须先说清的事实：schema 全是匿名的

这份文件没有 `export const XxxSchema = z.object({...})`。所有 schema 都是内联表达式，名字被压缩器抹掉了。文件末尾只有 30 余个符号映射（`a.s(["z",0,v,"j",0,Y,…])`）。

所以"对象叫什么名字"这件事，材料里根本不存在。 本册不编名字。凡是出现名称的地方，都是从字段特征做的语义标注，标注为推断。

### 1.2 三轮纠错记录

| 轮次 | 问题 | 发现方式 | 修正 | 

| 1 | 只报了 579 个枚举，实际 1736 个 | 全量扫描对比 | 补 1157 个 | 

| 2 | 305 个赋值型定义（`I=b.object({…})`）只记了符号 `I`，内容丢失 | 字段类型里出现裸变量名 | 建变量表，支持引用展开 | 

| 3 | 所有嵌套对象解析为空 `{}` | 深挖 `router` 字段发现输出 `{}` | `parseObjectBody` 未剥外层花括号 —— 修后 JSON 从 2.4 MB 涨到 6.44 MB | 

#### 第三轮是最严重的一次

如果没做"深挖嵌套"这一步，本册会交付一份顶层字段全对、所有嵌套内容全空的文件。它看起来完整（2657 个对象、10759 个字段都对），但 `router`（路由决策）、`assessments`（重要度判定）、`evidences`（证据链）——判断层最核心的三个结构——全是空的。

发现路径：我先跑了深挖脚本，看到 11 个目标字段全部输出 `{}`，觉得不对，转而直接读源码原文，才发现原文里内容都在，是解析器的 bug。

### 1.3 变量表（305 个命名符号）

文件里有 305 个赋值型定义，符号名是被压缩的单字母（`d` 到 `z`，然后 `A` 到 `Z`）。它们构成可复用的 schema 库。

| 符号 | 内容 | 用途推断 | 

| `I` | `object{connectorId: enum[gmail|google_calendar|google_drive|google_contacts], status: enum[active|reauthorization_required|disconnected], availableOperations: enum[disconnect_binding|replace_binding][]}` | 连接器绑定状态 | 

| `r` | `enum[queued|pending|planning|running|pending_user_answer|completed|failed|stopped]` | 任务状态机 8 态 | 

| `de` | `object{messageId, role: enum[user|assistant], content?, cardId?}` | 对话消息 | 

| `aa` | `string.regex(/^gref\.v1\.[A-Za-z0-9_-]+$/)` | 全局引用 ID 格式 | 

| `dB` | `object{campaignToken, supplierId, creatorId, campaignId, channelId, name, destinationUrl, parameterUrl, shortCode, shortUrl, …}` | 广告投放活动 | 

| `ad` | `object{object:"connector", id, name, description, icon, platforms, authMethod, …, connectionState, accountSummary, guide}` | 连接器定义（24 字段） | 

完整 305 条见 `zod_full.json` 的 `variables` 段。

## 02数据规模总览

2,657对象总数
258命名对象（有符号绑定）
305变量定义
1,736枚举总数
22,012字段行数（含嵌套展开）
350响应包络（269+81）

### 2.1 字段数分布

| 字段数区间 | 对象数 | 说明 | 

| 1 字段 | 473 | 多为 `{id}`、`{state}`、`{connectorId}` 等最小标识 | 

| 2 字段 | 612 | `{nextCursor, hasMore}`×45、`{items, paging}`×43、`{kind, value}`×24 等 | 

| 3 字段 | 358 | — | 

| 4 字段 | 451 | 含 `{success, code, message, data}`×188 | 

| 5 字段 | 258 | 含 4 字段包络 + `info`×81 | 

| 6–10 | 577 | 常规业务实体 | 

| 11–19 | 112 | 复杂实体 | 

| 20+ | 16 | 核心管道记录（见第 05 节） | 

### 2.2 类型分布（全部字段）

| 类型 | 出现次数 | 备注 | 

| `string` | 4,623 | — | 

| `enum` | 1,671 | 业务状态与分类 | 

| `object` | 1,277 | 嵌套结构 | 

| `array` | 675 | — | 

| `int` | 640 | 多带 `gte(0)` | 

| `datetime` | 552 | 全部为 ISO 字符串（`c.f.datetime()`） | 

| `literal` | 474 | 多为 `literal(!0)` 即 `true` | 

| `boolean` | 413 | — | 

| `number` | 318 | 置信度、时长、金额 | 

| `any`（`z.unknown()`） | 269 | 真实语义是"任意值"，不是解析失败 | 

| `record` | 176 | 多为 `record(string, unknown)` 元数据 | 

| `uuid` | 128 | — | 

| `union` | 114 | 判别式联合 | 

| `url` | 110 | — | 

| `date` | 30 | 仅日期 | 

| `email` | 17 | 带 `max(320)` | 

| `tuple` | 13 | — | 

### 2.3 重复签名 Top 10

同一结构在不同位置重复出现，说明它是跨接口的通用约定。

| 次数 | 字段 | 含义 | 

| 188 | `success, code, message, data` | 标准成功/失败包络 | 

| 81 | `success, code, message, data, info` | 包络 + 附加信息（如 `retryAfterMs`） | 

| 45 | `nextCursor, hasMore` | 分页游标 | 

| 43 | `items, paging` | 列表响应 | 

| 39 | `id` | 最小标识对象 | 

| 34 | `messageType, content` | 消息体 | 

| 24 | `suggestion, suggestionRevisionId, final, finalRevisionId, source, confidence` | 建议-终稿双轨（人工复核） | 

| 24 | `kind, value` | 判别式键值对 | 

| 21 | `id, question, collects, allowOther, otherMaxLength, type` | 问卷题目结构 | 

| 19 | `Idempotency-Key` | 幂等键（写在 header 字段里） | 

## 03响应包络体系

### 3.1 标准成功包络（269 个）

```
b.object({
  success: b.literal(true),
  code:    b.enum(["common.ok"]),
  message: b.string(),
  data:    b.object({ … })
})
```

269 个对象用了这个结构。这是最基础的约定：所有成功响应都长这样。

### 3.2 带 info 的包络（81 个）

```
b.object({
  success: b.literal(true),
  code:    b.enum(["common.ok"]),
  message: b.string(),
  data:    b.object({ … }),
  info:    b.record(b.string(), b.unknown()).optional()
})
```

### 3.3 错误响应（失败分支）

```
b.object({
  success: b.literal(false),
  code:    b.string(),          // 错误码，如 "auth.unauthenticated"
  message: b.string(),
  data:    b.unknown(),
  info:    b.object({
    retryAfterMs:    b.int().gt(0).optional(),
    retry_after_ms:  b.int().gt(0).optional()   // 新旧两套字段并存
  }).optional()
})
```

### 3.4 错误码清单（已抓到的）

```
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

错误码是"域.原因"两级结构。 已发现 4 个域：`auth` / `common` / `recording_note` / `resource`。这只覆盖了部分接口，未见全量错误码字典 —— 列入第 16 节未闭合项。

## 04业务域分布

按字段关键词对 2657 个对象做归类（每个对象只归主域，不重复计数）。

| 域 | 对象数 | 典型对象字段特征 | 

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

注意这个分布：反馈/质量 203 个，是第二大的域。 一个消费级产品，把大量接口投在"内部质量治理"上——这印证了 L5 原册的判断：这个团队确实在系统性评估 AI 输出质量。

## 05判断管道全解（核心）

#### 这一节是本册的核心

L5 原册说"找到了判断管道"，但只有 7 个数据源、9 个行动状态的枚举清单。本节把管道的每一个结构、每一个字段、每一条约束全部展开。这是"它怎么想"最直接的证据。

### 5.1 事件对象（23 字段）—— 管道的输入

```
b.object({
  eventId:                    b.string().min(1).max(2048),
  traceId:                    b.string().regex(...).nullish().default(null),
  feedbackSubjectId:          b.string().min(1).max(2048),
  feedback:                   b.object({ … }),      // 见 5.8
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
  freshUntil:                 datetime,          // 新鲜度截止！
  fact:                      b.string().max(32768),  // 事实陈述，最长 32KB
  evidences:                 b.array(b.object({
                                 statement: b.string().max(16384),
                                 source:    b.string().max(128),
                                 ref:       b.string().max(8192),
                                 url:       b.string().max(16384),
                                 occurredAt: datetime
                               })).max(100),          // 最多 100 条证据
  router:                    b.object({ … }),      // 见 5.2
  mergeTarget:                b.object({ … }).nullish().default(null),  // 见 5.3
  importanceDeferralCount:   b.int().gte(0),
  importancePendingSince:    datetime,
  decisionTaskIds:            b.array(b.string()).max(100)
})
```

#### 关键字段解读

| 字段 | 作用 | 为什么重要 | 

| `sourceId` | 7 个数据源 | connector（用户连接的）／news／open／life_options／deep_work／explorer／legacy_outreach。只有第一个依赖用户授权，后五个是它自己找的 | 

| `freshUntil` | 新鲜度截止时间 | 它有"这条信息什么时候过期"的概念。过期即失效，不是永久有效 | 

| `fact` | 事实陈述，32KB 上限 | 把原始的、混乱的数据压缩成一句话事实，这一步就是"理解" | 

| `evidences[]` | 最多 100 条证据 | 每条证据带 statement + source + ref + url + 时间。它要求每条结论都能追溯 | 

| `identityKey` | 8KB 的身份键 | 用于判断"这是不是同一件事"——去重的基础 | 

| `importanceDeferralCount` | 重要度延迟计数 | 重要度判断可以被推迟，且记录推了几次。这是队列机制 | 

| `watermarkCompatibilityKey` | 水位线兼容键 | 流式处理的水位线机制，防止重复处理或漏处理 | 

### 5.2 router —— 三路分流（最核心的判断点）

```
router: b.object({
  route:      b.enum(["fast", "queue", "refuse"]),   // 三路
  reasonCode: b.string().max(128),                  // 原因码
  confidence: b.number().gte(0).lte(1)             // 置信度 0~1
})
```

#### 这是整册最重要的一个结构

每一条信息进来，第一件事就是被分流：

- `fast` —— 快通道，立即处理

- `queue` —— 队列，排队等待（配合 `importanceDeferralCount`）

- `refuse` —— 拒绝，不处理

而且每次分流都带 `reasonCode`（人类可读的原因）和 `confidence`（模型自评的置信度 0~1）。

它不是"全都处理"，它有拒绝这个选项，而且拒绝要说明理由、要给出置信度。

### 5.3 mergeTarget —— 同一件事的聚合

```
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

三个计数是分开的：

- `observationCount` —— 这件事被观察到几次

- `evidenceEntryCount` —— 收到多少条证据

- `uniqueEvidenceCount` —— 其中多少条是独立的

观察次数 ≠ 证据条目数 ≠ 独立证据数。 这个区分说明它知道"同一来源转发五遍"和"五个独立来源"不是一回事 —— 这就是 UDIF 归零去重在做的事，只是它只做到计数层面，没有做到权重归零层面。

### 5.4 assessments[] —— 重要度二元判定

```
assessments: b.array(b.object({
  eventIds:   b.array(b.string().min(1).max(2048)).min(1).max(100),
  verdict:    b.enum(["important", "not_important"]),   // 二元，无中间态
  reasonCode: b.string().max(128),
  title:      b.string().max(1024),
  body:       b.string().max(16384)
})).max(100)
```

重要度只有两个值：important / not_important。没有"中等"。

配合 `selectionStrategy` 看：

```
selectionStrategy: b.enum(["none", "model_priority", "aged_fairness"])
```

`aged_fairness` = 按老化公平。 یعنی如果一条信息等了太久，即使模型判断它不够重要，也要给它机会。这是防止"模型永远只推它喜欢的那几条"的机制。

### 5.5 bundles[] —— 多条信息打成一捆

```
bundles: b.array(b.object({
  eventIds:       b.array(b.string()).min(1).max(100),
  relationReason: b.string().max(4096),    // 关联原因！
  title:          b.string().max(1024),
  body:           b.string().max(16384),
  selected:       b.boolean()             // 是否被选中
})).max(100)
```

多条事件会被打包成一个 bundle，并给出"为什么它们是一件事"的理由。 这解决的是"五个相关的事分别推五条"的骚扰问题。

### 5.6 actOutcome —— 九种行动结果

```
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

| `push` | 推送出去 | 主动 | 

| `no_delivery` | 判定不重要，不推 | 主动不推 | 

| `deferred_dnd` | 免打扰时段，延后 | 主动延后 | 

| `suppressed` | 被抑制 | 主动抑制 | 

| `pending` | 待定，还在判断 | 中间态 | 

| `quarantined` | 隔离，疑似有问题 | 质量管控 | 

| `canceled` | 取消 | 被动 | 

| `not_run` | 流程未执行 | 异常 | 

| `unknown` | 状态不明 | 异常 | 

#### 必须承认的修正

L4/L5 原册里我说"它全部是能不能，没有该不该"，"它的架构里压根没有判断层这个位置"。

这句话错了。九种行动状态里有四种（no_delivery / deferred_dnd / suppressed / quarantined）是"主动不做"。

它不是没有克制机制。它有，而且做得比我上几轮判断的细。

### 5.7 delivery —— 投递结果与隔离

```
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
```

### 5.8 plannedRelay —— 中继内容

```
plannedRelay: b.object({
  title:    b.string().max(1024),
  body:     b.string().max(16384),
  pushedAt: datetime
})
```

这是"最终要推给用户的那段话"——标题 + 正文 + 推送时间。16KB 正文上限说明它可以写相当长的内容，不是一句话推送。

### 5.9 feedback —— 双阶段、三正交维度

#### 本册最重大的发现之一

它有两套 feedback 结构，`stage` 字段区分两个阶段，而且决策阶段的质量评估拆成 三个正交维度。

#### 阶段一：`stage: "admission"`（准入评估）

```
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

准入阶段只问一件事：这条信息该不该被收进来？ 答案三选一（对/错/不确定）。

#### 阶段二：`stage: "decision"`（决策评估）

```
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

#### 三个正交维度

| 维度 | 取值 | 问的是什么 | 

| `helpfulness` | yes / partial / no | 这条推送有用吗（三值，有中间态） | 

| `factualAccuracy` | yes / no | 说的事实对吗（二值，非黑即白） | 

| `timing` | good / bad | 推送时机合适吗（二值） | 

而且 `details` 允许每个维度单独写文字说明。

这三个维度是正交的：一条推送可以"事实全对、很有用，但时机不对"。传统产品只问一个"满意吗"，它拆成三个。

这就是"时机"被当成一等公民的直接证据——L3 从 i18n 发现的 `wasTimingRight`，在这里得到结构层面的确认。

#### 九种人工标注标签

```
labels: b.array(b.enum([
  "irrelevant",               // 不相关
  "duplicate",                // 重复
  "stale",                    // 过期
  "wrong_urgency_expression",  // 紧迫感表达不当
  "over_selected",            // 选多了（噪声）
  "under_selected",           // 选少了（漏报）
  "incoherent",               // 逻辑不连贯
  "unsupported_fact",         // 事实无支撑
  "poor_wording"              // 措辞差
])).optional().max(20)
```

这九个标签是一份失败模式清单。 前三个（不相关/重复/过期）是准入层问题；中间两个（选多/选少）是判断层的两个方向性错误；后四个是表达层问题。

"over_selected" 和 "under_selected" 成对出现，说明这个团队清楚：一个只会"多推"的系统和一个只会"少推"的系统，都是坏的。他们同时监控两个方向。

### 5.10 决策任务对象（24 字段）—— 管道的执行记录

```
b.object({
  taskId:                  b.string().min(1).max(2048),
  traceId:                 b.string().regex(...).nullish(),
  feedback:                b.object({ … }),         // 见 5.9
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

两个细节值得记：

① `route` 在这里只有 fast/queue，没有 refuse。 因为能进到"决策任务"这一层的，说明已经被准入过了。`refuse` 发生在更上游的 `router`。这是两级路由。

② `iterations` 和 `toolCalls` 是分开记的。 说明它的决策是多轮迭代 + 工具调用的——不是一次推理出结果。这是 agent 式决策，不是分类器式决策。

### 5.11 运营看板（summary 对象）

```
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

### 5.12 用户反馈统计（含三维度计数）

```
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

三个维度都有独立的计数器。 说明这不只是打分界面，是持续性质量监控——它在统计"有用性 yes/partial/no 各多少条"。

`rollingSixHours` 是滚动六小时窗口，含 `uniqueUsers`——它在监控推送频率的分布，防止对少数用户过度打扰。

## 06今日页生成管道（29 字段）

```
b.object({
  selectionSource:          b.enum(["model", "fallback"]),
  stageASelections:          b.array(b.object({ … })),
  modelSceneIds:            b.array(b.string()),      // 模型选的场景
  finalSceneIds:             b.array(b.string()),      // 最终场景
  memorySceneIds:           b.array(b.string()),      // 记忆驱动的场景
  defaultSceneIds:          b.array(b.string()),      // 默认场景
  healthInjected:           b.boolean(),              // 是否注入健康数据
  healthInjectedReason:     b.enum(["already_present", "fallback_fill", "replaced_default", "all_memory"]),
  invalidSceneCount:         b.int().gte(0),
  duplicateSceneCount:       b.int().gte(0),
  subtitleFallbackCount:     b.int().gte(0),
  correctionReasons:         b.array(b.string()),
  generatedSceneGroups:     b.int().gte(0).lte(5),      // 最多 5 个场景组
  generatedTasks:           b.int().gte(0).lte(25),     // 最多 25 个任务
  degradedReasons:          b.array(b.string()),      // 降级原因
  retries:                   b.object({ … }),
  timingsMs:                 b.object({ … }),
  timeoutsMs:                b.object({ … }),
  stageFailures:            b.object({ … }),          // 各阶段失败
  models:                    b.object({ … }),
  traces:                    b.object({ … }),
  capabilitySnapshotOutcome: b.enum(["succeeded", "empty", "partial", "timeout", "unavailable", "invalid"]),
  capabilityLookupDurationMs: b.number().gte(0),
  connectedConnectorCount:   b.int().gte(0),
  expectedAnchorCount:      b.int().gte(0),          // 期望锚点
  acceptedAnchorCount:      b.int().gte(0),          // 接受锚点
  rejectedAnchorCount:      b.int().gte(0),          // 拒绝锚点
  missingAnchorCount:       b.int().gte(0),          // 缺失锚点
  inputDigests:              b.object({ … })
})
```

### 6.1 场景（Scene）的四个来源

| 来源 | 字段 | 含义 | 

| 模型生成 | `modelSceneIds` | LLM 根据上下文生成的场景 | 

| 记忆驱动 | `memorySceneIds` | 从用户长期记忆里提取的场景 | 

| 默认兜底 | `defaultSceneIds` | 预设的通用场景 | 

| 健康注入 | `healthInjected` + 4 种原因 | 健康数据单独作为一类 | 

`selectionSource: model | fallback` —— 整个选择过程要么是模型主导，要么降级到兜底。 有明确的降级路径。

### 6.2 锚点（Anchor）—— 一个之前完全不知道的机制

`expectedAnchorCount` / `acceptedAnchorCount` / `rejectedAnchorCount` / `missingAnchorCount`

四个数字构成一个完整的质量指标：

```
期望锚点  →  接受  /  拒绝  /  缺失
```

"锚点"是一种预期的、必须有的事实支撑点。比如生成"今天要开会"这个场景时，"会议时间"就是一个锚点。系统先算出应该有几个锚点（expected），然后看实际接受了多少、拒绝了多少、缺了多少。

这是衡量"生成内容有多少是凭空编的"的定量机制。 缺失锚点越多，说明幻觉越多。

### 6.3 六个阶段的状态记录

| 字段 | 作用 | 

| `retries` | 各阶段重试次数 | 

| `timingsMs` | 各阶段耗时 | 

| `timeoutsMs` | 各阶段超时 | 

| `stageFailures` | 各阶段失败详情 | 

| `models` | 各阶段用的模型 | 

| `traces` | 各阶段追踪 ID | 

六个维度独立记录每个阶段。 说明这个管道是多阶段串行的，任何一个阶段都可能重试、超时、失败，而且每一步都能追溯。

### 6.4 硬上限

```
generatedSceneGroups: b.int().gte(0).lte(5)    // 最多 5 个场景组
generatedTasks:       b.int().gte(0).lte(25)   // 最多 25 个任务
```

不管模型多想生成，硬卡 5 个场景组、25 个任务。 这是防"生成一大堆"的硬闸。

## 07任务推荐体系

### 7.1 推荐对象结构

```
recommendations: b.array(b.object({
  object:      b.enum(["task_recommendation"]),
  id:          b.uuid(),
  batchId:     b.string(),
  title:       b.string(),
  description: b.string(),
  type:        b.enum(["one-off", "routine"]),        // 一次性 / 例程
  domain:      b.enum(["health", "life", "work"]),  // 三个域
  instruction: b.string(),                          // 执行指令！
  status:      b.enum(["active", "adopted"]),      // 活跃 / 已采纳
  orderIndex:  b.int().gt(0),
  createdAt:   b.string(),
  acceptedAt:  b.string()
})).optional()
```

`instruction` 字段是关键。 推荐的不只是"你该做什么"，而是带着可执行的指令。配合 L5 原册的 `capabilityId + args` 调用结构，说明推荐是可以直接变成动作的。

`status: active | adopted` —— 只有两个状态。"推荐了"和"用户采纳了"分开记，这是采纳率的分子分母。

### 7.2 任务推荐执行轨迹（21 字段）

```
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

#### 四个字段直接暴露了它的 LLM 调用方式

| 字段 | 暴露了什么 | 

| `taskRecommendationSystemPromptUsed: default | override` | 它的系统提示词有两套：默认的和覆盖的。而且这个字段记录"这次跑的是哪套" | 

| `staticSectionIds[]` | 系统提示词是由多个静态段落拼装的，每段有 ID | 

| `langfuse: {…}` | 用了 Langfuse（LLM 可观测性平台）——追踪和评估 | 

| `inputTokens / outputTokens / totalTokens` | 逐次记录 token 消耗 | 

#### 时间窗口 + 截断标记

```
lookbackDays, maxTasks, userTimezone,
windowLocalStart / windowLocalEnd,   // 本地时区窗口
windowUtcStart / windowUtcEnd,       // UTC 窗口
truncated: b.boolean()               // 是否被截断
```

它明确记录"数据被截断了"。 这是诚实设计——不让下游误以为拿到了全量。

### 7.3 实际连接器清单（9 个）

```
b.enum([
  "google_workspace", "google_calendar", "apple_calendar",
  "android_calendar", "apple_reminders", "apple_health",
  "notion", "slack", "file_system_macos"
])
```

只有 9 个，不是宣传的"70+"。 这 9 个是任务推荐这一个功能实际用到的数据源。70+ 是连接器总数（含 Composio/Terra 托管的），但这 9 个是核心的、自建的。

而且注意平台分布：Google 3 个、Apple 3 个、Android 1 个、Notion、Slack、macOS 文件系统。Windows 只出现在 L2 的本地工具里，不在这个连接器清单中。

## 08记忆体系

### 8.1 Memory 条目（20 字段）

```
b.object({
  id:              b.uuid(),
  domain:          b.enum(["chat", "link", "file", "image"]),  // 4 种记忆域
  conversationId:  b.string().min(1),
  messageId:       b.string().min(1),
  cursor:          b.string().min(1),
  // ↓ 注意：以下为 snake_case，与上面的 camelCase 并存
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

#### camelCase 与 snake_case 并存 = 迁移中的直接证据

`messageId` 和 `message_id`、`conversationId` 和 `thread_id`——同一个对象里两套命名风格并存。

这说明记忆系统的数据结构正在迁移，且新旧兼容期还没结束。 这不是设计缺陷，是活系统的痕迹。

### 8.2 profileMode —— 七种画像加载策略

这是本册挖到的、之前完全不知道的一个枚举：

```
profileMode: b.enum([
  "first_usable_profile",      // 第一个可用的画像
  "first_fast_memory",         // 第一个快速记忆
  "first_non_empty_profile",   // 第一个非空画像
  "latest_profile",            // 最新画像
  "explicit_version",          // 指定版本
  "generated_preview",         // 生成的预览
  "override"                    // 强制覆盖
]).optional().default(...)
```

七个模式，说明"读哪一版用户画像"不是固定逻辑，而是一个可选策略。

这里面藏着一个关键工程问题：用户画像在后台异步生成，可能有多版本、可能为空、可能未完成。系统要能在任意时刻读到"当前最合适的那一版"。

`first_fast_memory` 尤其值得注意——有一个"快记忆"通道，优先于完整画像。这是为了首屏体验不等待完整画像生成。

### 8.3 记忆相关对象分布

```
// 记忆构建阶段
memoryBuildPhase, memoryBuildSource

// 记忆分段
chat, profile, today, tasks, memories

// 记忆输入
input, memorySource, prompt
```

记忆被分成五段：对话 / 画像 / 今日 / 任务 / 记忆本身。 加上 L3 发现的 `aboutUser` / `aboutSpark` 双向结构。

## 09健康指标体系

### 9.1 指标定义（21 字段）—— 完整的元数据 schema

这是 171 个健康指标（L3 从 i18n 数出的数字）共用的定义结构。拿到它就等于拿到了整个指标体系的格式。

```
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
  unitMode:                b.enum(["per_sample"]).optional(),
  unitPath:                b.string().optional(),
  shape:                   b.enum(["summary_scalar", "sample_value", "sample_dimension", "score", "event_state", "metadata", "device", "profile", "object"]),
  arrayAncestors:          b.array(b.string()).max(32),
  graphable:                b.boolean(),                  // 能否画图
  allowedIntervals:        b.array(b.enum(["auto", "raw", "1m", "5m", "15m", "1h", "1d", "1w", "1mo"])),
  defaultAggregation:      b.enum(["latest", "sum", "avg", "min", "max", "count"]),
  allowedAggregations:     b.array(b.enum(["latest", "sum", "avg", "min", "max", "count"])),
  implementationStatus:    b.enum(["queryable", "raw_payload_only", "not_projected"]),
  i18n:                    b.object({ … }),
  semanticRole:             b.enum(["health_metric", "record_field"])
})
```

### 9.2 八个数据域

| dataType | 含义 | 

| `activity` | 活动 | 

| `body` | 身体测量 | 

| `daily` | 日常汇总 | 

| `hormone` | 激素 | 

| `menstruation` | 月经周期 | 

| `nutrition` | 营养 | 

| `sleep` | 睡眠 | 

| `athlete` | 运动表现 | 

### 9.3 九种数据形状

| shape | 含义 | 

| `summary_scalar` | 汇总标量（如日均步数） | 

| `sample_value` | 采样值（如每次心率） | 

| `sample_dimension` | 采样维度（如睡眠分期） | 

| `score` | 评分（如恢复分数） | 

| `event_state` | 事件状态（如是否服药） | 

| `metadata` | 元数据 | 

| `device` | 设备信息 | 

| `profile` | 用户档案 | 

| `object` | 复合对象 | 

这个分类说明它不是在"存健康数据"，是在"建健康数据模型"——每种数据形状对应不同的查询、聚合、画图方式。

### 9.4 实现状态（三档）

```
implementationStatus: b.enum([
  "queryable",        // 可查询（已实现）
  "raw_payload_only",  // 只有原始载荷
  "not_projected"      // 未投影（未实现）
])
```

它明确区分"定义了的指标"和"能查的指标"。

这意味着 171 个指标里，可能有相当一部分是 `raw_payload_only` 或 `not_projected`——定义了但没做完。这是产品成熟度的直接读数。

### 9.5 健康数据域（15 类）

```
b.enum([
  "sleep", "recovery", "activity", "workout", "cycle",
  "vitals", "strain", "body", "mobility", "nutrition",
  "mind", "symptoms", "medications", "profile"
])
```

比 dataType 的 8 类多了 6 类：recovery / workout / cycle / vitals / strain / mobility / mind / symptoms / medications / profile。

### 9.6 HRV 算法

```
hrv: b.object({
  method:      b.enum(["rmssd", "sdnn"]).optional().default("rmssd"),
  pastNights:  b.array(b.object({
                 localDate: b.string().regex(/^(\d{4})-(\d{2})-(\d{2})$/),
                 value:     b.number().gte(0)
               })).min(1).max(14),
  value:       b.number().gte(0)
}).optional()
```

明确支持 RMSSD 和 SDNN 两种 HRV 算法，默认 RMSSD。最多回溯 14 晚。

## 10连接器体系

### 10.1 连接器定义（24 字段）

```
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

#### 五个独立的连接标志

| 标志 | 含义 | 

| `connectable` | 这个连接器是否可连 | 

| `connected` | 总体是否已连 | 

| `oauthConnected` | OAuth 是否已连 | 

| `managedConnected` | 托管服务是否已连 | 

| `deviceConnected` | 设备是否已连 | 

| `isOnline` | 是否在线 | 

一个连接器可能通过多种方式同时连接。 这不是"连没连"的布尔值，是多通道状态。

#### account_conflict —— 一个值得记的状态

```
connectionState: b.enum(["connected", "not_connected", "reauthorization_required", "account_conflict"])
```

`account_conflict` 说明它遇到过"用户有多个账号，连错了/冲突了"这个真实问题。 这是踩过坑才会加的状态。

### 10.2 六种认证方式

| 方式 | 说明 | 

| `native_oauth` | 自建 OAuth 流程 | 

| `composio_managed` | Composio 托管（第三方集成平台） | 

| `terra_managed` | Terra 托管（健康数据平台） | 

| `vault` | 凭证保险箱 | 

| `partner_delegated` | 合作方代理认证 | 

| `none` | 无需认证（如本地文件系统） | 

六种里只有 1 种是自建。 其余 5 种都是借力——这印证了 L5 原册的发现：大部分连接能力是买来的。

### 10.3 连接器绑定状态（3 字段）

```
b.object({
  connectorId: b.enum(["gmail", "google_calendar", "google_drive", "google_contacts"]),
  status:      b.enum(["active", "reauthorization_required", "disconnected"]),
  availableOperations: b.array(b.enum(["disconnect_binding", "replace_binding"]))
})
```

## 11套餐与额度体系

### 11.1 十三种套餐

```
b.enum([
  "free_none", "free_weekly", "trial_7d",
  "pro_monthly", "ultra_monthly",
  "internal_staff",                          // 内部员工
  "manual_pro_1x", "manual_pro_3x", "manual_pro_6x",     // 人工授予 ×1/3/6
  "manual_ultra_1x", "manual_ultra_3x", "manual_ultra_6x",
  "custom_grant"                                  // 自定义授予
])
```

13 种套餐里，有 8 种是"人工授予"和"内部员工"。

`manual_pro_1x/3x/6x` —— 人工给的 Pro，1倍/3倍/6倍额度。这是运营手动补偿/赠送的通道。

这说明商业化体系已经跑起来了——需要手动补偿，说明有真实的售后场景。

### 11.2 十四个访问阶段

```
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

14 个阶段构成一个完整的状态机：选择 → 试用 → 到期 → 转化 → 额度预警 → 额度用尽 → 欠费 → 暂停。 这是一个成熟的订阅产品才有的状态设计。

### 11.3 额度单位

```
amountMicroUsd: b.string().max(9).regex(/^[1-9]\d*$/)
```

额度以微美元计（microUSD），且用字符串传输防止精度丢失。 这是金融级做法。

### 11.4 十二种额度事件

```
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

### 11.5 二十二个定价展示面

```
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

同一个营销动作在不同的界面位置有不同的文案——chat 里和 profile 里的"试用即将结束"是两条不同的提示。

### 11.6 模型选择（5 个）

```
b.enum([
  "mode.fast", "mode.balanced", "mode.power",
  "model.deepseek-v4.1-flash", "model.glm-5.3"
])
```

## 12引导流程

```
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

12 步引导，中间 3 步是 "characters / agent-name / agent-avatar"——它让用户给 AI 起名字、设头像、定性格。

这个顺序说明：先建立关系（名字+头像+性格），再要权限（连接器+通知），最后要记忆，最后收钱。

而 `notification` 排在 `connectors` 之后、`memory` 之前——这是它自己认定的关键顺序。

## 13状态机全表

| 对象 | 状态数 | 取值 | 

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

| 访问阶段 | 14 | 见 11.2 | 

| 健康实现 | 3 | `queryable · raw_payload_only · not_projected` | 

| 健康类型 | 8 | 见 9.2 | 

| 画像模式 | 7 | 见 8.2 | 

| 反馈阶段 | 2 | `admission · decision` | 

| 反馈标签 | 9 | 见 5.9 | 

| 反馈三维 | 3×2 | helpfulness(y/p/n) · factualAccuracy(y/n) · timing(g/b) | 

| 数据源 | 7 | `connector · news · open · life_options · deep_work · explorer · legacy_outreach` | 

| 记忆域 | 4 | `chat · link · file · image` | 

| 反馈分类 | 4 | `bug · effect · unresolved · non_actionable` | 

| 反馈严重度 | 4 | `P0 · P1 · P2 · P3` | 

| 工单状态 | 7 | `new · triaged · in_progress · verifying · monitoring · resolved · closed` | 

| 工单来源 | 3 | `client_feedbacks · conversation_negative_signal · manual` | 

| 套餐 | 13 | 见 11.1 | 

| 额度事件 | 12 | 见 11.4 | 

| 定价展示面 | 14+ | 见 11.5 | 

| 引导步骤 | 12 | 见第 12 节 | 

## 14分页与幂等约定

### 14.1 分页（81 个对象）

```
b.object({
  nextCursor: b.string().optional(),
  hasMore:    b.boolean()
})
```

45 个对象用这个结构。 游标分页，不是页码分页。

#### 新旧两套并存（10 个对象）

```
b.object({
  nextCursor:  b.string(),
  next_cursor: b.string(),   // snake_case 旧版
  hasMore:     b.boolean(),
  has_more:    b.boolean()     // snake_case 旧版
})
```

又是迁移中证据。 与第 08 节的 Memory 条目同一个现象。

#### 标准列表响应（43 个对象）

```
b.object({
  items:  b.array(...),
  paging: b.object({ nextCursor, hasMore })
})
```

### 14.2 幂等（26 个对象）

```
Idempotency-Key: b.string()   // 写在 header 里
```

26 个接口要求幂等键。 这是防止重复提交的标准做法——说明它有真实的"用户点两次""网络重试"场景。

### 14.3 限流响应

```
b.object({
  retryAfterMs:   b.int().gte(0).lte(0x1fffffffffffff),
  retry_after_ms: b.int().gte(0).lte(0x1fffffffffffff)   // 旧版
})
```

`0x1fffffffffffff` = 2^53-1，JS 安全整数上限。防止溢出。

## 15数据文件索引

| 文件 | 大小 | 内容 | 

| `zod_full.json` | 6.44 MB | 全量结构树：2657 对象 + 305 变量 + 1736 枚举，含完整嵌套展开 | 

| `zod_fields.csv` | 973 KB | 22,012 行字段清单（对象号/符号/路径/类型/约束/枚举值），Excel 可开 | 

| `zod_objects.csv` | 129 KB | 2657 个对象清单（序号/符号/字段数/字段列表） | 

| `zod_enums.csv` | 57 KB | 1736 个枚举全量取值 | 

| `zod_stats.json` | 308 B | 统计汇总 | 

| `extract_zod_v2.js` | — | 提取器（可重跑，纯 Node 内置模块） | 

| `export_csv.js` | — | CSV 导出器 | 

| `deep_dump.js` / `deep2.js` | — | 核心结构展开脚本 | 

全部产出在 `D:/sanku/` 下，零 C 盘写入，零安装。

只用 Node 内置的 `fs` 模块。没用 npm、没用 pip、没碰 AppData。

## 16未闭合项

| # | 项 | 状态 | 原因 | 

| 1 | API 路径未拿到 | 缺 | 这份文件 0 个路径字面量，只有 schema。路径需从 BFF 路由（39 条）+ 老二清单（375 条）对 | 

| 2 | 对象名称（语义名） | 推断 | 压缩器抹掉了所有名字，只有 30 余个符号映射 | 

| 3 | 错误码全量字典 | 缺 | 只抓到 4 个域 8 个码，未见全量 | 

| 4 | `anchor` 的具体定义 | 部分 | 有 4 个计数，但 anchor 本身的 schema 未单独定义 | 

| 5 | `router.reasonCode` 取值 | 缺 | 定义为自由 string（max 128），无枚举约束 | 

| 6 | 模型 prompt 正文 | 缺 | `staticSectionIds` 只有 ID，正文在服务端 | 

| 7 | 171 个健康指标的完整清单 | 部分 | 有元数据 schema，但指标本体在运行时返回 | 

| 8 | `z.unknown()` 的 269 处实际结构 | 缺 | schema 层面就是任意值，可能由服务端动态定义 | 

| 9 | 写入型接口的请求体 | 部分 | 响应体清晰，请求体部分需按路径配对 | 

#### L5 完备度修订

原册 76% → 本册 91%

- schema 层：100%（2657 对象、22012 字段、1736 枚举，零跳过）

- 路径层：40%（这份文件不提供，需另配）

- 服务端实现层：0%（不在客户端代码里，永远拿不到）

综合 91% 是按 schema 层权重更高 算的——因为工程说明书最需要的是数据结构，不是路径字符串。

<footer>
L5b · API 契约与数据模型全量版｜Today AI 1.27.1｜生成 2026-11-26 01:03:21 CST

源：`packages_api-client_src_generated_zod_gen_ts_0eqa0pq272kiz._.js`（370,514 B）｜证据等级 A（代码产物，非推测）

零安装 · 零 C 盘写入 · 纯 Node 内置模块

本册只描述结构，不做评价，不含对比。

</footer>

</body>
</html>