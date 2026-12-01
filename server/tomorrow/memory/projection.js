import { ensureSqlite } from '../../store/sqlite.js';

// Acquire the writer before reading either the active links or the authority.
// Otherwise a delete can see no links while a late POST is about to add one.
export function withMemoryProjection(write) {
  let db;
  let started = false;
  try {
    db = ensureSqlite();
    db.exec('BEGIN IMMEDIATE');
    started = true;
    const result = write(db);
    db.exec(result.ok ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) {
    if (started) try { db.exec('ROLLBACK'); } catch {}
    return {ok:false, code:'storage_error', message:'记忆投影未完成，请重试：' + error.message};
  }
}

export function projectCurrentMemory(store, actor, written, project) {
  return withMemoryProjection(() => {
    const live = store.get(actor,written.factId);
    if (live.code === 'not_found' || (live.ok && live.fact.version !== written.version)) {
      return {ok:true, skipped:'stale_memory'};
    }
    if (!live.ok) return live;
    return project(live.fact);
  });
}
