# 二总 APK v7.0 · 全量底层架构与机制审计报告

> **v3 · 最终版**（H5 × APK 源码 × 沙箱证据 × 多智能体交叉复审）
> 2026-12-18 · 生成于 DSH
>
> 本报告**替代**前两份草稿（`二总APK-v7_产品与架构深度理解.md`、`二总APK-v7_架构补遗与勘误.md`）。前两份已确认存在若干数字/顺序/结论错误（见 §9），以本报告与分报告为准。

---

## 0. 结论先行

### 0.1 这次"全量"的覆盖结果

- **H5**：原文 2,067 行（HTML）/ 非空 1,512 行；**183 个标题**逐条进入 E 的 ledger（实装 28 · 部分 68 · 未实现 6 · 仅设计 1 · 旧口径 25 · 未验证 5 · 背景 50 = 183）。
- **APK 源码**：18 个 Java 文件 / 6,373 行全部读完；dex **82 个 class**（37 非合成 + 45 合成 lambda）；JADX 可读方法声明 215 个 + 接口 1 + 合成 43；A–G 分报告逐项给行号。
- **机械枚举**：11 个工具 + unknown；10 个观测 source（`track_change, notification, calendar, location, activity, usage, barometer, screen, app_switch, heartbeat`）；7 本 JSONL（obs/memory/say/call/tool/activity/chat）；**21 个顶层 State 键**（11 默认 + 10 运行时）；15 个 `R.id`；9 个权限；3 个组件；唯一 SharedPreferences `companion`（`state_v6` + `play_stats` 两个 key）；通知 channel `proactive`、id 1001（单槽覆盖）/ 前台 1002。
- **V7 总表**：V7-01～V7-20 逐条核（§8）。
- **没有已知的"无主机制"**：A–G 七份分报告（共 10 万字级）+ 二轮 X/Y 覆盖复核（§11）后，未发现未被任何报告覆盖的类/工具/source/JSONL/State 键/UI 入口/H5 标题。**"全量"是"覆盖可证 + 未验证项显式列明"，不是声称不存在任何未知（§10）。**

### 0.2 最关键的 10 个更正（前两稿/ H5 有错，必须按这里改）

1. **心跳/扫描并不是 30 分钟 / 5 分钟**：`MediaListenerService.java:102,113` 是 `Math.max(60L, heartbeatMin/scanMin) * 60000` —— **首次** 30s/45s，之后默认实际都是 **60 分钟**（配置 <60 一律 60）。H5 的"48 次/天"、界面显示的"30 分钟/5 分钟"、前两报告的"默认 30min/5min"全部不成立。
2. **消息顺序**：`system → history(30) → latest_reminder → 当前 user`（`[最近]`/`[观测]` 拼在最后 user 里）。不是 `system → latest_reminder → history`；首轮无历史时 reminder 才碰巧排第二。（抓包 req-013/014/018 等实证）
3. **`parseTag` 不是"六档解析器"**：只解析 `PASS` + `SAY/DEFER/ASK/WATCH`（四档需紧跟 `:`/`：`），**没有 `ACT` 分支**；空白/`""` → **PASS**；非空未知文本 → SAY；`PASS` 后总长 ≥20 → SAY；`WHY`/`理由:` 先被抽走；HTTP/网络失败 → obs `err`，不 SAY。`DEFER` 只认第一个 `HH:MM`，过了就 +1 天，无时间则 `due=0` 永不触发；`DEFER` 的 reminder 文本用的是 **WHY 行**。
4. **自动 L3 反馈没落；"聊天页该推还得推" 是解释争议，不能坐实为"未落"**：无 `onNotificationRemoved`、无点击回执；所有通知共用 id 1001 → 后一条覆盖前一条；`say.jsonl.reaction` 恒空；只有"记忆"页手工「点了/划掉/没回」写 `State.reactions`。`runChat` 确实**不 parseTag、不 pushSay、不 Notify、不写 say.jsonl**（若"该推"指聊天回复也走 SAY，则未做）；但 R46 该句更可能指"用户在聊天页时事件仍照推"——代码没有按 tab/聊天压制事件的逻辑，所以按此读法反而是成立的。详见 X 的 X-17。
5. **`合并 1.2s` 不存在**：只有两处 toast 文案与 `postDelayed` 刷新 UI；`Agent.submitEvents` 立刻 `EX.execute(runEvents)`；没有窗口、没有优先级/对话压住、没有 `postTime` 去重。H5 把它写进"已跑通/保护清单"是旧口径。
6. **`[最近]` 是窄窗口 + 窄检索**：2h 统计看 obs tail 300；"最近判定"取 tail 300 里最后 3 条记录（空 action 跳过，err 算 triggered）；共享板各取**最后 3 条**（pending 还要在最后 3 条里筛）；"检索命中（memory）"**只对 `track_change` 的歌名做 `substr`，最多 3 条**（仅静态，沙箱 19 条请求无 track_change，无运行时实证）；整串按 `recentChars=2400` **字符**硬切，可能切掉 `[/最近]`/后半段。
7. **`清空全部状态` 不清 `chat.jsonl`**，还保留 `cfg / agentRuns / lastScan / last_hpa / morningDay / nightDay / lastHeartbeatAt / lastServiceAliveAt / lastMediaOkAt / lastMediaErr / lastMediaErrAt / play_stats`；只清 10 个顶层 State 键 + 6 本 JSONL，无确认。后果：旧聊天仍在；当天晨报/夜跑不重跑；旧 lastScan 让清空后首扫未必发"初始"事件。
8. **LIVE 不是"可回滚的认知层"**：纯字符串数组、无 id/版本/审计；`applyRefresh` 只追加+全等去重+超 4000 从 index→prefs→self 删首条；**LIVE 页保存超限是先改内存再检查、失败只 toast 不回滚不 save**（后续任意 save 会落盘）；「清空 LIVE」无确认；**主二总自己的 11 工具里没有写 LIVE 的**（只有 extract 或手改）；UI 手改打破"只由二总写"。
9. **V7 不是"P0 全做、P1 几条"那么简单**：按运行时严格验收：**完整落地 7 项（06/07/08/09/10/14/15）、部分 6 项（01/02/03/04/05/12）、未落 7 项（11/13/16/17/18/19/20）**；若只按总表字面"有代码即算实装"（X 口径），则是已落 10 / 部分 3 / 未落 7（V7-01/04/05 字面需求存在，但语义 caveat 很多）。V7-02 缺 `running` 防重入、无 BOOT、只在 Activity.onCreate 挂；V7-03 只补了外层 catch，3 个 poll 静默 return 仍在；V7-04 的 lastServiceAliveAt 不是存活/死亡时点、不跨进程；V7-05 写的是"尝试时间"且手动心跳不写；V7-11 被拦队列、V7-13 决策快照、V7-16 前端可视化（整块）、V7-17 missed-fire、V7-18 通知可控、V7-19 memory 可删改、V7-20 并发保护都未做；V7-14/15/10 已做，V7-12 只落 WHY+sources（无 evidence）。R46 的"v7-16 卡片通知"与总表 V7-16"前端可视化"撞号。
10. **隐私缺口有动态实锤**：黑名单只有 6 个包（缺交行、招行）；**交行 `com.bankcomm.Bankcomm` 的 dummy 通知已实际进入模型请求 `req-019`**（seq19，10:14:28）；微信包 `com.tencent.mm` 被拦（无请求）；usage 的 `top_app/recent_apps/last_app` 与媒体 `pollOnce` 均不按黑名单过滤；`onNotificationPosted` 的 mediaSession/transport 分支先于黑名单 poll；所有字段/密钥明文、cleartext 允许。

---

## 1. 方法、覆盖与可信度

### 1.1 多智能体复审结构

| 轮次 | 角色 | 产出 |
|---|---|---|
| 第一轮 A | 运行时、生命周期、定时/并发、权限/组件 | `复审/分报告/A_运行时与生命周期.md`（62KB） |
| 第一轮 B | State 全键、JSONL、Search、memory、LIVE、`[最近]`、freqLevel | `B_数据状态与记忆.md`（78KB） |
| 第一轮 C | 提示词装配、4 角色、API、tool loop、11 工具、审批/提醒 | `C_提示词_智能体_工具链.md`（102KB） |
| 第一轮 D | 10 source 采集、媒体、通知、lastScan、Gate、黑名单、反馈 | `D_信号采集_媒体_门控与反馈.md`（96KB） |
| 第一轮 E | H5 全 183 标题设计 vs 实装 ledger、V7、保护清单 | `E_H5全章节对照.md`（124KB） |
| 第一轮 F | 全类/全方法/全 UI/全常量机械枚举与覆盖缺口 | `F_全类全入口清单.md`（126KB）+ `复审/scripts/` |
| 第一轮 G | 旧两份报告逐条复核、勘误、沙箱证据核账 | `G_报告复核与勘误.md`（102KB） |
| 第二轮 X | 核心事实/矛盾/数字独立复证（"法庭"） | `X_交叉复核_核心事实.md`（见 §11） |
| 第二轮 Y | H5 183 标题 × 18 类 × 11 工具 × 10 source × State/UI 覆盖审计 | `Y_完整性交叉复核.md`（见 §11） |
| root | 独立读取关键源码/抓包，汇总、裁决、成稿 | 本报告；`复审/root_notes.md`、`复审/README_复审手册.md`、`复审/H5_全量文字版.md` 等 |

