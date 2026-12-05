# 交叉复核：链路 6（计费与配额）"差距大"结论

> 复核对象：`C:/todaycap/audit-链路5-6.md` 链路 6 的 10 条"差距=大"（6.1/6.2/6.3/6.5/6.6/6.7/6.8/6.11/6.12/6.13）
> 任务方重点：13 套餐 / 14 阶段 / microUSD / 8 类计量。
> 方式：**只读**。原报告用「11_L5b/08_L5/16_台账 SPEC 原文 + 代码行号」；本次换独立路径：
> ① **Today 1.28 本机安装包解包产物**（zod API 契约，实机产物级）— 用于 13 套餐/14 阶段/microUSD/8 类/22 定价面；
> ② **实机截图** `12-usage.png`、`11-model.png`、`02-tasks.png` 与 **捕获 fixture** `server/fixtures/pricing-status.json` 互证；
> ③ **我们仓库的测试断言/路由实现**（"pricing-status 测试"不存在，改查路由+订阅页+usageLedger/billing 测试）。
> 时间：2026-12-05，未改任何代码/配置。

## 0. 独立证据源
- T1 `C:\todaycap\desktop-1.28.0\prod-extract\apps\web\.next\server\chunks\ssr\packages_api-client_src_generated_zod_gen_ts_0eqa0pq272kiz._.js`（下称 zod_gen）
- T3 `...\ssr\packages_realtime-contract_src_socket_0gk0jm4j3r1n-._.js`（pricing 事件名）
- F `C:\Users\Administrator\Desktop\Today-H5-Prototype\server\fixtures\pricing-status.json`（捕获的 Today `/v1/pricing/status` 实测响应；`app/api/pricing/status/route.js` 原样回放）
- 截图 `C:\todaycap\shots\live-app\12-usage.png` / `11-model.png` / `02-tasks.png`
- W：`server/tomorrow/usageLedger.js`、`billingLedger.js`、`usageLedger.test.mjs`、`billing.test.mjs`、`lib/fake.js`、`app/(shell)/settings/subscription/page.jsx`、`app/api/tomorrow/usage/route.js`

## 1. 逐条结论（10 条）

