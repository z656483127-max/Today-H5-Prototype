-- P1 习惯 / 目标（2026-12-12，feature/p1-habits-goals-20261212）：对齐 Today 的 Habit / Goal 两个实体。
-- 三张表：
--   tomorrow_habits         一个习惯一行（name / freq=daily|weekly），owner 作用域；
--   tomorrow_habit_checkins 一天一行（PK habit_id+day）→ 重复打卡天然幂等；删习惯时同事务级联删；
--   tomorrow_goals          数值进度（target > 0 / current >= 0 / deadline 可空）。
-- 日键 day 一律业务日 YYYY-MM-DD（server/tomorrow/businessDay.js#businessDayKey，默认 Asia/Shanghai）；
-- 迁移器只正向执行，回滚见 server/data/migrations/down/052_habits_goals.down.sql（手工执行）。
-- 开关：TOMORROW_HABITS（默认 0；关 = 两组端点 404、库不读不写）。

CREATE TABLE IF NOT EXISTS tomorrow_habits (
  habit_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  freq TEXT NOT NULL CHECK (freq IN ('daily', 'weekly')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_habits_owner ON tomorrow_habits(owner_id);

CREATE TABLE IF NOT EXISTS tomorrow_habit_checkins (
  habit_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  day TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (habit_id, day)
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_habit_checkins_owner_day ON tomorrow_habit_checkins(owner_id, day);

CREATE TABLE IF NOT EXISTS tomorrow_goals (
  goal_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  target REAL NOT NULL CHECK (target > 0),
  current REAL NOT NULL DEFAULT 0 CHECK (current >= 0),
  unit TEXT,
  deadline TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_goals_owner ON tomorrow_goals(owner_id);
