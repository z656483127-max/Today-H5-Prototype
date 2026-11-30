// 全局状态落库（期三）：G4-G8 按天分键写 tomorrow_day_state
// 依据：施工任务书 §四。现算字段（G1 情境/G2 负载/G3 安静/G9 重要事件）不落库（GET 零写入红线）。
// bodyState/mood 按定稿：仅亲口说（识别「没睡好/累/头疼/不舒服」自述），不是推测情绪（推测= L4 红线）。
import path from 'node:path';
import { localDayKey } from './identity.js';

const DATA_DIR = process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');

function getDb() {
  if (globalThis.__todaySqlite) return globalThis.__todaySqlite;
  const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync;
  const db = new DatabaseSync(path.join(DATA_DIR, 'app.sqlite'));
  db.exec('PRAGMA busy_timeout = 3000');
  globalThis.__todaySqlite = db;
  return db;
}

// 写一个字段（UPSERT，按天分键）
export function bumpDayState({ actor, field, value, now = Date.now() } = {}) {
  if (!actor || !field) return { ok: false, error: 'actor/field required' };
  const db = getDb();
  const dayKey = localDayKey(now);
  try {
    db.prepare(
      'INSERT INTO tomorrow_day_state (actor, day_key, field, value_json, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(actor, day_key, field) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at'
    ).run(actor, dayKey, field, JSON.stringify(value), new Date(now).toISOString());
    return { ok: true, dayKey, field };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// 读字段（今天或指定日）
export function readDayState({ actor, dayKey = localDayKey(Date.now()), fields = [] } = {}) {
  if (!actor) return { ok: false, error: 'actor required' };
  const db = getDb();
  try {
    const rows = fields.length
      ? db.prepare('SELECT field, value_json FROM tomorrow_day_state WHERE actor=? AND day_key=? AND field IN (' + fields.map(() => '?').join(',') + ')').all(actor, dayKey, ...fields)
      : db.prepare('SELECT field, value_json FROM tomorrow_day_state WHERE actor=? AND day_key=?').all(actor, dayKey);
    const out = {};
    for (const r of rows) {
      try { out[r.field] = JSON.parse(r.value_json); } catch (_) { out[r.field] = null; }
    }
    return { ok: true, dayKey, values: out };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// 身体状态自述提取（仅亲口说）：累/没睡好/头疼/不舒服/生病
const BODY_SELF = /(没睡好|睡眠不足|失眠|头疼|头痛|不舒服|生病|感冒|发烧|累死|好累|太累|疲惫|浑身没劲)/;
// 情绪自述提取（仅亲口说）：焦虑/烦/开心/难过/生气/低落/兴奋
const MOOD_SELF = /(焦虑|烦躁|心烦|难过|伤心|生气|恼火|低落|沮丧|开心|高兴|兴奋|心情好|心情不好)/;

export function bodyStateOf(text) {
  const m = String(text || '').match(BODY_SELF);
  return m ? m[1] : null;
}
export function moodOf(text) {
  const m = String(text || '').match(MOOD_SELF);
  return m ? m[1] : null;
}
