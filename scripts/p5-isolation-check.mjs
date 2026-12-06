// P5 隔离核查：1) P5 代码引用主库/主 store=0；2) 跑 test:p5 全清单前后主库不变
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const root = process.cwd();
const mainDb = path.join(root, 'data', 'app.sqlite');
const p5Dir = path.join(root, 'server', 'p5');
// 覆盖 .js 与 .mjs（之前只扫 .js，漏 schema.mjs 等）
const files = fs.readdirSync(p5Dir).filter((f) => /\.(m?js)$/.test(f) && !f.includes('.test.'));
const refs = files.filter((f) => { const src = fs.readFileSync(path.join(p5Dir, f), 'utf8'); const code = src.split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n'); return /data\/app\.sqlite|server\/store|@\/server/.test(code); });
// 测试清单单一来源：package.json p5TestFiles（test:p5 已改为 run-p5.cjs 驱动，清单在 p5TestFiles；此前仍按旧的
// "node --test 文件…"脚本串去前缀，拼出 "node --test node scripts/run-p5.cjs" 必红——cc 2026-12-06 修）
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const testList = (Array.isArray(pkg.p5TestFiles) ? pkg.p5TestFiles : []).join(' ');
if (!testList) { console.error('package.json p5TestFiles 为空'); process.exit(1); }
const snap = (suf) => { const f = mainDb + suf; return fs.existsSync(f) ? { size: fs.statSync(f).size, mtime: fs.statSync(f).mtimeMs } : null; };
const before = { size: fs.statSync(mainDb).size, mtime: fs.statSync(mainDb).mtimeMs };
const beforeW = snap('-wal'); const beforeS = snap('-shm');
// 隔离核查只管"主库没被动过"；用例过没过由 test:p5 自己判（Linux 上有 1 例 Windows-only 跳过会让 run-p5 退 1，不能因此中断核查）
const run = spawnSync(process.execPath, ['scripts/run-p5.cjs'], { cwd: root, stdio: 'pipe', maxBuffer: 256 * 1024 * 1024 });
const p5Status = run.status;
const after = { size: fs.statSync(mainDb).size, mtime: fs.statSync(mainDb).mtimeMs };
const afterW = snap('-wal'); const afterS = snap('-shm');
const unchanged = before.size === after.size && before.mtime === after.mtime && JSON.stringify(beforeW) === JSON.stringify(afterW) && JSON.stringify(beforeS) === JSON.stringify(afterS);
console.log(JSON.stringify({ p5Files: files.length, mainDbRefs: refs, p5Status, testList, before, after, beforeWal: beforeW, afterWal: afterW, unchanged }));
if (refs.length > 0 || !unchanged) process.exit(1);