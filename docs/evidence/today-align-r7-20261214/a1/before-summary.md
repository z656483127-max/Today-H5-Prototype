# A1 审计/红证 · before 摘要（Today-Align v1）

- 生成时间：2026-12-14T20:41:53Z（Asia/Shanghai 业务日 2026-12-15）
- 数据：`D:\r3tmp\run7\a1-before-data`（只读静态快照；`app.sqlite`/`memory.json`/`work-artifacts.json` 等只读打开）
- 读口：`http://127.0.0.1:3831`（hybrid：brief/insights/candidates/collect/suggestions/artifacts-list/trace 用 live 只读 GET；未调用写接口/未触发模型）
- owner：`beta05` → `own-29f1a908-8be1-4369-844e-5a1c565869ec`
- 版本指纹：`v1-b2ca61dbe84b3672ac32adb26939cf6d`
- **gate=fail · score=9 · violations=96（p0=80, p1=16）· 10/10 域有违规**（9 内容域 + cross_reads）

| 域 | 权重 | score | violations | p0 | p1 | coverage |
|---|---|---|---|---|---|---|
| static_surfaces | 12 | 0 | 27 | 23 | 4 | ok |
| routes | 10 | 65 | 2 | 1 | 1 | ok |
| brief_consistency | 14 | 0 | 7 | 4 | 3 | ok |
| facts_hygiene | 14 | 0 | 5 | 5 | 0 | ok |
| insights_quality | 10 | 0 | 19 | 13 | 6 | ok |
| tasks_hygiene | 12 | 0 | 7 | 6 | 1 | ok |
| materials_quality | 14 | 0 | 14 | 14 | 0 | ok |
| feed_truth | 6 | 50 | 2 | 2 | 0 | ok |
| source_truth | 6 | 0 | 8 | 8 | 0 | ok |
| cross_reads | 8 | 0 | 5 | 4 | 1 | ok |

## 每域违规 top / 代表证据

