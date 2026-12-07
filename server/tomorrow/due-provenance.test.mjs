// 时间出处（cc 2026-12-07，S2 反编造）：「下周三去出差」建成任务后，对话里不把系统默认的 09:00 当成他说过的钟点。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'due-prov-'));
Object.assign(process.env, { STORE_BACKEND: 'json', STORE_DATA_DIR: dir, TZ: process.env.TZ || 'Asia/Shanghai' });
const { dueProvenance, settleChatTask } = await import('./application/tasks.js');
const { taskContextText } = await import('./chat/context.js');
const { storeForOwner } = await import('./authn/ownerStore.js');

const NOW = new Date(2026, 11, 1, 10, 0).getTime(); // 12-01 周二 10:00（本地时区）
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime(); // 与 dueOf（机器本地时区，DSH 口径）同一参照
const bj = (d, h) => Date.UTC(2026, 11, d, h - 8); // 北京时间：对话视图按业务时区渲染

test('出处：原话只到日 → day；有钟点 → minute；只到时段 → slot；原话没时间 → guessed', () => {
  assert.equal(dueProvenance('我下周三要去杭州出差', at(9, 9), NOW), 'day');
  assert.equal(dueProvenance('下周三下午三点去杭州', at(9, 15), NOW), 'minute');
  assert.equal(dueProvenance('明天下午去取快递', at(2, 14), NOW), 'slot');
  assert.equal(dueProvenance('帮我记个事：交房租', at(2, 9), NOW), 'guessed');
  assert.equal(dueProvenance('下周三去杭州', NaN, NOW), null);
  assert.equal(dueProvenance('下周三去杭州', at(10, 9), NOW), 'minute', '模型算到别的日子：不猜，按它给的时刻');
});

test('对话任务视图：只说了日期的不写 09:00，写明没说几点；有钟点的照写', () => {
  const now = bj(8, 9);
  const text = taskContextText([
    { id: 'a', name: '去杭州出差', status: 'succeeded', taskType: 'plan', createdAt: new Date(NOW).toISOString(), dueAt: bj(9, 9), result: { duePrecision: 'day', dueFor: bj(9, 9) } },
    { id: 'b', name: '牙医', status: 'succeeded', taskType: 'plan', createdAt: new Date(NOW).toISOString(), dueAt: bj(9, 15), result: { duePrecision: 'minute', dueFor: bj(9, 15) } },
  ], undefined, { now });
  const trip = text.split('\n').find((l) => l.includes('去杭州出差'));
  assert.ok(trip.includes('没说几点'), trip);
  assert.ok(!trip.includes('09:00'), trip);
  assert.ok(trip.includes('明天'), trip);
  const dent = text.split('\n').find((l) => l.includes('牙医'));
  assert.ok(dent.includes('15:00') && !dent.includes('没说'), dent);
});

test('改过时间：出处绑定原 dueAt，改期后自动失效，不留过期的「没说几点」', () => {
  const now = bj(8, 9);
  const text = taskContextText([
    { id: 'a', name: '去杭州出差', status: 'succeeded', taskType: 'plan', createdAt: new Date(NOW).toISOString(), dueAt: bj(9, 14), result: { duePrecision: 'day', dueFor: bj(9, 9) } },
  ], undefined, { now });
  assert.ok(text.includes('14:00') && !text.includes('没说几点'), text);
});

test('真存储往返：建任务 → 收口带出处 → 列表读回 result.duePrecision', async () => {
  const store = storeForOwner('prov-owner');
  const id = 'task-prov-1';
  assert.notEqual(store.tasks.create({ id, taskId: id, name: '去杭州出差', title: '去杭州出差', status: 'queued', taskType: 'plan', source: 'tool', createdAt: new Date().toISOString() }).ok, false);
  const due = Date.now() + 3 * 864e5;
  store.tasks.update(id, { dueAt: due });
  await settleChatTask(store, id, '去杭州出差', { duePrecision: 'day', dueFor: due });
  const t = store.tasks.list({ limit: 10 }).find((x) => x.id === id);
  const r = t.result || JSON.parse(t.result_json); // JSON 后端列表给字符串
  assert.equal(r.duePrecision, 'day');
  assert.equal(r.dueFor, due);
  assert.ok(taskContextText([t]).includes('没说几点'));
});
