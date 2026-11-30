-- EVIDENCE: OWN —— 期三：全局状态落库表（施工任务书 §四）
-- 按天分键 = 天然过期（昨天的打扰感不带今天），不需清理任务。
-- field：relationRecent|mood|bodyState|interrupted|deliveredToday|readToday（G4-G8 落库）
-- 现算字段（G1 情境/G2 负载/G3 安静/G9 今天重要事件）不进本表——GET 零写入红线。
CREATE TABLE IF NOT EXISTS tomorrow_day_state (
  actor      TEXT NOT NULL,
  day_key    TEXT NOT NULL,   -- YYYY-MM-DD 本地日
  field      TEXT NOT NULL CHECK (field IN ('relationRecent','mood','bodyState','interrupted','deliveredToday','readToday')),
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (actor, day_key, field)
);
CREATE INDEX IF NOT EXISTS idx_tds_actor_day ON tomorrow_day_state(actor, day_key);
