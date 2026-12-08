-- B2 #58 养成：事件溯源计数表（只记「已发生」事件；无评分/天数/进度字段——红线）
CREATE TABLE IF NOT EXISTS growth_events (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('completion','feedback','adopted','corrected','retracted')),
  task_id TEXT,
  at TEXT NOT NULL
);
