# 七刀链路严谨对照表（Today vs Tomorrow）

> 证据规则：①Today 实机取证（`C:\todaycap\shots\live-app\` 截图/抓包/日志）②SPEC/REVIEW 原文（`_交付包/01_规格文档/`、`原版机制取证/`，标文件名+章节）③我们仓库 `File:Line`。无来源标【推测】。
> 方法：4 agent 首轮审计 + 2 agent 独立路径交叉验证（差距大必换路径）。HEAD `b506dbd`，未改代码。

## 一、总表（七刀 × 六链路）

| 链路环节 | Today 行为 | 我们现状 | 差距 | 证据 | 置信度 |
|---|---|---|---|---|---|
| **①采集→入库**：源注册 | 7 源固定（connector/news/open/life_options/deep_work/explorer/legacy_outreach），pipelineVersion v5 | 14 源注册（h5 8/mock 1/native 5 预留）`server/tomorrow/collect/collector.js:9-27` | 中 | ②`08_L5_接口层.html §03.1`；③`collector.js:9-27` | 高 |
| ①采集→入库：单源执行 | 每源一次 sourceRuns（taskId/traceId/iterations/toolCalls/candidatesFound/outcomeSummary 六字段） | 无 sourceRuns 概念；仅今日计数探针 `h5Sources.js:27-70`（默认关） | **大** | ②`08_L5 §03.2`；③`h5Sources.js:27-70`；交叉验证：`collect/status` 实测 todayTotal=0，`runCollectTypes` 零调用 | 高 |
| ①采集→入库：候选结构 | fact≤32768 字 + evidences≤100 条（statement/source/ref/url/occurredAt）+ freshUntil + identityKey 去重 | 23 字段仅 ≈9/23 实现；无 evidences 数组、无 freshUntil | **大** | ②`08_L5 §03.2`+`11_L5b §5`；③`admission.js:16-25`；交叉验证：运行库 schema 复核 | 高 |
| ①采集→入库：落库 | 服务端真相源 + 本地 9 IndexedDB 镜像（按 userId 分库、删除 500/2000/8000ms 重试） | SQLite 单库 47 表（无 IDB 镜像）；删除无分分级重试 | 中 | ②`10_L7_数据层.html`；③`server/store/sqlite.js`；交叉验证：无浏览器 IDB 取证【部分】 | 中 |
| **②判断→Feed**：路由 | router 三路 fast/queue/refuse + reasonCode + confidence 0-1 | admission+router 三路已有（reasonCode/confidence）`server/tomorrow/judge/router.js:16-49`，**默认 opt-in 关闭** | 中 | ②`08_L5 §03.3`；③`router.js:16-49` | 高 |
| ②判断→Feed：重要度 | important/notImportant 二元 → selected/pendingImportant（含反向清单） | 重要度仅二元且只做形态修饰 `judge4.js:39-43,63-88`；无 pendingImportant/反向清单 | **大** | ②`08_L5 §03.3`+`15问 Q8`；③`judge4.js:39-88`；交叉验证：feed 运行 decisions=3 give_brief+4 skip | 高 |
| ②判断→Feed：裁决语义 | **9 态 actOutcome**（push/noDelivery/deferredDnd/suppressed/pending/quarantined/canceled/notRun/unknown）——判断"信息该不该投递" | **4 verdict**（keep/reform/defer/drop）——判断"任务保留/改造" `judge4.js:11,105`；judge4 注释明说"投递九态不在此层" | **大（语义级，不同轴）** | ②`08_L5 §03.4`+`15问 Q7/Q8`；③`judge4.js:11,105`+`decide.js:82-102`；交叉验证：两套映射测试锁定 | 高 |
| ②判断→Feed：排序 | importance→act→relay（plannedRelay 中继）；无独立"排序"概念 | decideFeed/rankFeed 排序 `decide.js`（give_now/give_brief 优先） | 中 | ②`08_L5 §03.4`；③`decide.js:82-102`+`application/feed.js` | 中 |
| **③生成→卡片**：载体 | TCK 6 文件包（format/integrity/manifest/widget.css/widget.mjs/widget.properties.css）+ SHA-384 寻址 + Shadow DOM | schemaV2 五层 JSON 卡（`card-v2-renderer.js`）+ SHA-384 受控产物下载 | **大（载体不同）** | ②`07_L4_TCK卡片呈现层.html §01-03`+38 卡片包实测（6 文件结构）；③`card-v2-renderer.js` | 高 |
| **④存储→记忆**：机制 | Markdown 外存 + 凌晨 3 点夜间批量重建（build_up_memory）+ full/lean 注入 | memory.json 候选→确认两段 + nightlyRuns 夜间 + inject 三桶 `inject.js:9-15,124-180` | 小（同构） | ②`15问 Q4`+`02_V2 §8.3`；③`inject.js:9-180`；交叉验证：注入结构逐条对上 | 高 |
| ④存储→记忆：数据层 | 9 IndexedDB 库 + 7 表 + 8 版本迁移 | SQLite 47 表（自创 schema） | 中 | ②`10_L7`；③`server/store/sqlite.js` | 中 |
| **⑤管理→反馈** | feedback 双阶段三维 | 四类反馈+report 异步恢复 | 小-中 | ②`11_L5b §5.11`；③`feedback.js` | 中 |
| **⑥管理→任务**：状态机 | 8 态（含 planning/pending_user_answer/stopped） | 5 态（queued/running/succeeded/failed/needs_reconciliation）`sqlite.js TASK_EXECUTION_STATUSES` | **大** | ②`08_L5 §11`+1.28 asar wire 产物；③`sqlite.js`状态机；交叉验证：task-mech 测试断言 | 高 |
| ⑥管理→任务：定时 | cron/once 定时任务 | routines（含 nextRunAt 调度）+ 60s tick 驱动 | 小 | ②`08_L5 §11.1`；③`routines/service.js`+`driver.js` | 高 |
| ⑥管理→任务：重试 | Today 无 maxAttempts 证据【推测】 | 指数退避+jitter+maxAttempts=3+needs_reconciliation 不重试 `taskWorker.js` | 无法对比 | ③`taskWorker.js`；②无出处【推测】 | 低（Today 侧） |
| **⑦呈现→聊天**：协议 | 消息 part 5 种；**发送侧无 tool-call/tool-result**（响应侧 canonical 含 turn/toolCalls 轨迹）；工具在远端 agent | 自建回填 assistant{tool_calls}+tool{tool_call_id}；max_turns=3；handoff（双开关默认关）`reply.js` | **大（自建协议）** | ②`11_第五轮§四`+1.28 asar canonical；③`reply.js:204-233`；**分歧①** | 中（分歧） |
| ⑦呈现→聊天：流式 | 完整快照+客户端报增量（伪流式） | 先 complete 全文→8 字/8ms 分片 `reply.js:797-804` | 小 | ②`11_第五轮§五`；③`reply.js:797-804`；交叉验证：观感一致 | 高 |
| ⑦呈现→聊天：时间边界 | 单次回复 30 分钟、空闲 90 秒断流（**第三方 magpie 常量**，1.28 产物无对应常量） | 90s provider 超时 `llm.js:204` | 中（有分歧） | ②`13_边界值§六`；③`llm.js:204`；**分歧③** | 中（分歧） |
| **⑦呈现→推送** | 9 态投递 + brake/consent/日上限5条/90分钟间隔 + notifyPolicy(always/if_action) + plannedRelay 正文16KB + delivery 回执 + 微信渠道 + 700ms 轮询 | deliveryStates/automationState/pushGuardian 已对齐（`deliveryStates.js:27-37`/`automationState.js:6`/`pushGuardian.js:22-24`）；缺 plannedRelay 正文/delivery 回执/微信渠道/700ms 轮询；推送正文固定串+taskId（`push/route.js:110`） | **大（5 项缺）** | ②`08_L5`+实机截图（微信=默认聊天工具/主动消息推送/入会提醒）；③`pushGuardian.js:22-24`+`push/route.js:110` | 高 |
| **⑧计费与配额** | 13 套餐/14 访问阶段/microUSD/8 类计量/22 定价面/1-16× 倍率/402 QUOTA | "元/token 成本账 + 3 计费维度 + 预占对账（自建）"；计费默认关 `billingLedger.js:47-49`；订阅/用量页=捕获 fixture 镜像 `pricing-status/route.js:8-10` | **大（10 项缺）** | ②`11_L5b`+`16_台账`+实机 `12-usage.png`（88% left/已用12%/重置0次 精确互证）；③`billingLedger.js:47-49`+`pricing-status/route.js:8-10` | 高（缺口）中（Today 定价面） |
| ⑧计费与配额：门禁 | 倍率 1/4/5/8/16× | 429 门禁（rateLimit）`billing.test.mjs:307` 断言 | 中 | ②`13_边界值`；③测试断言 | 中 |

## 二、对不上的（单独列出，不强行下结论）

```
分歧①（链路3 协议）：审计说"Today 消息面无 tool-call"过宽——
  1.28 响应侧 canonical 消息【含 turn/toolCalls 轨迹】，仅发送侧无 tool-call/tool-result
  → 我们"自建回填协议"的差距应从"大"降为"中"（响应侧有轨迹可对齐）
  → 待核：1.28 asar 的 turn/toolCalls 具体结构

