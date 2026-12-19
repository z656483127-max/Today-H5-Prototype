# Agent 架构对比复审 A：二总（H5(2) 最新 vs v7 基线）

> 复审对象：二总 APK。只读；未改 APK、源码、H5 或其它报告。
> 证据标签：**[A｜v7 已核]** = v7.0 JADX 源码 + 19 条沙箱请求 + v7 全量审计；**[B｜H5(2) 自述]** = H5(2) 声称 v8.0/8.1/8.2/9.0 已落，无对应 APK/源码/测试；**[C｜设计/待核]** = 仅设计或口径不明；**[D｜矛盾/纠错]**。
> 覆盖：H5(2) 文字版 3,454 行全读，HTML 关键字段逐处回查（头部 KPI、15 source、8 包黑名单、交接、V9 页眉/清单/页脚）；v7 审计 473 行全读；v9 增量审计 119 行全读；对比建议 234 行全读；并回读 v7 源码 `Agent.java`、`Tools.java`、`MainActivity.java` 关键段核错。
> **总判断：二总最强的是“单主控 + 真闭环 + 每轮工作集 + 单轮可重建”，不是多 Agent。H5(2) 的 V8/V9 是一份有价值的设计/自述，但仍没有 v8/v9 代码可核；V9 连“是否已落”都自相矛盾，不能当已实现。**

## 0. 先纠三个证据层错误（否则会把已核的 v7 说成没有）

1. **[D] 不能说“v7 没有共享板、chat 不带 `[最近]`”。** 《v9 增量审计》§1/§2 和《对比建议》顶部把这两项当成 R34 之后才补；但 v7 源码 `Agent.java:1009-1078` 已把提醒/待审批/卡片/目标/建议各取最近 3 条拼进 `buildRecent`，`Agent.java:323-326` 的 `runChat` 把 `buildRecent` 追加到当前 user；v7 审计 D-09/P-02 也明确记载。**这两项是 [A｜v7 已核]，不是 H5(2) 新增。**
2. **[D] 不能说“R38 的卡片/审批通知修复 v7 没有”。** v7 源码 `Tools.java:340-399` 已对审批和 `make_card` 调 `Notify.push`；`MainActivity.java:870-895` 的 `decide` 对 `open_url` 调 `ACTION_VIEW`，`:939-948` 的卡片按钮会写入“点了卡片按钮”的用户消息并标 done；v7 审计 R-11、P-12/P-14 亦有。**R38 的落地属于 [A｜v7 已核]；增量审计“v7 无此通知修复”是误判。** v7 仍缺的是回执/点击划掉采集、多槽通知、审批回写模型。
3. **[D] H5(2) 自己把很多 V8/V9 项既写“已落”又写“未落/未验”。** 详见 §6、§10；阅读时必须逐条回原文，不能只看页眉或增量审计摘要。

## 1. 角色 / 拓扑

- **[A] 实际是 4 个 LLM 角色 + 程序层，不是 5 个 Agent。**
  - `main`：唯一主 Agent、唯一带工具；chat、事件批、tickDue 到点都走它；工具面 11 个；`maxSteps=4`（最多 5 次 API）。
  - `extract`（`doRefresh`）：无工具一次性 JSON 提炼器；材料=旧 messages（>20，截 600）+ obs tail30（去 err）→ `{index,prefs,self,memories}`；每 8 条 triggered obs 或 prompt 增量 ≥30,000 触发；失败重试 1 次后静默。
  - `night`：无工具；≥23 点首次扫描；材料仅 goals+memory20+say10（**没有 obs**，与其 INSTR 自述矛盾）；输出 goals/suggestions/watch。
  - `suggest`：无工具；≥7 点晨报或按钮；材料 mode/now/goals/memory15/suggestions；`morning/suggest` 靠 user 前缀分流；返回 cards。
  - `Search` / `Gate` / `Tools` / 定时器 / `ScanAlarmReceiver` 是**程序函数**；没有第 5 个检索 LLM。
