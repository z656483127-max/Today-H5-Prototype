// 工作域第二轮 P0-1 / P0-2 / P0-3 回归：时间解析边界（20+ 句式表）、追问闭环（要/提前X/不用/过窗/换话题）、到点投递（记录/去重/补发）。
// 固定 now = 2026-12-14 20:40 +08（= 本机 04:40 PST），全部用隔离 STORE_DATA_DIR；不写生产、不调模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'work-r2-'));
process.env.STORE_DATA_DIR = DIR;
process.env.TOMORROW_CALENDAR_EVENTS = '1';
process.env.REAL_MODEL_ENABLED = '0';
process.env.TOMORROW_AUTHN_ENABLED = '0';
for (const k of ['TOMORROW_WORK_FOLLOWUPS_PATH', 'TOMORROW_WORK_NOTIFICATIONS_PATH', 'TOMORROW_SQLITE_PATH']) delete process.env[k];
process.env.TOMORROW_SQLITE_PATH = path.join(DIR, 'tomorrow.sqlite');
const NOW = Date.parse('2026-12-14T04:40:00-08:00'); // 2026-12-14 20:40 +08

const { parseWorkTime, parseFollowupReply, defaultLeadMinutes } = await import('./workTime.js');
const { routeIntent } = await import('./intentRouter.js');
const wa = await import('./application/workActions.js');
const replyMod = await import('./chat/reply.js');
const se = await import('./application/scheduleEvents.js');
const delivery = await import('./application/workDelivery.js');
const followups = await import('./workFollowupStore.js');
const routines = await import('./routines/service.js');
const { listNotifications } = await import('./workDeliveryStore.js');

function withNow(ms, fn) { const real = Date.now; Date.now = () => ms; try { return fn(); } finally { Date.now = real; } }
let seq = 0;
const uid = (p) => p + '-' + (++seq) + '-' + Math.random().toString(36).slice(2, 6);

