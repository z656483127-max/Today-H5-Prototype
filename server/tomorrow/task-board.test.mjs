// P0 任务系统 API 测试（2026-12-12）：项目 CRUD / 父子任务 / 依赖环 / 看板分组与拖拽 / 开关回落。
// 直调 route handler + 隔离数据目录（mkdtemp），沿用 task-page-actions.test.mjs 的 demo-session 夹具；
// 数据库走真实 SQLite + 全部迁移（含 052_task_projects_board.sql），验的是路由→应用→存储整条链。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskboard-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression-rules.json');
process.env.PUSH_SUBSCRIPTIONS_PATH = path.join(dir, 'push-subscriptions.json');
process.env.PUSH_VAPID_PRIVATE = Buffer.alloc(32, 7).toString('base64url');
process.env.P5_SESSION_SECRET = 'taskboard-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_TASK_BOARD = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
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
const projectsRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'projects', 'route.js')).href);
const projectRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'projects', '[projectId]', 'route.js')).href);
const boardRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tasks', 'board', 'route.js')).href);
const taskRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tasks', '[taskId]', 'route.js')).href);
const tasksRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tasks', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const pProject = (projectId) => ({ params: Promise.resolve({ projectId }) });
const pTask = (taskId) => ({ params: Promise.resolve({ taskId }) });

const projectPost = async (body) => call(await projectsRoute.POST(mk('POST', '/api/tomorrow/projects', { body })));
const projectList = async () => call(await projectsRoute.GET(mk('GET', '/api/tomorrow/projects')));
const projectPatch = async (id, body) => call(await projectRoute.PATCH(mk('PATCH', '/api/tomorrow/projects/' + id, { body }), pProject(id)));
const projectDelete = async (id) => call(await projectRoute.DELETE(mk('DELETE', '/api/tomorrow/projects/' + id), pProject(id)));
const board = async (query = '') => call(await boardRoute.GET(mk('GET', '/api/tomorrow/tasks/board' + query)));
const taskPatch = async (id, body) => call(await taskRoute.PATCH(mk('PATCH', '/api/tomorrow/tasks/' + id, { body }), pTask(id)));
const taskList = async () => call(await tasksRoute.GET(mk('GET', '/api/tomorrow/tasks?limit=50')));

let seq = 0;
function seedTask(text, patch = {}) {
  seq += 1;
  const id = 'p0-task-' + seq + '-' + Math.random().toString(36).slice(2, 7);
  store.store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', ...patch });
  return store.store.tasks.get(id);
}
const byId = (body, id) => (body.items || body.columns?.flatMap((column) => column.items) || []).find((item) => item.id === id);

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ============ 项目 CRUD ============

