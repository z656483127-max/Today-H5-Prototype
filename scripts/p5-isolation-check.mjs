// P5 隔离核查（R7 内容级证据）：
// 1) P5 代码是否引用主库/主 store（应为 0）
// 2) 跑全部 P5 测试前后，主库 data/app.sqlite 的 size/mtime 是否不变
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
const root = process.cwd();
const mainDb = path.join(root, 'data', 'app.sqlite');
const p5Dir = path.join(root, 'server', 'p5');
const files = fs.readdirSync(p5Dir).filter((f) => f.endsWith('.js'));
const refs = files.filter((f) => { const src = fs.readFileSync(path.join(p5Dir, f), 'utf8'); const code = src.split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n'); return /data\/app\.sqlite|server\/store|@\/server/.test(code); });
const snap = (suf) => { const f = mainDb + suf; return fs.existsSync(f) ? { size: fs.statSync(f).size, mtime: fs.statSync(f).mtimeMs } : null; };
const before = { size: fs.statSync(mainDb).size, mtime: fs.statSync(mainDb).mtimeMs };
const beforeW = snap('-wal'); const beforeS = snap('-shm');
execSync('node --test server/p5/schema.test.mjs server/p5/n8.test.mjs server/p5/n9.test.mjs server/p5/n10.test.mjs server/p5/n10b.test.mjs server/p5/n11.test.mjs', { cwd: root, stdio: 'pipe' });
const after = { size: fs.statSync(mainDb).size, mtime: fs.statSync(mainDb).mtimeMs };
const afterW = snap('-wal'); const afterS = snap('-shm');
const unchanged = before.size === after.size && before.mtime === after.mtime && JSON.stringify(beforeW) === JSON.stringify(afterW) && JSON.stringify(beforeS) === JSON.stringify(afterS);
console.log(JSON.stringify({ p5Files: files.length, mainDbRefs: refs, before, after, beforeWal: beforeW, afterWal: afterW, unchanged }));
if (refs.length > 0 || !unchanged) process.exit(1);