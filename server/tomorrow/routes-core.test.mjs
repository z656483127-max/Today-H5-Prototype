// routes-core.test.mjs —— B1 路由级测试：tasks/task-states/feedback/memory 核心接线端点生命周期。
// 直调 route handler + 隔离数据目录（mkdtemp）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtcore-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.P5_SESSION_SECRET = 'route-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const store = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const TOKEN = auth.issueSession('demo-operator');
const route = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const tasksRoute = await route('tasks');
const taskIdRoute = await route('tasks/[taskId]');
const taskStateRoute = await route('tasks/[taskId]/state');
const taskStatesRoute = await route('task-states');
const feedbackRoute = await route('feedback');
const feedbackIdRoute = await route('feedback/[id]');
const memoryRoute = await route('memory');
const memoryIdRoute = await route('memory/[id]');

const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const p = (id) => ({ params: Promise.resolve({ id }) });
const pTask = (taskId) => ({ params: Promise.resolve({ taskId }) });
const seedTask = (text) => {
  const id = 'plan-' + Math.random().toString(36).slice(2, 10);
  store.store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  const claimed = store.store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'w1' });
  store.store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result: { title: text, items: [{ what: text }], uncertainties: [], evidence: { sourceText: text, quotes: [text], refs: ['item:0'] }, runId: 'run-x', sourceText: text }, now: Date.now() });
  return store.store.tasks.get(id);
};

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// ---------- tasks ----------
test('tasks GET：无会话 → 401', async () => {
  const r = await call(await tasksRoute.GET(mk('GET', '/api/tomorrow/tasks', { token: null })));
  assert.equal(r.status, 401);
});
test('tasks GET：200 list 形状', async () => {
  seedTask('明天上午开会');
  const r = await call(await tasksRoute.GET(mk('GET', '/api/tomorrow/tasks', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'list');
  assert.ok(r.body.items.length >= 1);
});
test('tasks/[taskId] GET：200 双轴投影（executionStatus/title/disposition/summary + 旧字段兼容）', async () => {
  const t = seedTask('明天上午整理项目方案');
  const r = await call(await taskIdRoute.GET(mk('GET', '/api/tomorrow/tasks/' + t.id, { token: TOKEN }), pTask(t.id)));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'task');
  assert.equal(r.body.task.executionStatus, 'succeeded');
  assert.equal(r.body.task.disposition, 'pending');
  assert.ok(r.body.task.title);
  assert.ok(r.body.task.summary);
  assert.equal(typeof r.body.task.status, 'string', '旧字段 status 保留');
});
test('tasks/[taskId] GET：未知任务 → 404 demo.not_found', async () => {
  const r = await call(await taskIdRoute.GET(mk('GET', '/api/tomorrow/tasks/plan-nope', { token: TOKEN }), pTask('plan-nope')));
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'demo.not_found');
});
test('tasks/[taskId] POST：非法 action → 400 demo.invalid_action', async () => {
  const t = seedTask('明天开会');
  const r = await call(await taskIdRoute.POST(mk('POST', '/api/tomorrow/tasks/' + t.id, { body: { action: 'bogus' }, token: TOKEN }), pTask(t.id)));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_action');
});
test('tasks/[taskId] POST：complete → 200 disposition=done', async () => {
  const t = seedTask('明天开会');
  const r = await call(await taskIdRoute.POST(mk('POST', '/api/tomorrow/tasks/' + t.id, { body: { action: 'complete' }, token: TOKEN }), pTask(t.id)));
  assert.equal(r.status, 200);
  assert.equal(r.body.task.disposition, 'done');
});

