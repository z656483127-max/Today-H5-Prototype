// E0 第 4 批：后台任务存储 SQLite 版与 JSON 版逐字一致（含状态机流转 / 裁旧 / 断点兜底）；双写零差异；导入与清除。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentTaskStore, importAgentTasksToSqlite, purgeAgentTasksSqlite, agentTaskStoreMode, MAX_TASKS_PER_ACTOR } from './agentTasks/store.js';
import { parityStats } from './storage/parity.js';
import { closeTomorrowDb } from './storage/tomorrowDb.js';

function dirs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-sql-'));
  return { dir, file: path.join(dir, 'agent-tasks.json'), db: path.join(dir, 'tomorrow.sqlite') };
}
function mk(d, mode) {
  let t = Date.UTC(2026, 11, 11, 3, 0, 0); let n = 0;
  return createAgentTaskStore({ filePath: d.file, dbPath: d.db, mode, now: () => new Date(t += 1000).toISOString(), id: () => 'at-' + String(++n).padStart(4, '0') });
}
function script(store) {
  const out = []; const a = (x) => out.push(JSON.parse(JSON.stringify(x)));
  a(store.list({ actor: 'u1' }));
  const c1 = store.create({ actor: 'u1', name: '查机票', brief: '查下周去成都的机票价格', conversationId: 'c1', originTurnId: 'turn-1' }); a(c1);
  const c2 = store.create({ actor: 'u1', name: '对比相机', kind: 'research', brief: '对比三款入门微单' }); a(c2);
  a(store.create({ actor: 'u2', name: '别人的', brief: '别人的任务说明' }));
  a(store.create({ actor: 'u1', name: '', brief: 'x' }));
  a(store.transition({ actor: 'u1', taskId: c1.task.taskId, to: 'planning' }));
  a(store.transition({ actor: 'u1', taskId: c1.task.taskId, to: 'running' }));
  a(store.appendInput({ actor: 'u1', taskId: c1.task.taskId, text: '只要直飞' }));
  a(store.takeInputs({ actor: 'u1', taskId: c1.task.taskId }));
  a(store.addStep({ actor: 'u1', taskId: c1.task.taskId, kind: 'search', text: '搜成都机票' }));
  a(store.transition({ actor: 'u1', taskId: c1.task.taskId, to: 'pending_user_answer', patch: { question: { text: '几号出发？', options: ['周一', '周三'] }, checkpoint: { messages: [{ role: 'system', content: 'x' }] } } }));
  a(store.checkpoint({ actor: 'u1', taskId: c1.task.taskId }));
  a(store.transition({ actor: 'u1', taskId: c1.task.taskId, to: 'running' }));
  a(store.transition({ actor: 'u1', taskId: c1.task.taskId, to: 'succeeded', patch: { result: { summary: '最低 680 元', report: '…', sources: [] } } }));
  a(store.markDelivered({ actor: 'u1', taskId: c1.task.taskId }));
  a(store.transition({ actor: 'u1', taskId: c2.task.taskId, to: 'cancelled' }));
  a(store.failStale({ nowMs: Date.UTC(2026, 11, 20) }));
  a(store.get({ actor: 'u1', taskId: c1.task.taskId }));
  a(store.get({ actor: 'u2', taskId: c1.task.taskId }));
  a(store.list({ actor: 'u1', limit: 50 }));
  a(store.list({ actor: 'u2' }));
  return out;
}

test('SQLite 版与 JSON 版：创建 / 状态流转 / 追加输入 / 等回答现场 / 结束 / 断点兜底 / 读取，结果逐字一致', () => {
  const j = dirs(); const s = dirs();
  const a = script(mk(j, 'json')); const b = script(mk(s, 'sqlite'));
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert.deepEqual(b[i], a[i], '第 ' + i + ' 步不一致');
  assert.equal(fs.existsSync(s.file), false, 'sqlite 模式不写 JSON');
  closeTomorrowDb(s.db);
});

test('每人最多保留 50 条（丢最早的已结束任务）：两后端裁剪一致', () => {
  const j = dirs(); const s = dirs();
  for (const [d, mode] of [[j, 'json'], [s, 'sqlite']]) {
    const st = mk(d, mode);
    for (let i = 0; i < MAX_TASKS_PER_ACTOR + 4; i++) {
      const c = st.create({ actor: 'u1', name: '任务' + i, brief: '第 ' + i + ' 个任务说明' });
      if (c.ok) st.transition({ actor: 'u1', taskId: c.task.taskId, to: 'cancelled' });
    }
  }
  const lj = mk(j, 'json').list({ actor: 'u1', limit: 50 }); const ls = mk(s, 'sqlite').list({ actor: 'u1', limit: 50 });
  assert.deepEqual(ls, lj);
  closeTomorrowDb(s.db);
});

test('双写零差异；导入可重跑；清除只删本人；模式默认 json', () => {
  const d = dirs();
  const before = parityStats('agent_tasks').mismatches;
  script(mk(d, 'dual'));
  assert.equal(parityStats('agent_tasks').mismatches - before, 0, JSON.stringify(parityStats('agent_tasks').last));
  const old = dirs();
  script(mk(old, 'json'));
  const imp = importAgentTasksToSqlite({ filePath: old.file, dbPath: old.db });
  assert.deepEqual(imp, { ok: true, tasks: 3, sqlite: 3 });
  assert.deepEqual(importAgentTasksToSqlite({ filePath: old.file, dbPath: old.db }), imp, '重跑一样');
  assert.deepEqual(mk(old, 'sqlite').list({ actor: 'u1', limit: 50 }), mk(old, 'json').list({ actor: 'u1', limit: 50 }));
  assert.deepEqual(purgeAgentTasksSqlite('u1', { filePath: old.file, dbPath: old.db }), { ok: true, removed: 2 });
  assert.equal(mk(old, 'sqlite').list({ actor: 'u2' }).items.length, 1);
  assert.equal(agentTaskStoreMode({}), 'json');
  assert.equal(agentTaskStoreMode({ TOMORROW_STORE_AGENT_TASKS: 'dual' }), 'dual');
  for (const x of [d, old]) closeTomorrowDb(x.db);
});
