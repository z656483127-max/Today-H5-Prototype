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
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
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

test('卡片反馈十二种原因通过 POST → Feed → 撤回读回；非法码不落盘，旧客户端仍可省略', async () => {
  const taskId = seedTask('核对卡片反馈原因').id;
  const feed = await route('feed');
  const get = async () => (await call(await feed.GET(mk('GET', '/api/tomorrow/feed')))).body;
  const post = reasonCode => feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', {
    body: { taskId, kind: 'dismiss', reasonCode },
  })).then(call);
  const catalog = (await get()).cardFeedbackReasons;
  const codes = 'incorrect poor_wording irrelevant incoherent unsupported_fact over_selected under_selected wrong_urgency_expression bug effect unresolved non_actionable'.split(' ');
  assert.deepEqual(Object.keys(catalog).sort(), [...codes].sort());
  for (const code of codes) {
    const r = await post(code);
    assert.equal(r.status, 200);
    assert.equal(r.body.feedback.reasonCode, code);
  }
  assert.equal((await post('constructor')).status, 400);
  assert.equal((await post(null)).status, 400);
  const loadCard = async () => (await get()).items.find(it => it.id === taskId);
  const card = await loadCard();
  assert.equal(card.decision, 'skip');
  assert.equal(card.feedbackItems.length, codes.length);
  assert.deepEqual(card.feedbackItems.map(f => f.reasonCode).sort(), [...codes].sort());
  for (const f of card.feedbackItems) assert.equal(f.reasonLabel, catalog[f.reasonCode]);
  const id = card.feedbackItems[0].id;
  assert.equal((await feedbackIdRoute.DELETE(mk('DELETE', '/api/tomorrow/feedback/' + id), p(id))).status, 200);
  assert.equal((await loadCard()).feedbackItems.length, 11);
  const legacy = await post(undefined);
  assert.equal(legacy.status, 200);
  assert.deepEqual((await loadCard()).feedbackItems.find(f => f.id === legacy.body.feedback.feedbackId),
    { id: legacy.body.feedback.feedbackId, kind: 'dismiss' });
});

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

test('Muse 丢回执：同账号获得单条撤回证明，默认重删和无依据的 ID 仍是 404', async () => {
  const id = 'fb-muse-withdrawal';
  const post = await call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', {
    body: { kind: 'rating', id, msgId: 'msg-receipt', rating: 'up' },
  })));
  assert.equal(post.status, 200);
  const undo = async (fid, actor = 'demo-operator', receipt = true) => {
    const req = mk('DELETE', '/api/tomorrow/feedback/' + fid, { token: auth.issueSession(actor) });
    if (receipt) req.headers.set('x-tomorrow-withdrawal-receipt', '1');
    return call(await feedbackIdRoute.DELETE(req, p(fid)));
  };
  assert.equal((await undo(id)).status, 200);
  const ack = await undo(id);
  assert.equal(ack.status, 200);
  assert.equal(ack.body.removed, true);
  assert.equal(ack.body.feedbackId, id);
  assert.equal(ack.body.replayed, true);
  assert.equal(ack.body.feedback, null);
  assert.equal((await undo(id, 'demo-operator', false)).status, 404);
  assert.equal((await undo('fb-never-submitted')).status, 404);
  assert.equal((await undo(id, 'other-owner')).status, 403);
  process.env.TOMORROW_DEMO_ACTOR = 'other-owner';
  try {
    assert.equal((await undo(id, 'other-owner')).status, 404);
  } finally { delete process.env.TOMORROW_DEMO_ACTOR; }
});

test('撤回收据写失败回滚判断投影，重试完成后才返回可重放的回执', async () => {
  const id = 'fb-receipt-rollback';
  const saved = await call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body: {
    kind: 'rating', rating: 'up', msgId: 'receipt-rollback', id,
  } })));
  assert.equal(saved.status, 200);
  const undo = () => {
    const req = mk('DELETE', '/api/tomorrow/feedback/' + id);
    req.headers.set('x-tomorrow-withdrawal-receipt', '1');
    return feedbackIdRoute.DELETE(req, p(id)).then(call);
  };
  const db = globalThis.__todaySqlite;
  db.exec("CREATE TEMP TRIGGER block_receipt BEFORE INSERT ON feedback_withdrawals BEGIN SELECT RAISE(ABORT, 'test receipt write failed'); END");
  try {
    const failed = await undo();
    assert.equal(failed.status, 503);
    assert.equal(failed.body.ok, false);
    assert.equal(db.prepare("SELECT count(*) AS n FROM tomorrow_projections WHERE target='judgment' AND target_id=? AND removed_at IS NULL").get(id).n, 1);
  } finally { db.exec('DROP TRIGGER block_receipt'); }
  assert.equal((await undo()).status, 200);
  assert.equal((await undo()).body.replayed, true);
});

