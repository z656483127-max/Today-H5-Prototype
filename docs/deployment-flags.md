# Deployment flags

> 2026-12-10 A1（DSH 多 Agent 任务卡 A 线）：运行态开关唯一清单 `scripts/ops/runtime-switches.json` 由 **34→66 键**，
> 新增 `TOMORROW_RUNTIME_V1`（底座第一期统一入口 / 能力注册表 invoke）。**内测清单 = 1**（回放/内测验证），
> **生产先关**（代码默认 0；生产部署必须显式覆盖 0，内测验证通过后再评估）。完整键值见 §「受管清单 66 键完整键值」；
> 语义/默认值/回滚见 §「底座统一入口开关（2026-12-10 A1）」。

> 2026-12-10 全家桶开关登记（cc 复审 P0）：清单由 **30→34 键**，
> 新增 `TOMORROW_DS_FILES` / `TOMORROW_OCR_ENABLED` / `TOMORROW_SUITE_WEB_TOOLS`（内测均 1；
> `TOMORROW_ASR_ENABLED` / `TOMORROW_TTS_ENABLED` 已于 2026-12-09 batch-1 受管，本批只做键数/文档对齐）。
> 完整键值见 §「受管清单 66 键完整键值」；判断口径与"不进清单"的 4 键说明见 §「运行态受管清单边界」；
> 全家桶三项的开关语义/默认值/回滚见 §「全家桶部署开关（2026-12-10）」。

> 2026-12-09 清单受管化：16 键 → **66 键**（演进 16→25→28→29→30→33→34→35）。新增 = batch-1 的 9 键
> （`LABEL_PRODUCER_ENABLED`（部署单附 C 第 4 步）+ 盘点报告《coord-未开能力线》的「清单外线上已开 8 个
> `feature-flag`」）+ 批次2 的 3 键（`TASK_RETRY_BACKOFF` / `TOMORROW_PROMPT_PREFIX_CACHE` /
> `REAL_OBSERVATION_ENABLED`）+ `TOMORROW_MEMORY_AUTO_COMMIT` / `TCK_SOURCE_SEASON` + 2026-12-10 全家桶 3 键
> + 2026-12-10 A1 底座统一入口 1 键。

