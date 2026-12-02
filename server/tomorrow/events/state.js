// 全局状态落库（期三）：G4-G8 按天分键写 tomorrow_day_state
// 依据：施工任务书 §四。现算字段（G1 情境/G2 负载/G3 安静/G9 重要事件）不落库（GET 零写入红线）。
// bodyState/mood 按定稿：仅亲口说（识别「没睡好/累/头疼/不舒服」自述），不是推测情绪（推测= L4 红线）。
import path from 'node:path';
import { localDayKey } from './identity.js';
import { createMemoryStore } from '../memory.js';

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
export function readDayState({ actor, dayKey = localDayKey(Date.now()), fields = [], range } = {}) {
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
    const healthFields = ['bodyState', 'mood'].filter(f => !fields.length || fields.includes(f));
    if (healthFields.length) readCurrentSelfReports(db, actor, dayKey, out, healthFields, range);
    return { ok: true, dayKey, values: out };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// No row means zero deliveries. A malformed or unreadable quota must stop dispatch.
export function readDeliveredCount(actor, now) {
  const daily = readDayState({ actor, dayKey: localDayKey(now), fields: ['deliveredToday'] });
  if (!daily.ok) return null;
  if (!Object.hasOwn(daily.values, 'deliveredToday')) return 0;
  const count = daily.values.deliveredToday?.count;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

// Stored snapshots from older versions did not track corrections or even the speaker.
// Keep explicit day-state inputs and derive event-backed values from current owner sources.
function readCurrentSelfReports(db, actor, dayKey, values, fields, range) {
  const start = range ? new Date(range.startMs) : new Date(dayKey + 'T00:00:00');
  const end = range ? new Date(range.endMs) : new Date(start);
  if (!range) end.setDate(end.getDate() + 1);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return;
  const linked = db.prepare('SELECT 1 FROM tomorrow_events WHERE actor=? AND recorded_at=? LIMIT 1');
  if (range) {
    // These stored buckets are server-local. A user day can overlap two such buckets.
    for (const field of fields) delete values[field];
    const snapshots = db.prepare("SELECT field,value_json,updated_at FROM tomorrow_day_state WHERE actor=? AND day_key BETWEEN ? AND ? AND field IN ('bodyState','mood')")
      .all(actor, localDayKey(+start), localDayKey(+end-1));
    for (const row of snapshots) {
      if (!fields.includes(row.field)) continue;
      let entry;
      try { entry = JSON.parse(row.value_json); } catch { continue; }
      const at = entry?.at || row.updated_at;
      const ms = Date.parse(at);
      if (!Number.isFinite(ms) || ms < +start || ms >= +end || linked.get(actor,at)) continue;
      if (!values[row.field] || ms >= Date.parse(values[row.field].at)) {
        values[row.field] = { value: entry?.value ?? entry, at: new Date(ms).toISOString() };
      }
    }
  } else {
    for (const field of fields) if (values[field]?.at && linked.get(actor,values[field].at)) delete values[field];
  }
  const candidates = db.prepare(`SELECT text, recorded_at AS at FROM tomorrow_events
    WHERE actor=? AND channel IN ('chat','voice') AND deleted_at IS NULL
      AND recorded_at>=? AND recorded_at<? ORDER BY recorded_at`)
    .all(actor, start.toISOString(), end.toISOString());
  for (const f of createMemoryStore().selfReports(actor, start.getTime(), end.getTime())) {
    candidates.push({text:f.text, at:f.evidenceAt});
  }
  for (const {text, at} of candidates) {
    for (const field of fields) {
      const value = field === 'bodyState' ? bodyStateOf(text) : moodOf(text);
      if (value && (!values[field]?.at || at >= values[field].at)) values[field] = {value, at};
    }
  }
}

// 身体状态自述提取（仅亲口说）：累/没睡好/头疼/不舒服/生病
const BODY_SELF = /(没睡好|睡眠不足|失眠|头疼|头痛|不舒服|生病|感冒|发烧|累死|好累|太累|疲惫|浑身没劲)/;
// 情绪自述提取（仅亲口说）：焦虑/烦/开心/难过/生气/低落/兴奋
const MOOD_SELF = /(焦虑|烦躁|心烦|难过|伤心|生气|恼火|低落|沮丧|开心|高兴|兴奋|心情好|心情不好)/;

// Use the same first-person assertion grammar for incoming events and legacy history.
// It accepts short self reports and excludes quoted speech, questions and negation.
const SELF_PREFIX = /^(?:我自己|我本人|本人|我|今天|昨天|昨晚|今早|今晚|现在|刚才|刚刚|最近|这(?:几|两)天|这会儿|这阵子|一直|还是|又|还|正|有点儿?|有些|有一点|感觉|感到|觉得|特别|比较|非常|很|太|真|好|心情|身体|突然|也|都|挺)*$/u;
const SELF_SUFFIX = /^(?:了|啊|呀|得厉害|得很|死了|得不行|好几天|一整天|得睡不着|极了|一会儿|一天|很久)*$/u;
function selfReportedValue(text, pattern) {
  // Splitting on commas would turn an attribution ("他说，头疼") into a self-report.
  const sentences = String(text || '').match(/[^。！？!?.\n]+[。！？!?.]?/gu) || [];
  for (const sentence of sentences) {
    if (/[？?吗么「」“”"'：:]/u.test(sentence)) continue;
    const plain = sentence.replace(/[。！!.]$/u, '').trim();
    const hit = pattern.exec(plain);
    if (hit && SELF_PREFIX.test(plain.slice(0,hit.index)) && SELF_SUFFIX.test(plain.slice(hit.index + hit[0].length))) return hit[0];
  }
  return null;
}

export function bodyStateOf(text) {
  return selfReportedValue(text,BODY_SELF);
}
export function moodOf(text) {
  return selfReportedValue(text,MOOD_SELF);
}
