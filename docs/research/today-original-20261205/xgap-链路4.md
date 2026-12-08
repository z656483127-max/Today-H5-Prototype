# 交叉复核：链路 4（任务调度与重试）"差距大"结论

> 复核对象：`C:/todaycap/audit-链路3-4.md` 链路 4 的 5 条"差距=大"（4.1/4.2/4.3/4.6/4.8）
> 方式：**只读**。原报告用「08_L5/L6 SPEC 原文 + taskWorker/sqlite/taskStatus 代码行号」；本次换独立路径：
> ① **Today 1.28 本机安装包解包产物**（zod API 契约 + 实时事件字典，实机产物级）；
> ② **我们仓库的冻结测试断言** 与**全仓 grep**（验证"无/缺"结论是否只在三文件成立）。
> 时间：2026-12-05，未改任何代码/配置。

## 0. 独立证据源
- T1 `C:\todaycap\desktop-1.28.0\prod-extract\apps\web\.next\server\chunks\ssr\packages_api-client_src_generated_zod_gen_ts_0eqa0pq272kiz._.js`（下称 zod_gen）
- T3 `...\ssr\packages_realtime-contract_src_socket_0gk0jm4j3r1n-._.js`（事件名字典）
- W：`server/store/taskStatus.js`、`server/store/sqlite.js`、`server/store/task-mech.test.mjs`、`server/tomorrow/taskWorker*.test.mjs`、`server/tomorrow/automationState.js`、`automationScheduler.js`、`app/(shell)/routines/page.jsx`
- 截图：`C:\todaycap\shots\live-app\02-tasks.png`（实机任务页）

## 1. 逐条结论（5 条）

| 编号 | 原结论 | 本次独立路径与发现 | 判定 |
|---|---|---|---|
| 4.1 任务状态机 | 大：Today 8 态（queued/pending/planning/running/pending_user_answer/completed/failed/stopped）；我方 5 态（queued/running/succeeded/failed/needs_reconciliation） | **一致（补强）**。zod_gen 中**两处**独立出现 Today 1.28 的 `taskStatus` 枚举，均精确为 8 值：`["queued","pending","planning","running","pending_user_answer","completed","failed","stopped"]`（任务状态对象 + 事件载荷各一处）。我方：`server/store/taskStatus.js:3` 5 态常量、`:5-11` 白名单、`sqlite.js:75-76` 导出、`:544-546 finishRun` 只允许 running→succeeded/failed/queued/needs_reconciliation；测试断言 `task-mech.test.mjs:146` `assert.deepEqual(TASK_EXECUTION_STATUSES, ['queued','running','succeeded','failed','needs_reconciliation'])`、`:147` "对账态无出边"。 | **一致** |
| 4.2 调度类型 | 大：Today `schedule` 两种 cron/once（含 timezone/displayText）；我方 taskWorker 无时间触发 | **一致（方向），但"无"需注明范围**。zod_gen 精确确认 Today 1.28：`{type:"cron",cron,crons?,timezone,displayText,dailyMulti?}` 与 `{type:"once",executeAt,timezone,displayText}`（另有创建接口 `schedule` + `notifyPolicy:["always","if_action"]`）。实机 02-tasks.png 确认「定时任务 / + 创建定时任务 / 为你推荐（7 模板）」。我方：**taskWorker 确无时间触发**；但**全仓 grep 发现仓库另有 automation 排期层**：`automationState.js:48-63 occurrenceOf` 支持 `once(executeAt)` 与 `daily(HH:MM)`，`automationScheduler.js:14-57 dueAutomations/fireAutomation`，`app/(shell)/routines/page.jsx` 渲染样例（数据来自 `/api/automations*` 的**捕获 fixture 镜像**，route 只读 JSON）。→ 缺 cron 表达式、timezone、displayText、任务级创建接口与真实创建入口，**"大"仍成立**；但不能说"完全没有任何时间触发"。 | **一致（附范围修正）** |
| 4.3 任务触发来源 | 大：Today `task_recommendations.ready.v1` 事件 + 7 个「为你推荐」模板；我方无 | **一致（补强）**。T3 事件字典精确含 `task.recommendations.readyV1: "task_recommendations.ready.v1"`；02-tasks.png 实拍 7 个模板（每日优先事项简报/邮件今日速览/待回复事项检查/今日会议准备/每周项目进展汇总/截止事项提前检查/未完成事项跟进）。我方：**无推荐事件、无生成逻辑**；仅 `app/api/ongoing-recommendations/route.js:7-9` 读 `server/fixtures/ongoing-recommendations.json`（EVIDENCE:A 捕获镜像），`/api/automations/templates` 同样读 fixture → 展示镜像，非实现。 | **一致（附"fixture 镜像"说明）** |
| 4.6 重试上限 | 大：Today 无证据；我方 `maxAttempts` 默认 3、达上限 failed | **无法独立对照（评级依据不足）**。Today 1.28 客户端产物 grep `maxAttempts` **0 命中**（只有错误包络 `retryAfterMs/retry_after_ms`，属 4.5 的重试信号），无法证明 Today 有/没有重试上限。我方已确认：`taskWorker.js:17 maxAttempts=3`、`:115-125` 达上限 → failed(exhausted)；测试 `taskWorker-maxattempts-gate.test.mjs:25-49` 断言 attempt=3 后不再认领、结算 failed。→ "大"是**自建增强与 Today 无对照项的比较**，既不能证实也不能证伪；建议口径改为"自建机制，Today 侧无证据"。 | **待核（不是证据冲突，是评级口径问题）** |
| 4.8 执行环境（云微沙箱） | 大：Today 云端 microsandbox + daemon/envd/技能目录/浏览器栈；我方 Node 进程内 handler | **部分一致（方向成立，细节待核）**。zod_gen 独立确认 Today 1.28 **客户端存在云沙箱控制面契约**：`{sandboxKey, lane, userId, spec:{desiredState:"active"|"stopped", runtimeProfile}, status:{phase:["Provisioning","Ready","Terminating","Terminated"], sandboxInstanceId, runtimeSessionId, runtime:{provider,region,agentRuntimeArn,qualifier,template,apiEndpoint}}}` → "任务在云端沙箱/AgentRuntime 执行"有实机产物级佐证。L6 取证中的细节（microsandbox 6 组件、envd 23MB、34+34 技能目录、Chromium+Xvfb 双栈、`/tmp/task-agent-runs`）属**服务端**产物，本机 1.28 安装包内无 `microsandbox/envd` 文件，**无法独立复核**。我方：`taskWorker.js:103 result = handler(t,{signal,guard})` 在 Node 进程内直接执行，无隔离/沙箱。 | **部分一致（方向一致；L6 细节待核）** |

