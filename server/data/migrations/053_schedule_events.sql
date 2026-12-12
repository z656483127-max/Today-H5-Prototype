-- P0 日程/日历（2026-12-12，feature/p0-calendar-20261212）：日程实体表。
-- 对齐 Today 日程实体：id/title/start/end/allDay/location/repeat/reminders[]；
-- 与 tomorrow_events（源头事件日志）分开：那是「发生过的事」的台账，本表是「安排好的日程」。
-- 重复规则存 RRULE 子集原文（FREQ=DAILY|WEEKLY|MONTHLY + BYDAY + COUNT/UNTIL），展开在读取时做（calendar/rrule.js）；
-- 提醒存 minutesBefore 整数数组（JSON），触发在查询窗口内计算（calendar/reminders.js）。
-- owner_id 沿用现有 SQLite 口径：demo 模式为 NULL，账号模式按 actor 分区。
-- 开关：TOMORROW_CALENDAR_EVENTS（默认开；=0 时端点显式 404，前端回落为原「今天的日程」）。
CREATE TABLE IF NOT EXISTS tomorrow_schedule_events (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT,
  title          TEXT NOT NULL,
  start_at       TEXT NOT NULL,
  end_at         TEXT,
  all_day        INTEGER NOT NULL DEFAULT 0,
  location       TEXT,
  repeat_rule    TEXT,
  reminders_json TEXT NOT NULL DEFAULT '[]',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_tse_owner_start ON tomorrow_schedule_events(owner_id, start_at);
CREATE INDEX IF NOT EXISTS idx_tse_owner_updated ON tomorrow_schedule_events(owner_id, updated_at);

-- down（人工回滚，不由 migrate 执行；migrate 只按文件名顺序执行 *.sql 且只前滚）：
--   DROP INDEX IF EXISTS idx_tse_owner_updated;
--   DROP INDEX IF EXISTS idx_tse_owner_start;
--   DROP TABLE IF EXISTS tomorrow_schedule_events;
--   DELETE FROM schema_migrations WHERE version = '053_schedule_events.sql';
