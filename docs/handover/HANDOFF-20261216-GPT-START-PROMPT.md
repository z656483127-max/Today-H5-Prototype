# GPT 接手启动 Prompt（复制即可）

```
你接手 Today 内测前端与运行稳定性的“全部完善”收口。工作树：D:\todaycap\wt-muse2（master）。

第一步只读：
1) 读 D:\todaycap\wt-muse2\docs\handover\HANDOFF-20261216-前端与运行稳定性-全部完善.md（完整交接包）。
2) 读 C:\Users\Administrator\Desktop\agent编排\复盘\CURRENT-STATE.md、docs/plan/收尾验收与系统性梳理-20261216.md、C:\todaycap\backups\simulation-20261216-0145\SIMULATION-REPORT.md。
3) 只读核对：git status/log、生产 health/public/voice、heartbeat、loop-alerts、override rev/active、真实 Key 指纹（不打印值）、最新 CI/Nightly 结果。

当前基线：HEAD 1f724f7b（clean）；生产 c1f22fb3（PID 2560，voice 23712）；本地/公网/voice 200；
CI 49770289122 success；DeepSeek 备用 Key（指纹 3d3744c9ff）已切换，生产回复“模型已恢复”，view-err 402=0；
override rev38 active=[]；alerts=0；NightlyE2E 用备用 Key 仍 keypath 8/11、everyday 15/20（P5/P7/P8 + 5 条 plan 路由，不是 402）。

任务：按交接包 §4 的 S-01..S-10 全部完善：
P0 = provider 402/余额健康与告警、NightlyE2E 全绿（先确认 P5/P7/P8 与 plan 路由是产品行为还是测试预期）、watchdog/告警/持久日志/备份/DB 监控、前端请求层/API 契约治理、主任务/记忆 B1 双轨收口；
P1 = 旧页面/旧装配与 demo session、性能预算/浏览器级 perf gate、长跑 soak、发布/备份/CI/回滚门禁；
P2 = MFA/step-up、外部告警 webhook/ack、U9/连接器真实数据（按用户决定/外部账号），全部不得虚报完成。

硬约束：
- 不回退已完成项：首屏 0 重复/缓存、U9/连接器诚实空态、canonical restart-3803/voice、StabilityWatch 改调、自动预部署备份+override fail-closed、ACL 收紧、计划任务改指 repo、P10 修复。
- 不打印 Key/密码/cookie/.env 值；生产改动前先备份 + -CheckOnly；不要从旧 worktree（Desktop\Today-H5-Prototype）部署；不要 force-push；不要删/弱化测试来变绿。
- PS1 编码小心 UTF-8 BOM；改测试后按仓库流程更新 p5 manifest；CI 约 18–22 分钟，避免连续 push 取消。
- 每个子项要有测试/命令输出/证据路径，更新 CURRENT-STATE/文档；需要用户绑定（MFA）、外部账号（连接器）或 Webhook URL 的，明确列出阻塞并继续其他项，不能假称完成。

先回一份按 S-01..S-10 的排期/依赖/风险计划（先不改生产），然后从 S-01/S-03/S-02 开始逐项实现并验证；全部完成后按交接包 §8 验收清单收口，再做 24h soak、回滚演练、CI/生产验证。
```

> 说明：当前 DeepSeek Harness 会话的 subagent provider 只有 `deepseek-account`，没有 GPT 执行通道；切换 GPT 会话后把本 prompt 粘贴给它即可，完整上下文在交接包中。
