-- EVIDENCE: OWN —— B2 #49 容量推断日志表（规则版演示通道）。
-- 运行时读取走 JSON 域（server/tomorrow/capacityInfer.js createCapacityLog；与 014/016 同模式），
-- 本表为后续 SQLite 统一落库预留：记录每次容量三档推导（够/紧/满）的输入事实与依据，
-- 便于后续"capacity_misjudged"反馈对账（B1:857-862）与置信度校准。
CREATE TABLE IF NOT EXISTS capacity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  capacity TEXT NOT NULL,
  pending_count INTEGER,
  today_done_count INTEGER,
  scene TEXT,
  hour INTEGER,
  basis_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_capacity_log_actor ON capacity_log(actor, created_at);
