// 事件写入（期一埋点核心）：幂等 INSERT + 投影登记 + 规则5 细化链接
// 依据：定稿《宪法与架构定稿》§3.6/§一①/§七期一。
// 关键约束：
//   - JSON 域先写、事件后写（事件失败只丢溯源，不丢用户数据）
//   - 幂等：eventId 由 identityKey 派生，INSERT OR IGNORE
//   - 规则5：14 天内真超集 → supersedes 旧事件（不新建）
import { ensureSqlite } from '../../store/sqlite.js';
import { eventIdOf, identityKeyOf, refineLink, localDayKey, personKeyOf, hash16 } from './identity.js';
import { bumpDayState, moodOf, bodyStateOf } from './state.js';
import { shouldBumpObservation } from './counts.js';
import { eventObservation } from './observation.js';
import { candidatePipelineEnabled, getPublishedSource, publishCandidate } from '../candidatePipeline.js';
import { tagBehavior } from '../judge/behaviorTag.js';
import { validNewFeedbackId } from '../feedbackId.js';

function nowIso() { return new Date().toISOString(); }

const candidateEvent = input => !input.forceNew && ['chat','voice','calendar','relation','memory'].includes(input.channel);

// Content observations are candidates; control/audit events are not. In particular a plan
// already publishes its task in confirmRun, and a taboo instruction must remain actionable.
function publishEventObservation(db, input, receipt) {
  if (!candidatePipelineEnabled() || !candidateEvent(input)) return receipt;
  let candidateAdmission;
  try {
    const prior = getPublishedSource({actor:input.actor,sourceKind:'event',sourceId:receipt.eventId});
    if (!prior.ok) candidateAdmission = prior;
    else if (prior.publication) candidateAdmission = prior.publication;
    else {
      const stored = db.prepare(`SELECT e.tags_json, s.payload_json FROM tomorrow_events e
        JOIN tomorrow_event_candidate_sources s ON e.event_id=s.event_id AND e.actor=s.actor
        WHERE e.actor=? AND e.event_id=? AND e.deleted_at IS NULL`)
        .get(input.actor,receipt.eventId);
      const tags = stored ? JSON.parse(stored.tags_json) : {};
      const payload = stored ? JSON.parse(stored.payload_json) : {};
      candidateAdmission = publishCandidate({
        actor:input.actor,sourceKind:'event',sourceId:receipt.eventId,
        source:{id:receipt.eventId,name:'本机事件观察',channel:input.channel},
        payload,
        routeHints:{suppressed:tags.T4?.trust === 'denied' || tags.T4?.certainty === 'denied'},
        target:{type:'event',id:receipt.eventId},
      });
    }
  } catch {
    candidateAdmission = {ok:false,code:'candidate_queue.storage_error',status:503,message:'事件已保存，候选派生未完成，请重试'};
  }
  // The raw event remains an audit fact even when its downstream candidate is refused.
  return {...receipt,candidateAdmission};
}

