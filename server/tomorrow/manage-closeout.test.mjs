// 管理收尾批次（#11 closeout）专项反例/正例：
//   1) 旧偏好写口（upsertPref/deletePref + HTTP 路由）确实迁到新版 CAS 权威；
//   2) memory.edit 授权在既有记忆编辑通道上生效（各域自身 CAS/撤销链不变）；
//   3) report 只做对象级收窄（呈现/自动投递），不扩主题、不改算法参数，撤回/换版本重新判定；
//   4) 队列重启恢复：queued 操作可重放，执行前重验授权与目标版本；
//   5) 真实入口接线：manage 路由在账号模式下可用（不 404），recover 走 guardian 内部鉴权。
// 隔离：临时目录 + SQLite；不读仓内 .data/；不联网；不启动 Next 进程（路由/中间件直接调用）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manage-closeout-'));
const NOW = 1_800_000_000_000;
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression.json');
process.env.TOMORROW_WAKE_PATH = path.join(dir, 'wake.json');
process.env.TOMORROW_BRAKE_PATH = path.join(dir, 'brake.json');
process.env.P5_SESSION_SECRET = 'manage-closeout-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.MANAGE_BYPASS = '1';
process.env.GUARDIAN_TOKEN = 'closeout-guardian-token';
process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = 'http://127.0.0.1:9';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const candidate of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const imp = (...parts) => import(pathToFileURL(path.join(ROOT, ...parts)).href);
const { store } = await imp('server', 'store', 'index.js');
const { createFeedbackStore, defaultFeedbackStore } = await imp('server', 'tomorrow', 'feedback.js');
const { listPrefs, upsertPref, deletePref } = await imp('server', 'tomorrow', 'preferences.js');
const memoryApp = await imp('server', 'tomorrow', 'application', 'memory.js');
const { createManageService } = await imp('server', 'tomorrow', 'application', 'manage.js');
const { objectReportFor } = await imp('server', 'tomorrow', 'readModels', 'reportPolicy.js');
const { reviewNotificationBrake, judgeSpeakWorth } = await imp('server', 'tomorrow', 'brakePolicy.js');
const { createBrakeStore } = await imp('server', 'tomorrow', 'brake.js');
const D = await imp('server', 'tomorrow', 'judge', 'decide.js');
const auth = await imp('server', 'p5', 'auth.js');
const prefsRoute = await imp('app', 'api', 'tomorrow', 'preferences', 'route.js');
const prefsIdRoute = await imp('app', 'api', 'tomorrow', 'preferences', '[id]', 'route.js');
const memoryIdRoute = await imp('app', 'api', 'tomorrow', 'memory', '[id]', 'route.js');
const memoryRefreshRoute = await imp('app', 'api', 'tomorrow', 'memory', '[id]', 'refresh', 'route.js');
const recoverRoute = await imp('app', 'api', 'tomorrow', 'manage', 'recover', 'route.js');
const { middleware } = await imp('middleware.js');

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const fb = createFeedbackStore({ filePath: path.join(dir, 'feedback-closeout.json'), now: () => NOW });
const TOKEN = auth.issueSession('demo-operator');

