// P5-2（N9）必更新提议雏形：状态变化 → 版本化更新提议；dedupe_key 幂等
export function proposeUpdate(db, { correlationId, kind, payload, version, dedupeKey }) {
  const id = 'upd-' + (dedupeKey || correlationId);
  const ins = db.prepare(`INSERT OR IGNORE INTO updates (id,correlation_id,kind,payload,version,dedupe_key,created_at) VALUES (?,?,?,?,?,?,?)`);
  ins.run(id, correlationId, kind, JSON.stringify(payload), version, dedupeKey, new Date().toISOString());
  const created = db.prepare('SELECT changes() AS c').get().c > 0;
  return { ok: true, created, duplicate: !created };
}