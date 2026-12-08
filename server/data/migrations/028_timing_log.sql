-- B3 #50 时机判断台账（与规则基线 timingInfer 输出对齐的并列记录表；写入由后续调度泳道接线，本轮只建表）。
-- decision：not_now（情境休息，全延后）/ now（到期临近 ≤2h）/ unknown（模型路径禁用，不猜）。
CREATE TABLE IF NOT EXISTS timing_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  scene TEXT,
  hour INTEGER,
  task_due TEXT,
  decision TEXT NOT NULL,
  reason TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_timing_log_actor ON timing_log(actor, created_at);