分歧②（链路6 计量）：6.4 计量类别审计评级"中"，任务摘要写"大"——
  依据：8 类用量 key 在 1.28 产物证实；我方 4 类计量是有意的裁剪还是缺漏【待核】

分歧③（链路3 时间边界）：Today"30 分钟/90 秒"仅【第三方 magpie 常量】，
  1.28 产物无对应常量 → Today 侧置信度低，差距评级"中"是保守值

分歧④（链路4 重试）：Today 无 maxAttempts 证据 → 评级"大"不可证伪，
  按规则标【推测】不计入"已确认"差距
```

## 三、差距分布（按评级）

```
大（7 项）：采集 sourceRuns / 候选结构 23 字段 / 判断重要度 pendingImportant /
  判断 9 态 vs 4 verdict（语义级）/ 卡片载体 TCK / 任务 8 态 / 推送 5 项缺 / 计费 10 项缺
中（8 项）：采集源数 / 落库 IDB / 路由默认关 / Feed 排序 / 记忆数据层 / 反馈 /
  聊天时间边界 / 计费倍率门禁
小（4 项）：记忆机制（同构）/ 任务定时 / 聊天流式观感 / 管理反馈
无法对比（1 项）：任务重试（Today 无证据）
```

## 四、报告索引

```
C:/todaycap/audit-链路1.md      采集到入库（源/候选/落库）
C:/todaycap/audit-链路2.md      判断到 Feed（router/重要度/9态vs4verdict）
C:/todaycap/audit-链路3-4.md    聊天（协议/流式/工具循环/handoff）+ 任务（状态机/定时/重试）
C:/todaycap/audit-链路5-6.md    推送（9态/brake/relay/渠道）+ 计费（套餐/计量/倍率）
C:/todaycap/xgap-链路{1,2,5}.md  交叉验证（15 条差距大：10 一致/4 部分/1 未核/0 对不上）
C:/todaycap/xgap-链路{3,4,6}.md  交叉验证（20 条：13 一致/3 部分/4 无法独立复核/4 分歧）
```
