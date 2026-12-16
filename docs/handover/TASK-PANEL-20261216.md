# 任务面板：Today 内测前端与运行稳定性「全部完善」

> 用途：直接粘贴到 GitHub 上的 GPT/Codex（issue、PR 或 agent 对话）。
> 仓库：https://github.com/z656483127-max/Today-H5-Prototype （分支 `master`）
> 交接基线：代码 `1f724f7b`；交接文档提交 `1f2561eb`（随后本任务面板提交）；CI `49770289122` success。
> 工作方式：在 GitHub 仓库改代码/测试/文档/CI，提交 PR；**生产机是本地 Windows，GPT 无法访问 `C:\todaycap`、`.env.local`、计划任务和 Secrets**。本地部署/Key/ACL/任务/MFA 绑定由本地 operator 执行；需要本地的项请在 PR 里写清「operator 步骤」。

## 0. 先读（仓库内）
1. `docs/handover/HANDOFF-20261216-前端与运行稳定性-全部完善.md`（完整上下文、S-01..S-10 细节、验收、命令/陷阱、证据）
2. `docs/handover/HANDOFF-20261216-GPT-START-PROMPT.md`
3. `docs/plan/收尾验收与系统性梳理-20261216.md`
4. `docs/plan/frontend-performance-architecture-20261216.md`
5. `docs/plan/总工程清单与进度.md`
6. `docs/glossary/lexicon.json` + `docs/glossary/README.md`（术语与意图口径；**cc/muse/gpt 共用同一份**，不要另造词表）

## 1. 当前基线（只读参考；不要当成已完成）
- 仓库 `1f724f7b`；生产（本地）运行 `c1f22fb3`，PID 2560，voice 8091 PID 23712；本地/公网/voice 200。
- CI `49770289122`（1f724f7b）success 21m51s；p5 **4950 / 4949 pass / 0 fail / 1 skip / known=0**。
- DeepSeek 旧 Key 曾 `402 Insufficient Balance`；已切备用 Key（指纹 `3d3744c9ff`，**值不在仓库/不要索要**），本地生产真实对话已验证“模型已恢复”、生产 402=0。
- NightlyE2E（本地真实模型，备用 Key）：旧结果 keypath **8/11**、everyday **15/20**；P10 已修通过；**2026-12-16 用户已确认新口径：明确提醒/日程直接执行+写入回执，含糊才草案**；最终待 Windows/Nightly 复验（详见交接包 S-02）。
- override rev38 active=[]；loop-alerts=0；警报历史已归档；watchdog/canonical restart/voice、自动预部署备份、override fail-closed、部署目录 ACL 已完成（不要回退）。
- 前端已完成：请求层 GET 合并/缓存、chat 分块、TCK 懒加载、CLS 0.022、通知 views/inbox、侧边 views/tasks+memory、网络失败横幅/__tmDiag、U9/连接器诚实化、首屏 3s 0 重复；main 292.5KB + chat 288.7KB 等，首屏 JS 896.3KB / 900KB 预算。

## 2. 硬约束（违反就不算完成）
- **只改仓库**（代码/测试/文档/CI）；不改本地生产、不读/打印 Key/密码/cookie/.env、不要从旧 worktree 部署、不要 force-push。
- **不回退已完成项**：请求层缓存/首屏 0 重复、U9/连接器诚实空态、canonical restart-3803/voice、StabilityWatch 改调、自动预部署备份 + override fail-closed、ACL 收紧、计划任务改指 repo、P10 修复。
- 不为了绿灯删除/弱化测试、不把失败改 known、不把未实现说成完成；产品/路由口径已确认（S-02 明确提醒/日程直接执行），S-10 的 U9/连接器取舍按交接卡（U9 真实只读汇总、外部连接器暂缓）。
- PS1 含中文路径需 **UTF-8 BOM**；改测试后按仓库流程更新 p5 manifest（当前 4950）；CI 约 18–22 分钟，避免连续 push 取消旧 run；以 PR CI 绿为准。
- **本地-only 文件**（GPT 不能直接改，需 repo 化后给 operator 安装）：`C:\todaycap\stability-watch.ps1`、Windows 计划任务、`C:\todaycap\DEPLOY-RUNBOOK.md`、`C:\todaycap\backups`、生产 `.env.local`、Key、MFA 绑定。涉及这些的项：在仓库新增/修改 canonical 脚本+文档+测试，并在 PR 里列 operator 步骤。
- 外部前置：DeepSeek 余额/备用 Key、真实外部连接器账号、Webhook URL、MFA 用户绑定；代码可先实现并测试，但必须如实列出阻塞，不能假称端到端完成。

## 3. 任务清单（全部完成前不要收口）

### P0 — 先做（稳定性与后续加功能的地基）
- [ ] **S-01 模型 provider 健康/402 余额告警/Key 治理**
  - 401/402/403/超时/连续失败进入可观测状态（health 或统一健康摘要），不再“页面 200、模型静默失败”；接入告警/ack（与 S-03 协同）；明确 Key 切换/备用策略、清理旧副本/收紧 repo env ACL 的 operator 步骤；mock 402 测试。
  - 验收：模拟 402 → 健康/告警可见且恢复后清除；无 Key 泄漏；测试通过。