| Variable | Default | Production guidance |
|---|---|---|
| MANAGE_BYPASS | 0 | Owner grants and CAS. SQLite required; JSON management writes return 503. Enable with CAS-aware clients. |
| TCK_CARD | 0 | TCK 内测卡总开关（today/generate/bundle 三接口；关 0 = 三接口 404 零读、今天页回旧 JSON 卡）。**2026-12-09 起受管**：进受管清单（内测=1）。 |
| TCK_PREGEN | 0 | 今日卡定时预生成（需 `TCK_CARD=1` 双门控；早/晚窗口按 owner+业务日+批次幂等）。**2026-12-09 起受管**（内测=1）；关 0 = 回手动 `POST /generate`。 |
| QA_CARD_V2 | 0 | QA 卡 v2 总开关（askUser schema 扩展/提问-答复记录/答案接口/前端问答卡）。**2026-12-09 起受管**（内测=1）；关 0 = 旧 ask 卡行为逐字恢复、asks/answer 接口 404。 |
| TCK_DAILY_LIMIT | 12 | 每账号每本地日卡片生成次数上限（配额非开关；超限 429 `tck.daily_limit`）。**2026-12-09 起受管**（内测=12）；改后重启生效。 |
| ROUTINES_TICK | 0 | 例程驱动 60s tick（到点真执行；cc 2026-12-07 决定内测显式开，不依赖 `MANAGE_BYPASS` 联动）。**2026-12-09 起受管**（内测=1）。 |
| TASK_REAPER_TICK | 0 | 任务租约回收 60s tick。**2026-12-09 起受管**（内测=1）；关 0 = 过期租约不自动回收。 |
| TOMORROW_EXTRACT_MODEL | unset | 聊天记忆抽取走真模型（=1 开；关时只有少数固定句式能进候选，「我搬到上海了」这类日常自述抽不到）。**2026-12-09 起受管**（内测=1）。 |
| TOMORROW_AGENT_TASKS | 0 | 后台任务/任务执行者（主控派活 → 执行者联网查资料 → 结果回原对话；AGENT-ROLES §9）。**2026-12-09 起受管**（内测=1）；关 0 = 主控看不到派活工具、应用层拒绝新建。 |
| TOMORROW_PROACTIVE_SHADOW | 0 | A2 主动开口影子：=1 时推送巡检后主控模型也判一次「该不该主动说」，只写 `proactive-shadow.json` 不发送。**2026-12-09 起受管**（内测=1）。 |
| TOMORROW_SEMANTIC_JUDGE | 未设（关） | 任务卡 20261217-02 P1 语义判断影子：`=shadow` 时每个聊天轮并行调 1 次 `chat.judge`（flash 不思考，影子期 3s 超时；报告按 1.2s 生效预算统计超预算比例），只把规则 plan 与语义判断的逐维差异写进 `semantic-shadow.json`（不含原文），不改回复/工具/追问/记忆；每人每日上限 `TOMORROW_SEMANTIC_SHADOW_DAILY_RUNS`（默认 200）。**未经确认不在生产打开。** |
| TOMORROW_VERIFIER | 0 | A4 检查员：后台任务交卷后抽查报告事实有无依据，只写 `verifier-log.json`。**2026-12-09 起受管**（内测=1）。 |
| FEED_BATCHES | 0 | Enable date batches after client validation. **2026-12-09 起受管**：进 `scripts/ops/runtime-switches.json`（内测=1），三条重启路径显式注入 + `-Check` 审计；关 0 = 回旧的非批次流。 |
| CARD_SCHEMA_V2 | 0 | Enable only with matching card renderer. **2026-12-09 起受管**：进受管清单（内测=1）；关 0 = 卡片回 v1 schema（渲染器必须同版本，故与客户端同批发布）。 |
| FEED_BATCHES_CURSOR_SECRET | unset | Server-only stable random 32+ character secret, shared by instances; configure before batches. Rotation invalidates cursors. |
| TCK_SOURCE_CALENDAR / TCK_SOURCE_RELATIONS / TCK_SOURCE_VOICENOTES | 0（代码默认） | 今天卡片补信息源三键：=1 才采集并追加在三源之后。**代码默认 0（=0 与未设置等价，关态与既有 3 源逐字一致）；2026-12-09 批次2 起内测由 `scripts/ops/runtime-switches.json` 受管清单显式开 1**（本地只读存储：calendar=`calendarStore.listChecked` / relations=`relationGraph.grouped` / voiceNotes=`listVoiceNotes`；单源失败只记 `sourceRuns` 不拖垮整体）。回滚 = 清单或 demo `.env.local` 改 0 + 重启。 |
| TASK_RETRY_BACKOFF | 0 | **2026-12-09 批次2 开（内测受管清单 =1）**：任务 safeRetry 失败回落 queued 时按 `min(cap, base*2^(attempt-1))` + equal jitter 指数退避（`taskWorker.computeBackoffMs`；base 1s/cap 60s；写类动作与 `needs_reconciliation` 不自动重试语义不变）。默认 0 = 立即重排逐字不变；回滚 = 改 0 + 重启。 |
| TOMORROW_PROMPT_PREFIX_CACHE | 0 | **2026-12-09 批次2 开（内测受管清单 =1）**：只多发 `prompt.cache` 观察事件（前缀命中/变化尾巴 + provider 回报的 cache 用量只读口径；不改请求形状、usage 记账与调用次数）。默认 0 = 零事件；回滚 = 改 0 + 重启。 |
| REAL_OBSERVATION_ENABLED | 0 | **2026-12-09 批次2 开（内测受管清单 =1）**：真实观察外呼门禁（天气 open-meteo / RSS 资讯；`lib/sources.js` 的 `gate(REAL_OBSERVATION)`）。开 = 聊天天气/资讯工具与 legacy 卡片生成可取得真实数据；失败显式降级（H10：不伪造温度/资讯，不硬编码可信值）。默认 0 = `capability_disabled` 快速失败；回滚 = 改 0 + 重启。 |
| PUSH_JUDGE_DRYRUN | 1 | 推送接 L1 判断层观察期（2026-12-07 M1 影子模式，默认开）：候选只跑判断层并写 `push-dryrun/<date>.jsonl`，**不 claim 不投递**；**观察期结束开关 = 显式 0 + 重启**，真推路径原样恢复。结束口径/核对/回滚见 `docs/plan/内测开关值-20261207.md` §11。 |
| TOMORROW_RELATION_EXTRACT | 0 | B3 图谱自动生长「写」闸（KG-01，2026-12-09 纳入受管清单）：=1 时记忆维护同一次调用顺带抽「名字+关系叫法」写 `relations.json`（模型 token 成本，受 `TOMORROW_RELATION_DAILY_RUNS/TOKENS` 预算）。**代码默认 0；内测值 1 由 `scripts/ops/runtime-switches.json` 唯一清单注入**（demo `.env.local` 可覆盖）。**关掉会怎样**：不再新增关系边，已有边与关系页/1 跳检索不受影响；回滚 = 清单或 demo `.env.local` 改 `0` + 重启（无数据迁移）。注意：KG-07 降噪线合入后，规则版 `extractRelations` 与模型抽取**共用同一个本键闸**（未单独实现 `TOMORROW_RELATION_RULE`；kg-plan §3.1 的独立 RULE 闸留待后续线）→ 「关本键 = 模型抽取 + 规则版写边一起停」；仅当绕过受管重启、直接裸 `node server.js` 且未带 env 时，两个写边才同时为关。 |
| LABEL_PRODUCER_ENABLED | 0 | **2026-12-09 纳入受管清单（内测=1，部署单附 C 第 4 步）**：TCK 今日卡素材四轴模型标签（domain/kind/intent/urgency），只补**规则为 unknown 的轴**（规则有依据的轴不被覆盖）、最多 20 条素材/卡、总截止 8s、失败一律跳过不影响生成。**关 0 会怎样**：零模型调用，规则标签路径逐字回退（与"不设"等价），卡片照常生成；回滚 = 清单或 demo `.env.local` 改 `0` + 重启（无数据迁移、无需重建卡片）。成本/预算口径见下方「模型标签成本」。 |
| REAL_MODEL_ENABLED | 0 | 真实模型外呼总门禁（关 = 全部 mock）。**2026-12-09 起受管**：进受管清单（内测=1）；关 0 = 标签/选题/检查等所有模型调用转 mock（TCK 标签生产者会显式 `model_not_enabled` 跳过，绝不伪造标签）。 |
| TOMORROW_AUTHN_ENABLED | 0 | 账号认证（登录/会话/owner 隔离）。**2026-12-09 起受管**：进受管清单（内测=1）；关 0 = 回到演示 owner 模式（无登录；仅本地调试，公网/内测禁止）。 |
| TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK / TOMORROW_AUTHN_ALLOW_HTTP_LAN | 0 | **安全放宽**：允许回环 / 私有网段走明文 HTTP 登录（仅内测 HTTP/LAN 访问需要）。**2026-12-09 起受管**（内测=1）以便 `-Check` 审计，但**生产 HTTPS 部署必须覆盖为 0**（不得随仓库默认带到生产）。 |
| TOMORROW_ASR_ENABLED / TOMORROW_TTS_ENABLED | 0 | 语音转写 / 合成调用开关（每次请求检查，非 `1` 返回 `voice.disabled`）。**2026-12-09 起受管**：进受管清单（内测=1）；关 0 = 语音入口显式不可用（前端降级文本），无数据迁移。 |
| TOMORROW_DS_FILES | 1 | **2026-12-10 起受管（内测=1）**：官方 Files API 文件解析总开关——有 `sk-` 密钥且 `≠'0'` 时，对话附件/读进记忆先 `POST /files` 拿 `file_id`，对话用 document 引用；失败自动回退本地 mammoth/pdfjs。**关 0 会怎样**：全走本地解析（不产生官方文件/工具费用，但扫描件/复杂版式命中率下降）。详见 §「全家桶部署开关（2026-12-10）」。 |
| TOMORROW_OCR_ENABLED | 1 | **2026-12-10 起受管（内测=1）**：图片 / 扫描 PDF 走官方 OCR（`POST /v1/tools/ocr`，计费按页）。需 `DEEPSEEK_API_KEY`；**关 0 会怎样**：图片回显式「图片识文字已关闭」，扫描件不再兜底（本地 PDF 仍先试文本层）。 |
| TOMORROW_SUITE_WEB_TOOLS | 1 | **2026-12-10 起受管（内测=1）**：`deepseek_web_search` / `deepseek_read_url` 服务端工具轮次总开关（只对「明确要查/带链接」的话触发）。**关 0 会怎样**：回旧聊天 + 后台派活路径，不再切官方工具轮次（不再产生工具调用费用，原文命中率回到自写 fetch 水平）。 |
| TOMORROW_RUNTIME_V1 | 0 | **2026-12-10 A1 起受管**：底座第一期统一入口（能力注册表 `runtime/registry.js` 的 `invoke`：开关/参数/确认/每日上限/超时/记账/留痕统一做）。**内测清单 = 1**（回放/内测验证）；**生产先关**：代码默认 0，生产部署必须显式覆盖 0，内测验证通过后再评估。关 0 会怎样：聊天/后台任务工具回旧路径，行为逐字不变（运行账已有记录保留、不再新增）。回滚 = 改 0 + 重启。详见 §「底座统一入口开关（2026-12-10 A1）」。 |

