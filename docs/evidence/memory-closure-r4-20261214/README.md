# 第四轮 · 记忆收口（P0-quality 问句/寒暄/请求过滤 + P1-D/E/F）· 证据

> 分支：`dsh/memory-recall-compensation`，基于 `origin/master c354f8d7`（含第三轮 a81aa30a / 6c6ebc8b 已验收部署）；本轮改动见分支 HEAD 提交。
> 边界：只改 `server/**`、`app/api/**`、`scripts/**`、`docs/**`；**不改 `public/**`**、**不写生产 `C:\todaycap`**、不部署 3803、不 push master。
> 真机/副本全部用只读拷贝：`D:\r3tmp\run4\data` ← `C:\todaycap\view-data`（2026-12-14 拷贝，155 facts / beta05 66），隔离实例 3819（`D:\node.exe server-3803.js`），真实模型（`.env.local` 的 1P 配置）；另 `D:\r3tmp\r3-evidence-*` 与 `D:\记忆工作台\p1d-evidence\*` 为 D/F 的临时副本。
> 契约：[2026-12-14-记忆收口-第四轮-契约增补.md](../../plan/2026-12-14-记忆收口-第四轮-契约增补.md)。

## 0. 文件
| 文件 | 内容 |
|---|---|
| `quality-evidence.json` | P0-quality 真机（3819 副本 + 真实模型 + AUTO_COMMIT=1 + SIDE_MEMORY=1）：主对话/侧聊问句+寒暄 5 轮、对照、pending、quality；含 `mainDeclarativeControl` |
| `real-d-chain.json` / `real-d-artifact.json` | 3819 真机 P1-D：真实模型建任务→memoryRefs/anchors；POST 生成产物→taskId/sourceDetails/trace sources/anchors workRefs |
| `judgment-capture-scripted.json` | P1-E 可复跑脚本（临时副本 fake fetch）证据：6 轮真实管线→route 3/claim 2/artifact 1 + other owner 隔离 + kind/limit |
| `judgments-beta05-real.json` | 3819 真机 judgments：counts.route=7、artifact=3、claim=0（claim 由脚本化证据覆盖）；kind=route 样例 |
| `relation-profile-beta05.json` | 3819 真机 `GET /api/tomorrow/memory/relations/profile`：other 10/eligible 7/sensitive 3；王丽 2、张总 1；unlinked 4 |
| `relation-profile-assessment.md` | P1-F 只读评估（68 行）：泛问 0 命中、A/B/C 策略对比、隐私红线、小账号 ensured、未做/风险 |
| `p1d/` | D 的原语演练 60/60（`checks.json`、`before.json`、`after-*.json`）与真实 chat 入口（脚本化模型）22/22（`summary.json`、`taskwork.json`、`trace-task.json`、`anchors.json`、`turn*.txt`） |
| `p5-tail.txt` | 最终 p5 尾部（4669 tests） |

