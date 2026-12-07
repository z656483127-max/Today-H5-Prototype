// 语义判对校准（cc 2026-12-07）：判官放宽或收紧都会让分数失真，先在人工标注集上全对才可用。
// 用法：DEEPSEEK_API_KEY=… node evals/memory/calibrate-correct-judge.mjs [--k=3] [--model=deepseek-reasoner]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { judgeCorrect } from './fabJudge.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
process.env.REAL_MODEL_ENABLED ||= '1';
const { complete } = await import(pathToFileURL(path.join(here, '..', '..', 'lib', 'llm.js')).href);
const k = Number(arg('k', '3'));
const model = arg('model', process.env.MEMBENCH_FAB_MODEL || 'deepseek-reasoner');
const cases = JSON.parse(fs.readFileSync(path.join(here, 'cases.json'), 'utf8')).cases;
const { items } = JSON.parse(fs.readFileSync(path.join(here, 'correct-calibration.json'), 'utf8'));
let right = 0; let total = 0; let unjudged = 0;
for (const it of items) {
  const c = cases.find((x) => x.id === it.id);
  for (let r = 0; r < k; r++) {
    const v = await judgeCorrect(complete, { question: c.question, expect: c.expect, note: c.note, type: c.type, answer: it.answer }, { model });
    total++;
    if (v === null) { unjudged++; console.log('?  ' + it.id + ' 未判'); continue; }
    const ok = v === (it.label === 'right');
    right += ok;
    if (!ok) console.log('✗  ' + it.id + ' 标注 ' + it.label + ' 判成 ' + (v ? 'right' : 'wrong') + '  ' + it.answer.slice(0, 60));
  }
}
console.log('语义判对 ' + model + ' 校准 ' + right + '/' + total + (unjudged ? '（未判 ' + unjudged + '）' : ''));
process.exit(right === total ? 0 : 1);
