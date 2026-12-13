// 契约测试：C2–C5 交接单后端风险（2026-12-13 DSH，Codex 交接单问题 1–5）。
//   ① R1 计划取消：旧 draftVersion 必须在存储层被原子拒绝（不先读后写）；
//   ② R2 会话删除：= 持久隐藏（派生列表不再回显），改名/重建清除隐藏，不清历史消息；
//   ③ R3 后台任务开关：账号灰度白名单必须按 actor 判定（带身份命中/未命中；不带身份=关）；
//   ④ R4 后台任务列表：limit 截断优先保留未结束任务（含 pending_user_answer）；
//   ⑤ R5 任务组织字段：expectedVersion 不符 → version_conflict（不静默覆盖），看板列不动内容版本。
// 隔离：mkdtemp 临时目录 + demo 会话（x-p5-session），不读仓内 data/、不联网、不起 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backend-risk-c2c5-'));
Object.assign(process.env, {
  STORE_DATA_DIR: dir,
  STORE_BACKEND: 'sqlite',
  TOMORROW_CONVOS_PATH: path.join(dir, 'convos.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  P5_SESSION_SECRET: 'backend-risk-c2c5-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
});
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_DEMO_ACTOR;

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context);
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      const filename = [base + '.js', path.join(base, 'index.js'), base].find((f) => fs.existsSync(f));
      if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const { cancelRun } = await import('./runService.js');
const { ensureSqlite, sqliteStore } = await import('../store/sqlite.js');
const { updateTaskOrganization } = await import('./projects/taskGraphStore.js');
const { agentTasksEnabled, prioritizeAgentTasks } = await import('./application/agentTasks.js');
const { createMessageStore } = await import('./messageStore.js');
const { issueSession } = await import('../p5/auth.js');
const conversations = await import('../../app/api/tomorrow/conversations/route.js');

