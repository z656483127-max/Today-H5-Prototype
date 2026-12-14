# R7.1 回炉短轮 · 收口证据与状态（2026-12-15）

> 施工单：`C:\todaycap\handover\R7.1-回炉短轮-验收判定与施工单-20261215.md`（D1–D12）。
> 分支：`dsh/today-align-r7.1-20261215`（从 R7 `afdb7434` 开；已 push；**未合 master、未部署、未写生产、未动演示链**）。
> 分身分支（已合入）：`dsh/ta-a1-r71`、`dsh/ta-a2-r71`、`dsh/ta-a3-r71`、`dsh/ta-a5-r71`、`dsh/ta-p0-r71`、`dsh/ta-p0-write-r71`、`dsh/ta-v1-r71`、`dsh/ta-v2-r71`。Ownership：`docs/plan/agent-ownership-r7.1.md`。
> **状态（最终）：Gate PASS（全过）。** 首轮最终复走遇 DeepSeek 402（外部余额），由用户授权改用**当前可用 key**（运行时注入、不落仓库/不打印）后完成最终权威复验：**V1 S0=0 / S1=0 / 6 项体感 4/4/4/4/4/4（14/14 探针真实模型）**；**V2 S0=0 / S1=0（14/14 探针 + extras 10/10 + 动态写侧 after-all 269/269、workRefs 18/18 PASS）**；**A1 audit 0 违规/score 100/10 域绿**；**P0 coverage PASS**；**p5 4810/4809/0/1 exit0**；tsc/build/db-check/arch/红证/变体/D11 全过。仅余 S2（见 §6）与 lead 独立重跑/合并/部署/生产 apply。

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
- **首轮模型复走遇 DeepSeek 402（外部阻塞，如实保留记录）**：3841 最终 build 12/14 U1 + 2 U2 轮次 402 → 未完成；随后用户授权用当前可用 key，在 **3844（最终干净 `r71-final3-data` 副本 + 完整模型）** 重做完整权威复走（`--phase r71final`，342s，14/14 U1 探针 + 4/4 U2 轮次真实模型成功，0 pageerror/0 超时/0 402）→ **S0=0 / S1=0**。
- **最终 6 项体感（before → R7 after → R7.1 final）**：懂我 2→4→**4**；真实感/无测试味 1→3→**4**；鲜活感 2→3→**4**；可信感 2→3→**4**；顺手/想用 2→3→**4**；材料像人写的 2→3→**4**。每项 ≥4 且 ≥ before。
- **已验通过（只读 UI）**：Today hero/brief/批次/首卡/TCK 降位/`。，`0；计数同源 17=17、任务 21 卡、duplicate0/conflict0、交季度报告1、睡觉1、无 GA26/验收；记忆 45 条无验收/成就/开发者、fact-9046 隐藏、画像自然；通知空；照见自然洞察+主题名；动态/全景人话；U2 新号：空态/记忆 1 条/复盘新增 1=1/重要发现自然/无 `。，`/隔离 404；768/1280 无溢出（任务页 768 仍有 45px 溢出见残余）；CST/PST 均周二、brief/批次一致；pageerror=0。
- **旧 build 两项“待确认 S1”已消除（3844 最终实测）**：周报模板→`周报模板 · 每周五填.docx` 310 字、一~四段完整+填写提醒；内部提案→`客户提案 · 报价 / 案例 / 交付周期.docx` 三块齐全；11 份材料正文全部 `待补=0`、无复读/空节/空表格；客户版 678 字、待补 0、3 条「需要您确认」=gaps=3、docV=2；**artifacts 11 条全部登记（unlisted probe links=0）**。
- **最终已验**：Today hero 周二/1 张带豆包/brief「15 件待处置」=hygiene pending 15=任务提示条 15、19 卡、testTasks/testOpen/archiveCandidates=0、duplicate/conflict=0、无 GA26/验收（final3 生效）；记忆 45 条无验收/成就/开发者/fact-9046；通知空；照见自然洞察+主题名；动态诚实/全景人话；U2 facts 2、复盘「记忆新增 2 条」=2、重要发现仅计划/无偏好、无 `。，`、无 402 原文、点子无星期错、1 个澄清问题、越权 404；768 除任务页外无溢出、1280 五页无溢出、深浅跟随、CST/PST 均周二。
- S2（不阻断）：**768×900 任务页横向 813/768 溢出**（`.task-card` 两列 420px 第二列超宽；390/1280 无）；材料统一机器后缀「需你确认（来源里没有可核对的内容）」；`todo-plan` 回复尾部系统备注；周报模板“每段留三行”与实际一示例+空行小差；D10（先逛逛铃铛/管理端/登出 host/4xx）；未逐项下载旧 hash/版本历史（U2 2=2 已验；U1 复盘 4 未逐条对表）。
- 旧 build 补充：3836 21:32–21:34 真实模型 **14/14 探针成功**（回复/日期正确；客户版 0 待补/3 确认；organize 周二；新周报 docId 登记）——未保存正式 evidence，仅补充记录，不冒充最终；日志/抽取在 `evidence/r71-oldbuild-*`。

