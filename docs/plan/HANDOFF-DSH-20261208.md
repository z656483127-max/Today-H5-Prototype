# 交接给 DSH（2026-12-08，cc 额度用尽前）

master @ 本文件所在提交。cc 回来后从 A2 接着做；以下 DSH 可先推进。

## 1. 已完成（不用动）
调度内核、角色收敛为 4 个、单次抽取、后台任务（任务执行者）——见 AGENT-ROLES §7–§9；工程总清单 ENGINEERING-LIST-20261208.md。
门禁：p5 3526 过 / 1 Windows 专用跳过；archtest 20/20；隔离 unchanged；TCK 0 问题。

## 2. DSH 现在可做（按优先级）
1. #14 后台任务线上开（开关 `TOMORROW_AGENT_TASKS=1` 进 runtime-switches 并同步其测试；线上跑 `evals/agents/run-task-agent-eval.mjs --k=2`、`run-delegate-eval.mjs --k=2`，结果写 AGENT-ROLES §9.2）。
2. #12 预算闸接内核（`setBudgetGate`，含 task.run）。
3. A1 主控思考 vs 不思考（R1/R2）。
4. C0 存储盘点：线上 data/ 下每个 JSON 域文件体积、行数、近 7 天增长，填表发 cc。
5. B0 漏召回归因：R1/R2 挂题逐条标「零词面重合 / 多跳 / 其它」。
6. #13 补报 R2 加干草堆那一版。

## 3. A2 主控主动开口·影子（cc 未开工，设计已定，DSH 不必做）
- 入口：推送巡检 `app/api/tomorrow/push/tick/route.js`（内核 proactive.push）现有规则判断旁，新增 `chat.proactive` 角色任务（roleModel 已登记，stage planned）的模型判断；内核新作业 `proactive.shadow`（model:true，writes none）。
- 输入：到期/临期任务、最近对话摘要、后台任务完成未读、静默时段与频率上限（硬约束仍由规则决定，模型只判断「值不值得说、说什么」）。
- 只写影子日志（模型判断 vs 规则判断 vs 实际是否发），不发送；开关默认关。
- 测评 `evals/agents/run-proactive-eval.mjs`：情境集（到期提醒、刚聊完、深夜、说过别打扰、后台任务完成、无事可说）比命中率与打扰率；模型更好才进 A3。

## 4. 注意
- 任何改动：自己分支 → 合最新 master → 四道门禁 → 合回 master。
- 测评前查 DeepSeek 余额。