- **[A] 谁调谁**：全部经 `Agent.EX` 单线程 FIFO 进入；主控直接调工具，后台三角色不互调；无 handoff、无多 Agent 讨论/投票/互审、无独立 verifier、无长任务 task agent。所谓“多智能体”是 **1 个主控 + 3 个后台单次 JSON 提炼工位 + 程序层**。
- **[B/C] “5 个智能体”口径仍在**：H5(2) 多次把主/提炼/夜跑/建议 + 检索层（程序）并称 5 个；**把程序算成智能体**。V8.1 `runFree` 只在一行清单出现：`INSTR_FREE · submitFree · tryFree/runFree · free.jsonl · 第7标签「自由」· 设置（10 轮/120 分）`；**没有模型、提示词内容、工具/权限、是否新 LLM 的任何说明**，不能据此认定第 5 个 LLM 或新 Agent。V8.0 自述的 V8-09 自由空间明确是“预留、未落码、仅设计”（H5(2) 文本 L2895/L2924）。
- **[A] 共享板是“状态注入”，不是 Agent 通信**：每轮 `buildRecent` 现拼 State（卡片/目标/建议/提醒/待审批/最近判定等），不是持久快照；且这套 v7 已有。

## 2. 感知 / 触发

- **[A] v7 实际 10 个 `observation.source` 字面量**：`track_change, notification, calendar, location, activity, usage, barometer, screen, app_switch, heartbeat`。`battery/charging/network/audio_mode/outputs/volume/screen_on/locked` 是 `Signals.ambient`，附在部分事件上，**不是独立 source**；`scanTick` 的 usage/location/activity/barometer/screen 多数不带 ambient。
- **[A] v7 已有自动心跳/扫描（不是 v8 才出现）**：poller 1.5s；tickDue 20s；hbTimer 首 30s、之后 `max(60, heartbeatMin)*60s` → **默认实际 60 分钟**；scanTimer 首 45s、之后 `max(60, scanMin)*60s` → **默认实际 60 分钟**；`checkDaily` 在 scanTick 末尾：≥7 点晨报、≥23 点夜跑。H5(2) 反复写的“30 分钟/5 分钟”与 v7 代码不符（配置 <60 一律钳 60）。
- **[A] v7 Alarm 兜底很弱**：`MainActivity.onCreate` 才挂 `setInexactRepeating` 15 分钟；无 BOOT、无 WAKE_LOCK；只兜 scan；`scanTick` 在系统主线程同步跑、无 running 防重入；Alarm 创建被重置到 now+15m。H5(2) 把 V7-02 记作已落，但严格验收只是部分落地。
- **[B] H5(2) 新增自述**：V8.0“已落”9 条事件驱动——亮/灭屏、MediaSession 监听变化（→kickPollNow）、耳机/蓝牙、插电/拔电、位置 PASSIVE、TIME_TICK、网络、下一闹钟、挂着通知；另加 `media_state` 暂停/继续。V8-02 自述 `setExactAndAllowWhileIdle` + 每次 onReceive 续排 + 扫描亮屏 60s/灭屏 15min + `scanTickAsync`；V8-06 usage 增量；V8-08 scan 顺带 next_alarm / activeNotifs（黑名单→类别白名单→只读 title 差分发 `notifs`）。**全部只有 H5 叙述，没有 v8 APK/源码/抓包。**
- **[D] “15 种 source” 是自述口径，不是已核 source 数**：交接页列出 `track_change/media_state`、`notification/notifs`、`calendar`、`location`、`activity`、`barometer`、`app_switch`、`usage`、`screen`、`power/audio_device/network`、`heartbeat` 共 15 个名字；其中不少在 v7 属 ambient 字段而非 source，`notifs/media_state/power/audio_device/network` 在 v7 源码未见为独立 source 字面量。**同时旧页仍写“11 类 source”，v7 源码是 10。** 当前唯一稳妥表述：v7=10[A]；H5(2) 自述 15[B]；旧页 11=旧口径[D]。
- **[D] 自动/事件能力的真机验证没有交付**：V9 清单尾行“其他”仍列“自由轮跑没跑 · 短信 body 有没有 · 观测自动行 / track_change / 锁屏”为未核；V8 页自身也自述仅编译 + 源码断言。**“V8.1 / V8.2 已装过机”是自述，不等于已验证。**

## 3. 决策循环

