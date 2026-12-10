import { ensureSqlite } from './sqlite.js';
import { shouldBumpObservation } from '../tomorrow/events/counts.js';
import { authnEnabled } from '../tomorrow/authn/config.js';
import { contractColumns, contractFromRow } from '../tomorrow/events/contract.js';

export function recentEventKeys(actor) {
  return ensureSqlite().prepare('SELECT event_id, identity_key, recorded_at FROM tomorrow_events WHERE actor=? ORDER BY recorded_at DESC LIMIT 100').all(actor);
}

export function previousMemoryEvent(actor, text, match) {
  try {
    const db = ensureSqlite();
    const row = match === 'contains'
      ? db.prepare("SELECT event_id FROM tomorrow_events WHERE actor=? AND channel='memory' AND (text=? OR text LIKE ?) ORDER BY recorded_at DESC LIMIT 1").get(actor, text, '%' + text + '%')
      : db.prepare("SELECT event_id FROM tomorrow_events WHERE actor=? AND channel='memory' AND text=? ORDER BY recorded_at DESC LIMIT 1").get(actor, text);
    return row?.event_id || null;
  } catch {
    return null; // An optional link to an older version cannot block recording this observation.
  }
}

// G3 ①（开关 TOMORROW_EVENT_CONTRACT_V2）：读回 23 字段事件对象。
// 旧行缺失列 → null/空数组（contractFromRow 不编造默认版本号/窗口位）。
export function eventContractOf(actor, eventId) {
  try {
    const row = ensureSqlite().prepare(`SELECT event_id, actor, identity_key, channel, occurred_at, recorded_at,
      text, fresh_until, trace_id, source_id, source_task_id, pipeline_version, source_set,
      source_definition_version, watermark_compatibility_key, phase, created_in_window, evidences_json,
      router_json, merge_target_json, decision_task_ids_json, feedback_subject_id, feedback_json,
      importance_deferral_count, importance_pending_since
      FROM tomorrow_events WHERE actor=? AND event_id=?`).get(actor, eventId);
    if (!row) return null;
    return contractFromRow({ ...row, created_at: row.recorded_at });
  } catch {
    return null;
  }
}

// When the pipeline was enabled after an observation was first recorded, derive its
// candidate from the persisted observation. Later observations cannot refresh the first envelope.
function frozenSource(db, {actor, eventId, text, tags, recordedAt, observation}) {
  const stored = db.prepare(`SELECT e.text, e.tags_json, e.recorded_at, e.fresh_until, s.payload_json
    FROM tomorrow_events e LEFT JOIN tomorrow_event_candidate_sources s ON e.event_id=s.event_id AND e.actor=s.actor
    WHERE e.actor=? AND e.event_id=? AND e.deleted_at IS NULL`).get(actor, eventId);
  const fact = stored ? stored.text : text;
  const sourceTags = stored ? JSON.parse(stored.tags_json) : tags;
  const payload = stored?.payload_json ? JSON.parse(stored.payload_json) : {
    fact, evidences: [{text:fact, observedAt: stored?.recorded_at ?? recordedAt, source:{id:eventId,name:'持久化事件原文'}}],
    freshUntil: stored ? stored.fresh_until : observation.freshUntil,
  };
  return {payload, tags:sourceTags};
}