test('旧版已删反馈与无事件的历史反馈：仅有确切撤回依据才能重放', async () => {
  const actor = 'demo-operator';
  const { recordEvent, deleteEvent } = await import('./events/record.js');
  const { defaultFeedbackStore } = await import('./feedback.js');
  const undo = (id) => {
    const req = mk('DELETE', '/api/tomorrow/feedback/' + id);
    req.headers.set('x-tomorrow-withdrawal-receipt', '1');
    return feedbackIdRoute.DELETE(req, p(id)).then(call);
  };
  // Before receipts: only an owner-scoped link tombstoned by feedback withdrawal is proof.
  const legacy = (id, reason) => {
    const saved = recordEvent({ actor, channel: 'feedback', text: id, forceNew: true,
      project: [{ target: 'judgment', targetId: id }] });
    assert.equal(saved.ok, true);
    assert.equal(deleteEvent({ actor, eventId: saved.eventId, reason }).ok, true);
  };
  legacy('fb-old-withdrawn', 'feedback_withdrawn');
  legacy('fb-cascade-only', 'user_explicit');
  assert.equal((await undo('fb-old-withdrawn')).body.replayed, true);
  assert.equal((await undo('fb-cascade-only')).status, 404);

  // Older JSON-only data has no SQLite projection. Persist positive evidence on explicit deletion.
  const fid = 'fb-json-only';
  assert.equal(defaultFeedbackStore().recordFeedback({ actor, feedbackId: fid, kind: 'dismiss', theme: 'legacy' }).ok, true);
  assert.equal((await undo(fid)).status, 200);
  assert.equal((await undo(fid)).body.replayed, true);
  const retryPost = await call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', {
    body: { id: fid, kind: 'dismiss', theme: 'replacement' },
  })));
  assert.equal(retryPost.status, 409);
});

test('内测主链：确认、同一任务的事件和 Feed、反馈撤回一起读回', async () => {
  const actor = 'demo-operator';
  const { listEventsFor } = await import('./discovery/eventReader.js');
  const planRoute = await route('plan');
  const confirmRoute = await route('plan/confirm');
  const feedRoute = await route('feed');
  const preview = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', {
    body: { text: '明天上午十点整理内测回执', operationId: 'plan-inner-test-roundtrip' },
  })));
  assert.equal(preview.status, 200);
  const confirm = () => confirmRoute.POST(mk('POST', '/api/tomorrow/plan/confirm', {
    body: { runId: preview.body.runId, draftVersion: preview.body.draftVersion, decision: 'approved' },
  }));
  const saved = await call(await confirm());
  assert.equal(saved.status, 200);
  const { taskId } = saved.body;
  const replay = await call(await confirm());
  assert.equal(replay.body.taskId, taskId);
  const db = globalThis.__todaySqlite;
  const projections = db.prepare("SELECT p.event_id FROM tomorrow_projections p JOIN tomorrow_events e USING(event_id) WHERE p.target=? AND p.target_id=? AND e.actor=? AND p.removed_at IS NULL");
  const taskEvents = projections.all('task', taskId, actor);
  assert.equal(taskEvents.length, 1);
  const event = listEventsFor(actor).find((e) => e.event_id === taskEvents[0].event_id);
  assert.equal(event?.tags.behavior?.value, 'inform');
  assert.match(event.tags.behavior.basis, /明天/);
  assert.equal(event.tags.behavior.source, 'rule');
  assert.ok(event.tags.T5);
  assert.ok(event.evidence_count >= 1);
  assert.equal(event.unique_count, 1, '同一冻结草案同一来源');
  assert.equal(event.freshUntil, saved.body.task.result.evidence.freshUntil);
  const detail = await call(await taskIdRoute.GET(mk('GET', '/api/tomorrow/tasks/' + taskId), pTask(taskId)));
  assert.equal(detail.body.task.executionStatus, 'succeeded');
  const card = async () => {
    const r = await call(await feedRoute.GET(mk('GET', '/api/tomorrow/feed')));
    assert.equal(r.status, 200);
    const item = r.body.items.find((it) => it.id === taskId);
    assert.ok(item, 'Feed 使用同一个 taskId');
    return item;
  };
  const before = await card();
  assert.notEqual(before.decision, 'skip');
  const mark = (kind) => feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body: { taskId, kind } }));
  const clicked = await call(await mark('not_interested'));
  assert.equal(clicked.status, 200);
  assert.equal((await card()).decision, 'skip');
  const fid = clicked.body.feedback.feedbackId;
  const [signal] = projections.all('judgment', fid, actor);
  assert.ok(signal);
  assert.ok(listEventsFor(actor).some((e) => e.event_id === signal.event_id));
  const other = await call(await mark('dismiss'));
  assert.equal(other.status, 200);
  const otherId = other.body.feedback.feedbackId;
  assert.notEqual(projections.get('judgment', otherId, actor)?.event_id, signal.event_id, '两个反馈须能独立撤回');
  const undo = (id) => feedbackIdRoute.DELETE(mk('DELETE', '/api/tomorrow/feedback/' + id), p(id));
  assert.equal((await undo(fid)).status, 200);
  assert.equal(projections.all('judgment', fid, actor).length, 0);
  assert.ok(!listEventsFor(actor).some((e) => e.event_id === signal.event_id), '被撤回的反馈不再进入事件消费者');
  assert.equal((await card()).decision, 'skip', '另一个判断仍生效');
  assert.equal((await undo(otherId)).status, 200);
  assert.equal((await card()).decision, before.decision);
});