// ---------- task-states / tasks/[taskId]/state ----------
test('task-states GET：200 结构（items/muted/deferred/counts）', async () => {
  const r = await call(await taskStatesRoute.GET(mk('GET', '/api/tomorrow/task-states', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'list');
  assert.ok(Array.isArray(r.body.items));
  assert.ok(Array.isArray(r.body.muted));
  assert.ok(Array.isArray(r.body.deferred));
  assert.ok('counts' in r.body);
});
test('tasks/[taskId]/state POST：muted → task-states muted 桶', async () => {
  const t = seedTask('明天开会');
  const w = await call(await taskStateRoute.POST(mk('POST', '/api/tomorrow/tasks/' + t.id + '/state', { body: { state: 'muted' }, token: TOKEN }), pTask(t.id)));
  assert.equal(w.status, 200);
  assert.equal(w.body.state.state, 'muted');
  const g = await call(await taskStatesRoute.GET(mk('GET', '/api/tomorrow/task-states', { token: TOKEN })));
  assert.equal(g.body.counts.muted, 1);
  assert.equal(g.body.muted[0].taskId, t.id);
});
test('tasks/[taskId]/state POST：pending 恢复 → 桶清空', async () => {
  const t = seedTask('明天开会');
  await call(await taskStateRoute.POST(mk('POST', '/api/tomorrow/tasks/' + t.id + '/state', { body: { state: 'deferred' }, token: TOKEN }), pTask(t.id)));
  const w = await call(await taskStateRoute.POST(mk('POST', '/api/tomorrow/tasks/' + t.id + '/state', { body: { state: 'pending' }, token: TOKEN }), pTask(t.id)));
  assert.equal(w.status, 200);
  const g = await call(await taskStatesRoute.GET(mk('GET', '/api/tomorrow/task-states', { token: TOKEN })));
  assert.equal(g.body.counts.deferred, 0);
});
test('tasks/[taskId]/state POST：未知任务 → 404（不产生幽灵 taskState）', async () => {
  const r = await call(await taskStateRoute.POST(mk('POST', '/api/tomorrow/tasks/plan-nope/state', { body: { state: 'muted' }, token: TOKEN }), pTask('plan-nope')));
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'demo.not_found');
});

// ---------- feedback ----------
test('feedback POST：200 not_interested → feed 语义输入', async () => {
  const t = seedTask('明天开会');
  const r = await call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body: { taskId: t.id, kind: 'not_interested' }, token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'feedback');
  assert.ok(r.body.feedback.feedbackId);
});
test('feedback POST：M06 质量签从任务取主题，保留快回路的旧作用域', async () => {
  const task = seedTask('明天整理温莎测试文档');
  const request = (qualityTags) => mk('POST', '/api/tomorrow/feedback', {
    body: { taskId: task.id, kind: 'rating', rating: 'down', theme: 'ignored', qualityTags },
  });
  const created = await call(await feedbackRoute.POST(request(['over_selected'])));
  assert.equal(created.status, 200);
  assert.deepEqual(created.body.feedback.qualityTags, ['over_selected']);
  assert.equal(created.body.feedback.theme, null);
  assert.ok(created.body.feedback.qualityTopic);
  assert.notEqual(created.body.feedback.qualityTopic, 'ignored');
  const invalid = await call(await feedbackRoute.POST(request(['unknown'])));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.ok, false);
  assert.equal(invalid.body.code, 'demo.invalid_input');
});

test('feedback POST：非法 kind → 400', async () => {
  const t = seedTask('明天开会');
  const r = await call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body: { taskId: t.id, kind: 'bad' }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});
test('feedback/[id] DELETE：撤回后再次撤回 → 404', async () => {
  const t = seedTask('明天开会');
  const c = await call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body: { taskId: t.id, kind: 'dismiss' }, token: TOKEN })));
  const fid = c.body.feedback.feedbackId;
  const d = await call(await feedbackIdRoute.DELETE(mk('DELETE', '/api/tomorrow/feedback/' + fid, { token: TOKEN }), p(fid)));
  assert.equal(d.status, 200);
  assert.equal(d.body.removed, true);
  const again = await call(await feedbackIdRoute.DELETE(mk('DELETE', '/api/tomorrow/feedback/' + fid, { token: TOKEN }), p(fid)));
  assert.equal(again.status, 404);
});

// ---------- memory（路由级生命周期） ----------
test('memory POST：200 创建 global 事实', async () => {
  const r = await call(await memoryRoute.POST(mk('POST', '/api/tomorrow/memory', { body: { text: '每周五要给家里打电话', scope: 'global' }, token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.ok(r.body.fact.factId);
});
test('memory GET：200 列表命中', async () => {
  const r = await call(await memoryRoute.GET(mk('GET', '/api/tomorrow/memory?scope=global', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.ok(r.body.items.length >= 1);
});
test('memory/[id] PATCH：旧 version → 409 demo.conflict', async () => {
  const c = await call(await memoryRoute.POST(mk('POST', '/api/tomorrow/memory', { body: { text: '每月一号交房租', scope: 'global' }, token: TOKEN })));
  const r = await call(await memoryIdRoute.PATCH(mk('PATCH', '/api/tomorrow/memory/' + c.body.fact.factId, { body: { text: 'x', scope: 'global', version: 99 }, token: TOKEN }), p(c.body.fact.factId)));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'demo.conflict');
});
test('memory/[id] DELETE：200 删除后 GET 404', async () => {
  const c = await call(await memoryRoute.POST(mk('POST', '/api/tomorrow/memory', { body: { text: '临时记忆', scope: 'global' }, token: TOKEN })));
  const fid = c.body.fact.factId;
  const d = await call(await memoryIdRoute.DELETE(mk('DELETE', '/api/tomorrow/memory/' + fid, { body: { version: c.body.fact.version }, token: TOKEN }), p(fid)));
  assert.equal(d.status, 200);
  const g = await call(await memoryIdRoute.GET(mk('GET', '/api/tomorrow/memory/' + fid, { token: TOKEN }), p(fid)));
  assert.equal(g.status, 404);
  assert.equal(g.body.code, 'demo.not_found');
});
