-- Existing records remain in the legacy partition until explicitly migrated.
ALTER TABLE tasks ADD COLUMN owner_id TEXT;
ALTER TABLE runs ADD COLUMN owner_id TEXT;
CREATE INDEX tasks_owner ON tasks(owner_id);
CREATE INDEX runs_owner ON runs(owner_id);
CREATE TABLE owner_preferences (
  owner_id TEXT NOT NULL,
  id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, id)
);
