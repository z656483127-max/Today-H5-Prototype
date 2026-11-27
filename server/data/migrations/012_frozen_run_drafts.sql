ALTER TABLE runs ADD COLUMN draft_json TEXT;
ALTER TABLE runs ADD COLUMN draft_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN planner_mode TEXT NOT NULL DEFAULT 'rule';
ALTER TABLE runs ADD COLUMN provider_request_id TEXT;
ALTER TABLE runs ADD COLUMN last_revision_id TEXT;
ALTER TABLE runs ADD COLUMN last_revision_hash TEXT;
