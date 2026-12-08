-- EVIDENCE: OWN —— B3 #40 四我卡位表（规则基线演示通道）。
-- 与 server/tomorrow/fourSelf.js 的读时快照并存：本表为后续 SQLite 统一落库预留，
-- 当前运行时为纯函数快照（不落库），迁移仅建表。真实推断未接入（llmImplemented:false）。
CREATE TABLE IF NOT EXISTS four_self (
  actor TEXT PRIMARY KEY,
  four_self TEXT,
  basis TEXT,
  confidence TEXT,
  updated_at TEXT NOT NULL
);