test('项目 CRUD①：POST 建项目（默认色/显式色）→ GET 列表可见；空名/非法颜色 400；同名 409', async () => {
  const created = await projectPost({ name: '工作' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.object, 'project');
  assert.match(created.body.project.id, /^prj-/);
  assert.equal(created.body.project.color, '#5B8DEF', '未给颜色用默认色');
  assert.equal(created.body.project.status, 'active');

  const colored = await projectPost({ name: '生活', color: '#12abEF' });
  assert.equal(colored.status, 201);
  assert.equal(colored.body.project.color, '#12ABEF');

  const list = await projectList();
  assert.equal(list.status, 200);
  assert.ok(byId(list.body, created.body.project.id), '列表含新建项目');
  assert.ok(byId(list.body, colored.body.project.id));

  assert.equal((await projectPost({ name: '   ' })).status, 400);
  assert.equal((await projectPost({ name: '坏色', color: 'red' })).status, 400);
  const dup = await projectPost({ name: '工作' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'demo.conflict');
  const dupCase = await projectPost({ name: '工作' });
  assert.equal(dupCase.status, 409, '同名冲突大小写/重复都挡住');
});

test('项目 CRUD②：PATCH 改名/颜色/归档；非法字段 400；DELETE 后列表消失、重复删 404', async () => {
  const created = await projectPost({ name: '项目-改' });
  assert.equal(created.status, 201);
  const id = created.body.project.id;

  const renamed = await projectPatch(id, { name: '项目-改名', color: '#abcdef', status: 'archived' });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.project.name, '项目-改名');
  assert.equal(renamed.body.project.color, '#ABCDEF');
  assert.equal(renamed.body.project.status, 'archived');

  assert.equal((await projectPatch(id, { color: 'blue' })).status, 400);
  assert.equal((await projectPatch(id, { bogus: 1 })).status, 400);
  assert.equal((await projectPatch(id, {})).status, 400);
  assert.equal((await projectPatch('prj-missing', { name: 'x' })).status, 404);

  const removed = await projectDelete(id);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  const list = await projectList();
  assert.equal(byId(list.body, id), undefined, '删除后列表不再出现');
  assert.equal((await projectDelete(id)).status, 404);
});

// ============ 父子任务 ============

test('子任务：PATCH parentId 落库（列表/单任务都可见）；自环/互指 409；父任务不存在 400；可清空', async () => {
  const parent = seedTask('父任务');
  const child = seedTask('子任务');
  const grandchild = seedTask('孙任务');

  const linked = await taskPatch(child.id, { parentId: parent.id });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(linked.body.task.parentId, parent.id);

  const list = await taskList();
  assert.equal(list.status, 200);
  assert.equal(byId(list.body, child.id).parentId, parent.id, '任务列表返回 parentId');

  const deep = await taskPatch(grandchild.id, { parentId: child.id });
  assert.equal(deep.status, 200, '多级父子链合法');
  assert.equal(deep.body.task.parentId, child.id);

  const self = await taskPatch(child.id, { parentId: child.id });
  assert.equal(self.status, 409);
  assert.equal(self.body.code, 'demo.cycle');

  const mutual = await taskPatch(parent.id, { parentId: grandchild.id });
  assert.equal(mutual.status, 409, '父→子→孙 再把父挂到孙上会成环');
  assert.equal(mutual.body.code, 'demo.cycle');

  const missing = await taskPatch(child.id, { parentId: 'no-such-task' });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'demo.invalid_input');

  const cleared = await taskPatch(child.id, { parentId: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.task.parentId, null);
});

// ============ 依赖环检测 ============

test('依赖环：A→B→C 链合法；C→A 409 并回报环路径；自依赖 409；未知依赖 400；空数组清空', async () => {
  const a = seedTask('依赖A');
  const b = seedTask('依赖B');
  const c = seedTask('依赖C');

  const ab = await taskPatch(a.id, { dependsOn: [b.id] });
  assert.equal(ab.status, 200, JSON.stringify(ab.body));
  assert.deepEqual(ab.body.task.dependsOn, [b.id]);
  assert.equal((await taskPatch(b.id, { dependsOn: [c.id] })).status, 200);

  const cycle = await taskPatch(c.id, { dependsOn: [a.id] });
  assert.equal(cycle.status, 409);
  assert.equal(cycle.body.code, 'demo.cycle');
  assert.match(cycle.body.message, /→/, '环路径给人看');
  assert.equal(store.store.tasks.get(c.id).dependsOn.length, 0, '被拒的写入不落库');

  const self = await taskPatch(a.id, { dependsOn: [a.id] });
  assert.equal(self.status, 409);
  assert.equal(self.body.code, 'demo.cycle');

  const unknown = await taskPatch(a.id, { dependsOn: ['ghost-task'] });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'demo.invalid_input');

  const cleared = await taskPatch(a.id, { dependsOn: [] });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.task.dependsOn, []);
});

test('依赖菱形：A→B/C，B/C→D 不是环；重复依赖去重；依赖字段随任务列表返回', async () => {
  const a = seedTask('菱形A');
  const b = seedTask('菱形B');
  const c = seedTask('菱形C');
  const d = seedTask('菱形D');
  assert.equal((await taskPatch(d.id, { dependsOn: [] })).status, 200);
  assert.equal((await taskPatch(b.id, { dependsOn: [d.id, d.id] })).status, 200);
  assert.equal((await taskPatch(c.id, { dependsOn: [d.id] })).status, 200);
  const diamond = await taskPatch(a.id, { dependsOn: [b.id, c.id, b.id] });
  assert.equal(diamond.status, 200, JSON.stringify(diamond.body));
  assert.deepEqual(diamond.body.task.dependsOn, [b.id, c.id], '重复 id 去重且保序');
  const list = await taskList();
  assert.deepEqual(byId(list.body, a.id).dependsOn, [b.id, c.id]);
});

// ============ 优先级 / 标签 / 项目归属 ============

