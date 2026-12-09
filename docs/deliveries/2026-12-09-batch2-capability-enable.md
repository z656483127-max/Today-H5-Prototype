# 批次2 交付：已实现能力逐项评估 + 开启（内测受管清单 16→19 键）

> 基线：master `c56b947`（2026-12-09）· 分支 `feat/batch2-capability` · 独立 worktree `D:\todaycap\batch2-capability\wt`（未 merge master）
> 输入：`C:/todaycap/coord-未开能力线.md`（盘点报告）· 任务：评估+开启已实现能力（TCK 三源 / 聊天工具循环+handoff / 判重要三态 / 任务退避 / 前缀缓存 / 画像回喂 / 真实观察）
> 证据分级：**【实测】**=本机跑测试/探针/出网；**【代码】**=仓库文件与行号；**【文档】**=仓库既有测评/交付记录。

---

## 1. 结论（逐项）

| # | 能力 | 结论 | 依据（摘要） |
|---|---|---|---|
| ① | `TCK_SOURCE_CALENDAR` / `TCK_SOURCE_RELATIONS` / `TCK_SOURCE_VOICENOTES` | **开（清单内 0→1）** | 实现✅（三源各自只读存储投影 + 注册表过滤 + 单源失败隔离）；测评✅ `extra-sources.test.mjs` 全绿（含"开关全关与既有 3 源逐字一致"冻结断言）；**真机生成探针**：三源开 → `sourceRuns` 追加 calendar/relations/voiceNotes（各 count=1）且生成 3 卡；三源关 → `sourceRuns` 仍为 conversation/memory/task 且生成正常 |
| ② | `TOMORROW_CHAT_TOOL_LOOP` / `TOMORROW_CHAT_HANDOFF` | **等测评（暂不开）** | 实现✅ + 集成测试 10/7 例；前端已消费 `loop.*` / `handoff`（coord"前端未消费"已过期，有 `lib/chat-loop-ui.test.mjs` / `lib/chat-handoff-ui.test.mjs` 在 p5 清单）。**不开原因**：无真机模型测评（多轮回填对真 provider 的兼容/延迟未验）；重复副作用未验收（同工具重复只 `loop.warn` 不拦截，`SIDE_EFFECT_TOOLS` 当前为空 → `task_create`/`generate_document` 可在多轮重复执行）；HANDOFF 依赖 TOOL_LOOP 且模型交接行为未验证 |
| ③ | `JUDGE_IMPORTANCE_V2` | **等测评** | 实现✅（`decide.js:111` 三态分支）；测评仅种子集 42/42 vs 36/42（自洽）；文档明确"只在新反例+隔离账号验证后显式开"；会改 verdict/排序（产品层行为变更） |
| ④ | `TASK_RETRY_BACKOFF` | **开（清单新增=1）** | 实现✅（`computeBackoffMs` + `runOne` 读 `=== '1'`）；测评✅ 6+1 例（退避序列/json 后端/写类不重试/F4 冻结/上限语义）；风险低（只改失败重排时机；默认 0=立即重排逐字不变） |
| ⑤ | `TOMORROW_PROMPT_PREFIX_CACHE` | **开（清单新增=1）** | 实现✅（`reply.js` 每轮 observe/report + `readCacheUsage` 只读）；测评✅（前缀命中/尾巴/usage 口径/反例零事件）；零行为变化（只多 `prompt.cache` 事件） |
| ⑥ | `STORE_PROFILE` | **不开** | 实现✅ 但**无消费方**【代码】：`withStoreProfile` 产出 `profile/profileConstraints` 后全仓无第二处读取，`store-feedback.test.mjs` 断言 `decideFeed` 开/关输出逐字节等价；开=每次 feed 多读一次画像，零用户可见收益 → 等判断层接消费方后再开 |
| ⑦ | `REAL_OBSERVATION_ENABLED` | **开（清单新增=1）** | 实现✅（`gate(CAP.REAL_OBSERVATION)`；天气 8s/RSS 6s 超时；H10 失败显式不伪造）；测评✅ 安全加固测试；**实测出网**：open-meteo 200/1.0s、sspai RSS 200/0.5s、36kr RSS 200/1.1s；价值：聊天 `weather_get`/`news_search` 不再恒"获取失败"、legacy 卡片天气/资讯可用 |

