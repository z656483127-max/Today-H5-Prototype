# audit-链路1 · 采集 → 入库（Today 原版 vs Tomorrow 现状）

> 复盘日期：2026-12-05（本地 -0800）
> 对照链路：**链路 1 = 采集到入库**（源注册 → 源任务 → 候选事件 → 准入/路由 → 去重/合并 → 持久化 → 镜像/读回）
> Today 侧材料：`D:/wcheat/extract/交付包/_交付包/01_规格文档/08_L5_接口层.html`（下称 **08_L5**）、`10_L7_数据层.html`（**10_L7**）、`11_L5b_API契约与数据模型.html`（**11_L5b**）；实机截图 `C:/todaycap/shots/live-app/`。
> 我们侧材料：`C:/Users/Administrator/Desktop/Today-H5-Prototype`（HEAD `b506dbd`；`git status --porcelain` = 0 行，只读）。
> 性质：**只读复盘**，未修改任何产品代码/文档；仅写本报告。
> 证据类型：① Today 实机（`C:\todaycap\shots\live-app` 截图/抓包/日志）② SPEC/REVIEW 原文（允许目录内文件名+章节+原文）③ 我们仓库 File:Line（均用 read/grep 实测行号）。无来源判断标【推测】。

## 0. 结论（先给裁定）

**Today 的「采集」是：7 个信息源 → 每源一次 `sourceRuns` 任务（6 字段）→ 23 字段候选事件（fact/evidences/freshUntil/identityKey）→ 准入与三路路由 → 合并计数 → 服务端真相源 + 本地 9 个 IndexedDB 镜像。**

**我们的「采集」目前是：H5 数据源注册表（14 项）+ 读面计数探针（默认关）+ 内部业务事件记账；真正的"候选采集→入库"只在默认关闭的 feature flag 后，且只覆盖 plan/event/memory_extract 三种来源，没有源任务运行台账。**

- 同构可对齐的环节：**准入校验（小）、三路路由（小）**；部分同构：源注册（中）、去重/三计数（中）、新鲜度（中）、读回（中）。
- 硬缺口（大）：**sourceRuns 台账、采集触发/入口接线、23 字段候选、入库架构（真相源/镜像分层）、多用户本地镜像**。
- 默认运行态：`COLLECT_TYPES=0`、`TOMORROW_CANDIDATE_PIPELINE_ENABLED=0`（`docs/env-registry.json:41-45,629-633`），即**"采集到入库"在默认部署下基本不可见**（status 全部计数为 0，且响应无 enabled/limitation 字段）。

## 1. 口径与两处必须先说明的事实

1) **`原版机制取证/02_L5接口层取证_第二批.md` 不含"管道事件 23 字段"。** 按要求读了该文件全文（326 行），其正文是 Q12–Q16（上下文注入 / 无限上下文 / 全量还是部分 / 通知物理通道 / 记忆构建流水线），**没有 23 字段清单**。23 字段的真实出处是 `11_L5b_API契约与数据模型.html` §5.1（L284–315）。本报告按证据规则②引用后者（同属允许目录）。同目录 `00_逐文件通读台账_20261130.md:170-176` 只是定位线索，**按规则不作证据**。
2) **Today 服务端存储本身不可观测。** 10_L7 §11 L615 原文：`服务端数据库选型 | D | 完全不可见`。因此"入库"环节 Today 侧只能对照 A 级结构结论（服务端=唯一真相源 + 本地镜像），不能对照服务端表结构（D 级）。
3) 截图只能证明"采集结果/入口可见"，不能证明后端管道（见 §3 的 ① 条目）：13-connectors（连接应用市场）、14-devices（WIN-37FQ9QLFHPN / 云电脑 / iPhone 13 iOS 18.7 在线）、03-memory（"我对 george 的了解"，更新于 20 小时前）、04-today-page（早间简报卡片）、12-usage（日常对话/任务执行/建议与提醒/高复杂度任务/定时任务/每日简报）。凡仅由截图支撑的结论，置信度标"低"或写明"截图不可见后端"。

## 2. 主对照表

> ③ 列写法说明：`文件名:行` 为简写，完整路径见 §4；`NNN.sql` 指 `server/data/migrations/NNN*.sql`；`env-registry.json` 指 `docs/env-registry.json`；`app` 指仓库根 `app/`。

