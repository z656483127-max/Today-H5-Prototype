// 照见候选存储（sqlite，034 表）：保存候选 / 决定（认/不认/毕业）
// 红线：候选不自动写记忆；ack 时由调用方决定是否写记忆候选（走既有 POST /memory，certainty=inferred）。
import path from 'node:path';
import { localDayKey } from '../events/identity.js';

const DATA_DIR = process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');

function getDb() {
  if (globalThis.__todaySqlite) return globalThis.__todaySqlite;
  const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync;
  const db = new DatabaseSync(path.join(DATA_DIR, 'app.sqlite'));
  db.exec('PRAGMA busy_timeout = 3000');
  globalThis.__todaySqlite = db;
  return db;
}

function nowIso() { return new Date().toISOString(); }

// 保存候选（幂等：同 candidateId 不重复）
export function saveCandidates({ actor, candidates = [] } = {}) {
  if (!actor || !Array.isArray(candidates) || !candidates.length) return { ok: true, saved: 0 };
  const db = getDb();
  let saved = 0;
  try {
    for (const c of candidates) {
      if (!c || !c.candidateId || !c.text) continue;
      db.prepare('INSERT OR IGNORE INTO insight_candidates (candidate_id, actor, kind, category, text, basis_json, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(c.candidateId, actor, c.kind, c.category, c.text, JSON.stringify(c.basis || []), 'pending', nowIso());
      saved++;
    }
    return { ok: true, saved };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// 决定：ack / deny / graduate
export function decideCandidate({ actor, candidateId, decision } = {}) {
  if (!actor || !candidateId || !['ack', 'deny', 'graduate'].includes(decision)) return { ok: false, error: 'invalid input' };
  const db = getDb();
  try {
    const r = db.prepare('UPDATE insight_candidates SET status=?, decided_at=? WHERE candidate_id=? AND actor=?').run(decision, nowIso(), candidateId, actor);
    if (!Number(r.changes)) return { ok: false, error: 'not found' };
    return { ok: true, candidateId, status: decision };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// 读 pending 候选
export function listPending({ actor, limit = 10 } = {}) {
  if (!actor) return [];
  const db = getDb();
  try {
    return db.prepare('SELECT candidate_id AS candidateId, kind, category, text, basis_json AS basisJson, status, created_at AS createdAt FROM insight_candidates WHERE actor=? AND status=? ORDER BY created_at DESC LIMIT ?').all(actor, 'pending', limit)
      .map((r) => ({ ...r, basis: JSON.parse(r.basisJson || '[]') }));
  } catch (_) {
    return [];
  }
}
