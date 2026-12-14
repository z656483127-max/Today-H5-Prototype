# 第六轮 · 创造模式内测就绪批（R3 聊天文档入工作材料 + 新账号 smoke + R2 + R1/env）· 证据

> 分支：`dsh/r6-beta-ready-20261215`（基于 `origin/master 3c5df500`；含 PR#34/35、R5 `59132111`）。**不改 `public/**`、不写生产 `C:\todaycap\view-data` / `view-authn`、不部署 3803、不 push master、不碰 Muse 分支、不删改演示链。**
> 契约：[docs/plan/2026-12-15-记忆收口-第六轮-内测就绪批-契约增补.md](../../plan/2026-12-15-记忆收口-第六轮-内测就绪批-契约增补.md)
> 真机口径：副本（生产只读拷贝）+ 隔离端口 + 真实模型 + 三开关 `TOMORROW_MEMORY_AUTO_COMMIT=1` / `TOMORROW_SIDE_MEMORY=1` / `TOMORROW_EXTRACT_AUTO_APPLY=1` + `TOMORROW_CHAT_TASK_RULE=1` 显式。
> 结论：**P0-1 R3 完成（真机 + p5 9 案）；P0-2 新账号 smoke 通过（pass 106 / fail 0 / blocking 0，1 条非阻断 finding）；P1-1 R2 完整（TTL/上限/清理/计数/语料/真机副本）；P1-2 R1/env 清单+边界测试；P2 R4 notes（未阻断）。**

## 0. 文件
| 文件 | 内容 |
|---|---|
| `r3-chat-doc-real.json` | R3 真机（3821 副本、真实模型、三开关）：任务上下文聊天文档、独立文档、同 turn 重放、新 turn 再生成、视觉（规则分支）、taskWork/trace/anchors/artifacts/下载、raw entry |
| `r6-new-account-smoke.json` | P0-2 新账号冷启动 + 隔离 smoke 最终证据（run `20261214185124-2ae0`；pass 106 / fail 0 / blocking 0；A/B 全新随机号；19 空态读口、冷启动全链、隔离矩阵 36+19+spoof+列表分离） |
| `r6-new-account-smoke-runbook.md` | 新账号 smoke 运行手册（副本/建号/安全护栏/复跑命令/口径） |
| `r2-pending-governance-real.json` | R2 独立副本真机（3824）：注入 old held×3/fresh held×2/普通 old×2 → GET 惰性清理计数、held 保留/普通保留/facts 不动；38s sweep 后普通真落 facts、held 0 泄漏 |
| `r1-env-checklist.md` | 内测开测 env 清单/只读生产实测/回滚开关/跨会话契约/需 lead 注入项（含 `TOMORROW_CHAT_TASK_RULE=1`） |
| `r1-env-3803-peb-readonly.json` | 生产 3803 进程 env 只读 PEB 快照（无密钥；抓取时 PID 19132；`TOMORROW_CHAT_TASK_RULE` 缺失靠缺省） |
| `r4-notes.md` | P2 R4 评估/边界/真机触发建议（未做为主，不阻断内测） |
| `p5-tail.txt` | 最终全量 p5 尾部（4709 tests） |
| `scripts/evidence-r6-r3-chat-doc-20261215.mjs` | R3 真机复跑脚本（`R6_BASE` 默认 3821；`R6_R3_OUT`） |
| `scripts/evidence-r6-r2-pending-governance-20261215.mjs` | R2 副本真机复跑脚本（`R6_R2_BASE` 默认 3824；`R6_R2_PENDING` 指向副本 pending 文件） |
| `scripts/evidence-r6-new-account-smoke-20261215.mjs` | 新账号冷启动/隔离 smoke 脚本（护栏/离线副本建号/证据输出） |

## 1. P0-1 R3：聊天文档/可视化入 work-artifacts