> 第一轮 7 个 agent 都独立读了原始源码/H5/沙箱文件（不是互相转述）；都报告了"新增遗漏"和"与旧报告出入"两节。二轮 X/Y 由独立 agent 试图推翻而非附和（X/Y 曾因配额失败一次，重试后完成，结果并入 §11）。

### 1.2 覆盖证明（机械对账）

| 对象 | 数量 | 谁核 |
|---|---:|---|
| H5 原文 | 2,067 物理行 / 1,512 非空行；**91,156 码点**（91,190 UTF-16）；183 个 h1–h4 标题（h1 4 + h2 108 + h3 66 + h4 5） | E 读完全文并 183/183 入 ledger；Y 复核（0 漏/0 重/0 行号错） |
| Java 文件 | 18/18（6,373 行）全文 | A/B/C/D/F 各自全读相关文件；F 全读全部 18 |
| dex 类 | 82（37 非合成 + 45 合成） | F 机械统计；A 用 dexdump 交叉定时器/`sig`/`scanTick` |
| 方法 | 215 声明 + `Agent.Cb.done` + 43 合成 | F 全表（27 KB 原始输出） |
| 工具 | 11 + unknown 分支 | C 逐个读 `Tools.java`；F 机械枚举 |
| 观测 source | 10 | D 读 `Observation`/`MediaListenerService`/`Signals`；F 机械统计 |
| JSONL | 7：obs/memory/say/call/tool/activity/chat | B 字段/窗口全表；F 机械枚举 |
| State 顶层键 | 21（默认 11 + 运行时 10） | B 全键表；F 机械枚举 |
| UI 入口 | 6 tab + 7 观测按钮 + 卡片/审批/反馈/LIVE/设置/更多/清空等；15 个 `R.id`；43 个合成 lambda | F 全表（814 行） |
| 通知 | channel `proactive`（「主动推送」, importance 4）；id 1001（单槽） / 前台 1002；FGS 类型 dataSync | A/F/D |
| 权限/组件 | 9 权限；1 Activity + 1 Service + 1 Receiver | A/F |
| 沙箱证据 | 19 个请求（req-001…019）+ resp + index.jsonl；截图 6 张；mock-llm.mjs/state.py/ui.py；companion.xml 快照 | G 逐条核账；root 复核关键数字；D 用到 req-019 |
| H5 主张核对 | 183 标题 ledger + V7-01..20 + 保护清单 17 条 + 已知问题 8/7/5/10 | E 全表；G 对既有报告；A–D 分域 |

### 1.3 证据等级

- **A 级（源码 + 抓包/运行时文本双证）**：消息顺序、system 字符数、工具 loop、`[最近]` 实际段、通知/卡片/审批/提醒/SAY、清空后旧聊天、`req-019` 交行穿透、微信被拦。
- **B 级（源码/字节码单证，确定）**：定时器钳位、`sig()` 构成、`parseTag`、`parseDue`、静默 return、State 键、`freqLevel` 公式、`PlayStats` 位置等。
- **C 级（静态推断，未运行）**：LIVE 超限内存未回滚后果、`tickDue` 被拦提醒永久丢、`lastScan` 持久化导致重启首扫空、并发丢写、`search` 检索命中（无 track_change 抓包）等。
- **D 级（未知）**：真机 EMUI、Android 13/14/15 限制、真实 DeepSeek 行为与成本、真实媒体/传感器/无障碍边界、长稳功耗。

---

## 2. 修正后的架构总图（Canonical）

```
Android 运行时（单进程 com.sanku.companion）
┌──────────────────────────────────────────────────────────────────┐
│ MainActivity（UI，6 tab，1.5s tickRefresh）                       │
│   onCreate: requestPermissions + scheduleAlarm (15min, 仅此处)     │
│   onResume: if(!alive) requestRebind; render; tick 1.5s           │
│   sig = stamp(obs)*31 + stamp(memory)*17 + msg*7 + cards*5        │
│         + approvals*3 + reminders + alive                         │
│   （不含 watch/goals/suggestions/live/chat/say/call/tool/activity）│
│                                                                    │
│ MediaListenerService (NotificationListener + FGS dataSync 1002)   │
│   HandlerThread timers:                                            │
│     poller 1.5s | tickDue 20s                                     │
│     hbTimer 首30s → 之后 max(60, heartbeatMin)*60s（默认60min）    │
│     scanTimer 首45s → 之后 max(60, scanMin)*60s（默认60min）        │
│     USER_PRESENT 广播 → screen 事件                               │
│   checkDaily 在 scanTick 末尾：>=7点晨报 / >=23点夜跑              │
│   onNotificationPosted / pollOnce / scanTick                       │
│                                                                    │
│ ScanAlarmReceiver（AlarmManager 15min，仅 MainActivity 创建时挂）  │
│   → scanTick（在系统主线程同步执行；无 running 防重入）             │
│                                                                    │
│ Agent.EX = Executors.newSingleThreadExecutor()                     │
│   顺序执行 submitEvents / sendChat / doRefresh / runNight /        │
│   runSuggest / tickDue；单次 callWithTools 最坏 5×HTTP×105s        │
└──────────────┬───────────────────────────────────────────────────┘
               │
  ┌────────────▼──────────────────────────────────────────────────┐
  │ State：companion/state_v6（单份大 JSON，进程静态单例 S）        │
  │  cfg/live/messages/cards/reminders/watch/approvals/goals/       │
  │  suggestions/gate/agentRuns + 运行时 reactions/lastScan/last_hpa│
  │  /morningDay/nightDay/lastServiceAliveAt/lastHeartbeatAt/…     │
  │ companion/play_stats（独立 key；{date,counts{pkg|title|artist}}）│
  │                                                               │
  │ files/*.jsonl（append-only，Db.append 同步锁；tail/count 全读） │
  │   obs / memory / say / call / tool / activity / chat（7 本）    │
  └────────────┬──────────────────────────────────────────────────┘
               │
 信号源（10 source）→ Observation JSON → 事件批次
   track_change | notification | calendar | location | activity
   usage | barometer | screen | app_switch | heartbeat
   注：H5 的"11 类"= 这 10 + 电量；电量/充电/网络/audioMode/volume/
   outputs/screen_on/locked 由 Signals.ambient 附在 media/notification/
   heartbeat/解锁 screen 上；scanTick 的扫描事件没有 ambient。
               │
          Agent.runEvents
               │ keyOf = source:key 用 | 连接
               ▼
          Gate.check（fail-open）
   通话模式(2/3) 且 !isMusicActive → 拦；isMusicActive → audioFalsePositive++
   bypassCall 一次性跳过通话检查；日切重置 callsToday/blockedToday；
   dailyCap(200) 达限 → 拦；冷却 60s（相对 lastCallAt）→ 拦；
   lastKey == 同 key 且 now-lastCallAt<300000 → 拦；
   其余错误 Throwable → 放行。
   Gate.mark 在 API 调用前：lastCallAt=now; callsToday++; lastKey=key
               │
   通过 → 主二总 main（带 11 tools；chat 也走 main，但不经过 Gate）
               │
   请求装配（正确顺序）：
     system = FROZEN 482,317 cp + TAIL 2,948 cp + LIVE(≤4000) + INSTR(role)
     messages = [system, ...history(30), latest_reminder, 当前 user]
        - chat: 当前 user = 原输入 + "\n\n" + buildRecent(空) +
                "（这是此刻的状态快照，不是用户说的话。）"
        - event: 当前 user = [观测] + buildRecent(events) +
                "（此刻没有用户输入。按规则处理上面的观测。）"
     tools = 11 个（仅 main）；extract/night/suggest 无 tools。
               │
   返回处理：
     runChat：不 parseTag / 不 say_log / 不 Notify；只把 content 写
              messages/chat/memory/activity；失败仅 call.err（无错误气泡）。
     runEvents：parseTag → PASS / SAY / ASK / WATCH / DEFER（ACT 不是
               parser 分支；直接 tool_calls 才是 ACT）→ handleTag →
               rememberEvent → activity → obsSinceRefresh++ → 8 条或
               prompt 增量≥30,000 → doRefresh；失败只写 obs err。
               │
      ┌────────┴─────────────────────────────────────────────┐
      ▼                                                      ▼
   SAY/ASK：say.jsonl + messages + chat.jsonl + 通知 1001    WATCH: State.watch
   DEFER：State.reminders{pending,due=parseDue(at),text=why}  tool calls:
   PASS：只写 obs                                            11 工具（本地副作用）
      │                                                      │
      └──────────────────────┬───────────────────────────────┘
                             ▼
  共享板（State）→ buildRecent 每轮现拼（不是持久快照）：
   统计/被拦/档位/上次开口/LIVE 条数/memory 条数+最近3/关注点/
   最近判定最后3/提醒 pending最后3/待审批最后3/卡片最后3/目标最后3/
   建议最后3/（仅 track_change 时）检索命中前3 → recentChars 2400 硬切
                             │
  后台角色（与 main 共用 FROZEN+TAIL+LIVE，后拼 INSTR，走 EX）：
   extract/refresh：8 条观测 / prompt 增量 30k / 手工「立即提炼」
       材料=旧 messages（>keepMsgs=20，截600）+ obs tail30(去 err)
       → {index,prefs,self,memories} → applyRefresh → LIVE 追加、
         memory 新增、messages 裁到 20、basePrompt=0；失败重试 1 次
   night：≥23 点首次 scanTick → goals+memory20+say10 → {goals,suggestions,watch}
   suggest(morning/suggest)：≥7 点晨报 / 按钮 → mode+now+goals+memory15+
       suggestions → {cards} → mergeAgentJson → cards + 通知
   tickDue：20s 扫 reminders；到期先标 fired → heartbeat("到点了：…")
       → 走 Gate/API；被拦/失败永久丢
   approval：set_reminder/open_url → approvals pending + 通知；
       批准 → reminder(pending) 或 ACTION_VIEW；拒绝只改状态；
       不回调模型、不记 activity。
   feedback：只有「记忆」页手工 点了/划掉/没回 → State.reactions；
       freqLevel 公式算档位，只写进 `[最近]`，Gate 不读。
```