function snapshot(actor) { return store.managementPreferences.read(actor).snapshot; }
function cas(actor, operationId, payload, snap = snapshot(actor)) {
  return store.managementPreferences.compareAndSet({ actor, operationId, expectedVersion: snap.version, expectedHash: snap.contentHash, payload, nowMs: NOW });
}
function grant(actor, capabilityId, operationId) {
  return cas(actor, operationId, { type: 'grant', capabilityId, state: 'granted', expectedCapabilityVersion: 0 });
}
function revoke(actor, capabilityId, operationId) {
  const state = store.managementPreferences.read(actor).state;
  return cas(actor, operationId, { type: 'grant', capabilityId, state: 'revoked', expectedCapabilityVersion: state.capabilities[capabilityId].version });
}
function mk(method, url, { body, token = TOKEN, headers = {} } = {}) {
  return new Request('http://local' + url, {
    method,
    headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

// ============ 1. report 策略：对象级收窄、撤回、换版本重新判定 ============
test('report 策略：MANAGE_BYPASS 关=不生效；开态只命中本人同任务同版本的有效 report', () => {
  const task = { id: 'plan-policy', version: 7, createdAt: 'v0' };
  const rows = [
    { feedbackId: 'fb-report', actor: 'report-owner', taskId: task.id, kind: 'rating', rating: 'down', reportScope: 'task_version', reportTargetVersion: 7 },
    { feedbackId: 'fb-plain-down', actor: 'report-owner', taskId: task.id, kind: 'rating', rating: 'down' },
    { feedbackId: 'fb-old-version', actor: 'report-owner', taskId: task.id, kind: 'rating', rating: 'down', reportScope: 'task_version', reportTargetVersion: 6 },
    { feedbackId: 'fb-other-actor', actor: 'other-owner', taskId: task.id, kind: 'rating', rating: 'down', reportScope: 'task_version', reportTargetVersion: 7 },
  ];
  const feedback = { listFeedback: () => rows };
  try {
    process.env.MANAGE_BYPASS = '0';
    assert.deepEqual(objectReportFor({ actor: 'report-owner', task, feedback }), { active: false, feedbackIds: [] }, '默认关：不读 report 派生');
    process.env.MANAGE_BYPASS = '1';
    const hit = objectReportFor({ actor: 'report-owner', task, feedback });
    assert.equal(hit.active, true);
    assert.deepEqual(hit.feedbackIds, ['fb-report'], '普通 downvote / 旧版本 / 他人 report 都不算');
    assert.deepEqual(objectReportFor({ actor: 'report-owner', task: { ...task, version: 8 }, feedback }), { active: false, feedbackIds: [], version: 8 }, '换版本后重新判定');
    assert.deepEqual(objectReportFor({ actor: 'report-owner', task: { ...task, id: 'plan-other' }, feedback: { listFeedback: () => rows }, env: { MANAGE_BYPASS: '0' } }), { active: false, feedbackIds: [] }, '显式 env 关态');
  } finally { process.env.MANAGE_BYPASS = '1'; }
});

test('report 策略：缺失读取端口/任务时明确 inactive，不抛异常', () => {
  const task = { id: 'plan-x', version: 1 };
  assert.deepEqual(objectReportFor({ actor: 'a', task, feedback: undefined }), { active: false, feedbackIds: [], unavailable: true });
  assert.deepEqual(objectReportFor({ actor: 'a', task: undefined, feedback: { listFeedback: () => [] } }), { active: false, feedbackIds: [], unavailable: true });
  assert.deepEqual(objectReportFor({ actor: 'a', task, feedback: { listFeedback: () => [] } }), { active: false, feedbackIds: [], version: 1 });
});

test('report 落库：合法形状=rating/down+taskId+目标版本；非法组合整体拒绝；撤回后不再命中', () => {
  const actor = 'report-store-owner';
  const task = { id: 'plan-store', version: 'v1' };
  const record = (extra) => fb.recordFeedback({ actor, taskId: task.id, kind: 'rating', rating: 'down', theme: null, ...extra });
  assert.equal(record({ reportTargetVersion: 'v1', kind: 'not_interested' }).ok, false, '非 rating/down 不得带 reportTargetVersion');
  assert.equal(fb.recordFeedback({ actor, kind: 'rating', rating: 'up', taskId: task.id, reportTargetVersion: 'v1' }).ok, false);
  assert.equal(record({ reportTargetVersion: { nested: true } }).ok, false, '目标版本类型非法');
  const saved = fb.recordFeedback({ feedbackId: 'fb-report-store', actor, taskId: task.id, theme: null, kind: 'rating', rating: 'down', reportTargetVersion: 'v1' });
  assert.equal(saved.ok, true);
  const row = fb.listFeedback({ actor, taskId: task.id }).find((f) => f.feedbackId === 'fb-report-store');
  assert.equal(row.theme, null, 'report 不写主题（不扩主题偏好）');
  assert.equal(row.reportScope, 'task_version');
  assert.equal(objectReportFor({ actor, task, feedback: fb }).active, true);
  assert.equal(objectReportFor({ actor, task: { ...task, version: 'v2' }, feedback: fb }).active, false);
  assert.equal(fb.revokeFeedback({ feedbackId: 'fb-report-store', actor }).ok, true);
  assert.equal(objectReportFor({ actor, task, feedback: fb }).active, false, '撤回后恢复默认判定');
});

// ============ 2. 判定/推送消费者：只收窄呈现与自动投递 ============
const mkTask = (id, text, extra = {}) => ({ id, name: text, description: text, taskType: 'plan', status: 'succeeded', disposition: 'pending', createdAt: new Date().toISOString(), version: 1, result: { title: text, items: [{ what: text }], evidence: { sourceText: text, quotes: [text] }, uncertainties: [] }, ...extra });
function fakeFb({ states = {}, kinds = {}, items = {} } = {}) {
  return {
    getTaskState: ({ taskId }) => states[taskId] || null,
    feedbackKindsFor: ({ taskId }) => kinds[taskId] || [],
    listFeedback: ({ taskId }) => items[taskId] || [],
    listFeedbackS: () => [],
    shadowSource: () => [],
  };
}
const st = (params, source, samples = {}) => ({ params, source, samples });
const baseCtx = (over = {}) => ({
  actor: 'demo-operator', now: Date.now(), fbS: over.fbS || fakeFb(), suppressionRules: over.rules || [], concise: !!over.concise,
  state: over.state || st({ capacity: 'ok', context: 'work', relation: null, timing: 'yes' }, { capacity: 'explicit', context: 'explicit', relation: 'default', timing: 'default' }),
  wakes: over.wakes || new Map(),
});
const reportRow = (task, actor = 'demo-operator') => ({ feedbackId: 'fb-decide-report', actor, taskId: task.id, kind: 'rating', rating: 'down', reportScope: 'task_version', reportTargetVersion: task.version ?? task.createdAt });

test('判定链：report 生效时 give_now 收窄为 give_brief（可撤回理由），不带主题降档', () => {
  const task = mkTask('plan-closeout-a', '整理供应商报价');
  const plain = D.decideTask(task, baseCtx());
  assert.equal(plain.decision, 'give_now', '基线：现在给');
  const narrowed = D.decideTask(task, baseCtx({ fbS: fakeFb({ items: { [task.id]: [reportRow(task)] } }) }));
  assert.equal(narrowed.decision, 'give_brief', 'report 只收窄呈现');
  assert.deepEqual(narrowed.judgment.reasons.map((r) => r.code), ['ALL_FIT', 'OBJECT_REPORT']);
  assert.match(narrowed.reason, /举报过此版本/);
  assert.match(narrowed.reason, /可撤回/);
  assert.equal(narrowed.judgment.group, plain.judgment.group, '不改变分组/不生成主题禁提');
});

test('判定链：report 失配（换版本/他人/关态）不改变判定', () => {
  const task = mkTask('plan-closeout-b', '整理供应商报价');
  const oldVersion = { ...task, version: 2 };
  assert.equal(D.decideTask(oldVersion, baseCtx({ fbS: fakeFb({ items: { [task.id]: [{ ...reportRow(task), reportTargetVersion: 1 }] } }) })).decision, 'give_now');
  assert.equal(D.decideTask(task, baseCtx({ fbS: fakeFb({ items: { [task.id]: [reportRow(task, 'someone-else')] } }) })).decision, 'give_now');
  try {
    process.env.MANAGE_BYPASS = '0';
    assert.equal(D.decideTask(task, baseCtx({ fbS: fakeFb({ items: { [task.id]: [reportRow(task)] } }) })).decision, 'give_now');
  } finally { process.env.MANAGE_BYPASS = '1'; }
});

test('推送刹停：report 生效时暂停自动投递（不可协商），撤回/换版本/关态恢复', () => {
  const brake = () => createBrakeStore({ filePath: path.join(dir, 'brake-batch.json'), now: () => NOW });
  const task = { id: 'plan-push', name: '整理供应商报价', description: '整理供应商报价', taskType: 'plan', status: 'succeeded', disposition: 'pending', createdAt: new Date().toISOString(), version: 1, dueAt: NOW - 1000, result: { title: '整理供应商报价', items: [{ what: '整理供应商报价' }] } };
  const ctx = (items) => ({ actor: 'demo-operator', now: NOW, fbS: { listFeedback: () => items, getTaskState: () => null, feedbackKindsFor: () => [] }, suppressionRules: [] });
  assert.equal(reviewNotificationBrake(task, ctx([]), { store: brake() }).hold, false, '基线：可推送');
  const held = reviewNotificationBrake(task, ctx([reportRow(task)]), { store: brake() });
  assert.equal(held.hold, true);
  assert.equal(held.blocked, true);
  assert.equal(held.code, 'user_report');
  assert.equal(held.canOverride, false, 'report 不是可协商软门禁');
  assert.match(held.reason, /撤回后重判/);
  assert.equal(reviewNotificationBrake(task, ctx([{ ...reportRow(task), reportTargetVersion: 'other-version' }]), { store: brake() }).hold, false);
});

test('推送刹停：judgeSpeakWorth 在 report 生效时判不开口；无 report 按规则开口', async () => {
  const task = { id: 'plan-speak', name: '整理供应商报价', description: '整理供应商报价', taskType: 'plan', status: 'succeeded', disposition: 'pending', createdAt: new Date().toISOString(), version: 1, dueAt: Date.now() - 1000 };
  const ctx = (items) => ({ actor: 'demo-operator', now: task.dueAt + 500, fbS: { listFeedback: () => items, getTaskState: () => null, feedbackKindsFor: () => [] }, suppressionRules: [] });
  const open = await judgeSpeakWorth({ actor: 'demo-operator', task, ctx: ctx([]) });
  assert.equal(open.ok, true);
  assert.equal(open.decision.speak, true, '基线：到点可开口');
  const held = await judgeSpeakWorth({ actor: 'demo-operator', task, ctx: ctx([reportRow(task)]) });
  assert.equal(held.ok, true);
  assert.equal(held.decision.speak, false);
  assert.equal(held.decision.reason, 'user_report');
});

// ============ 3. manage report 消费者：负样本但 thresholdChanged=false，不写算法参数 ============
test('manage report：留对象级负样本，不发明阈值/不改内容偏好权威', () => {
  const actor = 'manage-report-owner';
  const task = { id: 'plan-manage-report', version: 5 };
  let projectCalls = 0;
  const api = createManageService({
    feedback: () => fb,
    ownerStore: () => ({ tasks: { get: (id) => (id === task.id ? task : null) } }),
    project: () => { projectCalls += 1; return { ok: true }; },
    env: { MANAGE_BYPASS: '1' },
    now: () => NOW,
  });
  const before = store.managementPreferences.read(actor).snapshot;
  const queued = api.write(actor, { action: 'report', operationId: 'report-1', targetType: 'task', targetId: task.id, targetVersion: 5 });
  assert.equal(queued.status, 202, '写入先受理 202');
  const done = api.process(actor, 'report-1');
  assert.equal(done.ok, true);
  assert.equal(done.result.status, 'applied');
  assert.equal(done.result.negativeSample, true);
  assert.equal(done.result.thresholdChanged, false, '不自动改算法/阈值');
  assert.equal(done.result.objectPolicy, 'narrow_current_version');
  assert.equal(projectCalls, 1, '负样本先落权威再派生投影');
  const rows = fb.listFeedback({ actor, taskId: task.id });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].theme, null);
  assert.equal(rows[0].reportTargetVersion, 5);
  assert.equal(objectReportFor({ actor, task, feedback: fb }).active, true);
  const after = store.managementPreferences.read(actor).snapshot;
  assert.equal(after.version, before.version, 'report 不写管理内容偏好');
});

// ============ 4. 旧偏好写口 → 新 CAS（服务层） ============
test('旧偏好写口：只认新 CAS；版本冲突/缺 operationId 拒绝；撤权后拒绝；读取合并旧行', () => {
  const actor = 'pref-migrate-owner';
  assert.equal(grant(actor, 'preferences.edit', 'grant-pref').ok, true);
  assert.equal(upsertPref(store, { text: '默认简洁', actor }).code, 'version_required');
  assert.equal(deletePref(store, { id: 'pref-any', actor }).code, 'version_required');
  const first = upsertPref(store, { text: '默认简洁', actor, operationId: 'pref-create', ...pick(snapshot(actor)) });
  assert.equal(first.ok, true);
  assert.equal(first.created, true);
  assert.equal(first.preference.text, '默认简洁');
  assert.deepEqual(listPrefs(store, actor).map((r) => r.text), ['默认简洁']);
  const stale = snapshot(actor);
  const update = upsertPref(store, { id: first.preference.id, text: '默认更简洁', actor, operationId: 'pref-update', expectedVersion: stale.version, expectedHash: stale.contentHash });
  assert.equal(update.ok, true);
  assert.equal(update.modified, true);
  assert.equal(upsertPref(store, { id: first.preference.id, text: '迟到覆盖', actor, operationId: 'pref-stale', expectedVersion: stale.version, expectedHash: stale.contentHash }).code, 'version_conflict', '同版本并发只允许一个成功');
  assert.deepEqual(listPrefs(store, actor).map((r) => r.text), ['默认更简洁'], '冲突不改写');
  const del = deletePref(store, { id: first.preference.id, actor, operationId: 'pref-delete', ...pick(snapshot(actor)) });
  assert.equal(del.ok, true);
  assert.deepEqual(listPrefs(store, actor), []);
  assert.equal(revoke(actor, 'preferences.edit', 'revoke-pref').ok, true);
  assert.equal(upsertPref(store, { text: '撤权后', actor, operationId: 'pref-revoked', ...pick(snapshot(actor)) }).code, 'capability_denied');
  store.explicitPrefs.create({ ownerId: actor, id: 'legacy-pref-row', text: '旧表行' });
  assert.deepEqual(listPrefs(store, actor).map((r) => r.id), ['legacy-pref-row'], '旧表行可见但不是新权威');
  const entries = store.managementPreferences.read(actor).state.content.preferenceEntries || {};
  assert.ok(Object.values(entries).every((row) => row === null), '删除只留墓碑（null），旧表行不写入新权威');
});
function pick(snap) { return { expectedVersion: snap.version, expectedHash: snap.contentHash }; }

test('旧偏好读口消费新权威内容偏好（judge 简洁规则读得到管理文本）', async () => {
  const actor = 'pref-read-owner';
  assert.equal(grant(actor, 'preferences.edit', 'read-grant').ok, true);
  const written = cas(actor, 'read-pref-text', { type: 'preferences', text: '默认简洁呈现' });
  assert.equal(written.ok, true);
  const rows = listPrefs(store, actor);
  const row = rows.find((item) => item.id === 'manage-text');
  assert.ok(row, '读合并：管理内容偏好以 manage-text 行出现');
  assert.equal(row.text, '默认简洁呈现');
  const { storeForOwner } = await imp('server', 'tomorrow', 'authn', 'ownerStore.js');
  const portRows = storeForOwner(actor).explicitPrefs.listByOwner(actor);
  assert.equal(portRows.find((item) => item.id === 'manage-text')?.text, '默认简洁呈现', '旧 explicitPrefs 读口同样合并新权威');
  const ctx = D.buildDecideContext({ actor, tasks: [], prefs: portRows, fbSnapshot: fakeFb(), suppressionRules: [], now: NOW });
  assert.equal(ctx.concise, true, 'judge 偏好简洁消费者已消费新权威文本');
});

test('旧偏好写口：跨 owner 不互读互写', () => {
  const a = 'pref-owner-a', b = 'pref-owner-b';
  assert.equal(grant(a, 'preferences.edit', 'grant-a').ok, true);
  assert.equal(upsertPref(store, { text: 'A 的偏好', actor: a, operationId: 'a-create', ...pick(snapshot(a)) }).ok, true);
  assert.deepEqual(listPrefs(store, b), [], 'B 看不到 A 的偏好');
  assert.equal(store.managementPreferences.read(b).state.capabilities['preferences.edit'], undefined);
});

// ============ 5. 旧偏好写口 → 新 CAS（HTTP 路由真实入口） ============
test('偏好路由：缺 CAS 409 / 版本冲突 409 / 成功 200 / 撤权 403 / 跨 owner 无关', async () => {
  const actor = 'demo-operator';
  assert.equal(grant(actor, 'preferences.edit', 'route-grant').ok, true);
  const anon = await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { token: null, body: { text: 'x' } }));
  assert.equal(anon.status, 401);
  const noop = await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { text: 'x' } }));
  assert.equal(noop.status, 409);
  assert.equal((await noop.json()).code, 'version_required');
  const stamp = snapshot(actor);
  const stale = await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { text: 'x', operationId: 'route-stale', expectedVersion: stamp.version - 1, expectedHash: stamp.contentHash } }));
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'version_conflict');
  const created = await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { text: '默认简洁', operationId: 'route-create', ...pick(snapshot(actor)) } }));
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.equal(createdBody.object, 'preference');
  assert.equal(createdBody.preference.text, '默认简洁');
  const list = await prefsRoute.GET(mk('GET', '/api/tomorrow/preferences'));
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).items.map((r) => r.text), ['默认简洁']);
  const delNoCas = await prefsIdRoute.DELETE(mk('DELETE', '/api/tomorrow/preferences/' + createdBody.preference.id, { body: {} }), { params: Promise.resolve({ id: createdBody.preference.id }) });
  assert.equal(delNoCas.status, 409);
  const del = await prefsIdRoute.DELETE(mk('DELETE', '/api/tomorrow/preferences/' + createdBody.preference.id, { body: { operationId: 'route-delete', ...pick(snapshot(actor)) } }), { params: Promise.resolve({ id: createdBody.preference.id }) });
  assert.equal(del.status, 200);
  assert.equal(revoke(actor, 'preferences.edit', 'route-revoke').ok, true);
  const denied = await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { text: '撤权后', operationId: 'route-revoked', ...pick(snapshot(actor)) } }));
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'capability_denied');
});

