// 事件读取（照见用）：actor 的事件流（未删墓碑的）
import path from 'node:path';

const DATA_DIR = process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');

function getDb() {
  if (globalThis.__todaySqlite) return globalThis.__todaySqlite;
  const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync;
  const db = new DatabaseSync(path.join(DATA_DIR, 'app.sqlite'));
  db.exec('PRAGMA busy_timeout = 3000');
  globalThis.__todaySqlite = db;
  return db;
}

export function listEventsFor(actor, { limit = 500 } = {}) {
  const db = getDb();
  try {
    return db.prepare(
      'SELECT event_id, identity_key, channel, text, tags_json, depth, supersedes, occurred_at, recorded_at, deleted_at FROM tomorrow_events WHERE actor=? AND deleted_at IS NULL ORDER BY recorded_at DESC LIMIT ?'
    ).all(actor, limit).map((r) => {
      let tags = {};
      try { tags = JSON.parse(r.tags_json || '{}'); } catch (_) {}
      // 供 finder 用：topicKey 从 identity_key 或 tags.T1
      const topicKey = (tags.T1 && tags.T1.value) || String((r.identity_key || '').split('|')[0] || '');
      return { ...r, topicKey, tags };
    });
  } catch (_) {
    return [];
  }
}
