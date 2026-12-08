// 向量缓存（cc 2026-12-08，ENGINEERING-LIST B1 度量前置）：把召回基准用到的全部句子（干草堆 + 题目原话 + 提问）算好向量存盘，
// 供 recall-offline.mjs --embed=<缓存> 离线比「加向量分路能多捞回几题、多带进多少干草」。要 DASHSCOPE_API_KEY。
// 用法：DASHSCOPE_API_KEY=… node evals/memory/embed-cache.mjs [--hay=1500] [--files=cases.json,cases-r2.json] [--out=embed-cache.json]
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.split('=')[1] : d; };
const { haystackPlan } = await import(pathToFileURL(path.join(DIR, 'haystack.mjs')).href);
const { embedCapability } = await import(pathToFileURL(path.join(DIR, '../../server/tomorrow/capabilities/embed/index.js')).href);
const out = arg('out', path.join(DIR, 'embed-cache.json'));
const cache = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
const texts = new Set();
for (const f of arg('files', 'cases.json,cases-r2.json').split(',')) {
  const j = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
  for (const c of j.cases || j) {
    if (!Array.isArray(c.sessions) || !c.question) continue;
    const real = [];
    c.sessions.forEach((s) => (s.turns || []).forEach((t) => { if (typeof t === 'string') { real.push(t); texts.add(t.replace(/\s+/g, ' ').trim()); } }));
    texts.add(c.question.text);
    if (!real.length) continue;
    for (const h of haystackPlan(Number(arg('hay', 1500)), Date.parse(c.sessions[0].at), { avoidText: real.join(' ') + ' ' + c.question.text })) texts.add(h.text);
  }
}
const todo = [...texts].filter((t) => !cache[t]);
console.error('句子 ' + texts.size + '，待算 ' + todo.length);
for (let i = 0; i < todo.length; i += 25) {
  const batch = todo.slice(i, i + 25);
  const r = await embedCapability.run({ texts: batch });
  if (!r.ok) { console.error('失败，已存已算部分：', r.code, r.message); break; }
  batch.forEach((t, k) => { cache[t] = Buffer.from(new Float32Array(r.data.embeddings[k]).buffer).toString('base64'); });
  if (i % 250 === 0) fs.writeFileSync(out, JSON.stringify(cache));
}
fs.writeFileSync(out, JSON.stringify(cache));
console.error('完成：' + Object.keys(cache).length + ' 条 → ' + out);