---

## 3. 机制全表（按域，含证据与状态）

> 状态：✅=已实现；🟡=部分/有 caveat；❌=未实现或只剩提示词；🧾=仅文档旧口径。每条都能在对应分报告找到更多行号与原文。此行号以 JADX 文件为准；`Agent.buildRecent`/`scanTick` 等 JADX 有重排的，B/D 已用 smali/dexdump 校正。

### 3.1 运行时 / 生命周期（A）

| ID | 机制 | 实装/证据 | 状态 / 关键结论 |
|---|---|---|---|
| R-01 | 包、版本、SDK、组件、权限 | `apktool.yml`/Manifest：包 `com.sanku.companion`；v7.0 code14；min26/target34/compile36；9 权限；1 Activity+1 Service+1 Receiver；allowBackup=false；cleartext=true；label 二总；标题布局仍是「二总 · v6 全量版」 | ✅（标题例外） |
| R-02 | 前台服务与绑定 | `MediaListenerService` 为 NotificationListenerService + FGS dataSync，`startForeground(1002)`，channel proactive；`onCreate` 写 `lastServiceAliveAt`；`onListenerConnected` 设 alive；`onListenerDisconnected` 请求 rebind；`onDestroy` 清理回调 | 🟡 `startForeground` 失败被吞、alive 先 true；`onListenerDisconnected` 不清 alive；onResume `if(!alive)` 可能不触发 |
| R-03 | 定时器 | poller 1.5s；tickDue 20s；hb 首 30s 后 `max(60, heartbeatMin)*60000`；scan 首 45s 后 `max(60, scanMin)*60000`；USER_PRESENT | ✅ 首跳 30/45s；**默认实际 60/60 分钟**，不是 30/5 |
| R-04 | 兜底 Alarm | `MainActivity.onCreate` → `setInexactRepeating(0, now+900000, 900000, PendingIntent→ScanAlarmReceiver)`；Receiver 直接 `scanTick`；无 `RECEIVE_BOOT_COMPLETED`、无 `WAKE_LOCK` | 🟡 只在打开 App 时挂/被重置到 now+15m；重启/强停丢失；只兜 scan；主线程同步跑 `scanTick`（含 800+400ms sleep） |
| R-05 | 自动日计划 | `checkDaily` 在 scanTick 尾：hour≥7 且 `morningDay` 未记 → 写日期→晨报；hour≥23 且 `nightDay` 未记 → 写日期→夜跑；手动「扫描信号」按钮**不**调用 checkDaily | 🟡 不是整点；依赖 60min scan 或 15min Alarm（若已挂）；失败不重试；可能同时补晨报+夜跑；先写日期后调用 |
| R-06 | Agent 执行队列 | `Executors.newSingleThreadExecutor`（`Agent.java:18`）：submitEvents/sendChat/tickDue/refresh/night/suggest 全 FIFO；`callWithTools` 最多 `maxSteps+1` 次 HTTP；每次 connect 15s + read 90s；无优先级/抢占/重试 | 🟡 单线程只保证串行，不保证 State 单写（见 R-07）；最坏阻塞约 8.75 分钟；事件/心跳会排队 |
| R-07 | 并发与 State 写 | `State.get/save` synchronized 只包加载/toString；UI 主线程、HandlerThread、Alarm 主线程、EX 都改同一 State JSONObject；`save()` 用 `apply()`；`Db` 有 LOCK；`count()+1` 在锁外生成 id | ❌ V7-20 未做；不是"单写线程"；可能丢写/坏 JSON/重复 id（未压测） |
| R-08 | 健康字段语义 | `alive/lastSeen` static；`lastSeen` 在 `getActiveSessions` 前更新；`lastServiceAliveAt` 在 onCreate/成功 poll；`lastMediaOkAt` 在 getActiveSessions 成功即写；`lastMediaErr` 仅 catch（60s 节流）；`lastHeartbeatAt` 在 hb/tickDue 提交前写；手动 💓 不写 | 🟡 权限被撤/查询异常仍显示"在跑 0 秒前"假绿；`lastMediaOkAt`≠有歌；`lastHeartbeatAt`=尝试时间；`lastMediaErr` 成功后不清 |
| R-09 | UI 刷新 | `tickRefresh` 1.5s 对比 `sig`；`sig` 只含 `stamp(obs)*31+stamp(memory)*17+messages*7+cards*5+approvals*3+reminders+alive`；`render` 每次重新读整本 JSONL；`onResume` render；`onPause` 停 tick | 🟡 不含 watch/goals/suggestions/reactions/live/chat/say/call/tool/activity/时间戳 → 自动夜跑不重绘；健康/权限状态也不自动刷 |
| R-10 | 启动/恢复 | 首次 hb 30s / scan 45s 需 Service 已绑定（通知使用权）；首次 scan 依赖 lastScan；清空不重置 lastScan；`onResume` 的 rebind 仅 `!alive` | 🟡 沙箱首跳（30s/45s）与 req-001 的"10:03 err / 10:03 blocked 剩45s"吻合；正常重启首扫常为空 |
| R-11 | 通知/审批/动作 | 通知 id 1001 单槽（所有 SAY/卡片/审批互相覆盖）；channel proactive importance4；点通知只开 MainActivity，无点击/划掉回执；审批批准/拒绝只改 State，不回调模型；卡片动作只追加 user 消息（不进 chat.jsonl、不立即调模型）；`open_url` 无 scheme 白名单；清空/审批/反馈/保存/清空LIVE 均无二次确认 | 🟡 见 §1 第 4/7 条与 C/D/F |
| R-12 | 平台/兼容 | target34 + dataSync 类型 + FGS 权限；无 BOOT/WAKE_LOCK/ACTIVITY_RECOGNITION/EXACT_ALARM；A13+ 侧载 Restricted Settings、A14 FGS 启动/receiver flags 未实测；无前台判断的 1.5s poller | ⚠️ 真机/高版本未知；H5 "Android 13/14/15 限制都不适用"只对 Mate 20X(9–10) 成立 |

### 3.2 数据、State、记忆、LIVE、`[最近]`（B）

