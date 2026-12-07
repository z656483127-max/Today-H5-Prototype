// 中文记忆基准跑分（cc 2026-12-07，S0，对标 Today；口径 pass^k：同一题连跑 k 次全对才算过）。
// 用法：DEEPSEEK_API_KEY=… node evals/memory/run-memory-bench.mjs [cases.json] [--k=3] [--only=single,update] [--limit=N]
// 输出：每题一行；末尾按题型汇总 pass^k 与 pass@1；报告落 data/memory-bench/latest.json。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
const file = process.argv.find((a) => a.endsWith('.json')) || path.join(here, fs.existsSync(path.join(here, 'cases.json')) ? 'cases.json' : 'cases.example.json');
const k = Number(arg('k', '3'));
const only = arg('only', '') ? arg('only').split(',') : null;
const limit = Number(arg('limit', '0'));

export function judge(answer, expect) {
  const a = String(answer || '');
  const inc = (expect.mustInclude || []).length === 0 || expect.mustInclude.some((group) => group.every((w) => a.includes(w)));
  const exc = !(expect.mustNotInclude || []).some((w) => a.includes(w));
  return inc && exc;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  let cases = JSON.parse(fs.readFileSync(file, 'utf8')).cases;
  if (only) cases = cases.filter((c) => only.includes(c.type));
  if (limit) cases = cases.slice(0, limit);
  const rows = [];
  for (const c of cases) {
    const runs = [];
    for (let i = 0; i < k; i++) {
      const r = spawnSync(process.execPath, [path.join(here, 'bench-worker.mjs'), JSON.stringify(c)], { encoding: 'utf8', timeout: 300e3, env: process.env, maxBuffer: 64e6 });
      const last = String(r.stdout || '').trim().split('\n').pop();
      let answer = null;
      try { answer = JSON.parse(last).answer; } catch { answer = null; }
      runs.push({ ok: answer !== null && judge(answer, c.expect), answer: answer === null ? '(执行失败) ' + String(r.stderr || '').split('\n').filter((l) => /Error|error/.test(l)).slice(0, 2).join(' | ').slice(0, 200) : answer.replace(/\s+/g, ' ').slice(0, 160) });
    }
    const row = { id: c.id, type: c.type, passK: runs.every((x) => x.ok), pass1: runs[0].ok, hits: runs.filter((x) => x.ok).length, runs };
    rows.push(row);
    console.log((row.passK ? 'PASS ' : 'FAIL ') + c.id + ' ' + row.hits + '/' + k + '  ' + runs.map((x) => (x.ok ? '✓' : '✗') + x.answer).join(' ‖ ').slice(0, 300));
  }
  const by = {};
  for (const r of rows) { const b = (by[r.type] ||= { n: 0, passK: 0, pass1: 0 }); b.n++; b.passK += r.passK; b.pass1 += r.pass1; }
  const summary = Object.fromEntries(Object.entries(by).map(([t, b]) => [t, { n: b.n, ['pass^' + k]: +(b.passK / b.n).toFixed(3), 'pass@1': +(b.pass1 / b.n).toFixed(3) }]));
  const dir = path.join(here, '..', '..', 'data', 'memory-bench');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ file, k, at: new Date().toISOString(), summary, rows }, null, 2));
  console.log('合计 ' + JSON.stringify(summary));
}
