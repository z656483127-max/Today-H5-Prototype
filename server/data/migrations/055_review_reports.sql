-- P1 复盘 / 统计（2026-12-12，feature/p1-review-stats）：周报/月报快照。
-- 一行 = 一个 owner 一个周期（week/month）的一份报告：
--   stats_json  = 生成时的统计快照（用来判断数据变了、报告没重生成 = stale）；
--   report_md   = 报告正文（模型版或规则版兜底）；
--   source/model/prompt_version = 生成审计链（source=model|rule）。
-- UNIQUE(owner_id, kind, period_start) → 同周期重生成是 upsert，不会堆行；每 owner 每类保留最近 24 份。
-- 本表只由 server/tomorrow/review/store.js 读写（L3），开关 TOMORROW_REVIEW_STATS=0 时整体不读写。
-- 迁移器只正向执行；回滚见 server/data/migrations/down/055_review_reports.down.sql（手工执行）。
CREATE TABLE IF NOT EXISTS tomorrow_review_reports (
  report_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('week', 'month')),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  stats_json TEXT NOT NULL,
  report_md TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('model', 'rule')),
  model TEXT,
  prompt_version TEXT,
  generated_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_id, kind, period_start)
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_review_reports_owner
  ON tomorrow_review_reports(owner_id, kind, period_start DESC);