test('P0-2 时间解析：下个月/明年/下下周/周末/区间/period 边界（20+ 句式）', () => {
  const cases = [
    // [输入, 期望]
    ['下个月5号上午9点体检', { ok: true, kind: 'event', title: '体检', start: '2027-01-05T09:00:00+08:00', allDay: false }],
    ['下下个月1号开会', { ok: true, kind: 'event', title: '开会', start: '2027-02-01T00:00:00+08:00', allDay: true }],
    ['明年1月5日上午9点体检', { ok: true, kind: 'event', title: '体检', start: '2027-01-05T09:00:00+08:00', allDay: false }],
    ['后年3月2日体检', { ok: true, kind: 'event', title: '体检', start: '2028-03-02T00:00:00+08:00', allDay: true }],
    ['下下周一九点开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-28T09:00:00+08:00', allDay: false }],
    ['周五下午3点开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-18T15:00:00+08:00', allDay: false }],
    ['这周五9点开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-18T09:00:00+08:00', allDay: false }],
    ['周末去爬山', { ok: true, kind: 'event', title: '爬山', start: '2026-12-19T00:00:00+08:00', allDay: true }],
    ['这周末去爬山', { ok: true, kind: 'event', title: '爬山', start: '2026-12-19T00:00:00+08:00', allDay: true }],
    ['下周末去爬山', { ok: true, kind: 'event', title: '爬山', start: '2026-12-26T00:00:00+08:00', allDay: true }],
    ['明天9点15分开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-15T09:15:00+08:00', allDay: false }],
    ['明天9点一刻开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-15T09:15:00+08:00', allDay: false }],
    ['明天9点三刻开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-15T09:45:00+08:00', allDay: false }],
    ['今晚八点和老王吃饭', { ok: true, kind: 'event', title: '老王吃饭', start: '2026-12-14T20:00:00+08:00', allDay: false }],
    ['明早7点半上课', { ok: true, kind: 'event', title: '上课', start: '2026-12-15T07:30:00+08:00', allDay: false }],
    ['明天中午跟老张吃饭', { ok: true, kind: 'event', title: '老张吃饭', start: '2026-12-15T12:00:00+08:00', allDay: false }],
    ['明天晚上7点开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-15T19:00:00+08:00', allDay: false }],
    ['每天9点提醒我上课', { ok: true, kind: 'routine', title: '上课', at: '09:00' }],
    ['每周一9点提醒我开周会', { ok: true, kind: 'routine', title: '开周会', at: '09:00' }],
    ['明天上午9点到10点开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-15T09:00:00+08:00', end: '2026-12-15T02:00:00.000Z', allDay: false }],
    ['明天9点到10点开会', { ok: true, kind: 'event', title: '开会', start: '2026-12-15T09:00:00+08:00', end: '2026-12-15T02:00:00.000Z', allDay: false }],
    ['今天下午3点到5点培训', { ok: true, kind: 'event', title: '培训', start: '2026-12-14T15:00:00+08:00', end: '2026-12-14T09:00:00.000Z', allDay: false }],
    ['明天下午2点到4点培训', { ok: true, kind: 'event', title: '培训', start: '2026-12-15T14:00:00+08:00', end: '2026-12-15T08:00:00.000Z', allDay: false }],
    ['明天9点提醒我交报告', { ok: true, kind: 'event', title: '交报告', start: '2026-12-15T09:00:00+08:00', rem: [0] }],
    ['明天9点提醒我上课，提前15分钟提醒我', { ok: true, kind: 'event', title: '上课', start: '2026-12-15T09:00:00+08:00', rem: [15] }],
    ['昨天9点上课', { ok: false, reason: 'past' }],
    ['前天9点开会', { ok: false, reason: 'past' }],
    ['大前天9点开会', { ok: false, reason: 'past' }],
    ['上周五9点开会', { ok: false, reason: 'past' }],
    ['上个月5号开会', { ok: false, reason: 'past' }],
    ['去年12月1日开会', { ok: false, reason: 'past' }],
    ['每两周周五9点提醒我', { ok: false, reason: 'unsupported_recurrence' }],
    ['每小时提醒我喝水', { ok: false, reason: 'unsupported_recurrence' }],
    ['9点到10点开会', { ok: false, reason: 'no_date' }],
    ['9点半提醒我', { ok: false, reason: 'no_date' }],
    ['8点半提醒我', { ok: false, reason: 'no_date' }],
  ];
  for (const [text, exp] of cases) {
    const w = parseWorkTime(text, { nowMs: NOW });
    assert.equal(w.ok, exp.ok, text + ' → ' + JSON.stringify(w));
    if (!exp.ok) { assert.equal(w.reason, exp.reason, text); continue; }
    assert.equal(w.kind, exp.kind, text);
    if (exp.title !== undefined) assert.equal(w.title, exp.title, text + ' title');
    if (exp.start !== undefined) assert.equal(w.start, exp.start, text + ' start');
    if (exp.end !== undefined) assert.equal(w.end, exp.end, text + ' end');
    if (exp.allDay !== undefined) assert.equal(w.allDay, exp.allDay, text + ' allDay');
    if (exp.at !== undefined) assert.equal(w.repeat.at, exp.at, text + ' at');
    if (exp.rem !== undefined) assert.deepEqual(w.reminders.map((r) => r.minutesBefore), exp.rem, text + ' reminders');
  }
  // 过去时的人话时间（给回执说明用）
  const past = parseWorkTime('昨天9点上课', { nowMs: NOW });
  assert.equal(past.past.start, '2026-12-13T09:00:00+08:00');
  assert.match(past.past.humanWhen, /12月13日（周日） 9:00/);
});