小计：**3 条保留（4.1/4.2/4.3；后两条需附范围说明），1 条部分一致（4.8），1 条无法对照（4.6）。**

## 2. 对不上/需要修正的点

1. **4.2/4.3 的"无"只在整个仓库范围内才成立一半**：原报告证据列已写"本三文件内"，但 §3 一句话把链路 4 概括成"我们是 5 态 + 认领租约 + Node handler"，**漏掉了仓库里的 automation 排期层与多个 fixture 镜像页**。独立复核确认：automation 有 once/daily 排期 + notifyPolicy + 日上限，routines/automations 页读捕获 fixture；但**没有** Today 的 cron 表达式/timezone/displayText、没有任务创建入口、没有推荐生成。建议结论保留"大"，措辞改为"缺 cron/时区/展示文案与创建面，另有 once/daily 内部排期与只读镜像页"。
2. **4.6 "大"不可独立验证**：Today 侧无证据 → 不是"差距大"而是"无对照的自建差异"。建议改置信度/口径，或不做"差距"表述。
3. **4.8 L6 细节无法复核**：云端沙箱方向有 1.28 客户端契约佐证，但 microsandbox 组件清单/镜像大小为服务端取证，本次只读本机无法验证；保留"大"但细节标"待核"。
4. 顺带发现：`server/store/sqlite.js:546` 注释写"**8 状态机**封口"，实际枚举为 5 态（`TASK_EXECUTION_STATUSES`）——注释与实现不一致（不影响结论，建议顺手修注释）。

## 3. 未覆盖
- Today 服务端任务调度器/重试策略：客户端产物不可见，未抓包、未实测。
- 4.4 租约/fencing、4.5 退避、4.7 对账、4.9 留痕、4.10 停止语义、4.11 边界口径等**非"大"项本报告未逐条复核**（4.5 顺带确认 Today 错误包络 `retryAfterMs` 在 1.28 zod_gen 中存在，与我方 `RateLimit/retryAfterMs` 实现同域）。
