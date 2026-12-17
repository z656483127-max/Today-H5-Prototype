// 任务卡 20261217-03：提醒创建后的「后续误否认」。
// 现象：规则链路建好提醒（回执 + 落库），下一轮他只回「嗯。」，模型看不到任何工具调用记录，
// 道歉改口「没能真的建上，不会响」。根因：下一轮模型副本里只有上一条自然语言，没有权威状态；
// 任务清单引导还让它拿「任务清单里有没有」判断提醒在不在（规则链路建的是日程提醒，本来就不在任务清单里）。
// 守住：
//   ① 带回执的助手消息在模型副本里补一行系统执行记录，日程/提醒按真实存储核对：还在 / 已删除 / 查不到 / 这次没读到；
//   ② 提醒时间到没到、站内提醒有没有生成如实写；手机推送送没送达明说看不到（不编「已经响了」）；
//   ③ 真实创建失败没有回执 → 不补记录，失败原文照旧；落库消息/前端显示不变；
//   ④ 跨对话：任务清单之外再给一份系统日程表里的提醒（删了的不在里面）；读不了就不注入，不断言在或不在。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-status-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dir,
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dir, 'work-notifications.json'),
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
});

const { receiptStatusNote, receiptNotesFor, reminderContextText, RECEIPT_NOTE_HEAD, REMINDER_CONTEXT_HEAD } = await import('./chat/receiptStatus.js');
const { insertScheduleEvent, softDeleteScheduleEvent, scheduleEventState } = await import('./calendar/eventStore.js');
const { recordNotifications } = await import('./workDeliveryStore.js');
const { createMessageStore } = await import('./messageStore.js');
const { openChatTurn } = await import('./chat/turn.js');
const { taskContextText } = await import('./chat/context.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const T0 = Date.parse('2026-12-17T09:42:09.574Z');
const FIRE = '2026-12-17T09:42:19.573Z';
const receipt = (eventId, extra = {}) => [{ kind: 'reminder', eventId, title: '重复', minutesBefore: 0, fireAt: FIRE, ...extra }];
const activeEvent = (over = {}) => ({ state: 'active', event: { id: 'cal-1', title: '重复', start: FIRE, reminders: [0], recurring: false, ...over } });
const deps = (found, notifications = []) => ({ readEvent: () => found, readNotifications: () => notifications });
const DENIAL = /没建成|没能真的建上|不会响/;

test('还在 + 还没到点：说已经建好、几点提醒、还没到点；不说没建成', () => {
  const note = receiptStatusNote('a', receipt('cal-1'), { nowMs: T0 + 2000, deps: deps(activeEvent()) });
  assert.ok(note.startsWith(RECEIPT_NOTE_HEAD));
  assert.match(note, /提醒「重复」已经建好，记录还在，.*17:42:19 提醒，还没到点/);
  assert.match(note, /别说没建成或不会响/);
  assert.doesNotMatch(note.replace(/别说没建成或不会响/, ''), DENIAL);
});

test('还在 + 已过点（用户回「嗯。」时）：时间已过、站内提醒生成与否如实写；推送送没送达明说看不到', () => {
  const past = receiptStatusNote('a', receipt('cal-1'), { nowMs: Date.parse('2026-12-17T09:42:42.418Z'), deps: deps(activeEvent()) });
  assert.match(past, /提醒时间 .*17:42:19 已过，站内提醒还没有生成记录；手机推送有没有送达这里看不到/);
  assert.match(past, /提醒时间已过就别说「等它响」「到点会提醒」，记录里没说送达也别说已经响了或已送达/);
  const delivered = receiptStatusNote('a', receipt('cal-1'), {
    nowMs: Date.parse('2026-12-17T09:43:00Z'),
    deps: deps(activeEvent(), [{ kind: 'reminder', refId: 'cal-1', fireAt: FIRE }]),
  });
  assert.match(delivered, /站内提醒已生成；手机推送有没有送达这里看不到/);
  assert.doesNotMatch(delivered, /已经响了。|推送成功/);
});

test('已删除 / 查不到 / 这次没读到：分别如实说，不把删掉的说成还有效，也不反向编造失败', () => {
  const deleted = receiptStatusNote('a', receipt('cal-1'), { nowMs: T0, deps: deps({ state: 'deleted', event: activeEvent().event }) });
  assert.match(deleted, /当时建好了，后来已删除.*现在不再有效/);
  assert.match(deleted, /之前说「建好了\/还在」时是对的，不算说错/);
  assert.match(deleted, /他没让你重建就别自己重建/);
  const missing = receiptStatusNote('a', receipt('cal-1'), { nowMs: T0, deps: deps({ state: 'missing', event: null }) });
  assert.match(missing, /现在查不到这条记录，别说它还有效/);
  const unknown = receiptStatusNote('a', receipt('cal-1'), { nowMs: T0, deps: { readEvent: () => { throw new Error('db down'); }, readNotifications: () => [] } });
  assert.match(unknown, /当时已经建好（有系统回执），现在的状态这次没读到/);
  assert.doesNotMatch(unknown, /没建成。|查不到这条记录/);
});

test('改过时间：按存储里的现状说（不是回执里的旧时间）；重复日程不推算到点', () => {
  const moved = receiptStatusNote('a', receipt('cal-1'), { nowMs: T0, deps: deps(activeEvent({ start: '2026-12-17T12:00:00.000Z' })) });
  assert.match(moved, /20:00 提醒，还没到点/);
  const rec = receiptStatusNote('a', receipt('cal-1'), { nowMs: T0, deps: deps(activeEvent({ recurring: true })) });
  assert.match(rec, /是重复日程，记录还在/);
});

test('其它回执：例程/产物/记忆只说「当时已执行（有回执）」；没有回执（真实失败）→ 不补记录', () => {
  const note = receiptStatusNote('a', [
    { kind: 'routine', routineId: 'r1', title: '吃药' },
    { kind: 'artifact', hash: 'h', title: '周报', kind2: 'document' },
    { kind: 'memory', text: '对花生过敏' },
    { kind: 'memory', text: '住杭州' },
  ], { nowMs: T0, deps: deps(null) });
  assert.match(note, /定时任务「吃药」当时已经建好/);
  assert.match(note, /文件「周报」当时已经生成/);
  assert.equal(note.split('记忆当时已经写入').length, 2, '记忆只说一次');
  assert.doesNotMatch(note, /对花生过敏/, '不复述记忆原文');
  assert.equal(receiptStatusNote('a', [], { deps: deps(null) }), '');
  assert.equal(receiptStatusNote('a', null, { deps: deps(null) }), '');
});

test('live=false（更早的消息）：不读存储，只说当时已执行', () => {
  let reads = 0;
  const note = receiptStatusNote('a', receipt('cal-1'), { live: false, deps: { readEvent: () => { reads++; return null; }, readNotifications: () => [] } });
  assert.equal(reads, 0);
  assert.match(note, /提醒「重复」当时已经建好（有系统回执）/);
  const items = Array.from({ length: 10 }, (_, i) => ({ id: 'm' + i, role: 'assistant', receipts: receipt('cal-' + i) }));
  let live = 0;
  const notes = receiptNotesFor('a', items, { nowMs: T0, deps: { readEvent: () => { live++; return activeEvent(); }, readNotifications: () => [] } });
  assert.equal(notes.size, 10);
  assert.equal(live, 8, '只核对最近 8 条');
  assert.match(notes.get('m0'), /当时已经建好（有系统回执）/, '最旧的不读库');
  assert.match(notes.get('m9'), /记录还在/);
});

test('真实存储端到端：建提醒 → 下一轮「嗯。」的模型副本里带权威记录；删掉后变成已删除；落库消息不变', () => {
  const actor = 'own-receipt-e2e';
  const conv = 'side-clean';
  const ev = insertScheduleEvent(actor, { title: '重复', start: new Date(Date.now() + 10_000).toISOString(), reminders: [0], sourceKind: 'chat' });
  const eventId = ev.id || (ev.event && ev.event.id);
  assert.ok(eventId, JSON.stringify(ev));
  const fireAt = scheduleEventState(actor, eventId).event.start;

  const t1 = openChatTurn({ actor, conversationId: conv, turnId: 'turn-r1', text: '10秒后提醒我重复', signal: new AbortController().signal });
  assert.equal(t1.ok, true, JSON.stringify(t1));
  const RECEIPT_TEXT = '已设提醒：今天 17:42:19 重复。（12月17日（周四） 17:42:19）';
  assert.equal(t1.saveReply(RECEIPT_TEXT, 'rule', null, [{ kind: 'reminder', eventId, title: '重复', minutesBefore: 0, fireAt }]).ok, true);
  t1.release();

  const t2 = openChatTurn({ actor, conversationId: conv, turnId: 'turn-r2', text: '嗯。', signal: new AbortController().signal });
  assert.equal(t2.ok, true);
  const assistant = t2.history.find((m) => m.role === 'assistant');
  assert.ok(assistant.content.includes(RECEIPT_TEXT));
  assert.match(assistant.content, /〔系统执行记录（只给你看，不是他说的）：提醒「重复」已经建好，记录还在/);
  assert.equal(t2.history.at(-1).content, '嗯。');
  t2.saveReply('嗯。', 'real');
  t2.release();
  const stored = createMessageStore().list({ actor, conversationId: conv, limit: 10 }).items.find((m) => m.id === 'assistant-turn-r1');
  assert.equal(stored.text, RECEIPT_TEXT, '落库原文不变（记录只进模型副本）');

  assert.equal(softDeleteScheduleEvent(actor, eventId).ok, true);
  const t3 = openChatTurn({ actor, conversationId: conv, turnId: 'turn-r3', text: '提醒还在吗', signal: new AbortController().signal });
  const after = t3.history.find((m) => m.role === 'assistant' && m.content.includes(RECEIPT_TEXT));
  assert.match(after.content, /后来已删除.*现在不再有效/);
  t3.release();
});

test('真实创建失败：助手消息没有回执 → 模型副本不补任何执行记录', () => {
  const actor = 'own-receipt-fail';
  const t1 = openChatTurn({ actor, conversationId: 'side-f', turnId: 'turn-f1', text: '10秒后提醒我重复', signal: new AbortController().signal });
  t1.saveReply('这类事目前没接通，稍后再试。', 'rule', null, null);
  t1.release();
  const t2 = openChatTurn({ actor, conversationId: 'side-f', turnId: 'turn-f2', text: '嗯。', signal: new AbortController().signal });
  const assistant = t2.history.find((m) => m.role === 'assistant');
  assert.equal(assistant.content.includes('系统执行记录'), false);
  assert.match(assistant.content, /没接通/);
  t2.release();
});

test('跨对话提醒清单：未到点的全列，已过点只列最近几条，删掉的不在；读不了 → null', () => {
  const now = Date.parse('2026-12-17T10:00:00Z');
  const ev = (id, title, startIso, extra = {}) => ({ id, title, start: startIso, reminders: [0], recurring: false, ...extra });
  const text = reminderContextText('a', { nowMs: now, deps: { listEvents: () => [
    ev('1', '拿快递', '2026-12-17T12:00:00.000Z'),
    ev('2', '重复', '2026-12-17T09:42:19.573Z'),
    ev('3', '开会', '2026-12-18T01:00:00.000Z'),
    ev('4', '很久以前', '2026-12-15T01:00:00.000Z'),
    ev('5', '吃药', '2026-12-17T01:00:00.000Z', { recurring: true }),
    { id: '6', title: '没提醒的日程', start: '2026-12-17T12:00:00.000Z', reminders: [], recurring: false },
  ] } });
  assert.ok(text.startsWith(REMINDER_CONTEXT_HEAD));
  const lines = text.split('\n');
  assert.match(lines[1], /^- 拿快递：.*20:00 提醒，还没到点$/);
  assert.match(lines[2], /^- 开会：.*09:00 提醒，还没到点$/);
  assert.match(lines[3], /^- 重复：.*17:42:19 提醒，时间已过（送没送达这里看不到）$/);
  assert.doesNotMatch(text, /很久以前|没提醒的日程/);
  assert.match(text, /另有 1 个带提醒的重复日程/);
  assert.match(text, /没列出的（删了或没建）别说还在/);

  const pastMany = reminderContextText('a', { nowMs: now, deps: { listEvents: () => Array.from({ length: 6 }, (_, i) => ev('p' + i, '旧' + i, new Date(now - (i + 1) * 60000).toISOString())) } });
  assert.equal(pastMany.split('\n').filter((l) => l.startsWith('- ')).length, 3, '已过点的只列最近 3 条');
  assert.match(pastMany, /^- 旧0：/m);

  const empty = reminderContextText('a', { nowMs: now, deps: { listEvents: () => [] } });
  assert.match(empty, /未来 7 天没有待响的提醒，最近 12 小时也没有到点的/);
  assert.equal(reminderContextText('a', { deps: { listEvents: () => { throw new Error('x'); } } }), null);
});

test('任务清单引导不再让模型拿任务清单判断提醒在不在', () => {
  const text = taskContextText([{ id: 't1', name: '交季度报告', status: 'open', createdAt: new Date().toISOString() }]);
  assert.ok(text);
  assert.doesNotMatch(text, /提醒还在不在"就按这份清单答/);
  assert.match(text, /用「提醒我…」建的日程提醒不在这份清单里，提醒在不在别拿这份清单判断/);
});