- **[A] 路径**：事件批 → `Gate.check` → `main` → `parseTag` → 处理；但 **chat 不走 Gate**：`runChat` 不 check、不 mark，直接 `callWithTools`；所以每日上限/冷却/通话门只约束事件，不约束用户对话。H5(2) 未声称改成 chat 也过门。
- **[A] 六档与 parseTag**：v7 文本解析只认 `PASS` + `SAY/DEFER/ASK/WATCH`（后接冒号/全角冒号），**无 ACT 文本分支**；直接 `tool_calls` 才是 ACT。空白/`""`→PASS；非空未知文本→SAY；`PASS` 原文总长 ≥20→SAY；先抽走 `WHY/理由:` 作 why；HTTP/网络失败→obs err，不 SAY。`DEFER` 只认第一个 `HH:MM`，已过就 +1 天，无时间则 `due=0` 永不触发；reminder 文本用 **WHY 行**。H5(2)“六档 + WHY”是叙述，不等于 parser 已有 ACT 分支；v7 “默认 PASS”主要靠提示词，不是硬保底（空输入→PASS 只是特例）。
- **[A] ReAct / maxSteps**：`callWithTools` 最多 `maxSteps=4` 轮工具 + 1 次收尾 = 最多 5 次 HTTP；assistant tool_calls / role=tool 回填；最后一轮仍返回 tool_calls 则丢弃、不执行；工具副作用可跨后续 API 失败保留；主流程无重试/退避（仅 JSON 角色重试 1 次）。H5(2) 的“retry/backoff、每步摘要”是设计，不是 v7 实装。**无 task agent、无 handoff、无 verifier。**
- **[A] Gate 4+ 条**：通话模式且非音乐活跃→拦；`isMusicActive` 时放行并 `audioFalsePositive++`；`bypassCall` 一次性跳过；日切；`dailyCap=200`；`cooldown=60s`；`lastKey==同 key` 且距 `lastCallAt<5min`→拦（**lastKey 单槽**，中间过了别的 key 就失效）；`Throwable`→放行（**fail-open**）；Gate.mark 在 API 之前，失败也计 `callsToday`/占 lastKey。V8-05 自述加 `freshBlock`（实时算“还剩 37s”）只是把冷却/剩余时间显示算准，不是新门。v6.3 的音乐交叉校验、bypassCall 在 v7 已核。
- **[D] 1.2s 合并自相矛盾**：交接页说“APK 没有合并（每事件各自过门），PC 沙箱才有 1.2s”；整体复盘、保护清单、全量走查又写“合并 1.2s”。v7 源码/审计：无窗口、无 postTime 去重、无优先级，“合并 1.2s 不存在”。**只能算 PC 设计/旧口径，不能算 APK 能力。**
- **[A] tickDue**：20s 扫 reminders；到期**先标 fired** 再发 heartbeat → Gate/API；被拦或失败**永久丢**（V7-11 被拦队列未做）。V7-05 自述修了 tickDue 写 `lastHeartbeatAt`（v7 已核为部分：写在调用前=尝试时间）；**“先 fired 再 Gate”未修**，H5(2) R50 未修清单仍含“被拦不排队”。
- **[B/C] 自动/自由时间**：v7 的真实心跳默认 60min（不是 30min）；V8 自述改调度但未核。`runFree` 在 V8 设计里是“每天一段自己的时间：出去漫游/独立世界/带东西回来/限额/RSI 第一步”，V8-09 明确“预留、先设计不落”；V8.1 仅自述已装 APK 0444/vc16，是否落未知。**不能把它算作已实现的自主/学习循环。**

## 4. 工作记忆 / 长记忆

