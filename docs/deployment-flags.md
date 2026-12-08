# Deployment flags

| Variable | Default | Production guidance |
|---|---|---|
| MANAGE_BYPASS | 0 | Owner grants and CAS. SQLite required; JSON management writes return 503. Enable with CAS-aware clients. |
| FEED_BATCHES | 0 | Enable date batches after client validation. |
| CARD_SCHEMA_V2 | 0 | Enable only with matching card renderer. |
| FEED_BATCHES_CURSOR_SECRET | unset | Server-only stable random 32+ character secret, shared by instances; configure before batches. Rotation invalidates cursors. |

No running deployment is changed by this document.

JUDGE_IMPORTANCE_V2 默认0：开启后采用语义重要性三态及独立分支规则（v2-tristate）。只在新反例及隔离账号验证后显式开启；关闭回滚旧二态v1。冻结旧契约未改，不能宣称默认生产已切换。

## 全量环境变量登记（2026-12-05）

完整清单见 `docs/env-registry.json`（名字 / 类别 / 默认 / 说明）。`server/tomorrow/env-registry.test.mjs` 强制：源码新增 `process.env.X` 必须登记，登记不得有陈旧项。
新增开关时：在 registry 追加条目（按名字排序）；feature-flag 必须写明 default；密钥 default 必须为 null。
默认值为 `unverified` 的开关表示尚未逐项核实，开启前须读代码确认。

拼接计划三项（默认全关，建议开启顺序）：
1. `TOMORROW_PROMPT_PREFIX_CACHE=1`：只多发 `prompt.cache` 观察事件；回滚=取消变量。
2. `TASK_RETRY_BACKOFF=1`：safeRetry 指数退避；写类动作与 needs_reconciliation 不重试；回滚=取消变量。
3. `TOMORROW_CHAT_HANDOFF=1`（需 `TOMORROW_CHAT_TOOL_LOOP=1`）：显式 handoff；关注 `handoff` 与 `route.failed` 事件；回滚=取消变量。