| # | 链路环节 | Today行为 | 我们现状 | 差距 | 证据 | 置信度 |
|---|---|---|---|---|---|---|
| 1 | 源清单与注册 | 7 个源：`connector · news · open · life_options · deep_work · explorer · legacy_outreach`；`pipelineVersion:"v5"`；`sourceSet: legacy / five_source`。实机可见"连接应用"市场与"连接设备（WIN/云电脑/iPhone）"——`connector` 是用户授权连接。 | `collector.js:9-27` 注册 14 源（h5 8：chat/memory/task/calendar/file/voice/device/mcp；mock 1：health；native 5：health-connect/phone-call/screen-history/notification-read/background-sync，均为 `reserved`）。枚举 `h5/native/mock`（`:5`）、`active/unavailable/permission_required/reserved`（`:6`）；对外 GET 注册表 `app/api/tomorrow/collect/sources/route.js:9-27`。注册表与契约 `docs/plan/collect-h5-limit.md:40-45` 有漂移：契约 mock 含 sample、native 含 agent-overlay/device-sync，代码未登记。 | **中**（有注册表+状态 API，但分类是"H5 用户数据源"，不是 Today 的"外部信息源"；7 vs 14 不可直接对齐；native 仅占位） | ② Q1；① 13-connectors.png、14-devices.png；③ collector.js:5-6,9-27；sources/route.js:17-27；collect-h5-limit.md:40-45 | 高 |
| 2 | 源任务执行（sourceRuns） | "每个源跑一次任务（sourceRuns）"：`taskId · traceId · iterations · toolCalls · candidatesFound · outcomeSummary`（6 字段）。这是"采集发生过"的运行台账。 | 无。`probeH5Sources` 只返回 `{status,itemCountToday,lastCollectedAt}`（`h5Sources.js:27,44,55,65`），没有 taskId/traceId/iterations/toolCalls/candidatesFound/outcomeSummary；migrations 001–046 无"源运行"表。仓库里 grep 到的 `traceId`/`toolCalls` 分别属 `p5/` 提案与 `chat/` 模型循环，**不是采集运行台账**。 | **大** | ② Q2；③ h5Sources.js:27,44,55,65；`server/data/migrations/` 全 46 个 SQL 无 source-run 表 | 高 |
| 3 | 采集触发与入口（调度/HTTP/开关） | 7 源由服务端管道自动跑：sourceRuns → candidates → router → importance → act → relay（9 态、5 种不推）。 | 只有 3 个 **GET** 采集类 API：`collect/sources`、`collect/status`、`collect/health-mock`；**无采集 POST 入口**。类型化采集入口 `runCollectTypes` 未接路由，README 自述 "No new storage engine or HTTP entry is introduced"（`README.md:5`）；`COLLECT_TYPES` 默认 `"0"`（env-registry:41-45），关闭时 `probeH5Sources` 直接返回 `{enabled:false}`（`h5Sources.js:29`），status 路由把其当空对象 → 所有计数恒 0（`status/route.js:18-23`），且响应无 `enabled/limitation` 字段（`:26-36`）。候选管线开关默认 `"0"`（env-registry:629-633）；关闭时 `/api/tomorrow/candidates`、`/push`、`/push/tick` 一律 404（`middleware.js:94-95,102-107`）。 | **大**（默认关、无调度、无写入入口） | ② Q2、Q4；③ h5Sources.js:29；collect/README.md:5；index.js:75-85；status/route.js:18-36；env-registry.json:41-45,629-633；middleware.js:93-107 | 高 |
| 4 | 候选事件字段（23 字段） | `11_L5b` §5.1 明列"事件对象（23 字段）"：eventId / traceId / feedbackSubjectId / feedback / sourceId / sourceTaskId / pipelineVersion / sourceSet / sourceDefinitionVersion / watermarkCompatibilityKey / identityKey(8192) / phase / createdAt / createdInWindow / occurredAt / freshUntil / fact(≤32768) / evidences(≤100，每条 statement≤16384+source≤128+ref≤8192+url≤16384+occurredAt) / router / mergeTarget / importanceDeferralCount / importancePendingSince / decisionTaskIds(≤100)。 | 拆成 3 张表 + 1 个类型化信封：`tomorrow_admission_candidates` 6 列 id/actor/source_json/fact/evidences_json/fresh_until（`041:1-8`）；`tomorrow_candidate_routes` 10 列 lane/reason_code/payload_hash/target_type/target_id/hints_json/created_at…（`042:1-14`）；`tomorrow_events` 主表（`031:5-24`，`040:3` 加 fresh_until、`044:1` 加 hashes_json）；`normalizeCollected` 信封 12 字段（`collect/index.js:73`）。**可落点 8/23 完整 + router 拆表（lane/reason_code，无 confidence）= 9/23，14 字段无落点**：traceId、feedbackSubjectId、feedback、sourceTaskId、pipelineVersion、sourceSet、sourceDefinitionVersion、watermarkCompatibilityKey、phase、createdInWindow、mergeTarget、importanceDeferralCount、importancePendingSince、decisionTaskIds。 | **大**（核心 5 项 fact/evidences/freshUntil/identityKey/sourceId 在，字段级完整度≈39%） | ② Q3、Q5；③ 041:1-8；042:1-14；031:5-24；040:3；044:1；collect/index.js:73 | 高 |
| 5 | 准入校验 | candidates 约束：fact 最长 32768、evidences 最多 100 条（每条带 statement/source/ref/url/occurredAt）、freshUntil 为 datetime；不满足不得入管道。 | `admission.js:16-25` 三条拒绝：`empty_fact`（非空 fact）、`no_evidence`（evidences 必须非空，且每条有可解析 observedAt + url/text/source 之一）、`no_freshness`（freshUntil 可解析），对应理由文案 `:4-8`；`router.js:22` 对 fact>32768 直接 `refused_invalid`。**evidences 条数上限 100 未实现**；证据子字段只要求 text/url/source 任一，不强制 statement/ref。 | **小**（三要素校验同构，长度上限只在路由拦；条数上限/子字段完整度差一点） | ② Q3、Q5；③ admission.js:16-25；router.js:22；042:1-14 | 高 |
| 6 | 路由分流（fast/queue/refuse） | `router: { route: fast / queue / refuse, reasonCode: max128, confidence: 0~1 }`；每次分流带人类可读 reasonCode 与置信度；refuse 是显式合法选项。 | `router.js:4` 三 lane；`:16-49` 判定：`refused_invalid`（:23）、`refused_invalid_context`（:31）、`refused_taboo`（:34）、`refused_suppressed`（:35）、`refused_duplicate`（:36-38）、`refused_stale`（:39）、`refused_low_quality`（:42-44）、`fast_high_value`（:45-47）、`queue_normal`（:48）；confidence 为规则证据 0/1（:1-3,:48）。落库 `candidatePipeline.js:118-127` → `tomorrow_candidate_routes`（lane/reason_code），**confidence 未入库**（`042:1-14` 无该列）。 | **小**（结构同构；差异：confidence 语义=规则证据而非模型自评、且未持久化；Today 路由算法本身 D 级不可见） | ② Q4、Q6；③ router.js:1-5,16-49；candidatePipeline.js:118-127；042:1-14 | 高（结构）/中（语义对照） |
| 7 | 去重 / 合并 / 三计数 | `identityKey` 8KB + `mergeTarget{ topicId, content≤32768, identityKeys≤1000, sourceIds≤7, observationCount, evidenceEntryCount, uniqueEvidenceCount, lastSeenAt, capturedAt }`；另有 `watermarkCompatibilityKey`（流式水位线，防重复/漏处理）。三计数分开：观察次数 ≠ 证据条目数 ≠ 独立证据数。 | identity 派生：`identity.js:19-21`（eventId）、`:52-71`（identityKey 规则）；`record.js:51-56` 组装 identityKey、`:61-63` refineLink/supersedes；落库去重 `eventJournal.js:57-59` `INSERT … ON CONFLICT(event_id) DO NOTHING`，`:60-64` 命中即 observation_count+1（`counts.js:9-11` 判定）；三计数列 `035:5-7`，evidence/unique 由触发器维护 `040:14-29`（表 `040:6-12`）；候选来源冻结 `eventJournal.js:74-76`（表 `043:1-8`）。**无 mergeTarget/topicId/跨来源合并/watermark**；且类型化采集**有意跨来源不合并**（`collect/index.js:63-65` 注释："source 保留为 identity 分量：跨来源隔离（宁可多存不误合并）"）。 | **中**（identity+三计数在；合并对象、sourceIds 归并、watermark 缺） | ② Q5、Q7；③ identity.js:19-21,52-71；record.js:51-56,61-63；eventJournal.js:57-64,74-76；035:5-7；040:6-29；collect/index.js:63-65 | 高 |
| 8 | 持久化入库（落库路径） | 服务端是唯一真相源；本地 IndexedDB 全部是"镜像"（方法名 `mirror()/mirror_skipped/cache_invalidated`）。服务端数据库选型 **D 级不可见**。 | 单机 SQLite：`sqlite.js:9-10`（`STORE_DATA_DIR/app.sqlite`）→ `:20-30` 连接并设 WAL/synchronous/busy_timeout/foreign_keys → `:32-49` `migrate()` 执行 `server/data/migrations/*.sql` → `:165-180` `ensure()` 首次执行 migrate+补列+seed+backfillSources+ingestEvents。事件写路径：`record.js:40-84` → `eventJournal.js:38-96`（`SAVEPOINT record_observation` :41 → `INSERT tomorrow_events` :57-59 → 候选源 :73-76 → evidence 指纹 :77-80 → projections :81-84 → task 回链 :87-90）。冷启 fixture：`pipeline/collect.js:19-39` 写 legacy `events` 表（id=sha256(source\|key)，INSERT OR IGNORE）。聊天/会话不走 SQLite：`messageStore.js:18-20,31-33`（messages.json）、`conversationStore.js:29-32`（conversations.json）。写失败语义不统一：日历显式 503（`application/calendar.js:19-27`）、memory 返回 candidateAdmission（`memoryFacts.js:13-17`），但 taboo/relations 路由 `catch{}` 吞掉（`taboos/route.js:49`、`relations/route.js:68`）→ 事件可静默丢失。 | **大**（无"服务端权威 + 本地镜像"分层；SQLite 与 JSON 文件混合，无法与 Today 的真相源/镜像结构逐层对照；写可靠性不一致） | ② Q9、Q14、Q15；③ sqlite.js:9-10,20-30,32-49,165-180；eventJournal.js:38-96；pipeline/collect.js:19-39；messageStore.js:18-20；conversationStore.js:29-32；calendar.js:19-27；memoryFacts.js:13-17；taboos/route.js:49；relations/route.js:68 | 高 |
| 9 | 本地镜像 / 多用户隔离 | 9 个 IndexedDB 库（baseNames 8 个 + `chat-v2-composer`）：queryCache/agentProfile/todayArtifacts/todayFeedsQueryCacheV2/dayInProgress/chat/canonicalChat/chatComposerAttachments + chat-v2-composer；库名 `${baseName}:${encodeURIComponent(userId)}`（可加 `:scope:`）；切用户删除链 500/2000/8000ms 三次退避；命名空间必须在存储初始化前设置。 | **无 IndexedDB、无本地镜像层**：`app/` 下 grep 仅见 localStorage 说明（`app/api/tomorrow/settings/route.js:15`、`app/ui-map/page.jsx:7,16,18`）。隔离用行级 owner：`tomorrow_events.actor`（`031:6`）、`tasks/runs.owner_id`+`owner_preferences`（`037_owner_isolation.sql`）、`authn/ownerStore`。无按用户分库、无删除重试。 | **大**（架构级缺失：我们根本没有"本地库"可镜像，多用户隔离机制不同） | ② Q8、Q10、Q11；③ app 目录无 IndexedDB（grep）；settings/route.js:15；031:6；037_owner_isolation.sql | 高 |
| 10 | 新鲜度 / 保留策略 | candidates/事件带 `freshUntil`；内存保留 5 参数（maxMessagesPerSegment=500 / hardMax=1000 / maxInactiveSegments=4 / maxTerminalOutbounds=50 / maxSuppressions=256）；段保留 tail+active 永不驱逐；IndexedDB 报错→纯内存降级（1000ms 超时 fallback）；慢检查点 5000/10000ms。 | 事件级 freshUntil：`observation.js:35-51`（显式 freshUntil 或取 evidence 最大值，缺省 `recordedAt+EVIDENCE_TTL_MS`）；`judge/evidence.js:8-11` 自述 "规则版=occurredAt+EVIDENCE_TTL_MS（OWN 常量，非材料算法）"；任务级 `tasks.fresh_until`（`045:5`）；brief 证据透传（`brief.js:5-6`、`evidenceChain.js:15`）。**无内存/本地缓存保留参数、无段保留、无降级链路**（SQLite 单库无镜像可降级）。 | **中**（freshUntil 有；保留/清理/降级机制缺） | ② Q12、Q13；③ observation.js:35-51；judge/evidence.js:8-11；045:5；brief.js:5-6 | 高 |
| 11 | 读回 / 消费 | `hydrate(ids)`（启动从 IndexedDB 恢复）、`loadResidentConversation/loadAnchorWindow/loadMessageWindow`、`hasMessage`、`invalidateConversationCache`；HTTP 分页 + WebSocket 增量。 | 读面存在：`candidatePipeline.js:65-77` `readCandidateReceipts` + `app/api/tomorrow/candidates/route.js:1-11`；`:139-182` `readRoutedTasks`；`eventJournal.js:5-7` `recentEventKeys`；`admission.js:53-68` `listCandidates`；`events/counts.js:14-31,42-58` 三计数读。**无本地镜像 hydrate、无游标分页读、无 WS 增量**（WS 属链路 2/3，不在本条）。 | **中**（读面有；镜像恢复/分页/增量缺） | ② Q9、Q15；③ candidatePipeline.js:65-77,139-182；candidates/route.js:1-11；eventJournal.js:5-7；admission.js:53-68；counts.js:14-31 | 高 |

