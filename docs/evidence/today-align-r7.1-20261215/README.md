# R7.1 回炉短轮 · 收口证据与状态（2026-12-15）

> 施工单：`C:\todaycap\handover\R7.1-回炉短轮-验收判定与施工单-20261215.md`（D1–D12）。
> 分支：`dsh/today-align-r7.1-20261215`（从 R7 `afdb7434` 开；已 push；**未合 master、未部署、未写生产、未动演示链**）。
> 分身分支（已合入）：`dsh/ta-a1-r71`、`dsh/ta-a2-r71`、`dsh/ta-a3-r71`、`dsh/ta-a5-r71`、`dsh/ta-p0-r71`、`dsh/ta-p0-write-r71`、`dsh/ta-v1-r71`、`dsh/ta-v2-r71`。Ownership：`docs/plan/agent-ownership-r7.1.md`。
> **状态（诚实）：非模型 Gate 项全绿；最终 Gate 不能判 PASS——DeepSeek 账户 402 Insufficient Balance 使 V1 最终权威复走的模型探针（12/14 U1 + 2 U2）与 V2 最新 build 11/14 探针 BLOCKED-EXTERNAL。其余验证（E1/P0/A1/A2/A3/A5/P0-write/V2 非模型+动态写侧/p5/tsc/build/db/arch/红证）均通过。** 余额恢复后按 §8 补跑即可下最终 Gate 结论。

## 1. 最终数据 / 实例 / 环境
- **最终干净基线：`D:\r3tmp\run7\r71-final3-data`**（A2 curated `r71-after-data` → P0 回填 → 清照护清单 3 个无关 sources + 删 2 条 test-like 任务 + 清 2 条历史 tck GA26/brief-schedule GA26）。**不要再用 `r71-final-data` / `r71-final2-data` 下结论**（前者被 walker 并发写污染；final2 仍含 2 条 test-like 任务，A1 旧 test=0 已由 V2 发现并修正）。
- 干净基线数字：tasks **39**、facts **97**（含 D3 保留 `fact-9046`）、artifacts **1**（照护清单 sourcesCount=5）、docs 1、calendar 1、agentTasks 13、scheduleEvents/routines/projects/notifications 0；P0 coverage **152 nodes / ownerOrphan 0 / sourceOrphan 0 / 199-199 = 100% / crossOwner 0 / legacy 26**（`p0/` 旧扫描为 final2 154/203，已被 final3 取代；最终扫描见 `a1/after/coverage-scan.json` 与 `D:\r3tmp\r71-final3-coverage.json`）。
- **E1（假红确认）**：R7 的 A-S1-01（Today 无批次/无带豆包卡/hero 23）源于 Gate 副本缺生产开关 `FEED_BATCHES=1`。生产 3803 PEB 只读实测（PID 13692）`FEED_BATCHES=1,CARD_SCHEMA_V2=1,REAL_MODEL_ENABLED=1,TOMORROW_CHAT_TASK_RULE=1,TOMORROW_SIDE_MEMORY=1,TOMORROW_CHAT_TOOL_LOOP=1,TOMORROW_QUALITY_V1=1,TOMORROW_MEMORY_AUTO_COMMIT=1,TOMORROW_EXTRACT_AUTO_APPLY=1,TOMORROW_DELIVERY_OUTCOME_JOURNAL=1,TOMORROW_STORE_USAGE/MESSAGES/AGENT_TASKS=dual,...`（完整 79 keys 见 `a1/env-snapshot-3835.json`）。
  - `scripts/today-align/env-snapshot.mjs` 新增：`--from-ps1/--from-env --check --base`；audit `--env-ps1/--env-snapshot`，缺 env 快照或关键 flag 不对 → gate fail（`envGate`）；`run-today-align.ps1` 默认带 env 检查。
  - `D:\r3tmp\start-r71-gate.ps1` / `start-r71-final*.ps1` 由 runtime-switches + PEB 生成（同名 `scripts/ops/runtime-switches.json`；仅放宽 `TOMORROW_CHAT_RATE_MAX=0`/`DAILY_TOKEN_BUDGET=0` 走查非功能 flag，记入 `allowedOverrides`）。
  - E1 实测 3835：`/api/tomorrow/feed/batches` 200，今日 `dayKey 2026-12-15 count=1 items=[task-mxni1e6k-bjt1 带豆包去洗澡]`；`/api/tomorrow/brief counts {cards:1, firstCard:带豆包, pendingTasks:28→final3 17}`；V1 复验：批次流 4 slots 渲染、首卡=带豆包、TCK「待办·报销单」降到批次之下、`。，` 0 次。

