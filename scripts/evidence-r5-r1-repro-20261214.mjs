// 第五轮 P0-R1 复现/回归脚本（2026-12-14）：长历史 main 的显式待办句「假回执」观察。
// 用法（先起隔离副本 3820，三开关齐开 AUTO_COMMIT=1 + SIDE_MEMORY=1 + EXTRACT_AUTO_APPLY=1）：
//   node scripts/evidence-r5-r1-repro-20261214.mjs            → 写 D:/r3tmp/r1-repro.json
//   R5_BASE=http://127.0.0.1:3820 R5_OUT=... node scripts/...
// 只读生产；只对副本实例 3820 发聊天请求；不写 C:\todaycap。
import fs from 'node:fs';

const BASE = process.env.R5_BASE || 'http://127.0.0.1:3820';
const OUT = process.env.R5_OUT || 'D:/r3tmp/r1-repro.json';
const CONV = process.env.R5_CONV || '76'; // 长历史 main 会话（688 条消息；已在副本去掉上次失败那轮）
const PHRASES = [
  '帮我记一件待办：周末带豆包去洗澡',
  '帮我记一件待办：周五前把报销单交给财务',
  '记个待办：下周把合同寄给客户',
];
const REPEAT = Number(process.env.R5_REPEAT || 2);

let COOKIE = '';
async function login() {
  const r = await fetch(BASE + '/api/tomorrow/authn/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/login', 'x-requested-with': 'fetch' }, body: JSON.stringify({ username: 'beta05', password: (process.env.BETA05_PASSWORD || '') }) });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || '']; const m = /tomorrow_session=([^;]+)/.exec(sc.join(';')); if (!m) throw new Error('login failed ' + r.status); COOKIE = 'tomorrow_session=' + m[1];
}
const H = (e = {}) => ({ cookie: COOKIE, origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', ...e });
async function g(u) { const r = await fetch(BASE + u, { headers: H(), cache: 'no-store' }); const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch {} return { status: r.status, body: b, text: t }; }
async function tasks() {
  const r = await g('/api/tomorrow/tasks?limit=200');
  const b = r.body || {};
  const items = b.items || b.tasks || (Array.isArray(b) ? b : []);
  return { status: r.status, items: Array.isArray(items) ? items : [] };
}
async function chat(text, conversationId, turnId) {
  const t0 = Date.now();
  const r = await fetch(BASE + '/api/chat', { method: 'POST', headers: H({ 'content-type': 'application/json' }), body: JSON.stringify({ text, conversationId, turnId }) });
  const raw = await r.text();
  const events = [];
  for (const block of raw.split(/\n\n+/)) {
    const e = /^event:\s*(.+)$/m.exec(block); const d = /^data:\s*(.+)$/m.exec(block);
    if (!e) continue;
    let data = null; if (d) { try { data = JSON.parse(d[1]); } catch { data = d[1]; } }
    events.push({ event: e[1].trim(), data });
  }
  let reply = '';
  for (const ev of events) if (ev.event === 'message.delta' && ev.data && typeof ev.data.delta === 'string') reply += ev.data.delta;
  return { status: r.status, ms: Date.now() - t0, raw: raw.slice(0, 500), events, reply: reply.replace(/\s+/g, ' ').trim() };
}
const isTaskClaim = (txt) => /(?:已|已经|都)?(?:记进|记到|放进|放进|加入|写到|放到|记在|收进)待办|(?:已|已经|都)?(?:帮你)?(?:记好|记下|记上|记进|建好|建了|创建了|加上)了?|记好了|已经记好|已记好|建好了|已经建好|已建好/.test(txt);
const looksFail = (txt) => /(?:没|未|不)(?:记上|记好|记进|建成|建好|成功|能记)|没办成|失败|稍后再试|无法(?:创建|建)|没有(?:创建|建)|没找到/.test(txt);

await login();
const beforeTasks = await tasks();
const beforeIds = new Set(beforeTasks.items.map((t) => String(t.id || t.taskId)));
const beforeJ = await g('/api/tomorrow/judgments?limit=30');
const out = {
  at: new Date().toISOString(), base: BASE, conversationId: CONV, repeat: REPEAT,
  before: { tasks: beforeTasks.items.length, sampleTitles: beforeTasks.items.slice(0, 6).map((t) => t.title), judgmentCounts: beforeJ.body && beforeJ.body.counts },
  attempts: [],
};
const stamp = Date.now().toString(36);
let idx = 0;
for (const phrase of PHRASES) {
  for (let rep = 1; rep <= REPEAT; rep++) {
    idx += 1;
    const turnId = 'r5-repro-' + stamp + '-' + idx;
    const oldIds = new Set((await tasks()).items.map((t) => String(t.id || t.taskId)));
    const res = await chat(phrase, CONV, turnId);
    await new Promise((r) => setTimeout(r, 1800));
    const after = await tasks();
    const newTasks = after.items.filter((t) => !oldIds.has(String(t.id || t.taskId))).map((t) => ({ id: t.id || t.taskId, title: t.title || t.name, createdAt: t.createdAt || null, conversationId: t.conversationId || null, status: t.status || null, prompt: null }));
    const afterJ = await g('/api/tomorrow/judgments?limit=40');
    const jItems = (afterJ.body && afterJ.body.items) || [];
    const turnJ = jItems.filter((it) => it && it.refs && it.refs.turnId === turnId).map((it) => ({ kind: it.kind, summary: it.summary, refs: it.refs, source: it.source }));
    const toolStarts = res.events.filter((e) => e.event === 'tool.started').map((e) => (e.data && e.data.tool) || null);
    const toolResults = res.events.filter((e) => e.event === 'tool.result').map((e) => ({ tool: e.data && e.data.tool, ok: e.data && e.data.ok, preview: e.data && String(e.data.preview || '').slice(0, 90) }));
    const taskCreateEvent = res.events.some((e) => (e.event === 'tool.started' && e.data && e.data.tool === 'task_create') || (e.event === 'tool.result' && e.data && e.data.tool === 'task_create' && e.data.ok === true));
    const loopRounds = res.events.filter((e) => e.event === 'loop.round').length;
    const claimed = isTaskClaim(res.reply);
    const failedHonestly = looksFail(res.reply);
    // 命中假回执：助手声称已记进待办/已建好，但本轮没有 task_create 成功工具事件、也没有新任务落库
    // 确定性建任务（via:rule）或幂等已有（如实说「已经在任务页里了」且没有新 task）不算假回执。
    const deterministicRule = res.events.some((e) => e.event === 'tool.started' && e.data && e.data.tool === 'task_create' && e.data.via === 'rule');
    const idempotentExisting = !taskCreateEvent && newTasks.length === 0 && /已经在任务页里了/.test(res.reply);
    const fakeReceipt = claimed && !failedHonestly && !taskCreateEvent && newTasks.length === 0 && !idempotentExisting;
    out.attempts.push({
      phrase, rep, turnId, conversationId: CONV, status: res.status, ms: res.ms,
      eventNames: res.events.map((e) => e.event),
      intentRoute: (() => { const e = res.events.find((x) => x.event === 'intent.route'); return e && e.data ? { intent: e.data.intent, target: e.data.target, reasonCode: e.data.reasonCode } : null; })(),
      loopRounds, toolStarts, toolResults, taskCreateEvent, deterministicRule,
      reply: res.reply.slice(0, 400),
      claimed, failedHonestly, idempotentExisting, fakeReceipt,
      newTasks,
      judgments: turnJ,
      hasClaimEvent: res.events.some((e) => e.event === 'claim' || (e.event === 'chat.claim')),
    });
    console.log('[' + idx + '/' + (PHRASES.length * REPEAT) + '] ' + phrase + ' #' + rep + ' status=' + res.status + ' ms=' + res.ms + ' loop=' + loopRounds + ' rule=' + deterministicRule + ' tools=' + JSON.stringify(toolStarts) + ' newTasks=' + newTasks.length + ' dup=' + idempotentExisting + ' fake=' + fakeReceipt + ' reply=' + res.reply.slice(0, 90));
  }
}
// 新鲜会话对照（同句；只跑 1 次，避免污染生产副本任务）
{
  const phrase = PHRASES[0];
  const conv = 'r5-fresh-' + stamp;
  const oldIds = new Set((await tasks()).items.map((t) => String(t.id || t.taskId)));
  const turnId = 'r5-repro-fresh-' + stamp;
  const res = await chat(phrase, conv, turnId);
  await new Promise((r) => setTimeout(r, 1800));
  const after = await tasks();
  const newTasks = after.items.filter((t) => !oldIds.has(String(t.id || t.taskId))).map((t) => ({ id: t.id || t.taskId, title: t.title || t.name, createdAt: t.createdAt || null, conversationId: t.conversationId || null, status: t.status || null }));
  const taskCreateEvent = res.events.some((e) => (e.event === 'tool.started' && e.data && e.data.tool === 'task_create') || (e.event === 'tool.result' && e.data && e.data.tool === 'task_create' && e.data.ok === true));
  out.freshControl = { phrase, conversationId: conv, turnId, status: res.status, ms: res.ms, eventNames: res.events.map((e) => e.event), loopRounds: res.events.filter((e) => e.event === 'loop.round').length, toolStarts: res.events.filter((e) => e.event === 'tool.started').map((e) => e.data && e.data.tool), taskCreateEvent, reply: res.reply.slice(0, 300), newTasks, fakeReceipt: isTaskClaim(res.reply) && !taskCreateEvent && newTasks.length === 0 };
  console.log('freshControl status=' + res.status + ' loop=' + out.freshControl.loopRounds + ' tools=' + JSON.stringify(out.freshControl.toolStarts) + ' newTasks=' + newTasks.length + ' reply=' + res.reply.slice(0, 90));
}
const long = out.attempts;
out.summary = {
  attempts: long.length,
  fakeReceipts: long.filter((a) => a.fakeReceipt).length,
  trulyCreated: long.filter((a) => a.taskCreateEvent && a.newTasks.length > 0).length,
  deterministicCreated: long.filter((a) => a.deterministicRule && a.newTasks.length > 0).length,
  idempotentExisting: long.filter((a) => a.idempotentExisting).length,
  honestFailures: long.filter((a) => a.failedHonestly && !a.taskCreateEvent && a.newTasks.length === 0).length,
  other: long.filter((a) => !a.fakeReceipt && !(a.taskCreateEvent && a.newTasks.length > 0) && !a.failedHonestly && !a.idempotentExisting).length,
  hitRate: long.length ? long.filter((a) => a.fakeReceipt).length / long.length : 0,
  freshControlCreated: !!(out.freshControl.taskCreateEvent && out.freshControl.newTasks.length > 0),
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log('SUMMARY ' + JSON.stringify(out.summary));
console.log('WROTE ' + OUT);
