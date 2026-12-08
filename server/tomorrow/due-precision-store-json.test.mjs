// due-precision-store-json.test.mjs —— DSH 2026-12-07 任务页时间精度：JSON 后端与 sqlite 同契约。
// json/sqlite 双后端都要把 dueTime.js T1 的 precision 随 dueAt 落库/读出（GET 接口据此透传给任务页），
// 单测口径同 judgment-fix-dueat-json.test.mjs（隔离数据目录、不启浏览器）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'due-precision-json-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'state.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { dueOf } = await import('./dueTime.js');
const { executePlan } = await import('./planService.js');
const { projectTask } = await import('./taskProjection.js');

const AT = (s) => new Date(s).getTime();

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test('json：create 带 duePrecision → get/list/projectTask 透传；非法精度不落库', () => {
  store.tasks.create({ id: 'dpj-1', name: '下周三交房租', status: 'succeeded', taskType: 'plan', dueAt: AT('2026-12-09T09:00:00'), duePrecision: 'day' });
  assert.equal(store.tasks.get('dpj-1').duePrecision, 'day');
  assert.equal(projectTask(store.tasks.get('dpj-1')).duePrecision, 'day');
  assert.equal(store.tasks.list().find((t) => t.id === 'dpj-1').duePrecision, 'day');
  store.tasks.create({ id: 'dpj-bad', name: 'x', status: 'succeeded', dueAt: AT('2026-12-09T09:00:00'), duePrecision: 'bogus' });
  assert.equal(store.tasks.get('dpj-bad').duePrecision ?? null, null, '非法精度不落库');
});

test('json：update 改/清精度不推进内容版本；rescheduleDueAt → minute', () => {
  store.tasks.create({ id: 'dpj-2', name: '交房租', status: 'succeeded', taskType: 'plan' });
  const v1 = store.tasks.get('dpj-2').version;
  store.tasks.update('dpj-2', { dueAt: AT('2026-12-09T09:00:00'), duePrecision: 'day' });
  assert.equal(store.tasks.get('dpj-2').duePrecision, 'day');
  assert.equal(store.tasks.get('dpj-2').version, v1, '时间元数据不推进内容版本');
  store.tasks.update('dpj-2', { duePrecision: null });
  assert.equal(store.tasks.get('dpj-2').duePrecision ?? null, null, 'null 清空精度');
  const r = store.tasks.rescheduleDueAt({ id: 'dpj-2', dueAt: AT('2026-12-10T20:00:00'), expectedVersion: store.tasks.get('dpj-2').version });
  assert.equal(r.ok, true);
  assert.equal(store.tasks.get('dpj-2').duePrecision, 'minute');
});

test('json：executePlan 写入 dueAt 时同时写 duePrecision（与 sqlite 同口径）', async () => {
  const r = await executePlan({ text: '明天下午整理供应商报价', operationId: 'due-precision-json-plan-1', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.equal(task.dueAt, dueOf('明天下午').dueAt);
  assert.equal(task.duePrecision, 'slot');
});