- [ ] **S-02 NightlyE2E 全绿：P5/P7/P8 + 明确提醒/日程直接执行+回执**
  - 产品口径已由用户确认：明确提醒/日程直接执行，必须核验实际写入与当轮回执；含糊指令才保留草案；明确授权普通事实直存，其余确认。以 `docs/glossary/lexicon.json`（已同步 `confirmed`）和最终分支 `everyday-e2e.cjs` 为回归基线；对齐 P5 草案、P7 三操作、P8 单条记忆确认；保持 P10 通过。Nightly 任务/脚本在 repo，本地 operator 用真实 Key 跑全量并回传日志。
  - 验收：keypath 11/11、everyday 20/20（或经用户确认的新基线）；无 402；本地 Nightly 证据；不得隐藏失败。
- [ ] **S-03 Watchdog/告警/可观测闭环**
  - 把 StabilityWatch 的 repo canonical 版本/健康监控补齐：3803/voice/cpolar 已有，新增 DB/WAL、备份新鲜度、磁盘、Nightly 结果、provider/402；外部告警 webhook/ack/健康摘要（`LOOP_ALERT_WEBHOOK` 可配置）；持久日志（当前 view-out/view-err 重启覆盖；至少错误/5xx/模型/watchdog 可追踪）；repo 化 host watchdog + operator 安装步骤。
  - 验收：模拟 3803 故障/voice 故障/备份过旧/provider 402 等场景，恢复且告警可见/可 ack；证据。
- [ ] **S-04 前端请求层/API 契约（新接口前置）**
  - 统一 `TomorrowAPI`/新客户端：GET/写、session、错误/status、Abort/超时、缓存键/失效；禁止新代码裸 fetch（静态测试/guard）；逐个处理剩余 raw GET/兜底（inspiration/today feed batches/notifications/memory-anchors/reflection/export/card-v2/v4 fallback 等，写/流/导出例外要明确并测试）；GET 状态/响应头语义不能悄悄丢；保持首屏 0 重复/交互无同 tick 重复。
  - 验收：新接口无裸 GET；契约测试；浏览器重复/失败指标不回归；迁移清单文档。
- [ ] **S-05 主任务/记忆页与 B1 双轨收口**
  - 主任务/记忆页迁到 B1（读写分离）或正式冻结旧页面、新功能只落 B1；补 parity/一致性/写后失效；不要让 `views/tasks`/`views/memory` 只活在侧边组件。U9/连接器保持诚实（除非产品明确接真实）。
  - 验收：页面/侧边一致；无未声明双轨；测试/证据。

### P1 — 完成全部目标需要
- [ ] **S-06 性能预算与浏览器级 perf gate**：为后续功能留余量（首屏 JS ≤900KB，当前 896.3KB；拆分/lazy 但不回退 CLS 0.022）；把浏览器 FCP/LCP/CLS 或固定基准纳入发布前门禁；记录本地/公网指标（公网此前 FCP≈5.7s）。
- [ ] **S-07 旧页面/旧装配与 demo session**：`authenticated-muse`、`manage.html`、`(shell)/settings/connectors`、`health-mock.html`、legacy card-v2 等清理/隐藏/归档或统一 session/错误/演示标注；消除已知 403/401 困惑；确保新功能不落旧页面。
- [ ] **S-08 长跑/RUM/soak**：增加客户端错误/慢 API/模型失败率采集或可持久化诊断；本地 operator 跑 24h（或用户同意窗口）连续 soak，记录内存、PID 重启、5xx、provider 错误、慢请求、备份/DB 完整性；报告留档。
- [ ] **S-09 发布/备份/CI/回滚门禁强化**：备份新鲜度/失败告警进 watchdog；selftest 参数化进 CI；浏览器 E2E/性能基准进发布前（可独立 job/human gate）；P10/文档同步；回滚演练保持；更新 runbook（repo 版和本地 operator 版）。
- [ ] **S-10 安全与产品缺口**（按“全部完善”纳入）：
  - 管理员 TOTP MFA + 恢复码 + 高风险配置 step-up（本地 operator/用户完成首次绑定；实现代码/接口/UI/迁移/回滚/测试）；
  - 外部告警 webhook/ack（需用户提供 URL；与 S-03 合并）；
  - U9 真实只读汇总（从 tasks/artifacts/receipts 派生）与连接器真实接入/生产禁用 fixture（需产品决定；真实外部连接器需外部账号；当前此前口径是保持诚实空态/演示，需先确认再改）；
  - 清理旧 Key/旧 worktree 副本、repo env ACL 收紧、密钥轮换/备份策略（operator）。

## 4. 工作流（请照此执行）
1. 只读基线核对后，**先回复计划**：S-01..S-10 的依赖、PR 拆分、需用户/本地 operator 的项、风险；不要一开始大改生产（生产不在 GitHub）。
2. 按 S-01/S-03/S-02 顺序起步；S-04/S-05 可并行但按文件拆分，避免同文件冲突。每项：小 commit/PR → 单元/静态/浏览器测试 → p5/CI → 文档/证据。
3. 每项验收必须写清：改了什么、测试/CI 结果、还缺什么（本地 operator/用户/外部账号）；**不要用“已演示”替代真实完成**。
4. 需要本地验证的：在 PR 写 operator 命令/清单（例如 `D:\todaycap\sync-muse2.ps1 -CheckOnly` → 备份 → `-Full` → 验收；真实 Key/Nightly/生产浏览器；MFA 绑定；计划任务安装）。
5. 全部完成后：按交接包 §8 验收清单收口；确认 CI/本地 Nightly 绿、soak/回滚证据、文档更新；再做最终报告。

## 5. 第一条回复要求（给 GPT）
请先回复：
- 你对 S-01..S-10 的排期（批次/PR）与依赖；
- 哪些需要用户/本地 operator/外部账号，分别列出；
- 首批要改的文件与预期测试；
- 确认不会回退/不会弱化测试/不会动密钥与生产。