No running deployment is changed by this document.

JUDGE_IMPORTANCE_V2 默认0：开启后采用语义重要性三态及独立分支规则（v2-tristate）。只在新反例及隔离账号验证后显式开启；关闭回滚旧二态v1。冻结旧契约未改，不能宣称默认生产已切换。

## 运行态受管清单边界（2026-12-09 清单受管化）

**清单是什么**：`scripts/ops/runtime-switches.json` + `scripts/ops/runtime-switches.ps1`（唯一实现）只固化「部署行为契约」
——feature-flag / 值键。三条重启路径（`start-all.ps1` / `sync-demo.ps1` / `watch3803.ps1`）统一解析并显式注入，
启动后 `runtime-switches.ps1 -Check` 用只读 PEB 逐键核对进程真实 env。**清单不是"全部 env"**：密钥、模型档、
部署路径等仍由 `.env.local`/部署变量提供。

**清单当前 66 键（16 键基线 + 19 个新增键）**：batch-1 新增 9 键——`LABEL_PRODUCER_ENABLED`（①，附 C 第 4 步）+
8 个「清单外线上已开」feature-flag（②）：`CARD_SCHEMA_V2`、`FEED_BATCHES`、`REAL_MODEL_ENABLED`、
`TOMORROW_AUTHN_ENABLED`、`TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK`、`TOMORROW_AUTHN_ALLOW_HTTP_LAN`、
`TOMORROW_ASR_ENABLED`、`TOMORROW_TTS_ENABLED`（此前 registry 默认 0、只靠 demo `.env.local` 写 1 生效，
`-Check` 不覆盖 → 换重启路径/换环境即无法审计）；批次2 新增 3 键——`TASK_RETRY_BACKOFF`、
`TOMORROW_PROMPT_PREFIX_CACHE`、`REAL_OBSERVATION_ENABLED`（代码默认 0、内测清单显式 1）；
2026-12-10 全家桶新增 3 键——`TOMORROW_DS_FILES`、`TOMORROW_OCR_ENABLED`、`TOMORROW_SUITE_WEB_TOOLS`
（代码默认开、内测清单显式 1；`TOMORROW_ASR_ENABLED`/`TOMORROW_TTS_ENABLED` 本就在上列 8 键内）；
2026-12-10 A1 新增 1 键——`TOMORROW_RUNTIME_V1`（底座统一入口；代码默认关、内测清单显式 1、生产先关）。