test('组织字段：priority 三档+null、tags 去空白去重、projectId 归属；非法值/空 PATCH/未知字段 400', async () => {
  const task = seedTask('组织字段');
  const project = await projectPost({ name: '项目-组织' });

  const updated = await taskPatch(task.id, {
    priority: 'high',
    tags: [' 工作 ', 'Work', 'work', '紧急', '  '],
    projectId: project.body.project.id,
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.task.priority, 'high');
  assert.deepEqual(updated.body.task.tags, ['工作', 'Work', '紧急'], '大小写去重+去空白');
  assert.equal(updated.body.task.projectId, project.body.project.id);
  assert.equal(updated.body.changed, true);
  assert.equal(updated.body.task.version, 2, '组织字段推进内容版本');

  assert.equal((await taskPatch(task.id, { priority: 'urgent' })).status, 400);
  assert.equal((await taskPatch(task.id, { tags: 'x' })).status, 400);
  assert.equal((await taskPatch(task.id, { tags: ['a'].concat(Array.from({ length: 8 }, (_, i) => 't' + i)) })).status, 400, '标签超 8 个');
  assert.equal((await taskPatch(task.id, { projectId: 'prj-nope' })).status, 400);
  assert.equal((await taskPatch(task.id, {})).status, 400);
  assert.equal((await taskPatch(task.id, { name: 'x' })).status, 400, 'PATCH 只管组织字段');
  assert.equal((await taskPatch(task.id, { boardStatus: 'done', priority: 'low' })).status, 400, '看板移动不与组织字段混提交');
  assert.equal((await taskPatch(task.id, { priority: null })).status, 200, 'priority 可清空');
  assert.equal(store.store.tasks.get(task.id).priority, null);
});

// ============ 看板分组 ============

test('看板：三列+计数，优先级排序（高→中→低→未设），旧 done 任务进已完成列，拖拽改列并同步处置轴', async () => {
  const project = await projectPost({ name: '项目-看板' });
  const projectId = project.body.project.id;
  const high = seedTask('高优任务');
  const med = seedTask('中优任务');
  const low = seedTask('低优任务');
  assert.equal((await taskPatch(high.id, { priority: 'high', projectId })).status, 200);
  assert.equal((await taskPatch(med.id, { priority: 'med', projectId })).status, 200);
  assert.equal((await taskPatch(low.id, { priority: 'low' })).status, 200);

  const initial = await board();
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  assert.deepEqual(initial.body.columns.map((column) => column.key), ['todo', 'in_progress', 'done']);
  assert.deepEqual(initial.body.columns.map((column) => column.title), ['待办', '进行中', '已完成']);
  const todoIds = initial.body.columns[0].items.map((item) => item.id);
  assert.ok(todoIds.indexOf(high.id) < todoIds.indexOf(med.id), '高优在中优前');
  assert.ok(todoIds.indexOf(med.id) < todoIds.indexOf(low.id), '中优在低优前');
  assert.equal(initial.body.counts.todo, initial.body.columns[0].items.length);
  assert.equal(initial.body.total, initial.body.counts.todo + initial.body.counts.in_progress + initial.body.counts.done);

  // 拖拽：todo → in_progress
  const moving = await taskPatch(low.id, { boardStatus: 'in_progress' });
  assert.equal(moving.status, 200, JSON.stringify(moving.body));
  assert.equal(moving.body.task.boardStatus, 'in_progress');
  assert.equal(moving.body.task.disposition, 'pending');
  const afterMove = await board();
  assert.ok(afterMove.body.columns[1].items.some((item) => item.id === low.id), '低优出现在进行中列');

  // 拖拽：in_progress → done，处置轴同步 done
  const done = await taskPatch(low.id, { boardStatus: 'done' });
  assert.equal(done.status, 200);
  assert.equal(done.body.task.boardStatus, 'done');
  assert.equal(done.body.task.disposition, 'done');
  assert.ok(done.body.task.completedAt, 'done 记完成时间');
  const afterDone = await board();
  assert.ok(afterDone.body.columns[2].items.some((item) => item.id === low.id), '完成列含新拖入任务');

  // 拖回 todo：处置轴恢复 pending，完成时间清空
  const back = await taskPatch(low.id, { boardStatus: 'todo' });
  assert.equal(back.status, 200);
  assert.equal(back.body.task.disposition, 'pending');
  assert.equal(back.body.task.completedAt, null);

  // 项目筛选只看该项目任务
  const filtered = await board('?projectId=' + encodeURIComponent(projectId));
  assert.equal(filtered.status, 200);
  const filteredIds = filtered.body.columns.flatMap((column) => column.items.map((item) => item.id));
  assert.ok(filteredIds.includes(high.id) && filteredIds.includes(med.id));
  assert.ok(!filteredIds.includes(low.id), '未归属该项目的任务不出现');
  assert.equal((await board('?projectId=prj-missing')).status, 404);
});

test('看板：历史 disposition=done 但 board_status 缺省的任务归「已完成」；已取消任务不进看板', async () => {
  const legacyDone = seedTask('历史已完成');
  store.store.tasks.update(legacyDone.id, { disposition: 'done' });
  const cancelled = seedTask('已取消');
  store.store.tasks.update(cancelled.id, { disposition: 'cancelled', status: 'canceled' });

  const view = await board();
  assert.equal(view.status, 200);
  assert.ok(view.body.columns[2].items.some((item) => item.id === legacyDone.id), '旧 done 任务不丢');
  const allIds = view.body.columns.flatMap((column) => column.items.map((item) => item.id));
  assert.ok(!allIds.includes(cancelled.id), '取消任务不进看板');

  const rejected = await taskPatch(cancelled.id, { boardStatus: 'in_progress' });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.code, 'demo.illegal_transition');
});

test('开关：TOMORROW_TASK_BOARD=0 时看板/项目端点显式 404，恢复后可用', async () => {
  process.env.TOMORROW_TASK_BOARD = '0';
  try {
    const view = await board();
    assert.equal(view.status, 404);
    assert.equal(view.body.code, 'demo.feature_disabled');
    const created = await projectPost({ name: '关掉时不许建' });
    assert.equal(created.status, 404);
    assert.equal(created.body.code, 'demo.feature_disabled');
    const task = seedTask('关掉时不许拖');
    const move = await taskPatch(task.id, { boardStatus: 'done' });
    assert.equal(move.status, 404);
  } finally {
    process.env.TOMORROW_TASK_BOARD = '1';
  }
  const reopened = await board();
  assert.equal(reopened.status, 200);
});