- **[A] v7 memory**：10 字段 `{id,kind,text,tags,source,confidence,scope,status,created_at,updated_at}`；`status` 永远 active；**无 evidence、无 expires_at、无 superseded_by、无 deleted、无 update**；`rememberChat` 每句 user/assistant 都写 `kind=chat`（240 字截断、同日同文 tail80 去重），大量记忆是对话回声；`rememberEvent` 每次事件写 `kind=event`；refresh 产出 `fact/source=refresh`；tool 写 `source=tool/conf=0.8`。没有“记录层/证据/生命周期”。
- **[A] v7 LIVE**：只有 `index/prefs/self` 三个**纯字符串数组**，上限 4,000；`applyRefresh` 追加 + 全等去重，超限从 index→prefs→self 删首条；无条目 id、无版本、无历史、无审计、无过期；UI 可手改；主二总 11 工具里没有写 LIVE 的；**LIVE 保存超限先改内存后检查、失败不回滚**；“清空 LIVE”无确认。
- **[A] v7 刷新/清空边界**：refresh 把 messages 裁到 keepMsgs=20（对话上下文会变短），但 `chat.jsonl` 第 7 本已补；清空全部只清 10 个顶层 State 键 + 6 本 JSONL（obs/memory/say/call/tool/activity），**不清 chat.jsonl、cfg、lastScan、morningDay/nightDay、play_stats 等**。`activity` 仅 event/chat 成功写；没有压缩六步/700K/空闲整理。
- **[B] H5(2) V9 设计（不是已核实现）**：LIVE 上限 50,000，四层——`anchor`（≤20k）、`index`（≤20k，上半“近”/下半“旧”）、`prefs`（≤5k）、`self`（≤5k）；每行带 memory id（`m_xxx`）→ `read_memory` 直达；memory 加 `who/intent/value/tier/valid_from/invalid_at/superseded_by/status`；检索三路先滤 active；工具全量（`MAX_DOCS 500→全量`、`read_memory tail1000→全量`）；前端分页 25/按天/搜索；`dailyTidy`→深睡整理（读 transcript 写“今天发生了什么”、demote/merge/supersede、before→after 可回滚）；`Backup.java` 备份导出仅在页眉一句话，清单无 I/J 行，且“全量导出/备份”仍列“待定”。
- **[D] V9 是否已落自相矛盾**：页眉 L2384 说 05:40 已落（APK 0540/vc18/9.0，A–J 全部 ✅，含 Backup.java）；同页清单 A–G 仍 ⬜ V9、无 I/J 行；页脚 L2488 写“V9.0 未落”；页眉“0 删除”与清单“可回滚”亦无实现证据。**只能按设计/待核，不能按已实现。**
- **[A/D] 边界仍然没有**：没有用户删除/遗忘；没有 CAS/单写者/owner/多租户/工作域；没有逐条 evidence/版本/审计轨迹；“零删除、只降级/作废”是 V9 的设计口号，不是已落治理能力。V9 即使落地，`status=superseded`/`invalid_at` 也没有用户删除权、证据链、审计，`before→after 可回滚`只是 G 项提案。

## 5. 工具 / 行动 / 审批

- **[A] v7 共 11 个工具，仅 main 有**：`get_time`、`read_obs`、`search_memory`、`read_memory`、`write_memory`、`read_calendar`（无 from/to，仅未来 24h≤5）、`get_location`（仅 lat/lon/acc/age）、`set_reminder`⚠、`notify`、`open_url`⚠、`make_card`。定义全部走 tools；未知/空 title/text 报错；`read_obs` 无 offset、只 tail500；`write_memory` 直写、不经提炼；`notify`=pushSay；`make_card`=直接 cards+通知。
- **[A] 审批/卡片/通知是 v7 已核**：`set_reminder`/`open_url` → approvals pending + “待审批”通知；批准 `set_reminder`→写 reminders(pending)；批准 `open_url`→`ACTION_VIEW`（**无 scheme 白名单**）；拒绝只改状态；**不回调模型、不记 activity**。`make_card` 直接写入 cards 并推“卡片”通知；第 6 标签“卡片”可看。卡片 actions 变成真按钮，点击只追加一条 user 消息“（点了卡片按钮：xxx）”并标 done，**不进 chat.jsonl、不立即调模型**。v7 通知 id 1001 单槽，SAY/卡片/审批会互相覆盖。
- **[D] R38 修复归属已更正**：R38（卡片/审批通知、open_url 执行、卡片 actions、app_switch、第 6 标签）属 v6.5，已在 v7.0 代码；增量审计“v7 无此通知修复”与源码相反。R38 仍没解决的：点击/划掉回执、审批结果回写模型、审批/卡片审计、多槽通知、通知重试/outbox。
- **[B] H5(2) 自述的后续工具/行动**：V8.1 `runFree`（只列名字，未给工具/权限）；V8.2 `SMS_PKGS/isSms/smsBody/maskSms`；V9 “工具全量 + 主窗口挂工具 + APK 挂 OCR/生成文件”仍属“其他⬜”。V7-12 的计划是“SAY 带依据（信号/LIVE 行/memory id）”，但 R46 自述只落“SAY 带 WHY”，v7 审计也只到 **WHY+sources，evidence 未做**；V7-13 决策快照（call.jsonl 加 sources/why/mem_hits）未做。**别把 H5 的“SAY 带证据”当已实现。**
- **[A] 无效/未核项**：工具无 retry/backoff；`search_memory` 仅搜 memory（不搜 obs）；`read_calendar` 无范围参数；`get_location` 无“家/公司”地理圈；`notify`/`make_card` 无审批；`open_url` 可打开任意 scheme；审批/卡片无回执、无审计；`read_obs` all/today 只 tail500；V7-16 前端可视化整块未做（观测页仍纯文本行，只做了 1.5s 指纹刷新）；`activity` 读取后来补上（见 v7 审计 D-14）。