| ID | 机制 | 实装/证据 | 状态 / 关键结论 |
|---|---|---|---|
| D-01 | State 默认 11 键 | `State.def()`：cfg, live, messages, cards, reminders, watch, approvals, goals, suggestions, gate, agentRuns；cfg 15 个值（apiKey/base/model/effort/thinking/cooldown 60/dailyCap 200/heartbeat 30/scan 5/refreshDelta 30000/liveMax 4000/keepMsgs 20/recentChars 2400/maxSteps 4/refreshEveryObs 8） | ✅ |
| D-02 | 运行时 10 顶层键 + 数组类型 | reactions, lastScan, last_hpa, morningDay, nightDay, lastServiceAliveAt, lastHeartbeatAt, lastMediaOkAt, lastMediaErr, lastMediaErrAt（共 21）；gate 运行时键：blockedToday, lastBlockReason, callSince, audioFalsePositive, bypassCall；`gate.freqLevel` 死默认 1。**watch/goals 是字符串数组**；suggestions 是对象数组；cards/reminders/approvals 是对象数组；messages 可含 push/ask/why | ✅ 前两稿漏 last_hpa/bypassCall/audioFalsePositive/callSince 等；补遗/主报告把 watch/goals 当对象错 |
| D-03 | 迁移 | `v63`：dailyCap<100→200；`v7`：liveMax≤2000→4000；只识别这两个；**无 deepseek-chat 旧值迁移**（全源码 grep 0） | ✅（迁移）/ ❌（R6 声明的模型迁移） |
| D-04 | 7 本 JSONL | obs/memory/say/call/tool/activity/chat；append-only；`Db.append` 同步锁、吞异常；`tail` 全读后取尾、跳空/坏行；`count` 全读计空/坏行；`stamp=file.length()`；`clear` 只删单文件 | ✅；文件大小/hit 等无上限；`Db.count` 与 tail 口径会差 |
| D-05 | obs schema | id=`obs_`+count+1；ts/at=首事件；sources 逗号；state triggered/blocked；action pass/say/ask/watch/defer/err/blocked；why；text=整组事件 JSON；触发计数含 err；obs id 按批；一批多源一 obs | ✅；`[最近]` 的"触发"含 err；blocked 不计 obsSinceRefresh |
| D-06 | memory schema | `{id:"m_n",kind,text,tags,source,confidence,scope:"global",status:"active",created_at,updated_at}`；无 evidence/expires_at/superseded/deleted/update；`rememberChat` 每句 user/assistant 写 kind=chat（240 字截断、同日同文 tail80 去重）；pushSay/pushAsk 不写 memory；事件写 kind=event；refresh 写 fact/source=refresh；tool 写 source=tool/conf0.8 | 🟡 六层 L3/三类生命周期/evidence/过期全部未落；memory 里大量是对话回声 |
| D-07 | Search | MAX_DOCS 500；`substr`：原文大小写敏感 contains（text+" "+tags），最多 8；`bigram`：中文相邻 2 字/alnum 词，计数 top6；`vec`：2/3-gram（去空白）余弦 >0.05，仅 tail 300，top6；`dup`：tail300 active，全等或 cosine>0.9；`Db.tail(obs,500)` 是死读；无 FTS/embedding/时间衰减 | ✅ 三路；❌ 语义 embedding（宣传不实）；`search_memory` 不搜 obs |
| D-08 | LIVE | 3 个纯字符串数组；`liveUsed` 计 `- ` 和 `\n`；上限 4000；`applyRefresh` 追加+全等去重，超限先删 index 首条→prefs→self；无 id/版本/历史/审计/过期；失败回滚无；UI 保存超限**先改内存**；清空 LIVE 无确认；主二总无写 LIVE 工具 | 🟡 仅"可写块"；三条硬规则只"FROZEN token0"成立（且仅 main 的 LIVE 是 system 末尾；extract/night/suggest 后还有 INSTR） |
| D-09 | `[最近]` | 每轮必注入；字段/窗口：2h obs tail300；今日/7天/上次开口 取 say tail200；LIVE 条数；memory 条数+最近3（tail200，不看 status）；关注点/目标/建议各最后3；提醒 pending 最后3；待审批最后3（只见 tool 名）；卡片最后3（type+title）；最近判定最后3（tail300，空 action 跳过）；检索仅 track_change 歌名→substr 前3（静态）；2400 字符硬切+5 字符；空也注入 | 🟡 共享板是"最近几条摘要"，不是"全部一定看到"；待审批/卡片字段不足；切尾会砍共享板。**聊天路径**的 `memory 最近` 因 `rememberChat` 先执行，已含本轮 user 输入；事件路径在 `rememberEvent` 前构建、不含本轮事件（Y-N4） |
| D-10 | freqLevel | say tail200 且 7 天内；n<3→1；rate=click/n；若 rate≥0.2 或 dismiss<1：rate>0.5→2 否则 1；否则 0（低）；无 dismiss 永不低；ASK 也占 say；`none`="没回"；只写 `[最近]` 文案，Gate 不读；gate.freqLevel 死值 | ✅ 公式；❌ 作为自动降频硬门 |
| D-11 | update vs refresh | 实时 update=rememberEvent/rememberChat（写 memory/共享板）；refresh=doRefresh→extract→LIVE/memory + messages 裁 20 + basePrompt=0；触发=8 triggered obs / prompt 增量≥30000 / 手工；无 idle/700K/100K；失败重试 1 次后静默；自动 8 条先清零 obsSinceRefresh 再 doRefresh（失败丢触发） | 🟡；刷新材料只旧 messages(>20)+obs tail30(去 err)；<20 条时消息为"（无）"；chat.jsonl 不参与 |
| D-12 | 清空全部 | 只清 `messages,live,watch,reminders,approvals,cards,goals,suggestions,reactions,gate`（10 个顶层键；gate 整块换 def → gate 内的 `lastKey/lastBlockReason/lastCallAt/blockedToday/...` 一并清）+ 删 6 JSONL（obs/memory/say/call/tool/activity）；**保留顶层** `chat.jsonl、cfg、agentRuns、lastScan、last_hpa、morningDay/nightDay、lastHeartbeatAt、lastServiceAliveAt、lastMediaOkAt、lastMediaErr、lastMediaErrAt`、`play_stats`；无确认 | 🟡 已实测旧聊天仍在；保留面见 §0.2-7；"保留 last*"仅指顶层，gate 内 last* 被重置 |
| D-13 | chat/messages 显示 | chat.jsonl tail200；为空时从 State.messages 迁移（只 user/assistant；丢 why）；messages 可无限增长，Prompt.history 只取 30，refresh 成功才裁 20；卡片动作消息只进 State.messages（不进 chat.jsonl/memory）；聊天失败只留 user 消息 | 🟡 |
| D-14 | 活动/日志/记忆页 | activity 仅 event/chat 成功时写；`renderLog` 读 call25（合计仅25条）+ tool15 + **activity15**（前报告"只写不读"错）；记忆页 memory25 + say_log15（手工反馈）；观测页 obs tail300 里 25 非拦 + 8 拦；对话页 chat200 + 顶部卡片待审提示 | ✅（前稿漏 activity 读/日志第三段） |

### 3.3 提示词、角色、API、工具链（C）

