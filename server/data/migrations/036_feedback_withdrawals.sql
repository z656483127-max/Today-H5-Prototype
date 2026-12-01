-- An owner-scoped receipt contains no feedback payload. It also reserves the retired ID.
CREATE TABLE IF NOT EXISTS feedback_withdrawals (
  actor TEXT NOT NULL,
  feedback_id TEXT NOT NULL,
  PRIMARY KEY (actor, feedback_id)
) WITHOUT ROWID;