// ============ 6. memory.edit 授权接入既有记忆编辑通道 ============
test('memory.edit：未授权拒绝所有用户编辑动作（授权先于校验），授权后走既有记忆域 CAS', () => {
  const actor = 'mem-owner';
  const memory = memoryApp.ownerMemory(actor);
  assert.equal(memoryApp.requireMemoryEdit(actor).code, 'forbidden');
  assert.equal(memory.save(undefined, {}).code, 'forbidden', '授权在内容校验之前');
  assert.equal(memory.correct('fact-missing', {}).code, 'forbidden');
  assert.equal(memory.insertIntoMemory('fact-missing', {}).code, 'forbidden');
  assert.equal(memory.renameMemory('fact-missing', {}).code, 'forbidden');
  assert.equal(memory.remove('fact-missing', {}).code, 'forbidden');
  assert.equal(grant(actor, 'memory.edit', 'grant-memory').ok, true);
  assert.equal(memoryApp.requireMemoryEdit(actor), null);
  const saved = memory.save(undefined, { text: '记住：默认简洁呈现', scope: 'global' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const corrected = memory.correct(saved.fact.factId, { version: saved.fact.version, text: '记住：默认更简洁呈现', scope: 'global' });
  assert.equal(corrected.ok, true, JSON.stringify(corrected));
  assert.equal(corrected.fact.version, 2, '沿用记忆域自己的版本 CAS');
  assert.equal(memory.remove(saved.fact.factId, { version: (corrected.fact.version || saved.fact.version) }).ok, true);
  assert.equal(revoke(actor, 'memory.edit', 'revoke-memory').ok, true);
  assert.equal(memoryApp.requireMemoryEdit(actor).code, 'forbidden');
  assert.equal(memory.save(undefined, { text: '撤权后', scope: 'global' }).code, 'forbidden');
});

test('记忆编辑 HTTP 路由：撤权 403；授权后走原有 404/400 判定', async () => {
  const actor = 'demo-operator';
  const patch = mk('PATCH', '/api/tomorrow/memory/fact-missing', { body: { version: 1 } });
  const denied = await memoryIdRoute.PATCH(patch, { params: Promise.resolve({ id: 'fact-missing' }) });
  assert.equal(denied.status, 403);
  const refreshDenied = await memoryRefreshRoute.POST(mk('POST', '/api/tomorrow/memory/fact-missing/refresh', { body: { version: 1 } }), { params: Promise.resolve({ id: 'fact-missing' }) });
  assert.equal(refreshDenied.status, 403);
  assert.equal(grant(actor, 'memory.edit', 'route-memory-grant').ok, true);
  const missing = await memoryIdRoute.PATCH(mk('PATCH', '/api/tomorrow/memory/fact-missing', { body: { version: 1 } }), { params: Promise.resolve({ id: 'fact-missing' }) });
  assert.equal(missing.status, 404, '授权后进入既有记忆域判定');
  const refresh = await memoryRefreshRoute.POST(mk('POST', '/api/tomorrow/memory/fact-missing/refresh', { body: { version: 1 } }), { params: Promise.resolve({ id: 'fact-missing' }) });
  assert.equal(refresh.status, 404);
  const badDelete = await memoryIdRoute.DELETE(mk('DELETE', '/api/tomorrow/memory/fact-missing', { body: {} }), { params: Promise.resolve({ id: 'fact-missing' }) });
  assert.equal(badDelete.status, 400, '显式 mode/version 门禁仍在');
});

// ============ 7. 队列重启恢复（服务层）：重放、执行前重验、目标漂移 ============
test('队列恢复：queued 操作跨实例重放一次；已应用不重复；目标漂移回版本冲突', () => {
  const actor = 'recover-service-owner';
  const task = { id: 'plan-recover', version: 1 };
  const svc = () => createManageService({
    feedback: () => fb,
    ownerStore: () => ({ tasks: { get: (id) => (id === task.id ? task : null) }, managementPreferences: store.managementPreferences }),
    project: () => ({ ok: true }),
    env: { MANAGE_BYPASS: '1' },
    now: () => NOW,
  });
  assert.equal(grant(actor, 'preferences.edit', 'recover-grant').ok, true);
  const api = svc();
  const snap = snapshot(actor);
  const queued = api.write(actor, { action: 'adjust', operationId: 'recover-adjust', targetType: 'task', targetId: task.id, targetVersion: 1, content: { text: '默认简洁' }, expectedVersion: snap.version, expectedHash: snap.contentHash });
  assert.equal(queued.status, 202);
  assert.deepEqual(fb.manageQueued().items.filter((x) => x.actor === actor), [{ actor, operationId: 'recover-adjust' }], '队列在反馈权威里持久');
  const restarted = svc();
  const first = restarted.recover();
  assert.equal(first.ok, true);
  assert.equal(first.results.filter((x) => x.actor === actor).length, 1);
  assert.equal(first.results.find((x) => x.actor === actor).status, 'applied');
  assert.equal(store.managementPreferences.read(actor).state.content.text, '默认简洁');
  assert.equal(svc().recover().results.filter((x) => x.actor === actor).length, 0, '已应用不再重放');
  // 目标漂移：已入队但未应用的 report 在执行前重验目标版本
  const reportTask = { id: 'plan-drift', version: 1 };
  const svcDrift = createManageService({
    feedback: () => fb,
    ownerStore: () => ({ tasks: { get: (id) => (id === reportTask.id ? reportTask : null) }, managementPreferences: store.managementPreferences }),
    project: () => ({ ok: true }),
    env: { MANAGE_BYPASS: '1' },
    now: () => NOW,
  });
  assert.equal(svcDrift.write(actor, { action: 'report', operationId: 'recover-drift', targetType: 'task', targetId: reportTask.id, targetVersion: 1 }).status, 202);
  reportTask.version = 2;
  const drift = svcDrift.recover().results.find((x) => x.operationId === 'recover-drift');
  assert.equal(drift.status, 'version_conflict', '目标已变：返回冲突，不按旧版本应用');
  assert.equal(fb.listFeedback({ actor, taskId: reportTask.id }).length, 0);
});

test('队列恢复：执行前重验授权，撤权后 adjust 不得应用', () => {
  const actor = 'recover-revoke-owner';
  const task = { id: 'plan-revoke', version: 1 };
  const svc = () => createManageService({
    feedback: () => fb,
    ownerStore: () => ({ tasks: { get: (id) => (id === task.id ? task : null) }, managementPreferences: store.managementPreferences }),
    project: () => ({ ok: true }),
    env: { MANAGE_BYPASS: '1' },
    now: () => NOW,
  });
  assert.equal(grant(actor, 'preferences.edit', 'revoke-grant').ok, true);
  const stamped = snapshot(actor);
  assert.equal(svc().write(actor, { action: 'adjust', operationId: 'recover-revoked', targetType: 'task', targetId: task.id, targetVersion: 1, content: { text: '默认简洁' }, expectedVersion: stamped.version, expectedHash: stamped.contentHash }).status, 202);
  assert.equal(revoke(actor, 'preferences.edit', 'revoke-before-process').ok, true);
  const done = svc().recover().results.find((x) => x.operationId === 'recover-revoked');
  assert.equal(done.status, 'capability_denied', '执行前重验撤销，不得应用');
  assert.notEqual(store.managementPreferences.read(actor).state.content.text, '默认简洁');
});

// ============ 8. 队列恢复真实入口：guardian 内部端点 + 重启恢复 ============
test('recover 路由：关态 404 / 错 token 403 / 正确 token 恢复队列并可重复调用', async () => {
  const actor = 'recover-route-owner';
  const defaultFb = defaultFeedbackStore();
  assert.equal(grant(actor, 'preferences.edit', 'route-recover-grant').ok, true);
  const created = store.tasks.create({ id: 'task-closeout-recover', name: '整理供应商报价', description: '整理供应商报价', status: 'succeeded', taskType: 'plan' });
  assert.equal(created.ok, true);
  const stored = store.tasks.get('task-closeout-recover');
  assert.ok(stored);
  assert.equal(stored.version, 1, '真实任务行必须返回权威 version（不再以 createdAt 冒充）');
  assert.equal(typeof stored.updatedAt, 'string', '真实任务行必须返回 updatedAt');
  const api = createManageService();
  const stamped = snapshot(actor);
  const queued = api.write(actor, { action: 'adjust', operationId: 'recover-route-adjust', targetType: 'task', targetId: 'task-closeout-recover', targetVersion: stored.version, content: { text: '默认简洁' }, expectedVersion: stamped.version, expectedHash: stamped.contentHash });
  assert.equal(queued.status, 202, JSON.stringify(queued));
  assert.ok(defaultFb.manageQueued({ limit: 500 }).items.some((x) => x.actor === actor && x.operationId === 'recover-route-adjust'), '默认反馈域里可见 queued（重启可恢复）');
  process.env.MANAGE_BYPASS = '0';
  const disabled = await recoverRoute.POST(mk('POST', '/api/tomorrow/manage/recover', { token: null, headers: { 'x-guardian-token': 'closeout-guardian-token' } }));
  assert.equal(disabled.status, 404, '开关关：不读写、不回流');
  process.env.MANAGE_BYPASS = '1';
  const bad = await recoverRoute.POST(mk('POST', '/api/tomorrow/manage/recover', { token: null, headers: { 'x-guardian-token': 'wrong' } }));
  assert.equal(bad.status, 403);
  const restored = await recoverRoute.POST(mk('POST', '/api/tomorrow/manage/recover', { token: null, headers: { 'x-guardian-token': 'closeout-guardian-token' } }));
  assert.equal(restored.status, 200, 'guardian 内部端点不需要 owner 会话');
  const body = await restored.json();
  assert.equal(body.ok, true);
  assert.ok(body.results.some((row) => row.actor === actor && row.operationId === 'recover-route-adjust' && row.status === 'applied'), JSON.stringify(body));
  assert.equal(store.managementPreferences.read(actor).state.content.text, '默认简洁');
  const again = await (await recoverRoute.POST(mk('POST', '/api/tomorrow/manage/recover', { token: null, headers: { 'x-guardian-token': 'closeout-guardian-token' } }))).json();
  assert.equal(again.ok, true);
  assert.equal(again.results.filter((row) => row.operationId === 'recover-route-adjust').length, 0, '重复轮询幂等');
  assert.equal(body.results.filter((row) => row.operationId === 'recover-route-adjust').length, 1, '只应用一次');
});

// ============ 9. 真实入口接线：manage 路由可用 + recover 内部鉴权 ============
test('middleware：账号模式下 manage 路由不再 404；recover 走 guardian 内部鉴权', async () => {
  const originalAuthn = process.env.TOMORROW_AUTHN_ENABLED;
  try {
    process.env.TOMORROW_AUTHN_ENABLED = '1';
    const manage = await middleware(new Request('http://local/api/tomorrow/manage'));
    assert.equal(manage.status, 401, 'manage 已在 SCOPED_APIS：通过可用性门禁后才要求会话（旧接线为 404 route_unavailable）');
    assert.equal((await manage.json()).code, 'authn.unauthorized');
    const forbidden = await middleware(new Request('http://local/api/tomorrow/manage/recover', { method: 'POST', headers: { 'x-guardian-token': 'wrong' } }));
    assert.equal(forbidden.status, 403);
    assert.equal((await forbidden.json()).code, 'guardian.forbidden');
    const internal = await middleware(new Request('http://local/api/tomorrow/manage/recover', { method: 'POST', headers: { 'x-guardian-token': 'closeout-guardian-token' } }));
    assert.equal(internal.headers.get('x-middleware-next'), '1', '正确 guardian token 放行到内部端点');
  } finally { process.env.TOMORROW_AUTHN_ENABLED = originalAuthn; }
});

test('server.js 接线：仅 MANAGE_BYPASS 开 + GUARDIAN_TOKEN 配时才启动恢复轮询', () => {
  const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(source, /MANAGE_BYPASS==='1'&&guardianToken/);
  assert.match(source, /\/api\/tomorrow\/manage\/recover/);
  assert.match(source, /setInterval\(recoverManage,60000\)/);
  assert.match(source, /setTimeout\(recoverManage,1000\)/);
});

test('server-3803.js 部署入口：recover 轮询与 server.js 逐字一致（1s/60s + 同一开关，防再次漂移）', () => {
  const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
  const entry = read('server-3803.js');
  // 只比恢复轮询相关行：入口缺块、或与 server.js 分叉，都会失败（此前 3803 入口缺块，开 MANAGE_BYPASS=1 也不恢复队列）
  const recoverLines = (source) => source.split('\n')
    .filter((line) => /recoverManage|manage\/recover|MANAGE_BYPASS==='1'&&guardianToken|队列恢复轮询已启用/.test(line))
    .join('\n');
  assert.ok(recoverLines(entry), '部署入口缺少 manage.recover 轮询块');
  assert.equal(recoverLines(entry), recoverLines(read('server.js')), '部署入口与 server.js 的 recover 轮询块必须逐字一致');
  for (const pattern of [/MANAGE_BYPASS==='1'&&guardianToken/, /\/api\/tomorrow\/manage\/recover/, /setInterval\(recoverManage,60000\)/, /setTimeout\(recoverManage,1000\)/]) assert.match(entry, pattern);
});

// ============ 10. 能力读面：memory.edit 已可应用 ============
test('manage 读面：memory.edit 标记 applySupported=true（路由已接入授权检查）', () => {
  const actor = 'manage-read-owner';
  const api = createManageService({
    feedback: () => ({ manageRead: () => ({ ok: true, state: { version: 0, capabilities: {}, operations: {} } }) }),
    ownerStore: () => ({ managementPreferences: store.managementPreferences }),
    env: { MANAGE_BYPASS: '1' },
  });
  const read = api.read(actor);
  assert.equal(read.ok, true);
  for (const row of read.capabilities) assert.equal(row.applySupported, true, row.capabilityId);
  assert.ok(read.capabilities.some((row) => row.capabilityId === 'memory.edit'));
  assert.equal(read.editChannels.memory, '/api/tomorrow/memory');
});