const ACTOR = 'demo-operator';
const TOKEN = issueSession(ACTOR);
const requestOf = (method, url, body) => new Request('http://local' + url, {
  method,
  headers: { 'x-p5-session': TOKEN, 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('R1 计划取消：旧 draftVersion 在存储层被原子拒绝，新草稿保持原状态', () => {
  const calls = [];
  const run = { id: 'run-r1', actor: 'u1', draftVersion: 3, status: 'previewing', taskId: null };
  let blindWrites = 0;
  const store = {
    runs: {
      get: () => run,
      cancelIfDraft: ({ id, draftVersion }) => {
        calls.push({ id, draftVersion });
        if ((run.draftVersion || 0) !== draftVersion || ['succeeded', 'failed', 'cancelled'].includes(run.status)) return { ok: false };
        run.status = 'cancelled';
        return { ok: true };
      },
      updateStatus: () => { blindWrites += 1; },
    },
    tasks: { get: () => null },
  };
  const stale = cancelRun(store, { runId: 'run-r1', actor: 'u1', draftVersion: 2 });
  assert.equal(stale.status, 409, '旧版本取消必须 409');
  assert.match(stale.error, /版本已变化/);
  assert.equal(run.status, 'previewing', '新草稿不得被旧版本取消');
  assert.equal(blindWrites, 0, '带版本时必须走原子 cancelIfDraft，不得盲写');
  const ok = cancelRun(store, { runId: 'run-r1', actor: 'u1', draftVersion: 3 });
  assert.equal(ok.ok, true);
  assert.equal(ok.run.status, 'cancelled');
  // 旧版本在入口快速路径就拒了（不触存储）；同版本才进存储层原子取消，防「读后写」竞争窗口。
  assert.deepEqual(calls.map((c) => c.draftVersion), [3]);
});

test('R1 存储层：cancelIfDraft 按 draft_version 条件更新（旧版本 0 行、当前版本 1 行）', () => {
  const store = sqliteStore;
  const created = store.runs.create({ id: 'run-r1-sql', operationId: 'op-r1-sql', actor: 'a1', text: 'x', payloadHash: 'h', status: 'previewing', draftVersion: 2 });
  assert.equal(created.ok, true);
  assert.equal(store.runs.cancelIfDraft({ id: 'run-r1-sql', draftVersion: 1 }).ok, false);
  assert.equal(store.runs.get('run-r1-sql').status, 'previewing', '旧版本不得改状态');
  assert.equal(store.runs.cancelIfDraft({ id: 'run-r1-sql', draftVersion: 2 }).ok, true);
  assert.equal(store.runs.get('run-r1-sql').status, 'cancelled');
});

test('R3 后台任务开关：账号灰度白名单按 actor 判定（不带身份=关）', () => {
  const env = {
    TOMORROW_AGENT_TASKS: '1',
    TOMORROW_FLAG_ROLLOUT: JSON.stringify({ TOMORROW_AGENT_TASKS: { mode: 'whitelist', accounts: ['actor-a'] } }),
  };
  assert.equal(agentTasksEnabled(env, 'actor-a'), true, '命中白名单');
  assert.equal(agentTasksEnabled(env, 'actor-b'), false, '未命中白名单');
  assert.equal(agentTasksEnabled(env), false, '没有身份时白名单不开（调用方必须传 actor）');
  assert.equal(agentTasksEnabled({ TOMORROW_AGENT_TASKS: '0' }, 'actor-a'), false, 'env 关仍关');
});

test('R4 后台任务列表：limit 截断优先保留未结束任务（含 pending_user_answer）', () => {
  const finished = Array.from({ length: 20 }, (_, i) => ({
    taskId: 's' + i, status: 'succeeded',
    updatedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
  }));
  const items = [...finished, { taskId: 'waiting', status: 'pending_user_answer', updatedAt: '2026-11-20T00:00:00.000Z' }];
  const out = prioritizeAgentTasks(items, 20);
  assert.equal(out.length, 20);
  assert.equal(out[0].taskId, 'waiting', '等你回答的任务必须在列表里且排最前');
  assert.ok(out.some((t) => t.taskId === 'waiting'));
  assert.ok(!out.some((t) => t.taskId === 's0'), '最旧的已结束任务被裁掉（未结束不会被裁）');
});

test('R5 任务组织字段：expectedVersion 不符 → version_conflict 且不落库', () => {
  const db = ensureSqlite();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO tasks(id,name,status,task_type,created_at,owner_id,updated_at,version) VALUES (?,?,?,?,?,?,?,?)')
    .run('task-r5', 'R5 任务', 'pending', 'todo', now, null, now, 1);
  const stale = updateTaskOrganization(ACTOR, 'task-r5', { priority: 'high' }, now, { expectedVersion: 99 });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'version_conflict');
  const unchanged = db.prepare("SELECT priority, version FROM tasks WHERE id='task-r5'").get();
  assert.equal(unchanged.priority, null, '版本不符不得写入');
  assert.equal(unchanged.version, 1);
  const ok = updateTaskOrganization(ACTOR, 'task-r5', { priority: 'high' }, now, { expectedVersion: 1 });
  assert.equal(ok.ok, true);
  assert.equal(ok.changed, true);
  assert.equal(ok.task.version, 2, '组织字段写入推进内容版本');
  const after = db.prepare("SELECT priority FROM tasks WHERE id='task-r5'").get();
  assert.equal(after.priority, 'high');
});

test('R2 会话删除=持久隐藏：派生列表不再回显；改名/重建清除隐藏；历史消息保留', async () => {
  const messages = createMessageStore();
  const appended = messages.append({ actor: ACTOR, conversationId: 'side-r2', id: 'user-r2', role: 'user', text: '隐藏测试' });
  assert.equal(appended.ok, true);
  const listNow = async () => (await (await conversations.GET(requestOf('GET', '/api/tomorrow/conversations'))).json()).items;
  const before = await listNow();
  assert.ok(before.some((c) => c.id === 'side-r2'), '派生读应包含消息所在会话');

  const removed = await (await conversations.DELETE(requestOf('DELETE', '/api/tomorrow/conversations?id=side-r2'))).json();
  assert.equal(removed.removed, true);
  const hidden = await listNow();
  assert.ok(!hidden.some((c) => c.id === 'side-r2'), '删除后派生读不得再回显（历史消息仍在）');

  const recreated = await (await conversations.POST(requestOf('POST', '/api/tomorrow/conversations', { id: 'side-r2', title: '重新出现' }))).json();
  assert.equal(recreated.item.id, 'side-r2');
  const visible = await listNow();
  assert.ok(visible.some((c) => c.id === 'side-r2'), '改名/重建清除隐藏');

  const again = await (await conversations.DELETE(requestOf('DELETE', '/api/tomorrow/conversations?id=side-r2'))).json();
  assert.equal(again.removed, true);
  const final = await listNow();
  assert.ok(!final.some((c) => c.id === 'side-r2'));
});
