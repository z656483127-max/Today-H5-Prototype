// 照见候选存储（sqlite，034 表）：保存候选 / 决定（认/不认/毕业）
import { discoveryDb, currentFeedbackIds, CURRENT_EVENT_SQL } from './eventReader.js';

// basis_json 是生成推断时的 eventId 数组，gap 可以为空。
// 任一出处失效时，冻结的文本、次数和结论必须交回 finder 用有效事件重新推导。
const CURRENT_BASIS_SQL = `NOT EXISTS (
  SELECT 1 FROM json_each(c.basis_json) AS basis
  WHERE NOT EXISTS (
    SELECT 1 FROM tomorrow_events e
    WHERE e.event_id=basis.value AND e.actor=c.actor AND ${CURRENT_EVENT_SQL}
  )
)`;

function nowIso() { return new Date().toISOString(); }

export function saveCandidates({ actor, candidates = [], feedbackIds = currentFeedbackIds(actor) } = {}) {
  if (!actor || !Array.isArray(candidates) || !candidates.length) return { ok: true, saved: 0 };
  const db = discoveryDb();
  let saved = 0;
  try {
    const upsert = db.prepare(`
      INSERT INTO insight_candidates AS c (candidate_id, actor, kind, category, text, basis_json, status, created_at)
      VALUES (?,?,?,?,?,?,'pending',?)
      ON CONFLICT(candidate_id) DO UPDATE SET basis_json=excluded.basis_json
      WHERE c.actor=excluded.actor AND c.status='pending'
        AND (c.basis_json <> excluded.basis_json OR NOT (${CURRENT_BASIS_SQL}))`);
    for (const c of candidates) {
      if (!c || !c.candidateId || !c.text) continue;
      const result = upsert.run({ feedbackIds }, c.candidateId, actor, c.kind, c.category, c.text, JSON.stringify(c.basis || []), nowIso());
      saved += Number(result.changes);
    }
    return { ok: true, saved };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// 复用列表之外的决定入口（包括毕业闭环）也必须用当前证据复核，不接受上一次 GET 的快照。
export function decideCandidate({ actor, candidateId, decision } = {}) {
  if (!actor || !candidateId || !['ack', 'deny', 'graduate'].includes(decision)) return { ok: false, error: 'invalid input' };
  try {
    const db = discoveryDb();
    const r = db.prepare(`UPDATE insight_candidates AS c SET status=?, decided_at=?
      WHERE c.candidate_id=? AND c.actor=? AND (c.status <> 'deny' OR ?='deny') AND ${CURRENT_BASIS_SQL}`)
      .run({ feedbackIds: currentFeedbackIds(actor) }, decision, nowIso(), candidateId, actor, decision);
    if (!Number(r.changes)) return { ok: false, code: 'demo.not_found', error: 'not found' };
    return { ok: true, candidateId, status: decision };
  } catch (e) {
    return { ok: false, code: 'store.unavailable', error: String((e && e.message) || e) };
  }
}

export function hasStalePending({ actor, feedbackIds = currentFeedbackIds(actor) } = {}) {
  return !!discoveryDb().prepare(`SELECT 1 FROM insight_candidates c
    WHERE c.actor=? AND c.status='pending' AND NOT (${CURRENT_BASIS_SQL}) LIMIT 1`).get({ feedbackIds }, actor);
}

export function listPending({ actor, limit = 10, now = Date.now(), feedbackIds = currentFeedbackIds(actor) } = {}) {
  if (!actor) return [];
  const db = discoveryDb();
  try {
    return db.prepare(`SELECT c.candidate_id AS candidateId, c.kind, c.category, c.text, c.basis_json AS basisJson, c.status, c.created_at AS createdAt,
        (json_array_length(c.basis_json)>0 AND NOT EXISTS (
          SELECT 1 FROM json_each(c.basis_json) b JOIN tomorrow_events e ON e.event_id=b.value AND e.actor=c.actor
          WHERE julianday(e.fresh_until) IS NULL OR julianday(e.fresh_until)>julianday($now)
        )) AS expired
      FROM insight_candidates c WHERE c.actor=? AND c.status='pending' AND ${CURRENT_BASIS_SQL}
      ORDER BY expired ASC, c.created_at DESC, c.candidate_id LIMIT ?`).all({ feedbackIds, now: new Date(now).toISOString() }, actor, limit)
      .map(({ expired, ...r }) => ({ ...r, evidenceExpired: Boolean(expired), basis: JSON.parse(r.basisJson || '[]') }));
  } catch (_) {
    return [];
  }
}
