-- EVIDENCE: OWN —— B1b #52 主动调度队列表（规则版演示通道）。
-- 与 server/tomorrow/proactiveScheduler.js 的读时快照并存：本表为后续 SQLite 统一落库预留，
-- 当前运行时快照为纯函数输出（不落库），迁移仅建表。
CREATE TABLE IF NOT EXISTS proactive_queue (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,            -- 'push' | 'ask'
  actor TEXT NOT NULL,
  topic_key TEXT,
  task_id TEXT,
  state TEXT,
  eligible_at TEXT,
  created_at TEXT NOT NULL
);