## 6. 调度 / 运行 / 版本状态

- **[A] v7 单线程 EX FIFO**：`submitEvents / sendChat / doRefresh / runNight / runSuggest / tickDue` 全排队；`callWithTools` 最坏 5×HTTP×105s ≈ **8.75 分钟**；无优先级/抢占/重试。**EX 单线程 ≠ State 单写**：UI 主线程、Service HandlerThread、Alarm 主线程、EX 都会改同一 State JSONObject；`State.get/save` 的 synchronized 只包加载/toString；`save()` 用 `apply()`；`Db` 只在 append 加锁、id `count()+1` 在锁外；V7-20 并发写保护仍是 P3 未做（H5(2) 也仍列为待修）。
- **[A] 生命周期**：`MediaListenerService` 是 NotificationListener + `dataSync` FGS（通知 1002），poller/tickDue/hb/scan 全在它的 HandlerThread；Service 死→自动全停，按钮（走 MainActivity→Agent）仍能出数。`onResume` 只在 `!alive` 时 `requestRebind`；H5(2) R50 引 AOSP 链称（H5 自述，未独立核 AOSP）：服务绑定丢了但未 snooze 时 `previous==enabled` → **直接 return，是空操作**；H5 记录实测恢复=通知监听开关关→开/覆盖安装/重启。H5(2) 已承认，待改按钮为打开通知监听设置页。**“通知监听 ✔（授权）≠ 服务在跑（绑定）”**。
- **[A] 可解释的假读数**：`alive/lastSeen` 是 static、不持久；`lastServiceAliveAt` 只在 onCreate/成功 poll 写；`lastHeartbeatAt` 是尝试时间且手动心跳不写；`lastMediaOkAt` 只证明 query 未抛；`lastMediaErr` 成功后不清；状态栏 audioMode 警示条件与 Gate 相反（音乐在播也提示会被拦）；通知监听/使用时长“✔”只是权限探针。H5(2) 已把这些列为已知问题，但 R50 未修清单仍含。
- **[B/D] 版本状态**：
  - v7.0：唯一可核 APK（488,032 B / vc14 / 18 Java / 6,373 行）；v7 审计基于它。
  - V8.0：自述“APK 496,224 B / vc15 / 18 类（17 交接页）/ 35 项断言 PASS”；无 APK/源码。
  - V8.1：自述“APK 0444 / vc16 自由空间”；只有一行清单、无功能细节；是否真跑未知。
  - V8.2：自述“APK 0454 / vc17 短信正文遮盖”；仅一行清单。
  - V9.0：页眉自述 vc18/9.0/0540 已落，但清单 ⬜、页脚“未落”、待定备份，且无 APK/源码；**状态不可判定，按未独立验证处理**。
  - 类数/轮次也矛盾：头部 KPI“9 Java 类 / 49 轮 / 18 APK v9.0”；交接“17 个 Java 类”；V8.0“18 个 Java 类”；多处“50 轮”。不要用类数/轮次当事实。旧 `versions/APK` 页仍停在 v1–v5，旧“未决”仍列默认 PASS/黑名单未做，均为历史残留。
  - V8 页同一页前文“这一轮没改任何 APK（v7.0 仍最新）”、后文“V8.0 已落码”；只能说明是追加叙事，无法当代码交付证明。

