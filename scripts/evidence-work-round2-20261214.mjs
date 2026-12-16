// 工作域第二轮 · 真机证据脚本（2026-12-14）
// 前置：用「生产数据副本」起隔离实例（不写生产）：
//   STORE_DATA_DIR=<副本> TOMORROW_SQLITE_PATH=<副本>/tomorrow.sqlite TOMORROW_AUTHN_DB=<副本>/authn/authn.sqlite
//   TOMORROW_AUTHN_ENABLED=1 TOMORROW_AUTHN_ORIGIN=http://127.0.0.1:3809 TOMORROW_AUTHN_SESSION_CHECK_BASE=http://127.0.0.1:3809
//   TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK=1 ROUTINES_TICK=1 TOMORROW_WORK_DELIVERY_TICK=1
//   ROUTINES_TICK_INTERVAL_MS=5000 TOMORROW_WORK_DELIVERY_INTERVAL_MS=5000 PORT=3809 BIND_HOST=127.0.0.1
//   node server-3803.js   （loopScheduler 真跑：routines tick + work_delivery tick）
// 用法：EVIDENCE_BASE=http://127.0.0.1:3809 EVIDENCE_DATA_DIR=<副本> node scripts/evidence-work-round2-20261214.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.EVIDENCE_BASE || 'http://127.0.0.1:3809';
const DATA_DIR = process.env.EVIDENCE_DATA_DIR || '';
const OUT = path.join(ROOT, 'docs', 'evidence', 'work-20261214', 'round2');
fs.mkdirSync(OUT, { recursive: true });
const CONV = 'evidence-r2';
const evidence = { at: new Date().toISOString(), base: BASE, cases: [], timeline: [] };
const tlog = (step, extra = {}) => { evidence.timeline.push({ at: new Date().toISOString(), step, ...extra }); };
const rec = (id, title, ok, detail) => { evidence.cases.push({ id, title, ok, detail }); console.log((ok ? 'PASS' : 'FAIL') + ' ' + id + ' ' + title + (detail && detail.summary ? ' — ' + String(detail.summary).slice(0, 90) : '')); };