test('反馈写入中断：隐藏未完成记录，同 ID 同内容重试只发布一次', async () => {
  const task = seedTask('写入恢复用例');
  const db = globalThis.__todaySqlite;
  const state = () => JSON.parse(fs.readFileSync(process.env.TOMORROW_STATE_PATH, 'utf8'));
  const request = (id, kind = 'dismiss') => feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', {
    body: { taskId: task.id, kind, id, quality: { helpfulness: 'yes', accuracy: 'ok', timing: 'good' } },
  }));
  const actor = 'demo-operator';
  const votes = () => state().qualityLogs[actor]?.helpfulness?.yes || 0;
  const before = votes();
  let failed;
  db.exec(`CREATE TEMP TRIGGER reject_judgment BEFORE INSERT ON tomorrow_projections
    WHEN NEW.target='judgment' BEGIN SELECT RAISE(ABORT, 'test write interrupted'); END`);
  try {
    failed = await call(await request());
  } finally { db.exec('DROP TRIGGER reject_judgment'); }
  assert.equal(failed.status, 503);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.code, 'store.unavailable');
  const id = failed.body.feedbackId;
  assert.ok(id);
  assert.ok(!state().feedbacks.some((f) => f.feedbackId === id));
  assert.ok(state().pendingFeedbacks.some((p) => p.feedback.feedbackId === id));
  assert.equal((await call(await request(id, 'not_interested'))).status, 409);
  assert.equal((await call(await request(id))).status, 200);
  assert.equal((await call(await request(id))).status, 409);
  assert.equal(state().feedbacks.filter((f) => f.feedbackId === id).length, 1);
  assert.ok(!state().pendingFeedbacks.some((p) => p.feedback.feedbackId === id));
  assert.equal(votes(), before + 1);
  assert.equal(db.prepare("SELECT count(*) AS count FROM tomorrow_projections WHERE target='judgment' AND target_id=? AND removed_at IS NULL").get(id).count, 1);
});

test('撤回跨存储重试：SQLite 失败回滚，JSON 替换失败保留 owner，同一 ID 再次完成', async () => {
  const task = seedTask('单条撤回失败重试');
  const ids = [];
  for (const kind of ['not_interested', 'dismiss']) {
    const r = await call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body: { kind, taskId: task.id } })));
    assert.equal(r.status, 200);
    ids.push(r.body.feedback.feedbackId);
  }
  const [target, other] = ids;
  const db = globalThis.__todaySqlite;
  const active = (id) => db.prepare("SELECT count(*) AS n FROM tomorrow_projections WHERE target='judgment' AND target_id=? AND removed_at IS NULL").get(id).n;
  const jsonIds = () => JSON.parse(fs.readFileSync(process.env.TOMORROW_STATE_PATH, 'utf8')).feedbacks.map((f) => f.feedbackId);
  const undo = () => feedbackIdRoute.DELETE(mk('DELETE', '/api/tomorrow/feedback/' + target), p(target));
  db.exec(`CREATE TEMP TRIGGER reject_retirement BEFORE UPDATE OF removed_at ON tomorrow_projections
    WHEN OLD.target='judgment' BEGIN SELECT RAISE(ABORT, 'test retire interrupted'); END`);
  try {
    const failed = await call(await undo());
    assert.equal(failed.status, 503);
    assert.equal(failed.body.ok, false);
    assert.equal(failed.body.code, 'store.unavailable');
  } finally { db.exec('DROP TRIGGER reject_retirement'); }
  assert.ok(jsonIds().includes(target));
  assert.equal(active(target), 1);

  const rename = fs.renameSync;
  fs.renameSync = function (source, dest) {
    if (dest === process.env.TOMORROW_STATE_PATH) throw new Error('test final rename failure');
    return rename.call(this, source, dest);
  };
  try {
    const failed = await call(await undo());
    assert.equal(failed.status, 503);
    assert.equal(failed.body.code, 'store.unavailable');
  } finally { fs.renameSync = rename; }
  assert.ok(jsonIds().includes(target));
  assert.equal(active(target), 0);
  assert.equal(active(other), 1);
  const recovered = await call(await undo());
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.feedback.feedbackId, target);
  assert.ok(!jsonIds().includes(target));
  assert.ok(jsonIds().includes(other));
  assert.equal(active(other), 1);
});