// Candidate admission, its route and the observation commit share one SQLite savepoint.
// Refused and failed candidates still leave a raw audit observation and frozen evidence.
export function appendObservation(data, { publish, updateState } = {}) {
  const { eventId, actor, identityKey, channel, occurredAt, recordedAt, text, tags, depth, supersedes, observation, project, taskId, hashes, contract } = data;
  const db = ensureSqlite();
  db.exec('SAVEPOINT record_observation');
  try {
    if(data.collectType==='Event'){
      const prior=db.prepare('SELECT actor,text FROM tomorrow_events WHERE event_id=?').get(eventId);
      if(prior&&(prior.actor!==actor||prior.text!==text)){const error=Error('typed event identity/content conflict');error.code='collect.event_conflict';throw error;}
    }
    let source, candidateAdmission;
    if (publish) {
      try {
        source = frozenSource(db, data);
        candidateAdmission = publish(source);
      } catch {
        candidateAdmission = { ok:false, code:'candidate_queue.storage_error', status:503,
          message:'事件已保存，候选派生未完成，请重试' };
      }
    }
    const inserted = (() => {
      // G3 ①：事件对象契约列。开关关闭时调用方不传 contract，全部落 NULL/0（旧行为）。
      const columns = ['event_id', 'actor', 'identity_key', 'channel', 'occurred_at', 'recorded_at', 'text',
        'tags_json', 'depth', 'supersedes', 'revision', 'evidence_count', 'unique_count', 'fresh_until', 'hashes_json'];
      const values = [eventId, actor, identityKey, channel, String(occurredAt || recordedAt), String(recordedAt),
        text, JSON.stringify(tags), depth, supersedes, 1, 0, 0, observation.freshUntil,
        hashes ? JSON.stringify(hashes) : null];
      const contractValues = { source_id: contract?.sourceId ?? null, ...contractColumns(contract) };
      for (const [column, value] of Object.entries(contractValues)) { columns.push(column); values.push(value); }
      return db.prepare('INSERT INTO tomorrow_events (' + columns.join(',') + ') VALUES ('
        + columns.map(() => '?').join(',') + ') ON CONFLICT(event_id) DO NOTHING').run(...values);
    })();
    if (shouldBumpObservation(inserted.changes)) {
      const updated = db.prepare(`UPDATE tomorrow_events SET observation_count=observation_count+1,
        fresh_until=MAX(COALESCE(fresh_until,''),?) WHERE event_id=? AND actor=? AND deleted_at IS NULL`).run(observation.freshUntil, eventId, actor);
      if (!updated.changes) throw new Error('event unavailable');
    }
    // Persisted hashes are the single source (a deduped observation keeps its first envelope).
    let storedHashes = null;
    try {
      const row = db.prepare('SELECT hashes_json FROM tomorrow_events WHERE event_id=? AND actor=?').get(eventId, actor);
      if (row && row.hashes_json) storedHashes = JSON.parse(row.hashes_json);
    } catch (_) {
      storedHashes = null;
    }
    if (source) {
      db.prepare('INSERT OR IGNORE INTO tomorrow_event_candidate_sources(event_id,actor,payload_json) VALUES(?,?,?)')
        .run(eventId, actor, JSON.stringify(source.payload));
    }
    if (observation.fingerprints.length) {
      const append = db.prepare('INSERT INTO tomorrow_event_evidence (event_id, fingerprint) VALUES (?, ?)');
      for (const fingerprint of observation.fingerprints) append.run(eventId, fingerprint);
    }
    for (const p of project || []) {
      if (p?.target && p.targetId) db.prepare('INSERT OR IGNORE INTO tomorrow_projections (event_id, target, target_id, created_at) VALUES (?,?,?,?)')
        .run(eventId, p.target, String(p.targetId), new Date().toISOString());
    }
    updateState();
    db.exec('RELEASE record_observation');
    if (taskId) {
      // Legacy tasks may lack a writable backlink. The event and its projection are still authoritative.
      try { db.prepare('UPDATE tasks SET event_id=? WHERE id=? AND owner_id IS ?').run(eventId, taskId, authnEnabled() ? actor : null); } catch {}
    }
    return { candidateAdmission, hashes: storedHashes };
  } catch (err) {
    db.exec('ROLLBACK TO record_observation; RELEASE record_observation');
    throw err;
  }
}

const nowIso = () => new Date().toISOString();
// A feedback projection and its source are one SQLite write, including retries after a partial JSON/SQLite operation.
function feedbackTransaction(operation) {
  try {
    const db = ensureSqlite();
    db.exec('SAVEPOINT feedback_projection');
    try {
      const result = operation(db);
      if (!result.ok) db.exec('ROLLBACK TO feedback_projection');
      db.exec('RELEASE feedback_projection');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO feedback_projection');
      db.exec('RELEASE feedback_projection');
      throw error;
    }
  } catch (error) {
    return { ok: false, code: 'storage_error', error: error.message };
  }
}

export function appendFeedbackEvent({ actor, feedbackId, allowReplay, eventId, recordedAt, digest }, save) {
  return feedbackTransaction((db) => {
    if (db.prepare('SELECT 1 FROM feedback_withdrawals WHERE actor=? AND feedback_id=?').get(actor, feedbackId)) {
      return { ok: false, code: 'conflict' };
    }
    const mappings = db.prepare(`
      SELECT e.event_id, e.channel, e.deleted_at, e.tags_json, e.recorded_at, p.removed_at
      FROM tomorrow_projections p JOIN tomorrow_events e ON e.event_id = p.event_id
      WHERE e.actor = ? AND p.target = 'judgment' AND p.target_id = ? LIMIT 2
    `).all(actor, feedbackId);
    if (mappings.length) {
      const [source] = mappings;
      // Only a durable retry of the very same write may adopt an existing projection.
      if (!allowReplay || mappings.length !== 1 || source.event_id !== eventId
          || source.channel !== 'feedback' || source.removed_at || source.deleted_at
          || (recordedAt && source.recorded_at !== recordedAt)
          || JSON.parse(source.tags_json).T4?.feedbackDigest !== digest) {
        return { ok: false, code: 'conflict' };
      }
      return { ok: true, eventId, replayed: true };
    }
    if (db.prepare('SELECT 1 FROM tomorrow_events WHERE event_id = ?').get(eventId)) {
      // A previously committed source without its link cannot prove this intent created it.
      return { ok: false, code: 'conflict' };
    }
    const result = save();
    return result.ok ? result : { ...result, code: 'storage_error' };
  });
}

