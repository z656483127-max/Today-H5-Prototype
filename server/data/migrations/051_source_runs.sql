-- G3 链路① P0-2：sourceRuns 运行台账（2026-12-11，g3/judgment-delivery）
-- 每跑一次采集/类型化收口落一行：taskId · traceId · iterations · toolCalls · candidatesFound ·
-- outcomeSummary（Today 08_L5 §3.1 的六字段）。只由写入口（runCollectTypes）记录，GET 探测不写。
-- 开关：TOMORROW_SOURCE_RUNS（默认 0）。
CREATE TABLE tomorrow_source_runs (
  run_id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  source_id TEXT NOT NULL,
  task_id TEXT,
  trace_id TEXT,
  iterations INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  candidates_found INTEGER NOT NULL DEFAULT 0,
  outcome_summary TEXT,
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'partial')),
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_source_runs_actor ON tomorrow_source_runs(actor, created_at DESC);
CREATE INDEX idx_source_runs_source ON tomorrow_source_runs(source_id, created_at DESC);
