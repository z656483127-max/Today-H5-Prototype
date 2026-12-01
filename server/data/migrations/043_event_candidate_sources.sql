CREATE TABLE IF NOT EXISTS tomorrow_event_candidate_sources (
  event_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (event_id, actor)
);

-- A deleted source must not leave its duplicated plaintext in the new candidate layer.
-- These triggers only clean the new tables, including deletion after the feature is disabled.
CREATE TRIGGER event_candidate_source_removed AFTER UPDATE OF deleted_at ON tomorrow_events
WHEN NEW.deleted_at IS NOT NULL
BEGIN
  DELETE FROM tomorrow_admission_candidates WHERE actor=NEW.actor AND id IN (
    SELECT candidate_id FROM tomorrow_candidate_routes
    WHERE actor=NEW.actor AND source_kind='event' AND source_id=NEW.event_id
  );
  DELETE FROM tomorrow_event_candidate_sources WHERE actor=NEW.actor AND event_id=NEW.event_id;
END;

CREATE TRIGGER event_candidate_source_deleted AFTER DELETE ON tomorrow_events
BEGIN
  DELETE FROM tomorrow_admission_candidates WHERE actor=OLD.actor AND id IN (
    SELECT candidate_id FROM tomorrow_candidate_routes
    WHERE actor=OLD.actor AND source_kind='event' AND source_id=OLD.event_id
  );
  DELETE FROM tomorrow_event_candidate_sources WHERE actor=OLD.actor AND event_id=OLD.event_id;
END;
