# Deployment flags

| Variable | Default | Production guidance |
|---|---|---|
| MANAGE_BYPASS | 0 | Owner grants and CAS. SQLite required; JSON management writes return 503. Enable with CAS-aware clients. |
| FEED_BATCHES | 0 | Enable date batches after client validation. |
| CARD_SCHEMA_V2 | 0 | Enable only with matching card renderer. |
| FEED_BATCHES_CURSOR_SECRET | unset | Server-only stable random 32+ character secret, shared by instances; configure before batches. Rotation invalidates cursors. |
| TCK_SOURCE_CALENDAR / TCK_SOURCE_RELATIONS / TCK_SOURCE_VOICENOTES | 0（代码默认） | 今天卡片补信息源三键：=1 才采集并追加在三源之后。**代码默认 0（=0 与未设置等价，关态与既有 3 源逐字一致）；2026-12-09 批次2 起内测由 `scripts/ops/runtime-switches.json` 受管清单显式开 1**（本地只读存储：calendar=`calendarStore.listChecked` / relations=`relationGraph.grouped` / voiceNotes=`listVoiceNotes`；单源失败只记 `sourceRuns` 不拖垮整体）。回滚 = 清单或 demo `.env.local` 改 0 + 重启。 |
| TASK_RETRY_BACKOFF | 0 | **2026-12-09 批次2 开（内测受管清单 =1）**：任务 safeRetry 失败回落 queued 时按 `min(cap, base*2^(attempt-1))` + equal jitter 指数退避（`taskWorker.computeBackoffMs`；base 1s/cap 60s；写类动作与 `needs_reconciliation` 不自动重试语义不变）。默认 0 = 立即重排逐字不变；回滚 = 改 0 + 重启。 |
| TOMORROW_PROMPT_PREFIX_CACHE | 0 | **2026-12-09 批次2 开（内测受管清单 =1）**：只多发 `prompt.cache` 观察事件（前缀命中/变化尾巴 + provider 回报的 cache 用量只读口径；不改请求形状、usage 记账与调用次数）。默认 0 = 零事件；回滚 = 改 0 + 重启。 |
| REAL_OBSERVATION_ENABLED | 0 | **2026-12-09 批次2 开（内测受管清单 =1）**：真实观察外呼门禁（天气 open-meteo / RSS 资讯；`lib/sources.js` 的 `gate(REAL_OBSERVATION)`）。开 = 聊天天气/资讯工具与 legacy 卡片生成可取得真实数据；失败显式降级（H10：不伪造温度/资讯，不硬编码可信值）。默认 0 = `capability_disabled` 快速失败；回滚 = 改 0 + 重启。 |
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

拼接计划三项（2026-12-09 批次2 评估后的落点；回滚均为取消变量/改 0 + 重启）：
1. `TOMORROW_PROMPT_PREFIX_CACHE=1`：只多发 `prompt.cache` 观察事件；**2026-12-09 已进受管清单内测开**。
2. `TASK_RETRY_BACKOFF=1`：safeRetry 指数退避；写类动作与 needs_reconciliation 不重试；**2026-12-09 已进受管清单内测开**。
3. `TOMORROW_CHAT_HANDOFF=1`（需 `TOMORROW_CHAT_TOOL_LOOP=1`）：显式 handoff；关注 `handoff` 与 `route.failed` 事件；**仍未开 = 等测评**——缺真机模型测评（多轮回填后交接是否按预期触发/不乱交），且重复工具副作用语义未验收（见交付记录 §批次2）。回滚=取消变量。
4. `JUDGE_IMPORTANCE_V2`：**仍未开 = 等测评**——种子集自洽（42/42 vs 36/42）不等于懂用户；需新反例（非种子集）+ 隔离账号 A/B 后再显式开。
5. `STORE_PROFILE`：**仍不开**——代码审计显示 `withStoreProfile` 产出的 `profile/profileConstraints` 目前**无消费方**（`decideFeed` 输出与关态逐字节等价，`store-feedback.test.mjs` 锁定），开=每次 feed 多一次画像读且无用户可见收益；等判断层接消费方后再开。
