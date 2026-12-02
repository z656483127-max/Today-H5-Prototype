import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-recovery-'));
process.env.STORE_DATA_DIR = dir;
process.env.LEGACY_STORE_DATA_DIR = path.join(dir, 'legacy');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
const { sqliteStore, ensureSqlite } = await import('../store/sqlite.js');
const { jsonStore } = await import('../store/json.js');
const { acceptRun, retryRun, confirmRun } = await import('./runService.js');
const { planTaskId } = await import('./planService.js');
const { streamRun, accumulatedOf } = await import('./runStream.js');
const require = createRequire(import.meta.url);
const { callGuardian } = require('../../scripts/start-demo.cjs');
test.after(() => { ensureSqlite().close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
for (const [name, store] of [['sqlite', sqliteStore], ['json', jsonStore]]) {
  test(name + ': explicit retry of a genuinely failed task executes the same task successfully', async () => {
    const operationId = 'retry-bug-' + name;
    const accepted = acceptRun(store, { actor: 'tester', text: '明天上午整理项目方案', operationId });
    const taskId = planTaskId(operationId);
    store.runs.claimDraft({ id: accepted.run.id, draftVersion: 1, taskId, queuedTask: { name: 'failed plan', description: accepted.run.text } });
    const claimed = store.tasks.claimQueued({ taskId, workerId: 'original' });
    store.tasks.finishRun({ taskId, leaseToken: claimed.lease_token, status: 'failed', result: { error: 'safe failure', exhausted: true } });
    store.runs.updateStatus({ id: accepted.run.id, status: 'failed' });
    assert.equal(retryRun(store, { runId: accepted.run.id, actor: 'tester' }).ok, true);
    const confirmed = await confirmRun(store, { runId: accepted.run.id, actor: 'tester', draftVersion: 1 });
    assert.equal(confirmed.ok, true);
    assert.equal(store.tasks.get(taskId).status, 'succeeded');
    assert.equal(store.tasks.get(taskId).attempt, 2);
    assert.equal(store.tasks.list({ limit: 100 }).filter(task => task.id === taskId).length, 1);
  });
}
test('guardian records business failures even when HTTP succeeds', async () => {
  const state = { push: { status: 'scheduled' } };
  await callGuardian({ state, name: 'push', url: 'http://guardian.invalid', token: 'test', fetchImpl: async () => Response.json({ results: [{ actor: 'a', ok: false, code: 'storage_error' }] }) });
  assert.equal(state.push.status, 'degraded');
  assert.equal(state.push.failures[0].code, 'storage_error');
});
test('disconnected stream keeps its partial readback without declaring completion', async () => {
  const run = { id: 'run-disconnect-bug', draftVersion: 1 };
  const controller = new AbortController();
  const draft = { title: '待办', items: [{ what: '整理方案' }] };
  const iterator = streamRun(run, { draft, signal: controller.signal });
  await iterator.next();
  const first = await iterator.next();
  controller.abort();
  await iterator.next();
  assert.equal(accumulatedOf(run.id)?.text, first.value.text);
  assert.equal(accumulatedOf(run.id)?.done, false);
});
for (const [name, store] of [['sqlite', sqliteStore], ['json', jsonStore]]) {
  test(name + ': unknown execution result remains blocked on explicit retry', () => {
    const operationId = 'unknown-bug-' + name;
    const accepted = acceptRun(store, { actor: 'tester', text: '明天上午整理项目方案', operationId });
    const taskId = planTaskId(operationId);
    store.runs.claimDraft({ id: accepted.run.id, draftVersion: 1, taskId, queuedTask: { name: 'plan', description: accepted.run.text } });
    const claimed = store.tasks.claimQueued({ taskId });
    store.tasks.finishRun({ taskId, leaseToken: claimed.lease_token, status: 'needs_reconciliation', result: { error: 'unknown' } });
    store.runs.updateStatus({ id: accepted.run.id, status: 'failed' });
    assert.equal(retryRun(store, { runId: accepted.run.id, actor: 'tester' }).status, 409);
    assert.equal(store.tasks.get(taskId).status, 'needs_reconciliation');
  });
}
test('stream resumes using stable indexes and completes with the frozen full text', async () => {
  const run = { id: 'run-resume-bug', draftVersion: 1 };
  const draft = { title: '待办', items: [{ what: '整理方案' }, { what: '联系同事' }] };
  const events = [];
  for await (const event of streamRun(run, { draft, afterChunk: 1 })) events.push(event);
  assert.equal(events.filter(event => event.type === 'run.chunk')[0].index, 2);
  assert.equal(events.at(-1).type, 'run.done');
  assert.equal(accumulatedOf(run.id).text, events.at(-1).text);
});
test('guardian healthy and malformed responses remain distinguishable', async () => {
  const state = { nightly: {} };
  const input = { state, name: 'nightly', url: 'http://guardian.invalid', token: 'test' };
  await callGuardian({ ...input, fetchImpl: async () => Response.json({ results: [] }) });
  assert.equal(state.nightly.status, 'scheduled');
  await callGuardian({ ...input, fetchImpl: async () => Response.json({ ok: false }) });
  assert.equal(state.nightly.status, 'degraded');
  await callGuardian({ ...input, fetchImpl: async () => new Response('invalid') });
  assert.equal(state.nightly.status, 'unavailable');
});