test('P0-2 路由：7 个实测缺口 + 20 句式表（intent/reasonCode 期望）', () => {
  const rows = [
    ['下个月5号上午9点体检', 'event', 'ak7-event-time'],
    ['明年1月5日上午9点体检', 'event', 'ak7-event-time'],
    ['每两周周五9点提醒我', 'routine', 'ak7-routine-unsupported'],
    ['每小时提醒我喝水', 'routine', 'ak7-routine-unsupported'],
    ['昨天9点上课', 'chat', 'ak7-past-time'],
    ['前天9点开会', 'chat', 'ak7-past-time'],
    ['上周五9点开会', 'chat', 'ak7-past-time'],
    ['提前15分钟提醒我', 'task', 'ak7-task-explicit'], // 无 pending 时的裸句（有 pending 时由追问闭环接管，见下）
    ['明天9点提醒我交报告', 'event', 'ak7-event-reminder'],
    ['明天9点到10点开会', 'event', 'ak7-event-time'],
    ['9点到10点开会', 'chat', 'ak7-ask-date'],
    ['9点半提醒我', 'chat', 'ak7-ask-date'],
    ['8点半提醒我', 'chat', 'ak7-ask-date'],
    ['下午三点有会', 'task', 'ak7-task-time-action'],
    ['明天要交报告', 'task', 'ak7-task-time-action'],
    ['明天下午三点提醒我开会', 'event', 'ak7-event-reminder'],
    ['明天8点半提醒我上课', 'event', 'ak7-event-reminder'],
    ['以后每天9点提醒我上课', 'routine', 'ak7-routine-create'],
    ['每周一9点提醒我开周会', 'routine', 'ak7-routine-create'],
    ['周末去爬山', 'event', 'ak7-event-time'],
    ['下下周一九点开会', 'event', 'ak7-event-time'],
    ['建个任务：明天开会', 'task', 'ak7-task-explicit'],
    ['把评审拆成待办', 'chat', 'ak7-chat-fallback'],
    ['明天下午三点开会', 'event', 'ak7-event-time'],
    ['今晚聚餐', 'event', 'ak7-event-time'],
    ['明天中午跟老张吃饭', 'event', 'ak7-event-time'],
    ['我明天9点上课', 'event', 'ak7-event-time'],
    ['明天是不是要开会', 'chat', 'ak7-chat-fallback'],
    ['昨天开会说了什么', 'chat', 'ak7-chat-fallback'],
    ['取消明天的面试', 'chat', 'ak7-chat-fallback'],
  ];
  withNow(NOW, () => {
    for (const [text, intent, code] of rows) {
      const r = routeIntent(text);
      assert.equal(r.intent, intent, text + ' intent → ' + r.reasonCode);
      assert.equal(r.reasonCode, code, text + ' reasonCode → ' + r.intent);
    }
    const ask = routeIntent('9点到10点开会');
    assert.equal(ask.decision, 'ask');
    assert.ok(Array.isArray(ask.asks) && ask.asks.length === 1 && /哪天/.test(ask.asks[0]));
  });
});

const mkReply = (text, ctx) => withNow(NOW, () => replyMod.prepareReply({
  history: [{ role: 'user', content: text }], noTools: true,
  toolContext: ctx || { runWorkAction: async (a) => (a.kind === 'followup' ? wa.applyFollowupReply({ actor: a.actor, ...a, nowMs: NOW }) : a.kind === 'event' ? wa.performEvent({ actor: a.actor, ...a, nowMs: NOW }) : a.kind === 'past' ? wa.performPast({ ...a, nowMs: NOW }) : wa.performWorkAction({ actor: a.actor, ...a, nowMs: NOW })) },
  workMeta: { actor: ctx ? ctx.actor || 'u1' : 'u1', conversationId: ctx ? ctx.conv || 'c1' : 'c1', turnId: 't' },
}));
const actorCtx = (actor, conv) => ({ actor, conv });
async function runReply(text, actor = 'u-fu-' + Math.random().toString(36).slice(2, 7), conv = 'c1') {
  const r = mkReply(text, { ...actorCtx(actor, conv), runWorkAction: async (a) => (a.kind === 'followup' ? wa.applyFollowupReply({ actor, ...a, nowMs: NOW }) : a.kind === 'event' ? wa.performEvent({ actor, ...a, nowMs: NOW }) : a.kind === 'past' ? wa.performPast({ ...a, nowMs: NOW }) : a.kind === 'clarify' ? { ok: true, receiptText: a.question } : wa.performWorkAction({ actor, ...a, nowMs: NOW })) });
  let out = null;
  if (r.workAction) {
    const a = r.workAction;
    out = a.kind === 'clarify' ? { ok: true, receiptText: a.question } : a.kind === 'followup' ? await wa.applyFollowupReply({ actor, ...a, nowMs: NOW }) : a.kind === 'event' ? wa.performEvent({ actor, ...a, nowMs: NOW }) : a.kind === 'past' ? wa.performPast({ ...a, nowMs: NOW }) : await wa.performWorkAction({ actor, ...a, nowMs: NOW });
  }
  return { r, out };
}

