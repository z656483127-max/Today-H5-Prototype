# 任务卡 · 创造模式 DSH · 第五轮小批：R1 长历史「已记进待办」假回执修复（P0）+ R2 pending 治理（P1，可分批）

**背景**：第四轮（P0-quality + P1-D/E/F + lead 热修 ea08687f）已验收合并部署（master 当前 `2446ef91`，含回灌 docs；3803 PID 2796 健康；p5 **4672/4671/0/1**；保留演示链 task `task-mxni1e6k-bjt1` / artifact `k3j2WMn…` / facts 69 / pending 1 / quality 69-67 / dup 0）。四轮总收口与 R1–R7 风险清单见 `docs/handover/记忆收口-四轮总收口-回灌热修-风险清单-20261214.md`。本批只做 **R1（真机观察到的假回执）** 与 **R2（pending 治理，可后置/分批）**；R3–R7 其他项本批不动。
**基线**：`git fetch origin && git checkout -b dsh/r5-fake-receipt-20261214 origin/master`（不低于 `2446ef91`；本卡文档提交后可再 fetch 取最新；已含 ea08687f 与回灌 docs）。
**边界**：后端/测试/契约/证据（`server/**`、`app/api/**`、`lib/**`、`scripts/**`、`docs/**`）；**不改 `public/**`、不写生产 `C:\todaycap\view-data`、不部署 3803、不 push master、不碰 Muse 分支**；真机用副本（如 `D:\r3tmp\run5\data` + 独立端口 3820；复制生产数据用逐文件 copyFileSync/Copy-Item，勿用 Node cpSync 中文路径）；**不要删/改保留演示链** `task-mxni1e6k-bjt1`、artifact `k3j2WMn…`、fact-3490… 及其关联。
**真机口径（必须）**：`AUTO_COMMIT=1 + SIDE_MEMORY=1 + EXTRACT_AUTO_APPLY=1` 三开关齐开（由启动脚本 env 注入；`.env.local` 代表不了运行 env）；用真实模型。

## P0-R1 长历史「已记进待办」假回执（先复现 → 修 → 回归）
**现象（lead 3803 真机，第四轮）**：在**长历史 main** 首次发「帮我记一件待办：周末带豆包去洗澡」→ SSE 只有 `turn.started → intent.route(intent=task, target=tasks.create) → turn.completed`（**没有 loop.round / tool.started / task_create**），助手却回复「**已经记进待办里了**」；查任务库/API **没有新任务落库**（未建）。换**全新会话**同句 → 正常 `loop.round → tool.started(task_create) → tool.result` → 任务 `task-mxni1e6k-bjt1` 落库。风险：聊天建任务依赖模型真调 `task_create`；模型漏调时用户收到**假完成回执**，任务/提醒/产物为空（也连带 P1-D 的 memoryRefs 链无从谈起）。
**第 1 步 · 复现脚本（先交）**：
- 用**副本长历史**（复制生产 `messages.json`/数据，或在副本 main 预置足够长历史；保持 `main` 会话）跑真实模型，至少 3 个变体/多次：①「帮我记一件待办：周末带豆包去洗澡」②「帮我记一件待办：周五前把报销单交给财务」③「记个待办：下周把合同寄给客户」；记录 SSE 事件序列、回复文本、是否出现 `task_create`/`tool.result`、同 turn `taskId`、任务库是否真有该任务（title/createdAt/conversationId）、`intent.route`/judgments/claim 留痕；复现到「无工具调用却声称已记进待办/未落库」即算命中（若副本第一次不复现，多跑/换长历史/换具体待办句，并如实记录命中率；也可用 3803 只读观察但**不写生产**）。
- 交付：`docs/evidence/.../r1-repro.json` + 复现脚本（`scripts/evidence-...` 或 README 命令）+ 命中率与样本。
**第 2 步 · 修复（方向可自选，但要稳、可回滚、fail-open）**：
1. **显式待办句优先确定性落库**：对规则已判定为显式建待办/提醒的（`intent.route` intent=`task` / target=`tasks.create`，如 `ak7-task-explicit`）考虑走**确定性 task 路由**（参考 event/routine 的 `runWorkAction` 分支）：按原话生成 task（标题/due 解析复用现有 `parseWorkTime`/`dueOf`/`settleChatTask` 口径），落库后回执+SSE 与现有 task 卡一致；**幂等**（同 turnId/同句重发不重复建；沿用既有 `chat-task:` operationId 语义）；保留 P1-D 链接（`settleChatTask` 的 `memoryRefs/memoryLinks` 照常）。
2. **或** handoff 后若模型首轮直出文本而未调 `task_create`：强制再走一次带 `task_create` 的工具回合 / 或改走确定性创建；无论选哪种，**不能让「文本声称完成」成为成功路径**。
3. **unbacked 回执 guard（最终防线）**：当本轮助手文本出现「已记进待办/已建任务/记好了/已经建好」类完成声称，但本轮没有成功 `task_create` 结果（或没有落库 taskId / tool result ok）→ 不把假完成当正常答复：走已有 `unbacked`/claim guard 或纠正文案（如实说没记上/正在重试/给确认），并留 `judgments` 的 claim/guard 痕（沿用 P1-E `captureChatJudgmentEvent`，不存原文）；不要误伤普通聊天（查询「我上次让你提醒我什么来着？」、memory「记住：我喜欢喝乌龙茶」、event/routine 路由）。
4. **别回归**：`task_create` 正常路径（新会话）不重复建；现有「聊天建任务→收口 succeeded→任务页可见」不变；`memoryRefs` 仍写；对同一句重试/重发幂等；不把「帮我写一份周报」这类 document 请求当成待办；不新建二套 task 存储。
**验收**：
- 长历史 main：上述 3 变体 ×2 次（≥6 次）→ **要么真落库**（任务库/API 有 title+createdAt+conversationId；SSE 有成功工具/确定性回执；`task.result.memoryRefs` 按 P1-D 正常）**要么诚实失败/澄清（0 假完成回执）**；回报「真落库次数 / 假回执次数 / 失败说明」；目标 **假回执 0**、真落库 ≥6/6（或每次失败均不假称）。
- 全新会话同句正常；同 turn 重试不重复建（task 数不增）；非 task 语句不误建（memory/event/routine/普通聊天各 1 例不回归）。
- 三开关真机 + 副本；生产不动；p5 新增测试（建议：长历史/无工具却声称完成→guard/正常调用→成功/幂等/非 task 不误伤；放新测试文件或扩展 chat-tool-loop/task 相关），`update-p5-manifest.cjs` 刷新；全量 p5 绿。
- 证据：复现前后 SSE 片段、回复、任务库/API/任务页截图或 JSON；README 写清命中率、修法、回滚、局限。

