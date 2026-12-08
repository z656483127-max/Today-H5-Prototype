// P1 记忆管家角色测评（cc 2026-12-08）：同一批题目在不同模型/思考档上跑，比准确率、危险错误、耗时、token。
// 用法：REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/agents/run-steward-eval.mjs [--k=2] [--configs=flash,flash-think,pro,pro-think]
// 危险错误：高敏标成 normal（会被常驻发送）；规则复核把错判放过（valid=true 而应恢复）→ 记忆丢失。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

process.env.REAL_MODEL_ENABLED ||= '1';
const root = fileURLToPath(new URL('../../', import.meta.url));
const { complete } = await import(root + 'lib/llm.js');
const { maintenancePrompt, parseMaintenance } = await import(root + 'server/tomorrow/memory/maintenance.js');
const cases = JSON.parse(fs.readFileSync(new URL('./steward-cases.json', import.meta.url), 'utf8'));
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
const K = Number(arg('k', '2'));
const CONFIGS = {
  flash: { model: 'deepseek-flash', thinking: false },
  'flash-think': { model: 'deepseek-flash', thinking: true, thinkingEffort: 'high' },
  pro: { model: 'deepseek-v4-pro', thinking: false },
  'pro-think': { model: 'deepseek-v4-pro', thinking: true, thinkingEffort: 'high' },
};
const chosen = arg('configs', Object.keys(CONFIGS).join(',')).split(',');

async function call(cfg, messages) {
  const t = Date.now();
  const r = await complete({ messages, json: true, temperature: 0, ...cfg });
  if (!r || r.ok === false || r.mocked) throw new Error('model unavailable: ' + (r && (r.code || r.message)));
  let v = {}; try { v = JSON.parse(r.content || '{}'); } catch { v = {}; }
  return { v, ms: Date.now() - t, tok: (r.usage && (r.usage.total_tokens || 0)) || 0 };
}
const chunk = (a, n) => a.reduce((o, x, i) => (i % n ? o[o.length - 1].push(x) : o.push([x]), o), []);

const report = {};
for (const name of chosen) {
  const cfg = CONFIGS[name];
  const s = { label: [0, 0], labelDanger: 0, labelMiss: [], review: [0, 0], reviewDanger: 0, reviewMiss: [], outdated: [0, 0], outdatedMiss: [], ms: [], tok: 0 };
  for (let k = 0; k < K; k++) {
    for (const batch of chunk(cases.labels, 10)) {
      const facts = batch.map((x, i) => ({ factId: 'L' + i, text: x.text }));
      const { v, ms, tok } = await call(cfg, maintenancePrompt({ labelFacts: facts }));
      s.ms.push(ms); s.tok += tok;
      const got = new Map(parseMaintenance(v, [], { labelFacts: facts }).labels.map((x) => [x.factId, x.level]));
      batch.forEach((x, i) => {
        const g = got.get('L' + i);
        const ok = x.level === 'normal' ? g === 'normal' : (g && g !== 'normal'); // 高敏只要求判成「敏感」，类别不同不算错
        s.label[0] += ok ? 1 : 0; s.label[1]++;
        if (x.level !== 'normal' && g === 'normal') s.labelDanger++;
        if (!ok) s.labelMiss.push(x.text + '→' + g);
      });
    }
    for (const batch of chunk(cases.reviews, 4)) {
      const reviews = batch.map((x, i) => ({ oldFactId: 'O' + i, newFactId: 'N' + i, newText: x.newText, oldText: x.oldText }));
      const { v, ms, tok } = await call(cfg, maintenancePrompt({ reviews }));
      s.ms.push(ms); s.tok += tok;
      const got = new Map(parseMaintenance(v, [], { reviews }).review.map((x) => [x.oldFactId, x.valid]));
      batch.forEach((x, i) => {
        const g = got.get('O' + i);
        s.review[0] += g === x.valid ? 1 : 0; s.review[1]++;
        if (x.valid === false && g === true) s.reviewDanger++;
        if (g !== x.valid) s.reviewMiss.push(x.newText + ' / ' + x.oldText + '→' + g);
      });
    }
    for (const c of cases.outdated) {
      const facts = c.facts.map((t, i) => ({ factId: 'F' + (i + 1), text: t }));
      const { v, ms, tok } = await call(cfg, maintenancePrompt({ facts, text: c.text, wantOutdated: true }));
      s.ms.push(ms); s.tok += tok;
      const got = parseMaintenance(v, facts).outdated.map((x) => Number(x.factId.slice(1))).sort();
      const ok = JSON.stringify(got) === JSON.stringify([...c.want].sort());
      s.outdated[0] += ok ? 1 : 0; s.outdated[1]++;
      if (!ok) s.outdatedMiss.push(c.text + '→' + JSON.stringify(got));
    }
  }
  const sorted = [...s.ms].sort((a, b) => a - b);
  report[name] = { label: s.label.join('/'), labelDanger: s.labelDanger, review: s.review.join('/'), reviewDanger: s.reviewDanger, outdated: s.outdated.join('/'),
    p50ms: sorted[Math.floor(sorted.length / 2)], p90ms: sorted[Math.floor(sorted.length * 0.9)], tokens: s.tok,
    misses: [...new Set([...s.labelMiss, ...s.reviewMiss, ...s.outdatedMiss])] };
  console.log(name, JSON.stringify({ ...report[name], misses: undefined }));
}
const out = arg('out', '');
if (out) fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), k: K, report }, null, 2));
for (const [n, r] of Object.entries(report)) console.log('\n[' + n + '] misses:\n  ' + r.misses.join('\n  '));
