# Deployment flags

| Variable | Default | Production guidance |
|---|---|---|
| MANAGE_BYPASS | 0 | Owner grants and CAS. SQLite required; JSON management writes return 503. Enable with CAS-aware clients. |
| FEED_BATCHES | 0 | Enable date batches after client validation. |
| CARD_SCHEMA_V2 | 0 | Enable only with matching card renderer. |
| FEED_BATCHES_CURSOR_SECRET | unset | Server-only stable random 32+ character secret, shared by instances; configure before batches. Rotation invalidates cursors. |

No running deployment is changed by this document.