let COOKIE = '';
async function login(username = 'beta05', password = (process.env.BETA05_PASSWORD || '')) {
  const r = await fetch(BASE + '/api/tomorrow/authn/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/login', 'x-requested-with': 'fetch' }, body: JSON.stringify({ username, password }) });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  const m = /tomorrow_session=([^;]+)/.exec(sc.join(';'));
  if (!m) throw new Error('login failed: ' + r.status);
  COOKIE = 'tomorrow_session=' + m[1];
}
const H = (extra = {}) => ({ cookie: COOKIE, origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', ...extra });
async function getJson(url) { const r = await fetch(BASE + url, { headers: H(), cache: 'no-store' }); const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch {} return { status: r.status, body: b, text: t }; }
async function postJson(url, body) { const r = await fetch(BASE + url, { method: 'POST', headers: H({ 'content-type': 'application/json' }), body: JSON.stringify(body || {}) }); const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch {} return { status: r.status, body: b, text: t }; }
async function patchJson(url, body) { const r = await fetch(BASE + url, { method: 'PATCH', headers: H({ 'content-type': 'application/json' }), body: JSON.stringify(body || {}) }); const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch {} return { status: r.status, body: b, text: t }; }
async function chat(text, conversationId = CONV) {
  const t0 = Date.now();
  const r = await fetch(BASE + '/api/chat', { method: 'POST', headers: H({ 'content-type': 'application/json' }), body: JSON.stringify({ text, conversationId, turnId: 'ev2-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5) }) });
  if (!r.ok) return { status: r.status, events: [], reply: '', ms: Date.now() - t0 };
  const raw = await r.text();
  const events = []; let reply = '';
  for (const block of raw.split(/\n\n+/)) {
    const ev = /^event:\s*(.+)$/m.exec(block); const data = /^data:\s*(.+)$/m.exec(block);
    if (!ev) continue;
    let parsed = null; if (data) { try { parsed = JSON.parse(data[1]); } catch {} }
    events.push({ ev: ev[1].trim(), data: parsed });
    if (ev[1].trim() === 'message.delta' && parsed && typeof parsed.delta === 'string') reply += parsed.delta;
  }
  return { status: r.status, events, reply, ms: Date.now() - t0 };
}
const evNames = (ev) => ev.map((e) => e.ev);
const findEv = (ev, name) => ev.filter((e) => e.ev === name).map((e) => e.data);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoLocal = (ms) => new Date(ms + 8 * 3600e3).toISOString().replace('Z', '+08:00');
const itemsOf = async (url) => ((await getJson(url)).body || {}).items || [];
// 消息列表是游标分页（limit 上限 20）；按 nextCursor 翻完，返回全部 items
async function allMessages(conversationId = null) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 80; page += 1) {
    const q = '/api/tomorrow/messages?limit=20' + (conversationId ? '&conversationId=' + encodeURIComponent(conversationId) : '') + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const r = await getJson(q);
    if (r.status !== 200 || !r.body) break;
    out.push(...(r.body.items || []));
    if (!r.body.hasMore || !r.body.nextCursor) break;
    cursor = r.body.nextCursor;
  }
  return out;
}

try {
  await login();
  const events0 = await itemsOf('/api/tomorrow/events?limit=200');
  const tasks0 = await itemsOf('/api/tomorrow/tasks?limit=50');
  const routines0 = await itemsOf('/api/tomorrow/routines');
  evidence.baseline = { events: events0.length, tasks: tasks0.length, routines: routines0.length };
  const eventByTitleStart = async (title, startIso) => (await itemsOf('/api/tomorrow/events?limit=200')).find((e) => e.title === title && (Date.parse(e.start) === Date.parse(startIso) || (e.allDay && e.start.slice(0, 10) === startIso.slice(0, 10))));

  // ══════════ P0-1 追问闭环（多轮）══════════
  {
    const evs = await itemsOf('/api/tomorrow/events?limit=200');
    const n0 = evs.length;
    const c = await chat('我明天7点15分体检');
    const created = findEv(c.events, 'event.created');
    const c1 = await chat('要');
    const rem1 = findEv(c1.events, 'reminder.created');
    const evAfter = await itemsOf('/api/tomorrow/events?limit=200');
    const hit = evAfter.find((e) => e.title === '体检' && Date.parse(e.start) === Date.parse('2026-12-15T07:15:00+08:00'));
    const ok = c.status === 200 && created.length === 1 && c1.status === 200 && rem1.length === 1 && evAfter.length === n0 + 1 && hit && Array.isArray(hit.reminders) && hit.reminders.includes(15) && /已设提醒：提前 15 分钟/.test(c1.reply);
    rec('P0-1-a', '我明天7点15分体检 →（回执问要提前提醒吗）→「要」→ 提前15分钟 + reminder.created + 不新建事件', ok, { summary: c1.reply.slice(0, 90), askReceipt: c.reply.slice(0, 60), reminderEvent: rem1[0], eventId: hit && hit.id, reminders: hit && hit.reminders, eventsDelta: evAfter.length - n0, repeat: '同事件再确认不叠加（单测 + 下方幂等）' });
  }
  {
    const evs = await itemsOf('/api/tomorrow/events?limit=200'); const n0 = evs.length;
    const c = await chat('明天7点20分复诊');
    const c1 = await chat('提前半小时提醒我');
    const evAfter = await itemsOf('/api/tomorrow/events?limit=200');
    const hit = evAfter.find((e) => e.title === '复诊' && Date.parse(e.start) === Date.parse('2026-12-15T07:20:00+08:00'));
    const ok = c1.status === 200 && findEv(c1.events, 'reminder.created').length === 1 && evAfter.length === n0 + 1 && hit && hit.reminders.includes(30) && !/task_create/.test(JSON.stringify(evNames(c1.events))) && /已设提醒：提前 30 分钟/.test(c1.reply);
    rec('P0-1-b', '「提前半小时提醒我」→ 上一条日程 reminders=[30]（不是 task、不建任务）', ok, { summary: c1.reply.slice(0, 90), reminders: hit && hit.reminders, eventsDelta: evAfter.length - n0, intent: findEv(c1.events, 'intent.route')[0] && findEv(c1.events, 'intent.route')[0].reasonCode });
  }
  {
    const c = await chat('明天7点25分答辩');
    const c1 = await chat('提前15分钟提醒我');
    const evAfter = await itemsOf('/api/tomorrow/events?limit=200');
    const hit = evAfter.find((e) => e.title === '答辩' && Date.parse(e.start) === Date.parse('2026-12-15T07:25:00+08:00'));
    const ok = !!hit && hit.reminders.includes(15) && /已设提醒：提前 15 分钟/.test(c1.reply);
    rec('P0-1-c', '「提前15分钟提醒我」（裸句）→ 上一条日程提醒 15 分钟，不再落到 task', ok, { summary: c1.reply.slice(0, 90), reminders: hit && hit.reminders, intent: findEv(c1.events, 'intent.route')[0] && findEv(c1.events, 'intent.route')[0].reasonCode });
  }
  {
    const c = await chat('明天7点30分试讲');
    const c1 = await chat('不用');
    const evAfter = await itemsOf('/api/tomorrow/events?limit=200');
    const hit = evAfter.find((e) => e.title === '试讲' && Date.parse(e.start) === Date.parse('2026-12-15T07:30:00+08:00'));
    const ok = !!hit && Array.isArray(hit.reminders) && hit.reminders.length === 0 && /好，不设提醒/.test(c1.reply);
    rec('P0-1-d', '「不用」→ 不设提醒（reminders=[]），回执「好，不设提醒」', ok, { summary: c1.reply.slice(0, 90), reminders: hit && hit.reminders });
  }
  {
    // 换话题：新事件清掉上一条 pending；再说「要」不再被劫持（走普通 chat，不改任何事件）
    const c0 = await chat('明天7点35分路演');
    const c1 = await chat('今天天气怎么样');
    const c2 = await chat('要');
    const evAfter = await itemsOf('/api/tomorrow/events?limit=200');
    const hit = evAfter.find((e) => e.title === '路演' && Date.parse(e.start) === Date.parse('2026-12-15T07:35:00+08:00'));
    const ok = c2.status === 200 && findEv(c2.events, 'reminder.created').length === 0 && findEv(c2.events, 'event.created').length === 0 && hit && Array.isArray(hit.reminders) && hit.reminders.length === 0;
    rec('P0-1-e', '换话题（今天天气怎么样）→ 清 pending；再说「要」不劫持、不设提醒、不建事件', ok, { summary: c2.reply.slice(0, 70), intent: findEv(c2.events, 'intent.route')[0] && findEv(c2.events, 'intent.route')[0].reasonCode, reminders: hit && hit.reminders, unrelatedReply: c1.reply.slice(0, 50) });
  }

  // ══════════ P0-2 路由边界（真机 chat，确定性规则）══════════
  {
    const before = { events: (await itemsOf('/api/tomorrow/events?limit=200')).length, routines: (await itemsOf('/api/tomorrow/routines')).length };
    const rows = [];
    // 下个月5号 → 2027-01-05 09:00 event
    const c1 = await chat('下个月5号上午9点体检');
    const e1 = findEv(c1.events, 'event.created')[0];
    rows.push({ input: '下个月5号上午9点体检', ok: !!e1 && Date.parse(e1.event.start) === Date.parse('2027-01-05T09:00:00+08:00') && /1月5日.*9:00 体检/.test(c1.reply), reply: c1.reply.slice(0, 70), event: e1 && { title: e1.event.title, start: e1.event.start } });
    // 每两周 → 明确回执，不建 event/routine/task
    const c2 = await chat('每两周周五9点提醒我');
    rows.push({ input: '每两周周五9点提醒我', ok: /每两周.*暂不支持/.test(c2.reply) && findEv(c2.events, 'event.created').length === 0 && findEv(c2.events, 'routine.created').length === 0, reply: c2.reply.slice(0, 80) });
    // 昨天 → 不建事件/任务，说明已过去
    const c3 = await chat('昨天9点上课');
    rows.push({ input: '昨天9点上课', ok: /已经是过去的时间了.*12月13日.*9:00 上课/.test(c3.reply) && findEv(c3.events, 'event.created').length === 0, reply: c3.reply.slice(0, 80) });
    // 区间 end
    const c4 = await chat('明天6点45分到7点45分培训');
    const e4 = findEv(c4.events, 'event.created')[0];
    rows.push({ input: '明天6点45分到7点45分培训', ok: !!e4 && Date.parse(e4.event.start) === Date.parse('2026-12-15T06:45:00+08:00') && !!e4.event.end && Date.parse(e4.event.end) === Date.parse('2026-12-15T07:45:00+08:00') && /6:45–07:45/.test(c4.reply), reply: c4.reply.slice(0, 80), event: e4 && { start: e4.event.start, end: e4.event.end } });
    // 无日期提醒 → 追问（不建任务/事件）
    const c5 = await chat('9点半提醒我');
    rows.push({ input: '9点半提醒我', ok: /哪一天|没说是哪天/.test(c5.reply) && findEv(c5.events, 'event.created').length === 0, reply: c5.reply.slice(0, 80) });
    // 无日期区间 → 追问
    const c6 = await chat('9点到10点开会');
    rows.push({ input: '9点到10点开会', ok: /哪一天|没说是哪天/.test(c6.reply) && findEv(c6.events, 'event.created').length === 0, reply: c6.reply.slice(0, 80) });
    // 交报告：Event+提醒（归属已定，见契约 §2）
    const c7 = await chat('明天9点提醒我交报告');
    rows.push({ input: '明天9点提醒我交报告', ok: /已设提醒：明天 9:00 交报告/.test(c7.reply), reply: c7.reply.slice(0, 80) });
    const after = { events: (await itemsOf('/api/tomorrow/events?limit=200')).length, routines: (await itemsOf('/api/tomorrow/routines')).length };
    // 预期新增：下个月5号体检 + 6:45培训 = +2 events；交报告（若 copy 里没同事件则+1）；每两周/昨天/追问 不增
    const ok = rows.every((r) => r.ok);
    rec('P0-2', '7 个实测缺口真机行为（下个月5号/每两周/昨天/区间/无日期追问/交报告归属）', ok, { rows, eventsDelta: after.events - before.events, routinesDelta: after.routines - before.routines });
  }

  // ══════════ P0-5 越权（HTTP，仅验证已有路由）══════════
  {
    const badTask = await postJson('/api/tomorrow/artifacts', { kind: 'document', template: 'proposal', title: '越权任务', taskId: 'task-does-not-exist' });
    const badProject = await postJson('/api/tomorrow/artifacts', { kind: 'document', template: 'proposal', title: '越权项目', projectId: 'proj-does-not-exist' });
    const badPatch = await patchJson('/api/tomorrow/events/cal-does-not-exist', { title: 'x' });
    rec('P0-5-http', '越权/不存在：artifact taskId/projectId → 404；事件 PATCH 不存在/他人 → 404', badTask.status === 404 && badProject.status === 404 && badPatch.status === 404, { badTask: { s: badTask.status, code: badTask.body && badTask.body.code }, badProject: { s: badProject.status, code: badProject.body && badProject.body.code }, badPatch: { s: badPatch.status, code: badPatch.body && badPatch.body.code } });
  }

  // ══════════ P0-3 到点投递（真实时间等待 + loopScheduler 真跑）══════════
  {
    const now = Date.now();
    // 提醒：start = now + 15min + 70s → fireAt = now + 70s
    const startMs = now + 15 * 60 * 1000 + 70 * 1000;
    const mk = await postJson('/api/tomorrow/events', { title: '投递证据-提醒', start: isoLocal(startMs), allDay: false, reminders: [15] });
    const ev = mk.body && mk.body.event;
    const fireAt = startMs - 15 * 60 * 1000;
    evidence.delivery = { requestedAt: new Date(now).toISOString(), fireAt: new Date(fireAt).toISOString(), start: new Date(startMs).toISOString() };
    tlog('reminder-created', { eventId: ev && ev.id, status: mk.status, fireAt: new Date(fireAt).toISOString() });
    let found = null; let polls = 0; const waitStart = Date.now();
    while (Date.now() - waitStart < 150000) {
      await sleep(5000); polls += 1;
      const n = await getJson('/api/tomorrow/notifications?limit=100');
      const items = (n.body && n.body.items) || [];
      found = items.find((it) => it.kind === 'reminder' && it.refId === (ev && ev.id));
      if (found) { evidence.delivery.firstSeenAt = new Date().toISOString(); evidence.delivery.polls = polls; break; }
    }
    const n2 = await getJson('/api/tomorrow/notifications?limit=100');
    const again = ((n2.body && n2.body.items) || []).filter((it) => it.kind === 'reminder' && it.refId === (ev && ev.id)).length;
    const ok = !!found && Date.parse(found.fireAt) === fireAt && again === 1;
    rec('P0-3-reminder', '真实到点提醒：now+70s 到点 → 服务端投递记录出现（去重 1 条）', ok, { eventId: ev && ev.id, fireAt: new Date(fireAt).toISOString(), firstSeenAt: evidence.delivery.firstSeenAt || null, latencySec: found ? Math.round((Date.parse(evidence.delivery.firstSeenAt) - fireAt) / 1000) : null, polls, notification: found, countAfterSecondGet: again });

    // 例程：daily at = 下一分钟（+2s 缓冲）→ 等 tick 执行 → 通知 + 对话消息
    const next = new Date(Date.now() + 65 * 1000 + 8 * 3600e3);
    const at = String(next.getUTCHours()).padStart(2, '0') + ':' + String(next.getUTCMinutes()).padStart(2, '0');
    const rc = await postJson('/api/tomorrow/routines', { title: '投递证据-例程', schedule: { type: 'daily', at }, action: { type: 'message', text: '投递证据-例程提醒' } });
    const routine = rc.body && rc.body.routine;
    tlog('routine-created', { id: routine && routine.id, at, status: rc.status, nextRunAt: routine && routine.nextRunAt });
    let rfound = null; let rpolls = 0; const rstart = Date.now();
    while (Date.now() - rstart < 180000) {
      await sleep(5000); rpolls += 1;
      const n = await getJson('/api/tomorrow/notifications?limit=100');
      rfound = ((n.body && n.body.items) || []).find((it) => it.kind === 'routine' && it.refId === (routine && routine.id));
      if (rfound) { evidence.delivery.routineSeenAt = new Date().toISOString(); evidence.delivery.routinePolls = rpolls; break; }
    }
    const rr = await getJson('/api/tomorrow/routines');
    const rrow = ((rr.body && rr.body.items) || []).find((x) => x.id === (routine && routine.id));
    let msgFound = false;
    try {
      const arr = await allMessages('main');
      msgFound = arr.some((m) => m && m.role === 'assistant' && String(m.text || m.content || '').includes('投递证据-例程提醒'));
    } catch { /* ignore */ }
    const rok = !!rfound && !!rrow && rrow.lastRun && rrow.lastRun.ok === true && msgFound;
    rec('P0-3-routine', '真实到点例程：loopScheduler 到点执行 → lastRun.ok + 通知 1 条 + 主会话消息可见', rok, { routineId: routine && routine.id, at, lastRun: rrow && rrow.lastRun, notification: rfound, messageInMain: msgFound, routinePolls: rpolls, latencySec: rfound ? Math.round((Date.parse(rfound.fireAt) === 0 ? 0 : Date.now() - Date.parse(rfound.fireAt)) / 1000) : null });

    // 错过补发一次：建一条 fireAt 已在过去（now-10min）但尚未记录的提醒 → 下一次 GET 补记；重复 GET 不重复；重启后仍 1 条
    await sleep(1500);
    const s2 = Date.now() - 10 * 60 * 1000 + 5 * 60 * 1000; // start = now-5min → fireAt = start-15min = now-20min（3h 窗口内）
    const mk2 = await postJson('/api/tomorrow/events', { title: '投递证据-错过补发', start: isoLocal(s2), allDay: false, reminders: [15] });
    const ev2 = mk2.body && mk2.body.event;
    await sleep(1000);
    const catch1 = await getJson('/api/tomorrow/notifications?limit=100');
    const c1 = ((catch1.body && catch1.body.items) || []).filter((it) => it.kind === 'reminder' && it.refId === (ev2 && ev2.id));
    await sleep(1500);
    const catch2 = await getJson('/api/tomorrow/notifications?limit=100');
    const c2 = ((catch2.body && catch2.body.items) || []).filter((it) => it.kind === 'reminder' && it.refId === (ev2 && ev2.id));
    evidence.delivery.missedCatchUp = { eventId: ev2 && ev2.id, fireAt: ev2 && ev2.reminders ? new Date(Date.parse(ev2.start) - 15 * 60000).toISOString() : null, firstGet: c1.length, secondGet: c2.length };
    rec('P0-3-missed', '错过补发：fireAt 已过（20 分钟前）且从未记过 → GET 惰性补记 1 条；再 GET 不重复', c1.length === 1 && c2.length === 1, evidence.delivery.missedCatchUp);
    // 重启持久化验证在 evidence 脚本跑完后由外层脚本单独做（restart 后 GET 仍 1 条），此处写标记
    evidence.delivery.restartCheck = { pending: true, reminderEventId: ev && ev.id, missedEventId: ev2 && ev2.id };
  }

  // ══════════ P0-4 历史回执 receipts（消息 GET）══════════
  {
    const arr = await allMessages(CONV);
    const withReceipts = arr.filter((m) => m && m.role === 'assistant' && Array.isArray(m.receipts) && m.receipts.length);
    const kinds = [...new Set(withReceipts.flatMap((m) => m.receipts.map((r) => r.kind)))];
    let oldOk = true;
    try { const all = await getJson('/api/tomorrow/messages?limit=20'); oldOk = all.status === 200; } catch { oldOk = false; }
    evidence.receipts = { messages: arr.length, withReceipts: withReceipts.length, kinds, sample: withReceipts.slice(-2).map((m) => ({ role: m.role, receipts: m.receipts })) };
    rec('P0-4', '历史回执：GET messages 的 assistant 消息带 receipts（event/reminder/routine/artifact/taboo），旧消息读取正常', arr.length > 0 && withReceipts.length > 0 && oldOk, { messages: arr.length, withReceipts: withReceipts.length, kinds, sampleKinds: withReceipts.slice(-3).map((m) => m.receipts.map((r) => r.kind)) });
  }

  // ══════════ P0-6 health work 观测 ══════════
  {
    const h = await getJson('/api/health?detail=1');
    const w = h.body && h.body.work;
    const ok = h.status === 200 && !!w && typeof w === 'object' && ('events' in w) && ('artifacts' in w) && ('pendingExtraction' in w);
    evidence.healthWork = w || null;
    rec('P0-6-health', '/api/health?detail=1 带 work 观测（events/artifacts/routines/…）', ok, { keys: w ? Object.keys(w) : null, sample: w });
  }

  evidence.failures = evidence.cases.filter((c) => !c.ok).map((c) => c.id);
  fs.writeFileSync(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('\n=== round2 evidence: ' + evidence.cases.filter((c) => c.ok).length + '/' + evidence.cases.length + ' pass; failures=' + JSON.stringify(evidence.failures) + ' ===');
  console.log('->', path.relative(ROOT, path.join(OUT, 'evidence.json')));
  process.exitCode = evidence.failures.length ? 1 : 0;
} catch (e) {
  evidence.error = String(e && e.stack || e);
  fs.writeFileSync(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.error('evidence fatal:', e);
  process.exitCode = 2;
}