## 3. 证据原文摘录（② 类）

**Q1 — 08_L5 §3.1「完整的推送判断管道（从 schema 逐字还原）」，文内 L191–193：**
> `7 个数据源`
> `connector · news · open · life_options · deep_work · explorer · legacy_outreach`
> `pipelineVersion: "v5"  |  sourceSet: legacy / five_source`
> 11_L5b §5.1 L320 对 sourceId 的原文：`connector（用户连接的）／news／open／life_options／deep_work／explorer／legacy_outreach。只有第一个依赖用户授权，后五个是它自己找的`——**按原文，7 源里只有 connector 依赖用户授权，其余不由用户提供（原文"后五个"与 7 源枚举差 1，口径存疑）；我们注册的 14 源全部是用户自己的数据面**（语义错位的根因）。

**Q2 — 08_L5 §3.1，L195–196：**
> `↓ 每个源跑一次任务（sourceRuns）`
> `taskId · traceId · iterations · toolCalls · candidatesFound · outcomeSummary`

**Q3 — 08_L5 §3.1，L198–201：**
> `候选事件（candidates）`
> `fact（事实陈述，≤32768 字符）`
> `evidences[]（证据链，≤100 条，每条 statement+source+ref+url+occurredAt）`
> `occurredAt · freshUntil（新鲜度截止）· createdInWindow`