| 编号 | 原结论 | 本次独立路径与发现 | 判定 |
|---|---|---|---|
| 6.1 套餐/订阅档位 | 大：Today 13 种套餐；我方无套餐模型 | **一致（补强）**。zod_gen `usageGrantKey` 枚举**恰好 13 值**：`free_none, free_weekly, trial_7d, pro_monthly, ultra_monthly, internal_staff, manual_pro_1x/3x/6x, manual_ultra_1x/3x/6x, custom_grant`；配额档位另有 `quotaProfile: pro_1x/3x/6x/ultra_1x/3x/6x/internal_staff` 与 `plan: free/pro/ultra`。我方全仓 grep `accessPhase/entitlement/subscriptionState/microUSD/usageGrantKey` 无实现；仅 `lib/fake.js:121-126` mock 4 档 ¥29/59/129（无页面消费）。 | **一致** |
| 6.2 访问阶段/锁定状态机 | 大：Today 14 个访问阶段；我方只有 8 个锁定词表且无消费点 | **一致（补强，附术语修正）**。zod_gen 精确存在 14 值枚举：`["pricing_selection","trial_started","trial_ending","trial_expired","trial_usage_locked","authorized_trial_usage_locked","pro_active","pro_usage_warning","pro_usage_locked","payment_past_due","payment_locked","ultra_active","ultra_usage_locked","account_paused"]`；`serviceState` 另有 `normal/usage_locked/trial_expired_locked/payment_locked/version_blocked/abuse_locked/admin_locked`。**术语修正**：该 14 值在 1.28 代码里字段名是 `scenario`（定价调试态机），而 `accessPhase` 字段本身只有 `none/trial/normal`——"14 个访问阶段"的说法数字对、字段名不精确。我方：`billingLedger.js:5-8` 8 个 `LOCK_REASONS`（含 payment_locked/trial_expired_locked/usage_locked/account_paused/abuse_locked…），`:9-11 isLockReason` **全仓无消费点**；`:47-49 billingEnabled` 默认关（`TOMORROW_BILLING_ENABLED==='1'` 才开）。 | **一致（术语需注）** |
| 6.3 额度单位/金额精度 | 大：Today microUSD 字符串防精度丢失；我方 JS number 元、round 1e-6 | **一致（补强）**。zod_gen 精确匹配：`amountMicroUsd: string().max(9).regex(/^[1-9]\d*$/)`（与 11_L5b §11.3 引文一字不差）；配额快照另有 `usedAmount/warningAmount/hardLimitAmount/remainingAmount` 为定点 6 位小数字符串。我方：`usageLedger.js:14-19,65-72` 成本用 JS number（元/百万 token）并 `Math.round(cost*1e6)/1e6`；无 microUSD/字符串金额。 | **一致** |
| 6.5 用量展示结构 | 大：Today 剩余/百分比/重置时间/breakdown/freeServices；我方无 | **一致（强互证）**。**截图 12-usage.png 与捕获 fixture 数值精确互证**：fixture `progress=12`、`progressText="88% left"`、`period=monthly`、`resetAt=2026-12-14…`；截图显示「剩余 88% / 已使用 12% / 按月刷新 / 重置用量 可用重置 0 次」。zod_gen 亦有 `period weekly\|monthly`、`state available\|exhausted`、`remainingPercent`、`resetAt`、`breakdown`。我方：`usageLedger.js:88-118 usageSummary` 只返回 totalCost/events/byKind（按 kind 的元），无 percentage/reset/freeServices；`app/api/tomorrow/usage/route.js:8-27` 只读、`public/tomorrow.html` 无该端点消费（grep 0 命中）。 | **一致** |
| 6.4 计量类别（注：原表评级=中） | 中（非大）：Today 8 类；我方 4 类 usage + 3 维度 billing | **数字一致，但评级口径有分歧（见 §2-1）**。zod_gen 用量明细 key 枚举=8：`tasks, conversation, scheduled_tasks, daily_brief, widgets, system_reminder, memory_updates, cloud_computer`。捕获 fixture 为**5 付费明细（tasks/scheduled_tasks/daily_brief/memory_updates/cloud_computer）+3 免费项（chat/generic/proactive）=8 行**；截图 12-usage 实拍 6 行可见（日常对话/任务执行/建议与提醒[免费]/高复杂度任务/定时任务/每日简报），其余在折叠区。我方：`usageLedger.js:12 USAGE_KINDS=['chat','search','asr','tts']`（4 类）、`billingLedger.js:4 BILLING_DIMENSIONS=3`（chat_runs/deepseek_search_requests/tavily_credits）——按调用成本分类，确实无法产出 Today 8 类明细。⚠ **注意两套 8 类 key 命名并不完全一致**（fixture 免费项为 chat/generic/proactive，1.28 客户端枚举为 conversation/widgets/system_reminder 等），说明"8 类"数字稳定、具体类目随版本/地区有差异。 | **数字一致；评级"中"（与任务摘要"差距大"不一致）** |
| 6.6 额度事件/定价展示面 | 大：12 额度事件 + 22 定价展示面；我方无 | **部分一致**。zod_gen 的 `surface` 枚举**精确 22 值**（pricing_page/onboarding/plan_details/web_onboarding/settings_subscription/admin_payments_playground/chat_trial_started/profile_trial_started/chat_trial_ending/profile_trial_ending/chat_pro_usage_warning/profile_pro_usage_warning/chat_trial_expired/profile_trial_expired/chat_trial_limit_reached/chat_authorized_trial_limit_reached/chat_pro_limit_reached/profile_pro_limit_reached/chat_ultra_limit_reached/profile_ultra_limit_reached/chat_subscription_ended/chat_free_chat_limited）→ 22 定价面**独立确认**。**12 个额度事件**在客户端未见枚举（`noticeTypes: string[]`），仍只有 11_L5b §11.4 文档证据 → 待核。我方：无额度事件/定价面枚举，只有 6 个只读 fixture 端点（`app/api/pricing/*/route.js` 均"读 fixture"）。 | **部分一致（22 面确认；12 事件待核）** |
| 6.7 价格与地区策略 | 大：全球 Pro $20 / Ultra $200，国内免费+3 亿 tokens | **无法独立复核（待核）**。16_台账 §三 是唯一来源；1.28 客户端产物里价格由服务端下发（`priceText: string`，purchase 契约），本地无 $20/$200 字样；本次未联网核实官网。我方 mock `PLANS` ¥29/59/129 与两套 Today 口径均不一致（已复核 `fake.js:121-126`）。 | **待核（不强行下结论）** |
| 6.8 模型倍率 | 大：1×–16× 倍率未进入计费 | **部分一致**。实机 `11-model.png` 独立确认行文案「消耗 1×/4×/5×｜对话、任务执行免费」：DeepSeek V4.1 Flash 1×、MiniMax M3.1 Flash 1×、GLM 5.4 Pro 4×、GLM 5.3 4×、GLM 5.3 Flash 1×、Qwen3.8 Flash 1×、Qwen3.8 Max Pro 5×（Kimi 8×/16× 在折叠区外未拍到，只有 11_第五轮 §七 文档）。我方：`fake.js:88-96 MODELS` 7 条 multiplier 1/4/5 仅 UI mock；`usageLedger.js:65-72 costOf` **不乘倍率**（真实成本函数），`application/chat.js` 派发 units 固定 → "倍率未进入计费"确认。 | **部分一致（1/4/5× 实拍确认；8/16× 待核；机制一致）** |
| 6.11 额度重置/邀请奖励 | 大：重置用量 + 邀请 1/3/7 档重置次数；我方无 | **一致（补强）**。截图 12-usage 实拍「重置用量｜可用重置 0 次｜立即重置」+ 侧栏「邀请好友」；zod_gen 邀请奖励结构确认：`rewards{grantedResetCount,pendingResetCount,milestones[requiredInviteCount…]}`、`successfulInviteCount`（与 11_第五轮 §九 的 1/3/7 档吻合）。我方：无重置实现；`app/api/pricing/resets/route.js:8-10` 读 fixture（items 空）、邀请仅 `/api/growth/invitations/me/link` 读 fixture。 | **一致** |
| 6.12 计费门禁 | 大：Today 402 QUOTA + 锁定态生效；我方 429、billing 默认关、无 402 | **部分一致/待核**。我方已独立确认：`billingLedger.js:184` 不足返回 **429 quota_exceeded**（测试 `billing.test.mjs:307` 断言）；默认关 `:47-49`；锁定词表无消费点。Today 侧：**402 QUOTA 仅 11_第五轮 §八 文档**；1.28 客户端错误包络 `code: string`（非枚举），本次无法从产物复核 402 → 待核。 | **我方一致；Today 402 待核** |
| 6.13 计费 API/UI 接线 | 大：Today 22 定价面 + pricing.status.changed 事件；我方 usage 无 UI 消费、两套数据未打通 | **一致（补强）**。T3 事件字典确认 `pricing.noticesChangedV1:"pricing.notices.changed.v1"`、`pricing.statusChangedV1:"pricing.status.changed.v1"`；T1 surface 22 值确认。我方：`/api/tomorrow/usage` 只读且 `public/tomorrow.html` 无消费（grep 0）；`/api/pricing/*` 6 个路由均读 fixture（`status/route.js` 原样回放）；`settings/subscription/page.jsx:15`、`settings/model/page.jsx:16` 消费的是捕获数据；`usageLedger/billingLedger` 与 fixture 展示**无数据通路**（全仓 grep `usageGrantKey/microUSD` 0 命中）。 | **一致** |