### 做法
- `app/api/chat/route.js`：`generateDocument`（成功返回前、实体归并后）与 `generateVisual`（成功返回前）try/catch 调新 L4 helper `application/chatArtifactRegistry.registerChatArtifact`；失败仅 `console.warn('[chat] artifact.register_failed:',…)`，不改回执/SSE/下载。旧文档不回填。
- 新 `application/chatArtifactRegistry.js`（L4；`fiveLayers.additions` + `layer-review` 已登记）、`workArtifactStore.findWorkArtifactByDocId`（只读、owner 隔离）；未改 `workPipeline`/`workMemory`/`memoryAnchors`/`judgments`/`generate/service`/`workMemoryLinks`。
- 关联：`resolveWorkLink(actor,{text:本轮原文, taskId, projectId})`：显式 id → `explicit`；原文唯一完整任务标题（≥3 字、排除已取消）→ `task_title_match`（任务 projectId → `projectLinkBasis:'task'`）；唯一项目名 → `project_name_match`；歧义/短标题/他人 id → 独立 artifact（不猜）。
- 去重（owner 内，先命中复用、不覆盖）：同 `hash` → 同 document `docId` → 确定性 `requestKey`（document `chat-doc:doc:<docId>` 或 `chat-doc:<hash>`；visual `chat-visual:<sha256(title|subtitle|markdown)>`）。任务面板/规则分支同 hash/docId 复用不双写。
- entry 只增字段、不存正文：`owner,hash,kind('document'|'visual'),template:null,title,filename,downloadUrl,previewUrl,docId?/docVersion?,projectId|null,taskId|null,taskLinkBasis?,projectLinkBasis?,conversationId,requestKey,origin('chat.document'|'chat.visual'),turnId?,gaps:[],sourcesCount,sections:[{id:'body',sourceRefs:[…]}],sources?[]（≤20）,createdAt`。
- sources：任务已落盘 `result.memoryRefs/memoryLinks`（优先）+ `selectRelevantMemoryRefs` top10 + task/project 元信息 → `sanitizeArtifactSources`（≤20、按 type:id 去重、脱敏、label≤120/excerpt≤200/source≤80）；`sections[0].sourceRefs` 含 project/task/记忆 id。

### 真机（`r3-chat-doc-real.json`；3821 + 真实模型 + 三开关 + CHAT_TASK_RULE=1）
- 基线副本 artifacts=2（保留演示链 `k3j2WMn…`、`HIroE…`）。
- **任务上下文**：「给任务「带豆包去洗澡」做一份照护清单」→ 模型 `generate_document`（loop + tool.started/result）；新增 1 条：`hash=I9w0_nKeQ8BhcTvenI18KUVH5NEjcNoAsCy6JFxA_Zyj4cRGYHNUqbmmOZBXine4`、`title=带豆包去洗澡·照护清单`、`kind=document`、`taskId=task-mxni1e6k-bjt1`、`taskLinkBasis=task_title_match`、`projectId=null`、`docId=doc-b1bd6cb6-c907-4756-ab53-bd6e67ebda60`、`docVersion=1`、`origin=chat.document`、`requestKey=chat-doc:doc:doc-b1bd6c…`、`sources=8`（task+memory）；`sections[0].sourceRefs` 8 项（task + 7 fact）。
  - `taskWork.artifacts` 含新文档（+原周报 2 条；`sourceDetailsCount=8`）；`taskWork.memoryRefs=7`。
  - `trace.artifacts` 含新 hash（`sources.detailsStored=true, detailsCount=8`）；`trace.sources` 共 9 项，8 项 `artifacts[]` 含新 hash；`trace.documents` 该 docId `available=true, currentVersion=1`；`trace?artifactId=<hash>` `scope.kind='artifact', taskId=task-mxni1e6k-bjt1`；`/artifacts?taskId=task-mxni1e6k-bjt1` count 2 含新文档。
  - `anchors`：3 条来源 fact 的 `workRefs` 均新增 `{kind:'artifact', id:I9w0…, via:'artifact.sourceRefs'}`（与旧周报 artifact 并存）。
  - 下载：owner 200 / 3500 bytes；匿名 401。