- **static_surfaces（27）**：灵感 `PROMPTS` 6 句仍渲染（`public/tomorrow-inspiration.js:10-15`；allowlist `route-regression-old-prompts` 因 `PROMPTS.forEach/data-tmn-prompt` 仍 live → `exemptionsRejected` 6）；主聊 4 chips（`public/tomorrow.html:796-799`，含 `data-vizchip` 生成可视化页）；旁聊 4 chips（`public/js/tomorrow-chat.js:2585-2588`）；Today 快捷 4（`tomorrow.html:256-259`）；v4Quick 3 起步项（`tomorrow-v4.js:402-404`）；TIPS 2（`tomorrow-v4.js:1156-1157`）；聊天输入框 placeholder 4 处（`tomorrow.html:831` + `tomorrow-chat.js:902/916/933`）。allowlist 实际应用 0。
- **routes（2）**：`chat_layer_route_mismatch` —「给这件事列个待办计划」composerRoute=chat、routeIntent=chat，但聊天层 `deterministicTaskEligible=true` → `/api/chat` 实际 `ak7-task-explicit` 落 task；`dynamic_suggestions_missing` — `/api/tomorrow/suggestions` 404（当前只有静态候选句）。静态候选 17 条 + skills 6 条全部过 route 合法性（含 visual/organize/retro、真提醒探针）。
- **brief_consistency（7）**：缺 `counts`/`asOf`/`businessDate`/`dataVersion`；文本「今天 1 件事」vs 今日批次 28；文本首卡「带豆包去洗澡」vs 批次首卡「买牛奶」；「还有 1 件未处理」vs 任务 store 独立计数 79（plan 且 disposition pending/空）。
- **facts_hygiene（5）**：memory facts 70 条中 meta_test 15（GA26测试员/验收任务/虚构事实验收/测试口令/开发者/演示文稿11页 等）、system_outcome 8（我替你办成了…）；memorySummary profile 文本+basis 命中；proactive queue 44 条命中；insights 测试来源 1 处。
- **insights_quality（19）**：照见候选 question/greeting/meta 噪声 10（我是做什么工作的/我平时爱喝什么/我住在哪个城市/我睡得好不好/你好/被检索的记忆/people/life/health…）+ 缺来源/类型 4；重要发现测试来源 2、低质主题 1、缺 type 2。
- **tasks_hygiene（7）**：测试/验收/seed open 任务 52 条；重复组 3（交季度报告、取快递/去取快递、睡觉）；冲突截止组 2（交季度报告 2 个 due、取快递 2 个 due）；长期逾期 3（跟王总开会、和李总开会×2）。demo 链 `task-mxni1e6k-bjt1` 带豆包去洗澡未判测试/重复。
- **materials_quality（14）**：模板截胡 8 条探针（做一份客户提案/写本周周报/做个方案/做一个可视化页/把今天的安排做成可视化页/生成一份客户提案文档/给客户提案生成一份提案文档/给我做一份周报 → proposal/weekly/plan/timeline 等）；客户提案同源复读 3（fact-925 ×2、fact-52af ×2、fact-c26 ×5 节）+ sourcesCount5/sources0 + 5 个 refs 未列入 manifest；无关源：周报 1（「我周五要交方案…」）、照护清单 4（周五交方案/派发后台任务/验收任务a5be3a开会/这周任务堆了8个）、时间线 1（未关联的「带豆包去洗澡」任务）。
- **feed_truth（2）**：`tomorrow-chat.js:15`「按你的指示筛的资讯」+ `:3038`「下次按新指示筛」；stub-fetch 探针（prompt=股票）返回 3 条含 2 条非股票（AI/旅行）→ `promptFiltered:false`，实现仅 `aiWanted` 二值 AI 过滤。
- **source_truth（8）**：chat/memory/task/calendar/file/voice/device/mcp 共 8 个非 mock 源 status=active，但 probe itemCount=0、lastCollectedAt=null、todayTotal=0；health（演示 mock）按文案允许。
- **cross_reads（5）**：客户提案/周报/2×今天的安排 缺 `origin`（4）；care-list raw origin=`chat.document` 但 `/api/tomorrow/artifacts` 列表投影 origin=null（1）。**修正说明（corrigendum）**：初版 20:41Z 报告里另有 4 条 `trace_unavailable_source_ref`（客户提案 2: task-mxfoyyfp-4hki/plan-88915812d3b2bee5；时间线/周报/照护清单各 1: task-mxni1e6k-bjt1）系 audit data-mode 直接调 `getWorkTrace` 时未开启 owner-scoped authn 投影（`store.tasks.list` 走 legacy 8 条）造成的假阳性；after 联调对照 live `/api/tomorrow/work/trace` 发现并修复（hybrid 优先 live trace；data-only 直调设 `TOMORROW_AUTHN_ENABLED=1`）。已从 `before.json` 移除并重算：cross_reads 9→5、totals 100→96、p0 84→80；gate/score 不变（fail/9）。未改规则阈值/allowlist。

## 红证 / 自测

- `red-proofs.json`：**9/9 PASS**；clean baseline gate=pass score=100 violations=0；每项 before gate=fail + 目标域命中（R1 spec_hijack；R2 6 prompts+4 chips；R3 system_outcome+profile+proactive；R4 meta_test×2；R5 cards/firstCard/pending/文本 6 规则；R6 duplicate+conflict 交季度报告；R7 2 label + promptFiltered false；R8 device+mcp；R9 illegal_route + R9b missingRefs/danglingRefs）；after gate=pass 0 违规；`realBaseline` data-only gate=fail score=23（9 域红）。
- `audit-self-test.txt`：**18/18 PASS**（signals 契约/owner 隔离/version 变化、分类器、业务日边界、static allowlist requiresNotLive、routes（含 A4 sourceRefs 对象/starter 空 refs 契约）、brief 28vs1 与源变重读、facts、insights、tasks、materials、feed、source、cross_reads、10 域注册）。
- 复跑命令：`.\scripts\today-align\run-today-align.ps1 -Data D:\r3tmp\run7\a1-before-data -Out docs\evidence\today-align-r7-20261214\a1`（退出码 1，因 audit gate fail；red-proofs/自测 exit 0）。
