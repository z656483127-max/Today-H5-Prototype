// 用法: node scripts/migrate-json-to-sqlite.mjs
// 说明: 幂等。SQLite 已有数据时跳过；JSON 不存在时报错退出。
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
// 与业务同口径：STORE_DATA_DIR 优先（否则会迁移/建到错误的 dev 库）。
const dataDir = process.env.STORE_DATA_DIR || path.join(root, 'data');
const jsonPath = path.join(dataDir, 'app.db.json');
const sqlitePath = path.join(dataDir, 'app.sqlite');
const migrations = path.join(root, 'server', 'data', 'migrations');

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
const db = new DatabaseSync(sqlitePath);
db.exec('PRAGMA journal_mode = WAL');

// 迁移
db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
for (const f of fs.readdirSync(migrations).filter((x) => x.endsWith('.sql')).sort()) {
  if (applied.has(f)) continue;
  db.exec('BEGIN');
  try {
    db.exec(fs.readFileSync(path.join(migrations, f), 'utf8'));
    db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?,?)').run(f, new Date().toISOString());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

const count = db.prepare('SELECT COUNT(*) AS c FROM batches').get().c;
if (count > 0) { console.log('SQLite 已有数据（batches=' + count + '），跳过导入（幂等）'); process.exit(0); }
if (!fs.existsSync(jsonPath)) { console.error('未找到 JSON 数据: ' + jsonPath); process.exit(1); }

const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
db.exec('BEGIN');
try {
  const insB = db.prepare('INSERT OR REPLACE INTO batches(id,kind,pushed_at,is_read,is_debug,debug_run_id,show_in_feed,title) VALUES (?,?,?,?,?,?,?,?)');
  const insW = db.prepare('INSERT OR REPLACE INTO widgets(id,batch_id,ord,manifest_json,bundle_hash,bundle_bytes) VALUES (?,?,?,?,?,?)');
  for (const b of data.batches) insB.run(b.id, b.kind, b.pushed_at, b.is_read, b.is_debug, b.debug_run_id, b.show_in_feed, b.title);
  for (const w of data.widgets) insW.run(w.id, w.batch_id, w.ord, w.manifest_json, w.bundle_hash, w.bundle_bytes);
  const insBr = db.prepare('INSERT OR REPLACE INTO briefs(id,kind,template_id,version,enabled,disabled_reason,disabled_at,schedule_json,capabilities_json,name,header_image_json,content_preference_edit_entry_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  for (const b of data.briefs) insBr.run(b.id, b.kind, b.template_id, b.version, b.enabled, b.disabled_reason, b.disabled_at, b.schedule_json, b.capabilities_json, b.name, b.header_image_json, b.content_preference_edit_entry_json);
  const insP = db.prepare('INSERT OR REPLACE INTO brief_preferences(brief_id,text,version_hash,is_default,description) VALUES (?,?,?,?,?)');
  for (const p of data.brief_preferences) insP.run(p.brief_id, p.text, p.version_hash, p.is_default, p.description);
  const insF = db.prepare('INSERT OR REPLACE INTO feature_flags(key,value,value_type,source,default_value) VALUES (?,?,?,?,?)');
  for (const f of data.feature_flags) insF.run(f.key, f.value, f.value_type, f.source, f.default_value);
  db.exec('COMMIT');
} catch (e) { db.exec('ROLLBACK'); throw e; }
console.log('迁移完成: batches=' + data.batches.length + ' widgets=' + data.widgets.length);