- **独立对话**：「帮我做一份年度总结文档」→ 新 `title=2026 年度总结`、`taskId=null`、`projectId=null`、`sources=2`、`hash=pcgK57Ce…`、`docId=doc-e2ae72cc…`；`/artifacts` 全量可见；`/artifacts?taskId=<demo>` 不含它、`taskWork/projectWork` 不误挂。
- **同 turn 重放**（原 turnId 重发）：HTTP 200 replay（`turn.started → message.delta → turn.completed`），artifacts **6→6 不变**。
- **新 turn 同提示**（真实模型）：生成标题变体「带豆包去洗澡 · 照护清单」→ 新 docId/hash → artifacts 4→5（新文档；同 docId/hash 去重见 p5/脚本化 probe；非同文档重复登记）。
- **视觉**：真机提示走向既有**规则 artifact 分支**（`template=project-status`、`kind=visual`、`taskId=task-mxni1e6k-bjt1`、sources=7；回复「已生成…work-project-status.html」）——既有路径未回归；聊天 `generate_visual_page` 路径由 p5 `chat-doc-artifact-register.test.mjs`（9 案）覆盖（visual 指纹幂等、任务关联、重试 1→1）。
- p5 新测试 9 案（真实 `/api/chat` POST + cookie authn + SQLite + 脚本模型）：document 挂任务、独立文档、visual、taskPanel 同 hash 复用、同 docId 新版本不新增、重试、显式越权忽略、owner 隔离、登记失败 fail-open 仍 200/可下载、脱敏/≤20、歧义短标题/唯一项目名/显式 id 优先。相关既有 69 + 67 + 53 + 81（架构归层修复后）pass。
- 限制：同 docId 只保留首次（材料指首次版本）；visual 指纹不含上下文（首次关联为准）；关联只看原文/显式 id（「给这个任务做…」无完整标题 → 独立）；sources 词面/任务关联不保证逐条引用；fail-open 孤儿字节不回填；旧文档不回填；`trace.sources` 不新增 artifact 类型（经 `trace.artifacts[]`/`sources[].artifacts[]`/`?artifactId=` 可见）；列表投影可能不暴露 `origin/requestKey/sections`（文件里有）。

## 2. P0-2 新账号冷启动 + 多账号隔离 smoke

- **环境**：3821 隔离副本 `D:\r3tmp\run6\final-smoke-data`（`C:\todaycap\view-data` 新拷贝）+ `final-authn.sqlite`（view-authn 拷贝）；三开关 + `TOMORROW_CHAT_TASK_RULE=1` + `TOMORROW_CHAT_TOOL_LOOP=1` + 真实模型（`SCHEDULER_ENABLED=1` 到点通知）；**A/B 全新随机账号**（`r6a-…` / `r6b-…`；离线 `provisionAccount` 写入副本 authn；不登录 beta05；密码/cookie 不落证据）。生产未写、演示链未动。
- **最终**：`summary {pass:106, fail:0, pending:0, warn:0, findings:1, blockingFindings:0}`，exit 0（runId `20261214185124-2ae0`）。副本基线非空（authnAccounts=45、beta05=true、tasks=134、events=1927），新账号全空。
- **A/B 空态**：各 19 个只读口全 **200 + 空**（memory facts/quality/summary/about-me/relations profile、relations、tasks、events、routines、notifications、extract、judgments、artifacts、projects、messages、export、capabilities 等）；无 500、不继承 beta05；A/B 列表不混对方。
- **A 冷启动**（关键实测）：
  - 寒暄/问句/查天气 → facts=0（问句不误记）。
  - 首条陈述「我平时喜欢喝美式咖啡，不加糖。」→ `memory.updated via:auto`，fact `fact-d9d7ba38-e02b-4cc2-9295-20937fbb3241`；「记住：我喜欢猫」→ fact `fact-00fc0bae-65ae-4c9e-82ca-8a01d7e0d13c`，quality total=2 / dupGroups=0。
  - 显式待办「帮我记一件待办：周五前把报销单交给财务」→ **290ms**、无 loop.round、无 chat.claim、`tool.started/result task_create via=rule`、task `task-mxnmpz26-9uxj` 落库（tasksTotal=1）。
  - 无 marker 压力句「周五前要把合同寄给客户，帮我安排一下」→ loop 1、模型 `task_create` 真建 `task-mxnmq0tz-m05w`（tasksTotal=2）。
  - 事件「新账号到点提醒验证」→ event `cal-ba24f399…` + reminder；通知补发 added **1**，再查 added **0**（不重复）；例程 `daily 09:00` 创建。
  - 任务面板材料（weekly「新账号首份周报」）→ artifact `v2_hy0t…`（201）→ taskWork.artifacts=1、trace.artifacts=1、sources 含 hash、anchors.workRefs 含 artifact、memoryRefs=1、下载 200/2596B。
  - **R3 聊天文档两例均登记**：任务上下文「给任务「把报销单交给财务」做一份照护清单」→ 模型 `generate_document`、artifact `0N8oJb…`、`taskId=task-mxnmpz26-9uxj`、`taskLinkBasis=task_title_match`、taskWorkHas=true、traceHas=true；独立对话「把本周工作回顾写成一份 Word 文档，发我下载」→ `generate_document`、登记、`taskId=null`。
  - GET extract：`pendingGovernance:{ttlDays:7,maxHeld:50}` 存在；judgments total=30（claim=0）；relations/profile 空/合理。
