-- EVIDENCE: OWN —— B4 #59 毕业机制快照表（规则版演示通道）。
-- 运行时为只读计算（server/tomorrow/graduation.js graduationOf；端点 GET 只读），
-- 本表为后续 SQLite 统一落库/审计预留（与 014/016/023/029 同模式）：
--   phase 只有 accompaniment|graduation 两态定性；无评分/连续天数/完成率/进度/排名列（红线）。
CREATE TABLE IF NOT EXISTS graduation_snapshot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('accompaniment', 'graduation')),
  cling_json TEXT,
  grow_json TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_graduation_snapshot_actor ON graduation_snapshot(actor, created_at);
