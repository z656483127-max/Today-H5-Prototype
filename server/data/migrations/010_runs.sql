CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  text TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  task_id TEXT,
  result_ref TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS runs_op ON runs(operation_id);