test('P0-1 追问闭环：要 → 提前15分钟 + reminder 事件 + 不新建事件 + 幂等；重复「要」不劫持', async () => {
  const actor = 'u-fu-a';
  const ev1 = wa.performEvent({ actor, text: '我明天9点上课', nowMs: NOW, conversationId: 'c1', turnId: 't1' });
  assert.equal(ev1.ok, true);
  assert.match(ev1.receiptText, /要提前提醒吗/);
  assert.ok(followups.getPendingFollowup(actor, 'c1', NOW));
  const before = se.listEventsFor(actor, { limit: 50 }).body.items.length;
  const { r, out } = await runReply('要', actor, 'c1');
  assert.equal(r.model.requestMode, 'rule');
  assert.equal(r.workAction.kind, 'followup');
  assert.equal(r.intent.decision, 'followup');
  assert.equal(out.ok, true);
  assert.match(out.receiptText, /已设提醒：提前 15 分钟（12月15日（周二） 8:45） 上课/);
  assert.deepEqual((out.events || []).map((e) => e.event), ['reminder.created']);
  const after = se.listEventsFor(actor, { limit: 50 }).body.items.length;
  assert.equal(after, before, '不新建第二个事件');
  const evNow = se.getEventFor(actor, ev1.event.id).body.event;
  assert.deepEqual(evNow.reminders, [15]);
  assert.equal(followups.getPendingFollowup(actor, 'c1', NOW), null, '成功后清 pending');
  // 重复「要」= 普通聊天，不当确认、不叠加提醒
  const { r: r2 } = await runReply('要', actor, 'c1');
  assert.notEqual(r2.model.requestMode, 'rule');
  assert.equal(r2.workAction, undefined);
  assert.deepEqual(se.getEventFor(actor, ev1.event.id).body.event.reminders, [15]);
});

test('P0-1 提前量：提前15分钟/半小时/1小时/8点半提醒我 → 按事件 start 反推；不落到 task、不建任务', async () => {
  const titles = ['体检', '评审', '面试', '答辩', '路演', '试讲'];
  const sayList = [['提前15分钟提醒我', 15], ['提前半小时提醒我', 30], ['提前1小时提醒我', 60], ['8点半提醒我', 30], ['提前15分钟', 15], ['好的，提前20分钟', 20]];
  for (let i = 0; i < sayList.length; i++) {
    const [say, want] = sayList[i];
    const actor = 'u-lead-' + want + '-' + i;
    const ev = wa.performEvent({ actor, text: '明天9点' + titles[i], nowMs: NOW, conversationId: 'c1', turnId: 't' });
    assert.equal(ev.ok, true);
    const { r, out } = await runReply(say, actor, 'c1');
    assert.equal(r.intent.intent, 'chat', say);
    assert.equal(r.workAction.kind, 'followup', say + ' 走追问闭环');
    assert.equal(r.intent.reasonCode.startsWith('ak7-followup-'), true, say);
    assert.equal(out.ok, true, say + ' → ' + JSON.stringify(out).slice(0, 160));
    assert.equal(out.event.reminders[0], want, say);
    assert.equal(out.event.id, ev.event.id, say + ' 改的是同一个事件');
  }
});

