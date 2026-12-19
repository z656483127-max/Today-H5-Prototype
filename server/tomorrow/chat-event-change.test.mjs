// 2026-12-19 收敛 T2（F05-06）：对话里取消 / 改时间日程提醒（task_cancel / task_reschedule 任务对不上时落到日程）。
// 真实 SQLite 日程存储（临时目录），不联网、不调模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-event-change-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dir,
  TOMORROW_SQLITE_PATH: path.join(dir, 'tomorrow.sqlite'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  // 账号模式：日程按 owner 隔离（非账号模式下所有 actor 共用一个本机日程，测试间会互相看到）
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
});
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

const schedule = await import('./application/scheduleEvents.js');
const { cancelEventByName, rescheduleEventByName, cancelByName, rescheduleByName } = await import('./application/cardTaskSync.js');
const { getScheduleEvent } = await import('./calendar/eventStore.js');
const { executeTool } = await import('../../lib/tools.js');

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const mk = (actor, body) => {
  const r = schedule.createEventFor(actor, body);
  assert.equal(r.status, 201, JSON.stringify(r).slice(0, 300));
  return r.body.event;
};
const noTasks = { task: { list: () => [] } };

test('取消：唯一对上的未来提醒被真删除（软删、版本递增）；回执带 kind=event', async () => {
  const actor = 'ec-cancel';
  const ev = mk(actor, { title: '拿快递', start: iso(NOW + 30 * 60e3), reminders: [0] });
  const r = await cancelByName(actor, '拿快递', noTasks);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.kind, 'event');
  assert.equal(r.eventId, ev.id);
  const after = getScheduleEvent(actor, ev.id);
  assert.ok(!after || after.deletedAt, '日程已删除');
  // 口语指代：「刚才那个拿快递的提醒」
  const ev2 = mk(actor, { title: '交水费', start: iso(NOW + 24 * 3600e3), reminders: [0] });
  const r2 = cancelEventByName(actor, '交水费那个提醒');
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.eventId, ev2.id);
});

test('改时间：改原来那条（不新建），保留时长与提醒；旧时间不存在', async () => {
  const actor = 'ec-move';
  const start = NOW + 3 * 3600e3;
  const ev = mk(actor, { title: '开会', start: iso(start), end: iso(start + 3600e3), reminders: [10] });
  const target = start + 3600e3;
  const r = await rescheduleByName(actor, '开会', iso(target), noTasks);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.kind, 'event');
  const after = getScheduleEvent(actor, ev.id);
  assert.equal(Date.parse(after.start), target);
  assert.equal(Date.parse(after.end) - Date.parse(after.start), 3600e3, '时长不变');
  assert.deepEqual(after.reminders.map(Number), [10], '提醒设置不变');
  const listed = schedule.listEventsFor(actor).body.items.filter((e) => !e.deletedAt);
  assert.equal(listed.length, 1, '没有另建一条');
});

test('对不上/多条/重复日程/全天/过去时间：不动并给出可问的原因', async () => {
  const actor = 'ec-edge';
  mk(actor, { title: '周会开会', start: iso(NOW + 3600e3) });
  mk(actor, { title: '月会开会', start: iso(NOW + 7200e3) });
  const amb = cancelEventByName(actor, '开会');
  assert.equal(amb.ok, false);
  assert.equal(amb.code, 'event.ambiguous');
  assert.equal(cancelEventByName(actor, '看牙医').code, 'event.not_found');
  mk(actor, { title: '晨跑', start: iso(NOW + 3600e3), repeat: 'FREQ=DAILY' });
  assert.equal(cancelEventByName(actor, '晨跑').code, 'event.repeating');
  // 全天日程补钟点 → 改成该时刻的定时日程（不另建）
  const allDay = mk(actor, { title: '交电费', start: iso(NOW + 2 * 86400e3), allDay: true, reminders: [0] });
  const at8 = NOW + 2 * 86400e3 + 3600e3;
  const moved = rescheduleEventByName(actor, '交电费', iso(at8));
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const after = getScheduleEvent(actor, allDay.id);
  assert.equal(after.allDay, false);
  assert.equal(Date.parse(after.start), at8);
  assert.equal(rescheduleEventByName(actor, '周会开会', iso(NOW - 3600e3)).code, 'event.start_past');
  // 早就过去的提醒不算「刚才那个」
  mk(actor, { title: '收衣服', start: iso(NOW - 3 * 3600e3) });
  assert.equal(cancelEventByName(actor, '收衣服').code, 'event.not_found');
});

test('任务优先：任务清单里唯一对上的走任务；任务里多件像时不去日程找；两边都没有给一条合并的没找到', async () => {
  const actor = 'ec-order';
  mk(actor, { title: '交报告', start: iso(NOW + 3600e3) });
  const taskList = () => [{ id: 't1', name: '交报告', status: 'succeeded', taskType: 'plan', version: 1 }];
  const calls = [];
  const r = await cancelByName(actor, '交报告', { task: { list: taskList, change: async (a, id, step) => { calls.push([id, step]); return { status: 200 }; } } });
  assert.equal(r.ok, true);
  assert.equal(r.taskId, 't1', '走任务');
  assert.deepEqual(calls, [['t1', 'cancel']]);
  const two = () => [{ id: 'a', name: '交报告给王总', status: 'succeeded', taskType: 'plan' }, { id: 'b', name: '交报告给李总', status: 'succeeded', taskType: 'plan' }];
  const amb = await cancelByName(actor, '交报告', { task: { list: two } });
  assert.equal(amb.code, 'task.ambiguous', '任务多件像：先问，不去删日程');
  assert.ok(getScheduleEvent(actor, schedule.listEventsFor(actor).body.items[0].id), '日程没被动');
  const none = await cancelByName(actor, '看牙医', noTasks);
  assert.equal(none.ok, false);
  assert.equal(none.code, 'task.not_found');
  assert.match(none.message, /任务清单和日程提醒里都没找到/);
});

test('工具层：task_cancel / task_reschedule 对日程结果给出「删掉了/改了原来那条」的回执与 eventId', async () => {
  const cancel = await executeTool('task_cancel', { name: '拿快递' }, { cancelTask: async () => ({ ok: true, kind: 'event', eventId: 'e1', name: '拿快递', when: '12月19日 周六 20:00' }) });
  assert.equal(cancel.ok, true);
  assert.match(cancel.text, /删掉，到点不会再响/);
  assert.equal(cancel.data.eventId, 'e1');
  const move = await executeTool('task_reschedule', { name: '开会', dueAt: '2026-12-20T11:00:00+08:00' }, { rescheduleTask: async () => ({ ok: true, kind: 'event', eventId: 'e2', name: '开会', dueAt: 1, when: '12月20日 周日 11:00' }) });
  assert.match(move.text, /改到 12月20日 周日 11:00，原来的时间不会再响/);
});

test('账号隔离：A 说「取消拿快递」删不到 B 的提醒', async () => {
  const b = mk('ec-owner-b', { title: '拿快递B', start: iso(NOW + 3600e3), reminders: [0] });
  const r = await cancelByName('ec-owner-a', '拿快递B', noTasks);
  assert.equal(r.ok, false);
  assert.ok(getScheduleEvent('ec-owner-b', b.id), 'B 的提醒还在');
});
