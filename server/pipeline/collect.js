import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// M1-5 EVIDENCE: A -- fixtures -> events（幂等：id=sha256(source|key)，INSERT OR IGNORE）
// M1-4 EVIDENCE: A -- widgets.source 回填：实测批次 id 集合 -> history，其余 -> generated
const FIX = path.join(process.cwd(), 'server', 'fixtures');
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')); } catch { return null; } };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function backfillSources(db) {
  const fix = read('batches.json');
  const ids = new Set((fix && fix.batches || []).map((b) => b.id));
  const rows = db.prepare('SELECT id, batch_id, source FROM widgets').all();
  // 幂等条件写（warm ensure 零写）：只修正 source 与期望不一致的行；已匹配的行绝不 UPDATE（含同值写也不做）。
  // 期望值口径不变：fixture batches id 集合内 -> 'history'，否则 -> 'generated'（NULL/旧错误值同样会被修正）。
  let upd = null;
  for (const w of rows) {
    const expected = ids.has(w.batch_id) ? 'history' : 'generated';
    if (w.source === expected) continue;
    if (!upd) upd = db.prepare('UPDATE widgets SET source = ? WHERE id = ?');
    upd.run(expected, w.id);
  }
}

export function ingestEvents(db) {
  // 先按原口径构造全部预期事件行（id/payload/ts/hash 完全不变），只读检查是否全部已存在。
  const rows = [];
  const tasks = read('tasks.json') && read('tasks.json').data || [];
  for (const t of tasks) {
    const payload = JSON.stringify({ name: t.name, status: t.status, taskType: t.taskType });
    rows.push([sha('task|' + t.id), 'task', '2026-11-26T00:00:00.000Z', '[]', payload, sha(payload)]);
  }
  const diaries = read('diaries.json') && read('diaries.json').data || [];
  for (const d of diaries) {
    const payload = JSON.stringify({ title: d.title, date: d.date });
    rows.push([sha('diary|' + d.date), 'diary', d.date, '[]', payload, sha(payload)]);
  }
  const mems = read('memories-overview.json') && read('memories-overview.json').data && read('memories-overview.json').data.items || [];
  for (const m of mems) {
    const payload = JSON.stringify({ kind: m.type, state: m.state, len: (m.fullContent || '').length });
    rows.push([sha('memory|' + m.type), 'memory', '2026-11-26T00:00:00.000Z', '[]', payload, sha(payload)]);
  }
  // 幂等快路径（warm ensure 零写）：预期 id 全部已存在 → 直接 return（不 BEGIN、不写）。
  const exists = db.prepare('SELECT 1 AS found FROM events WHERE id = ?');
  let missing = false;
  for (const row of rows) {
    if (!exists.get(row[0])) { missing = true; break; }
  }
  if (!missing) return;
  // 有缺失：保持原有事务 INSERT OR IGNORE 全部预期行（已存在行被忽略），失败 ROLLBACK 语义不变。
  const ins = db.prepare('INSERT OR IGNORE INTO events(id,source,ts,entities_json,payload_json,content_hash) VALUES (?,?,?,?,?,?)');
  db.exec('BEGIN');
  try {
    for (const row of rows) ins.run(row[0], row[1], row[2], row[3], row[4], row[5]);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
