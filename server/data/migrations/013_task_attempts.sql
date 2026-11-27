-- H1：任务执行台账（attempt + event）。与 010 runs / 008 receipts 并行，不改变现有列。
-- task_attempts：每次认领（claim）一条，settle 后落终态（succeeded/queued/failed/needs_reconciliation/lost_lease）。
CREATE TABLE IF NOT EXISTS task_attempts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL,
  worker_id TEXT,
  lease_token TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_task_attempts_task ON task_attempts(task_id, attempt);

-- task_events：attempt 内有序事件流（claimed/started/finished/failed），seq 由 store.appendEvent 分配。
CREATE TABLE IF NOT EXISTS task_events (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_events_attempt ON task_events(attempt_id, seq);