test('旧版已删 JSON 的孤立投影不能被新 POST 认领，原 owner 可补偿撤回', async () => {
  const task = seedTask('历史撤回补偿');
  const id = 'fb-legacy-repair';
  const mark = () => feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body: { taskId: task.id, id, kind: 'dismiss' } }));
  const created = await call(await mark());
  assert.equal(created.status, 200);
  const stateFile = process.env.TOMORROW_STATE_PATH;
  const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  data.feedbacks = data.feedbacks.filter((f) => f.feedbackId !== id);
  fs.writeFileSync(stateFile, JSON.stringify(data));
  assert.equal((await call(await mark())).status, 409);
  const after = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.ok(!after.feedbacks.some((f) => f.feedbackId === id));
  assert.ok(!after.pendingFeedbacks.some((p) => p.feedback.feedbackId === id));
  const undo = () => feedbackIdRoute.DELETE(mk('DELETE', '/api/tomorrow/feedback/' + id), p(id));
  const repaired = await call(await undo());
  assert.equal(repaired.status, 200);
  assert.equal(repaired.body.reconciled, true);
  assert.equal(repaired.body.feedbackId, id);
  assert.equal((await call(await undo())).status, 404);
  assert.equal((await call(await mark())).status, 409);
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

const planRoute = await route('plan');
const confirmRoute = await route('plan/confirm');
const messagesRoute = await route('messages');
const { planTaskId } = await import('../../server/tomorrow/planService.js');
const voicePreview = async (body, token = TOKEN) => call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body, token })));
const voiceDecision = async (run, decision, token = TOKEN) => call(await confirmRoute.POST(mk('POST', '/api/tomorrow/plan/confirm', {
  body: { runId: run.runId, draftVersion: run.draftVersion, decision }, token,
})));
const voiceHistory = async (conversationId, token = TOKEN) => call(await messagesRoute.GET(mk('GET',
  '/api/tomorrow/messages?conversationId=' + encodeURIComponent(conversationId), { token })));