test('P0-1 不用/不要/算了 → 不设提醒；无关话清 pending 不劫持；TTL 过窗失效；非法提前量追问', async () => {
  const actor = 'u-decline';
  const ev = wa.performEvent({ actor, text: '明天10点复诊', nowMs: NOW, conversationId: 'c1', turnId: 't' });
  const { out } = await runReply('不用', actor, 'c1');
  assert.equal(out.ok, true);
  assert.equal(out.receiptText, '好，不设提醒。');
  assert.deepEqual(se.getEventFor(actor, ev.event.id).body.event.reminders, []);
  assert.equal(followups.getPendingFollowup(actor, 'c1', NOW), null);

  // 无关话 → 清 pending，正常走原路由
  const ev2 = wa.performEvent({ actor, text: '明天下午3点复诊', nowMs: NOW, conversationId: 'c1', turnId: 't2' });
  assert.ok(followups.getPendingFollowup(actor, 'c1', NOW));
  const { r: unrelated } = await runReply('今天天气怎么样', actor, 'c1');
  assert.equal(unrelated.intent.reasonCode, 'ak7-chat-fallback');
  assert.notEqual(unrelated.model.requestMode, 'rule');
  assert.equal(followups.getPendingFollowup(actor, 'c1', NOW), null, '无关话清掉 pending');
  const { r: late } = await runReply('要', actor, 'c1');
  assert.notEqual(late.model.requestMode, 'rule', '清掉后「要」不再被劫持');
  // 无关话没建/改任何事件：第二个事件（复诊）保持无提醒
  assert.deepEqual(se.getEventFor(actor, ev2.event.id).body.event.reminders, []);

  // TTL 过窗：直接构造已过期 pending → getPendingFollowup 返回 null 且清掉
  const ev3 = wa.performEvent({ actor, text: '明天下午4点复诊', nowMs: NOW, conversationId: 'c2', turnId: 't3' });
  followups.savePendingFollowup({ actor, conversationId: 'c2', eventId: ev3.event.id, title: ev3.event.title, start: ev3.event.start, nowMs: NOW - 11 * 60 * 1000, ttlMs: 10 * 60 * 1000 });
  assert.equal(followups.getPendingFollowup(actor, 'c2', NOW), null, '超过 10 分钟 → 过窗');
  const expired = mkReply('要', { actor, conv: 'c2', runWorkAction: async () => ({ ok: true }) });
  assert.notEqual(expired.model.requestMode, 'rule');

  // 非法提前量（早于现在）→ 追问，不清 pending、不改事件
  const ev4 = wa.performEvent({ actor, text: '明天11点复诊', nowMs: NOW, conversationId: 'c3', turnId: 't4' });
  followups.savePendingFollowup({ actor, conversationId: 'c3', eventId: ev4.event.id, title: ev4.event.title, start: ev4.event.start, nowMs: NOW, ttlMs: 10 * 60 * 1000 });
  const { r: bad, out: badOut } = await runReply('提前99小时提醒我', actor, 'c3');
  assert.equal(bad.workAction.kind, 'followup');
  assert.equal(badOut.ok, false);
  assert.match(badOut.message, /早于现在|提前量/);
  assert.ok(followups.getPendingFollowup(actor, 'c3', NOW), '非法提前量保留 pending 可重答');
  assert.deepEqual(se.getEventFor(actor, ev4.event.id).body.event.reminders, []);
});

test('P0-1 已有提醒的日程（adjust 模式）：提前15分钟 → 改成提前15；「要/好的」不劫持；重复设提醒不叠加', async () => {
  const actor = 'u-adjust';
  const ev = wa.performEvent({ actor, text: '明天9点提醒我交报告', nowMs: NOW, conversationId: 'c1', turnId: 't' });
  assert.equal(ev.ok, true);
  assert.deepEqual(ev.event.reminders, [0]);
  // 「要」不被劫持（这是普通回应，不确认改提醒）
  const { r: chatR } = await runReply('要', actor, 'c1');
  assert.notEqual(chatR.model.requestMode, 'rule');
  // 「提前15分钟提醒我」→ 把 reminders 从 [0] 改成 [15]，仍同一个事件
  const before = se.listEventsFor(actor, { limit: 50 }).body.items.length;
  const { r, out } = await runReply('提前15分钟提醒我', actor, 'c1');
  assert.equal(r.workAction.kind, 'followup');
  assert.equal(out.ok, true);
  assert.deepEqual(out.event.reminders, [15]);
  assert.equal(out.event.id, ev.event.id);
  assert.equal(se.listEventsFor(actor, { limit: 50 }).body.items.length, before, '不新建事件');
  // 幂等：同事件同提醒重复确认 → duplicate=true、reminders 仍 1 条
  followups.savePendingFollowup({ actor, conversationId: 'c1', eventId: ev.event.id, title: ev.event.title, start: ev.event.start, nowMs: NOW, ttlMs: 10 * 60 * 1000, mode: 'ask' });
  const again = wa.applyFollowupReply({ actor, text: '要', followup: { kind: 'affirm' }, eventId: ev.event.id, conversationId: 'c1', nowMs: NOW });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.match(again.receiptText, /已经设好了|重复确认不会叠加/);
  assert.deepEqual(se.getEventFor(actor, ev.event.id).body.event.reminders, [15]);
});

