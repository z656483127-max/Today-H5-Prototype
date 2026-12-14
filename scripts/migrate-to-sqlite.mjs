// 迁移脚本：data/app.db.json → data/app.sqlite（schema.sql）
// 用法：node scripts/migrate-to-sqlite.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
// 与业务同口径：STORE_DATA_DIR 优先（否则会迁移/建到错误的 dev 库）。
const dataDir = process.env.STORE_DATA_DIR || path.join(root, 'data');
const jsonPath = path.join(dataDir, 'app.db.json');
const sqlitePath = path.join(dataDir, 'app.sqlite');
const schema = fs.readFileSync(path.join(root, 'server', 'data', 'schema.sql'), 'utf8');

let sqlite;
try { sqlite = await import('node:sqlite'); } catch { sqlite = null; }
if (!sqlite) {
  console.log('当前 Node 未暴露 node:sqlite；请用 node --experimental-sqlite scripts/migrate-to-sqlite.mjs');
  process.exit(0);
}
const db = new sqlite.DatabaseSync(sqlitePath);
db.exec(schema);
const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const insBatch = db.prepare('INSERT OR REPLACE INTO batches(id,kind,pushed_at,is_read,is_debug,debug_run_id,show_in_feed,title) VALUES (?,?,?,?,?,?,?,?)');
for (const b of data.batches) insBatch.run(b.id, b.kind, b.pushed_at, b.is_read, b.is_debug, b.debug_run_id, b.show_in_feed, b.title);
const insW = db.prepare('INSERT OR REPLACE INTO widgets(id,batch_id,ord,manifest_json,bundle_hash,bundle_bytes) VALUES (?,?,?,?,?,?)');
for (const w of data.widgets) insW.run(w.id, w.batch_id, w.ord, w.manifest_json, w.bundle_hash, w.bundle_bytes);
const insB = db.prepare('INSERT OR REPLACE INTO briefs(id,kind,template_id,version,enabled,disabled_reason,schedule_json,capabilities_json,name) VALUES (?,?,?,?,?,?,?,?,?)');
for (const b of data.briefs) insB.run(b.id, b.kind, b.template_id, b.version, b.enabled, b.disabled_reason, b.schedule_json, b.capabilities_json, b.name);
const insP = db.prepare('INSERT OR REPLACE INTO brief_preferences(brief_id,text,version_hash,is_default,description) VALUES (?,?,?,?,?)');
for (const p of data.brief_preferences) insP.run(p.brief_id, p.text, p.version_hash, p.is_default, p.description);
const insF = db.prepare('INSERT OR REPLACE INTO feature_flags(key,value,value_type,source,default_value) VALUES (?,?,?,?,?)');
for (const f of data.feature_flags) insF.run(f.key, f.value, f.value_type, f.source, f.default_value);
console.log('已迁移到', sqlitePath, '| batches', data.batches.length, 'widgets', data.widgets.length);