**总结**：本批开启 6 个键（3 个清单内改值 + 3 个清单新增），清单 16→19 键；4 个键评估后暂不开（2 等测评 / 1 等测评 / 1 不开）。

---

## 2. ① TCK 三补源：实现复核 + voice-notes 存储问题

### 2.1 实现完整（代码）

| 源 | 文件 | 开关 | 读口 | 投影 |
|---|---|---|---|---|
| calendar | `server/tck/sources/calendar.mjs` | `TCK_SOURCE_CALENDAR==='1'` | `calendarStore.listChecked({actor})`（missing→空、损坏→`ok:false`） | `id:'cal:<id>'`、kind `event`、text=标题：时间（全天注记）、倒序、ref.calendarEntryId |
| relations | `server/tck/sources/relations.mjs` | `TCK_SOURCE_RELATIONS==='1'` | `createRelationStore().grouped(actor)`（core→peripheral→stranger） | `id:'rel:<id>'`、kind `contact`、text 含 label/kind/depth/strength、ref.relationEdgeId |
| voiceNotes | `server/tck/sources/voiceNotes.mjs` | `TCK_SOURCE_VOICENOTES==='1'` | `listVoiceNotes({actor,limit,env})`（`voice-notes.json`；missing→ok 空、损坏 fail-closed） | `id:'voice:<id>'`、kind `message`、text 原文、occurredAt=at、ref.voiceNoteId |

注册表：`server/tck/sources/index.mjs:22-49` —— `BASE_SOURCES=[conversation,memory,task]`；`EXTRA_SOURCES=[calendar,relations,voiceNotes]`；`sourcesFor()` 仅 `env[sourceFlag(name)]==='1'` 时纳入；`collectFacts` 单源 try/catch 只记 `sourceRuns`，不拖垮整体。

### 2.2 "voice-notes 存储缺失"问题：**不成立，无需修**

独立复核（基线 c56b947，不引用他人结论）：
- **存储**：`server/tomorrow/voiceNoteStore.js` 完整（`voice-notes.json`、`TOMORROW_VOICE_NOTES_PATH`、原子写 + 锁 + 幂等 ID；缺文件按空存储）。
- **应用层**：`server/tomorrow/application/voiceNotes.js`（`saveVoiceNote/listVoiceNotes/validVoiceNote`，含 operationId 幂等、上限 2000、note_limit 200、事件层 `recordUtteranceEvent`）。
- **HTTP 写入口**：`app/api/tomorrow/voice/notes/route.js` 存在。
- **测试**：`server/tomorrow/voiceNotes.test.mjs`、`voiceHttp.test.mjs` 在 p5 清单。
- 结论：**基线存储链路完整**；三源开关唯一问题是"默认关 + 原本不在受管清单"（INF-03 已补可运维，本批把值开 1）。未改存储语义。

### 2.3 开启验证（真机/离线）

**离线（单元）**：`node --test server/tck/sources/extra-sources.test.mjs` → **7/7 PASS**（默认关冻结/逐个开关/三源真实读口投影/单源失败隔离/limit 封顶）。

**真机生成探针**（`C:\todaycap\batch2-capability\probe-tck-sources.mjs`；真实 `tckGenerate` 路由 + 真实 `generateTodayTckCards` + 真实 `collectFacts`，临时数据目录、规则模式零模型/零网络）：

