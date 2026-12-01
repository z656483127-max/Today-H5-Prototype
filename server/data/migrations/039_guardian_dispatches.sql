-- A claim survives the network call. An interrupted sender may already have
-- delivered, so an unresolved claim still occupies one slot for its local day.
CREATE TABLE tomorrow_guardian_dispatches (
  actor TEXT NOT NULL,
  day_key TEXT NOT NULL,
  task_id TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'unknown', 'sent')),
  PRIMARY KEY(actor, day_key, task_id)
);
CREATE INDEX idx_guardian_actor_time ON tomorrow_guardian_dispatches(actor, attempted_at DESC);