**不进清单的 4 键（逐个判断结论）**：

| 键 | registry 类别 | 为什么不进服务端开关清单 | 现在怎么保证/审计 |
|---|---|---|---|
| `TOMORROW_CHAT_NATIVE_STREAM` | runtime | 聊天运行时行为（SSE 原生流式适配），不是部署行为契约：是否需要流式取决于接入端/代理链路，属运行时能力协商；默认 null(关)，开/关都不改数据 | demo `.env.local` 显式 =1；三条重启路径都会整文件加载 demo env（不会回退）；需要看真实值时用 `scripts/ops/read-process-env.py` 只读 PEB |
| `TOMORROW_CHAT_LONG_TASK_CONTEXT` | runtime | 同上（长任务上下文注入的运行时适配） | 同上 |
| `TOMORROW_CHAT_RULE_CLARIFICATIONS` | runtime | 同上（规则澄清输出的运行时适配） | 同上 |
| `DEEPSEEK_THINKING` | model | 模型档（思考模式/推理档位），与 `DEEPSEEK_REASONING_EFFORT`、`DEEPSEEK_MODEL`、密钥同组；属取证/费用档配置，不是产品行为开关；`watchdog` 已把它列入 `LeadMainEnvKeys`/`RequiredEnvKeys`（拉起前必须存在） | demo/主仓 `.env.local` 提供；watchdog required 检查 + 与 live 快照交叉核对 |