| 场景 | 结果 |
|---|---|
| 三源开 | HTTP 200 `tckCards`、**3 卡**、`topicBasis=rule`；`sourceRuns` = conversation(2)/memory(0)/task(8)/**calendar(1)/relations(1)/voiceNotes(1)**（task 8 为临时 sqlite 首次建库的 demo seed；未读真实数据） |
| 三源关（双基线） | HTTP 200 `tckCards`、生成正常；`sourceRuns` **恰为** `conversation,memory,task`（与冻结口径逐字一致） |

事实：`factsBySource` 含 calendar/relations/voiceNotes 各 1 条 → 三源素材真实进入采集与选题链路。

### 2.4 风险与回滚

- 风险：卡片内容与 `sourceRuns` 会变化（预期）；只读本地存储、actor 域隔离；单源损坏只记 `sourceRuns` 不影响生成；语音速记当前 live 数据目录无 `voice-notes.json` → 空源（不影响）。
- 回滚：清单/demo `.env.local` 改 0 + 重启（回到"与既有 3 源逐字一致"，数据无迁移）。

---

## 3. ② 聊天工具循环 / handoff：评估（等测评）

### 3.1 实现与测评现状

- 实现：`server/tomorrow/chat/reply.js:390-523,899-1081`（`toolLoopPolicy` 默认关；`max_turns` 默认 3 钳 1..8；hard 停默认开 fail-closed；`buildToolBackfill` 按 `tool_call_id` 成对回填；`loopRoundDispatch` 每轮唯一 billing phase；`TOMORROW_PROMPT_PREFIX_CACHE` 与之同层）。
- HANDOFF：`reply.js:440-473,941-1010`（`handoff_to` 工具、四不变量复用 `intentRouter.routeHandoffRequest`、失败 `route.failed` 显式回执、占一轮 max_turns）。
- 测评：`server/tomorrow/chat-tool-loop.test.mjs`（10 例：真实 Next 路由 + 真实 SSE + 脚本化模型替身，两轮工具链真落库/超限硬停/预算/billing 单预约）；`chat-handoff-loop.test.mjs`（7 例）。
- **coord 待核项已修**：前端消费已存在 —— `public/tomorrow.html`（`loop.hard_stop` 继续按钮 / `loop.warn` 轻提示 / `handoff` 交接提示）+ `lib/chat-loop-ui.test.mjs`/`lib/chat-handoff-ui.test.mjs`（均在 p5 清单）。`docs/research/oss-20261205/batch2-review-20261205.md:8` 的"loop.* 前端未消费"是 2026-12-05 旧口径，**已过期**。

### 3.2 为什么暂不开

1. **无真机模型测评**：现有测试全部用脚本化模型替身，只证明本仓事件/回填/预算契约；真 provider 对"多轮 messages + assistant.tool_calls + role:tool 回填"的兼容、多轮延迟与 `DEEPSEEK_THINKING=1` 的推理预算叠加未验。
2. **重复副作用未验收**：`lib/tools.js:226` `SIDE_EFFECT_TOOLS` 当前为空 → `task_create`/`generate_document`/`agent_task_create` 在每轮都可直接执行；循环的 `same_tool_repeat` 只 `loop.warn` **不拦截**，多轮内可能重复建任务/重复产文档，尚无幂等/去重断言。
3. HANDOFF 依赖 TOOL_LOOP；且 audit 已定性"半根"（无 Agent 一等公民，交接目标只是 system 段 + 工具集重选），模型何时该交接无确定性兜底 → 收益/风险不划算。

### 3.3 开启条件（可执行）

1. 隔离账号真机测评 ≥20 轮（含 2 步工具链、同工具重复、工具失败、长对话预算），记录 `loop.round/warn/hard_stop` 与延迟/成本；
2. 加"重复副作用"验收（同参工具第二次执行前拦截/幂等）或证明模型在真机上不复发；
3. 通过后清单加 `TOMORROW_CHAT_TOOL_LOOP=1`（先观察一周），HANDOFF 再单独灰度。
4. 回滚：改 0 + 重启（关态请求形状/事件序列逐字不变，反例测试 T6/末例锁定）。

---

## 4. ③ 其余五键逐项评估

### 4.1 JUDGE_IMPORTANCE_V2 —— 等测评

- 实现【代码】：`decide.js:111` `importanceMode = JUDGE_IMPORTANCE_V2==='1' ? 'tristate':'legacy'`；`judge4.js importanceOf()`：legacy = `imp==='high'?'important':'not_important'`（unknown 折成 not_important），tristate = `importanceFeature(text).value`（可返回 unknown）。影响 verdict 分支（容量/时机），`judgment.version='v2-tristate'`。
- 测评【文档】：`docs/deliveries/2026-12-05-judge-classify-evals.md:24-31` —— 种子集 42 例：verdict 36/42→42/42、重要度 26/42→42/42、improvements 6/regressions 0，但**明确边界**"candidate 100% 只证明种子真值表自洽，不等于懂用户"；分类 material 基线 exact 仅 2.9%（能力缺口另记）。
- 约束【文档】：`docs/deployment-flags.md:15`、`ARCHITECTURE-MAP:127` —— "只在新反例及隔离账号验证后显式开启"。
- 结论：**等测评**（新反例集 + 隔离账号 A/B + `runner.mjs --candidate` 对照后再开）。风险：改排序/投递分支，影响 feed 决策面。

### 4.2 TASK_RETRY_BACKOFF —— 开

- 实现【代码】：`server/tomorrow/taskWorker.js:8-15` `computeBackoffMs = min(cap, base*2^(attempt-1))` + equal jitter；`:24` `backoff !== undefined ? !!backoff : env.TASK_RETRY_BACKOFF==='1'`；`:28-36` 未到 `retryAt` 不认领（sqlite/json 双后端）；写类/`needs_reconciliation` 不自动重试逻辑不变。
- 测评【实测】：`taskWorker-backoff.test.mjs`（6 例：序列/jitter/注入随机/未到点不烧 attempt/写类不重试/F4 冻结/上限语义）+ `taskWorker-backoff-json.test.mjs`（1 例 json 后端）→ 本次实跑 **7/7 PASS**。
- 风险：低——只改失败重排时机与 `result.retryAfterMs/retryAt`；关=立即重排逐字不变。回滚改 0。
- 开启值：清单新增 `TASK_RETRY_BACKOFF=1`（代码默认 0）。

### 4.3 TOMORROW_PROMPT_PREFIX_CACHE —— 开

- 实现【代码】：`reply.js:845-855`（`createPromptPrefixTracker` + `readCacheUsage`；`prompt.cache` 只观察事件）；`lib/llm.js` tracker 纯函数。
- 测评【实测】：`prompt-prefix-cache.test.mjs`（4 例：前缀命中/变化截断/system 变化/reported 口径；多轮每轮恰一条事件、`onUsage` 每轮恰一次原样；默认关零事件）→ 本次实跑 PASS。
- 风险：极低（事件只增不改；不改消息窗/请求/usage/调用次数）。价值：观测 DeepSeek 前缀缓存命中、支撑成本评估。回滚改 0。

### 4.4 STORE_PROFILE —— 不开

- 实现【代码】：`judge/storeContext.js:6-21`（仅 `STORE_PROFILE==='1'` 延迟读 profile；错误/冲突/过期 → `profileStatus:'unknown'` fail-safe）；调用点唯一 `decide.js:107` `buildDecideContext`。
- **关键实测/代码事实**：`profile/profileConstraints/profileVersion` 产出后，**全仓无消费方**（grep 仅 storeContext 自身）；`store-feedback.test.mjs` 明确断言 `decideFeed(task, wired)` 与 `decideFeed(task, plain)` **deepEqual**（画像对判断零影响）。即当前开=每次 feed 多一次画像读、输出不变。
- 测评【文档】：`docs/deliveries/store-feedback-20261204.md:9,29`（机制/来源指纹/失效传播已测；要求"合并后在目标环境开=1 检查账号画像读取"——但该要求是**在消费方接入前**的验证步骤，不等于有用户收益）。
- 结论：**不开**（等判断层接 `profileConstraints` 消费；届时再开并验证）。

### 4.5 REAL_OBSERVATION_ENABLED —— 开

- 实现【代码】：`lib/sources.js:5-33,57-76` 经 `gate(CAP.REAL_OBSERVATION)`；`server/ports/capability.js:12` `enabled: env.REAL_OBSERVATION_ENABLED==='1'`；消费方：`lib/tools.js`（聊天工具 `weather_get`/`news_search`）、`lib/cards.js`（legacy 卡片生成）。失败路径 H10 加固：HTTP 失败/超时 → `{ok:false}`，`isWeatherUsable`/`isNewsUsable` 拒绝渲染，`weatherText` 返回"天气获取失败"（不伪造值）。
- 测评【实测】：`lib/security-hardening.test.mjs:152-190`（成功/失败/文案）。
- **本机出网实测**：open-meteo 200（1.0s）、sspai RSS 200（0.5s）、36kr RSS 200（1.1s）→ 开启后真实数据可得。
- 风险：外部依赖超时（8s/6s）；失败显式降级；无 SSRF（URL 硬编码）；不影响其他源。价值：聊天天气/资讯能力从"获取失败"变为真实数据。**部署注意**：demo 上 legacy scheduler（`lib/scheduler.js`，启动日志 `[scheduler] started (interval 60s)`）会在简报时刻调 `generateBatch → collectContext`，开启后它也会真实外呼（同样显式降级、不阻塞生成）；部署后观察 scheduler 日志与出网延迟。回滚改 0（`capability_disabled` 快速失败）。

---

## 5. 开关改动（受管清单 16→19 键）

| 文件 | 改动 |
|---|---|
| `scripts/ops/runtime-switches.json` | `TCK_SOURCE_CALENDAR/RELATIONS/VOICENOTES`: `0→1`；新增 `TASK_RETRY_BACKOFF=1`、`TOMORROW_PROMPT_PREFIX_CACHE=1`、`REAL_OBSERVATION_ENABLED=1`；note/why 写批次2 依据 |
| `scripts/ops/runtime-switches.ps1` | 键列表 16→19、内置兜底同步（三源 1、三新键 1）；头部说明/注释同步 |
| `scripts/ops/runtime-switches-defaults.test.mjs` | `EXPECTED` 19 键；INF-03 用例改"清单内测开 1、代码默认 0"；**新增批次2 用例**（清单/兜底/代码默认/文档/开启语义）；KG-01 用例键数口径 16→19 |
| `scripts/ops/sync-demo.ps1` | 注释 15→19 键 |
| `docs/deployment-flags.md` | 三源行更新（内测开 1）；新增三新键行（值/风险/回滚）；"拼接计划"落点更新（1/2 已开、3 HANDOFF 等测评、4 JUDGE 等测评、5 STORE_PROFILE 不开） |
| `docs/plan/内测开关值-20261207.md` | §1 值表补 6 键；§10 三源表更新（内测 1、代码默认 0）；**新增 §13 批次2**（逐项结论/值/回滚/诚实边界）；键数 16→19（现值口径） |
| `docs/plan/TCK-DEPLOY-CHECKLIST-20261207.md` | ⑥ 标题与 6.1 清单补全 19 键（新增 9 行：shadow/verifier/三源/dryrun/三新键）、键数 16→19 |
| `.env.example` | 新增三新键 `=0`（代码默认）+ 注释（内测受管清单开 1） |
| `scripts/p5-manifest.json` | 测试文件内容/用例数刷新（3721→3722，`node scripts/update-p5-manifest.cjs 3722` 人工审核） |

**未改**：业务代码/契约/前端、其它 12 个默认开键、`JUDGE_IMPORTANCE_V2`/`TOOL_LOOP`/`HANDOFF`/`STORE_PROFILE` 的值（保持 0）。

---

## 6. 测试

### 6.1 定向（全绿）

| 批次 | 结果 |
|---|---|
| `scripts/ops/runtime-switches-defaults.test.mjs` + `server/tck/sources/extra-sources.test.mjs` | **14/14 PASS** |
| `taskWorker-backoff` + `taskWorker-backoff-json` + `prompt-prefix-cache` + `store-feedback` + `capability` | **24/24 PASS** |
| TCK 三源真机生成探针 | **PASS**（三源开/关双基线均 200，见 §2.3） |

### 6.2 全量 p5

- `node scripts/run-p5.cjs --check` → **462 files / 3722 cases / allowed skip: server/tomorrow/dataPermissions.test.mjs** 清单校验通过。
- `node scripts/run-p5.cjs` **被基线既有 hang 阻塞**：`server/tomorrow/chat-context-provider.test.mjs` 跑完前 4 例后第 5 例同步挂起（无 CPU；`--test-timeout` 无效），**基线 c56b947 原样复现**（首次全量跑 >10min 仅该子进程存活；单文件复跑同样卡在第 5 例）。该文件不 import 本批改动（本批只动开关清单/测试/文档/`.env.example`），**非本批引入**。与 agent-161 报告（c03c958 起）同一缺陷。
- 等价覆盖：排除该 hang 文件的其余 **461 文件**用与 `run-p5.cjs` 相同的 manifest 清单 + 相同的 `p5-integrity.environment()` 归一化、同一 TAP 聚合口径跑（脚本 `C:\todaycap\batch2-capability\run-p5-minus-hang.cjs`，输出 `C:\todaycap\batch2-capability\p5-minus-hang.tap.txt`）：
  **PASS = 3722 − 23 = 3699，fail 0**（结果见 §8 附运行摘要；23 = hang 文件 23 个顶层用例）。
- 建议 lead 单开一单修该 hang（需 Node inspector 抓栈/逐用例二分），否则全量 p5 整绿在任何分支都拿不到。

### 6.3 干净度

- 未重启/未改 3803 部署、未改 demo `.env.local`、未动真实数据；探针全部临时目录（已清理）。
- 分支未 merge master；未 push。

---

## 7. 回滚

- 本批 6 个开启键全部支持**单键回滚**：demo `.env.local` 写 `KEY=0` → 受管重启 → `runtime-switches.ps1 -Check`（优先级 demo > 主仓 > 清单）。
- 整体回滚：`runtime-switches.json` 改回 16 键旧值（三源 0、删三新键）→ 重启；无需回滚代码/数据。
- 三源回 0 = `sourceRuns` 与既有 3 源逐字一致（extra-sources 冻结断言）；退避回 0 = 立即重排；前缀缓存回 0 = 零 `prompt.cache`；真实观察回 0 = `capability_disabled` 快速失败。

## 8. 诚实边界

1. 本批**未花真模型额度**跑 tool-loop/handoff/judge 测评（结论就是"等测评"，不作开启依据）；三源真机验证走规则模式（确定性、零模型/零网络），证明"采集→生成→入库"链路，不评价卡片内容质量（真模型生成已有既有 v4 label/场景回归产物，本批未重复）。
2. 三源 LIVE 数据目录中 `voice-notes.json` 目前不存在（尚无用户保存速记）→ 开启后 voiceNotes 源 count=0（正常空源）；calendar/relations 有 `own-*` 域数据，计数按 actor 域。
3. 全量 p5 因基线 hang 未整绿，按"等价覆盖（全量−1 文件）"报告并保留原文件 hang 复现证据。
4. 前一位 agent 已核过"voice-notes 存储缺失不成立"；本报告独立复核同结论（存储/应用/路由/测试齐全），**未改存储语义**。
5. `STORE_PROFILE` 的"无消费方"结论基于全仓 grep + 既有测试断言；若后续判断层接线，应重新评估。
