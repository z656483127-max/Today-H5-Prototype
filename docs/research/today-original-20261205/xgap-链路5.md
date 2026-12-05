# xgap-链路5 · "差距大"结论独立交叉验证

> 时间：2026-12-05 13:2x（本地 -08:00）
> 被验报告：`C:/todaycap/audit-链路5-6.md` §1 链路5 的"大"5 项：**5.3 判断管道、5.5 plannedRelay、5.7 微信渠道、5.9 实时通道、5.11 入会提醒**（§3 汇总"大 5"）。
> 验证性质：**只读交叉验证**。独立路径 = **实机截图**（`C:/todaycap/shots/live-app/`，today-page 有无投递态标记、16-channels、17-notify）+ **我们 deliveryStates / pushGuardian 测试断言** + **3803 运行时 feed/push 行为**；不沿用审计的"SPEC 行号 + 静态读码"单一路径。

## 0. 结论

| 审计"差距大"项 | 独立路径结论 |
|---|---|
| 5.3 判断管道 | **一致**（我方推送链确无 L1 判断管道：测试装配+import 图+运行态均证实；Today 侧 7 源仍为 SPEC 单一来源） |
| 5.5 plannedRelay（中继） | **一致**（全仓 grep 0；实际 payload 固定串+taskId；运行态 feed 无 relay 对象） |
| 5.7 微信渠道 | **一致**（实机截图证实 Today 微信主动消息渠道；我方仅 Web Push + 只读 fixture，且默认未配置） |
| 5.9 实时通道 | **部分一致**（运行入口无通知事件 WS 面；700ms/55s 频率未运行时计时） |
| 5.11 入会提醒 | **一致**（实机截图证实 Today 有；我方 server/tomorrow grep 无实现） |

**对不上：0 条证据级。** 有 **1 处跨报告表述冲突**：链路5 5.3 写"无 router/置信度、无重要性二分类"，而链路2 #4/#5/#7 写"router/admission 已有（默认关）、importance 二元已实现"——独立证据（repo `router.js` 存在、运行时 `/candidates` 404）表明**代码在、运行时未接**；"大"结论在"运行时能力"口径下成立，但字面"无"不准确，建议改写。另 1 处跨报告判级分歧（九态：链路2 #13=大 vs 链路5 5.4=小），见 §3。

## 1. 独立验证环境

