-- EVIDENCE: OWN —— B1b #62 屏蔽机制链条规则表（SQLite 预留；运行时 JSON 域
-- server/tomorrow/suppression.js createSuppressionStore，与 014/016 同模式）。
-- 口径：屏蔽必须有期（ttl_ms 上限 30 天）、可查可改可撤回（revoked_at 保留记录）；
-- scope=task/theme/global 三级降噪；reason 必填（为什么不给）。
CREATE TABLE IF NOT EXISTS suppression_rules (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  scope TEXT NOT NULL,
  task_id TEXT,
  topic TEXT,
  reason TEXT NOT NULL,
  ttl_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_suppression_rules_actor ON suppression_rules(actor, scope);
