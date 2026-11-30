-- EVIDENCE: OWN —— 批次2 期二：照见候选落库（认/不认/毕业闭环的存储）
-- 候选是推断（certainty=inferred 语义），status 四态：pending/ack/deny/graduate。
-- 红线：候选不自动写记忆；deny 的候选不再复活（同 kind+text 不再生成——由 finder 生成侧去重）。
CREATE TABLE IF NOT EXISTS insight_candidates (
  candidate_id TEXT PRIMARY KEY,
  actor        TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('repeat','tug','change','gap')),
  category     TEXT NOT NULL CHECK (category IN ('understand','help','achieve','continue')),
  text         TEXT NOT NULL,
  basis_json   TEXT NOT NULL DEFAULT '[]',
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ack','deny','graduate')),
  created_at   TEXT NOT NULL,
  decided_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_ic_actor_status ON insight_candidates(actor, status);
