// P5 隔离核查：1) P5 代码引用主库/主 store=0；2) 跑 test:p5 全清单前后主库不变
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
const root = process.cwd();
const mainDb = path.join(root, 'data', 'app.sqlite');
const p5Dir = path.join(root, 'server', 'p5');
// 覆盖 .js 与 .mjs（之前只扫 .js，漏 schema.mjs 等）
const files = fs.readdirSync(p5Dir).filter((f) => /\.(m?js)$/.test(f) && !f.includes('.test.'));
const refs = files.filter((f) => { const src = fs.readFileSync(path.join(p5Dir, f), 'utf8'); const code = src.split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n'); return /data\/app\.sqlite|server\/store|@\/server/.test(code); });
// 测试清单单一来源：package.json test:p5（去掉 --test 前缀），不再手写
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const testCmd = (pkg.scripts && pkg.scripts['test:p5']) || '';
const testList = testCmd.replace(/^node\s+--test\s+/, '').trim();
const snap = (suf) => { const f = mainDb + suf; return fs.existsSync(f) ? { size: fs.statSync(f).size, mtime: fs.statSync(f).mtimeMs } : null; };
const before = { size: fs.statSync(mainDb).size, mtime: fs.statSync(mainDb).mtimeMs };
const beforeW = snap('-wal'); const beforeS = snap('-shm');
execSync('node --test ' + testList, { cwd: root, stdio: 'pipe' });
const after = { size: fs.statSync(mainDb).size, mtime: fs.statSync(mainDb).mtimeMs };
const afterW = snap('-wal'); const afterS = snap('-shm');
const unchanged = before.size === after.size && before.mtime === after.mtime && JSON.stringify(beforeW) === JSON.stringify(afterW) && JSON.stringify(beforeS) === JSON.stringify(afterS);
console.log(JSON.stringify({ p5Files: files.length, mainDbRefs: refs, testList, before, after, beforeWal: beforeW, afterWal: afterW, unchanged }));
if (refs.length > 0 || !unchanged) process.exit(1);