| ID | 机制 | 实装/证据 | 状态 / 关键结论 |
|---|---|---|---|
| P-01 | system 精确构成 | `basePrompt`（`prompt.txt` 1,105,137 B / 499,283 cp / 16,966 行，CRLF→LF 后 **482,317 cp**；缓存；异常回退短句）+ TAIL（**2,948 cp**；`【运行环境】` 起于 482,324）+ `liveText`（空 **77 cp**；≤4000）+ `INSTR`（main 0，extract 348，night 167，suggest 196）；main 空 LIVE 总 **485,342 cp / 485,594 UTF-16**；extract 485,690 cp、night(54) 485,552、suggest(54) 485,581 | ✅；前稿混用 cp/UTF-16、TAIL 2,950 与 LIVE 75 不准确；以本表为准 |
| P-02 | 消息顺序 | chat/event 都是 `system → history(30) → latest_reminder → 当前 user`；chat 在最后 user 后拼 `[最近]` 快照；event 的 user=`[观测]+[最近]+（没有用户输入…）`；chat 的 user=`原输入+[最近]+（状态快照…）`；`[最近]`/`[观测]` 不写回 State、不进 chat.jsonl；工具循环里的 assistant/tool 仅当轮 | ✅（抓包）；前稿顺序写反 |
| P-03 | latest_reminder | role=`latest_reminder`；content=`yyyy-MM-dd,星期X,,App,中文`，**没有 HH:mm**；仅聊天无 [观测] 时模型只能靠 get_time 知道时刻 | 🟡 |
| P-04 | API | POST `{base}` 规范化（结尾 `/` 去掉；补 `/v1`、`/chat/completions`；已是端点则原样）；`Content-Type`、`Authorization: Bearer`；connect 15s/read 90s；JSON：model/messages/reasoning_effort/thinking{enabled/disabled}/tools（非空才发）；无 temperature/max_tokens/stream/tool_choice/response_format；无重试 | ✅ |
| P-05 | 返回解析 | 仅 HTTP 200；usage：prompt_tokens/completion_tokens/prompt_cache_hit_tokens/prompt_cache_miss_tokens（不认 OpenAI cached_tokens）；`choices[0].message`，message 存在即 `ok=true`（content 可空）；非200→`HTTP xxx + 300字`；no choices→err；`ok` 不等于有内容 | ✅ |
| P-06 | 调用记录/cost/计数 | call 每次 HTTP 轮次都记（含工具步/失败/重试）：`ts,kind,prompt,completion,hit,miss,ms,cost,ok,head(cut80),err`；**kind = chat/event/refresh/night/suggest**（非 extract）；cost = hit×0.02 + miss×1.0 + completion×4.0 每百万，日志"¥"（与 H5 的 0.003/0.15 USD 口径不一致，属粗估）；`callsTotalToday` 在 recordCall+按 totalDayKey 清零（含失败/工具步/后台）；`callsToday` 只在 Gate.mark（事件批，不含聊天/后台）；`agentRuns` 每 HTTP 轮次+1（非每次运行；只写无读） | ✅ 已修；前稿 kind/cost 说明需改 |
| P-07 | 4 个 LLM 角色 + 程序层 | main（chat/event，带 11 tools）；extract（doRefresh，无 tools；`runJsonAgent("extract",...,"refresh")`）；night（无 tools；材料 goals+memory20+say10）；suggest（无 tools；mode 在 user 前缀分流；材料 goals+memory15+suggestions）；**无第 5 个检索 LLM**；Search/Gate/Tools/Timers 是程序层 | ✅ 4+程序 |
| P-08 | extract 详细 | 材料=旧 messages（>keepMsgs20，截600；不足为"（无）"）+ obs tail30 去 err（action=err 排除，含 blocked）；system=FROZEN+TAIL+LIVE+INSTR_EXTRACT；输出 `{index,prefs,self,memories[{kind,text,tags,confidence}]}`；`tryJSON` 容错（``` 围栏/首{末}/弯引号/尾逗号/BOM）；失败重试1次同材料+提示；失败静默不裁不降级；applyRefresh kind 缺省 fact、conf 缺省0.6、source=refresh、Search.dup 去重；不校验 kind/evidence/expires | ✅/🟡 六步未落；触发见 D-11 |
| P-09 | night 详细 | 材料只有 goals+memory20+say10（**无 obs**，与 INSTR_NIGHT 自述"最近的观测"矛盾）；输出 `{goals,suggestions,watch}`；mergeAgentJson 对 goals/watch 去重，suggestions 只增不去重不限量，cards 若返回也会建卡+通知；失败重试1次后静默 | 🟡 INSTR 与投料不符 |
| P-10 | suggest 详细 | user 前缀：morning→"晨报卡，type 用 morning_brief（1–3 张）"；suggest→"建议卡，type 用 insight/topic/info"；材料=模式/现在/goals/memory15/全部旧 suggestions；INSTR_SUGGEST 通用枚举含 morning_brief/evening_brief/rhythm/topic/info/reminder_confirm（**无 insight**，自相矛盾）；evening_brief/rhythm/reminder_confirm 无自动入口；仅 morning 自动 7:00 + 按钮 | 🟡 |
| P-11 | tool loop | `callWithTools` 最多 `maxSteps=4` 轮工具执行 + 1 次收尾（最多 5 次 API）；assistant content+tool_calls 回填、role=tool result 回填；最后仍返回 tool_calls 则不执行（被丢弃）；工具副作用可跨后续 API 失败保留；主流程 API 失败不重试；JSON 角色失败重试1次；`maxSteps` 只对 main | ✅ 有边界；见 C-… |
| P-12 | 11 个工具 | 定义 11 个（见 §0.1 或 C 表）；关键：`read_obs` 无 offset、obs tail500、total仅500内、keyword整JSON、items.ts=at；`read_memory` tail1000；`write_memory` 直接 append（不经提炼，conf .8，dup 走 Search.dup）；`search_memory` 只搜 memory；`read_calendar` 无 from/to，只未来24h≤5条；`get_location` 只 lat/lon/acc/age，无"家/公司"圈；`set_reminder`/`open_url` 进审批并推"待审批"通知；`notify`=pushSay（写say/chat/messages/通知，无why）；`make_card` 直接 cards+通知；所有调用写 tool.jsonl（out 截200）；空 title/text/unknown 错误 | ✅ 细节差异见 C/F |
| P-13 | 判定/输出 | 见 §0.2-3；`PASS` 需 total<20；`SAY/DEFER/ASK/WATCH` 后紧跟冒号；`WHY:/WHY：/理由:/理由：` 抽为 why；`WATCH` 只加 watch（无通知/无 why）；`ASK` 写 say+ask:true+messages+chat+“二总·问你一句”；`SAY` 写 say+messages(push:true)+chat+“二总·主动推送”；`DEFER` 写 reminders（status pending，due parseDue；text=why 或 （DEFER））；`tickDue` 先 fired 再过 Gate，被拦/失败永久丢；`handleTag` 无 ACT | 🟡 六档中 ACT 走工具；文本 parser 5 档；默认 PASS 只提示词 |
| P-14 | 审批/反馈 | 审批批准：set_reminder→reminders(pending,due=parseDue)；open_url→ACTION_VIEW；拒绝只改状态；不通知模型/不记 activity；反馈只手工（见 D-10）；卡片动作只加 user msg；notify 工具不审批；`open_url` 无 scheme 白名单 | 🟡 |
| P-15 | 软约束 vs 硬约束 | 硬：Gate 通话/日上限/冷却/5min lastKey、审批 2 工具、maxSteps、LIVE 4000 trim、窗口/tail、黑名单（不完整）；软/无：默认 PASS、刚说完<15min、在车里/锁屏久、频率档位、不做新窗口验证、ACT、不做假调用、cue 证据等。H5 "保护清单 17 条"约 8 条是硬约束，其余是提示词/旧口径 | 🟡 |

### 3.4 信号、媒体、通知、Gate、反馈（D）

| ID | 机制 | 实装/证据 | 状态 / 关键结论 |
|---|---|---|---|
| S-01 | 观测 source | 10 个（见 §0.1）；H5 两套"11 类"：一套 = 这 10 + 电量；另一套含环境/不含 app_switch；**电量/环境是 ambient 字段**，不是 source；`Search` 结果 `source:"memory"` 也不是观测 | ✅ 10；文档旧口径 |
| S-02 | ambient 字段 | `Signals.ambient`：outputs/volume/audio_mode/screen_on/locked/battery/charging/network；**只** media、notification、heartbeat、USER_PRESENT screen 带；scanTick 的 usage/location/activity/barometer/screen 与手动扫描 5 类不带 | ✅；TAIL 把 audioMode 当通用信号语义，但多数观测没它；modeName 无"导航/闹钟" |
| S-03 | 媒体观测字段 | 约 40 键：ts/source/app/state/position_ms/speed/title/artist/album/album_artist/genre/composer/album_art/media_id/display_subtitle/display_description/duration_ms/track_no/num_tracks/year/disc/queue_title/queue_size/queue_index(1基)/next_title/extras(≤10键,值≤60)/outputs/volume/audio_mode/screen_on/locked/battery/charging/network/play_count_today/seconds_since_previous/key；**无** play_seconds_today / track_started_ago_s / track（补遗写错） | ✅；`Observation.media` 异常可发半截对象 |
| S-04 | 媒体轮询/换歌 | poller 1.5s（服务活着一直跑，无前台判断）；选 PLAYING+有 title 且 `lastPositionUpdateTime` 最新的 session；key=`pkg|title|artist`；换 key→onTrack+PlayStats.inc；单曲循环：lastPos>3000 且 pos<3000 且 lastPos>0.7*dur → 计新播；无 PLAYING 时 return 不清 lastKey（暂停重播同曲可漏）；空 sessions 才清 lastKey | ✅；`lastMediaOkAt` 仅证明 getActiveSessions 没抛异常；暂停/重播可能漏 track_change |
| S-05 | PlayStats | 同一 `companion` prefs 的 `play_stats` key（{date, counts{"pkg|title|artist":n}}），按日重置；`inc` 在 onTrack 前；不在 State；清空全部不清 | ✅ 同一 prefs key（不是独立文件） |
| S-06 | 通知处理 | 忽略自己包；`android.mediaSession` 或 category=transport → 先 `pollOnce`（250ms 节流）再 return（transport 不进事件）；之后 BLACKLIST → ALLOW 仅 event/alarm/reminder/error/msg/email（其它/空 category 直接丢）→ 只取 android.title 截 60；key=`pkg|cat`；不取 text；无正文 | ✅；黑名单在 media 分支之后；只 title |
| S-07 | 黑名单 | `BLACKLIST` 6 包：com.tencent.mm, com.eg.android.AlipayGphone, com.icbc, com.chinamworld.main, com.android.bankabc, com.unionpay；缺 `com.bankcomm.Bankcomm`、`com.cmbchina.ccd.pluto.cmbActivity`；usage 的 top_app/recent_apps/last_app 无过滤；media pollOnce 无过滤；**req-019 交行通知实际进入模型**；微信 dummy 被拦 | ❌ 隐私未兑现；动态实证见 §0.2-10 |
| S-08 | scanTick/lastScan | `lastScan` 12 键：last_app, stm, unl, top_app, act, lat, lon, cal, scrOn, locked, bat, charging；usage 需 usage_ok；stm +15min 或 unlocks +3；top_app/act 变化；location has(lat) 且 |Δ|>0.01；calendar 2h 内且清空指纹；barometer |Δ|>3hPa；screen/locked/charging；battery ≥10% 变化（src 细节）；`last_hpa` 气压基线写但不立即 save；app_switch 由 last_app 变化派生（非实时，60min scan / 15min Alarm） | ✅ 差值；默认 60min；无 running；sleep 800/400ms |
| S-09 | 手动扫描/心跳按钮 | 心跳：`Observation.heartbeat`→submitEvents；不写 lastHeartbeatAt；toast 1.2s 但仅 400ms 后 render。扫描：同步拼 usage/location/activity/barometer/calendar(非空)，不走 lastScan、不更新 lastScan、不发 app_switch/screen/heartbeat、不调 checkDaily；UI 线程 sleep 约 1.2s；toast 类别数=事件数；1500ms 后 render | ✅；扫 5 类不等于 scanTick |
| S-10 | Gate | 见 §2 图；规则顺序：bypassCall 消费→通话(music主动交叉+audioFalsePositive)→day reset→dailyCap→cooldown 60s→lastKey 5min→pass；catch Throwable→null（fail-open）；gate 缺→NPE 放行；日切只过通话后；blockedToday 不记通话拦截；bypass 被冷却浪费；lastKey 只比上次通过 key；callsToday 事件批 | ✅；前稿"同 key 5min 窗口"不准确（lastKey 单槽） |
| S-11 | freq/反馈 | 见 D-10；自动反馈未落；只有手工记忆页三按钮；`say.reaction` 恒空；无 delivered/reaction_at；reactions 不改 say 行；buildRecent 与 freqLevel 的 7 天边界/fallback 不一致 | 🟡 半闭环（手工） |
| S-12 | 隐私面 | 除黑名单外：mediadata extras 原样进 prompt（前10键/≤60，无敏感过滤）；album/title 等无长度上限；`usesCleartextTraffic=true`；apiKey 明文；所有观测/提示词发用户所配 base（可任意）；无加密本地库 | ❌ 正式版不可接受；Demo 风险 |

### 3.5 UI / UX 入口（F）

| ID | 入口/行为 | 说明 |
|---|---|---|
| U-01 | 6 tab：对话/观测/卡片/LIVE/记忆/日志（内部 tab index：0 chat,1 obs,2 live,3 mem,4 log,5 cards——与按钮排列不同） | `switchTab` / `render` 映射；输入栏只在 tab0 显示 |
| U-02 | 对话页 | chat tail200；顶部 `📋 卡片 N 张 · 待审批 M 条`；空态；SAY/ASK 前缀 + why 尾注；assistant Markdown；点击发送 toast 发送中/已回；**onSend 先清输入框**，失败不恢复/不重试（原文只留在 messages/chat/memory）；失败也"已回"；卡片动作不显示在 chat |
| U-03 | 观测页 7 按钮 | 💓 心跳 / 📡 扫描 / 🔄 立即提炼 / 🌙 夜跑 / 💡 建议卡 / ☀ 晨报卡 / 🔗 重绑；状态块（服务/媒体/门/自动/被拦）；观测 tail300 中显示 25 非拦 + 8 拦；无 source 分色/折叠（V7-16 未做） |
| U-04 | 卡片页 | 顶部说明；待审批（批准/拒绝）；卡片（type/title/body/actions；done 后仍渲染按钮）；提醒/DEFER；关注点；目标；建议（`renderReminders` 内）；无按 type 分组 |
| U-05 | LIVE 页 | index/prefs/self 三个 EditText；保存 LIVE（超限 bug）；清空 LIVE（无确认）；显示已用/4000 与说明（FROZEN 不改等） |
| U-06 | 记忆页 | 最近 25 memory（只 kind+text）；say_log 最近 15，有点了/划掉/没回；`setReaction` 写 State.reactions 并 render；无删除/编辑/为什么记 |
| U-07 | 日志页 | 最近 25 call（prompt/hit/miss/ms/¥/ERR/head）合计仅25；工具调用最近15；**活动记录最近15**；无筛选 |
| U-08 | 设置/更多 | 设置：base/model/effort/API Key（非密码框/无校验）/thinking 勾选；保存只 `refreshStatus` 不 render。更多：10 调参（冷却/日上限/心跳/扫描/刷新增量/LIVE上限/保留消息/[最近]预算/maxSteps/每N条）、通知监听设置、使用情况设置、放行一次（在更多，不在设置）、清空全部（无确认）；`parse` 只认 >0 整数否则默认。 |
| U-09 | 状态栏 | listener/usage 状态、模型、今日调用/上限、被拦、LIVE、memory count、obs count；audioMode=call 时追加警示（更多→放行一次）；**警示条件仅 mode==2/3，与 Gate（mode && !isMusicActive）相反，music active 时假警报**；`通知监听✔/使用时长✔` 只是权限探针（不是服务/采集健康，Y-N2）；点击只在 !listenerOn 时跳通知设置；1.5s tick 不会单独刷它（依赖 render） |
| U-10 | 其它 | 通知 id 1001 单槽覆盖；1002 前台；`Md` 仅有限 Markdown（链接仅着色不可点、无表格/图片/HTML）；`Notice` 标题/正文/动作；`清空全部` 无确认；`放回` 等无；没有 Small-screen 适配（640/420dpi 下标题换行、tab 单字——沙箱实测） |

### 3.6 H5"设计有、代码未落/旧口径"要点（E；完整 ledger 见 `E_H5全章节对照.md`）

> E 的 183 标题状态计数：实装 28 / 部分 68 / 未实现 6 / 仅设计 1 / 旧口径 25 / 未验证 5 / 背景 50。Y 复算一致，但注意：**28 "实装" = 21 纯实装 + 2 已修 + 1 caveat + 4 仅提示词**；**"未实现 6" 只是标题级**，V7-11/13/16/17/18/19/20 在 #171 的"仅设计"里——引用"未落"一律以 §4 的 V7 表为准，不要用"仅 6 个未实现"。

**明确未落（业务影响排序）**：
1. 自动 L3 反馈（`onNotificationRemoved`/点击/划掉/回话自动）→ 只有手工按钮；say.reaction 恒空；通知单槽覆盖。
2. 被拦排队/补判（V7-11）→ 直接丢；tickDue 被拦也永久丢。
3. 合并 1.2s / 对话中压住 / 用户输入优先 / postTime 去重 → 都没有。
4. "聊天页该推还得推" 是解释争议（X-17）：若指聊天回复也走 SAY 推送→未做（`runChat` 不 parseTag/pushSay/Notify/say）；若指聊天页事件仍照推→代码无按 tab/聊天压制逻辑，成立。不要当确认的"未落"。
5. FTS4+bigram / 本地 embedding / TFLite / doc 向量库 / 语义去重 → 只有 substr+字符 bigram+2/3-gram cosine。
6. memory 三类生命周期 / evidence / expires_at / supersede / delete / update / "为什么记" → 无。
7. 刷新六步的 summary 词条 / last_compact_at / compact_count / idle compaction / 旧消息检索回注 / 700K/100K → 无；实际 8 条或 30k 增量。
8. LIVE immutable version/历史/回滚/审计/条目 id / 只二总写 / self 只认否证 → 无（纯字符串数组；UI 可改；刷新可被模型写）。
9. 第 5 个"检索二总" LLM → 无（4 LLM + 程序层）。
10. 通知可控（quiet hours/snooze/按类别授权/digest/可关/频率上下限）→ 无；freqLevel 不进 Gate。
11. 工具护栏：无 retry/backoff；read_calendar 无 from/to；get_location 无"圈"；search 只 memory；write_memory 直写；read_obs 无 offset；无"每步摘要"给模型（仅 tool 日志 out 200）。
12. V7-16 前端可视化整块没做（观测页仍文本、对话无依据展开/#N、其它无分组/筛选）。
13. read_obs all/today 只 tail500；`range=all` 无分页。
14. 通知正文不存（只 title 60）；H5 说存正文是旧口径。
15. 卡片 actions 不是任务，只是 user 消息；R30/R31 的"真任务"是 PC 版。
16. H5 的 "聊天每句 memory" 与 say_log 两条线不闭合：聊天回复不进 say_log/不被反馈；只有主动 SAY/ASK 进。
17. H5 "保护清单" 17 条里约 8 条是硬约束，其余提示词/旧口径（不可当回归基线）。
18. H5 旧口径：D1 观测走 system（实际 user）；三档动作→六档（ACT 是工具非文本）；30/5min→实际 60/60；11 类→10 source+ambient；日上限50→200；obs 环500→JSONL 全量；[最近]1500/3000 token→2400 字符；"合并1.2s"；"默认 PASS 已定"仅提示词；"模型默认 deepseek-chat 迁移"无代码；"9 Java 类/当前 v5"旧；PC 沙箱 7/12 tab 与 APK 无关。
19. 定时器持久化/missed-fire（V7-17）；quiet/snooze/per-category/digest（V7-18）；memory 可删改（V7-19）；并发保护（V7-20）均未做。
20. `deepseek-chat` 旧值迁移：全源码 0；旧 state 若存旧模型名会原样用。

> E 的全 183 标题 ledger 在 `复审/分报告/E_H5全章节对照.md` §2.2（每行：标题、类型、状态、APK 证据）。状态计数见 §0.1。

---

## 4. V7 总表对账（E/G）

| 项 | 总表要求 | v7.0 状态 | 要点 |
|---|---|---|---|
| V7-01 | onResume rebind + 重绑按钮 | 🟡 部分（严格验收） | 按字面有 onResume `!alive` requestRebind / 重绑按钮 / disconnect rebind；但 disconnect 不清 alive、无重试/无结果校验 → 严格算部分 |
| V7-02 | Alarm 15min + scanTick running | 🟡 部分 | Alarm 实装但只在 MainActivity.onCreate、无 BOOT；**无 running 防重入** |
| V7-03 | pollOnce 每处 catch→lastMediaErr + 界面 | 🟡 部分 | 只外层 catch 记；3 个静默 return 仍在；lastMediaErr 成功后不清 |
| V7-04 | lastServiceAliveAt 写 State | 🟡 部分（语义窄） | 按字面写 State；但只在 onCreate/成功 poll 写、非死亡时点、单进程静态、非跨进程；alive/lastSeen 仍 static |
| V7-05 | tickDue 也写 lastHeartbeatAt | 🟡 部分 | 按字面 tickDue 写；但写在过 Gate/API 前（尝试时间）、手动 💓 从不写 |
| V7-06 | renderChat 读 chat.jsonl 200 | ✅ | 为空时从 State.messages 迁移（丢 why）；无 #N |
| V7-07 | chat.jsonl 第7本 | ✅ | 清空不清 |
| V7-08 | blocked action="blocked" | ✅ | |
| V7-09 | read_obs limit 20/100, today, total | ✅ | 无 offset；all/today 只 tail500 |
| V7-10 | liveMax 4000 + index→prefs→self | ✅ | v7 迁移 ≤2000→4000；超限从首条删 |
| V7-11 | blocked 队列（≤20/15min） | ❌ 未实现 | 无队列；obs 只留原因；不补判 |
| V7-12 | SAY evidence（信号/LIVE 行/memory id） | 🟡 只 WHY+sources | R46 缩水为 SAY 带 WHY（已做）；evidence 未做 |
| V7-13 | call.jsonl 决策快照 sources/why/mem_hits | ❌ 未实现 | call 字段仅 ts/kind/prompt/completion/hit/miss/ms/cost/ok/head/err |
| V7-14 | 后台不计 callsToday + callsTotalToday | ✅ | 聊天/提炼/夜跑/建议/工具循环都只进 callsTotalToday；callsToday 仅事件批（失败也加） |
| V7-15 | 晨报/建议分流 | ✅ 效果 | 在 runSuggest 的 user 前缀做；INSTR_SUGGEST 本身仍通用；7:00 仅 morning |
| V7-16 | 前端可视化（观测 chips/卡片/展开/按日/配色等） | ❌ 未实现 | R46 的"v7-16 卡片通知"是另一件事（已做）；编号撞车；总表 V7-16 没做 |
| V7-17 | 定时器持久化 + missed-fire | ❌ | 仅 Alarm 部分缓解；先写日期后调用、失败不重试 |
| V7-18 | quiet hours/snooze/按类授权/digest | ❌ | 全源码 grep 0；只有每日 200/冷却 60s |
| V7-19 | memory 可删可改/为什么记 | ❌ | 只读最近 25；只有清空全部清整本 |
| V7-20 | State 单写线程/并发保护 | ❌ | UI/HT/Alarm 主线程/EX 都写；同步仅覆盖 get/save 的局部 |

> **V7 的两种数法（X/Y 各自口径，均列出，不混用）**：按**总表字面**（X）＝已落 10（01,04,05,06,07,08,09,10,14,15）/ 部分 3（02,03,12）/ 未落 7（11,13,16,17,18,19,20）；按**运行时严格验收**（A/Y，本表采用）＝完整 7（06,07,08,09,10,14,15）/ 部分 6（01,02,03,04,05,12）/ 未落 7（11,13,16,17,18,19,20）。差别只在 V7-01/04/05 是否把"字面有代码但有严重语义 caveat"算部分。**"P0 全做=无保留""V7 全完成""P1 全没落"都不准确。**

---

## 5. 二轮 X/Y 交叉复核结果

详见 §11；X/Y 由独立 agent 做，结论已并入本报告。

---

## 6. 关键数字口径表（统一）

| 量 | 码点（Python len） | UTF-16（Java/JS String.length） |
|---|---:|---:|
| prompt.txt 原文 | 499,283 | 499,535 |
| FROZEN（CRLF→LF） | 482,317 | 482,569 |
| TAIL | 2,948 | 2,948 |
| LIVE 块（空） | 77 | 77 |
| main system（空 LIVE） | 485,342 | 485,594 |
| extract system（空 LIVE） | 485,690 | 485,942 |
| night system（LIVE 54） | 485,552 | 485,804 |
| suggest system（LIVE 54） | 485,581 | 485,833 |
| APK / dex | 488,032 B / 127,124 B | — |

> 前稿把 `485,942`（UTF-16，extract）与 `485,342`（码点，main）当同口径；不要混用。`recentChars`/`liveUsed` 是 Java `String.length`（UTF-16）。

---

## 7. 沙箱证据支持什么 / 不支持什么

**支持（可作证据）**：19 个请求（含 seq19 交行）；请求装配与字符数；消息顺序；工具 loop/子角色/`call.kind`；卡片/审批/提醒/到点 SAY；`[最近]` 实际文本/字段；`req-019` 交行穿透；清空后旧聊天（截图+源码）；`[最近]` 中 30s/45s 首跳（err + blocked 剩 45s）与 10:07→10:13 的 heartbeat 时间。

**不支持/不能断言**：
- 沙箱 mock 的 token/cache/cost 是伪造/粗估（`mock-llm.mjs:75-77`：prompt=sys.length/2，hit=0）——不能拿"总 4/成本"论证真实成本。
- 沙箱没有真实 `track_change`、`calendar`、`screen`、`app_switch` 完整事件（仅 blocked 摘要里出现过 app_switch/usage/activity/screen）；`[最近]` 的"检索命中/关注点/目标/建议/待审批/截断"多为静态/未在请求出现。
- 没有真机 EMUI、A13/14、真实 DeepSeek、真实媒体播放、真实传感器、长稳/并发压力；没有动态验证 60min 钳位（只静态+dexdump）、LIVE 超限后续落盘、并发竞态。
- 沙箱首跳 30s/45s 是 reset 清 State 后的现象；正常重启 lastScan 持久化时首扫通常为空。
- 没有真实 `read_obs/get_time/read_memory/read_calendar/get_location/notify/open_url` 工具执行（部分抓到 tool args 但未全部调用）；`search_memory`/`write_memory`/`make_card`/`set_reminder` 有实测；`read_obs` 的 JADX 双重 `length--` 需 smali 校正（静态边界仍不确定）。

---

## 8. 仍未验证 / 未知（必须保留）

1. 真机 EMUI：`requestRebind` 是否真能拉回被杀的监听服务、FGS 能否降回收、Alarm 在 Doze/电池管理下的延迟/频率。
2. Android 13/14/15：A13+侧载 Restricted Settings；A14 FGS 后台启动/类型/权限异常被吞；A14 `registerReceiver` flags；target34 的 `PendingIntent` 等。
3. **60min 钳位的动态复现**：未等第二次 heartbeat/scan（沙箱约 10min）；静态+dexdump 结论；建议后续 ≥70min 实测。
4. 真实 DeepSeek 行为：提示词语义/PASS 默认/六档/freqLevel 对模型的实际影响；真实 token/cache/cost；真实网络失败/超时/重试。
5. 真实媒体（QQ/网易云等）：session/metadata/PLAYING/queue/extras/`lastPositionUpdateTime` 是否更新；EMUI 杀后台；暂停重播漏 track；`getActiveSessions` 异常。
6. 真实传感器：activity 800ms/barometer 400ms 阈值/静止误判；location 仅 coarse 的 lastKnown；usage 在真机的 unlocks/wakes/top_app 顺序、20000 事件截断。
7. 并发/长稳：State 多线程丢写/坏 JSON/重复 id 的概率；`scanTick` 重入、Alarm 主线程 1.2s 阻塞/ANR；Doze 下无 WAKE_LOCK 的 90s 请求完成率；LIVE 超限后续落盘/清空后 lastScan 影响；`morningDay/nightDay` 失败不重试的实际发生。
8. `[最近]` 的检索命中（无 track_change 抓包）；`buildRecent` 的 JADX 重排部分（B 用 smali 校过，但仍以运行文本为最终）。
9. H5 的 PC 沙箱/12 tab/5 agent/1.2s 合并/embedding 等是 PC 原型，未在 APK 复现；未把 PC 沙箱当 APK 功能。
10. APK 是否内含未调用模型/库（代码 0 SQLite/FTS/TFLite 引用是静态事实；未扫 assets 之外全部二进制）。
11. 真实 DeepSeek/其他 provider 的 `prompt_cache_hit_tokens` 字段名与 usage 是否兼容；非 DeepSeek 的 `hit/miss` 缺失会让 cost=0、token 触发失效。
12. `onNotificationPosted`/poller 的 `lastPollAt` 并发、`State.get` 旧数据迁移、`State.def` JADX 伪影之外的真实异常路径（A 列了）。
13. 通知被拒/渠道关闭、POST_NOTIFICATIONS 未授、用户点通知/划掉、通知 id 1001 覆盖的 UI 体验未动态测。
14. `AlarmManager` 的 Alarm 在重开 App 被重置到 now+15min 的频率与影响；无 BOOT 的实际后果。

---

## 9. 前两稿勘误表（Top；完整见 G 的 A 表）

| # | 前稿说法 | 实际 | 证据 |
|---|---|---|---|
| 1 | 消息顺序 `system→latest_reminder→history` | `system→history→latest_reminder→当前user` | req-013/014/018；Agent 246-265,303-337 |
| 2 | 心跳/扫描默认 30min/5min | 首次 30s/45s；之后 `max(60,配置)` → **60min/60min** | MLS 102,113（dexdump） |
| 3 | "六档"由 parseTag 实现；非 PASS 就 SAY | 只有 5 文本 tag；ACT 无分支；空→PASS；PASS≥20→SAY；HTTP错→err | Agent 448-496 |
| 4 | "单写线程" | EX 单线程≠State 单写；UI/HT/Alarm/EX 四类写方 | State 16-76；A/B |
| 5 | `PlayStats` 独立 SharedPreferences | 同一 `companion` prefs 的 `play_stats` key | PlayStats 15-34 |
| 6 | `activity.jsonl` 只写不读 | `renderLog` 读 tail15（活动记录） | MA 1292-1299 |
| 7 | `call.kind` 含 extract | 实际 `refresh`；extract 只在 agentRuns | Agent 1235→1265→361 |
| 8 | 清空只漏 chat | 还漏 cfg/agentRuns/last*/lastScan/last_hpa/morningDay/nightDay/play_stats；10 顶层键+6 JSONL | MA 1443-1467 |
| 9 | 检索命中"最多几条 i20" | 最多 3 条（静态；`substr` 8 条再取前3）；只 track_change 歌名 | Agent 1087-1106; B |
| 10 | 来源 11→10 是"多一类汇总口径" | H5 11=代码10+电量（并入 screen payload）；memory 不是观测 source | D |
| 11 | "同 key 5 分钟只放一次" | 只比 `lastKey` + `lastCallAt`；中间过别的 key 就失效 | Gate 57；D |
| 12 | freqLevel "点率>0.5 活跃，否则低" | 低需 n≥3、dismiss≥1、rate<0.2；无 dismiss 永不低；0.2–0.5 正常 | Agent 1152-1184 |
| 13 | 媒体字段含 play_seconds_today/track_started_ago_s/track | 不存在；实际 track_no/play_count_today/seconds_since_previous | Observation 21-152 |
| 14 | "L4 反馈实际实现✔" | 只有手工按钮；自动反馈/回执/点击全无；say.reaction 恒空 | D/E |
| 15 | `sig` 含各 JSONL 文件长度+watch等 | 仅 obs/memory stamp + messages/cards/approvals/reminders + alive | MA 63-65 |
| 16 | `activity` 示例 kind="心跳" | activity kind 仅 event/chat | Agent 187/348 |
| 17 | `Cb` 失败只影响内部 | 失败也 toast「已回/提炼完/…」 | Agent 40-102；MA |
| 18 | tickDue 到点→可靠送达 | 先 fired 再过 Gate；被拦/失败永久丢 | Agent 104-133 |
| 19 | 日志合计=全部 | 仅最近25条 call；cost 粗估 | MA 1240-1283 |
| 20 | 清空后旧聊天仅"显示残留" | 上下文已空、chat 仍显示；卡片动作消息不进 chat；迁移丢 why | B/F |
| 21 | 提取 kind/字符数 `485,942` 与 main `485,342` 同口径 | 前者是 UTF-16；同口径 extract 485,690 | G 数字表 |
| 22 | TAIL 2,950 / LIVE 75 | TAIL 2,948 / 空 LIVE 77 | root 脚本实测 |
| 23 | "11 个 State 键被清" | 10 个顶层键（+live 内3子键） | F/G |
| 24 | H5 "默认 PASS / 合并1.2s / 保护清单" 可当基线 | 仅提示词；1.2s 不存在；17 条里仅约8条硬约束 | E |
| 25 | 交行 dynamic "未完成" | `req-019` 已经穿透（10:14:28）；微信被拦 | root/G 核 |

---

## 10. 结论与建议（产品 + 工程）

**产品判断**：二总 APK 的核心不是"聊天"，是 **FROZEN 身份 + LIVE 成长 + 默认沉默 + 共享板 + 提炼闭环**。这个骨架是真的、可运行；但 v7.0 仍是"提示词驱动的 Demo"：最关键的"默认 PASS、频控、反馈、LIVE 纪律、共享板全量"主要靠提示词/人工；程序硬约束（Gate/审批/截断/黑名单）不完整、几个关键承诺未兑现。H5 是设计档案不是规格书，引用必须以本报告/源码为准。

**建议的修复顺序**（不是让现在改，只是给下一步）：
1. **隐私 P0**：8 包全局黑名单（通知/usage/media/app_switch 统一前置）；media extras/字段脱敏；关闭 cleartext、密钥安全存储/URL 白名单；黑名单动态测试覆盖交行/招行。
2. **正确性 P0**：清空全部（含 chat/last*/play_stats 或无歧义说明）、LIVE 保存超限回滚、`sig` 覆盖自动夜跑/摘要、tickDue 不先 fired、Cb 成功/失败区分、Alarm 在 Service/BOOT 重挂 + running 防重入、Gate 失败不要 fail-open（或显式记录）。
3. **机制补齐 P1**：自动反馈/点击回执（per-say PendingIntent 或 onNotificationRemoved）、被拦队列（V7-11）、决策证据（V7-12/13）、真实"聊天页该推"语义、合并/优先级（若坚持 H5 设计）、freqLevel 进 Gate 或说明它只是文案、[最近] 窗口/2400 截断优先级、通知 id 单槽（改 tag/多槽）。
4. **数据与记忆 P1**：memory 生命周期（evidence/expires/supersede/delete/"为什么记"）、rememberChat 质量、LIVE 版本/回滚/只二总写、idle/missed-fire、并发写保护（单写线程/锁）、read_obs 分页/true全量或明确窗口。
5. **文档 P1**：把 H5 的旧口径、`合并1.2s`、30/5min、D1、5 agent、11 source、11 键、2,950/75、V7-16 撞号、PC 沙箱与 APK 分开；保护清单重建为"代码硬约束回归表"。
6. **验证 P2**：≥70min 真机/模拟器定时；A13/14；真实 DeepSeek/月成本；真实媒体/传感器；并发压力/长稳；反馈档位对真实模型的效果。

**一句话**：**"全量"已经算清——它有哪些机制、哪些真做到、哪些只是提示词/旧设计/写错了。** 真正要补的不是"更多机制"，而是**把已经答应的几条（黑名单、默认 PASS、自动反馈、被拦不丢、清空、LIVE 纪律、定时器真实语义）从文字和假设变成代码与测试**。

---

## 11. 二轮 X/Y 复核结果与最终签字

**X（核心事实互证）**：18 项必核点全部给出裁决。**确认**：A 的 60/60min 钳位（唯一算对；C/D/E/F/G/root 多处 5/30min 需改）、消息顺序、parseTag/parseDue、清空 10 键+6 JSONL、LIVE 超限不回滚、freqLevel、tickDue 先 fired、source 10、`[最近]` 检索 3 条、Cb 假成功、交行 `req-019` 穿透、合并 1.2s 不存在、自动反馈未落。**修正**：`PlayStats` 是 companion 同文件 `play_stats` key（A 的"独立 SharedPreferences"错 3 处）；V7 字面 10/3/7（V7-02 由 E 的实装降部分）；H5 标题 183（A 的 181 是 `^#{1,3}` 行数）；H5 字符 91,156（E 的 91,190 是 UTF-16）；TAIL 2,948 / 空 LIVE 77（C 的 2,950/75 只是把 liveText 前导 `\n\n` 划给 TAIL 的另一种切点，总长均为 3,025）；"聊天页该推还得推" 解释有争议（X-17，不能坐实未落）。详见 `复审/分报告/X_交叉复核_核心事实.md`（248 行）。

