import { randomUUID } from 'node:crypto';
import { ensureSqlite } from '../store/sqlite.js';

const REASONS = Object.freeze({
  empty_fact: '候选需要非空的事实原文',
  no_evidence: '候选需要带来源和观察时间的证据',
  no_freshness: '候选需要可解析的有效期',
});

const text = value => typeof value === 'string' && value.trim().length > 0;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const sourceKnown = source => text(source) || (source && !Array.isArray(source) && (text(source.id) || text(source.name)));
const unavailable = () => ({ ok: false, code: 'admission.storage_error', message: '候选存储暂时不可用，请重试' });
const invalid = () => ({ ok: false, code: 'admission.invalid_input', message: '账号或来源无效，候选字段须可保存为 JSON' });

function rejection(payload) {
  if (!text(payload?.fact)) return 'empty_fact';
  if (!Array.isArray(payload?.evidences) || !payload.evidences.length ||
      !payload.evidences.every(evidence => evidence && !Array.isArray(evidence) &&
        timestamp(evidence.observedAt) && (text(evidence.url) || text(evidence.text) || sourceKnown(evidence.source)))) {
    return 'no_evidence';
  }
  if (!timestamp(payload?.freshUntil)) return 'no_freshness';
  return null;
}

// Admission records facts supplied by a source. Routing determines whether they are still eligible.
export function admitCandidate(input = {}) {
  const { actor, source, payload } = input || {};
  const reasonCode = rejection(payload);
  if (reasonCode) return { ok: false, code: 'admission.rejected', reasonCode, message: REASONS[reasonCode] };
  if (!text(actor) || !sourceKnown(source)) return invalid();

  let data;
  try {
    data = JSON.parse(JSON.stringify({ source, fact: payload.fact, evidences: payload.evidences, freshUntil: payload.freshUntil }));
    if (rejection(data) || !sourceKnown(data.source)) return invalid();
  } catch {
    return invalid();
  }

  const candidate = { id: 'candidate-' + randomUUID(), ...data, freshUntil: new Date(data.freshUntil).toISOString(), reasonCode: null };
  try {
    ensureSqlite().prepare(`INSERT INTO tomorrow_admission_candidates
      (id, actor, source_json, fact, evidences_json, fresh_until) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(candidate.id, actor, JSON.stringify(candidate.source), candidate.fact, JSON.stringify(candidate.evidences), candidate.freshUntil);
    return { ok: true, candidate };
  } catch {
    return unavailable();
  }
}

export function listCandidates(input = {}) {
  const actor = input?.actor;
  if (!text(actor)) return invalid();
  try {
    const rows = ensureSqlite().prepare(`SELECT id, source_json, fact, evidences_json, fresh_until
      FROM tomorrow_admission_candidates WHERE actor = ? ORDER BY rowid`).all(actor);
    const items = rows.map(row => ({
      id: row.id, source: JSON.parse(row.source_json), fact: row.fact,
      evidences: JSON.parse(row.evidences_json), freshUntil: row.fresh_until, reasonCode: null,
    }));
    if (items.some(item => !text(item.id) || !sourceKnown(item.source) || rejection(item))) return unavailable();
    return { ok: true, items };
  } catch {
    return unavailable();
  }
}
