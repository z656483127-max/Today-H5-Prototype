-- One entry per observed source, including repeated observations of the same source.
-- 035 initialized both evidence counters to 1 without recording a source.
ALTER TABLE tomorrow_events ADD COLUMN fresh_until TEXT;
UPDATE tomorrow_events SET evidence_count=0, unique_count=0;

CREATE TABLE tomorrow_event_evidence (
  entry_id INTEGER PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES tomorrow_events(event_id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL
);
CREATE INDEX idx_tev_evidence_source ON tomorrow_event_evidence(event_id, fingerprint);

-- Older writers and imports can omit the two columns (035's defaults are still 1).
CREATE TRIGGER tev_evidence_initial_counts AFTER INSERT ON tomorrow_events
WHEN NEW.evidence_count <> 0 OR NEW.unique_count <> 0
BEGIN
  UPDATE tomorrow_events SET evidence_count=0, unique_count=0 WHERE event_id=NEW.event_id;
END;

CREATE TRIGGER tev_evidence_append AFTER INSERT ON tomorrow_event_evidence
BEGIN
  UPDATE tomorrow_events
  SET evidence_count=evidence_count+1,
      unique_count=unique_count+NOT EXISTS (
        SELECT 1 FROM tomorrow_event_evidence
        WHERE event_id=NEW.event_id AND fingerprint=NEW.fingerprint AND entry_id<>NEW.entry_id
      )
  WHERE event_id=NEW.event_id;
END;

CREATE TRIGGER tev_evidence_tombstone AFTER UPDATE OF deleted_at ON tomorrow_events
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
  DELETE FROM tomorrow_event_evidence WHERE event_id=NEW.event_id;
  UPDATE tomorrow_events SET evidence_count=0, unique_count=0 WHERE event_id=NEW.event_id;
END;
