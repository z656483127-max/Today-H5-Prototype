-- EVIDENCE: OWN —— B1b #43 迎合配额状态表（规则版演示通道）。
-- 与 server/tomorrow/engagementQuota.js 的 JSON 域 engagement-quota 并存：本表为后续 SQLite 统一落库预留，
-- 当前运行时读写走 JSON 域（createQuotaStore），迁移仅建表不搬数据。
CREATE TABLE IF NOT EXISTS engagement_quota (
  topic_key TEXT NOT NULL,
  actor TEXT NOT NULL,
  topic TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (actor, topic_key, day)
);
