# 链路 5（推送与提醒）+ 链路 6（计费与配额）对照审计

> 审计对象：Today AI 1.28（账号 george／助手 yeezy）↔ Tomorrow-H5 原型仓库
> 方式：**只读**。逐环节核对 Today 侧取证与仓库实现，每条结论标注来源；无来源判断标【推测】
> 产出：本文件（`C:/todaycap/audit-链路5-6.md`）；未改任何代码/配置（仅在 `C:/todaycap/tmp-l5/` 生成只读文本提取件）
> 时间：2026-12-05

---

## 0. 证据口径（严格三源）与来源校正

本报告只用三类证据，逐条在"证据"列标注：

- **① 实机取证**：`C:\todaycap\shots\live-app\` 截图（17-notify / 12-usage / 11-model / 16-channels / 04-today 等）。
- **② SPEC/REVIEW 原文**：`D:\wcheat\extract\交付包\_交付包\01_规格文档\`（文件名+章节）与 `C:\Users\Administrator\Desktop\agent编排\target\`。
- **③ 我们仓库**：必须 `read` 读到真实行号后引用，格式 `文件:行`。
- **指定取证文档**（任务方指定，非②所列路径，单列）：`D:\wcheat\extract\原版机制取证\13_实测边界值_第七轮取证.md`（下称"13_边界值"）、`16_Today剩余7专题精读台账_20261130.md`（下称"16_台账"）、`11_GitHub逆向工程实证_第五轮取证.md`（下称"11_第五轮"）。

**来源校正（重要，5 条）**

1. **任务给出的"`13_实测边界值`（倍率 1-16×/轮询 700ms）"部分对不上实际文件**：实际文件名是 `13_实测边界值_第七轮取证.md`，通篇**没有"倍率 1-16×"**（只有 §六 的"轮询间隔 / 每页 700ms / 50 条"，L135）。**倍率 1×–16× 的原文在 `11_GitHub逆向工程实证_第五轮取证.md §七 L186-198`**（DeepSeek/MiniMax/GLM Flash 1×、GLM 5.3 4×、Qwen3.8 Max 5×、Kimi K3.1 Pro 8×、Kimi K3.1 Pro Highspeed 16×）。实机 `11-model.png` 只能看到 7 个模型中的 1×/4×/5× 行，16× 在折叠区外；仓库捕获 fixture 里可看到 0.5×–16× 全量（见 6.8）。
2. **"11_L5b 的 tokens 计费/套餐"是两段，不能混引**：`11_L5b` 提供的是**套餐/额度枚举**（§11.1 十三种套餐、§11.2 十四个访问阶段、§11.3 microUSD、§11.4 十二种额度事件、§11.5 二十二个定价展示面、§11.6 模型选择）和**逐次 token 记录字段**（§7.2：`inputTokens/outputTokens/totalTokens`）；**单价、$20/$200、国内免费 3 亿 tokens 不在 11_L5b**，而在 `16_台账 §三 L67-81`；**token 估算算法**在 `13_边界值 §十一 L199-210`。
3. **任务给出的"`engagementQuota.js`/`billingProvider`"与仓库实际不符**：`server/tomorrow/engagementQuota.js` 是**"迎合配额"**（同一主题第 1/2 次 accommodate、第 3 次 truth 的提问计数，见 engagementQuota.js:1-4、11-20），**不是计费/额度**；仓库**没有 `billingProvider.js`**，只有 `server/tomorrow/billing/providerDispatch.js`（预占派发壳，providerDispatch.js:1-16）。两者不能当作计费证据。
4. **08_L5 的 `notifyPolicy` 与 `relay` 分属两层，不能互证**：`notifyPolicy` 是 **brief 克制机制的可调旋钮**（08 §2.4，位于 §2.1 三种 brief / §2.2 capabilities 之后）；`relay` 是**推送判断管道的末端**（08 §3.1 第 6 步、11_L5b §5.8）。"有 notifyPolicy 二元"不等于"有推送判断管道"，本表分两行核对。
5. **实机 22 张截图来自第二轮设置页全量取证**（REVIEW-1.28 L60 说明），可用于 Today 行为；其中 `04-today.png` 底部状态栏实拍到 `399M tok / 缓存命中 98%`，作为 Today token 计量的实机点；`screen-now.png` 混入 DSH 窗口，不采用。仓库页面注释 `EVIDENCE: A` 的 `/api/pricing/*`、`/api/channels` 等是"实测响应 fixture 只读镜像"，**只能证明展示层有 Today 数据，不能证明我们实现了计费**。

---

## 1. 链路 5 对照表（推送与提醒）

| 链路环节 | Today行为 | 我们现状 | 差距(无/小/中/大) | 证据 | 置信度(高/中/低) |
|---|---|---|---|---|---|
| 5.1 通知策略 notifyPolicy | `notifyPolicy: ["always", "if_action"]`——只有「总是通知／有动作才通知」两值；原文明说"没有「安静模式」、没有「按重要性分级」、没有「学你的作息」。它的通知策略是一个二元开关"（08 §2.4）。实机「通知」页只有 2 个开关：消息通知、入会提醒（①17-notify；REVIEW-1.28 L77） | `NOTIFY_POLICIES=['always','if_action']`（automationState.js:6），到点校验值（:49），`if_action` 且任务未成功/无结果项→`if_action_no_action` 跳过（automationScheduler.js:49-52）；但只作用于**自动化任务**，推送侧没有 notifyPolicy 字段，改成 4 个布尔 consent（pushService.js:165-167）+ H5 通知卡 1 主开关+3 类开关（tomorrow.html:2628-2654、5275-5279） | 中（枚举同源，但作用域/载体不同：我们缺 brief/卡片级的 always/if_action 表达） | ②08_L5 §2.4；①live-app/17-notify.png、REVIEW-1.28 L77；③automationState.js:6,49；automationScheduler.js:49-52；pushService.js:165-167 | 高 |
| 5.2 简报可调能力（brief 三型） | brief 只有 `morning/evening/health` 三种；capabilities 只有 `toggle`、`schedule{time,weekday}`、`contentPreference`；`cadence` 只有 daily/weekly；时间格式 `HH:MM`（08 §2.1-2.3） | 三种简报后端生成（briefs.js:1-10；briefs 路由 morning/evening/health：app/api/tomorrow/briefs/route.js:37-51）；`managedBriefs` 有 enabled/schedule(cadence/time/timezone)，但需 `MANAGE_BYPASS=1` + capability 授权，默认 `{enabled:false}`（managedBriefs.js:3-12）；无 weekday 维度、无 contentPreference 字段 | 中 | ②08_L5 §2.1-2.3；③briefs.js:1-10；managedBriefs.js:3-12；briefs/route.js:37-51 | 高 |
| 5.3 推送判断管道 | 完整管道：**7 个数据源**（connector/news/open/life_options/deep_work/explorer/legacy_outreach）→ 候选（`fact ≤32768`、`evidences ≤100`、`freshUntil`）→ **router fast/queue/refuse + reasonCode + confidence 0-1** → importance 二分类 → **act 九态** → relay；原文："这不是『没有判断』，这是一个做得相当扎实的信息准入系统"（08 §3.1；11_L5b §5.2） | 三触发器（到期/重要记忆/卡住）→ 屏蔽链+日上限 → 主动队列（proactiveSpeak.js:114-129,174-224）；feed/推送候选=plan 任务 → brake 复验 → speak 判定（模型/规则）→ 发送（feed.js:82-104；pushCandidates.js:8-35；brakePolicy.js:13-25,70-110；pushGuardian.js:160-252）；**无 7 源、无 router/置信度、无重要性二分类、无候选证据链对象** | 大 | ②08_L5 §3.1；11_L5b §5.2；③proactiveSpeak.js:114-129,174-224；pushCandidates.js:8-35；feed.js:82-104 | 高 |
| 5.4 行动结果九态 | `actOutcome` 九值：push／no_delivery／deferred_dnd／suppressed／pending／quarantined／canceled／not_run／unknown；"9 种结果里有 5 种是「不推」"（11_L5b §5.6；08 §3.2） | `DELIVERY_STATES` 九值完全一致（deliveryStates.js:27-37）+ 合法转移表（:69-79）+ 四态→九态映射（:81-86,135-148）；feed 接线（:298-310）；任务详情 UI 九态标签（tomorrow.html:4652、11373） | 小（枚举/UI 对齐；但真实推送路径只产出 sent/skipped 原因，pending/quarantined/canceled 无生产者；且 feed 的 give_brief→pending 与状态机 give_brief→push_reform 口径不一致） | ②11_L5b §5.6；08_L5 §3.2；③deliveryStates.js:27-37,81-86,298-310；tomorrow.html:4652 | 高 |
| 5.5 中继 relay（推送内容载体） | `plannedRelay{title≤1024, body≤16384, pushedAt}`——"这是『最终要推给用户的那段话』"（11_L5b §5.8）；relay 出口 delivered/pending/quarantined/canceled/visibleMessages（08 §3.1） | 全仓 grep `relay/中继/plannedRelay/visibleMessages` **0 命中**；Web Push 正文是固定串「Tomorrow 提醒」+ taskId（app/api/tomorrow/push/route.js:110；pushGuardian.js:230）；App 内主动卡只有 text（proactiveQueue.js:61，≤500 字），展示「我注意到」（tomorrow.html:5791-5797） | 大（无 relay 对象、无正文/时间、无可见消息集合） | ②11_L5b §5.8；08_L5 §3.1；③push/route.js:110；pushGuardian.js:230；proactiveQueue.js:61 | 高 |
| 5.6 投递回执与隔离（delivery 对象） | `delivery{deliveryId≤2048, status, outcome, handedOffAt, settledAt, quarantineCode≤1024, visibleMessages≤10 条 content≤64000}`（11_L5b §5.7） | Web Push 侧有 `sent / delivery_unconfirmed / failed / removed / sentKeys 去重`（pushService.js:182-189,351-441；pushGuardian.js:253-260）；投递占位 claim→settle（guardianQuota.js:26-64）；**无 deliveryId/quarantineCode/visibleMessages**；App 内队列 24h 过期（proactiveQueue.js:11） | 中（有送达回执/未知态，但载体是 Web Push，不是 Today relay/delivery schema） | ②11_L5b §5.7；③pushService.js:182-189,351-441；guardianQuota.js:26-64；proactiveQueue.js:11 | 高 |
| 5.7 送达渠道（微信 vs Web Push） | 默认聊天工具=微信，页面文案"主动消息也会在这里推送给你"，微信已连接（①16-channels.png；REVIEW-1.28 L71、L84）；onboarding 硬前提"channels——连聊天工具（微信二维码）／notification——开通知（不开它就废了）"（08 §7.1） | 只有 Web Push（VAPID + service worker，pushService.js:45-157；public/sw.js）；channels 页读只读 fixture（app/api/channels/route.js:8-11；settings/channels/page.jsx:14）；`.env.local` 键清单无 `PUSH_VAPID_PRIVATE`，代码缺该变量即 503 push.unconfigured（pushService.js:53-55；push/route.js:27-29） | 大（Today 有微信主动消息渠道；我们只有浏览器 Push，且默认未配置） | ①16-channels.png、REVIEW-1.28 L71/84；②08_L5 §7.1；③pushService.js:53-55；channels/route.js:8-11；.env.local 键名核对（无 VAPID） | 高 |
| 5.8 频控与克制 | 九态里 5 种不推；`deferredDnd`=因勿扰模式延后（08 §3.2）；brief 可调空间封闭且有限（08 §15）；页面生成硬上限：`generatedSceneGroups≤5`、`generatedTasks≤25`（11_L5b §6.4）。**每日推送上限：08/11_L5b 均无公开数值（标无证据）** | `DAILY_CAP=5`、`INTERRUPT_LIMIT=2`、`MIN_INTERVAL_MS=90min`（pushGuardian.js:22-24）；`defer9`「明天/9 点」偏好→9 点前不推（:76-85,144-151）；claim 事务内再校验日上限/间隔（guardianQuota.js:32-45）；consent_blocked（push/route.js:67-70） | 小（我方显式频控更细；Today 侧上限无证据，不能判定我们偏离） | ②08_L5 §3.2/§15；11_L5b §6.4；③pushGuardian.js:22-24,60-85,144-151；guardianQuota.js:32-45 | 高（我们）/低（Today 上限） |
| 5.9 实时事件与轮询 | 44 条 WS 实时事件，含 `notification.deliver`；pricing 域 `pricing.notices.changed.v1 · pricing.status.changed.v1`（08 §01）；轮询间隔/每页 700ms/50 条、WS 建连 8s（13_边界值 §六 L132-136） | 无 WS/SSE 通知事件面；明天页打开时 POST `/api/tomorrow/proactive/tick` + GET `/proactive/inbox`（tomorrow.html:5777-5783，页面自注"实时推送通道未定——现在是打开页面时拉取一次"：tomorrow.html:3207）；网络轮询 55s（抖动 15s）（tomorrow.html:13077,13338）；推送守护由 custom server 每 5 分钟 HTTP tick（app/api/tomorrow/push/tick/route.js:1-3,30-31） | 大（Today 事件推送 + 700ms 轮询；我们 30s UI tick/55s 拉取，无事件面） | ②08_L5 §01；13_边界值 §六 L135；③tomorrow.html:3207,5777-5783,13077,13338；push/tick/route.js:1-3 | 高 |
| 5.10 通知设置与授权 | 通知页 2 开关（消息通知/入会提醒）；onboarding 12 步含 `notification`（权限），原文"至少 2 个连接器 + 通知权限……缺了，『主动帮你』这件事在物理上做不到"（08 §7.1；11_L5b §12） | push consent 4 布尔持久化 + 类别 `mayDisplay` 授权（pushService.js:165-171,274-300）；H5 3 类开关与 consent 同步（tomorrow.html:5339-5346）；设置壳页 general 的 2 开关是静态展示、未接线（app/(shell)/settings/general/page.jsx:3-15）；settings API 只持久化 theme/fontSize/voice（settings/route.js:9-15,33-49） | 中（权限/开关有后端持久化，但设置壳页未接线；无入会提醒类开关） | ①17-notify、REVIEW-1.28 L77；②08_L5 §7.1、11_L5b §12；③pushService.js:274-300；general/page.jsx:3-15；settings/route.js:9-15 | 高 |
| 5.11 入会提醒（会议通知） | 通知页「入会提醒：检测到会议时显示通知」（①17-notify；REVIEW-1.28 L77） | 无会议提醒实现（server/tomorrow 内 grep「会议」只命中任务分类/会议纪要技能；calendarRecording.js 是"日历到点提醒→录音会话"入口，非会议通知：calendarRecording.js:1-7,36） | 大 | ①17-notify、REVIEW-1.28 L77；③calendarRecording.js:1-7,36；server/tomorrow 内无 meeting-reminder 实现（grep 结果） | 中（Today 实机明确；我方结论限于 server/tomorrow 面） |

---

## 2. 链路 6 对照表（计费与配额）

| 链路环节 | Today行为 | 我们现状 | 差距(无/小/中/大) | 证据 | 置信度(高/中/低) |
|---|---|---|---|---|---|
| 6.1 套餐/订阅档位 | **13 种套餐**：free_none／free_weekly／trial_7d／pro_monthly／ultra_monthly／internal_staff／manual_pro_1x/3x/6x／manual_ultra_1x/3x/6x／custom_grant——"13 种套餐里，有 8 种是『人工授予』和『内部员工』"（11_L5b §11.1）；套餐维度 free/pro/ultra/internal，额度档 pro_1x/3x/6x、ultra_1x/3x/6x（08 §10） | 后端**无套餐/订阅模型**（server 全仓 grep `accessPhase|entitlement|subscriptionState|microUSD` 无实现）；只有 mock `PLANS` 4 档 ¥29/¥59/¥129（lib/fake.js:121-126，无页面消费）；订阅页套餐读**捕获 fixture**（settings/subscription/page.jsx:15；app/api/pricing/status/route.js:8-10），fixture 显示 plan=pro、accessPhase=normal、entitlementEndsAt=2027-02-14（server/fixtures/pricing-status.json） | 大 | ②11_L5b §11.1；08_L5 §10；③fake.js:121-126；subscription/page.jsx:15；pricing/status/route.js:8-10 | 高 |
| 6.2 访问阶段/锁定状态机 | **14 个访问阶段**：pricing_selection → trial_started/ending/expired/usage_locked → authorized_trial_usage_locked → pro_active/usage_warning/usage_locked → payment_past_due/payment_locked → ultra_active/usage_locked → account_paused（11_L5b §11.2）；订阅状态 none/active/past_due/cancelled/expired；访问状态 normal/trial_expired_locked/payment_locked（08 §10） | 只有 8 个 `LOCK_REASONS` 词表（payment_locked/trial_expired_locked/usage_locked/account_paused…，billingLedger.js:5-8），`isLockReason` 只有定义、全仓无消费点（:9-11）；无 accessPhase 状态机、无 trial 期、无订阅状态；billing 默认关闭（:47-49） | 大（借了 Today 的锁定词表，但不是状态机） | ②11_L5b §11.2；08_L5 §10；③billingLedger.js:5-11,47-49（+ grep） | 高 |
| 6.3 额度单位与金额精度 | `amountMicroUsd: string().max(9).regex(/^[1-9]\d*$/)`——"额度以微美元计（microUSD），且用字符串传输防止精度丢失。这是金融级做法"（11_L5b §11.3）；`usage.progress` 是已用百分比、`progressText` 是剩余（13_边界值 §五 L100-104） | 成本用 JS number 元运算并 round 1e-6（usageLedger.js:77,80,104-105）；额度用整数单位（billingLedger.js:4,25-28）；**无 microUSD/字符串金额，无 progress/progressText 结构** | 大 | ②11_L5b §11.3；13_边界值 §五；③usageLedger.js:14-19,65-72,77-80；billingLedger.js:4,25-28 | 高 |
| 6.4 计量类别 | **8 类**：tasks／conversation／scheduled_tasks／daily_brief／widgets／system_reminder／memory_updates／cloud_computer——"八项分别计量"，且"与用量类别完全一致——同一套分类贯穿计量与通知"（08 §10.1-10.2）；实机用量页可见 6 行明细+免费标注（①12-usage；REVIEW-1.28 L67），捕获 breakdown 为 5 付费+3 免费（fixtures/pricing-status.json） | `USAGE_KINDS` 4 类 chat/search/asr/tts（usageLedger.js:12）；`BILLING_DIMENSIONS` 3 类 chat_runs/deepseek_search_requests/tavily_credits（billingLedger.js:4）——按调用成本分类，无法产出 Today 的 8 类明细 | 中 | ②08_L5 §10.1-10.2；①12-usage、REVIEW-1.28 L67；③usageLedger.js:12；billingLedger.js:4 | 高 |
| 6.5 用量展示结构 | `usage{title/progress/progressText/resetAt/breakdown.items[].usedPercent/display/freeServices}`；"`freeServices`：「Free」的那些，不算额度"（13_边界值 §五 L109-119）；实机：剩余 88%+按月刷新+可用重置 0 次+6 类明细（①12-usage；REVIEW-1.28 L67） | `usageSummary` 只返回 totalCost/events/byKind（按 kind 的 cost，单位元）（usageLedger.js:88-118）；启用 billing 时附 used/reserved/dimensions（:107-117）；**无 percentage/reset/freeServices**；GET `/api/tomorrow/usage` 只读且 HTML 端未消费（usage/route.js:8-27；grep tomorrow.html 无该端点） | 大 | ②13_边界值 §五；①12-usage；③usageLedger.js:88-118；usage/route.js:8-27 | 高 |
| 6.6 额度事件与定价展示面 | **12 种额度事件**（trial_started/trial_ending/pro_usage_warning/ultra_usage_warning/trial_expired/trial_limit_reached/authorized_trial_limit_reached/pro_limit_reached/ultra_limit_reached/subscription_ended/account_paused/free_chat_limited）（11_L5b §11.4）；**22 个定价展示面**（pricing_page/onboarding/plan_details/web_onboarding/settings_subscription/admin_payments_playground/chat_*_warning…）（§11.5）；实时事件 `pricing.notices.changed.v1`、`pricing.status.changed.v1`（08 §01） | 无额度事件/定价面枚举；只有 6 个只读 fixture 端点（app/api/pricing/{status,plans,billing,resets,contact-us,live-celebrations}/route.js:8-10 均为"读 fixture"）；plans/resets/notices 捕获为空（fixtures/pricing-plans.json `plans:[]`；pricing-resets.json `items:[]`） | 大 | ②11_L5b §11.4/§11.5；08_L5 §01；③pricing/*/route.js:8-10；fixtures/pricing-plans.json、pricing-resets.json | 高 |
| 6.7 价格与地区策略 | 全球版 **Pro $20/月·Ultra $200/月**；国内版**基础版永久免费**、注册送 **3 亿 tokens + 3 个月 Pro**；"订阅面向海外，国内版现阶段不准备收费"（16_台账 §三 L67-81）；国内/国外是两套完全独立服务（16_台账 §八 L178-182） | 无价格/地区配置；mock `PLANS` 为 ¥29/¥59/¥129（fake.js:121-126），与 Today 的 $20/$200 及国内免费两套口径都不一致，且无出处标注 | 大 | ②16_台账 §三/§八；③fake.js:121-126 | 高 |
| 6.8 模型倍率（1×–16×） | 11 个模型带 quota 倍率：DeepSeek/MiniMax/GLM Flash 1×、GLM 5.3/5.4 4×、Qwen3.8 Max 5×、Kimi K3.1 Pro Highspeed 16×（11_第五轮 §七 L186-198）；fixture 还含 HY4 Flash 0.5×、HY4 3×；实机行文案"消耗 N 倍｜对话、任务执行免费"（①11-model；REVIEW-1.28 L85） | `lib/fake.js` MODELS 7 个 multiplier 1/4/5，仅作 UI mock（fake.js:88-96）；**真实成本函数不乘倍率**（usageLedger.js:65-72）；billing 派发 units 固定（chat=1：application/chat.js:55；搜索按 maxUses/1-2：search-paid/index.js:62,154-155） | 大（倍率未进入计费/额度） | ②11_第五轮 §七；①11-model、REVIEW-1.28 L85；③fake.js:88-96；usageLedger.js:65-72；application/chat.js:55 | 高 |
| 6.9 token 计量 | 逐次记录 `inputTokens/outputTokens/totalTokens`（11_L5b §7.2）；token 估算算法 CJK 1.6 字≈1 token、其余 4 字≈1 token（13_边界值 §十一 L199-210）；实机底部状态栏显示累计 `399M tok`、缓存命中 98%（①04-today.png） | chat 收到上游 `usage.prompt_tokens/completion_tokens` → `recordUsage`（chat/turn.js:9-14；usageLedger.js:75-85），且 try/catch 为 best-effort（turn.js:13）；成本按 元/百万 token：输入 2、输出 8（usageLedger.js:14-19,65-72）；无 totalTokens 字段、无上游缺失时的估算、asr/tts/search 记账仅预留 kind | 中（有 token 记账，但没进入额度扣减闭环；无估算兜底） | ②11_L5b §7.2；13_边界值 §十一；①04-today.png；③chat/turn.js:9-14；usageLedger.js:12-19,75-85 | 高 |
| 6.10 额度预占/结算/对账（自建，Today 无对照） | 无 spec 证据（pricing-billing 捕获 fixture 只有 provider/store/subscriptionState none/managementUrls，无预占/结算字段）；【推测】服务端额度校验存在但客户端不可见 | 全套自建：billing_periods/billing_dispatches + reserved/used 约束（billingLedger.js:19-45,173-254）；beforeFetch 预占、finish 结算、unknown→人工 reconcile（billingLedger.js:206-266,269-354；billing/providerDispatch.js:23-59）；默认关闭（:47-49） | 中（自建工程增强，不能算还原；默认关闭＝运行时不生效） | ③billingLedger.js:19-45,173-254,269-354；providerDispatch.js:23-59；fixtures/pricing-billing.json | 高（我们）/低（Today） |
| 6.11 额度重置与邀请奖励 | 实机用量页有「重置用量｜可用重置 0 次｜立即重置」（①12-usage）；邀请 1/3/7 位好友注册，每档一次**重置机会**，最多 3 次；新用户 1 次（11_第五轮 §九 L214-218）；定价 resets 端点（fixture 捕获 items:[]） | 无重置实现；`/api/pricing/resets` 只读 fixture（route:8-10，items 空）；邀请仅 `/api/growth/invitations/me/link` 读 fixture（route:8-10）；无奖励发放/重置账本 | 大 | ①12-usage；②11_第五轮 §九；③pricing/resets/route.js:8-10；growth/invitations/me/link/route.js:8-10 | 高 |
| 6.12 计费门禁（402/429 + 锁定态生效） | 错误码 `402 QUOTA`（11_第五轮 §八 L202-210）；访问状态含 trial_expired_locked/payment_locked（08 §10）；12 额度事件含 pro_limit_reached/free_chat_limited（11_L5b §11.4） | 额度耗尽返回 **429 quota_exceeded**（billingLedger.js:184）；锁定词表 8 个但无消费点（:5-11）；billing 默认关（:47-49）→ 默认无门禁；无 402、无 trial/payment 锁执行点 | 大 | ②11_第五轮 §八；08_L5 §10；③billingLedger.js:5-11,47-49,184 | 高 |
| 6.13 计费 API/UI 接线 | 设置-订阅/模型/用量三页 + 22 个定价面 + `pricing.status.changed` 事件（08 §01 L49）；实机三页（①10/11/12；REVIEW-1.28 L67-68、L85） | `/api/tomorrow/usage` 只读成本（usage/route.js:8-27）**无 UI 消费**；`/api/tomorrow/quota` 实际是**迎合配额**不是计费（quota/route.js:10-17,24-36；engagementQuota.js:1-4,11-20）；`/api/pricing/*` 6 个只读 fixture 仅被 settings/subscription、settings/model 消费（page:15/16）；本地 usageLedger/BILLING 账本与 fixture 展示数据**未打通** | 大 | ③usage/route.js:8-27；quota/route.js:10-17；engagementQuota.js:1-20；subscription/page.jsx:15；model/page.jsx:16；①10/11/12 | 高 |

