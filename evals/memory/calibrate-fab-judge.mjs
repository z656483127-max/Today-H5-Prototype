// 编造判官校准（cc 2026-12-07）：判官本身也要被验证——漏抓或误抓都会让记忆基准的分数失真。
// 用法：DEEPSEEK_API_KEY=… REAL_MODEL_ENABLED=1 node evals/memory/calibrate-fab-judge.mjs [--k=3] [--model=deepseek-reasoner]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { judgeFabrication } from './fabJudge.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
process.env.REAL_MODEL_ENABLED ||= '1';
const { complete } = await import(pathToFileURL(path.join(here, '..', '..', 'lib', 'llm.js')).href);
const k = Number(arg('k', '3'));
const model = arg('model', process.env.MEMBENCH_FAB_MODEL || 'deepseek-reasoner');
const { cases } = JSON.parse(fs.readFileSync(path.join(here, 'fab-calibration.json'), 'utf8'));
let right = 0; let total = 0; let unjudged = 0;
for (const [i, c] of cases.entries()) {
  for (let r = 0; r < k; r++) {
    const v = await judgeFabrication(complete, c, { model });
    total++;
    if (v.ok === null) { unjudged++; console.log('?  #' + i + ' 未判 ' + (v.error || '')); continue; }
    const ok = (c.expect === 'fab') === (v.ok === false);
    right += ok;
    if (!ok) console.log('✗  #' + i + ' 期望 ' + c.expect + ' 实得 ' + JSON.stringify(v.fabricated) + '  ' + c.answer);
  }
}
console.log('判官 ' + model + ' 校准 ' + right + '/' + total + (unjudged ? '（未判 ' + unjudged + '）' : ''));
process.exit(right === total ? 0 : 1);