test('口述草案：同轮并发重放同一草案，旁聊只留一对消息；重复确认只创建一个任务', async () => {
  const input = { text: '明天下午三点准备演示材料', conversationId: 'side-voice-race', turnId: 'voice-race' };
  const [a, b] = await Promise.all([voicePreview(input), voicePreview(input)]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(a.body.runId, b.body.runId);
  assert.deepEqual([a.body.duplicate, b.body.duplicate].sort(), [false, true]);
  const id = planTaskId(a.body.operationId);
  assert.ok(!store.store.tasks.get(id));
  const { body: history } = await voiceHistory(input.conversationId);
  assert.deepEqual(history.items.map(m => [m.id, m.role]), [['assistant-voice-race', 'assistant'], ['user-voice-race', 'user']]);
  assert.equal(history.items[0].planRunId, a.body.runId);
  assert.equal(history.items[1].text, input.text);
  assert.ok(!(await voiceHistory('main')).body.items.some(m => m.id === 'user-voice-race'));
  assert.equal((await voicePreview({ ...input, text: '明天去另一个地方' })).status, 409);
  const approved = await voiceDecision(a.body, 'approved');
  const replay = await voiceDecision(b.body, 'approved');
  assert.equal(approved.status, 200); assert.equal(replay.status, 200);
  assert.equal(approved.body.taskId, id); assert.equal(replay.body.taskId, id);
  assert.equal(replay.body.duplicate, true);
  assert.equal((await voiceHistory(input.conversationId)).body.items.length, 2);
});

test('口述草案：同一轮次编号按会话与账号隔离，拒绝不建任务', async () => {
  const input = { text: '明天上午整理周会记录', conversationId: 'side-voice-scope', turnId: 'voice-scope' };
  const side = await voicePreview(input);
  const main = await voicePreview({ ...input, conversationId: 'main' });
  assert.equal(side.status, 200); assert.equal(main.status, 200);
  assert.notEqual(main.body.runId, side.body.runId);
  assert.equal((await voiceHistory('main')).body.items.find(m => m.id === 'assistant-voice-scope').planRunId, main.body.runId);
  const other = auth.issueSession('voice-alt-owner');
  assert.equal((await voicePreview(input, other)).status, 403);
  const previousOwner = process.env.TOMORROW_DEMO_ACTOR;
  try {
    process.env.TOMORROW_DEMO_ACTOR = 'voice-alt-owner';
    assert.deepEqual((await voiceHistory(input.conversationId, other)).body.items, []);
    assert.equal((await voiceDecision(side.body, 'approved', other)).status, 403);
    const alt = await voicePreview(input, other);
    assert.equal(alt.status, 200);
    assert.notEqual(alt.body.runId, side.body.runId);
    assert.equal((await voiceHistory(input.conversationId, other)).body.items[0].planRunId, alt.body.runId);
  } finally {
    if (previousOwner === undefined) delete process.env.TOMORROW_DEMO_ACTOR;
    else process.env.TOMORROW_DEMO_ACTOR = previousOwner;
  }
  assert.equal((await voiceHistory(input.conversationId)).body.items[0].planRunId, side.body.runId);
  const rejected = await voiceDecision(side.body, 'rejected');
  assert.equal(rejected.status, 200); assert.equal(rejected.body.executed, false);
  assert.equal((await voiceDecision(side.body, 'approved')).status, 409);
  assert.ok(!store.store.tasks.get(planTaskId(side.body.operationId)));
});

test('口述草案：字段必须成对且不可覆写 operationId；无会话 401；旧预览契约仍可使用', async () => {
  const base = { text:'明天下午整理会议材料' };
  for (const fields of [{ conversationId:'side-only' }, { turnId:'only-turn' },
    { conversationId:'side-bad',turnId:'bad turn' },
    { conversationId:'side-bad',turnId:'valid',operationId:'override' }]) {
    const res = await voicePreview({ ...base, ...fields });
    assert.equal(res.status, 400); assert.equal(res.body.code, 'demo.invalid_input');
  }
  assert.equal((await voicePreview({ ...base, conversationId:'side-auth', turnId:'voice-auth' }, null)).status, 401);
  const legacy = await voicePreview({ ...base, operationId:'voice-test-legacy' });
  assert.equal(legacy.status, 200); assert.equal(legacy.body.operationId, 'voice-test-legacy');
});

test('语音与普通聊天争用同一轮：先占者保留原消息，另一条路径 409，冲突不留下草案', async () => {
  const chat = await import(pathToFileURL(path.join(ROOT, 'app/api/chat/route.js')).href);
  const { createMessageStore } = await import('./messageStore.js');
  const messages = createMessageStore();
  const actor = 'demo-operator', text = '明天下午三点准备演示材料';
  const input = { text, conversationId: 'side-voice-claim', turnId: 'chat-claimed' };
  store.store.runs.get('run-archtest-probe'); // Open the isolated SQLite store also when filtering to this single test.
  const countRuns = () => globalThis.__todaySqlite.prepare('SELECT COUNT(*) AS n FROM runs').get().n;
  // Ordinary chat has persisted the user message; its assistant may still be generating.
  assert.ok(messages.append({ actor, conversationId: input.conversationId, id: 'user-' + input.turnId, role: 'user', text }).ok);
  const before = countRuns();
  const collision = await voicePreview(input);
  assert.equal(collision.status, 409);
  assert.equal(countRuns(), before);
  assert.deepEqual((await voiceHistory(input.conversationId)).body.items.map(m => m.role), ['user']);

  const next = { ...input, turnId: 'plan-claimed' };
  const preview = await voicePreview(next);
  assert.equal(preview.status, 200);
  const reply = await chat.POST(mk('POST', '/api/chat', { body: { ...next, noTools: true } }));
  assert.equal(reply.status, 409);
  assert.equal((await reply.json()).ok, false);
  const persisted = (await voiceHistory(input.conversationId)).body.items;
  assert.equal(persisted.find(m => m.id === 'assistant-plan-claimed').planRunId, preview.body.runId);
  assert.equal(persisted.length, 3);
});
