CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  lease_token TEXT,
  operation_id TEXT,
  status TEXT NOT NULL,
  result_ref TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS receipts_task ON receipts(task_id, attempt);
