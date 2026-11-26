-- EVIDENCE: A —— 表结构来自实测批次/简报/偏好/反馈/flags 响应
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, pushed_at TEXT NOT NULL,
  is_read INTEGER DEFAULT 0, is_debug INTEGER DEFAULT 0, debug_run_id TEXT,
  show_in_feed INTEGER DEFAULT 1, title TEXT
);
CREATE TABLE IF NOT EXISTS widgets (
  id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, ord INTEGER NOT NULL,
  manifest_json TEXT NOT NULL, bundle_hash TEXT, bundle_bytes INTEGER
);
CREATE INDEX IF NOT EXISTS idx_widgets_batch ON widgets(batch_id, ord);
CREATE TABLE IF NOT EXISTS briefs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, template_id TEXT NOT NULL,
  version INTEGER NOT NULL, enabled INTEGER DEFAULT 1, disabled_reason TEXT,
  disabled_at TEXT, schedule_json TEXT, capabilities_json TEXT,
  name TEXT, header_image_json TEXT, content_preference_edit_entry_json TEXT
);
CREATE TABLE IF NOT EXISTS brief_preferences (
  brief_id TEXT PRIMARY KEY, text TEXT DEFAULT '', version_hash TEXT,
  is_default INTEGER DEFAULT 1, description TEXT
);
CREATE TABLE IF NOT EXISTS feedbacks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, widget_id TEXT NOT NULL,
  kind TEXT NOT NULL, payload_json TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feature_flags (
  key TEXT PRIMARY KEY, value TEXT, value_type TEXT, source TEXT, default_value TEXT
);
CREATE TABLE IF NOT EXISTS ws_tickets (
  jti TEXT PRIMARY KEY, user_id TEXT, lane TEXT, capabilities TEXT,
  issued_at INTEGER, expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, ts TEXT NOT NULL,
  entities_json TEXT, payload_json TEXT, content_hash TEXT
);
