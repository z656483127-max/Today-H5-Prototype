-- Existing done rows have no recoverable user completion time.
ALTER TABLE tasks ADD COLUMN completed_at TEXT;