## 7. 反馈 / 学习

- **[A] v7 只有手工反馈**：仅“记忆”页三个按钮（点了/划掉/没回）写 `State.reactions`；无 `onNotificationRemoved`、无通知点击/划掉回执、无自动已读；`say.jsonl.reaction` 恒空；通知 id 1001 单槽会覆盖；ASK 也占 say；7 天窗口、说 tail200 的 `freqLevel` 公式：n<3→1；rate=click/n；若 rate≥0.2 或 dismiss<1，则 rate>0.5→2 否则 1；否则 0；**只写进 `[最近]` 文案，Gate 不读，`gate.freqLevel` 是死默认 1**。反馈没有进 Gate/排序/时机。
- **[A] 共享板（更正）**：v7 的 `[最近]` 已含提醒/待审批/卡片/目标/建议各 3 条 + 关注点 + 最近判定 + 节奏统计；chat 也带 `[最近]`。这是**可见性**，不是反馈闭环；H5(2) R34 记录的是 v6.1 的历史改动，增量审计把它误当成 v7 之后才补；实际 v7 已核。V9 新增的 `value` 影响排序、Generative Agents 式 recency/importance/relevance 三信号打分，只是设计；v8 的 `search_memory` 仍只有子串+bigram+向量（据 H5 自述）。
- **[A] WHY**：v7 把 `WHY/理由` 抽进 `obs.why`，`[最近]` 显示最近判定 3 条；这是**模型自述的一行理由**，不是证据链（V7-12 仅 WHY+sources，无 evidence；V7-13 决策快照未做）。H5(2) V8-03 自述“六档全要 WHY、紧跟第一行”，只是提示词要求；V8 “WHY 必须写”≠验证了因果。
- **[C] `runFree` 的意义**：V8-09 设计是让二总每天有一段自己的时间，用 `web_search/fetch_url` 出去看、`write_memory/self` 带回来，独立 memory/self 分支、不混用户 LIVE，每天 N 轮/30 分钟限额，定位为“RSI 的第一步”（H5(2) L2823-2843）。V8.1 自述落地只证明快照里有 `INSTR_FREE/submitFree/tryFree/runFree/free.jsonl` 等名字，连是否跑过都没验。**它是探索/RSI 预留设计，不是已运行的反馈/学习闭环。**

## 8. 验证 / 可解释性

- **[A] 单轮可复现**：v7 的请求装配是确定的（FROZEN 482,317 cp + TAIL 2,948 + LIVE≤4,000 + INSTR；消息 `system→history30→latest_reminder→当前user`；`[最近]` 在最后 user 尾），有 19 条请求抓包、字符数、阻塞/穿透、工具循环、清空后旧聊天等证据；能从 State+JSONL 重建单轮 prompt 文本。**这是“单轮装配可复现”，不是“决策可回放/可审计”**：不存 per-turn 工作集 ID/输入哈希/命中证据/决策快照（V7-13 未落）。
- **[A] 测试**：v7 无自动化测试；沙箱是 mock-llm，usage/cost 为伪造粗估；19 条请求无真实 track_change/真实 DeepSeek/真实传感器/长稳；H5 自身说 v7 “未在真机跑”。v7 审计 C 级静态推断、D 级未知仍保留。
- **[B] H5(2) 自述**：V7 “26 项源码断言全 PASS”；V8 “_test_v8.py 35 项 PASS 35/FAIL 0”；apksigner v2/v3、prompt 逐字节、dex 字符串在——**没有测试文件、日志、截图或独立复跑可核**；无 v8/v9 APK/源码。V8.1/V8.2“已装过机”也无交付证据；“真机三验”仍列未做。**26/35 只能记为 H5 自述，不能作为“已验证”。**
- **[A/B] 无独立 verifier**：没有独立检查员/第二模型复核；没有 evidence 字段进 say；没有可展开“依据”；没有决策日志的 sources/why/mem_hits；没有用户可见“为什么记”。H5(2) 自己也把 Explainable Rationale/Confidence/Tracing≠Explaining 列为对标缺口（V7-12/13 计划未落或只做 WHY）。**“WHY 可解释”目前只是模型说了一句理由。**

## 9. 安全 / 治理

