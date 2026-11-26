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
  const rows = db.prepare('SELECT id, batch_id FROM widgets').all();
  const upd = db.prepare('UPDATE widgets SET source = ? WHERE id = ?');
  for (const w of rows) upd.run(ids.has(w.batch_id) ? 'history' : 'generated', w.id);
}

export function ingestEvents(db) {
  const ins = db.prepare('INSERT OR IGNORE INTO events(id,source,ts,entities_json,payload_json,content_hash) VALUES (?,?,?,?,?,?)');
  db.exec('BEGIN');
  try {
    const tasks = read('tasks.json') && read('tasks.json').data || [];
    for (const t of tasks) {
      const payload = JSON.stringify({ name: t.name, status: t.status, taskType: t.taskType });
      ins.run(sha('task|' + t.id), 'task', '2026-11-26T00:00:00.000Z', '[]', payload, sha(payload));
    }
    const diaries = read('diaries.json') && read('diaries.json').data || [];
    for (const d of diaries) {
      const payload = JSON.stringify({ title: d.title, date: d.date });
      ins.run(sha('diary|' + d.date), 'diary', d.date, '[]', payload, sha(payload));
    }
    const mems = read('memories-overview.json') && read('memories-overview.json').data && read('memories-overview.json').data.items || [];
    for (const m of mems) {
      const payload = JSON.stringify({ kind: m.type, state: m.state, len: (m.fullContent || '').length });
      ins.run(sha('memory|' + m.type), 'memory', '2026-11-26T00:00:00.000Z', '[]', payload, sha(payload));
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}