// 核心写入：幂等 + 规则5 + 投影登记
// tags：9 维标签对象 { T1..T9 }，每维 {value, why, source}
// project: [{target, targetId}]
// forceNew：true 时跳过幂等（版本链等每次都要一条的事件）——eventId 带唯一后缀
export function recordEvent(input = {}, { planRunText } = {}) {
  const { actor, channel, occurredAt, recordedAt = nowIso(), text = null, tags: suppliedTags = {}, depth = 'shallow', supersedes = null, project = [], forceNew = false, sourceKey = null, memoryId = null } = input;
  if (!actor || !channel) return { ok: false, error: 'actor/channel required' };
  // Confirmed plans have a compact title but retain their original input as evidence.
  // Preserve that existing source; direct events otherwise classify their own text.
  // Copy before labeling so a frozen caller payload and its T1–T9 fields stay intact.
  const tags = suppliedTags && typeof suppliedTags === 'object' && !Array.isArray(suppliedTags) ? { ...suppliedTags } : {};
  const behaviorText = channel === 'plan'
    ? [input.evidence?.sourceText, planRunText, text].find(value => typeof value === 'string' && value.trim())
    : text;
  const behavior = tagBehavior({ text: behaviorText });
  if (behavior.behavior) tags.behavior = { value: behavior.behavior, label: behavior.label,
    confidence: behavior.confidence, basis: behavior.basis, source: 'rule' };
  else delete tags.behavior;
  let db;
  try { db = ensureSqlite(); }
  catch (e) { return { ok: false, code: 'event_write_failed', error: String(e?.message || e) }; }
  const t1 = (tags.T1 && tags.T1.value) || '';
  const t2 = (tags.T2 && Array.isArray(tags.T2.value)) ? personKeyOf(tags.T2.value) : '';
  const t3 = (tags.T3 && tags.T3.dayKey) || '';
  const t5 = (tags.T5 && tags.T5.value) || '';
  // 规则1 序号：四项全空（纯寒暄）时各自独立——seq 用文本 hash + 时间毫秒（同天同句同毫秒才会撞，可忽略）
  const seq = (!t1 && !t2 && !t3 && !t5) ? hash16(String(text || '') + '|' + String(recordedAt)) : '';
  const identityKey = sourceKey || (memoryId
    ? [t1,t2,t3,t5,'memory:' + memoryId].join('|')
    : identityKeyOf({ topicKey: t1, personKey: t2, dayKey: t3, intentKey: t5, recordedDay: localDayKey(recordedAt), seq }));
  const eventId = forceNew
    ? 'evt-' + hash16('evt|' + String(actor || '') + '|' + identityKey + '|' + String(recordedAt) + '|' + Math.random().toString(36).slice(2, 8))
    : eventIdOf(actor, identityKey);

  // 规则5：14 天内真超集
  let link = { supersedes: null, mode: null };
  try {
    const existing = db.prepare('SELECT event_id, identity_key, recorded_at FROM tomorrow_events WHERE actor = ? ORDER BY recorded_at DESC LIMIT 100').all(actor);
    link = refineLink({ newKey: identityKey, existingEvents: existing, now: Date.now(), topicKey: t1, personKey: t2 });
  } catch (_) { /* 表不存在等容错：事件写入尽力而为，不影响业务 */ }

  const finalSupersedes = supersedes || link.supersedes;
  let writing = false;
  try {
    const observation = eventObservation(input, recordedAt);
    db.exec('SAVEPOINT record_observation');
    writing = true;
    const insertRes = db.prepare(
      'INSERT INTO tomorrow_events (event_id, actor, identity_key, channel, occurred_at, recorded_at, text, tags_json, depth, supersedes, revision, evidence_count, unique_count, fresh_until) VALUES (?,?,?,?,?,?,?,?,?,?,1,0,0,?) ON CONFLICT(event_id) DO NOTHING'
    ).run(eventId, actor, identityKey, channel, String(occurredAt || recordedAt), String(recordedAt), text, JSON.stringify(tags || {}), depth, finalSupersedes, observation.freshUntil);
    if (candidatePipelineEnabled() && candidateEvent(input)) {
      // Freeze the first raw observation in the same SQLite transaction, before a
      // repeated observation can extend the event's aggregation freshness. Even a
      // failed downstream publication must retry from this exact evidence envelope.
      const source = db.prepare('SELECT text, recorded_at, fresh_until FROM tomorrow_events WHERE actor=? AND event_id=? AND deleted_at IS NULL')
        .get(actor,eventId);
      if (source) db.prepare('INSERT OR IGNORE INTO tomorrow_event_candidate_sources(event_id,actor,payload_json) VALUES(?,?,?)')
        .run(eventId,actor,JSON.stringify({fact:source.text,evidences:[{text:source.text,observedAt:source.recorded_at,
          source:{id:eventId,name:'持久化事件原文'}}],freshUntil:source.fresh_until}));
    }
    // M05 三计数：幂等命中已有事件（changes===0）→ 同一源头又被看到一次，observation_count+1
    if (shouldBumpObservation(insertRes.changes)) {
      const updated = db.prepare(`
        UPDATE tomorrow_events SET observation_count = observation_count + 1,
          fresh_until = MAX(COALESCE(fresh_until, ''), ?)
        WHERE event_id = ? AND actor = ? AND deleted_at IS NULL
      `).run(observation.freshUntil, eventId, actor);
      if (!updated.changes) throw new Error('event unavailable');
    }
    if (observation.fingerprints.length) {
      const append = db.prepare('INSERT INTO tomorrow_event_evidence (event_id, fingerprint) VALUES (?, ?)');
      for (const fingerprint of observation.fingerprints) append.run(eventId, fingerprint);
    }
    for (const p of (project || [])) {
      if (p && p.target && p.targetId) {
        db.prepare('INSERT OR IGNORE INTO tomorrow_projections (event_id, target, target_id, created_at) VALUES (?,?,?,?)')
          .run(eventId, p.target, String(p.targetId), nowIso());
      }
    }
    // 期三：事件自动更新全局状态（落库 G4-G6，仅亲口说，不推测）
    // 自查修正：relationRecent 与订阅表口径一致——含人即更新，不限深度（relation.recent 订阅 persons 非空）
    const persons = tags.T2 && Array.isArray(tags.T2.value) ? tags.T2.value : [];
    if (persons.length) {
      try { bumpDayState({ actor, field: 'relationRecent', value: { persons: persons.map((p) => (p && p.name) || p), channel, at: String(recordedAt) } }); } catch(_) {}
    }
    // Reversible product feedback must not create an independent, irreversible day-state inference.
    // Memory health is projected from its current, owner-scoped fact on read.
    // A task, an old version or a third-party quotation cannot assert the owner's state.
    const selfReport = channel === 'chat' || channel === 'voice' ? text : null;
    const mood = moodOf(selfReport);
    if (mood) { try { bumpDayState({ actor, field: 'mood', value: { value: mood, at: String(recordedAt) } }); } catch(_) {} }
    const body = bodyStateOf(selfReport);
    if (body) { try { bumpDayState({ actor, field: 'bodyState', value: { value: body, at: String(recordedAt) } }); } catch(_) {} }
    db.exec('RELEASE record_observation');
    writing = false;
    return publishEventObservation(db,input,{ ok: true, eventId, identityKey, supersedes: finalSupersedes, linkMode: link.mode });
  } catch (e) {
    if (writing) db.exec('ROLLBACK TO record_observation; RELEASE record_observation');
    return { ok: false, code: e instanceof RangeError ? 'invalid_input' : 'event_write_failed', error: String((e && e.message) || e) };
  }
}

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