小计：**6 条一致（6.1/6.2/6.3/6.5/6.11/6.13）、2 条部分一致（6.6/6.8）、2 条待核（6.7/6.12）；另 6.4 数字一致但与"差距大"评级口径冲突（见 §2）。**

## 2. 对不上/需要澄清的点

1. **6.4 评级口径分歧（最需要澄清）**：`audit-链路5-6.md` 表格里 **6.4 计量类别 = 中**（不是大），§3 汇总的大项清单也不含 6.4；但审计 §3 的"一句话"与任务方摘要把"8 类计量"并入链路 6 的重点。本次独立复核：**8 类本身为真**（1.28 枚举 8 key + 捕获 fixture 5+3=8 行），但我方 4 类 usage/3 维度 billing 属于"不同分类法"，且截图/fixture 的类目命名与 1.28 枚举不完全一致 → **"中"更贴近实际，摘要按"差距大"引用会高估**。
2. **6.7 价格数字无独立来源**：$20/$200、国内免费+3 亿 tokens 只有 16_台账 文档；本机 1.28 客户端不携带价格数字（服务端 `priceText`），无法交叉。要么补官网/抓包，要么保持"中置信文档证据"。
3. **6.12 Today 402 QUOTA 只有第三方逆向文档**：1.28 客户端错误包络是自由 `code:string`，无法枚举复核；我方 429 等已测试确认。建议 Today 侧标"文档证据、未实机复核"。
4. **6.6 的 22 定价面已由实机产物独立确认**（比原报告"仅 11_L5b 文档"更强）；12 额度事件仍无产物级证据（`noticeTypes` 为 string[]），两半置信度不同，宜分开标注。
5. **6.2 术语**：14 值在 1.28 代码中是 `scenario` 字段（定价调试态机）而非 `accessPhase`（后者只有 none/trial/normal）；"14 个访问阶段"作为产品概念成立，但引用字段名时需谨慎。

## 3. 未覆盖
- Today 服务端计费实现、402 实机回包、$20/$200 官网价格：本机无网络/无抓包，未复核。
- 6.9（token 计量，评级中）、6.10（预占/结算，自建）：非"大"项未逐条复核；顺带确认截图 02-tasks.png 底部状态栏实拍 `399M tok / 缓存命中 98%`（Today token 计量实机点），我方 `chat/turn.js:9-14` 用上游 `prompt_tokens/completion_tokens` 记 usage（best-effort）。
