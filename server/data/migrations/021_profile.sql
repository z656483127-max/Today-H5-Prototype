-- EVIDENCE: OWN —— B2 #39 人群四层画像状态表（规则版演示通道）。
-- 与 server/tomorrow/personProfile.js 的 JSON 域 person-profile 并存：本表为后续 SQLite 统一落库预留，
-- 当前运行时读写走 JSON 域（createProfileStore），迁移仅建表不搬数据。
-- 结构层四我卡位与成因层配比只存用户自述（绝不推断，红线4 保守）。
CREATE TABLE IF NOT EXISTS profile_state (
  actor TEXT PRIMARY KEY,
  observations_json TEXT NOT NULL DEFAULT '[]',
  self_statements_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
