-- B1b #44 关系库（与 JSON 关系库对齐的并列台账）：边=关系（kind 三层 × depth 三层）。
-- kind：fact（事实，不衰减）/ intent（意图）/ dynamic（动态，随时间衰减）；depth：core/peripheral/stranger。
-- strength=累计证据计数（REAL）；衰减仅由应用层作用于 dynamic 边。
CREATE TABLE IF NOT EXISTS relations (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  kind TEXT NOT NULL,
  depth TEXT NOT NULL,
  strength REAL NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_relations_actor_depth ON relations(actor, depth);
CREATE INDEX IF NOT EXISTS idx_relations_actor_nodes ON relations(actor, from_node, to_node);
