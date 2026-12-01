CREATE TABLE tomorrow_admission_candidates (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  source_json TEXT NOT NULL CHECK (json_valid(source_json)),
  fact TEXT NOT NULL,
  evidences_json TEXT NOT NULL CHECK (json_valid(evidences_json)),
  fresh_until TEXT NOT NULL
);

CREATE INDEX idx_admission_actor ON tomorrow_admission_candidates(actor);
