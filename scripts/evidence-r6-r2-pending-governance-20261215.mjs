import fs from 'node:fs';
const BASE = process.env.R6_R2_BASE || 'http://127.0.0.1:3824';
const PENDING = process.env.R6_R2_PENDING || 'D:/r3tmp/run6/r2-data/extract-pending.json';
const OUT = process.env.R6_R2_OUT || 'D:/r3tmp/r6-r2-real.json';
const ACTOR = 'own-29f1a908-8be1-4369-844e-5a1c565869ec';
let COOKIE = '';
{ const r = await fetch(BASE + '/api/tomorrow/authn/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/login', 'x-requested-with': 'fetch' }, body: JSON.stringify({ username: 'beta05', password: (process.env.BETA05_PASSWORD || '') }) }); const m = /tomorrow_session=([^;]+)/.exec(r.headers.getSetCookie().join(';')); COOKIE = 'tomorrow_session=' + m[1]; }
const H = { cookie: COOKIE, origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch' };
const g = async (u) => { const r = await fetch(BASE + u, { headers: H, cache: 'no-store' }); const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch {} return { status: r.status, body: b, text: t }; };
const facts = async () => { const r = await g('/api/tomorrow/memory?scope=global'); return (r.body && (r.body.items || (r.body.facts && r.body.facts.items))) || []; };
const now = Date.now();
const old10 = new Date(now - 10 * 86400e3).toISOString();
const old20 = new Date(now - 20 * 86400e3).toISOString();
const fresh1 = new Date(now - 3600e3).toISOString();
const fresh2 = new Date(now - 1800e3).toISOString();
let cid = 0;
const mk = (text, originText, createdAt) => ({ id: 'ex-r2real-' + (++cid).toString().padStart(2, '0'), actor: ACTOR, text, type: 'fact', scope: 'global', domain: null, subject: 'self', certainty: 'inferred', source: '对话抽取（模型 · 待确认）', originText, at: createdAt, createdAt });
// 在 GET 前直接写入副本 pending 文件（保留原 taboo 等既有项）：old held ×3、fresh held ×2、ordinary old ×2（普通陈述/明说记住）
const j = JSON.parse(fs.readFileSync(PENDING, 'utf8'));
const beforeCount = (j.pending || []).length;
j.pending = (j.pending || []).concat([
  mk('我睡得好不好', '我睡得好不好', old10),
  mk('用户住在西安', '我是不是说过我住西安', old10),
  mk('能不能帮我看看这个文件', '能不能帮我看看这个文件', old10),
  mk('你是做什么工作的', '你是做什么工作的', fresh1),
  mk('明天天气怎么样', '明天天气怎么样', fresh2),
  mk('我对猕猴桃过敏', '我对猕猴桃过敏', old20),
  mk('用户喜欢喝白茶', '记住：我喜欢喝白茶', old20),
]);
fs.writeFileSync(PENDING, JSON.stringify(j));
const beforeFacts = await facts();
const out = { at: new Date().toISOString(), base: BASE, pendingPath: PENDING, seed: { pendingBefore: beforeCount, added: 7, oldHeld: 3, freshHeld: 2, ordinaryOld: 2 }, before: { facts: beforeFacts.length } };
const g1 = await g('/api/tomorrow/extract?limit=100');
const items1 = (g1.body && g1.body.items) || [];
const m1 = Object.fromEntries(items1.map((x) => [x.text, { holdReason: x.holdReason || '', nonStatement: x.nonStatement === true, expiresAt: x.expiresAt || null }]));
out.get1 = { status: g1.status, pendingGovernance: g1.body && g1.body.pendingGovernance, items: items1.length, has: { oldHeldRemoved: !m1['我睡得好不好'] && !m1['用户住在西安'] && !m1['能不能帮我看看这个文件'], freshHeldKept: !!m1['你是做什么工作的'] && !!m1['明天天气怎么样'], ordinaryOldKept: !!m1['我对猕猴桃过敏'] && !!m1['用户喜欢喝白茶'] }, detail: { freshHeld: m1['你是做什么工作的'] || null, ordinary: m1['我对猕猴桃过敏'] || null } };
const facts1 = await facts(); out.get1.factsAfter = facts1.length; out.get1.factsUnchanged = facts1.length === beforeFacts.length;
const g2 = await g('/api/tomorrow/extract?limit=100');
out.get2 = { status: g2.status, pendingGovernance: g2.body && g2.body.pendingGovernance, items: ((g2.body && g2.body.items) || []).length };
await new Promise((r) => setTimeout(r, 38000));
const facts2 = await facts();
const newTexts = facts2.map((f) => String(f.text || '')).filter((t) => !beforeFacts.some((b) => String(b.text || '') === t));
out.afterSweep = { facts: facts2.length, newTexts: newTexts.slice(0, 12), ordinaryApplied: newTexts.some((t) => /猕猴桃|白茶/.test(t)), heldLeaked: newTexts.some((t) => /睡得好不好|住在西安|看看这个文件|做什么工作的|天气怎么样/.test(t)) };
const g3 = await g('/api/tomorrow/extract?limit=100');
out.afterSweep.pendingGovernance = g3.body && g3.body.pendingGovernance;
out.afterSweep.pendingItems = ((g3.body && g3.body.items) || []).map((x) => ({ text: x.text, holdReason: x.holdReason, nonStatement: x.nonStatement, expiresAt: x.expiresAt || null }));
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 1).slice(0, 2800));