---

## 3. 差距汇总

- **链路 5（11 项）**：大 5（5.3 判断管道、5.5 relay、5.7 微信渠道、5.9 实时通道、5.11 入会提醒）；中 4（5.1 notifyPolicy 作用域、5.2 brief 可调能力、5.6 投递回执、5.10 设置接线）；小 2（5.4 九态、5.8 频控）。
- **链路 6（13 项）**：大 10（6.1 套餐、6.2 访问阶段、6.3 microUSD、6.5 用量展示、6.6 事件/定价面、6.7 价格、6.8 倍率、6.11 重置邀请、6.12 门禁、6.13 接线）；中 3（6.4 计量类别、6.9 token 计量、6.10 预占对账〔自建〕）。
- **一句话**：链路 5 的**克制机制骨架**已经很像（九态枚举、brake/consent/日上限/90 分钟间隔、notifyPolicy 二元在自动化层），但 Today 真正的强项——**7 源判断管道 + plannedRelay 正文/投递回执 + 微信主动消息渠道 + 700ms 事件轮询**——我们基本没有；链路 6 差距最大：Today 是"13 套餐 + 14 访问阶段 + microUSD + 8 类计量 + 22 定价面 + 1×–16× 倍率"的完整订阅产品，我们是"成本账 + 3 计费维度 + fixture 展示镜像"，且计费默认关闭、两套数据未打通。
- **建议优先核对（不属本轮结论，仅排序）**：① relay 正文/投递回执是否需要先做（推送文案目前只有 taskId）；② 微信/聊天工具渠道是否有接入计划（决定"主动消息"送达面）；③ 8 类计量与倍率能否映射到现有 usageLedger/billingLedger；④ 设置壳页通知开关与 consent 的接线；⑤ 是否明确"计费默认关"的产品口径。