**Q4 — 08_L5 §3.1，L203–215：**
> `↓ 路由（router）`
> `route: fast / route: queue / route: refuse`
> `reasonCode（拒绝原因） + confidence（0–1 置信度）`
> `↓ 重要度分类（importance）classificationInputs → important / notImportant → selected / pendingImportant`
> `↓ 行动决策（act）—— 9 种结果：push · noDelivery · deferredDnd · suppressed · pending · quarantined · canceled · notRun · unknown`
> `↓ 中继（relay）delivered / pending / quarantined / canceled / visibleMessages`

**Q5 — 11_L5b §5.1「事件对象（23 字段）—— 管道的输入」，L284–315（逐字结构）：**
> `eventId / traceId / feedbackSubjectId / feedback / sourceId(enum 7 源) / sourceTaskId / pipelineVersion:"v5" / sourceSet:"legacy"|"five_source" / sourceDefinitionVersion / watermarkCompatibilityKey / identityKey(max 8192) / phase / createdAt / createdInWindow / occurredAt / freshUntil / fact(max 32768) / evidences(max 100; statement 16384 + source 128 + ref 8192 + url 16384 + occurredAt) / router / mergeTarget / importanceDeferralCount(int≥0) / importancePendingSince / decisionTaskIds(max 100)`
> 同节 L321 原文：`freshUntil | 新鲜度截止时间 | 它有"这条信息什么时候过期"的概念。过期即失效，不是永久有效`
> 同节 L324 原文：`identityKey | 8KB 的身份键 | 用于判断"这是不是同一件事"——去重的基础`

**Q6 — 11_L5b §5.2「router —— 三路分流（最核心的判断点）」，L329–334：**
> `router: { route: enum(["fast","queue","refuse"]), reasonCode: string().max(128), confidence: number().gte(0).lte(1) }`
> L345 原文：`它不是"全都处理"，它有拒绝这个选项，而且拒绝要说明理由、要给出置信度。`

**Q7 — 11_L5b §5.3「mergeTarget —— 同一件事的聚合」，L348–359：**
> `mergeTarget: { topicId, content(max 32768), identityKeys[](max 1000), sourceIds[](max 7), observationCount, evidenceEntryCount, uniqueEvidenceCount, lastSeenAt, capturedAt }`
> L367 原文：`观察次数 ≠ 证据条目数 ≠ 独立证据数。`

