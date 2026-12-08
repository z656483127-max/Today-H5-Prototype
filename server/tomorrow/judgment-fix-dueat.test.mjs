// judgment-fix-dueat.test.mjs —— P1 修复 4（lead 扩域）：task 行 due_at 生产写入链（sqlite 后端）。
// 原问题：plan/confirm 落库任务从不写 due_at（tasks.create/claimDraft 均无），
//         proactiveSpeak TRIGGER_DUE / brakePolicy / calendarRelationTime 读端拿不到到期时间。
// 修复：executePlan 创建任务后、confirmRunCore 确认落库后，按草案 items[].when → dueOf()
//       取最早有限 dueAt 调 tasks.update(id,{dueAt})；全无时间 → 不写（不编造）。
//       单一口径：dueOf（dueTime.js），与 eventSource plan 频道 T3 锚一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judgment-fix-dueat-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'state.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { executePlan, earliestDueAtOf } = await import('./planService.js');
const { acceptRun, confirmRun, clarifyRun } = await import('./runService.js');
const { dueOf } = await import('./dueTime.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('earliestDueAtOf：取最早有限 dueAt；全无时间 → null；非法草案不抛', () => {
  assert.equal(earliestDueAtOf(null), null);
  assert.equal(earliestDueAtOf({}), null);
  assert.equal(earliestDueAtOf({ items: [{ when: null }, { when: '' }] }), null);
  const morning = dueOf('明天上午').dueAt;
  const afternoon = dueOf('明天下午').dueAt;
  assert.equal(earliestDueAtOf({ items: [{ when: '明天下午' }, { when: '明天上午' }] }), morning);
  assert.ok(earliestDueAtOf({ items: [{ when: '明天上午' }] }) === morning && morning < afternoon);
});

test('executePlan 创建任务写入 due_at：明天上午 → dueOf 同值（有限 epoch ms）', async () => {
  const r = await executePlan({ text: '明天上午整理项目方案', operationId: 'dueat-plan-1', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.ok(Number.isFinite(task.dueAt), '任务行必须写 due_at，实际=' + JSON.stringify(task.dueAt));
  assert.equal(task.dueAt, dueOf('明天上午').dueAt);
});

test('executePlan 多事项取最早：明天上午 + 明天下午 → 上午', async () => {
  const r = await executePlan({ text: '明天上午整理项目方案，下午联系供应商确认报价', operationId: 'dueat-plan-2', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(store.tasks.get(r.task.id).dueAt, dueOf('明天上午').dueAt);
});

test('executePlan 无时间草案不写 due_at（不编造）', async () => {
  const r = await executePlan({ text: '整理项目方案', operationId: 'dueat-plan-3', taskStore: store, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.equal(task.dueAt == null, true, '无时间不写 due_at，实际=' + JSON.stringify(task.dueAt));
});

test('confirmRun 确认落库写入 due_at（Run 链）：明天上午+下午 → 上午', async () => {
  const a = acceptRun(store, { text: '明天上午整理季度会议材料，下午联系供应商', operationId: 'dueat-run-1', actor: 'alice' });
  assert.equal(a.ok, true);
  const r = await confirmRun(store, { runId: a.run.id, draftVersion: a.draftVersion, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(r.task.status, 'succeeded');
  const task = store.tasks.get(r.task.id);
  assert.ok(Number.isFinite(task.dueAt), '确认后任务行必须写 due_at，实际=' + JSON.stringify(task.dueAt));
  assert.equal(task.dueAt, dueOf('明天上午').dueAt);
});

test('confirmRun 补时后确认：due_at 跟随 clarify 后的 when（分钟精度）', async () => {
  const a = acceptRun(store, { text: '整理季度会议材料', operationId: 'dueat-run-2', actor: 'alice' });
  assert.equal(a.ok, true);
  const c = await clarifyRun(store, { runId: a.run.id, actor: 'alice', draftVersion: 1, itemIndex: 0, when: '明天下午三点', revisionId: 'dueat-rev-1' });
  assert.equal(c.ok, true);
  const r = await confirmRun(store, { runId: a.run.id, draftVersion: 2, actor: 'alice' });
  assert.equal(r.ok, true);
  const task = store.tasks.get(r.task.id);
  assert.equal(task.dueAt, dueOf('明天下午三点').dueAt);
});