**Y（完整性覆盖审计）**：E 的 183 标题 ledger **183/183 真覆盖，0 漏/0 重/0 行号错**（4 个 title 仅省略/空格缩写差）；F 机械底账复算全对：18 文件 / 6,373 行、82 类（37+45）、215 声明+43 合成、11 工具、10 观测 source、7 JSONL、21 顶层 State 键、15 id、1 prefs 2 key、9 权限、3 组件。**没有整块未归属的类/工具/source/JSONL/State 顶层键/UI**。同时裁定：E 的"183 标题实装 28"里含 4 条仅提示词；"未实现 6"仅标题级，V7-11/13/16/17/18/19/20 在 #171 的仅设计里；必须用 §4 的 V7 逐项表。真新遗漏（A–G 都没写/只顺带提）共 6 条：

1. **Y-N1（中）状态栏 audioMode 警示条件与 Gate 相反**：`MainActivity.java:257-264` 只看 mode==2/3 就显示"⚠ …观测会被拦"；`Gate.java:22-37` 实际只在 `mode==2/3 && !isMusicActive()` 拦——音乐在播时放行并 `audioFalsePositive++`；点过"放行一次"后仍显示会被拦。属可解释性误报，不改变 Gate 行为。
2. **Y-N2（中低）顶栏"通知监听 ✔ / 使用时长 ✔"只是权限探针**：`listenerOn()`=Settings.Secure 字符串 contains 包名（不看组件/服务 alive）；`usageOn()`=AppOps get_usage_stats==0；不代表 Service 已绑定或 usage 已采到（usage_ok/usage_err 在事件里）。不要当"在工作"。
3. **Y-N3（低）LIVE 页文案"LIVE 放 system 末尾"对 3 个后台角色不成立**：`Prompt.system = base+TAIL+LIVE+INSTR`；extract/night/suggest 的 INSTR 在 LIVE 后；只有 main 的 system 以 LIVE 结尾。
4. **Y-N4（中低）聊天 `[最近]` 的 memory 段已含本轮 user 输入；事件路径不含**：`runChat` 先 `rememberChat(user)` 再 `buildRecent`（所以 req-013 的 `memory 最近` 里已有"用户：remind me 2"）；事件路径在 `rememberEvent` 前构建；两个路径的 memory 计数/最近3 语义不等价。
5. **Y-N5（低）onSend 先清输入框**（`MainActivity.java:526-555`）：失败不恢复、不重试；原文只留在 messages/chat/memory；输入框已空且无失败提示（仅假"已回"）。
6. **Y-N6（低，机械）** Observation.media 的精确 metadata key 映射（`android.media.metadata.*`）没有被任何报告列全；仅影响改字段/取证，不影响行为结论（可在 F/D 原表回查）。