- **[A] v7 黑名单只有 6 包**：微信 `com.tencent.mm`、支付宝 `com.eg.android.AlipayGphone`、建行 `com.chinamworld.main`、工行 `com.icbc`、农行 `com.android.bankabc`、银联 `com.unionpay`；**缺交行 `com.bankcomm.Bankcomm`、招行 `com.cmbchina.ccd.pluto.cmbActivity`**。动态实锤：交行 dummy 通知已进模型请求 `req-019`；微信被拦。黑名单只覆盖通知/使用时长（且 usage 的 top_app/recent_apps/last_app 过滤不全），**媒体 pollOnce 不过滤**；`onNotificationPosted` 的 mediaSession/transport 分支在通知黑名单之前；通知只取 title 60 字、不取正文；短信 App（category=msg 在白名单）会被收（R47）。
- **[D] H5(2) 8 包与 6 包并存**：信息采集页写 8 包（在 v7 6 包基础上补交行、招行）；交接页 L3187 仍写“微信/支付宝/工行/建行/农行/银联”6 包。即使按 8 包自述，也无 v8+ 源码；V8.2 `SMS_PKGS/isSms/smsBody/maskSms` 只在清单一行，且 V9“其他”仍把“短信 body 有没有”列为未验。**v7 的隐私伤害事实仍有效；8 包+短信遮盖只能算 H5 自述，不能说隐私已修。**
- **[A] 其它隐私面**：`usesCleartextTraffic=true`；apiKey 明文、非密码框；可配任意 base URL；全部观测/提示词发往该 base；本地无加密库；media metadata extras 前 10 键/值≤60 原样进 prompt；album/title 无长度上限；无数据最小化/源头丢弃。
- **[C] prompt injection 边界**：V8 设计说“LIVE 只由二总写、不抄用户原文，否则是注入入口”；实际 v7 LIVE 可由 UI 手改、extract 从 messages/obs 写；H5 V9 的 `who/intent/subject_principal` 是设计；通知 title、媒体标题、短信/日历内容作为不可信输入进 prompt，无内容隔离/来源校验；`open_url` 无 scheme 白名单；工具白名单只是定义，没有沙箱/预算/权限隔离。**未见注入防护已实现的证据。**
- **[A/C] 用户控制/治理缺失**：无用户删除/编辑/遗忘；无 quiet hours、snooze、按类别授权、digest、频率上下限（V7-18 未做）；无“为什么记”（V7-19 未做）；默认全开、无逐类同意；清空/审批/LIVE 保存无二次确认；通知单槽可覆盖；无审批/卡片审计；无 owner/租户/工作域；无 verifier。V9 的“0 删除/只降级/可回滚”仍是设计，不是治理实现。

## 10. 证据分层总表（写作/引用时必须先过这一层）

| 层级 | 内容 | 依据/边界 |
|---|---|---|
| **A｜已核 v7** | 4 LLM 角色 + Search 程序（非 5 Agent）；10 source；11 工具（含 make_card）；v7 已有自动心跳/扫描/晨昏；v7 **已有**共享板 + chat `[最近]`；R38 卡片/审批通知/open_url/actions 已在 v7；Gate 4+、fail-open、chat 绕 Gate、单 EX FIFO、State 多写者；parseTag 5 文本 tag（ACT=工具）；memory 10 字段/LIVE 4000/3 数组/无生命周期；手工反馈、freqLevel 不进 Gate；单轮 prompt 可重建；黑名单 6 包、req-019 交行穿透；无自动化测试、mock 19 条、无真机。 | v7 JADX 源码（18 文件/6,373 行）+ 沙箱 19 请求 + v7 审计；见 `Agent.java:323-326,1009-1078`、`Tools.java:340-399`、`MainActivity.java:870-895,939-948`。 |
| **B｜H5(2) 自述** | V8.0 9 条事件驱动/Realtime、setExactAndAllowWhileIdle、亮屏 60s/灭屏 15min、scanTickAsync、usageAcc、dailyTidy、freshBlock、next_alarm/activeNotifs；V7 26 项断言、V8 35 项断言；V8.1 runFree/free.jsonl；V8.2 SMS mask；8 包黑名单；V8.1/V8.2“已装过机”；V9 页眉“已落 A–J”。 | H5(2) 文本 L2386-2398、L2879-2924、L3428-3453、L2473-2474；无对应 APK/源码/测试文件/日志。 |
| **C｜设计/待核** | V9 LIVE 50,000 四层（anchor/index/prefs/self）、id 直连、memory 新字段、检索先滤 active、工具全量、前端分页、深睡整理/回滚、Backup；V8-09 自由时间（web_search/fetch_url+独立 self/RSI）；“retry/backoff、每步摘要”；1.2s 合并（PC 设计/旧口径）；默认 PASS 靠提示词；H5 的 “15 source” 中新增 source 的实际落点。 | H5(2) 设计页/清单；多数明确写 ⬜/预留/待定。 |
| **D｜矛盾/待核** | V9 页眉已落 vs 清单 A–G ⬜/页脚未落/备份待定；9 vs 17 vs 18 Java 类；49 vs 50 轮；15 vs 11 vs 10 source；8 包 vs 6 包；1.2s 合并 vs APK 无合并；V8 页“未动 APK”vs“V8.0 已落”；增量审计/对比建议关于“v7 无共享板/chat 无 [最近]/R38 未修”的反向错误；无 v8/v9 APK/源码；真实模型/真机/长稳未验。 | 以 v7 源码与 H5(2) 原文对照；未看到 v8/v9 可执行文件（磁盘只有 v7.0 APK）。 |