- **隔离矩阵**：B↔A 36 行 + 反向 19 行 + spoof（B cookie + `x-tomorrow-owner` / `x-p5-session` / `__tmSession`）+ 列表分离 + 对象完整性：**全 ok**；状态集仅 200/401/403/404/405；`leaks:[]`（无 A 的标题/正文/计数/factId）；B 用 A 的 id/URL 读任务/taskWork/trace/artifact/fact/anchors/notifications/extract/judgments 均 401/403/404/空；A/B 修改后对象仍在。详情见 JSON `isolation.matrix/reverse/spoof/listSeparation/integrity` 与 runbook。
- **唯一 finding（medium 非阻断）**：任务卡示例压力句「下周二中午和王师傅约看车位」无 marker 时模型工具链选了 `event_create,event_create`（到点日程提醒），未落 task；已用唯一标题句验证模型 `task_create` 路径。建议口径：该句时间+动作模糊，模型选 event 可解释；若产品要求必须落 task，另立契约/扩规则，本轮不扩大确定性范围。
- **清场**：仅写证据 JSON；A/B 账号与数据只在副本 `final-authn.sqlite`/`final-smoke-data`（`cleanup.performed:false` 指保留副本供复核）；生产 `view-data`/`view-authn` 未触；未复用 beta05/演示链。运行手册见 `r6-new-account-smoke-runbook.md`。

## 3. P1-1 R2：pending hold TTL/上限/清理 + 计数 + 语料

- **策略**：only `autoApplyHoldReason` 非空且 `type!=='taboo'` 的 hold 候选；TTL 默认 7 天（`TOMORROW_EXTRACT_HOLD_TTL_DAYS`）、每 actor hold 上限 50（`TOMORROW_EXTRACT_HOLD_MAX`）；普通待确认/陈述/明说记住/禁忌/其他 owner 不动；不自动落 facts；不静默丢陈述候选；TTL/上限内保留用户确认（可 PATCH ack）。
- **时间/排序**：`createdAt→at→ts`（ISO/epoch ms）；无时间戳不按 TTL 误删（expiresAt:null），上限视为最旧；TTL 后剩余 hold > max 只丢最旧 hold。
- **清理时机**：GET `/api/tomorrow/extract` 读前惰性 prune（全量队列，limit 之外也清）；`sweepPendingExtractions` 每 actor apply 前 prune（auto-apply on）；auto-apply 关时 sweep `{ok:true,skipped:true}` 不清理。
- **additive 读出**：GET items held 加 `expiresAt`（普通不加）；GET 响应 `pendingGovernance:{ttlDays,maxHeld,heldCount,expiredNonStatement,droppedNonStatement}`（本次清理量+剩余 hold；重复 GET 归 0）；sweep 加 `expiredNonStatement,droppedNonStatement,heldCount`，既有字段语义不变；`keptNonStatement`=prune 后仍留队列的 hold 数。
- **实现/登记**：`extractStore.listAllPending(actor)` 只读全量（不改 add/list/remove/CAP）；`extractAutoApply.holdGovernanceConfig/pruneHeldCandidates/annotatePendingHold({env})/sweepPendingExtractions` 增计数；`autoApplyHoldReason` 显式排除 taboo；route GET 惰性 prune；存储格式不变；无新文件/无归层；env-registry 新增 2 项（tuning/beta/owner dsh/since 2026-12-15/reviewBy 2027-03-15）。
- **测试**：`extract-pending-hold.test.mjs` 语料 30 条（14 hold 候选 + 12 放行 + 4 原话 hold）+ 8 误杀/漏判边界 + 明说记住/API 直写/文件导入/确定性候选不走闸契约注释；新 `extract-pending-governance.test.mjs` 9 例（TTL、上限最旧、普通候选 62 条 90–119 天保留、陈述/记住/禁忌不丢、不落 facts、GET/sweep 计数、owner 隔离、无时间戳旧 hold、坏文件/remove 失败、env 覆盖等）；相关 extract 24 pass。
- **副本真机**（3824，`r2-pending-governance-real.json`）：注入 old held 3 + fresh held 2 + ordinary old 2（普通陈述「我对猕猴桃过敏」/明说「记住：我喜欢喝白茶」）：
  - GET `?limit=100` → 200；`pendingGovernance {ttlDays:7,maxHeld:50,heldCount:2,expiredNonStatement:3,droppedNonStatement:0}`；items=4；old held 3 被清、fresh held 2 保留（带 `expiresAt`）、ordinary old 2 保留；facts 68→68 不变；重复 GET 计数归 0。
  - 等 38s sweep（auto-apply on）→ facts 68→70，新增仅 `用户喜欢喝白茶`、`我对猕猴桃过敏`；**held 0 泄漏**；pending 剩 2 fresh hold（holdReason 仍 non_statement_pending，带 expiresAt）。