export function retireFeedbackProjection({ actor, feedbackId, ownerRecord = false, wantReceipt = false }) {
  if (!actor || !feedbackId) return { ok: false, code: 'invalid_input' };
  return feedbackTransaction((db) => {
    const sources = db.prepare(`
      SELECT e.event_id, e.channel FROM tomorrow_projections p
      JOIN tomorrow_events e ON e.event_id = p.event_id
      WHERE e.actor = ? AND p.target = 'judgment' AND p.target_id = ? AND p.removed_at IS NULL
    `).all(actor, feedbackId);
    const now = nowIso();
    for (const { event_id: eventId, channel } of sources) {
      db.prepare("UPDATE tomorrow_projections SET removed_at = ? WHERE event_id = ? AND target = 'judgment' AND target_id = ? AND removed_at IS NULL")
        .run(now, eventId, feedbackId);
      if (channel !== 'feedback') continue;
      const other = db.prepare('SELECT 1 FROM tomorrow_projections WHERE event_id = ? AND removed_at IS NULL LIMIT 1').get(eventId);
      if (other) {
        // A shared legacy source cannot attribute its original comment to the surviving link.
        db.prepare('UPDATE tomorrow_events SET text = NULL WHERE event_id = ? AND actor = ?').run(eventId, actor);
      } else {
        db.prepare("UPDATE tomorrow_events SET text = NULL, deleted_at = ?, delete_reason = 'feedback_withdrawn' WHERE event_id = ? AND actor = ? AND deleted_at IS NULL")
          .run(now, eventId, actor);
      }
    }
    if (ownerRecord || sources.length) {
      // The JSON lock verifies the owner before this transaction. Only the ID is retained.
      db.prepare('INSERT OR IGNORE INTO feedback_withdrawals (actor, feedback_id) VALUES (?, ?)').run(actor, feedbackId);
    } else if (wantReceipt) {
      const confirmed = db.prepare(`
        SELECT 1 FROM feedback_withdrawals WHERE actor=? AND feedback_id=?
        UNION ALL
        SELECT 1 FROM tomorrow_projections p JOIN tomorrow_events e USING(event_id)
        WHERE e.actor=? AND p.target='judgment' AND p.target_id=?
          AND e.channel='feedback' AND e.delete_reason='feedback_withdrawn'
          AND e.deleted_at=p.removed_at
        LIMIT 1`).get(actor, feedbackId, actor, feedbackId);
      if (confirmed) return { ok: true, retired: 0, replayed: true };
    }
    return { ok: true, retired: sources.length };
  });
}

// 真删（墓碑）：text 置 NULL + 留删除记录；级联投影
export function deleteEvent({ actor, eventId, reason = 'user_explicit' } = {}) {
  if (!actor || !eventId) return { ok: false, error: 'actor/eventId required' };
  try {
    const db = ensureSqlite();
    const now = nowIso();
    db.prepare("UPDATE tomorrow_events SET text = NULL, deleted_at = ?, delete_reason = ? WHERE event_id = ? AND actor = ? AND deleted_at IS NULL")
      .run(now, reason, eventId, actor);
    // The owner can retry cleanup after the event tombstone has already been committed.
    db.prepare(`
      UPDATE tomorrow_projections SET removed_at = ?
      WHERE event_id = ? AND removed_at IS NULL
        AND EXISTS (SELECT 1 FROM tomorrow_events WHERE event_id = ? AND actor = ?)
    `).run(now, eventId, eventId, actor);
    return { ok: true, removed: eventId };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}


export function eventsForTarget(actor, target, targetId) {
  return ensureSqlite().prepare('SELECT p.event_id FROM tomorrow_projections p JOIN tomorrow_events e ON e.event_id=p.event_id WHERE e.actor=? AND p.target=? AND p.target_id=? AND p.removed_at IS NULL').all(actor, target, String(targetId));
}