> 结论：feature-flag 类（行为契约）进清单；runtime/model 类保持部署 env 直配，并在文档/测试里写明理由与审计路径。
> 若后续产品要求"客户端契约随部署固定"（例如流式开关必须跨环境一致），再把对应 runtime 键升级进清单并补 `-Check`。

**安全放宽（必须显式警告）**：`TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK` / `TOMORROW_AUTHN_ALLOW_HTTP_LAN`
进清单只为**审计内测实例的 HTTP/LAN 登录放宽**；生产 HTTPS 部署必须把它们覆盖为 `0`（或从清单改回 0）。
清单里保留 =1 是内测口径，不得当作生产默认。

**审计入口**：① `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\runtime-switches.ps1 -Check`
（`overall=PASS` / 进程 env 66 键逐键一致）；② `C:\todaycap\logs\runtime-switches.resolved.json`（每键值 + `source`：
`deployment-env.local` / `main-env.local` / `manifest-default` + 指纹）；③ `scripts/ops/read-process-env.py --pid <pid>`
（只读 PEB，可指定任意键；不落盘、不打印密钥）。

## 受管清单 66 键完整键值（生成自 `scripts/ops/runtime-switches.json`）

> 键序 = 清单 `switches` 定义序；值 = 内测口径。改清单（键数/键名/值）必须同步：本表、
> `docs/plan/内测开关值-20261207.md` §1、部署单 ⑥ 6.1 表、`scripts/ops/runtime-switches-defaults.test.mjs`
> 的 `EXPECTED` 与文档防漂移用例。

```text
TCK_CARD=1
TCK_PREGEN=1
QA_CARD_V2=1
MANAGE_BYPASS=0
ROUTINES_TICK=1
TASK_REAPER_TICK=1
TOMORROW_EXTRACT_MODEL=1
TCK_DAILY_LIMIT=12
TOMORROW_AGENT_TASKS=1
TOMORROW_PROACTIVE_SHADOW=1
TOMORROW_VERIFIER=1
TOMORROW_RELATION_EXTRACT=1
TCK_SOURCE_CALENDAR=1
TCK_SOURCE_RELATIONS=1
TCK_SOURCE_VOICENOTES=1
PUSH_JUDGE_DRYRUN=1
LABEL_PRODUCER_ENABLED=1
CARD_SCHEMA_V2=1
FEED_BATCHES=1
REAL_MODEL_ENABLED=1
TOMORROW_AUTHN_ENABLED=1
TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK=1
TOMORROW_AUTHN_ALLOW_HTTP_LAN=1
TOMORROW_ASR_ENABLED=1
TOMORROW_TTS_ENABLED=1
TASK_RETRY_BACKOFF=1
TOMORROW_PROMPT_PREFIX_CACHE=1
REAL_OBSERVATION_ENABLED=1
TOMORROW_MEMORY_AUTO_COMMIT=1
TCK_SOURCE_SEASON=1
TOMORROW_DS_FILES=1
TOMORROW_OCR_ENABLED=1
TOMORROW_SUITE_WEB_TOOLS=1
TOMORROW_TASK_OFFICIAL_FETCH=1
TOMORROW_RUNTIME_V1=1
TOMORROW_PLAN_V1=0
TOMORROW_QUALITY_V1=1
TOMORROW_CHAT_TOOL_LOOP=1
TOMORROW_CHAT_LOOP_MAX_MS=120000
TOMORROW_INTERRUPT_BUDGET=1
TOMORROW_MEMORY_MERGE=1
TOMORROW_EVAL_INBOX=1
TOMORROW_CHAT_FILES=1
TOMORROW_CALC_TOOLS=1
TOMORROW_MEMORY_CHANGES=1
TOMORROW_MEMORY_TASK_LINK=1
TOMORROW_MEMORY_TOPICS=1
TOMORROW_STORE_MESSAGES=dual
TOMORROW_SQLITE_PATH=C:/todaycap/view-data/tomorrow.sqlite
TOMORROW_CHAT_DETACH=1
TOMORROW_CONNECTORS_V1=1
TOMORROW_MODEL_FALLBACK=1
TOMORROW_ACT_OUTCOME_V2=1
TOMORROW_ADMISSION_STATE_V2=1
TOMORROW_ADMISSION_VISIBILITY=1
TOMORROW_DELIVERY_OUTCOME_JOURNAL=1
TOMORROW_EVENT_CONTRACT_V2=1
TOMORROW_FAIR_FEED=1
TOMORROW_IMPORTANCE_DEFERRAL_MAX=3
TOMORROW_IMPORTANCE_LEDGER=1
TOMORROW_RELAY_V2=1
TOMORROW_SOURCE_RUNS=1
TOMORROW_STORE_USAGE=dual
TOMORROW_STORE_AGENT_TASKS=dual
TOMORROW_BUNDLE_LOOP=1
TOMORROW_THRESHOLD_TUNE=1
```