- **限制**：误杀 4（`我喜欢什么不重要`/`我不知道吃什么`/`我没什么想说的`/`我在想吃什么` → hold，安全侧）；漏判 4（`我想了解一下这个功能`/`祝我生日快乐`/`今天也要加油呀`/`谢谢啦` → 放行，若被抽普通候选且 auto-apply 开可能照常落 facts）；惰性清理依赖 GET/sweep；loopScheduler 纯清理轮日志未改；逐条 remove（CAP≤100）；不做 UI；生产 pending 1 原 taboo 未动。

## 4. P1-2 R1/env
- 只读 PEB 快照（3803 PID 19132）：三开关均=1；`TOMORROW_CHAT_TOOL_LOOP=1`、`TOMORROW_QUALITY_V1=1`、`TOMORROW_CHAT_RATE_MAX=20`、`TOMORROW_CHAT_DAILY_TOKEN_BUDGET=5000000`；**`TOMORROW_CHAT_TASK_RULE` 缺失（缺省开）**，启动脚本无该键；`TOMORROW_SIDE_MEMORY=1` 仅在 `start-3803.ps1`，不在 inject-switches。未改生产脚本。
- 需 lead 开测前注入：`TOMORROW_CHAT_TASK_RULE=1`（显式；回滚必须精确 `0`，false/空/off 仍开）；建议把 `TOMORROW_SIDE_MEMORY` 并入统一注入；详见 `r1-env-checklist.md`（含 §8 注入项、`runtime-switches.json`/start-all 差异、G4 备份恢复/dashboard/开号交接）。
- 契约：跨会话同句保持「同会话+同规范化标题+未关闭=幂等已有；不同会话同句可各建；完成/取消不挡再建」；不扩大确定性（裸提醒/复合/「帮我记一件事」/否定引用/明说记住边界已锁定）。
- `chat-task-rule.test.mjs` 新增 6 边界 test（共 13 pass；原 7 个断言期望未改）：裸提醒 event、复合条件不抢跑、否定/引用不误判、帮我记一件事仍 chat/记住仍 memory、跨会话策略、TASK_RULE=0 回退+guard 仍生效。

## 5. P2 R4
- 未改代码/不阻断内测；`r4-notes.md` 记录：claim 真机=0（smoke judgments claim=0）；如何构造安全 claim/guard 场景；artifact 读口 counts 混源说明/最小去重建议；routeId 派生/500 全 kind 共享/跨进程重启同 turn 去重边界；`TOMORROW_QUALITY_V1` 口径。R5 未做。

