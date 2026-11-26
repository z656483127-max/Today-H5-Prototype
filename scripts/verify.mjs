// verify: M1(工程基线) + M2(数据层) 联动校验
// 顺序: 1) db-check 2) smoke(含 parity) 3) 报告链路结论
import { spawnSync } from 'node:child_process';
const node = process.execPath;
function run(name, file) {
  const r = spawnSync(node, [file], { cwd: process.cwd(), encoding: 'utf8' });
  process.stdout.write('--- ' + name + ' ---' + String.fromCharCode(10));
  process.stdout.write((r.stdout || '') + (r.stderr || ''));
  return r.status === 0;
}
const a = run('M2 db-check', 'scripts/db-check.mjs');
const b = run('M1 smoke (含 M2 parity)', 'scripts/smoke.mjs');
const c = run('数据边界 check-boundaries', 'scripts/check-boundaries.mjs');
const ok = a && b && c;
console.log(String.fromCharCode(10) + (ok ? 'CHAIN PASS: M1 冒烟 + M2 数据层联动通过' : 'CHAIN FAIL: 见上方输出'));
process.exit(ok ? 0 : 1);