- 仓库 HEAD `b506dbd`；运行实例 3803（PID 43368），`server-3803.js`/`pushGuardian.js`/`deliveryStates.js` 与仓库**字节一致**（SHA256 见 `xgap-链路1.md` §1）。
- 运行态：`/api/health?detail=1` → `MANAGE_BYPASS=false`、`schedulerEnabled=true`；`beta05` 会话 feed 7 卡。
- 截图目录：`C:\todaycap\shots\live-app\`（22 张，含 `04-today-page.png`、`04-today.png`、`16-channels.png`、`17-notify.png`）。

## 2. 逐条核验

### 2.1 5.3 推送判断管道（大）→ 一致（我方侧独立复核；Today 侧仍 SPEC）

**独立证据 A：测试装配路径（断言我方推送链的输入是什么）**
- `server/tomorrow/push-production-chain.test.mjs`：真实 push/tick handler + owner SQLite + Run/worker 结果 + 加密 Web Push，只有最后传输被替换。其 `seed()`（约 L51-77）流程是：`acceptRun → confirmRun → task.dueAt=now-1s → guardianTick → Web Push`——**输入是执行 Run/任务，不是 7 源候选/23 字段事件**。
- 同测试 `beforeEach` 显式设 `TOMORROW_CANDIDATE_PIPELINE_ENABLED='0'`（证明该测试覆盖的是"无候选管线"的生产路径）。

**独立证据 B：import 图（判断管道组件是否在推送链上）**
- `pushCandidates.js` imports：`brakePolicy / pushService / proactiveScheduler`。
- `pushGuardian.js` imports：`conditionEngine / brakePolicy / pushService / pushCandidates / ownerStore / guardianQuota / events.state`。
- `brakePolicy.js` imports：`reportPolicy / brake / notificationScreen / notificationHold / readModels/pushInputs`。
- 在上述三个文件 grep `admission|router|importance` → **0 命中** → 推送链**没有**接 L1 准入/路由/重要度分类。
- 对照：L1 代码本身存在（`server/tomorrow/admission.js`、`router.js`），但运行时 `GET /api/tomorrow/candidates`（带会话）→ 404 `authn.route_unavailable`（`TOMORROW_CANDIDATE_PIPELINE_ENABLED!=='1'`）→ 未接、未开。

**独立证据 C：Today 侧（限制）**
- "Today 7 源→候选→router→importance→act 9 态→relay"来自 SPEC/08_L5 §3.1（②），实机截图只可见入口/卡片，**看不到后端管道**；本轮未取得新的 Today 运行证据。故 Today 侧维持审计口径（单一来源），不冒充独立复核。

- 判定：**一致**（"我方推送链缺判断管道"被测试装配+import 图+运行态三方证实；Today 侧维持原证据等级）。

### 2.2 5.5 plannedRelay（大）→ 一致

**独立证据 A：实机截图（today-page 有无投递态/中继标记）**
- `04-today-page.png`（1397×979）：右栏 Today 页 = "昨天·早间简报"批次分组 + "内容偏好设置"条 + 简报卡片（"产品页"/"命名与定位"）；`04-today.png` 同属 Today 页。可见的是**批次/卡片**，**没有** push/pending/suppressed 等投递态标签，也没有 relay 标题/正文/visibleMessages 字段——这些是服务端字段，截图不可见。
- 结论：截图**不能**证实或证伪 relay 管道；只能证明 Today 前端呈现是"批次+卡片"，与审计"截图只证明入口/结果可见"的边界一致。

**独立证据 B：代码与测试（中继对象是否存在）**
- 全仓 `server/app/lib` grep `plannedRelay|visibleMessages|quarantineCode` → **0 命中**（与审计一致，本轮用运行态代码树复核）。
- 实际推送 payload 是固定串：`pushGuardian.js:230` 与 `app/api/tomorrow/push/route.js:110` 均为 `payload:{title:'Tomorrow 提醒', body:'有一件事现在该推给你：'+taskId}`；测试 `ds-p1-push-dedup.test.mjs:88` 断言 payload 形状。
- 运行态 feed 顶层/item 无 `relay/delivery/visibleMessages` 字段（beta05 实测，见 `xgap-链路2.md` §2.1）。
- 判定：**一致**（高；"无 relay 对象、无正文/时间、无可见消息集合、无规划vs实际差异"成立）。

### 2.3 5.7 微信渠道（大）→ 一致

**独立证据 A：实机截图（Today 侧）**
- `16-channels.png`：设置→连接聊天工具；"默认聊天工具 = 微信"；页面文案"**主动消息也会在这里推送给你**"；"已连接：微信（在微信中与 yeezy 聊天）" → Today 确实有**微信主动消息渠道**（与审计 ①16-channels 一致）。

**独立证据 B：我们仓库/环境（我方侧）**
- `app/api/channels/route.js:8-11` 与 `app/api/channels/wechat/status/route.js:7-10` 都是**只读 fixture**（"EVIDENCE: A 实测响应只读镜像"），不构成实现。
- 推送实现只有 Web Push（VAPID）；`pushService.js:53-55` `vapidKeysFromEnv` 在缺 `PUSH_VAPID_PRIVATE` 时返回 `{ok:false, reason:'missing PUSH_VAPID_PRIVATE'}` → 路由层 503 `push.unconfigured`（测试断言：`push-production-chain.test.mjs:227`、`pushService.test.mjs:106`）。
- 两份 `.env.local`（仓库 + demo-acceptance）grep `VAPID` → **0 命中** → 默认未配置。
- 判定：**一致**（高；Today 有微信渠道、我方只有浏览器 Push 且默认未配置）。

### 2.4 5.9 实时事件与轮询（大）→ 部分一致

- 独立路径（部分）：运行入口 `server-3803.js` 的 WebSocket upgrade 只处理 `/api/voice/ws`（`:65-101`，转发语音桥）；**没有通知事件 WS 面**；推送守护是 300s 一次的内部 HTTP tick（`:107-121`），启动日志"推送守护：每 300s tick（GUARDIAN_TOKEN 已配）"实证。
- 未复核：Today 侧"44 条 WS 事件 / 700ms 轮询"来自取证文档（②/指定文档）；我方 H5 55s 轮询（tomorrow.html 静态行）本轮未跑前端计时 → **部分一致**（方向一致：无事件推送面；频率未实测）。
- 判定：部分。

### 2.5 5.11 入会提醒（大）→ 一致

- 独立证据 A：实机截图 `17-notify.png`：通知页仅 2 个开关——"消息通知"与"**入会提醒**（检测到会议时显示通知）" → Today 侧确有此功能。
- 独立证据 B：我方 `server/tomorrow` 全量 grep `入会|会议提醒|meetingReminder|meeting-reminder` → **0 命中** → 无实现。
- 判定：**一致**（高，我方结论限 server/tomorrow 面）。

### 2.6 顺带复核 5.4 九态（审计判"小"）→ 一致

- 测试断言：`server/tomorrow/deliveryStates.test.mjs` 断言 9 态枚举/标签、合法转移表全边、非法转移 fail-closed、幂等自转移、终态/对账态；`mapDecisionToState` 四态→九态（give_brief→push_reform、skip→no_delivery）。
- 运行态：feed 只产生 push/pending/deferred_dnd/suppressed（beta05 实测 pending×3/suppressed×4；judge 测试另有 push/deferred_dnd 断言），`no_delivery/quarantined/canceled/not_run` 无生产点。
- 与审计"小（枚举/UI 对齐；真实推送路径只产 sent/skipped）"一致；但"feed 端语义投影错误"应与链路2 #13 合并看（见 §3 分歧 b）。
- 判定：一致。

## 3. 对不上 / 分歧

1. **无证据级对不上条目。**
2. **跨报告表述冲突（建议改写，本轮判"表述分歧"而非"证据错误"）**：
   - `audit-链路5-6.md` 5.3 写"**无 7 源、无 router/置信度、无重要性二分类、无候选证据链对象**"。
   - `audit-链路2.md` #4/#5/#7 写"`router.js` 三路已有（默认关）、`admission.js` 已有、importance 二元已实现"。
   - 独立证据：`server/tomorrow/router.js`/`admission.js` 存在；运行时 `/api/tomorrow/candidates` 404（管线未开）；feed 运行态 `judgment.importance` 存在但二元。
   - 准确口径应为："**推送路径未接 L1 判断管线；L1 代码存在但默认关闭**"。按运行态能力判"大"成立；按"全仓无 router"字面不成立。链路2 同口径（已有但未接）才是可复核的写法。
3. **跨报告判级分歧**：同一"九态"事实，链路2 #13 判**大**、链路5 5.4 判**小**。独立证据支持两个面向：状态机/枚举层齐全（小），L3→L4 投影与生产点缺失/错义（大）。建议汇总时注明分层，避免"九态差距大/小"自相矛盾。
4. **截图路径的边界**：today-page 无投递态标记——这既不能证明 Today "没有 9 态"（服务端字段本就不上屏），也不能证明其 relay 实现；只能用于验证 5.7/5.11 这类**上屏**事实。审计已声明该边界，本轮复核确认。

## 4. 覆盖边界

- Today 侧 7 源/9 态/relay/700ms 轮询均为 SPEC/取证文档来源，无新增实机抓包；本报告对 Today 侧的"独立"仅限"换原文出处/截图"，不是新的运行观测。
- 未复核 5.1/5.2/5.6/5.8/5.10（非"大"项/不在指定路径）；5.9 频率未实测。
- 关键机器事实（可复核）：
  - `16-channels.png`：默认聊天工具=微信、主动消息文案、微信已连接；`17-notify.png`：消息通知+入会提醒两开关；`04-today-page.png`：批次/卡片、无投递态标记。
  - `pushGuardian.js:230` / `push/route.js:110`：payload `title:'Tomorrow 提醒', body:'有一件事现在该推给你：'+taskId`。
  - 全仓 grep `plannedRelay|visibleMessages|quarantineCode`=0；`server/tomorrow` grep 入会/会议提醒=0；两份 `.env.local` 无 VAPID。
  - 运行实例 `/api/health?detail=1`：MANAGE_BYPASS=false；`server-3803.js` WS 仅 `/api/voice/ws`。
