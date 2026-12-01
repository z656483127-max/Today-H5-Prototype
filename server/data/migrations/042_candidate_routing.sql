CREATE TABLE tomorrow_candidate_routes (
  actor TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('plan', 'event', 'memory_extract')),
  source_id TEXT NOT NULL,
  candidate_id TEXT NOT NULL UNIQUE REFERENCES tomorrow_admission_candidates(id) ON DELETE CASCADE,
  lane TEXT NOT NULL CHECK (lane IN ('fast', 'queue', 'refuse')),
  reason_code TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  hints_json TEXT NOT NULL CHECK (json_valid(hints_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor, source_kind, source_id)
);

CREATE TABLE tomorrow_route_queue (
  candidate_id TEXT PRIMARY KEY REFERENCES tomorrow_candidate_routes(candidate_id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  lane TEXT NOT NULL CHECK (lane IN ('fast', 'queue')),
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  queued_at TEXT NOT NULL
);

CREATE INDEX idx_route_queue_actor_lane ON tomorrow_route_queue(actor, lane, queued_at);
CREATE INDEX idx_route_queue_target ON tomorrow_route_queue(actor, target_type, target_id);