## 全家桶部署开关（2026-12-10）

**范围（cc 复审 P0，`docs/plan/DSH-全局平衡与测试清单-20261210.md` §7「部署开关」⚠ 行）**：5 个 DeepSeek 全家桶开关
——`TOMORROW_DS_FILES` / `TOMORROW_OCR_ENABLED` / `TOMORROW_SUITE_WEB_TOOLS` / `TOMORROW_ASR_ENABLED` /
`TOMORROW_TTS_ENABLED`。实测盘点：ASR/TTS 已在 2026-12-09 batch-1 受管（清单第 24、25 位），本批补前三键（30→34 键）。

**两种判定口径（最容易踩的坑，测试已锁）**：

| 口径 | 键 | 代码读法 | 代码默认 | 清单内测值 | 关掉怎么做 |
|---|---|---|---|---|---|
| 默认开（`≠'0'` 即开） | `TOMORROW_DS_FILES` / `TOMORROW_OCR_ENABLED` / `TOMORROW_SUITE_WEB_TOOLS` | `env.X !== '0'` | **开**（还要求 `DEEPSEEK_API_KEY` 才真外呼） | `1` | 改 `0` + 重启 |
| 默认关（`==='1'` 才开） | `TOMORROW_ASR_ENABLED` / `TOMORROW_TTS_ENABLED` | `env.X === '1'` | 关 | `1` | 改 `0` + 重启 |

> 因此 `.env.example` 对前三键写 `=1`（代码默认开），对 ASR/TTS 写 `=0`（代码默认关）；受管清单内测一律 `1`。
> 「清单写 1」不等于「代码默认改成 1」——本批**未改任何业务代码与默认值**，只加部署口径与审计覆盖。

**关掉会怎样 / 回滚**（单键：清单或 demo `.env.local` 改 `0` → 重启 → `-Check`）：

1. `TOMORROW_DS_FILES=0`：全走本地 mammoth/pdfjs 解析（无官方文件费用；扫描件/复杂版式命中率下降；失败不再走官方兜底）。
2. `TOMORROW_OCR_ENABLED=0`：图片回显式「图片识文字已关闭（TOMORROW_OCR_ENABLED=0）」；扫描 PDF 不再官方兜底（先试本地文本层）。
3. `TOMORROW_SUITE_WEB_TOOLS=0`：不再切 `deepseek_web_search` / `deepseek_read_url` 轮次，回旧聊天 + 后台派活路径（工具调用费用归零）。
4. `TOMORROW_ASR_ENABLED=0` / `TOMORROW_TTS_ENABLED=0`：语音入口显式不可用（`voice.disabled`），前端降级文本。

**费用口径**：三键都只在有 `DEEPSEEK_API_KEY` 时外呼；OCR 按页计费（1.5 元/1000 页量级）、联网/读链接工具调用按次另计
（token 之外）；内测期随 O3（人均日成本）观察，`usageLedger` 记账口径见 `docs/plan/DSH-全局平衡与测试清单-20261210.md` §7「计费」。
**安全**：官方建议对外服务开启安全校验参数——本批只登记开关，未改请求侧参数（如实标注为未做项）。

## 底座统一入口开关（2026-12-10 A1）

**范围**：`TOMORROW_RUNTIME_V1`——底座第一期统一入口（`server/tomorrow/runtime/registry.js` 的 `invoke`：开关/参数/确认/每日上限/超时/记账/留痕统一做）+ 第二期运行账（`application/runTrace.js` / `runtime/capUsage.js`）。设计口径见 `docs/plan/AGENT-RUNTIME-第一期设计-20261210.md`；任务卡见 `docs/plan/DSH-多Agent并行任务卡-20261210.md` A1。

**语义**：`=1` 时聊天与后台任务的工具调用改走注册表统一入口；不设或 `0` = 旧路径，行为逐字不变。运行账（`run-ledger.json`）与能力用量（`capability-usage.json`）只在 `=1` 时新增记录。

**内测开、生产先关**：