### V2 红队（`cross-validation.md` R7.1 最终回测 §F.1–F.5；`v2/r71final/**`、`v2/r71final2/**`）
- **最终 S0=0 / S1=0（V2 范围）；模型探针 14/14 PASS；主段 31/32（唯一 FAIL `realtime.tck_reflects_new_task` = S2 新号 tck 不重生成）；extras 10/10；envGate 113/0；变体 8/8、allowlist 8/8、红证 9/9；注入 10 污染→0、legit reflected；时区 4/4；越权全 PASS；重复冲突/材料/纠正/重登 PASS**。最终 3846 build（main `87d5b401`）clean coverage **152/199-199/workRefs7-7/legacy26**；写后动态 **after-all：先 RAW 因 authz 探针测试事件（无真实来源，不编造）sourceOrphan 1，透明归档该测试事件+派生提醒后 → 197 nodes / ownerOrphan0 / sourceOrphan0 / edges 269-269 = 100% / workRefs 18-18 / scheduleEvent.source 1/1 / anchor 12-12 / gaps [] / gate PASS**。
- **三处曾报 S1 均已修并经最终 live 复测**：
  1) **动态写侧 coverage**：修复 `chatArtifactRegistry`+`workPipeline` 产物 sources/sectionRefs→fact.workRefs 真实投影、`memoryTaboo.patchFact` 更正保留 workRefs、scheduleEvents 迁移 057 + chat reminder/tool 写真实会话来源。**3843 live 9/9 PASS**：新 fact→POST artifacts(v2,真 taskId)→workRefs 含 artifact→PATCH correct 保留→聊天 `明天下午提醒我交方案` 事件 `source_kind=chat/conversation/turn`；写后副本 **158 nodes / 209-209 / workRefs 9-9 / scheduleEvent.source 1/1 / anchor 3/3 / orphan 0 / gate PASS**。
  2) **A1 test 假绿**：已修并反例回归（final2 报 2 / final3 0）；D3 legacy/advisory 复核非放水。
  3) **legacy PATCH（UI 无 mode 的「更正/设禁忌/恢复」）丢 workRefs**：V2 在 3845 live 发现唯一缺口 → `application/memory.js ownerMemory.update()` 保存后按原 workRefs 幂等补回（`7e327ba3`）→ V2 离线 7/7 + 3846 live（UI 同款无 mode PATCH）workRefs 保留，after-all 269/269 PASS。
- 其他：allowlist 8/8、红证 9/9、变体 8/8；注入全清（10 污染→0）；越权全 PASS；时区 4/4；extras 10/10；D7/D8/D9 PASS；主段 30/32（仅历史 tck 与新号 tck 不重生成 S2；final3 已清 tck GA26×2）。
- **模型探针**：3838 旧 build 14/14 → 余额阻塞 3839 仅 3 通过（如实保留）→ **3845 最新 build 14/14 PASS**、**3846 最终 build 14/14 PASS**（D6：p07 doc-338d048f v1+v2 均在列表；p08 「本周周报」task 锚定/gaps0；p09 v2+gaps3 + v1 在列表；p14 周报模板通用版；p04/p05 gaps0；模板均 null；旧 hash/版本历史经 V2 见证）。
- S2/残余：fact-9046 raw 保留（读口隐藏；照护清单展开来源仍见其 label）；archived 验收项目/scheduleEvents 旧测试行/tck 1 条旧“测试”卡（archive/export 含归档测试数据）；新号建今日任务后 tck/today 不重生成；无锚点手工 API POST 日程不会自动带来源（chat/tool 已带）；projects 写侧列迁移未做；其他建任务入口未接 source*。