## P1-R2 pending 治理（可后置/可只交方案+最小改动；与 R1 独立）
**现状**：P0-quality + auto-apply 非陈述守卫后，问句/寒暄/纯请求**不再自动落 facts**，但仍会留在 `extract-pending`（目前生产 pending 1 是原 taboo「年会的事了」；以后问句可能堆）。已有：`autoApplyHoldReason` → `keptNonStatement` 计数；陈述/「记住」照常。风险：pending 长期堆积、用户看到一堆"待确认问句"；规则误杀（含帮我/给我/什么…的陈述）会进 pending（不丢可确认）；漏判句式可能绕过。
**要做（按性价比，先最小）**：
- 给 pending 候选标 `holdReason`/`nonStatement`（或等价 additive 字段），让 `GET /api/tomorrow/extract` 能区分"问句/请求候选（不自动应用）"与普通待确认；不破坏既有响应字段与前端（可只增字段；如改 public 不在本卡范围，回报里说明前端可后续接）。
- 堆积治理：给非陈述 pending 设上限/过期清理或"不进入用户待确认列表"的选项（**保留用户确认机会契约**；不要静默丢陈述候选；不要自动落 facts）；当前生产 pending 1 不动。
- 规则误杀/漏判用例：补 6–10 条常见句子（「我平时喜欢什么来着」「帮我记一下我喜欢喝乌龙茶」「能不能帮我看看…」「我是不是说过我住西安」等）进单测，明确「进 pending/直写/拒绝」预期；明说「记住」/API/文件导入/确定性候选不走闸的边界写进契约。
- 验收：新增测试；三开关真机（问句等 70s 仍 +0 facts、pending 可见/可清、不无限堆）；全量 p5 绿；契约/README 更新；不改 public。
- 时间不够：R2 可只交「评估 + 方案 + 最小标记（不改行为）」；R1 必须先交。

## 门禁 / 交付
- 基线 p5 **4672 tests / 4671 pass / 0 fail / 1 skip**（当前 master 2446ef91；改测试/新增测试必须刷新 `scripts/p5-manifest.json`，`update-p5-manifest.cjs <新总数>`，**不削断言**）；tsc 0；build ✓；db-check PASS；arch/layerReview（若新增文件/改行需归层+证据行重锚；别忘 manifest 与 layer-review 都会因改文件变红）；三开关真机；不写生产/不部署/不 push master。
- 分支 `dsh/r5-fake-receipt-20261214` 基于 origin/master；可分批 commit/push（R1 先、R2 后）；交付回报：
```text
[backend] 第五轮小批：R1 假回执 + R2 pending 治理
分支/commit：
R1 复现：脚本、长历史样本数、命中率、SSE/任务库证据
R1 修复：方案（确定性/强制工具/unbacked guard 哪些做了）、幂等/不误伤、三开关真机结果（真落库/假回执次数）
R2：做了什么/未做什么、pending 现状、误杀漏判用例
p5（最终数字）/tsc/build/db-check/arch/manifest：
未做/风险/回滚：
```
- 备注：R3（聊天文档入 work-artifacts）、R5（F 注入）等不在本卡；本卡做完后再由 lead 排。保留演示链不要动。