test('P0-3 到点投递：提醒记录/去重/错过补发一次/已读；例程到点也记通知', () => {
  const actor = 'u-deliver-' + Math.random().toString(36).slice(2, 6);
  const NOWD = Date.parse('2026-12-20T04:40:00-08:00'); // 2026-12-20 20:40 +08 → 明天=12-21（避开其它用例的事件时间）
  {
    const ev = wa.performEvent({ actor, text: '明天9点提醒我上课', nowMs: NOWD, conversationId: 'c1' });
    assert.equal(ev.ok, true);
    assert.equal(ev.event.start, '2026-12-21T01:00:00.000Z');
    // 还没到点（08:59:59）→ 0 条
    const early = delivery.collectDueDeliveries(actor, { nowMs: Date.parse('2026-12-21T08:59:59+08:00') });
    assert.equal(early.added, 0, '未到点不投递');
    // 到点（09:00:02，准点提醒）→ 记 1 条 reminder
    const at = Date.parse('2026-12-21T09:00:02+08:00');
    const first = delivery.collectDueDeliveries(actor, { nowMs: at });
    const mine = first.items.filter((x) => x.refId === ev.event.id);
    assert.equal(mine.length, 1, '到点记 1 条 reminder');
    assert.equal(mine[0].kind, 'reminder');
    assert.equal(mine[0].fireAt, '2026-12-21T01:00:00.000Z'); // 09:00 +08
    assert.match(mine[0].text, /到点提醒/);
    // 再拉一次 → 不重复（去重）
    const second = delivery.collectDueDeliveries(actor, { nowMs: at + 30000 });
    assert.equal(second.items.filter((x) => x.refId === ev.event.id).length, 0, '重复拉取不重复记');
    // 列表：我们的事件 1 条、未读≥1；标记已读后 unread 0
    let listed = listNotifications(actor, { limit: 200 });
    assert.equal(listed.items.filter((x) => x.refId === ev.event.id).length, 1);
    assert.ok(listed.unread >= 1);
    delivery.markSeenForActor(actor, null);
    listed = listNotifications(actor, { limit: 200 });
    assert.equal(listed.unread, 0);
    // 重启/错过补发：停机到 09:30 才拉（仍在 3h 窗口内）→ 不重复
    const missed = delivery.collectDueDeliveries(actor, { nowMs: Date.parse('2026-12-21T09:30:00+08:00') });
    assert.equal(missed.items.filter((x) => x.refId === ev.event.id).length, 0);
    assert.equal(listNotifications(actor, { limit: 200 }).items.filter((x) => x.refId === ev.event.id).length, 1);
  }
  // 例程：每天 09:00 建例程 → tick 到点执行（lastRun）→ 通知记 1 条（message 类带提醒文案）
  const actor2 = 'u-deliver-routine-' + Math.random().toString(36).slice(2, 6);
  const created = routines.createRoutine(actor2, { title: '晨会提醒', schedule: { type: 'daily', at: '09:00' }, action: { type: 'message', text: '晨会提醒' } });
  assert.equal(created.status, 200);
  const routineId = created.body.routine.id;
  const nextRunMs = Date.parse(created.body.routine.nextRunAt);
  const tick = routines.tickRoutines({ actor: actor2, now: nextRunMs + 30 * 1000 });
  assert.equal(tick.status, 200);
  assert.equal(tick.body.totals.executed, 1, '例程到点执行一次');
  const d1 = delivery.collectDueDeliveries(actor2, { nowMs: nextRunMs + 60 * 1000 });
  const r1 = d1.items.filter((x) => x.kind === 'routine' && x.refId === routineId);
  assert.equal(r1.length, 1);
  assert.equal(r1[0].text, '晨会提醒');
  const d2 = delivery.collectDueDeliveries(actor2, { nowMs: nextRunMs + 120 * 1000 });
  assert.equal(d2.items.filter((x) => x.kind === 'routine' && x.refId === routineId).length, 0, '同一次例程不重复记');
  // 全量 tick 至少不报错
  const all = delivery.runWorkDeliveryTick({ now: nextRunMs + 180 * 1000, actors: [actor, actor2] });
  assert.equal(all.ok, true);
  assert.equal(all.owners, 2);
});