**Q8 — 10_L7 §01「九个 IndexedDB 库」，L82–108：**
> `d = { queryCache:"today-query-cache", agentProfile:"today-agent-profile", todayArtifacts:"today-artifacts", todayFeedsQueryCacheV2:"today-feeds-query-cache-v2", dayInProgress:"today-day-in-progress", chat:"chat-v2", canonicalChat:"canonical-chat", chatComposerAttachments:"chat-composer-attachments" }`
> L94–95：`另有第 9 个… let p = "chat-v2-composer"`
> L99–107 表格用途：canonical-chat（聊天核心：消息/段/待发/收藏/屏蔽）、chat-v2（旧版聊天）、chat-v2-composer（输入框附件暂存）、chat-composer-attachments（附件元数据）、today-query-cache（TanStack Query 持久化）、today-feeds-query-cache-v2、today-agent-profile（助理人格档案）、today-artifacts（产物）、today-day-in-progress（今日进展事件）。

**Q9 — 10_L7 §05「镜像架构 —— 本层最重要的发现」，L325–329：**
> `本地 IndexedDB 不是"数据存储"，是"服务端数据的缓存镜像"。`
> 方法名证据：`mirror()`、`mirror_skipped`、`cache_invalidated`、`cacheAdmission`、`hydrationRevisions`、`loadResidentConversation`。

**Q10 — 10_L7 §2.1「数据库名生成规则」，L120–137：**
> `static getDatabaseName(baseName, userId) { let scope = this.storageNamespace; return f(null===scope?baseName:`${baseName}:scope:${encodeURIComponent(scope)}`, void 0===userId?this.activeUserId:e(userId)); }`
> `function f(name,userId){ return `${name}:${encodeURIComponent(userId)}`; }`
> 最终库名形如：`canonical-chat:unlogined` / `canonical-chat:user_abc123` / `canonical-chat:scope:tenant-x:user_abc123`

**Q11 — 10_L7 §2.3–2.4「切换用户清理链 / 删除失败重试」，L150–178：**
> 删除链：`setActiveUserId(newId)` → `writeStoredUserId` → `invalidateConnections` → `deleteInactiveUserDatabasesInBackground([old], new, done)`（对 8 个 baseNames × 旧 userId 逐个 deleteDatabase）
> 重试：`let g = [500, 2000, 8000];`，每次先 `isActiveUserId(target)` 检查，`"blocked" !== await requestDeleteDatabase(name)` 才返回。

**Q12 — 10_L7 §04「内存保留策略（五个参数）」，L274–292：**
> `maxMessagesPerSegment: 500 / hardMaxMessagesPerSegment: 1000 / maxInactiveSegments: 4 / maxTerminalOutbounds: 50 / maxSuppressions: 256`
> L308 原文：`这套参数管的是「内存里放多少」，不是「数据库里存多少」。IndexedDB 里的数据由清理策略单独管。`

**Q13 — 10_L7 §06「三级容错」，L394–415：**
> `async disablePersistence(error, reason) { this.persistence = null; … }`
> L399 原文：`任何 IndexedDB 操作报错 → 立刻切换到纯内存模式，不重试、不阻塞。用户体验优先于数据完整性。`
> L403–415：单次操作 1000ms 超时 → fallback，超时后 `markShortCircuited(dbName)`。

**Q14 — 10_L7 §11「未确认与边界」，L615：**
> `服务端数据库选型 | D | 完全不可见`

**Q15 — 10_L7 §08「存储分层全景」，L506–527（流程图逐行转写）：**
> `① 服务端（唯一真相源）消息/任务/记忆/卡片/简报——全部权威数据 ↓ HTTP 分页 + WebSocket 增量 ② 内存（受 5 参数约束）↓ mirror() 串行写 ③ IndexedDB（9 个库 · 按 userId 隔离）↓ Zustand persist ④ localStorage（少量 UI 状态）⑤ 云端沙箱（L6）`

**① 实机截图（仅证明入口/结果可见，不证明后端管道）：**
- `C:/todaycap/shots/live-app/13-connectors.png`：设置→连接应用，精选/办公协作/金融理财/… 分类的第三方应用市场（飞书/钉钉/企业微信/腾讯会议/腾讯文档/金山文档/QQ邮箱/网易邮箱/滴答清单/微信读书/Notion/曹操出行）。
- `C:/todaycap/shots/live-app/14-devices.png`：连接设备——已连接 `WIN-37FQ9QLFHPN`（在线）、`云电脑`（24 小时可用）、`iPhone 13 (iOS 18.7)`（24 小时可用）；连接更多设备推荐 Looki/Plaud/Plaud(海外版)/心力球。
- `C:/todaycap/shots/live-app/03-memory.png`：记忆页"我对 george 的了解"摘要 + "更新于 20 小时前"；"全部"分类下健康"0 条数据，0 条记录"。
- `C:/todaycap/shots/live-app/04-today-page.png`：Today 页"早间简报"卡片流（"四行对照 2026-11-14 20:41 定稿"等），带"内容偏好设置"入口。
- `C:/todaycap/shots/live-app/12-usage.png`：用量页——剩余 88%、重置用量；明细：日常对话 5%、任务执行 0%、建议与提醒（免费）、高复杂度任务 0%、定时任务 0%、每日简报 5%。

## 4. 我们现状的 File:Line 明细（③ 类，按环节）

> 全部为本次用 read/grep 实测行号；仓库根 = `C:/Users/Administrator/Desktop/Today-H5-Prototype`。