## 11. 最后三张表

**二总 Agent 架构最强 3 点**
1. **真端到端闭环且有一条实际跑过的链**：事件/输入→Gate→main→六档/工具→通知/审批/提醒→反馈/记忆；19 条沙箱请求证明不是 PPT，单主控、路径短、易讲清。
2. **每轮确定性工作集 + 单轮可重建**：FROZEN/TAIL/LIVE + `[最近]`（共享板）+ `[观测]` + history 固定装配；v7 已让 chat 与 event 都带共享板，后台产出不只留在各自上下文；请求可逐字对照。
3. **克制的输出设计**：六档 + WHY + DEFER/WATCH + 默认沉默（提示词）+ 2 个真审批 + 有界工具循环（maxSteps 4）；在端侧单用户场景下简单、低运维，方向正确。

**最大 3 缺口**
1. **判断/行为主要写在 48.2 万字提示词里，没有记录层与治理底座**：v7 记忆 10 字段无证据/过期/删除；LIVE 纯字符串 4000；无 CAS/单写者/owner/审计；H5 V9 的生命周期/作废/回滚都还是设计，且 V9 是否已落自相矛盾。
2. **可靠性/反馈/验证未闭环**：State 四写者无锁、tickDue 先 fired 再 Gate 永久丢、被拦不补判、通知单槽、反馈只手工且不进 Gate；没有独立 verifier、没有证据/决策快照；26/35 断言是自述，无测试文件/真机/真模型。
3. **隐私与用户控制的根子仍在**：黑名单式而非源头丢弃；v7 交行已穿透、usage/media 过滤不全、明文/cleartext；H5 8 包+SMS 遮盖未核且交接页仍写 6 包；无删除/quiet/snooze/按类授权/digest，无注入与审批审计。

**最值得别人学 3 点**
1. **先做一条真闭环，不先堆模块**：一个主控 + 明确的 Gate/动作/反馈工位，把事件→判断→送达→反馈→记忆跑通。
2. **固定槽位的工作集每轮必带**：身份/当前/最近/待办/共享板 + 预算与截断优先级；chat 与 event 用同一工作集，且保留单轮可重建。
3. **把“沉默/延后/观察/行动”当一等公民**：清晰输出档位 + 显式 WHY + 有界工具循环 + 真审批 + 审批/卡片可见；同时用真实请求抓包而不是口头“已实现”来验收。

---
> 复审结论：**二总的架构价值在“端侧感官 + 最小真闭环 + 共享工作集 + 可复现装配”；它的短板是提示词即程序、记录/证据/删除/审计缺失、调度与反馈未闭环、隐私与验证靠自述。H5(2) 可以借设计（四层 LIVE、memory 生命周期、event 触发、自由时间），但不能借“已落”口吻；V9 在拿到 APK/源码前只能当设计稿。**
