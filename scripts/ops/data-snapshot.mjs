// 回滚演练用的数据快照（2026-12-20，卡 07 回滚核对）：**只读**、**不依赖被测版本的代码和会话**。
// 直接读数据目录里的 SQLite（只读打开）和 JSON 文件，按 owner 统计每张表 / 每个文件里属于他的行数，并给出 id 集合的哈希。
// 用法：回滚前跑一次、回滚到旧版后再跑一次、切回新版后再跑一次，三次结果逐项相同 = 数据没丢没变。
//   node scripts/ops/data-snapshot.mjs --data-dir <STORE_DATA_DIR> --owner <ownerId> [--extra-dir <dir>] [--out snap.json]
// 输出只有表名 / 文件名、行数、id 哈希，**不输出任何正文**（不含用户原话、记忆内容、提醒标题、会话、密钥）。
// 打开方式：SQLite 用 readOnly（不跑迁移、不写 WAL 检查点）；JSON 只读。服务可以在运行中，读到的是当时已提交的数据。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
const owner = String(args.owner || '').trim();
const dirs = [args['data-dir'], args['extra-dir']].filter(Boolean).map((d) => path.resolve(d));
if (!owner || !dirs.length) { console.error('usage: --data-dir <dir> --owner <ownerId> [--extra-dir <dir>] [--out file]'); process.exit(2); }

const OWNER_COLS = ['owner_id', 'actor', 'owner', 'ownerId', 'actor_id', 'user_id'];
const ID_COLS = ['id', 'fact_id', 'factId', 'event_id', 'task_id', 'message_id', 'rowid'];
const hashIds = (ids) => createHash('sha256').update(ids.map(String).sort().join('\n')).digest('hex').slice(0, 16);
const quote = (s) => '"' + String(s).replace(/"/g, '""') + '"';

function* files(dir, depth = 0) {
  if (!fs.existsSync(dir) || depth > 3) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p, depth + 1);
    else yield p;
  }
}

function sqliteSnapshot(file) {
  const out = {};
  let db;
  try { db = new DatabaseSync(file, { readOnly: true }); } catch (e) { return { error: 'open_failed' }; }
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
    for (const t of tables) {
      try {
        const info = db.prepare('PRAGMA table_info(' + quote(t) + ')').all();
        const cols = info.map((c) => c.name);
        const oc = OWNER_COLS.find((c) => cols.includes(c));
        if (!oc) continue;
        // id 列：常见命名 → 主键第一列 → 整行（WITHOUT ROWID 表没有 rowid）
        const pk = info.filter((c) => c.pk > 0).sort((x, y) => x.pk - y.pk).map((c) => c.name);
        const idc = ID_COLS.find((c) => c !== 'rowid' && cols.includes(c)) || pk[0] || null;
        const sel = idc ? quote(idc) : cols.map(quote).join(" || '|' || ");
        const rows = db.prepare('SELECT ' + sel + ' AS id FROM ' + quote(t) + ' WHERE ' + quote(oc) + ' = ?').all(owner);
        if (rows.length) out[t] = { rows: rows.length, ids: hashIds(rows.map((r) => r.id)) };
      } catch (e) { out[t] = { error: String(e && e.message || e).slice(0, 80) }; }
    }
  } catch (e) { out.__error = String(e && e.message || e).slice(0, 120); }
  finally { try { db.close(); } catch { /* ignore */ } }
  return out;
}

function jsonSnapshot(file) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  const out = {};
  const walk = (node, key, depth) => {
    if (depth > 3 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      const mine = node.filter((x) => x && typeof x === 'object' && OWNER_COLS.some((c) => x[c] === owner));
      if (mine.length) out[key || '(root)'] = { rows: mine.length, ids: hashIds(mine.map((x, i) => x.id ?? x.factId ?? x.eventId ?? x.taskId ?? i)) };
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === owner && v && typeof v === 'object') { out[(key ? key + '.' : '') + '<owner>'] = { rows: Array.isArray(v) ? v.length : Object.keys(v).length, ids: hashIds(Array.isArray(v) ? v.map((x, i) => x?.id ?? i) : Object.keys(v)) }; continue; }
      walk(v, key ? key + '.' + k : k, depth + 1);
    }
  };
  walk(data, '', 0);
  return Object.keys(out).length ? out : null;
}

const snapshot = { owner: createHash('sha256').update(owner).digest('hex').slice(0, 12), at: new Date().toISOString(), sources: {} };
for (const dir of dirs) {
  for (const f of files(dir)) {
    const rel = path.relative(dir, f);
    if (/\.(sqlite|db)$/i.test(f)) { const s = sqliteSnapshot(f); if (s && Object.keys(s).length) snapshot.sources[rel] = s; }
    else if (/\.json$/i.test(f) && fs.statSync(f).size < 50 * 1024 * 1024) { const s = jsonSnapshot(f); if (s) snapshot.sources[rel] = s; }
  }
}
const text = JSON.stringify(snapshot, null, 2);
if (args.out) fs.writeFileSync(args.out, text + '\n');
console.log(text);