## 1. P0-quality · 问句/寒暄/请求不入 facts（事故回归）
**事故**：AUTO_COMMIT=1 下 lead 真机 16 轮里 3 条被写进生产：`我睡得好不好`（source side:…）、`你好`（side）、`我是做什么工作的`（source `对话 · 你说的`，tags 产品经理…）。
**根因**：① `autoCommit.js` 的 `QUESTION` 只认问号结尾/吗呢么，不认「好不好」「什么」等；也不看**原话**是不是问句/寒暄/请求 → 直写；② `sideSemanticGate.js` 的 FILLER 无「你好」、INTERROGATIVE 无 A不A → 侧聊直写；侧聊分支未过 `isJunkFact`。
**修复**：`autoCommit.js` 新增 `isQuestionLike/isGreetingOrAck/isRequestLike/isExplicitRemember`；`autoCommitEligible` 对候选文本 & 原话（问句/寒暄/纯请求，且无「记住/记一下…」）都不直写；`isJunkFact` 加寒暄；**问句仍走待确认（既有契约，不丢确认机会）**；`sideSemanticGate` 复用同一判定并加 `isJunkFact` 兜底；`admission.js` 侧聊分支加 `|| isJunkFact(sideText)`。陈述性自述/明说「记住」照常（`memory-auto-commit` 等 72 项既有测试全绿）。
**3819 真机（quality-evidence.json；真实模型）**：
- 主对话 3 轮：`我睡得好不好`、`你好`、`我是做什么工作的`；侧聊 2 轮：`我睡得好不好`、`你好`（conversationId `lead-r3-verify-quality-*`，`TOMORROW_SIDE_MEMORY=1`）→ **新增 facts = 0**（`questionPhase.newFactCount=0`）；仅新增 pending 1 条 `我是做什么工作的`（规则候选，待确认）。
- 对照：主对话 `我最喜欢的颜色是墨绿色` → `memory.updated` + 新 fact `用户最喜欢的颜色是墨绿色。`（source `对话 · 你说的`）；`记住：我喜欢喝乌龙茶` → `我喜欢喝乌龙茶`（autoCommit 剥离版）+ 侧聊原文（side 既有行为）；`我养了一只叫团子的柴犬` / `我家的门牌号是松林路 18 号` → side 原文（对照用了非 main conv，故侧聊也写原文；非问句）。
- 副本 quality：`total` 65→74（含对照/测试事实；无问句/寒暄）；API 200。
- **后续生产集成热修（lead `ea08687f`，master `fbd6cd9e`）**：3803 开着 `TOMORROW_EXTRACT_AUTO_APPLY=1`，pending 自动清扫（~24–30s）把问句「我是做什么工作的」落成 fact（`source 待确认 · 自动记忆`），P0-quality 在生产复发；3819 副本未开 auto-apply 未暴露。热修在 `application/extractAutoApply.js` 加 `autoApplyHoldReason`：**pending 自动清扫同样过非陈述守卫（keptNonStatement）**——候选/原话问句·寒暄·纯请求且未明说「记住」→ 不自动落 facts、保留 pending；陈述/记住照常；+`extract-autoapply-quality.test.mjs`（3 例）、p5 4672。lead 3803 复验：4 问等 70s **+0 facts**、pending 保留；正向 +1；清理后 facts 69 / pending 1。**以后真机验证三开关齐开：AUTO_COMMIT=1 + SIDE_MEMORY=1 + EXTRACT_AUTO_APPLY=1**。

## 2. P1-D · 记忆↔工作 写入侧链接
**3819 真机真实模型**（`real-d-chain.json`、`real-d-artifact.json`）：
1. 主对话「帮我记一件待办：周末带豆包去洗澡」→ 真实模型调 `task_create` → 任务 `task-mxngzy1x-3xbz`：`conversationId=r4d-main-…`、`result.memoryRefs` **3** 条 + `memoryLinks`（factId/label/excerpt/topic/type/source/matchedBy）；`GET tasks/:id/work` → `memoryRefs` 3；`GET memory/:factId/anchors` → `anchors.workRefs` 含 `task… via task.result.memoryRefs`。
2. `POST /api/tomorrow/artifacts`（任务面板生成材料，`{kind:'document',template:'proposal',title:'豆包周末洗澡照护清单',taskId,conversationId}`）→ 201 `pslIXWQbt9hq…`（`sourcesCount=9`、`gaps=4`）；`GET artifacts?taskId=` → 1 条、`sources` 9；`taskWork.memoryRefs` **8**、`artifacts[0].sourceDetailsCount=9/sourceDetails 9`；`trace(taskId)` → `sources=9`、`memoryRefs=8`、`artifacts[0].sources.detailsStored=true / detailsCount=9`（旧 `stored=false` 保留）；`anchors.workRefs` 对前 3 个 factId 均含 **task（via task.result.memoryRefs）+ artifact（via artifact.sourceRefs）**，第 4 个含 artifact。 
**D 副本演练**（`p1d/`）：原语 60/60、真实 chat 入口（脚本化模型）22/22：任务 memoryRefs 3、产物 sources 20（11 memory factId）、taskWork memoryRefs 11/trace sources 11、agentTask `linkedTaskId/projectId`、幂等（重复请求 duplicate，不追加）、owner 隔离（beta04 404 无泄漏）、项目 work/trace agentTask 关联。
**契约**：tasks.result.memoryRefs/memoryLinks；work-artifacts 只增 `sources` 明细（≤20、脱敏、去重）、taskId/projectId/conversationId、taskLinkBasis/projectLinkBasis；agentTask 只增 `userTaskId/linkedTaskId/workTaskId/projectId/workLinkBasis`；读口只增（旧字段/旧形状不动）。**不猜**：显式 id 或文本中完整唯一任务标题（≥3 字）/项目名（≥2 字）；`selectRelevantMemoryRefs` 与 searchTool 词面同口径 topN=3。
**未做/限制**：聊天 `generateDocument`/`generateVisual` 不登记 work-artifacts（既有设计；真实模型这次「做照护清单」走 document 意图 → 聊天文档不产生 work-artifacts sources/关联；要材料/来源走任务面板生成材料或 `artifact_generate`）；日程/例程无外键字段（未改 schema）；旧产物不回填；`memoryRefs` 存在 task.result JSON 内不是独立列。
**测试**：`work-memory-links.test.mjs` 8 pass + 相关既有 116 + 23 pass。