export function recordFeedbackEvent({ actor, feedbackId, allowReplay = true, ...event }) {
  const digest = event.tags?.T4?.feedbackDigest;
  if (!actor || !validNewFeedbackId(feedbackId) || !digest) return { ok: false, code: 'invalid_input' };
  // The finder reads the first four segments as topic/person/day/intent. Provenance belongs after them.
  const sourceKey = '||||feedback:' + hash16(feedbackId);
  const eventId = eventIdOf(actor, sourceKey);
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
          || (event.recordedAt && source.recorded_at !== event.recordedAt)
          || JSON.parse(source.tags_json).T4?.feedbackDigest !== digest) {
        return { ok: false, code: 'conflict' };
      }
      return { ok: true, eventId, replayed: true };
    }
    if (db.prepare('SELECT 1 FROM tomorrow_events WHERE event_id = ?').get(eventId)) {
      // A previously committed source without its link cannot prove this intent created it.
      return { ok: false, code: 'conflict' };
    }
    const result = recordEvent({
      ...event, actor, channel: 'feedback', sourceKey,
      project: [{ target: 'judgment', targetId: feedbackId }],
    });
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

// 真删级联（施工任务书 §四）：删除某条记忆/任务/关系 →
//   projections 反查 event_id → 墓碑（text 置 NULL + deleted_at）→ 级联删投影 → 删除动作记 system 事件
export function cascadeDelete({ actor, target, targetId, reason = 'user_explicit' } = {}) {
  if (!actor || !target || targetId == null) return { ok: false, error: 'actor/target/targetId required' };
  const removed = [];
  try {
    const db = ensureSqlite();
    const projs = db.prepare('SELECT p.event_id FROM tomorrow_projections p JOIN tomorrow_events e ON e.event_id=p.event_id WHERE e.actor=? AND p.target=? AND p.target_id=? AND p.removed_at IS NULL').all(actor, target, String(targetId));
    for (const p of projs) {
      const r = deleteEvent({ actor, eventId: p.event_id, reason });
      if (r.ok) removed.push(p.event_id);
    }
    // 删除动作本身记一条 system 事件（墓碑外的审计痕迹）
    recordEvent({
      actor, channel: 'system', occurredAt: nowIso(),
      text: '删除：' + target + '/' + String(targetId),
      tags: {}, depth: 'shallow', forceNew: true,
    });
    return { ok: true, removed };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}