## 5. 门禁（最终）
| 项 | 结果 |
|---|---|
| E1 环境对账 | **PASS**（envGate 79 keys/关键 flags/live feed-batches 200 今日 1 带豆包；缺 flag→Gate fail 已单测+红证） |
| P0 coverage（final3） | **PASS**：152 nodes / 0 orphan / 199-199 / legacy 26；写侧动态 live PASS 9/9 |
| A1 audit（final3） | **PASS**：0 违规 / score 100 / 10/10 域绿；各域 100/0；E1 pass；D1 verified；红证 9/9；自测 23/23 |
| V1 最终复走 | **PASS（3844，clean final3）**：**S0=0 / S1=0 / 6 项 4/4/4/4/4/4**；14/14 U1 探针 + 4/4 U2 轮次真实模型；11 份材料待补0/客户版 gaps3/周报模板完整/内部提案三块；artifacts 11 全登记；Today/计数/记忆/通知/照见/动态/全景/U2/响应式/时区全验 |
| V2 全量 | **PASS（最终 S0=0/S1=0）**：14/14 探针、extras10/10、主段31/32（仅 tck S2）、after-all 269/269 100%/workRefs18/18、clean 152/199-199、变体8/8/allowlist8/8/红证9/9、注入全清、越权/时区全 PASS；legacy PATCH S1 修复后 live PASS |
| p5 | **4810 tests / 4809 pass / 0 fail / 1 skip，exit 0**（最终复跑于 `7e327ba3` 之后；`p5-summary.txt`；`p5TestFiles` 602；manifest cases 4810） |
| tsc / build / db-check / arch | **tsc 0**；**npm run build 成功**；**db-check PASS**；layerReview+fiveLayers+env-registry+data-map **21 pass / 0 fail**（含新模块归层/证据锚点修复） |
| 红证/变体 | A1 红证 9/9 + 自测 23/23；P0 red-proof 9/9+R10；V2 变体 8/8、allowlist 8/8 |
| D11 证据卫生 | 已做：11 个 >1MB/raw 文件移出仓库到 `C:\todaycap\r7.1-evidence-archive\`（含 V1 最终 user-walk-r71-final.json）；p5 只留摘要 |
| 生产边界 | 未写生产/未部署/未 push master/未动演示链；副本备份可恢复 |

## 6. 最终判定
- **Gate PASS（全过）**：E1 + P0 + A1 audit + V1（S0=0/S1=0/6 项 4/4/4/4/4/4）+ V2（S0=0/S1=0；探针14/14；动态 after-all 269/269 100%）+ p5/tsc/build/db-check/arch + 红证/变体 + D11 卫生。首轮 DeepSeek 402 外部阻塞已按用户授权用当前可用 key 在**全新干净 final3 副本 + 新 authn + 最新 build** 上完成最终权威复验（3844 V1；3845/3846 V2）；旧 build 发现的问题（周报模板截断/提案表格缺行/动态 workRefs）均已修并复验。
- **仅余 S2（不阻断）**：见 §4 末尾（768 任务页横向溢出；材料机器后缀/系统备注/小文案；D10 后置；tck 新号不重生成；fact-9046 raw/归档项目/旧 scheduleEvents/旧 tck 测试卡；无真实锚点手工 API 日程不自动带来源；projects 列迁移/其他任务入口 source*）。
- **Lead 后续（不属本轮代做）**：独立重跑 `run-today-align`（prod-like env+冻结 final3）+ p5 + 红证 → 审 diff/证据 → 备份生产 → apply A2 curate/P0 回填（A 方案：归档可恢复；保留 demo 链/照护清单 fact）→ 部署 → 生产只读 smoke → 恢复演练 → beta-1。
- 已确认关闭的关键问题：E1 假红；A1 96→0/10 域绿；P0 152/0/199-199 与写侧动态 100%；D2–D4/D9；D5 客户版；D6 weekly 新版本；D7/D8；A1 test 假绿；V2 动态 workRefs（artifact 投影/correction/legacy PATCH/schedule source）；旧 build 材料截断/表缺行。

## 7. 分支 / 提交（最终以 `git log` 为准）
- 集成分支 `dsh/today-align-r7.1-20261215`：起始 `afdb7434`；关键 commits：`bf0bc357`(A3)、`f4306838`(A5)、`0d0be869`(V1/V2 E1)、`8e43ccf8`(A2)、`75c1b6cf`(P0)、`fa1fa551`(artifact workRefs+memory 隐藏)、`6d1d0e28`(A1 final2)、`9d475202`(A1 final3)、`3b9acc4c`(correction+schedule source+057)、`67897a41`(V1/V2 报告)、`a4c6e055`(旧 contract 测试/ V2 final/p5 4810)、最终以 HEAD 为准。
- 独立分支均已 push：`dsh/ta-a1-r71 @ fa2c1704`、`dsh/ta-a2-r71 @ 6563cb35`、`dsh/ta-a3-r71 @ 0f1ddee7`、`dsh/ta-a5-r71 @ b1722039`、`dsh/ta-p0-r71 @ 6924e578`、`dsh/ta-p0-write-r71 @ 354d6f03`、`dsh/ta-v1-r71 @ c5606f05`、`dsh/ta-v2-r71 @ fe7f00ae`。
- 数据副本：`r71-after-data`(A2 curated)、`r71-final2-data`、`r71-final3-data`(最终干净)、`r71-final-data`(被 walk 写过，勿作基线)；备份 `r71-backup`、`p0-backup-*`、`r71-final2-backup`；验证副本 `r71-undo-copy`/`r71-restore-copy`/`r71-final-restore-verify`。
- 归档：`C:\todaycap\r7.1-evidence-archive\`（10 个大/raw 文件 + 最终 p5 全日志）；说明见 `EVIDENCE-ARCHIVE.md`。
