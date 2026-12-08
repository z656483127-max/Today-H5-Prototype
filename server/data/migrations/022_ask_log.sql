-- B2 #42/#48 提问/刷新台账（与 JSON ask-log.json 并列）：自主发问与拒答处理记录。
-- refusal_type：direct|polite|distract|silent（4 类拒答路径）；action 为规则版处理动作。
CREATE TABLE IF NOT EXISTS ask_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  topic TEXT,
  question TEXT,
  refusal_type TEXT,
  action TEXT,
  note TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ask_log_actor ON ask_log(actor, created_at);
