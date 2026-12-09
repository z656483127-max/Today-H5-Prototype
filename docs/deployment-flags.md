# Deployment flags

| Variable | Default | Production guidance |
|---|---|---|
| MANAGE_BYPASS | 0 | Owner grants and CAS. SQLite required; JSON management writes return 503. Enable with CAS-aware clients. |
| FEED_BATCHES | 0 | Enable date batches after client validation. |
| CARD_SCHEMA_V2 | 0 | Enable only with matching card renderer. |
| FEED_BATCHES_CURSOR_SECRET | unset | Server-only stable random 32+ character secret, shared by instances; configure before batches. Rotation invalidates cursors. |
| TCK_SOURCE_CALENDAR / TCK_SOURCE_RELATIONS / TCK_SOURCE_VOICENOTES | 0 | 今天卡片补信息源三键（默认关）：=1 才采集并追加在三源之后；默认关与既有 sourceRuns 逐字一致。三键都在 `scripts/ops/runtime-switches.json` 唯一清单（默认 0，改 1 + 重启生效；回滚改 0 重启）。 |
| PUSH_JUDGE_DRYRUN | 1 | 推送接 L1 判断层观察期（2026-12-07 M1 影子模式，默认开）：候选只跑判断层并写 `push-dryrun/<date>.jsonl`，**不 claim 不投递**；**观察期结束开关 = 显式 0 + 重启**，真推路径原样恢复。结束口径/核对/回滚见 `docs/plan/内测开关值-20261207.md` §11。 |
| TOMORROW_RELATION_EXTRACT | 0 | B3 图谱自动生长「写」闸（KG-01，2026-12-09 纳入受管清单）：=1 时记忆维护同一次调用顺带抽「名字+关系叫法」写 `relations.json`（模型 token 成本，受 `TOMORROW_RELATION_DAILY_RUNS/TOKENS` 预算）。**代码默认 0；内测值 1 由 `scripts/ops/runtime-switches.json` 唯一清单注入**（demo `.env.local` 可覆盖）。**关掉会怎样**：不再新增关系边，已有边与关系页/1 跳检索不受影响；回滚 = 清单或 demo `.env.local` 改 `0` + 重启（无数据迁移）。注意：KG-07 降噪线合入后，规则版 `extractRelations` 与模型抽取**共用同一个本键闸**（未单独实现 `TOMORROW_RELATION_RULE`；kg-plan §3.1 的独立 RULE 闸留待后续线）→ 「关本键 = 模型抽取 + 规则版写边一起停」；仅当绕过受管重启、直接裸 `node server.js` 且未带 env 时，两个写边才同时为关。 |

No running deployment is changed by this document.

JUDGE_IMPORTANCE_V2 默认0：开启后采用语义重要性三态及独立分支规则（v2-tristate）。只在新反例及隔离账号验证后显式开启；关闭回滚旧二态v1。冻结旧契约未改，不能宣称默认生产已切换。

## 今天卡片补信息源（2026-12-08 INF-03）

`server/tck/sources/index.mjs` 的 `EXTRA_SOURCES`（calendar / relations / voiceNotes）默认关：`TCK_SOURCE_<NAME>=1` 才进采集，
关闭时 `sourcesFor()` 源集合与 `sourceRuns` 和既有 3 源逐字一致（冻结口径不变）。可运维性三点：
1. `docs/env-registry.json` 三个键**单列登记**（feature-flag，default `"0"`，不只靠 `TCK_SOURCE_` 前缀族）；
2. `scripts/ops/runtime-switches.json` + `runtime-switches.ps1` 唯一清单同名键（0），三条重启路径统一注入；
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

拼接计划三项（默认全关，建议开启顺序）：
1. `TOMORROW_PROMPT_PREFIX_CACHE=1`：只多发 `prompt.cache` 观察事件；回滚=取消变量。
2. `TASK_RETRY_BACKOFF=1`：safeRetry 指数退避；写类动作与 needs_reconciliation 不重试；回滚=取消变量。
3. `TOMORROW_CHAT_HANDOFF=1`（需 `TOMORROW_CHAT_TOOL_LOOP=1`）：显式 handoff；关注 `handoff` 与 `route.failed` 事件；回滚=取消变量。
