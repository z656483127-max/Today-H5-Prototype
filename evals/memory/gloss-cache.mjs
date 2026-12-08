// M2 检索注离线生成（cc 2026-12-08）：用线上同一提示词（memory/gloss.js）和同一「最近 3 天至多 8 句」上下文规则，
// 给题目原话和全部干草句写检索注，存成缓存，供 recall-offline.mjs --gloss=<file> 量召回（不跑完整对话，省钱可复现）。
// 干草句不带上下文写注（它们彼此无关，等价于「和之前几句无关」）。需要真模型：REAL_MODEL_ENABLED=1 + DeepSeek 代理。
// 用法：node evals/memory/gloss-cache.mjs <out.json> [--hay=1500] [--files=cases.json,cases-r2.json] [--conc=12]
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
if (!out) { console.error('usage: gloss-cache.mjs <out.json>'); process.exit(2); }
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.split('=')[1] : d; };
const hay = Number(arg('hay', 1500));
const conc = Number(arg('conc', 12));
const files = arg('files', 'cases.json,cases-r2.json').split(',');
process.env.REAL_MODEL_ENABLED ||= '1';
const { haystackPlan } = await import(pathToFileURL(path.join(DIR, 'haystack.mjs')).href);
const { needsGloss, glossPrompt, parseGloss } = await import(pathToFileURL(path.join(DIR, '../../server/tomorrow/memory/gloss.js')).href);
const { complete } = await import(pathToFileURL(path.join(DIR, '../../server/tomorrow/judge/modelAccess.js')).href);

const cache = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
const jobs = [];
const queued = new Set();
const want = (key, recent, text) => { if (!(key in cache) && !queued.has(key) && needsGloss(text)) { queued.add(key); jobs.push({ key, recent, text }); } };
const DAY3 = 3 * 864e5;
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
  for (const c of j.cases || j) {
    if (!Array.isArray(c.sessions) || !c.question) continue;
    const real = [];
    c.sessions.forEach((s) => (s.turns || []).forEach((t) => { if (typeof t === 'string') real.push({ at: Date.parse(s.at), text: t }); }));
    if (!real.length) continue;
    const plan = haystackPlan(hay, Date.parse(c.sessions[0].at), { avoidText: real.map((r) => r.text).join(' ') + ' ' + c.question.text });
    for (const h of plan) want('hay|' + h.text, [], h.text);
    const timeline = plan.map((h) => ({ at: h.at, text: h.text })).concat(real).sort((a, b) => a.at - b.at);
    real.forEach((r) => {
      const recent = timeline.filter((e) => e !== r && e.text !== r.text && e.at <= r.at && r.at - e.at <= DAY3 && timeline.indexOf(e) < timeline.indexOf(r)).slice(-8);
      want(c.id + '|' + r.text, recent, r.text);
    });
  }
}
console.error('jobs', jobs.length, 'cached', Object.keys(cache).length);
let done = 0; let failed = 0;
async function worker() {
  while (jobs.length) {
    const job = jobs.shift();
    const reply = await complete({ messages: glossPrompt(job.recent, job.text), json: true, temperature: 0, signal: AbortSignal.timeout(30000) }).catch(() => null);
    let g = '';
    try { g = reply && reply.ok !== false && !reply.mocked ? parseGloss(JSON.parse(reply.content || '{}')) : ''; } catch { g = ''; }
    if (g) cache[job.key] = g; else failed++;
    if (++done % 100 === 0) { fs.writeFileSync(out, JSON.stringify(cache)); console.error('done', done, 'failed', failed); }
  }
}
await Promise.all(Array.from({ length: conc }, worker));
fs.writeFileSync(out, JSON.stringify(cache));
console.error('finished', done, 'failed', failed);