## 2. 决策 D1–D12 落地
| 决策 | 结果 | 证据/备注 |
|---|---|---|
| D1 P0 全来源 | **PASS（final3 conditional）**：152 nodes/0 orphan/199-199/legacy26；fact.workRefs 仅工作引用必达 7/7（audit 口径 5/5）；写侧补 facts/tasks/routines/notifications/documents/artifacts/chat-reminder 日程；**V2 动态写侧 live 9/9 PASS** | `p0/`、`p0-write/`；动态：3843 写后 158 nodes/209-209/workRefs 9/9/scheduleEvent.source 1/1/anchor 3/3；**未做**：scheduleEvents 无真实锚点的手工 API POST 仍不会自动带来源、projects 列迁移、其他建任务入口（列出）；修正规则文档在 `p0/README.md` / `workOverview.js` CONDITIONAL_RULES |
| D2 QA 金丝雀 | 归档 meta_test（`factKind=qa_canary_password`）；不保留为 user_fact | `a2/README.md`、`classification-counts` |
| D3 旧材料 | 旧客户提案/旧周报等归档（备份可恢复）；照护清单保留、sources 清至 5（保留 task+4 facts：3490/db73/6416/9046），**fact-9046 保留**，无 dangling；旧 origin 不再 null | `a2/`、`work-artifacts.json`；A1 D3 legacy 仅对“被存活 artifact 引用的 meta”单列（未引用照报；移除引用即恢复违规；单测+红证） |
| D4 任务重复/冲突 | 睡觉×3→1、开会×2→1、取快递/取快递→1、交季度报告×2→1（最新原话）；另 `plan-190fecb`(GA26 desc 开会)、`plan-94a2`(一分钟后) 按 test 删除；任务 129→41→**39**；hygiene duplicate/conflict/test=0；longOverdue=1（跟王总开会，advisory） | `a2/`、final3、A1 `tasks_hygiene` |
| D5 客户版 | A3：严格整理仅用于**客户版**（≤3 需确认、无待补/空表/空节，回复数字对账）；周报模板/内部提案保留原结构（lead 依 V1 旧 build 待确认 S1 修 route 作用域；43 targeted tests pass；**需余额恢复后最终 build 再实测**） | `a3/`、`docs/plan/R7.1-活材料-修订说明.md`；V1 旧 build 14/14 中文案：客户版 0 待补、3 确认 |
| D6 weekly 新版本 | `registerChatArtifact` 按 docId+docVersion 每版本一行（旧行保留、旧 hash 可下载），新版本进 `/artifacts`、taskWork/projectWork/trace；R3 测试按 D6 更新 | `a3/` probe；V2 3838 14/14：p08 新 hash listed/task 锚定、p09 v2+v1 均在列表、p07 版本保留 |
| D7 动态标签 | 默认「AI 资讯（默认版块）· 可在「版块说明」里改主题」；仅 customPrompt 才显示当前主题；public 0 处「按你的指示」 | A5 `r71-a5-quality.test.mjs`；V2 extras、V1 3841 已验 |
| D8 全景/照见 | 全景内部字段清零、risk-watch 人话；照见 hot additive topic/label、只展示≥2、无元词；hot/bundles/proactive 质量闸 | V2 extras 10/10、D8 5 端点 0 内部字段；V1 已验 |
| D9 U2 | 复盘记忆新增=实际（V1 实测 U2 1 条=1；A5 重读修复）；简单偏好不进重要发现；`。，` 清洗；成就不再写 raw facts（旧 35 system_outcome 归档） | A2/A5；V1 3841 实测 `。，`0、U2 重要发现自然、记忆 45 无成就/验收；V2 D9 PASS |
| D10 管理端/杂项 | 后置：/admin/params 404、/manage.html 壳、先逛逛铃铛、记一件事只进记忆、S4/S7 | V1 §13.4 S2 列表 |
| D11 证据卫生 | **已做**：移出 10 个 >1MB/raw 文件（5 个 p5-tail、curate-undo×2、user-walk before/after/r71 JSON）到 `C:\todaycap\r7.1-evidence-archive\`；只留摘要/脚本/代表截图 | 见 `EVIDENCE-ARCHIVE.md`；p5 只留 `p5-summary.txt`（全日志在 `C:\todaycap\r7.1-evidence-archive\p5-r71-final.log`） |
| D12 安全边界 | 未写生产/未部署/未 push master/未动演示链；curation/backfill 只副本（`r71-backup`、`p0-backup-*` 可恢复）；未提交密钥/生产数据 | — |

## 3. A1 自动化审计（最终 final3）
- **`gate=pass · score=100 · violations=0（p0=0,p1=0）· 10/10 域绿`**：static/routes/brief/facts/insights/tasks/materials/feed/source/cross_reads 全 100/0。
- **E1 envGate=pass**（79 keys；live FEED_BATCHES/CARD_SCHEMA_V2 true；feed/batches 200 今日 1 带豆包）。
- **coverage-scan PASS**：152 nodes / ownerOrphan 0 / sourceOrphan 0 / 199-199 / legacy 26；D1 audit `total 46 / required 5 / covered 5 / info 41 / dangling 0 / verified`。
- **红证 9/9**；**自测 23/23**；`run-today-align.ps1` exit 0。
- **V2 发现的审计假绿已修**：`tasks_hygiene` 测试任务判定复用产品 `taskQuality.isTestTask`（标题+name+description+result.sourceText/title）；final3 `tasks total 19/open 16/testOrSeed 0/duplicate 0/conflict 0/overdue 1 advisory`；反例 final2 正确报 2 条并点名。
- 残余：D3 legacy `fact-9046` 单列（读口隐藏）；long overdue 1 条 advisory「跟王总开会」（§5 非红线，仍显式 warning）。
- R7 before（修正后）96 违规/score 9/0 域绿 → R7.1 final **0/100/10 域绿**（E1 中间 r71-e1-data 18/score65）。
- 证据：`a1/after/{after.json,after-summary.md,audit-summary.txt,env-snapshot.json,env-gate.json,coverage-scan.json,red-proofs.json,audit-self-test.txt,run-meta.json,README.md}`（final3 口径 13:41:34Z）。

## 4. 独立验证
### V1 fresh-eyes（报告 §12 E1、§13 R7.1；`shots/r71/**` 79 张）
- **外部阻塞**：3841 最终 build 模型探针 **12/14 U1 + 2 U2 轮次 = DeepSeek 402** → 最终权威复走**未完成**，Gate 不判 pass；6 项 provisional（仅可验证 UI）：懂我 4 / 真实感 4 / 鲜活 4 / 可信 3 / 顺手 4 / 材料 **未评(402)**。
- **已验通过（只读 UI）**：Today hero/brief/批次/首卡/TCK 降位/`。，`0；计数同源 17=17、任务 21 卡、duplicate0/conflict0、交季度报告1、睡觉1、无 GA26/验收；记忆 45 条无验收/成就/开发者、fact-9046 隐藏、画像自然；通知空；照见自然洞察+主题名；动态/全景人话；U2 新号：空态/记忆 1 条/复盘新增 1=1/重要发现自然/无 `。，`/隔离 404；768/1280 无溢出（任务页 768 仍有 45px 溢出见残余）；CST/PST 均周二、brief/批次一致；pageerror=0。
- **已修/待复验**：V1 在旧 build（r71-build1）实测的两项“待确认 S1”——**周报模板.docx 截断（缺 1–4 段）/内部提案表只 1 行**——lead 已把严格 gaps 整理仅限客户版（周报模板/内部提案恢复原结构，43 tests pass）；**需余额恢复后 final3+最新 build 复验**。
- S2：768 任务页横向 45px 溢出；点子空态泄漏上游 402 原始错误；点子一条星期瑕疵；导航先逛逛仍部分遮挡；管理端/杂项 D10。
- 旧 build 补充：3836 21:32–21:34 真实模型 **14/14 探针成功**（回复/日期正确；客户版 0 待补/3 确认；organize 周二；新周报 docId 登记）——未保存正式 evidence，仅补充记录，不冒充最终；日志/抽取在 `evidence/r71-oldbuild-*`。

### V2 红队（`cross-validation.md` R7.1 段；`v2/r71/**`）
- **S0=0 / S1=0（V2 范围）**；非模型项全绿；两处曾报 S1 均已修并经**离线+3843 live 复测**：
  1) **动态写侧 coverage**：修复 `chatArtifactRegistry`+`workPipeline` 产物 sources/sectionRefs→fact.workRefs 真实投影、`memoryTaboo.patchFact` 更正保留 workRefs、scheduleEvents 迁移 057 + chat reminder/tool 写真实会话来源。**3843 live 9/9 PASS**：新 fact→POST artifacts(v2,真 taskId)→workRefs 含 artifact→PATCH correct 保留→聊天 `明天下午提醒我交方案` 事件 `source_kind=chat/conversation/turn`；写后副本 **158 nodes / 209-209 / workRefs 9-9 / scheduleEvent.source 1/1 / anchor 3/3 / orphan 0 / gate PASS**。
  2) **A1 test 假绿**：已修并反例回归（final2 报 2 / final3 0）；D3 legacy/advisory 复核非放水。
- 其他：allowlist 8/8、红证 9/9、变体 8/8；注入全清（10 污染→0）；越权全 PASS；时区 4/4；extras 10/10；D7/D8/D9 PASS；主段 30/32（仅历史 tck 与新号 tck 不重生成 S2；final3 已清 tck GA26×2）。
- **模型探针**：旧 build 3838 **14/14 PASS**（D6 weekly 新版本/客户版 v2/版本历史/任务锚定均验）；最新 build 3839 仅 p01/p10/p11 通过，**11 条 BLOCKED-EXTERNAL(402)**（报告透明标注；旧结构化 JSON 被覆盖，日志+10 份产物原文在 `v2/r71-probes/`）。
- S2/残余：fact-9046 raw 保留（读口隐藏；照护清单展开来源仍见其 label）；archived 验收项目/scheduleEvents 旧测试行/tck 1 条旧“测试”卡（archive/export 含归档测试数据）；新号建今日任务后 tck/today 不重生成；无锚点手工 API POST 日程不会自动带来源（chat/tool 已带）；projects 写侧列迁移未做；其他建任务入口未接 source*。

## 5. 门禁（最终）
| 项 | 结果 |
|---|---|
| E1 环境对账 | **PASS**（envGate 79 keys/关键 flags/live feed-batches 200 今日 1 带豆包；缺 flag→Gate fail 已单测+红证） |
| P0 coverage（final3） | **PASS**：152 nodes / 0 orphan / 199-199 / legacy 26；写侧动态 live PASS 9/9 |
| A1 audit（final3） | **PASS**：0 违规 / score 100 / 10/10 域绿；各域 100/0；E1 pass；D1 verified；红证 9/9；自测 23/23 |
| V1 最终复走 | **BLOCKED-EXTERNAL**：UI/数据/响应式已验无已证实 S1；模型探针 402（12/14 U1 + 2 U2）；6 项 provisional（材料未评）→ 不能判 S0/S1=0/每项≥4 |
| V2 全量 | **非模型范围 PASS（S0=0/S1=0）**；动态 live PASS 9/9；allowlist/红证/变体 PASS；**最新 build 模型探针 11 条 402**（旧 build 14/14） |
| p5 | **4810 tests / 4809 pass / 0 fail / 1 skip，exit 0**（`p5-summary.txt`；`p5TestFiles` 602；manifest cases 4810；比 R7 +27，含 A1/A3/A5/p0-write 新测试） |
| tsc / build / db-check / arch | **tsc 0**；**npm run build 成功**；**db-check PASS**；layerReview+fiveLayers+env-registry+data-map **21 pass / 0 fail**（含新模块归层/证据锚点修复） |
| 红证/变体 | A1 红证 9/9 + 自测 23/23；P0 red-proof 9/9+R10；V2 变体 8/8、allowlist 8/8 |
| D11 证据卫生 | 已做：10 个 >1MB/raw 文件移出仓库到 `C:\todaycap\r7.1-evidence-archive\`；p5 只留摘要 |
| 生产边界 | 未写生产/未部署/未 push master/未动演示链；副本备份可恢复 |

## 6. 最终判定
- **非模型 Gate 全绿；最终 Gate 未判 PASS（BLOCKED-EXTERNAL）**：唯一阻断是 DeepSeek 账户余额 402，导致 V1 最终权威复走未完成（材料/客户版/澄清/偏好等 12+2 轮未在最终 build 复验）与 V2 最新 build 11/14 探针无法跑。**不把外部阻塞伪装成通过，也不把旧 build 的 14/14 说成最终权威。**
- 已确认关闭的关键问题：E1 假红（Today 批次/首卡/hero 23）；A1 after 96→0 违规/10 域绿；P0 全来源 152/0/199-199；D2–D4/D9 数据（金丝雀/旧材料/重复冲突/通知/成就/偏好/复盘/标点）；D5 客户版；D6 weekly 新版本；D7/D8 标签/全景/照见；A1 test 假绿；V2 动态写侧（workRefs correction/schedule source）。
- 待余额恢复后的**唯一补跑**（约 10–15min）：
  1) 用 `r71-final3-data` 干净副本 + 新 authn + 最新 build 起干净实例（勿复用被 walk 写过的 `r71-final-v1-data`/`v2b-data`；`start-r71-final*.ps1` 仅换路径/端口）；`envGate` 同款。
  2) V1 `--phase r71 --mode all --probes all` 完整复走：确认两项旧 build 材料缺陷已被 route 作用域修复（周报模板 5 段/表格完整、内部提案表行完整）、最终 6 项每项≥4、S1=0；目视 final3 无 GA26/旧 tck。
  3) V2 全量复测（14/14 探针 + extras/动态写侧 + allowlist/变体）；如需可由 lead 直接跑 `verify-v2-r71*`。
  4) lead 独立重跑 A1/coverage/p5 后，按施工单 Gate pass 定义决定合并/部署/生产 apply。

## 7. 分支 / 提交（最终以 `git log` 为准）
- 集成分支 `dsh/today-align-r7.1-20261215`：起始 `afdb7434`；关键 commits：`bf0bc357`(A3)、`f4306838`(A5)、`0d0be869`(V1/V2 E1)、`8e43ccf8`(A2)、`75c1b6cf`(P0)、`fa1fa551`(artifact workRefs+memory 隐藏)、`6d1d0e28`(A1 final2)、`9d475202`(A1 final3)、`3b9acc4c`(correction+schedule source+057)、`67897a41`(V1/V2 报告)、`a4c6e055`(旧 contract 测试/ V2 final/p5 4810)、最终以 HEAD 为准。
- 独立分支均已 push：`dsh/ta-a1-r71 @ fa2c1704`、`dsh/ta-a2-r71 @ 6563cb35`、`dsh/ta-a3-r71 @ 0f1ddee7`、`dsh/ta-a5-r71 @ b1722039`、`dsh/ta-p0-r71 @ 6924e578`、`dsh/ta-p0-write-r71 @ 354d6f03`、`dsh/ta-v1-r71 @ c5606f05`、`dsh/ta-v2-r71 @ fe7f00ae`。
- 数据副本：`r71-after-data`(A2 curated)、`r71-final2-data`、`r71-final3-data`(最终干净)、`r71-final-data`(被 walk 写过，勿作基线)；备份 `r71-backup`、`p0-backup-*`、`r71-final2-backup`；验证副本 `r71-undo-copy`/`r71-restore-copy`/`r71-final-restore-verify`。
- 归档：`C:\todaycap\r7.1-evidence-archive\`（10 个大/raw 文件 + 最终 p5 全日志）；说明见 `EVIDENCE-ARCHIVE.md`。
