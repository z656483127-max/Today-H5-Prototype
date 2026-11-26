// 用法: node scripts/restore-db.mjs <backup-file>
// 恢复前自动给当前库做一份 pre-restore 备份；恢复后清理 -wal/-shm
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const src = process.argv[2];
if (!src || !fs.existsSync(src)) { console.error('用法: node scripts/restore-db.mjs <备份文件>'); process.exit(1); }
const dbPath = path.join(root, 'data', 'app.sqlite');
const dir = path.join(root, 'backups');
fs.mkdirSync(dir, { recursive: true });
if (fs.existsSync(dbPath)) {
  const pre = path.join(dir, 'pre-restore-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.sqlite');
  fs.copyFileSync(dbPath, pre);
  console.log('已备份当前库 -> ' + path.basename(pre));
}
fs.copyFileSync(src, dbPath);
for (const suf of ['-wal', '-shm']) { const f = dbPath + suf; if (fs.existsSync(f)) fs.unlinkSync(f); }
console.log('已恢复 ' + path.basename(src) + ' -> data/app.sqlite');
