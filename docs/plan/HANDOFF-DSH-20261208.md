# 交接给 DSH（2026-12-08，cc 额度用尽前）

> **最新全量交接见 `HANDOFF-DSH-FULL-20261208.md`**（本文件保留为分项细节）。

master @ 本文件所在提交。A2 已完成；cc 回来后从 A3/B0/C1 接着做；以下 DSH 可先推进。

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

## 3. A2 主控主动开口·影子（已完成，cc 2026-12-08）
- 代码：`readModels/proactiveShadow.js`（主控模型判「该不该主动说、说什么」+ 影子日志）、`application/proactiveShadow.js`（编排）；推送巡检每人一轮后经内核 `proactive.shadow` 作业判一次，**只写日志 `proactive-shadow.json`，不发送**；开关 `TOMORROW_PROACTIVE_SHADOW=1`（默认关）。硬约束（同意、静默时段、频率）仍由规则管。注销清除已登记该域。
- 测评 `evals/agents/run-proactive-eval.mjs`（9 个情境 k=2）：**模型 18/18，规则基线 5/9，不该说却说 0**。规则错在：后台任务完成不会说、他口头要提醒不会说、他刚说办完/刚提醒过还会再说。
- **DSH 请做（A3 前置）**：部署开关打开 `TOMORROW_PROACTIVE_SHADOW=1` 跑一周，每天看 `proactive-shadow.json` 里 model.speak 与 rule.sent 不一致的条目，抽 30 条人工判谁对，结果写回本节。模型对的明显多 → cc 做 A3（模型接管、规则留作硬约束）。

## 3b. A4 检查员·只记录（已完成第一版，cc 2026-12-08）
- 后台任务成功交卷后，经内核 `verify.check` 作业抽查一次「报告里的事实有没有工具真实拿到的材料支撑」，写 `verifier-log.json`，**不拦截、不改结果**；开关 `TOMORROW_VERIFIER=1`（默认关），注销清除已登记。
- 测评 `evals/agents/run-verifier-eval.mjs`（6 例 k=2）：12/12，误报 0，漏报 0（多编的人数、与材料矛盾的票价、错的年份届次都抓到；报告自己说明没核实的不算问题）。
- DSH：与后台任务一起开，线上看一周 `supported:false` 的条目人工复核。下一版再扩到主控回复与记忆写入。

## 4. 注意
- 任何改动：自己分支 → 合最新 master → 四道门禁 → 合回 master。
- 测评前查 DeepSeek 余额。

## 5. 复盘补强（cc 2026-12-08 晚）
- web-fetch 按 charset 解码（gbk/gb2312 站不再乱码）。
- 影子作业节流：没信号/输入没变不调模型，线上影子日志条数会明显少于「人数×每 5 分钟」，属正常；作业结果 `skipped: no_signal|unchanged`。
- B0/B1 向量测量工具已提交，等 DashScope key 再跑。详见 ENGINEERING-LIST「复盘」节。

## 6. 图谱 B3/B4（cc 2026-12-08 晚）
- 新开关 `TOMORROW_RELATION_EXTRACT`（默认 0）：记忆维护同一次调用里抽「身边的人 + 关系叫法」写图谱；检索按名字/叫法 1 跳带出相关事实。
- 测评：`node evals/agents/run-relation-eval.mjs --k=2` → 32/32、误连 0、1 跳 3/3（基线 0/3）。
- 请 DSH：开开关跑 R1/R2 确认不退 → 线上开；看一周关系页自动长出的人是否靠谱。详见 ENGINEERING-LIST「B0 归因结论 + B3/B4 落地」。