## 6. 门禁
| 项 | 结果 |
|---|---|
| p5 | **4709 tests / 4708 pass / 0 fail / 1 skip**（基线 4685 → +9 R3 +9 R2 +6 R1-env；`p5TestFiles` 593；`update-p5-manifest.cjs 4709`；尾部 `p5-tail.txt`） |
| 新/改测试 | `chat-doc-artifact-register.test.mjs` 9；`extract-pending-governance.test.mjs` 9；`chat-task-rule.test.mjs` 13（+6）；`extract-pending-hold.test.mjs` 3（语料 30）；相关 R3 69+67+53+81 pass；R2 extract 24 pass |
| 其它 | `tsc` 0；`npm run build` 成功（build2 含 R3/R2/R1-env，供最终 3821 smoke）；`db-check` PASS；`layerReview`+`fiveLayers`+`env-registry`+`data-map` 21 pass；新 helper `chatArtifactRegistry.js` 归层 L4 + layer-review（fix-layer-evidence moved []）；R2 两 env 已登记；无 public 改动；生产未写/未部署/未 push master |
| 真机 | R3 3821 副本；新账号 smoke 3821 副本 `final-smoke-data`/`final-authn.sqlite`；R2 3824 副本 `r2-data`；均为三开关 + 真实模型/独立副本；生产 3803 仅只读健康/PEB |

## 7. 开测前 checklist（创造模式侧）
- [x] R3 聊天文档入材料（P0 Gate）
- [x] 新账号冷启动 + A↔B 隔离 smoke（P0 Gate；pass 106/fail 0/blocking 0）
- [x] R2 pending hold TTL/上限/清理 + 计数 + 语料
- [x] R1 边界/跨会话契约 + env 清单；`TOMORROW_CHAT_TASK_RULE` 已在副本/脚本显式=1
- [ ] **lead/运维**：在 `inject-switches.ps1`/部署 env 显式注入 `TOMORROW_CHAT_TASK_RULE=1`（回滚精确 `0`）；建议收拢 `TOMORROW_SIDE_MEMORY=1`；开号/备份恢复演练/dashboard v3（G4，见 `r1-env-checklist.md` §8）
- [ ] C5 前端 Muse PR#35（另卡；非本轮改动）
- [ ] R4 claim 真机/读口混源/R5 注入：非内测 Gate，可后置

## 8. 未做 / 限制 / 风险 / 回滚
- 未做：旧文档不回填；同 docId 首次版本；visual 指纹跨上下文幂等限制；真实模型新 turn 新标题变体=新文档；压力示例句 event_create 口径待产品；R2 误杀/漏判/无 UI/惰性清理；R4 未做为主；R5 未做；外部层/压测/合规不在内测门槛。
- 回滚：R3 撤 route helper 调用/新 helper（无表/无迁移；已登记条目可保留）；R2 撤 `pruneHeldCandidates` 调用/新 env（仅只增清理，无存储迁移；仅清 hold）；R1 `TOMORROW_CHAT_TASK_RULE=0` 回模型路径（guard 仍生效）；三开关各自 `=0`；`public/**` 未改；生产未触。
- 风险：R3 sources 为词面/任务关联非逐条引用；fail-open 孤儿字节；R2 TTL/上限仅 hold、普通候选仍受既有 100 CAP；新账号 smoke 副本保留非生产；`TOMORROW_CHAT_TASK_RULE` 当前生产仍未显式（由 lead G4 注入）。

## 9. 复跑
```powershell
# 3821 副本（R3 + 新账号 smoke；真实模型，三开关 + TASK_RULE=1；生产只读拷贝）
#   启动：D:\r3tmp\start6-final.ps1（PORT=3821, STORE_DATA_DIR=D:\r3tmp\run6\final-smoke-data, TOMORROW_AUTHN_DB=D:\r3tmp\run6\final-authn.sqlite, ...）
node scripts/evidence-r6-r3-chat-doc-20261215.mjs          # R6_BASE/R6_R3_OUT 可覆盖
$env:R6_BASE='http://127.0.0.1:3821'; $env:R6_AUTHN_DB='D:\r3tmp\run6\final-authn.sqlite'; $env:R6_REPLICA_DATA_DIR='D:\r3tmp\run6\final-smoke-data'; $env:R6_EXPECT_R3='1'
node scripts/evidence-r6-new-account-smoke-20261215.mjs     # 写 docs/evidence/.../r6-new-account-smoke.json
# 3824 独立副本（R2；脚本直接注入副本 pending 旧 hold/普通）
node scripts/evidence-r6-r2-pending-governance-20261215.mjs
node scripts/run-p5.cjs
```
（复跑前请先停 3821/3824 实例，避免 `.next` 被 build 替换导致运行中 404；新账号 smoke 用全新副本/账号，不复用生产 authn。）