**① 源注册**
- `server/tomorrow/collect/collector.js:5` — `COLLECTOR_KINDS = ['h5','native','mock']`
- `:6` — `STATUSES = ['active','unavailable','permission_required','reserved']`
- `:9-27` — `SOURCES` 全量登记（h5 8 / mock 1 / native 5）
- `:31` — `getSource(id)`；`:34-38` — `listSources()`
- `:41-54` — `validateCollector()`：要求 `probe()` 与 `collect()` 均为函数（:47-48），但 native 又禁止实现 collect（:49-51）→ native 永远无法通过校验
- `docs/plan/collect-h5-limit.md:27-38` — Collector 契约（probe/collect 同一接口）；`:40-45` — 预留清单；`:47-55` — 注册表形状
- `app/api/tomorrow/collect/sources/route.js:9-27` — GET 注册表 API（返回 h5/mock/reserved 计数）
- `server/tomorrow/collect/h5Sources.js:8-9` — 注释："H5 源探测（probe + 今日计数）… 统计只读不写"

**② 源任务 / 探测**
- `server/tomorrow/collect/h5Sources.js:28` — `probeH5Sources(actor,{env,nowMs,readers})`
- `:29` — `if(env.COLLECT_TYPES!=='1')return {enabled:false}`
- `:35-44` task 计数；`:46-55` calendar 计数；`:57-63` 五个 H5 源 read 函数（chat/memory/file/voice/mcp）；`:64-67` 循环产出 `{status,itemCountToday,lastCollectedAt,note}`
- `:58` — `new Set(['main',...conversations.map(c=>c.conversationId)])`（读面行去重，非入库去重）
- `:61` — `new Set()` 对 file artifact hash 去重（同上）
- `:68` — device 固定 `unavailable`
- `:70` — `todayTotal` 汇总
- `app/api/tomorrow/collect/status/route.js:16-18` — 按需 `await import(...).probeH5Sources(actor)`；`:19-24` 组装 stats 并 `snapshotSources(stats)`；`:26-36` 响应（无 enabled/limitation）
- `app/api/tomorrow/collect/health-mock/route.js:23-45` — GET mock 健康指标，响应 `simulated:true`

**③ 类型化采集信封（未接 HTTP）**
- `server/tomorrow/collect/index.js:10` — `types=['Event','Sample','Document']`
- `:26-74` — `normalizeCollected()` 纯函数；`:29-31` 类型/owner 冲突；`:33-41` 类型推断；`:42` occurredAt 独立解析；`:44` payload 原文保留；`:45` entityRefs；`:52-59` 四哈希；`:60-65` identityKey（含 P0 注释）；`:68` `recordInput`；`:72-73` unknown 汇总
- `:75-85` — `runCollectTypes()`：`:76` 开关门控；`:80` 只有 Event 进 journal；`:82` `recordEvent(envelope.recordInput)`；`:83` contentHash 冲突检测
- `collect/README.md:5` — "No new storage engine or HTTP entry is introduced"；`:25-38` 复用而非第二套 journal

**④ 准入**
- `server/tomorrow/admission.js:4-8` — 三条拒绝原因文案
- `:16-25` — `rejection()`：fact 非空 / evidences 至少 1 条且每条 observedAt+url|text|source / freshUntil 可解析
- `:28-51` — `admitCandidate()`：`:36` 只保留 source/fact/evidences/freshUntil 四字段；`:42` 生成 `candidate-<uuid>`；`:44-46` INSERT `tomorrow_admission_candidates`
- `server/data/migrations/041_admission_candidates.sql:1-8` — 候选表 6 列（无 created_at）

**⑤ 路由**
- `server/tomorrow/router.js:4` — `ROUTE_LANES=['fast','queue','refuse']`
- `:5` — `DEFAULT_ROUTE_RULES={fastScore:80,queueScore:30}`
- `:16-49` — `routeCandidate()`：`:22` fact>32768 → refuse；`:23` refused_invalid；`:29-32` invalid_context；`:34-39` taboo/suppressed/duplicate/stale；`:41-44` low_quality；`:45-47` fast；`:48` queue（confidence 0/1）
- `:51-79` — 批量/队列；`:63-78` `createRouteQueue`（只留 scalar 字段）
- `server/tomorrow/candidatePipeline.js:8` — 开关 `TOMORROW_CANDIDATE_PIPELINE_ENABLED==='1'`
- `:118-127` — `routeCandidate` → INSERT `tomorrow_candidate_routes` + `tomorrow_route_queue`
- `server/data/migrations/042_candidate_routing.sql:1-26` — routes 表（lane/reason_code，无 confidence）、queue 表
- `middleware.js:94-95` — candidates/push/push-tick 仅当开关=1 时视为可用 API；`:102-107` 否则 404