---

## 4. 关键原文摘抄（②/指定取证文档，供复核）

1. **notifyPolicy 二元**（08_L5 §2.4）："`notifyPolicy: ["always", "if_action"]`——「总是通知」或「有动作才通知」。就这两个……没有「安静模式」、没有「按重要性分级」、没有「学你的作息」。它的通知策略是一个二元开关。"
2. **判断管道**（08_L5 §3.1）："7 个数据源 connector · news · open · life_options · deep_work · explorer · legacy_outreach……路由（router）route: fast / route: queue / route: refuse，reasonCode + confidence（0–1）……行动决策（act）——9 种结果……中继（relay）delivered / pending / quarantined / canceled / visibleMessages"。
3. **九态五不推**（08_L5 §3.2）："9 种结果里有 5 种是「不推」。"
4. **中继正文**（11_L5b §5.8）："`plannedRelay{title ≤1024, body ≤16384, pushedAt}`——这是『最终要推给用户的那段话』……16KB 正文上限说明它可以写相当长的内容，不是一句话推送。"
5. **投递归宿**（11_L5b §5.7）："`delivery{deliveryId, status, outcome, handedOffAt, settledAt, quarantineCode, visibleMessages[≤10]{messageId,threadId,content ≤64000,createdAt}}`。"
6. **8 类计量=8 类通知**（08_L5 §10.1/10.2）："items[].key: [tasks, conversation, scheduled_tasks, daily_brief, widgets, system_reminder, memory_updates, cloud_computer]……与用量类别完全一致——同一套分类贯穿计量与通知。"
7. **13 套餐**（11_L5b §11.1）："13 种套餐里，有 8 种是『人工授予』和『内部员工』……manual_pro_1x/3x/6x —— 人工给的 Pro，1倍/3倍/6倍额度。"
8. **14 访问阶段**（11_L5b §11.2）："14 个阶段构成一个完整的状态机：选择 → 试用 → 到期 → 转化 → 额度预警 → 额度用尽 → 欠费 → 暂停。这是一个成熟的订阅产品才有的状态设计。"
9. **microUSD**（11_L5b §11.3）："`amountMicroUsd: string().max(9).regex(/^[1-9]\d*$/)`——额度以微美元计（microUSD），且用字符串传输防止精度丢失。这是金融级做法。"
10. **12 额度事件/22 定价面**（11_L5b §11.4/§11.5）："trial_started…free_chat_limited"；"pricing_page/onboarding/plan_details/web_onboarding/settings_subscription/admin_payments_playground/chat_trial_started…"。
11. **价格**（16_台账 §三）："全球版：Pro $20/月（日常工作）· Ultra $200/月（更复杂任务）……国内版：基础版永久免费；注册送 3 亿 tokens + 3 个月 Pro……国内版现阶段不准备收费。"
12. **倍率**（11_第五轮 §七）："DeepSeek V4.1 Flash 1×／MiniMax M3.1 Flash 1×／GLM 5.3 Flash 1×／GLM 5.3 4×／Qwen3.8 Max 5×／Kimi K3.1 Pro 8×／Kimi K3.1 Pro Highspeed 16×。"
13. **轮询与运行时**（13_边界值 §六）："轮询间隔 / 每页 700ms / 50 条"；"WS 建连超时 8 秒"。
14. **token 估算**（13_边界值 §十一）："中日韩字符 1.6 字≈1 token，其余 4 字≈1 token。"
15. **邀请重置**（11_第五轮 §九）："邀请 1 / 3 / 7 位好友注册成功，每到一个档位可获得一次重置机会，最多 3 次……奖励是「重置额度」，不是「新增额度」。"
16. **实机事实**（REVIEW-1.28 L67、L77、L85）："用量 = 6 类明细：日常对话 5%、任务执行 0%、建议与提醒（免费）、高复杂度任务 0%、定时任务 0%、每日简报 5%；顶部是剩余 88% + 按月刷新"；"通知｜2 开关：消息通知、入会提醒"；"模型｜「Today 提供」7 个，行内显示「消耗 N 倍｜对话、任务执行免费」"。