- **内测**：受管清单 `scripts/ops/runtime-switches.json` 写 `1`，三条重启路径（start-all / sync-demo / watchdog）统一注入，`-Check` 66 键逐键核对。开启后先跑 `scripts/dev/runtime-replay.cjs off/on` 回放（同一批 50 句，对比工具选择一致率 ≥98%）再扩大使用。
  - **A2 回放结果（2026-12-10，独立账号 replay-test，3530 独立实例/临时 STORE_DATA_DIR）**：路由层工具选择 **50/50 = 100%**（off 与 on 的 `intent.route.target` 逐句一致）；工具循环层（模型自主追加 ask_user/agent_task/重复搜索）集合一致 46/50 = 92%。**同开关重跑**（on1 vs on2）工具循环层只有 42/50 = 84%，说明该层差异来自模型温度 0.6 的随机性、不是本开关引入；路由层在全部三组对比中均为 100%。按任务卡口径「工具选择」取路由层 = 达标（≥98%），工具循环层差异记录为观察项。
- **生产先关**：代码默认 `0`；生产部署必须在部署 env 显式覆盖 `TOMORROW_RUNTIME_V1=0`，不得把内测 `1` 带到生产。内测验证通过、且统一入口与旧路径行为差异有回放证据后，再评估是否在生产打开。
- **回滚**：改 `0` + 重启 → 立即回旧路径；无数据迁移（已写运行账保留，只是不再新增）。

## 模型标签成本（LABEL_PRODUCER_ENABLED）

- **旁路（不接 runJob/预算闸）+ 成本账（2026-12-09 ccmeth 补）**：标签生产者是旁路（`server/tck/labelFacts.mjs` → `produceLabels` → `lib/llm.js complete`），
  不经过 `agentTaskBudget`（该预算只覆盖 task.run / verify.check / proactive.shadow / memory.maintain）；但**每条真实模型调用的 token/成本
  都写 `usageLedger`（kind=`labels`）**：按账号记 input/output tokens 与成本（mock 不计、缓存命中不计、无账号的离线评估不记；
  解析失败但已拿到回执的调用照记——失败调用的 token 也是成本）。成本可查：`GET /api/tomorrow/usage` 的 `byKind.labels`
  （该键只在有标签账时出现，无标签账时响应与旧版逐字节一致，billing.test 冻结）；单批日志 `[tck.labels]` 在有真实 token 时附
  `tokens` 与 `ledger`（ok/error/skipped）。**只是可观测，不是硬闸**——硬闸仍靠下列上限。
- **硬上限**：每卡最多 `LABEL_MODEL_MAX_FACTS=20` 条素材；整批截止 `LABEL_DEADLINE_MS=8000`（过点不再发起新调用）；
  并发 4；进程内按文本哈希缓存（`LABEL_FACTS_CACHE_MAX=2000`，只缓存成功）；素材生成次数受 `TCK_DAILY_LIMIT`（内测 12/日/账号）+
  预生成早晚各一次（07/17 窗口）约束。
- **量级评估（2026-12-09 实测 2 条素材，生产接线 + 真模型）**：单条≈**1.5k prompt tokens + ~116 completion tokens**（含 `DEEPSEEK_THINKING` 推理；2 条共 3046/232、耗时 ~1.5s）。
  按 DeepSeek 公开价目量级估算（缓存未命中 ↔ 命中）：单条 ≈ **$0.00024–0.00054**；一次生成 ≤20 条 ≈ **≤$0.005–0.011**；
  单账号正常使用（预生成早晚 2 次）≈ **~$0.01–0.02/日**，最坏（12 次生成/日打满）≈ **≤$0.13/日**。内测 5 账号量级 = 每天几美分到几十美分，不是大额；
  但**没有预算硬闸**，若出现生成风暴（如手工反复触发）只能靠 `TCK_DAILY_LIMIT` 兜。实测明细：`C:\todaycap\batch1-switches\evidence\label-producer-real.json`（本线验证机）。
- **建议（未在本批实施）**：① 给标签调用传 `thinking:false` 或 `maxTokens` 上限（省推理 tokens；需真模型测评确认不会因截断丢标签/JSON 不合法）；
  ② 需要时把 `usageLedger` 的 labels 账接统一预算闸（当前只做可观测，不是硬闸）或做告警阈值。
- **关掉成本归零**：`LABEL_PRODUCER_ENABLED=0` + 重启 = 零模型调用（与不设等价），规则标签路径逐字不变。