**⑥ 去重 / 三计数 / journal**
- `server/tomorrow/events/identity.js:19-21` — `eventIdOf= 'evt-'+hash16('evt|'+actor+'|'+identityKey)`
- `:52-71` — `identityKeyOf()` 规则（misc/topic/date 退化）
- `:101-139` — `refineLink()`（14 天真超集 supersedes）
- `server/tomorrow/events/record.js:11` — `candidateEvent` 渠道白名单 `['chat','voice','calendar','relation','memory']`
- `:40-84` — `recordEvent()`；`:43-44` tags + `collection` 元数据；`:51-56` identityKey/eventId；`:61-63` refineLink/supersedes；`:72-76` `appendObservation(...collectType)`
- `:14-20` — `publishSource()` → `publishCandidate({sourceKind:'event',…})`
- `server/store/eventJournal.js:38-96` — `appendObservation()` 单 savepoint：`:41` `SAVEPOINT record_observation`；`:43-46` typed Event 身份/正文冲突；`:57-59` INSERT `tomorrow_events ... ON CONFLICT(event_id) DO NOTHING`；`:60-64` observation_count+1 / fresh_until MAX；`:65-72` 读回权威 hashes；`:74-76` `INSERT OR IGNORE tomorrow_event_candidate_sources`；`:77-80` evidence 指纹；`:81-84` projections；`:87-90` tasks.event_id 回链
- `:5-7` — `recentEventKeys()`；`:9-19` `previousMemoryEvent()`
- `server/tomorrow/events/counts.js:9-11` — `shouldBumpObservation`；`:14-31` `eventCountsOf` 三计数；`:42-58` `topObserved`
- `server/tomorrow/events/observation.js:14-27` — evidence fingerprint；`:29-33` freshUntil 解析；`:35-51` `eventObservation`（缺省 `recordedAt+EVIDENCE_TTL_MS`）
- `server/tomorrow/judge/evidence.js:8-11` — `EVIDENCE_TTL_MS = 24*3600*1000`，注释自述"OWN 常量，非材料算法"
- `server/data/migrations/031_tomorrow_events.sql:5-24` — `tomorrow_events` 主表（含 `actor`、`identity_key`、`channel CHECK(...)`、`occurred_at`、`recorded_at`、`text`、`tags_json`、`deleted_at`、`revision`）；`:26-33` `tomorrow_projections`
- `server/data/migrations/035_event_counts.sql:5-7` — observation/evidence/unique 三列
- `server/data/migrations/040_event_evidence.sql:3` — `ALTER TABLE tomorrow_events ADD COLUMN fresh_until TEXT`；`:6-12` evidence 表；`:14-29` 三计数触发器（unique 去重）
- `server/data/migrations/043_event_candidate_sources.sql:1-8` — 候选源冻结表；`:10-28` 删除墓碑级联触发器
- `server/data/migrations/044_tomorrow_event_hashes.sql:1` — `ALTER TABLE tomorrow_events ADD COLUMN hashes_json TEXT`

**⑦ 落库路径 / SQLite**
- `server/store/sqlite.js:9-10` — `DATA_DIR = process.env.STORE_DATA_DIR || path.join(process.cwd(),'data')`、`DB_PATH = .../app.sqlite`
- `:14-16` — `process.getBuiltinModule('node:sqlite').DatabaseSync`
- `:20-30` — `connect()`：mkdir、new DatabaseSync、`PRAGMA journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=3000`、`foreign_keys=ON`
- `:32-49` — `migrate()` 逐文件事务执行
- `:165-180` — `ensure()` 幂等初始化：migrate/补列/seed/backfillSources/ingestEvents（`:174-175` 调用 `server/pipeline/collect.js`）
- `server/pipeline/collect.js:11-17` — `backfillSources()`；`:19-39` — `ingestEvents()`：`:20` `INSERT OR IGNORE INTO events(...)`；`:26`、`:31`、`:36` 确定性 id `sha('task|'+id)` 等
- `server/tomorrow/messageStore.js:18-20` — messages.json 路径；`:31-33` `JSON.parse(fs.readFileSync(...))`
- `server/tomorrow/conversationStore.js:29-32` — conversations.json 路径
- 生产者入口（业务事件→journal）：`server/store/memoryFacts.js:9-18`（`:12` recordMemorySaved）；`server/tomorrow/application/calendar.js:16-28`（`:18` recordCalendarSaved，失败显式 503 `event_write_failed`）；`app/api/tomorrow/taboos/route.js:49`；`app/api/tomorrow/relations/route.js:68`；`server/store/eventCommands.js:6-10`（统一写边界）
- 写失败语义（与 Today 的"入库即权威"对照）：`application/calendar.js:17-27` 显式 503；`memoryFacts.js:13-17` 返回 `candidateAdmission` 错误；但 `taboos/route.js:49`、`relations/route.js:68` 用 `catch(_) { /* 事件丢失只丢溯源 */ }` 静默吞错 → 同一"入库"动作在不同生产者上可靠性不一致
- 候选生产者：`server/tomorrow/automationDispatchJournal.js:36`（plan）；`server/tomorrow/extractStore.js:109`（memory_extract）；`server/tomorrow/events/record.js:18`（event）

**⑧ 读回 / 消费**
- `server/tomorrow/candidatePipeline.js:31-42` — `getPublishedSource`（冻结来源读回）
- `:65-77` — `readCandidateReceipts`（candidateId/sourceKind/sourceId/target/lane/reasonCode/freshUntil/queued）
- `:139-182` — `readRoutedTasks`（route queue → task；按 lane 排序）
- `app/api/tomorrow/candidates/route.js:1-11` — GET 候选回执
- `server/tomorrow/admission.js:53-68` — `listCandidates`
- `server/tomorrow/events/eventReader.js:33,48` — 读三计数（unique 指纹 json_group_array、evidence_count/unique_count）
- `server/tomorrow/presentation/brief.js:1-8` — brief 四层，`:5-6` source 含 occurredAt/freshUntil

**⑨ 开关默认值**
- `docs/env-registry.json:41-45` — `COLLECT_TYPES` default `"0"`，描述"采集类型收口（collect/h5Sources 今日计数；'1' 启用）"
- `docs/env-registry.json:629-633` — `TOMORROW_CANDIDATE_PIPELINE_ENABLED` default `"0"`，描述"候选管线（push/feed 旁路）默认关"

## 5. 差距分级汇总