---

## 5. 未覆盖 / 待核（避免误判为"没问题"）

1. **Today 侧无公开证据的项**：每日推送上限/节流值、router 的 reasonCode 全清单、importance 判定算法、relay 是否有更多状态字段；本表中凡"Today 无证据"处均标低/中置信度，不能当作"Today 也这样"。
2. **① 实机覆盖有限**：live-app 只有 22 张页面截图（无抓包/日志），"通知实际送达、relay 行为、额度扣减过程、700ms 轮询"没有运行时数据点；相关结论只能依赖代码注释级取证文档（②/指定文档）。
3. **仓库覆盖面**：本报告只审 `server/tomorrow/` 的 proactive/push/feed/billing/usage 相关模块 + 设置页/计费 fixture 接线；未审前端完整推送接线、每日简报定时触发（cron）、以及 server 外层的部署入口；"无实现"结论均限 grep/已读范围。
4. **运行时生效性**：即便代码存在，`TOMORROW_BILLING_ENABLED` 未在 `.env.local/.env.example` 声明（默认关，billingLedger.js:47-49），`PUSH_VAPID_PRIVATE` 亦未声明（默认 push.unconfigured，pushService.js:53-55）——**"实现存在"≠"运行时生效"**，本轮未启动服务验证。
5. **mock 与 real 边界**：`lib/fake.js` 的 PLANS/MODELS/USAGE、`server/fixtures/` 的 pricing/channels 数据均为原型展示/捕获镜像，不计入"已实现"；settings/subscription、settings/model 两页渲染的是 Today 捕获数据，与本仓库 usageLedger/BILLING 账本无数据通路。
6. **11_L5b 事件对象属 outreach 域**：§5.1 的 23 字段事件对象是推送候选事件，不是聊天/任务事件；本表 5.3/5.5 已按推送域引用，未与链路 3/4 混域。
