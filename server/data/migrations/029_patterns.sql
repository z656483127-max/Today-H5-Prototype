-- EVIDENCE: OWN —— B3 #53 预判 L2 模式识别 / #54 预判 L3 风险预警（规则版演示通道）。
-- 运行时为纯函数只读计算（server/tomorrow/patternL2.js、riskL3.js；端点 GET 只读），
-- 本表为后续 SQLite 统一落库/审计预留（与 014/016/023 同模式）：
--   pattern_l2：同主题+同时段共现 ≥3 的模式记录（低置信，仅陈述不加建议）；
--   risk_l3：L3 风险预警（evidence 必填；advisory 恒 NULL —— 只给依据不给结论；L4 永不做）。
CREATE TABLE IF NOT EXISTS pattern_l2 (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  pattern_key TEXT NOT NULL,
  slot TEXT,
  topic TEXT,
  topic_text TEXT,
  observations INTEGER NOT NULL,
  confidence TEXT NOT NULL,
  statement TEXT,
  evidence_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pattern_l2_actor ON pattern_l2(actor, created_at);

CREATE TABLE IF NOT EXISTS risk_l3 (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  risk TEXT NOT NULL,
  severity TEXT NOT NULL,
  confidence TEXT,
  statement TEXT,
  evidence_json TEXT,
  advisory TEXT CHECK (advisory IS NULL), -- L3 只给依据不给结论：advisory 恒 NULL（L4 永不写）
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_risk_l3_actor ON risk_l3(actor, severity);
