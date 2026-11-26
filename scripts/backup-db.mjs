// 用法: node scripts/backup-db.mjs [keep=7]
// 一致性：先 WAL checkpoint(TRUNCATE)，再复制主库；保留最近 N 份
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const dbPath = path.join(root, 'data', 'app.sqlite');
const dir = path.join(root, 'backups');
const keep = Number(process.argv[2] || 7);
if (!fs.existsSync(dbPath)) { console.error('缺少 ' + dbPath); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const count = db.prepare('SELECT COUNT(*) AS c FROM batches').get().c;
db.close();

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const target = path.join(dir, 'app-' + stamp + '.sqlite');
fs.copyFileSync(dbPath, target);
const sizeKb = Math.round(fs.statSync(target).size / 1024);
console.log('备份完成 ' + path.basename(target) + ' (' + sizeKb + 'KB, batches=' + count + ')');

const files = fs.readdirSync(dir).filter((f) => /^app-.*\.sqlite$/.test(f)).sort();
const extra = files.length - keep;
for (let i = 0; i < extra; i++) { fs.unlinkSync(path.join(dir, files[i])); console.log('清理旧备份 ' + files[i]); }