**root 最终裁决**：① 定时器按 A/X/Y：首 30s/45s；稳态默认 60/60min（配置 <60 全钳 60）；② 数字按 Y §1.1：TAIL 2,948 / 空 LIVE 77 / main 485,342cp-485,594UTF16 / extract 485,690cp-485,942 / H5 183 标题、91,156 码点；③ `PlayStats` 同 companion key；④ V7 采用本报告 §4 的严格表，并同时保留 X 的字面计数 10/3/7；⑤ "聊天页该推还得推" 不作为确认的未落项，标解释争议；⑥ 清空"保留 last*"仅顶层，gate 内 lastKey/lastBlockReason 等随 gate 重置被清；⑦ X/Y 未解决歧义只保留这些：V7 计数口径、"聊天页该推"语义、`[最近]` 检索命中的纯静态（无 track_change 抓包）、60min 动态未复现。**其余核心事实 A–G 与 X/Y 互相收敛，无未决矛盾。**

**本次复审的最终覆盖签字**：H5 183/183 标题有 ledger；18/18 Java 文件、82 dex 类、215 方法、11 工具、10 source、7 JSONL、21 State 顶层键、15 UI id、9 权限、3 组件、V7-01..20 全部有归属；剩余未知 = §8 列表（真机/高版本/真实 API/媒体/传感器/并发/长稳）。**没有已知的"整块机制遗漏"；有一批已确认的旧报告错误、设计未落项与运行语义 caveat，均已在此列明。**

---

## 12. 附录与阅读顺序

1. 本报告（结论/矩阵/勘误）。
2. `复审/分报告/E_H5全章节对照.md` §2.2（183 标题 ledger）+ §2.6（未落/旧口径）。
3. `复审/分报告/F_全类全入口清单.md`（全类/全方法/全 UI/全常量；覆盖证明）。
4. `复审/分报告/A` / `B` / `C` / `D`（域细节 + 行号；含未验证清单）。
5. `复审/分报告/G_报告复核与勘误.md`（逐条核账/沙箱证据）。
6. `复审/分报告/X_交叉复核_核心事实.md`、`Y_完整性交叉复核.md`（二轮复核）。
7. `复审/root_notes.md`、`复审/README_复审手册.md`、`复审/H5_全量文字版.md`、`复审/H5_sections.json`、`复审/APK_类与方法清单.md`、`复审/scripts/`。
8. 原始：`D:\wcheat\...\H5(1).html`、`D:\r3tmp\zeren-apk-read\`（APK/JADX/apktool/prompt）、`D:\r3tmp\zeren-sandbox\requests\`（19 请求/响应/index）。