test('P0-2/P0-1 规则路径回执：past/ask-date/unsupported/区间 end 都走确定性文案（不调模型）', async () => {
  for (const [text, re] of [
    ['昨天9点上课', /已经是过去的时间了.*12月13日（周日） 9:00 上课/],
    ['9点到10点开会', /没说是哪天、几点到几点/],
    ['9点半提醒我', /没说是哪天/],
    ['每两周周五9点提醒我', /「每两周」这种间隔的定时任务暂不支持/],
    ['每小时提醒我喝水', /「每小时」这种间隔的定时任务暂不支持/],
  ]) {
    const actor = 'u-rule-' + Math.random().toString(36).slice(2, 6);
    const before = se.listEventsFor(actor, { limit: 20 }).body.items.length;
    const { r, out } = await runReply(text, actor, 'c1');
    assert.equal(r.model.requestMode, 'rule', text + ' 应走规则模式');
    assert.ok(out && out.receiptText || out && out.message, text + ' 有确定性文案');
    assert.match(String(out.receiptText || out.message), re, text);
    if (/昨天|每两周|每小时/.test(text)) {
      assert.equal(se.listEventsFor(actor, { limit: 20 }).body.items.length, before, text + ' 不建事件');
    }
  }
  // 区间回执带结束时间，不再静默丢 end
  const actor = 'u-range';
  const ev = wa.performEvent({ actor, text: '明天9点到10点开会', nowMs: NOW });
  assert.equal(ev.ok, true);
  assert.equal(ev.event.end, '2026-12-15T02:00:00.000Z');
  assert.match(ev.receiptText, /9:00–10:00/);
});

test('P0-1 解析纯函数：followup 同意/拒绝/提前量/钟点/非法', () => {
  const start = '2026-12-15T09:00:00+08:00';
  assert.equal(parseFollowupReply('要', { nowMs: NOW, eventStart: start }).kind, 'affirm');
  assert.equal(parseFollowupReply('好的', { nowMs: NOW, eventStart: start }).kind, 'affirm');
  assert.equal(parseFollowupReply('行', { nowMs: NOW, eventStart: start }).kind, 'affirm');
  assert.equal(parseFollowupReply('嗯嗯', { nowMs: NOW, eventStart: start }).kind, 'affirm');
  assert.equal(parseFollowupReply('不用', { nowMs: NOW, eventStart: start }).kind, 'decline');
  assert.equal(parseFollowupReply('算了', { nowMs: NOW, eventStart: start }).kind, 'decline');
  assert.equal(parseFollowupReply('提前15分钟提醒我', { nowMs: NOW, eventStart: start }).minutesBefore, 15);
  assert.equal(parseFollowupReply('提前半小时', { nowMs: NOW, eventStart: start }).minutesBefore, 30);
  assert.equal(parseFollowupReply('提前1小时提醒我', { nowMs: NOW, eventStart: start }).minutesBefore, 60);
  assert.equal(parseFollowupReply('8点半提醒我', { nowMs: NOW, eventStart: start }).minutesBefore, 30);
  assert.equal(parseFollowupReply('9点提醒我', { nowMs: NOW, eventStart: start }).minutesBefore, 0);
  assert.equal(parseFollowupReply('10点提醒我', { nowMs: NOW, eventStart: start }).kind, 'invalid');
  assert.equal(parseFollowupReply('明天9点提醒我上课', { nowMs: NOW, eventStart: start }), null);
  assert.equal(parseFollowupReply('帮我查一下天气', { nowMs: NOW, eventStart: start }), null);
  assert.equal(defaultLeadMinutes(start, { nowMs: NOW }), 15);
  assert.equal(defaultLeadMinutes('2026-12-14T20:50:00+08:00', { nowMs: NOW }), 0);
});

test.after(() => { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* Windows lock */ } });
