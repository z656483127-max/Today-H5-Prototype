# 给 Claude 的梳理简报：原版全盘理解 + 六链路严谨对照

> 两轮产出：①Today 原版 481 文件逐字分析（架构/机制/功能）②七刀六链路严谨对照（差距+分歧）。
> 全部结论带证据（实机取证/SPEC 原文/仓库行号），无来源标【推测】。未改代码。

## 一、材料入口（你能自己读的原始材料）

```
交付包（481 文件/16.7MB，D:\wcheat\extract\交付包\_交付包\）：
  01_规格文档 20 份（L0-L7 七层 + L5b/c/d 契约 + 复盘）
  02_核心数据 22 个（all_classes 2812/all_components 1054/all_enums 242/api_full 141/i18n 1775）
  03_卡片参考 38 个 TCK 卡片包（6 文件结构实测）
  04_业务源码 207 个（81 页面模块 + 126 UI chunk）
原版机制取证（17 份，D:\wcheat\extract\原版机制取证\）
我们的分析报告（docs/research/today-original-20261205/ 已归档 20+ 份）
```

## 二、Today 真身（全盘理解的核心，写后端前必知）

```
双平面桌面 Agent：
【消息平面】五 part 消息结构；发送侧无 tool-call/tool-result（工具在远端 agent 内）
【设备平面】WS Invocation（设备侧工具调用，/ws?framesEnabled=false&ticket=）
判断管道：7 源（connector/news/open/life_options/deep_work/explorer/legacy_outreach）
  → sourceRuns → candidates（fact≤32768 + evidences≤100 带 statement/source/ref/url/occurredAt + freshUntil）
  → router 三路（fast/queue/refuse + reasonCode + confidence 0-1）
  → importance（important/notImportant → selected/pendingImportant）
  → act → relay（plannedRelay）
  → 9 态 actOutcome：push/noDelivery/deferredDnd/suppressed/pending/quarantined/canceled/notRun/unknown
记忆：Markdown 外存 + 凌晨 3 点夜间重建（build_up_memory）+ full/lean 注入可降级 + 超限标 truncated
TCK 卡片：6 文件包 + SHA-384 内容寻址（/api/widgets/v1/[hash]/bundle.tckb）+ Shadow DOM
数据：9 IndexedDB 库 + 7 表 + 8 迁移（客户端）；服务端 WebDAV
任务：8 态（含 planning/pending_user_answer/stopped）+ cron/once 定时 + 云端 microsandbox 执行
边界值：上下文 950KB 收/1000KB 报 400（官方 200k；截断头 60%+尾 40%）/附件 20MB/
  回复 30min（第三方常量待核）/空闲 90s/WS 8s/轮询 700ms/50 条/倍率 1-16×
```

## 三、六链路对照结论（我们 vs 原版，差距大 7 项）

| 差距大项 | 关键偏差 | 证据强度 |
|---|---|---|
| 采集 sourceRuns/候选 23 字段 | 我们 14 源无 sourceRuns；候选 23 字段仅 ≈9 实现、无 evidences/freshUntil | 高 |
| 判断重要度 pendingImportant | 我们重要度仅二元且只做形态修饰，无 selected/pendingImportant/反向清单 | 高 |
| **判断 9 态 vs 4 verdict** | **语义级不同轴**：原版判断"信息该不该投递"（9 态投递结果），我们判断"任务保留/改造"（keep/reform/defer/drop）；judge4 注释自认"投递九态不在此层" | 高（两套映射测试锁定） |
| 卡片载体 | TCK 代码包 vs 我们 schemaV2 JSON 卡（CARD-SCHEMA 明写"不能冒充"） | 高 |
| 任务 8 态 vs 5 态 | 我们缺 planning/pending_user_answer/stopped | 高（1.28 asar 双重） |
| 推送 5 项缺 | plannedRelay 正文 16KB/delivery 回执/微信渠道/700ms 轮询/推送正文固定串 | 高 |
| 计费 10 项缺 | 13 套餐/14 阶段/microUSD/8 类计量/22 定价面/1-16×倍率（12-usage.png 精确互证） | 高 |

## 四、4 处分歧（对不上的，单独列出，不要强行定论）

```
① 协议层：原审计说"Today 消息面无 tool-call"过宽——1.28 响应侧 canonical【含 turn/toolCalls 轨迹】，
  仅发送侧无 → 我们"自建回填协议"的差距应从"大"降为"中"（待核 asar 的 turn/toolCalls 结构）
② 计量类别：我方 4 类计量是有意裁剪还是缺漏【待核】——8 类用量 key 在 1.28 产物证实
③ 时间边界：Today"30min/90s"仅第三方 magpie 常量（1.28 产物无对应）→ Today 侧置信度低
④ 任务重试：Today 无 maxAttempts 证据 → 评级"大"不可证伪，标【推测】不计入已确认
```

## 五、对你写后端的启示（重点）

```
① 判断层（最大偏差）：9 态是"投递结果状态机"，不是"内容裁决"——两者不冲突可并存：
   · 我们 keep/reform/defer/drop 管"任务内容怎么处理"
   · 9 态 push/noDelivery/deferredDnd/suppressed/... 管"投递结果怎么呈现"
   → 若要对齐：加一层"投递结果"维度（不是改掉 4 verdict，是补 9 态作为下游状态）
② 卡片：TCK 6 文件包是权威格式（38 包实测）——JSON 卡是 H5 降级，不要假装是 TCK
③ 任务 8 态：planning/pending_user_answer/stopped 是真实需求（等用户反馈的中间态）——
   我们 5 态缺这三个，状态机扩展需谨慎（冻结反例）
④ 边界值硬数据可直接用：200k 上下文/截断头60%尾40%/20MB 附件/700ms 轮询/1-16×倍率
⑤ 材料里的矛盾（10 源内+7 跨文件+22 算术 7 不过）引用前要自己核——尤其工具注册 PUT vs POST
⑥ 判断的是"信息"不是"人"；记忆不进上下文（Markdown 外存+夜间重建）——这是设计红线不是缺口
```

## 六、置信度总览

```
高置信（可放心对齐）：判断 9 态 / 卡片 TCK / 任务 8 态 / 计费缺口 / 采集 23 字段
中置信（需自己再核）：聊天时间边界 / 计量裁剪 / 记忆数据层 IDB
低置信（Today 侧无证据）：任务重试 / 部分定价面
```