| 等级 | 环节 |
|---|---|
| **无** | ——【推测】没有任何一个环节可以判"对齐"：Today 的采集对象是外部信息源，我们做的是用户数据源+内部事件 |
| **小** | #5 准入校验、#6 三路路由 |
| **中** | #1 源注册（分类错位+契约漂移）、#7 去重/三计数（缺 mergeTarget/watermark）、#10 新鲜度/保留（缺保留与降级）、#11 读回（缺镜像 hydrate/分页） |
| **大** | #2 sourceRuns 台账、#3 采集触发与入口（默认关、无调度、无写入口）、#4 23 字段候选（仅 9/23 有落点）、#8 入库架构（无真相源/镜像分层）、#9 多用户本地镜像（无 IDB） |

## 6. 建议优先级（只排序，不改代码）

1. **P0｜先裁定"链路 1"的目标口径**：Today 的采集=外部信息源→候选管道；我们现状=用户数据源统计+业务事件记账。两者不是同一件事，若继续按"采集链完成"对外表述会误判成熟度。建议在规格中显式写"我们不做 7 源信息采集；我们做 H5 用户数据源 + 事件溯源"。
2. **P0｜补"采集发生过"的运行台账**：没有 sourceRuns（taskId/traceId/iterations/toolCalls/candidatesFound/outcomeSummary），**"采集成功"目前没有任何运行记录可证**（只能看全量计数，且默认关时为 0）。最小实现：每次 probe/collect 落一行运行记录（含开始/结束/结果/错误）。
3. **P1｜修默认关的可见性**：`status` 响应补 `enabled/limitation`；或拆 `COLLECT_TYPES` 开关（现状 count 恒 0 且前端无法区分"未启用"与"确实 0 条"）。当前证据：`status/route.js:18-23,26-36`。
4. **P1｜候选字段补齐（按 23 字段差距表）**：优先 traceId、sourceTaskId、candidate.createdAt、pipelineVersion/sourceSet、createdInWindow、watermarkCompatibilityKey、confidence 持久化；mergeTarget（topicId+3 计数+sourceIds）单独建表或并入现有 3 表。
5. **P2｜去重语义显式化**：现状"跨来源隔离"（`collect/index.js:63-65`）与 Today "mergeTarget 跨源合并计数"是相反取舍。需在规格中裁定并写明代价，避免后续两套口径打架。
6. **P2｜契约与实现对齐**：`docs/plan/collect-h5-limit.md:27-38` 的 Collector.probe/collect 契约与 `collector.js:41-54` 的 validateCollector 不一致（native 无法通过校验、无 collector 实现对象、契约 mock/native 清单与代码漂移）。要么补实现，要么把契约降级为"仅注册表"。

## 7. 本轮未覆盖 / 诚实边界

- **未运行任何服务、未跑测试、未查询 SQLite 行**；"我们现状"全部为静态读码（File:Line 可复核），开态行为（`TOMORROW_CANDIDATE_PIPELINE_ENABLED=1` 时端到端）未动态验证。
- **未覆盖链路 2 及之后**：路由后重要度分类 → 选择（none/model_priority/aged_fairness）→ act 9 态 → relay/brief/推送；本报告只在 #6 引用其结构，不评审。
- Today 侧 **D 级未知**（只知字段不知算法，按 08_L5 §14）：7 个源各自取数方式（L603）、importance 分类器算法（L604）、router 的 reasonCode 全清单（L605）、suppressed 与 noDelivery 的区别（L607）、五源架构是哪五个（L608）。
- 10_L7 §11 明确 **9 库中 8 库表结构 D 级**（L611-614）；本报告只对照库名/用途/隔离/镜像机制，不对表结构下结论。
- 实机截图**不能证明**后端采集→入库管道（无网络抓包/日志可读）；① 类证据仅用于"入口/结果可见"。
- **原版机制取证目录其余文件（含 00_逐文件通读台账）未作为证据②使用**（超出允许目录）；02_L5接口层取证_第二批.md 已读但按事实指出其不含 23 字段。
- 本报告为**只读快照**：HEAD `b506dbd`（2026-12-05 13:12 -0800）；若之后有并发提交，行号需重核。

---

### 附：本报告实际读取的关键文件清单

- Today（D 盘）：`01_规格文档/08_L5_接口层.html`（全文分段读）、`01_规格文档/10_L7_数据层.html`（§01–§11）、`01_规格文档/11_L5b_API契约与数据模型.html`（§5.1–§5.3）、`原版机制取证/02_L5接口层取证_第二批.md`（全文 326 行）、`原版机制取证/00_逐文件通读台账_20261130.md`（L160–209，仅定位）。
- 实机：`C:/todaycap/shots/live-app/{03-memory,04-today-page,12-usage,13-connectors,14-devices}.png`。
- 我们仓库：`server/tomorrow/collect/{collector.js,index.js,h5Sources.js,README.md,collect.test.mjs}`、`server/tomorrow/events/{record.js,identity.js,observation.js,counts.js,ingest.js}`、`server/tomorrow/{admission.js,router.js,candidatePipeline.js,extractStore.js,automationDispatchJournal.js,pushGuardian.js}`、`server/store/{sqlite.js,eventJournal.js,eventCommands.js,memoryFacts.js}`、`server/pipeline/collect.js`、`server/tomorrow/application/calendar.js`、`server/tomorrow/messageStore.js`、`server/tomorrow/conversationStore.js`、`server/tomorrow/judge/{eventSource.js,evidence.js}`、`server/tomorrow/presentation/brief.js`、`server/tomorrow/discovery/eventReader.js`、`server/data/migrations/031,035,037,040,041,042,043,044,045`、`app/api/tomorrow/{collect/{sources,status,health-mock},candidates,taboos,relations}`、`middleware.js`、`docs/plan/collect-h5-limit.md`、`docs/env-registry.json`。
