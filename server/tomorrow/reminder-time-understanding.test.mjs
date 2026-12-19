// 2026-12-19 收敛 T3：提醒的时间理解。
//   ① 只说日期没说钟点的提醒（「明天提醒我交电费」）→ 早上 9:00 定时提醒（此前是全天 + 准点 → 半夜 0:00 响）
//   ② 没说提醒什么（「明天提醒我」）→ 先问；③ 说的钟点今天已过 → 先问，不建过去的提醒
//   ④ 一句两个提醒 → 拆成两条（后句沿用前句的日期/时段）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reminder-time-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, TOMORROW_SQLITE_PATH: path.join(dir, 't.sqlite'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
});

const { parseWorkTime, DEFAULT_REMINDER_HOUR } = await import('./workTime.js');
const { routeIntent } = await import('./intentRouter.js');
const { splitReminderClauses, performWorkAction } = await import('./application/workActions.js');
const schedule = await import('./application/scheduleEvents.js');

const NOW = Date.parse('2026-12-19T12:00:00+08:00');

test('只说日期的提醒：早上 9 点定时提醒、标 defaultClock；纯日程仍是全天；说了时段/钟点的照旧', () => {
  const r = parseWorkTime('明天提醒我交电费', { nowMs: NOW });
  assert.equal(r.allDay, false);
  assert.equal(r.start, '2026-12-20T0' + DEFAULT_REMINDER_HOUR + ':00:00+08:00');
  assert.equal(r.defaultClock, true);
  assert.equal(parseWorkTime('下周三去杭州出差', { nowMs: NOW }).allDay, true, '纯日程（没说提醒）仍是全天');
  const am = parseWorkTime('明天上午提醒我买菜', { nowMs: NOW });
  assert.equal(am.defaultClock, undefined);
  const exact = parseWorkTime('明天下午3点提醒我开会', { nowMs: NOW });
  assert.equal(exact.start, '2026-12-20T15:00:00+08:00');
  assert.equal(exact.defaultClock, undefined);
});

test('没说提醒什么 → 先问；「明早8点叫我」是叫醒，照旧建', () => {
  const r = routeIntent('明天提醒我');
  assert.equal(r.decision, 'ask');
  assert.equal(r.reasonCode, 'ak7-ask-reminder-what');
  assert.equal(routeIntent('明早8点叫我').intent, 'event');
  assert.equal(routeIntent('明天提醒我交电费').intent, 'event');
});

test('说的具体钟点今天已过 → 先问；时段默认、全天、相对时长不判过去', () => {
  const r = routeIntent('今天0点1分提醒我吃药');
  assert.equal(r.decision, 'ask');
  assert.equal(r.reasonCode, 'ak7-ask-past-time');
  assert.equal(routeIntent('10秒后提醒我重复').intent, 'event');
  assert.equal(routeIntent('明天下午3点提醒我开会').intent, 'event');
});

test('一句两个提醒：拆成两句，后句沿用前句的日期与时段；不是两个提醒的不拆', () => {
  assert.deepEqual(splitReminderClauses('明天下午3点提醒我开会，4点提醒我去接孩子'), ['明天下午3点提醒我开会', '明天下午4点提醒我去接孩子']);
  assert.deepEqual(splitReminderClauses('明天下午3点提醒我开会，记得带电脑'), []);
  assert.deepEqual(splitReminderClauses('明天下午3点提醒我开会'), []);
});

test('一句两个提醒：真实存储里建成两条，时间各自正确，回执两行', () => {
  const actor = 'rt-split';
  const r = performWorkAction({ actor, kind: 'event', text: '明天下午3点提醒我开会，4点提醒我去接孩子', nowMs: NOW });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  const items = schedule.listEventsFor(actor).body.items.filter((e) => !e.deletedAt);
  assert.deepEqual(items.map((e) => [e.title, e.start]).sort(), [['接孩子', '2026-12-20T08:00:00.000Z'], ['开会', '2026-12-20T07:00:00.000Z']].sort());
  assert.equal(r.receiptText.split('\n').length, 2);
  assert.equal(r.events.filter((e) => e.event === 'event.created').length, 2);
});

test('只说日期的提醒：回执里说明「先按早上 9 点」', () => {
  const r = performWorkAction({ actor: 'rt-default', kind: 'event', text: '明天提醒我交电费', nowMs: NOW });
  assert.equal(r.ok, true);
  assert.match(r.receiptText, /9:00/);
  assert.match(r.receiptText, /没说几点，先按早上 9 点/);
});
