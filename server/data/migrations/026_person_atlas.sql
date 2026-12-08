-- EVIDENCE: OWN —— B2.5 #61 人群图谱 L0-L3 数据模型表（规则版演示通道）。
-- 与 server/tomorrow/personProfile.js 的 JSON 域 person-profile（观察序列+自述）并存：本表为后续 SQLite 统一落库预留，
-- 当前运行时读写走 JSON 域（personAtlas 复用 createProfileStore），迁移仅建表不搬数据。
-- L0 成因/L1 四我卡位只存用户自述（绝不推断，红线4 保守）；L2 表现弱先验；L3 状态实时合成不落库。
CREATE TABLE IF NOT EXISTS person_atlas (
  actor TEXT PRIMARY KEY,
  self_statements_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