## 3. P1-E · 判断留痕接管线
- `JUDGMENT_KINDS` 只增 `route`；`judgmentLog.js` 新增 `captureChatJudgmentEvent`；`reply.js` 在 `emit` 外层捕获 route/claim/guard/artifact（SSE 原样、顺序不变）；`prepareReply` 内部带 `workMeta`（actor/turnId/conversationId，不外泄）。
- **route**：仅真实 `intent.route`/`route.failed` → kind=route；refs target/decision/reasonCode/routeId/turnId/conversationId/confidence/intent/hop/maxHops；summary「意图路由 → event（ak7-…；高置信；命中规则…）」。
- **claim/guard**：全部 `chat.claim`/`chat.guard` → kind=claim；只存固定 claim 码/corrected/kind/计数；`unbackedActionClaim` 动态片段归一 `unbacked_cancel|reschedule|complete|create|action`；guard `g7.*` 码 + `refs.kind='output_guard'`；不存用户原文/回复正文/被摘除片段。
- **artifact**：`artifact.created`/`artifact_generate` 结果、`generate_document`/`generate_visual_page`（无 artifact.created 也从工具 result 取 hash；visual URL hash）、规则 `worked.artifact`；summary 只含 template/文档/可视化+hash 前 12；refs hash/template/docId/docVersion/taskId/projectId/turnId/conversationId；**不存 title/正文/filename**；无 sourcesCount 不臆造。
- **限额/幂等/fail-open**：沿用 300 字 summary/200 refs/8 basis/500 per actor；捕获白名单+截断；进程内有界 Map 4096（写入成功才占位；同 turn 重试 1 条、换 turnId 照记）；仅 workMeta.turnId+actor 的真实轮记录；内外双 try/catch fail-open；`JUDGMENT_LIMITATIONS` 更新（不再说 claim 0/路由未落盘）；`memory-anchors.test` 只加性断言。
- **证据**：`judgment-capture-scripted.json` — OWNER 6 轮真实 `beginChat` 管线（event 规则路由 / task / chat claim / generate_document / guard + other 1 轮）：`total=6 → route 3, claim 2, artifact 1`；other owner `total=1`（只 route）；`?kind=route&limit=2` count=2；`kind=claim` → `记下了` + `g7.internal_guide`；`kind=artifact` → `生成产物：文档（1_7UHC52XDjh）`；`kind=nope` 400；脱敏断言无「减肥/交周报/季度报告/…」原文。
- **真机 3819**：`judgments-beta05-real.json` → `counts.route=7, artifact=3, claim=0`；`?kind=route` 样例「意图路由 → document（ak7-document-generate；高置信…）」；`?kind=artifact` 含「生成文档：豆包周末洗澡照护清单」（generate_document 留痕，标题来自既有 memory/task 归集，chat.artifact 新条目只存 hash）。claim 由脚本化证据覆盖（真机本轮未触发 claim）。 
- **已知边界**：`TOMORROW_QUALITY_V1=1` 且前移重写成功时，被替换草稿的 claim/guard 已留痕；routeId 仍由目标派生不含 turnId；500 条额度全 kind 共享；跨进程重启同 turn 不去重；同一工作产物可能读口两条 artifact（旧归集 + 新 chat.artifact，按 source 区分）。
- **测试**：`judgment-capture.test.mjs` 9 pass；相关既有 45+44+26 pass（E 报告；`chat-context-provider` 9 个 429 为 chatGate 20 轮/分钟限流，单跑通过，非本批）。

## 4. P1-F · 关系人按人聚合（只读评估 + 最小只读 API；prompt 不变）
- 结论：按人聚合**中等收益**；泛问（我家里人/我朋友/我了解谁/我认识哪些人）retrieve 0 条是缺口；**本轮不注入/不常驻/不进画像**（他人隐私红线 + beta05 图谱仅 2 人有事实）；后续候选 B（仅泛问紧凑名单，默认关、不带正文）或 C（只读工具）。
- 新增：`application/relationProfile.js`（L4 纯读）、`GET /api/tomorrow/memory/relations/profile`（ownerSession；`Cache-Control: private,no-store`）；口径/响应/限额见契约 §4；**零改既有业务文件/prompt/summarySources**。
- 3819 真机：`relation-profile-beta05.json` 200：`otherFacts=10, eligible=7, excluded.sensitive=3, graphPeople=6, peopleWithFacts=2` → **王丽(2，老婆)**、**张总(1，工作)**；unlinked 4（李经理/王总×2/陈客户）；3 条 `others` 正文不返回。F 补充账号：`own-887fac0d` 4/4→3 人；`own-113f95c2` 3 inferred→eligible 0；小账号 ensured 12 个无 summary 账号：`skipped:'model_not_enabled'`、不写画像、退避、逐条常驻 1–4 ≤12。
- 测试：`relation-profile.test.mjs` 7 pass；相关 27+12+21 pass。评估：`relation-profile-assessment.md`。

