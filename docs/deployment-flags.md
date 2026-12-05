# Deployment flags

| Variable | Default | Production guidance |
|---|---|---|
| MANAGE_BYPASS | 0 | Owner grants and CAS. SQLite required; JSON management writes return 503. Enable with CAS-aware clients. |
| FEED_BATCHES | 0 | Enable date batches after client validation. |
| CARD_SCHEMA_V2 | 0 | Enable only with matching card renderer. |
| FEED_BATCHES_CURSOR_SECRET | unset | Server-only stable random 32+ character secret, shared by instances; configure before batches. Rotation invalidates cursors. |

No running deployment is changed by this document.

JUDGE_IMPORTANCE_V2 默认0：开启后采用语义重要性三态及独立分支规则（v2-tristate）。只在新反例及隔离账号验证后显式开启；关闭回滚旧二态v1。冻结旧契约未改，不能宣称默认生产已切换。
