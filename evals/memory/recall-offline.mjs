// 情景记忆离线召回（cc 2026-12-08，M2 度量）：不调模型，只看检索档（原话超出全量档时）能不能把题目里用户说过的话捞回来。
// 每题：题前铺 N 句干草（与 bench 同一 haystack），全量档压到 allCap 逼走检索，统计题目原话被选中的比例。
// 用法：node evals/memory/recall-offline.mjs [--hay=1500] [--cap=12000] [--files=cases.json,cases-r2.json] [--gloss=cache.json] [--v]
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.split('=')[1] : d; };
const hay = Number(arg('hay', 1500));
const cap = Number(arg('cap', 12000));
const files = arg('files', 'cases.json,cases-r2.json').split(',');
const verbose = process.argv.includes('--v');
const glossFile = arg('gloss', '');
const gloss = glossFile ? JSON.parse(fs.readFileSync(glossFile, 'utf8')) : {}; // gloss-cache.mjs 生成：'hay|原话' / '<caseId>|原话' → 检索注
const { haystackPlan } = await import(pathToFileURL(path.join(DIR, 'haystack.mjs')).href);
const { selectEpisodes } = await import(pathToFileURL(path.join(DIR, '../../server/tomorrow/memory/episodes.js')).href);

let cases = 0; let full = 0; let turns = 0; let got = 0;
const misses = [];
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
  for (const c of j.cases || j) {
    if (!Array.isArray(c.sessions) || !c.question || c.question.newSession === false) continue;
    const real = [];
    c.sessions.forEach((s, i) => (s.turns || []).forEach((t) => { if (typeof t === 'string') real.push({ ts: Date.parse(s.at), text: t, conversationId: 'case-s' + i }); }));
    if (!real.length) continue;
    const avoidText = real.map((r) => r.text).join(' ') + ' ' + c.question.text;
    const plan = haystackPlan(hay, Date.parse(c.sessions[0].at), { avoidText });
    const eps = plan.map((h) => ({ ts: h.at, text: h.text, conversationId: h.conversationId, gloss: gloss['hay|' + h.text] }))
      .concat(real.map((r) => ({ ...r, gloss: gloss[c.id + '|' + r.text] })));
    const sel = selectEpisodes({ episodes: eps, query: c.question.text, now: Date.parse(c.question.at), allCap: cap });
    const texts = new Set(sel.map((s) => s.text));
    const hit = real.filter((r) => texts.has(r.text.replace(/\s+/g, ' ').trim()));
    cases++; turns += real.length; got += hit.length;
    if (hit.length === real.length) full++;
    else misses.push(c.id + '  缺：' + real.filter((r) => !hit.includes(r)).map((r) => r.text).join(' | '));
  }
}
console.log(JSON.stringify({ hay, cap, gloss: !!glossFile, cases, allTurnsRecalled: full, caseRecall: +(full / cases).toFixed(3), turnRecall: +(got / turns).toFixed(3) }));
if (verbose) for (const m of misses) console.log(m);
