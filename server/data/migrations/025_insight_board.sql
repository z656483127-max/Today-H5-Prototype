-- B2 #60 照见 12 格：只存「已发生的记录」；结局四态（对/不是/先放着/没反应）；空态不编造
CREATE TABLE IF NOT EXISTS insight_board (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  type TEXT NOT NULL,
  layer TEXT NOT NULL,
  content TEXT NOT NULL,
  source_quote TEXT,
  outcome TEXT,
  outcome_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