## 今天卡片补信息源（2026-12-08 INF-03）

`server/tck/sources/index.mjs` 的 `EXTRA_SOURCES`（calendar / relations / voiceNotes）默认关：`TCK_SOURCE_<NAME>=1` 才进采集，
关闭时 `sourcesFor()` 源集合与 `sourceRuns` 和既有 3 源逐字一致（冻结口径不变）。可运维性三点：
1. `docs/env-registry.json` 三个键**单列登记**（feature-flag，default `"0"`，不只靠 `TCK_SOURCE_` 前缀族）；
2. `scripts/ops/runtime-switches.json` + `runtime-switches.ps1` 唯一清单同名键（内测值 1，代码默认 0），三条重启路径统一注入；
3. 打开方式：清单或 `.env.local` 写 `=1` → 重启；核对 `sourceRuns` 里出现对应源。语音速记存储在
   `voice-notes.json`（`TOMORROW_VOICE_NOTES_PATH`，写入口 `/api/tomorrow/voice/notes`），本项未改动存储语义。

## 推送观察期结束（2026-12-08 INF-06）

`PUSH_JUDGE_DRYRUN` 是**既定设计**（不是 bug）：`docs/deliveries/2026-12-07-push-judge-dryrun.md` 明确 M1「先影子模式，只记录不推」，
默认开时 `guardianTick` 全量走 `observePushTick`、零投递（`server/tomorrow/pushGuardian.js` 的 `judgeDryRun` 分支）。
本次补齐的是**观察期结束开关的可运维性**：该键进唯一运行态清单（默认 `1`），结束 = 改 `0` + 重启，`push/tick` 返回
`dryRun:false` 并恢复真实投递；回滚 = 改回 `1` 重启。观察期建议至少攒满 3 个完整日（M2 一致率报表口径）再结束。

## 全量环境变量登记（2026-12-05）

完整清单见 `docs/env-registry.json`（名字 / 类别 / 默认 / 说明）。`server/tomorrow/env-registry.test.mjs` 强制：源码新增 `process.env.X` 必须登记，登记不得有陈旧项。
新增开关时：在 registry 追加条目（按名字排序）；feature-flag 必须写明 default；密钥 default 必须为 null。
默认值为 `unverified` 的开关表示尚未逐项核实，开启前须读代码确认。

拼接计划三项（2026-12-09 批次2 评估后的落点；回滚均为取消变量/改 0 + 重启）：
1. `TOMORROW_PROMPT_PREFIX_CACHE=1`：只多发 `prompt.cache` 观察事件；**2026-12-09 已进受管清单内测开**。
2. `TASK_RETRY_BACKOFF=1`：safeRetry 指数退避；写类动作与 needs_reconciliation 不重试；**2026-12-09 已进受管清单内测开**。
3. `TOMORROW_CHAT_HANDOFF=1`（需 `TOMORROW_CHAT_TOOL_LOOP=1`）：显式 handoff；关注 `handoff` 与 `route.failed` 事件；**仍未开 = 等测评**——缺真机模型测评（多轮回填后交接是否按预期触发/不乱交），且重复工具副作用语义未验收（见交付记录 §批次2）。回滚=取消变量。
4. `JUDGE_IMPORTANCE_V2`：**仍未开 = 等测评**——种子集自洽（42/42 vs 36/42）不等于懂用户；需新反例（非种子集）+ 隔离账号 A/B 后再显式开。
5. `STORE_PROFILE`：**仍不开**——代码审计显示 `withStoreProfile` 产出的 `profile/profileConstraints` 目前**无消费方**（`decideFeed` 输出与关态逐字节等价，`store-feedback.test.mjs` 锁定），开=每次 feed 多一次画像读且无用户可见收益；等判断层接消费方后再开。

## 开关治理（2026-12-11 G4）：生命周期 + 按账号灰度

77 个功能开关的 stage / owner / since / reviewBy 已登记进 docs/env-registry.json；门禁见
server/tomorrow/flag-governance.test.mjs 与 scripts/ops/flag-governance.mjs（ga 超 30 天未删代码、reviewBy 过期都会红）。
按账号灰度用 TOMORROW_FLAG_ROLLOUT（off / whitelist / on 三态，读法统一在 server/tomorrow/contracts/flagRollout.js）；
不配 = 沿用本文件与受管清单里的 env 语义，行为逐字不变。口径、内测白名单与运维操作见 docs/plan/开关治理-20261211.md。