## 5. 门禁
| 门禁 | 结果 |
|---|---|
| `node scripts/run-p5.cjs` | 本分支验收时（`p5-tail.txt`）：**4669 tests / pass 4668 / fail 0 / skipped 1**，exit 0（基线 4641 +28：quality 4、relation-profile 7、work-memory-links 8、judgment-capture 9）；合入 master 后 lead 加 auto-apply 热修 3 例 → **p5 最终 4672 / 4671 pass / 0 fail / 1 skip** |
| `npx tsc --noEmit` | 0 错误 |
| `npm run build` | 成功（→ 用于 3819 真机；Next 生产构建） |
| `node scripts/db-check.mjs` | PASS（batches 95 / widgets 545 / …） |
| archtest（fiveLayers/layerReview）/ env-registry / data-map | 全绿（新增 2 个 L4 模块归层 + 2 行 layer-review；fix-layer-evidence 重锚 8 行；无新 env；无新持久文件） |
| 真机 | 3819 副本 + 真实模型：P0-quality 5 问句/寒暄 0 新 fact + 对照；P1-D 真任务 memoryRefs→产物 taskId/sourceDetails/trace/anchors；P1-E real judgments route=7/artifact=3；P1-F relation profile 200 |
| 历史时间窗测试 | `work-routing.test.mjs` 顶部冻结 `Date.now=NOW`（仅测试文件）：CST 跨零点时 #4620/#4623 因真实时钟漂移假红（NOW 固定 12-14、humanWhen/「明天」用真实 now）；修复后 9/9 pass，业务语义不变 |

## 6. 风险/部署注意
- 生产部署后需重启 3803 才生效（本轮**未部署**，等 lead 验收/合并）；无新 env 必须项（沿用既有 TOMORROW_MEMORY_* / AUTO_COMMIT / SIDE_MEMORY）。
- P0-quality：问句/请求候选仍可能进 `extract-pending`（待确认）；若 lead 要求「pending 也不进」需再收紧 `isJunkFact`（会改现有「问句进待确认」契约，本轮按卡「或至少进 pending」保留）。**pending 自动清扫已由 `ea08687f` 加上非陈述守卫（`keptNonStatement`）**，不再自动落 facts；pending 本身不会自动消失，需用户确认/拒绝或 lead 清理（长期堆积属产品选择）。
- P1-D：聊天文档（generate_document/visual）不入 work-artifacts（旧设计）；日程/例程未接链接；旧产物不回填；agentTask 显式关联只从 chat route 解析（其他创建入口未传则仍仅 conversation 关联）。
- P1-E：route/claim/artifact 留痕为 additive；如要严格「最终 SSE 口径」需把 claim/guard 捕获移到 final emit（本轮在 reply.js）；动态码归一后回执码非原短语；500 条全 kind 共享。
- P1-F：只读 API 可返回 other 事实正文（仅 owner session；未外发模型）；敏感兜底排除未标注 other；图谱覆盖低（beta05 2 人）；同名子串聚合可能多归。
- 回滚：各模块均为只增字段/只读接口/纯规则；回退对应文件即可（详见契约 §6）。P1-E 若回退，`judgments.json` 已写 route/claim/artifact 条目按 source=chat.* 可留可清。

## 7. 复跑
- 质量证据：启动 3819（`D:\r3tmp\start4.ps1`，数据副本 `D:\r3tmp\run4\data`）→ `node D:\r3tmp\quality-evidence.mjs`（输出 `D:/r3tmp/r4-quality-evidence.json`）；主对话对照 `D:\r3tmp\control-main2.mjs`。
- D 真机：`node D:\r3tmp\real-chain-d.mjs`、`node D:\r3tmp\real-artifact-d.mjs`。
- E 脚本：`node scripts/evidence-judgment-capture-20261214.mjs`（临时目录，fake fetch，不联网、不动仓库 data）。
- 测试：新测试见 §1–4；全量 `node scripts/run-p5.cjs`。
