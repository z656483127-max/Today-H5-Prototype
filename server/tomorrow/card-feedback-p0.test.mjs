// task-115 P0 回归：生产默认 MANAGE_BYPASS=0 下，今日批次卡四类反馈经独立用户入口真实可用、
// 持久化且进入真实下游（学习事件 / feed 判定 / report 仅收窄本人同任务同版本 / adjust 授权+CAS+读回）。
// 同时验证：管理端点仍整体关闭；MANAGE_BYPASS=1 时既有偏好/设置/主题/语音读回不回归。
// 隔离：临时目录 + SQLite + 动态 import route handler；不联网、不读 .env、不写仓内数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-feedback-p0-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression.json');
process.env.TOMORROW_WAKE_PATH = path.join(dir, 'wake.json');
process.env.TOMORROW_BRAKE_PATH = path.join(dir, 'brake.json');
process.env.TOMORROW_DYNAMICS_PATH = path.join(dir, 'dynamics-state.json');
process.env.P5_SESSION_SECRET = 'card-feedback-p0-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.MANAGE_BYPASS = '0';
process.env.SCHEDULER_ENABLED = '0';
process.env.FEED_BATCHES = '1';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.RATE_LIMIT_MAX;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
if (process.cwd() !== ROOT) process.chdir(ROOT);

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

const imp = (...parts) => import(pathToFileURL(path.join(ROOT, ...parts)).href);
const { ensureSqlite } = await imp('server', 'store', 'sqlite.js');
ensureSqlite();
const auth = await imp('server', 'p5', 'auth.js');
const { store } = await imp('server', 'store', 'index.js');
const { defaultFeedbackStore } = await imp('server', 'tomorrow', 'feedback.js');
const { objectReportFor } = await imp('server', 'tomorrow', 'readModels', 'reportPolicy.js');
const { slowLoopSignalsOf } = await imp('server', 'tomorrow', 'slowLoop.js');
const { decideTask } = await imp('server', 'tomorrow', 'judge', 'decide.js');
const { buildDecideContext } = await imp('server', 'tomorrow', 'judge', 'decide.js');
const { storeForOwner } = await imp('server', 'tomorrow', 'authn', 'ownerStore.js');
const { topicKey, topicTextOfTask } = await imp('server', 'tomorrow', 'feedbackShadow.js');
const { reviewNotificationBrake } = await imp('server', 'tomorrow', 'brakePolicy.js');
const { createBrakeStore } = await imp('server', 'tomorrow', 'brake.js');
const { manageHash } = await imp('server', 'store', 'managementPreferences.js');
const { middleware } = await imp('middleware.js');

const route = async (p) => imp('app', 'api', 'tomorrow', ...p.split('/'), 'route.js');
const feedRoute = await route('feed');
const cardRoute = await route('feedback/card');
const manageRoute = await route('manage');
const recoverRoute = await route('manage/recover');
const legacyFeedbackRoute = await route('feedback');
const settingsRoute = await route('settings');
const prefsRoute = await route('preferences');
const prefsIdRoute = await route('preferences/[id]');

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const NOW = Date.now();

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function mk(method, url, { body, token = TOKEN, headers = {} } = {}) {
  return new Request('http://local' + url, {
    method,
    headers: {
      ...(token ? { 'x-p5-session': token } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const p = (id) => ({ params: Promise.resolve({ id }) });

let taskSeq = 0;
function seedTask(text) {
  const id = 'plan-card-feedback-' + (++taskSeq);
  store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  const claimed = store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60_000, workerId: 'card-feedback-p0' });
  assert.ok(claimed, '夹具：任务应可被领取（' + id + '）');
  const finished = store.tasks.finishRun({
    taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', now: Date.now(),
    result: { title: text, items: [{ what: text }], uncertainties: [], evidence: { sourceText: text, quotes: [text], refs: ['item:0'] }, runId: 'run-card-feedback-p0', sourceText: text },
  });
  assert.ok(finished.ok, '夹具：任务应落成 succeeded（' + id + '）');
  const task = store.tasks.get(id);
  assert.ok(task && Number.isSafeInteger(task.version), '夹具：任务应有权威版本');
  return task;
}
const feed = async () => {
  const r = await call(await feedRoute.GET(mk('GET', '/api/tomorrow/feed')));
  assert.equal(r.status, 200, 'GET /api/tomorrow/feed 应 200：' + JSON.stringify(r.body));
  return r.body;
};
const feedCard = async (taskId) => (await feed()).items.find((it) => it.id === taskId) || null;
const dynamics = () => {
  try { return JSON.parse(fs.readFileSync(process.env.TOMORROW_DYNAMICS_PATH, 'utf8')); } catch { return { actors: {} }; }
};
const signals = () => (dynamics().actors[ACTOR]?.signals) || {};
const getCardState = async () => {
  const r = await call(await cardRoute.GET(mk('GET', '/api/tomorrow/feedback/card')));
  assert.equal(r.status, 200, 'GET card-feedback：' + JSON.stringify(r.body));
  return r.body;
};
const postCard = async (body, token = TOKEN) => call(await cardRoute.POST(mk('POST', '/api/tomorrow/feedback/card', { body, token })));
const prefs = async () => {
  const r = await call(await prefsRoute.GET(mk('GET', '/api/tomorrow/preferences')));
  assert.equal(r.status, 200, 'GET preferences：' + JSON.stringify(r.body));
  return r.body;
};
const settings = async () => {
  const r = await call(await settingsRoute.GET(mk('GET', '/api/tomorrow/settings')));
  assert.equal(r.status, 200, 'GET settings：' + JSON.stringify(r.body));
  return r.body;
};
function decideCtx(extra = {}) {
  const fb = defaultFeedbackStore();
  const taskList = [extra.task].filter(Boolean);
  return {
    actor: ACTOR, now: NOW, fbS: fb, suppressionRules: [], concise: false,
    state: { params: { capacity: 'ok', context: 'work', relation: null, timing: 'yes' }, source: { capacity: 'explicit', context: 'explicit', relation: 'default', timing: 'default' }, samples: {} },
    wakes: new Map(), ...extra,
  };
}
// task-120：模拟「写入/入队成功但进程在 process 前中断」的遗留 queued 操作（与 manage.write 持久形状一致）。
function enqueueCardOperation(actor, input) {
  const fb = defaultFeedbackStore();
  const digest = manageHash(input);
  const committed = fb.manageCommit(actor, (state) => {
    const operation = { operationId: input.operationId, digest, input: JSON.parse(JSON.stringify(input)), authority: 'manage/2', status: 'queued', createdAt: new Date().toISOString() };
    state.operations[input.operationId] = operation;
    return { result: operation };
  });
  assert.equal(committed.ok, true, '夹具：应能写入 queued 操作：' + JSON.stringify(committed));
  return committed.result;
}
async function withExpectedActor(actor, fn) {
  const previous = process.env.TOMORROW_DEMO_ACTOR;
  process.env.TOMORROW_DEMO_ACTOR = actor;
  try { return await fn(auth.issueSession(actor)); } finally {
    if (previous === undefined) delete process.env.TOMORROW_DEMO_ACTOR; else process.env.TOMORROW_DEMO_ACTOR = previous;
  }
}
function casAs(actor, operationId, payload, snapshot, nowMs) {
  return store.managementPreferences.compareAndSet({ actor, operationId, payload, expectedVersion: snapshot.version, expectedHash: snapshot.contentHash, nowMs: nowMs ?? Date.now() });
}

// ============================================================================
// 1. 管理总开关保持关闭：管理端点 404、不读取会话；用户入口可用且只暴露用户能力。
// ============================================================================
test('MANAGE_BYPASS=0：管理端点仍 404 不暴露；card-feedback 独立可用且不提供管理写口', async () => {
  assert.equal(process.env.MANAGE_BYPASS, '0');
  const disabledGet = await call(await manageRoute.GET(mk('GET', '/api/tomorrow/manage')));
  assert.equal(disabledGet.status, 404);
  assert.equal(disabledGet.body.code, 'demo.feature_disabled');
  const disabledPost = await call(await manageRoute.POST(mk('POST', '/api/tomorrow/manage', { body: { action: 'useful', operationId: 'x', targetType: 'task', targetId: 't', targetVersion: 1 } })));
  assert.equal(disabledPost.status, 404);
  assert.equal(disabledPost.body.code, 'demo.feature_disabled');
  const disabledRecover = await call(await recoverRoute.POST(mk('POST', '/api/tomorrow/manage/recover', { body: {} })));
  assert.equal(disabledRecover.status, 404);
  // 无会话不能调用用户反馈入口
  const anon = await call(await cardRoute.GET(mk('GET', '/api/tomorrow/feedback/card', { token: null })));
  assert.equal(anon.status, 401);
  const anonPost = await call(await cardRoute.POST(mk('POST', '/api/tomorrow/feedback/card', { token: null, body: { action: 'useful' } })));
  assert.equal(anonPost.status, 401);
  const cacheProbe = await cardRoute.GET(mk('GET', '/api/tomorrow/feedback/card'));
  assert.equal(cacheProbe.headers.get('cache-control'), 'private, no-store');
  await cacheProbe.json();
  // 账号模式 middleware 放行：feedback 作用域已在 SCOPED_APIS；不能因新路由返回 authn.route_unavailable
  const previousAuthn = process.env.TOMORROW_AUTHN_ENABLED;
  process.env.TOMORROW_AUTHN_ENABLED = '1';
  const originalBackend = process.env.STORE_BACKEND;
  try {
    const mw = await middleware(mk('GET', '/api/tomorrow/feedback/card'));
    const mwText = await mw.text().catch(() => '');
    assert.ok(mw.status !== 404 || !mwText.includes('authn.route_unavailable'), '账号模式新路由不得被 middleware 404：' + mw.status + ' ' + mwText);
  } finally {
    process.env.TOMORROW_AUTHN_ENABLED = previousAuthn;
    process.env.STORE_BACKEND = originalBackend;
  }
  const initial = await getCardState();
  assert.equal(initial.snapshot.version, 0);
  assert.equal(initial.preferenceText, '');
  assert.equal(initial.capabilities.length, 1);
  assert.equal(initial.capabilities[0].capabilityId, 'preferences.edit');
  assert.equal(initial.capabilities[0].state, 'unknown');
  assert.deepEqual(initial.operations, []);
  // 不能借用户入口执行管理写/读动作，也不能改到管理偏好
  for (const body of [
    { type: 'grant', operationId: 'mg-1', capabilityId: 'preferences.edit', state: 'granted', expectedVersion: 0, expectedHash: 'x', expectedCapabilityVersion: 0 },
    { type: 'preferences', operationId: 'mg-2', content: { text: '篡改偏好' }, expectedVersion: 0, expectedHash: 'x' },
    { action: 'grant', operationId: 'mg-3', capabilityId: 'preferences.edit', state: 'granted', expectedVersion: 0, expectedHash: 'x', expectedCapabilityVersion: 0 },
    { action: 'authorize-preferences', operationId: 'mg-4', expectedVersion: 0, expectedHash: 'x', expectedCapabilityVersion: 0 }, // 缺 consent
    { action: 'useful', operationId: 'mg-5', targetType: 'task', targetId: 't', targetVersion: 1, extra: 'x' },
  ]) {
    const r = await postCard(body);
    assert.ok(r.status >= 400 && r.status < 500, '非法/管理型载荷应 4xx：' + JSON.stringify(body) + ' → ' + r.status + ' ' + JSON.stringify(r.body));
    assert.equal(r.body.object, 'error');
  }
  const after = await getCardState();
  assert.equal(after.snapshot.version, 0, '非法载荷不得改管理偏好');
  assert.equal(after.capabilities[0].state, 'unknown');
});

// ============================================================================
// 2. 有用：落反馈 + learning.feedback 增加 + 慢回路 ratedUp（主题）+ 重放不重复；feed 不误伤。
// ============================================================================
test('MANAGE_BYPASS=0 有用：真实落库、学习事件/慢回路下游、幂等重放、feed 不回退', async () => {
  const task = seedTask('整理供应商报价');
  const before = { ...signals() };
  const baseCard = await feedCard(task.id);
  assert.ok(baseCard, '基线：新任务应出现在 feed');
  assert.equal(baseCard.decision, 'give_now', '基线：单任务容量足够应 give_now');
  const r = await postCard({ action: 'useful', operationId: 'cf-useful-1', targetType: 'task', targetId: task.id, targetVersion: task.version });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.object, 'card-feedback');
  assert.equal(r.body.operationStatus, 'applied');
  assert.equal(r.body.action, 'useful');
  assert.ok(r.body.feedbackId, '响应应带真实 feedbackId');
  const rows = defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.kind, 'rating');
  assert.equal(row.rating, 'up');
  assert.equal(row.theme, null, '有用不得写主题禁提');
  const expectedTopic = topicKey(topicTextOfTask(task));
  assert.ok(expectedTopic, '夹具任务应可派生主题');
  assert.equal(row.qualityTopic, expectedTopic, '有用进入慢回路需带任务主题');
  const after = signals();
  assert.equal((after['learning.feedback'] || 0) - (before['learning.feedback'] || 0), 1, 'learning.feedback 应 +1');
  assert.equal((after['learning.disposition'] || 0) - (before['learning.disposition'] || 0), 0, '有用不计 disposition');
  const slow = slowLoopSignalsOf({ actor: ACTOR, feedbacks: rows });
  assert.equal(slow[expectedTopic]?.ratedUp, 1, '慢回路应看到该主题 ratedUp=1');
  // feed 读回：仍给、未被有用误伤
  assert.equal(await feedCard(task.id) !== null, true);
  const replay = await postCard({ action: 'useful', operationId: 'cf-useful-1', targetType: 'task', targetId: task.id, targetVersion: task.version });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.operationStatus, 'applied');
  assert.equal(replay.body.feedbackId, r.body.feedbackId, '重放返回同一反馈');
  assert.equal(defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length, 1, '重放不得重复落库');
  assert.equal((signals()['learning.feedback'] || 0) - (before['learning.feedback'] || 0), 1, '重放不得重复计学习信号');
  // 同 operationId 异载荷 → 冲突，不新增
  const conflict = await postCard({ action: 'useful', operationId: 'cf-useful-1', targetType: 'task', targetId: task.id, targetVersion: task.version, content: { text: 'x' } });
  assert.equal(conflict.status, 400, '非 adjust 带 content 应 400：' + JSON.stringify(conflict.body));
  // 未知字段 / 不支持的动作
  const unknown = await postCard({ action: 'useful', operationId: 'cf-unknown', targetType: 'task', targetId: task.id, targetVersion: task.version, actor: 'other' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'unknown_field');
  const unsupported = await postCard({ action: 'dismiss', operationId: 'cf-dismiss', targetType: 'task', targetId: task.id, targetVersion: task.version });
  assert.equal(unsupported.status, 400);
  assert.equal(unsupported.body.code, 'unsupported_action');
});

// ============================================================================
// 3. 调整偏好：显式同意授权(unknown→granted) → 快照 CAS → 写入管理偏好 → GET 读回 → feed 简洁生效；
//    撤销后不得再改、不能自助恢复；撤销的授权不得被用户入口绕过。
// ============================================================================
test('MANAGE_BYPASS=0 调整偏好：显式同意授权+CAS+版本快照+回读+feed 生效；撤销边界', async () => {
  const task = seedTask('整理季度复盘提纲');
  assert.equal(await feedCard(task.id) !== null, true, '基线任务在 feed');
  const baseCard = await feedCard(task.id);
  assert.equal(baseCard.decision, 'give_now', '基线：调整前应 give_now；实际 ' + baseCard.decision);
  const state0 = await getCardState();
  assert.equal(state0.capabilities[0].state, 'unknown');
  const beforeText = state0.preferenceText;
  // 未授权先直接调整 → 403 capability_denied，不落偏好
  const denied = await postCard({ action: 'adjust', operationId: 'cf-adj-denied', targetType: 'task', targetId: task.id, targetVersion: task.version, content: { text: '以后都简洁一点' }, expectedVersion: state0.snapshot.version, expectedHash: state0.snapshot.contentHash });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  assert.equal(denied.body.code, 'capability_denied');
  assert.equal((await getCardState()).preferenceText, beforeText, '未授权不得写入偏好');
  // 缺 consent → 400
  const noConsent = await postCard({ action: 'authorize-preferences', operationId: 'cf-auth-noconsent', expectedVersion: state0.snapshot.version, expectedHash: state0.snapshot.contentHash, expectedCapabilityVersion: 0 });
  assert.equal(noConsent.status, 400);
  assert.equal(noConsent.body.code, 'consent_required');
  // 显式同意：unknown → granted（self scope）
  const authOk = await postCard({ action: 'authorize-preferences', consent: true, operationId: 'cf-auth-1', expectedVersion: state0.snapshot.version, expectedHash: state0.snapshot.contentHash, expectedCapabilityVersion: 0 });
  assert.equal(authOk.status, 200, JSON.stringify(authOk.body));
  assert.equal(authOk.body.authorized, true);
  assert.equal(authOk.body.capabilities[0].state, 'granted');
  assert.equal(authOk.body.capabilities[0].scope, 'self');
  assert.equal(authOk.body.snapshot.version, state0.snapshot.version + 1);
  // 用旧快照（授权前）调整 → 409 version_conflict，不写入
  const stale = await postCard({ action: 'adjust', operationId: 'cf-adj-stale', targetType: 'task', targetId: task.id, targetVersion: task.version, content: { text: '旧快照不应生效' }, expectedVersion: state0.snapshot.version, expectedHash: state0.snapshot.contentHash });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.code, 'version_conflict');
  assert.equal((await getCardState()).preferenceText, beforeText, '旧快照失败不得写入');
  // 用授权后的最新快照调整 → applied，返回新快照与文本
  const fresh = await getCardState();
  const adj = await postCard({ action: 'adjust', operationId: 'cf-adj-1', targetType: 'task', targetId: task.id, targetVersion: task.version, content: { text: '以后都简洁一点' }, expectedVersion: fresh.snapshot.version, expectedHash: fresh.snapshot.contentHash });
  assert.equal(adj.status, 200, JSON.stringify(adj.body));
  assert.equal(adj.body.operationStatus, 'applied');
  assert.equal(adj.body.preferenceText, '以后都简洁一点');
  assert.equal(adj.body.snapshot.version, fresh.snapshot.version + 1, '权威版本 +1');
  assert.equal(adj.body.capabilities[0].state, 'granted');
  // 读回：GET card-feedback 与 GET /preferences 都读到 manage-text；旧偏好读口/feed 输入也合并到
  const stateAfter = await getCardState();
  assert.equal(stateAfter.preferenceText, '以后都简洁一点');
  const prefsAfter = await prefs();
  const manageRow = prefsAfter.items.find((row) => row.id === 'manage-text');
  assert.ok(manageRow, 'GET preferences 应读回 manage-text：' + JSON.stringify(prefsAfter.items));
  assert.equal(manageRow.text, '以后都简洁一点');
  assert.equal(prefsAfter.version, adj.body.snapshot.version, 'GET preferences 应返回当前快照版本');
  assert.equal(prefsAfter.contentHash, adj.body.snapshot.contentHash);
  const portRows = storeForOwner(ACTOR).explicitPrefs.listByOwner(ACTOR);
  assert.equal(portRows.find((row) => row.id === 'manage-text')?.text, '以后都简洁一点', '旧偏好读口合并管理文本');
  const ctxVals = buildDecideContext({ actor: ACTOR, tasks: [task], prefs: portRows, fbSnapshot: defaultFeedbackStore(), suppressionRules: [], now: NOW });
  assert.equal(ctxVals.concise, true, 'feed 判断上下文应消费到简洁偏好');
  const conciseDecision = decideTask(task, { ...decideCtx({ task }), concise: true });
  assert.equal(conciseDecision.decision, 'give_brief', '简洁偏好应把 give_now 降为 give_brief');
  assert.ok((conciseDecision.judgment?.reasons || []).some((r) => r.code === 'PREF_CONCISE'), '理由应含 PREF_CONCISE');
  // 真实 feed route 读回：调整后同一任务呈现应被简洁偏好收窄
  const feedAfter = await feedCard(task.id);
  assert.ok(feedAfter, '调整后任务仍在 feed');
  assert.ok(['give_brief', 'reform'].includes(feedAfter.decision) || feedAfter.decision === 'give_brief', '调整后 feed 应读取到偏好；实际 decision=' + feedAfter.decision);
  assert.ok(decideCtx({ task }).concise === false && decideTask(task, decideCtx({ task })).decision === 'give_now', '未读偏好的对照上下文仍 give_now，证明变化来自读回');
  // 重放同一 operationId 不重复应用（版本不变、文本不变）
  const replay = await postCard({ action: 'adjust', operationId: 'cf-adj-1', targetType: 'task', targetId: task.id, targetVersion: task.version, content: { text: '以后都简洁一点' }, expectedVersion: fresh.snapshot.version, expectedHash: fresh.snapshot.contentHash });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.operationStatus, 'applied');
  assert.equal((await getCardState()).snapshot.version, adj.body.snapshot.version, '重放不得再推进版本');
  // 管理端撤销 preferences.edit 后：adjust 403，且用户入口不能自助恢复（必须管理端恢复）
  const currentSnap = store.managementPreferences.read(ACTOR).snapshot;
  const capVer = store.managementPreferences.read(ACTOR).state.capabilities['preferences.edit'].version;
  const revoked = store.managementPreferences.compareAndSet({ actor: ACTOR, operationId: 'revoke-pref-edit-p0', expectedVersion: currentSnap.version, expectedHash: currentSnap.contentHash, payload: { type: 'grant', capabilityId: 'preferences.edit', state: 'revoked', expectedCapabilityVersion: capVer }, nowMs: Date.now() });
  assert.equal(revoked.ok, true);
  const revokedState = await getCardState();
  assert.equal(revokedState.capabilities[0].state, 'revoked');
  const afterRevoke = await postCard({ action: 'adjust', operationId: 'cf-adj-revoked', targetType: 'task', targetId: task.id, targetVersion: task.version, content: { text: '撤销后不应生效' }, expectedVersion: revokedState.snapshot.version, expectedHash: revokedState.snapshot.contentHash });
  assert.equal(afterRevoke.status, 403, JSON.stringify(afterRevoke.body));
  assert.equal(afterRevoke.body.code, 'capability_denied');
  const selfRestore = await postCard({ action: 'authorize-preferences', consent: true, operationId: 'cf-auth-after-revoke', expectedVersion: revokedState.snapshot.version, expectedHash: revokedState.snapshot.contentHash, expectedCapabilityVersion: 0 });
  assert.equal(selfRestore.status, 403, JSON.stringify(selfRestore.body));
  assert.equal(selfRestore.body.code, 'capability_revoked', '撤销的授权不能由用户入口自助恢复');
  assert.equal((await getCardState()).preferenceText, '以后都简洁一点', '撤销后偏好文本不变');
  // 后面 env=1 回归需要 preferences.edit 处于 granted；恢复授权（模拟管理端/运维显式恢复）
  const snapNow = store.managementPreferences.read(ACTOR).snapshot;
  const capNow = store.managementPreferences.read(ACTOR).state.capabilities['preferences.edit'].version;
  const restored = store.managementPreferences.compareAndSet({ actor: ACTOR, operationId: 'restore-pref-edit-p0', expectedVersion: snapNow.version, expectedHash: snapNow.contentHash, payload: { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: capNow }, nowMs: Date.now() });
  assert.equal(restored.ok, true);
  // 清理本用例的「简洁」管理文本，避免影响后续 report/feed 判定基线（跨用例隔离）
  const snapClean = store.managementPreferences.read(ACTOR).snapshot;
  const cleaned = store.managementPreferences.compareAndSet({ actor: ACTOR, operationId: 'cleanup-manage-text-p0', expectedVersion: snapClean.version, expectedHash: snapClean.contentHash, payload: { type: 'preferenceEntry', id: 'manage-text', remove: true }, nowMs: Date.now() });
  assert.equal(cleaned.ok, true);
  assert.equal((await getCardState()).preferenceText, '', '清理后管理偏好文本为空');
});

// ============================================================================
// 4. 不感兴趣：落 not_interested（任务级、不扩主题）+ learning.feedback/disposition + feed 判定 skip；
//    重放不重复计数。
// ============================================================================
test('MANAGE_BYPASS=0 不感兴趣：落库、学习事件、feed 判定跳过当前卡且不扩主题禁提', async () => {
  const task = seedTask('整理客户回访清单');
  const before = { ...signals() };
  const r = await postCard({ action: 'not-interested', operationId: 'cf-ni-1', targetType: 'task', targetId: task.id, targetVersion: task.version });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.operationStatus, 'applied');
  assert.ok(r.body.feedbackId);
  const rows = defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.kind, 'not_interested');
  assert.equal(row.rating, undefined);
  assert.equal(row.theme, null, '单条不感兴趣不得升级为主题禁提');
  assert.equal(row.qualityTopic, topicKey(topicTextOfTask(task)), '带主题供学习聚合');
  const after = signals();
  assert.equal((after['learning.feedback'] || 0) - (before['learning.feedback'] || 0), 1);
  assert.equal((after['learning.disposition'] || 0) - (before['learning.disposition'] || 0), 1);
  // feed 判定：当前卡应被显式反馈跳过（不感兴趣）
  const fb = defaultFeedbackStore();
  assert.deepEqual(fb.feedbackKindsFor({ actor: ACTOR, taskId: task.id }), ['not_interested']);
  const judged = decideTask(task, decideCtx({ task }));
  assert.equal(judged.decision, 'skip', '不感兴趣后判定应为 skip');
  assert.ok(JSON.stringify(judged.judgment?.reasons || judged.reason || '').includes('USER_NOT_INTERESTED') || String(judged.reason || '').includes('不感兴趣'), '判定理由应为 USER_NOT_INTERESTED：' + JSON.stringify({ reason: judged.reason, reasons: judged.judgment?.reasons }));
  // 真实 feed：默认推送语义下该卡不再作为可给项出现（或被标 skip 且不给）
  const card = await feedCard(task.id);
  assert.ok(!card || card.decision === 'skip' || card.suppressed === true, 'feed 不应再把它当正常可给卡：' + JSON.stringify(card && { decision: card.decision, suppressed: card.suppressed }));
  // 不扩主题：主题维度信号里没有该主题的 notInterested（theme 仍是 null）
  const slow = slowLoopSignalsOf({ actor: ACTOR, feedbacks: rows });
  assert.equal(slow[row.qualityTopic]?.notInterested, 1, '慢回路按 qualityTopic 聚合到 1');
  const replay = await postCard({ action: 'not-interested', operationId: 'cf-ni-1', targetType: 'task', targetId: task.id, targetVersion: task.version });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.feedbackId, r.body.feedbackId);
  assert.equal(defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length, 1);
  assert.equal((signals()['learning.feedback'] || 0) - (before['learning.feedback'] || 0), 1, '重放不重复计 learning.feedback');
  assert.equal((signals()['learning.disposition'] || 0) - (before['learning.disposition'] || 0), 1, '重放不重复计 learning.disposition');
});

// ============================================================================
// 5. 反馈问题(report)：只影响本人×同任务×该版本；换版本/他人/撤回恢复；幂等；不改偏好/阈值。
// ============================================================================
test('MANAGE_BYPASS=0 反馈问题：仅收窄正确对象版本、可撤回；不扩主题/不改偏好/不改算法', async () => {
  const task = seedTask('整理差旅报销单');
  const before = { ...signals() };
  const prefBefore = await getCardState();
  const baseCard = await feedCard(task.id);
  assert.ok(baseCard, '基线：任务应在 feed');
  const r = await postCard({ action: 'report', operationId: 'cf-report-1', targetType: 'task', targetId: task.id, targetVersion: task.version });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.operationStatus, 'applied');
  assert.ok(r.body.feedbackId);
  const op = r.body.operation || {};
  assert.equal(op.negativeSample, true, 'report 保留负样本标记');
  assert.equal(op.thresholdChanged, false, 'report 不得改阈值');
  assert.equal(op.objectPolicy, 'narrow_current_version');
  const rows = defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.kind, 'rating');
  assert.equal(row.rating, 'down');
  assert.equal(row.reportScope, 'task_version');
  assert.equal(row.reportTargetVersion, task.version);
  assert.equal(row.reportSource, 'card-feedback', '用户入口 report 必须带来源标记');
  assert.equal(row.theme, null);
  // 下游：对象级收窄判定，换版本 / 非本人 则不再命中
  const hit = decideTask(task, decideCtx({ task }));
  assert.equal(hit.decision, 'give_brief', '报告当前版本应把 keep 收窄为 give_brief');
  assert.ok((hit.judgment?.reasons || []).some((x) => x.code === 'OBJECT_REPORT'), '理由应含 OBJECT_REPORT');
  assert.equal(decideTask({ ...task, version: task.version + 1 }, decideCtx({ task: { ...task, version: task.version + 1 } })).decision, 'give_now', '换版本后重新判定为 give_now');
  assert.equal(objectReportFor({ actor: ACTOR, task: { ...task, version: task.version + 1 }, feedback: defaultFeedbackStore() }).active, false, 'report 只匹配目标版本');
  assert.equal(objectReportFor({ actor: 'someone-else', task, feedback: defaultFeedbackStore() }).active, false, 'report 只对本人');
  // 下游：自动投递刹车只对「本人 × 同任务 × 同版本」生效；换版本即释放
  const brakeCtx = (feedbackRows) => ({ actor: ACTOR, now: Date.now(), fbS: { listFeedback: () => feedbackRows, getTaskState: () => null, feedbackKindsFor: () => [] }, suppressionRules: [] });
  const brakeStore = () => createBrakeStore({ filePath: path.join(dir, 'brake-p0.json'), now: () => Date.now() });
  const held = reviewNotificationBrake(task, brakeCtx(rows), { store: brakeStore() });
  assert.equal(held.hold, true, 'report 生效时自动投递应暂停');
  assert.equal(held.blocked, true);
  assert.equal(held.code, 'user_report');
  assert.equal(reviewNotificationBrake({ ...task, version: task.version + 1 }, brakeCtx(rows), { store: brakeStore() }).hold, false, '换版本后 report 不再刹停');
  // 真实 feed 读回：当前版本卡被收窄呈现；且不是整主题禁提
  const card = await feedCard(task.id);
  assert.ok(card, 'report 后默认 feed 仍应有该卡（收窄而非删除）');
  assert.equal(card.decision, 'give_brief', '真实 feed 应读回收窄：' + JSON.stringify({ decision: card.decision, reasons: card.judgment?.reasons }));
  assert.ok((card.judgment?.reasons || []).some((x) => x.code === 'OBJECT_REPORT'));
  assert.equal(signals()['learning.feedback'] - (before['learning.feedback'] || 0), 1, 'report 计 feedback 学习信号');
  assert.equal((signals()['learning.disposition'] || 0) - (before['learning.disposition'] || 0), 0, 'report 不计 disposition');
  assert.equal((await getCardState()).preferenceText, prefBefore.preferenceText, 'report 不得改用户偏好');
  // 重放不重复
  const replay = await postCard({ action: 'report', operationId: 'cf-report-1', targetType: 'task', targetId: task.id, targetVersion: task.version });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.feedbackId, r.body.feedbackId);
  assert.equal(defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length, 1);
  assert.equal(signals()['learning.feedback'] - (before['learning.feedback'] || 0), 1, '重放不重复计数');
  // 目标版本已变化：用旧版本提交 report → 409 version_conflict（不落新反馈，不改变判定）
  const beforeStaleRows = defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length;
  const stale = await postCard({ action: 'report', operationId: 'cf-report-stale', targetType: 'task', targetId: task.id, targetVersion: task.version - 1 });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.code, 'version_conflict');
  assert.equal(stale.body.currentVersion, task.version);
  assert.equal(defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length, beforeStaleRows, '版本冲突不得落反馈');
  // 撤回（既有 DELETE /api/tomorrow/feedback）后重新判定恢复 give_now
  const revoke = await call(await legacyFeedbackRoute.DELETE(mk('DELETE', '/api/tomorrow/feedback', { body: { id: r.body.feedbackId } })));
  assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
  assert.equal(revoke.body.removed, true);
  assert.equal(decideTask(task, decideCtx({ task })).decision, 'give_now', '撤回 report 后恢复默认判定');
  const cardAfter = await feedCard(task.id);
  assert.equal(cardAfter?.decision, 'give_now', '真实 feed 撤回后恢复');
  assert.equal(objectReportFor({ actor: ACTOR, task, feedback: defaultFeedbackStore() }).active, false);
  assert.equal(reviewNotificationBrake(task, brakeCtx([]), { store: brakeStore() }).hold, false, '撤回后自动投递恢复');
});

// ============================================================================
// 6. MANAGE_BYPASS=1 不回归：偏好/设置/主题/语音 CAS 写入与 GET 回读一致；缺 CAS/旧版本仍拒绝；
//    并在切回 0 时仍能读回（读取来源统一，不因开关切换丢数据）。
// ============================================================================
test('MANAGE_BYPASS=1 回归：主题/语音/偏好 CAS 写入→GET 回读一致；缺 CAS/旧版本拒绝；切回 0 仍可读', async () => {
  const previous = process.env.MANAGE_BYPASS;
  process.env.MANAGE_BYPASS = '1';
  try {
    // 确保 capability 已授权（如果前序 adjust 测试被单独运行/跳过）
    let cap = store.managementPreferences.read(ACTOR).state.capabilities['preferences.edit'];
    if (cap?.state !== 'granted') {
      const snap = store.managementPreferences.read(ACTOR).snapshot;
      const granted = store.managementPreferences.compareAndSet({ actor: ACTOR, operationId: 'env1-grant-pref-edit', expectedVersion: snap.version, expectedHash: snap.contentHash, payload: { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: cap?.version ?? 0 }, nowMs: Date.now() });
      assert.equal(granted.ok, true, JSON.stringify(granted));
    }
    // 缺 CAS 元数据：设置仍非 200，偏好仍 409（既有契约不弱化）
    const missingSettings = await call(await settingsRoute.POST(mk('POST', '/api/tomorrow/settings', { body: { theme: 'dark' } })));
    assert.ok(missingSettings.status >= 400, '环境=1 时设置缺 CAS 必须非 200：' + missingSettings.status);
    const missingPrefs = await call(await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { text: '缺 CAS 的偏好' } })));
    assert.equal(missingPrefs.status, 409);
    assert.equal(missingPrefs.body.code, 'version_required');
    // 主题 + 字号 + 语音原子 CAS 写入 → 读回
    const g1 = await settings();
    assert.equal(Number.isSafeInteger(g1.version), true, 'GET settings 应带管理快照版本');
    assert.equal(typeof g1.contentHash, 'string');
    const beforeTheme = { theme: g1.theme, fontSize: g1.fontSize, voice: { ...g1.voice } };
    const body = { theme: 'dark', fontSize: 'large', voice: { asr: true, tts: false, read: true }, operationId: 'env1-settings-1', expectedVersion: g1.version, expectedHash: g1.contentHash };
    const saved = await call(await settingsRoute.POST(mk('POST', '/api/tomorrow/settings', { body })));
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.theme, 'dark');
    assert.equal(saved.body.fontSize, 'large');
    assert.equal(saved.body.voice.asr, true);
    assert.equal(saved.body.voice.tts, false);
    assert.equal(saved.body.voice.read, true);
    assert.equal(saved.body.version, g1.version + 1);
    const g2 = await settings();
    assert.equal(g2.theme, 'dark');
    assert.equal(g2.fontSize, 'large');
    assert.deepEqual(g2.voice, { asr: true, tts: false, read: true }, '主题/字号/语音必须 GET 读回一致');
    assert.equal(g2.version, saved.body.version);
    assert.equal(g2.contentHash, saved.body.contentHash);
    // 旧版本 CAS → 409 version_conflict，不覆盖
    const stale = await call(await settingsRoute.POST(mk('POST', '/api/tomorrow/settings', { body: { ...body, theme: 'light', operationId: 'env1-settings-stale' } })));
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'version_conflict');
    const still = await settings();
    assert.equal(still.theme, 'dark');
    assert.equal(still.version, g2.version);
    // 同 operationId 同载荷重放幂等
    const replay = await call(await settingsRoute.POST(mk('POST', '/api/tomorrow/settings', { body })));
    assert.equal(replay.status, 200);
    assert.equal((await settings()).version, g2.version, '重放不推进版本');
    // 在开态写一条管理内容偏好：供合并读口/开关切换回读验证
    const sM = store.managementPreferences.read(ACTOR).snapshot;
    const managedText = store.managementPreferences.compareAndSet({ actor: ACTOR, operationId: 'env1-managed-text', expectedVersion: sM.version, expectedHash: sM.contentHash, payload: { type: 'preferences', text: '环境=1 的管理偏好文本' }, nowMs: Date.now() });
    assert.equal(managedText.ok, true, JSON.stringify(managedText));
    // 偏好：带 CAS 创建 → GET 读回（含合并旧行/manage-text）；删除带 CAS → 消失
    const p0 = await prefs();
    assert.equal(p0.version, sM.version + 1);
    const created = await call(await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { text: '环境=1 的偏好', operationId: 'env1-pref-create', expectedVersion: p0.version, expectedHash: p0.contentHash } })));
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.created, true);
    assert.ok(created.body.preference && created.body.preference.id);
    const p1 = await prefs();
    assert.ok(p1.items.some((row) => row.text === '环境=1 的偏好'), 'GET preferences 应读回新偏好');
    assert.ok(p1.items.some((row) => row.id === 'manage-text' && row.text === '环境=1 的管理偏好文本'), '合并读口应保留管理偏好文本');
    assert.equal(p1.version, created.body.version);
    // 旧 CAS 更新 → 409，不改写
    const stalePref = await call(await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { id: created.body.preference.id, text: '旧版本覆盖', operationId: 'env1-pref-stale', expectedVersion: p0.version, expectedHash: p0.contentHash } })));
    assert.equal(stalePref.status, 409, JSON.stringify(stalePref.body));
    assert.ok((await prefs()).items.some((row) => row.id === created.body.preference.id && row.text === '环境=1 的偏好'));
    // 删除（无 CAS → 409；带 CAS → 200，列表消失）
    const delNoCas = await call(await prefsIdRoute.DELETE(mk('DELETE', '/api/tomorrow/preferences/' + created.body.preference.id, { body: {} }), p(created.body.preference.id)));
    assert.equal(delNoCas.status, 409);
    const p2 = await prefs();
    const del = await call(await prefsIdRoute.DELETE(mk('DELETE', '/api/tomorrow/preferences/' + created.body.preference.id, { body: { operationId: 'env1-pref-delete', expectedVersion: p2.version, expectedHash: p2.contentHash } }), p(created.body.preference.id)));
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal((await prefs()).items.some((row) => row.id === created.body.preference.id), false);
    // 切回 MANAGE_BYPASS=0：同一份主题/语音/管理偏好仍读得回来（读取来源统一，不因开关切换变空）
    process.env.MANAGE_BYPASS = '0';
    const g0 = await settings();
    assert.equal(g0.theme, 'dark', '切回 0 后 GET settings 仍读回已写入主题');
    assert.equal(g0.fontSize, 'large');
    assert.deepEqual(g0.voice, { asr: true, tts: false, read: true });
    const pIn0 = await prefs();
    assert.ok(pIn0.items.some((row) => row.id === 'manage-text' && row.text === '环境=1 的管理偏好文本'), '切回 0 后 GET preferences 仍读回管理偏好文本');
    // 关态经典路径仍可写（旧表语义）+ 读回最新值，不破坏既有行为
    // 注意：MANAGE_BYPASS=0 下 settings POST 仍写旧 explicitPrefs 表，不做 managed CAS（仅读回合并管理条目）；下方断言管理快照不推进。
    const managementSnapBeforeLegacy = store.managementPreferences.read(ACTOR).snapshot;
    const legacyWrite = await call(await settingsRoute.POST(mk('POST', '/api/tomorrow/settings', { body: { theme: 'light' } })));
    assert.equal(legacyWrite.status, 200, JSON.stringify(legacyWrite.body));
    assert.equal(legacyWrite.body.theme, 'light');
    const managementSnapAfterLegacy = store.managementPreferences.read(ACTOR).snapshot;
    assert.equal(managementSnapAfterLegacy.version, managementSnapBeforeLegacy.version, '关态 settings 写旧表，不推进管理偏好 CAS 版本');
    assert.equal(managementSnapAfterLegacy.contentHash, managementSnapBeforeLegacy.contentHash, '关态 settings 不写 managed 内容哈希');
    const gLegacy = await settings();
    assert.equal(gLegacy.theme, 'light', '关态覆盖后 GET 读回最新值（同 id 以较新写入为准）');
    assert.equal(gLegacy.voice.read, true, '其他未被覆盖的语音设置仍保留');
    // 关态删除仅存在于管理权威的 manage-text（经典偏好列表可见它）：应成功并从 GET 列表消失
    const delManaged = await call(await prefsIdRoute.DELETE(mk('DELETE', '/api/tomorrow/preferences/manage-text', { body: { operationId: 'env0-del-manage-text' } }), p('manage-text')));
    assert.equal(delManaged.status, 200, JSON.stringify(delManaged.body));
    const pAfterDel = await prefs();
    assert.equal(pAfterDel.items.some((row) => row.id === 'manage-text'), false, '关态也可删除管理权威偏好（墓碑）');
    assert.equal((await getCardState()).preferenceText, '', '删除后文本读回为空');
  } finally {
    process.env.MANAGE_BYPASS = previous;
  }
});

// ============================================================================
// 7. 前端接线（静态）：卡片反馈改走独立用户入口；主题/语音/偏好不再静默失败；批次反馈后刷新缓存；无管理开关依赖。
// ============================================================================
test('前端静态接线：卡片四类反馈走用户入口、adjust 显式同意、主题/语音/偏好失败不静默、反馈后刷新', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const renderer = read('public/card-v2-renderer.js');
  assert.match(renderer, /\/api\/tomorrow\/feedback\/card/, '渲染器应调用独立用户卡片反馈入口');
  assert.doesNotMatch(renderer, /['"`]\/api\/tomorrow\/manage['"`]/, '渲染器不得再直连管理端点');
  assert.doesNotMatch(renderer, /MANAGE_BYPASS/, '面向用户的反馈失败文案不得提内部管理开关');
  assert.match(renderer, /authorize-preferences/, 'adjust 首次应走显式授权动作');
  assert.match(renderer, /consent\s*:\s*true/, '授权请求应带显式同意');
  assert.match(renderer, /允许并提交/, '未授权时应向用户显示明确的二次确认按钮');
  assert.doesNotMatch(renderer, /type:\s*'process'/, '新入口同步完成，不再调用管理 process 重试');
  const chat = read('public/js/tomorrow-chat.js');
  const memory = read('public/js/tomorrow-memory.js');
  const core = read('public/js/tomorrow-core.js');
  assert.doesNotMatch(chat, /TomorrowAPI\.post\("\/api\/tomorrow\/settings",\s*\{\s*theme:\s*AP_MODE\s*\}\)\.catch\(function\(\)\{\}\)/, '主题同步失败不得静默吞掉');
  assert.doesNotMatch(memory, /TomorrowAPI\.post\("\/api\/tomorrow\/settings",\s*\{\s*voice:/, '语音同步不得继续用静默 post');
  assert.match(core, /syncSettings\s*:/, '统一设置同步 helper 应在 core 提供（=1 CAS+读回；=0 旧表写回，失败可见）');
  assert.match(chat, /TomorrowAPI\.syncSettings\(\{\s*theme:/, '主题同步应走 syncSettings');
  assert.match(memory, /TomorrowAPI\.syncSettings\(\{\s*voice:/, '语音同步应走 syncSettings');
  assert.match(chat, /偏好没存上|没存上：/, '偏好开关失败应有可见提示');
  assert.match(chat, /expectedVersion/, '偏好开关在开态应带快照 CAS 元数据');
  assert.match(renderer, /action: 'recover'/, '渲染器应有独立 recover 恢复路径');
  assert.match(renderer, /tm-card-feedback-pending-v1/, '渲染器应持久化 pending operationId 供超时/刷新恢复');
    assert.match(core, /写成功后再次递增 GET epoch/, 'TomorrowAPI 写成功后应再次失效 GET 缓存/epoch');
    assert.match(chat, /function apiSend[\s\S]{0,500}TomorrowAPI\.invalidate\(\)[\s\S]{0,1200}TomorrowAPI\.invalidate\(\)/, 'chat apiSend 非 GET 写前后也应失效 GET 缓存');
    assert.match(chat, /function apiSend[\s\S]{0,700}proactive\/tick[\s\S]{0,700}clearGetOnWrite/, 'apiSend 的 proactive/tick 心跳必须与 TomorrowAPI.post 同样豁免清 GET 缓存，避免首屏重复请求');
    const today = read('public/js/tomorrow-today.js');
  assert.match(today, /todayBatchesOnFeedback[\s\S]{0,700}invalidate\(\)[\s\S]{0,500}todayBatchesLoadFirst\(true\)/, '批次卡反馈生效后应失效 GET 缓存并重新拉取批次');
});

// ============================================================================
// 8. 渲染器联动（结构 DOM harness + 真实 route handler）：四类按钮真实点击 → 独立用户入口 →
//    落库/授权/CAS/读回；adjust 首次点击只提示并切换「允许并提交」，第二次明确同意才授予并生效。
// ============================================================================
test('渲染器联动：四类卡片按钮真实走 /api/tomorrow/feedback/card（含 adjust 二次同意）并读回', async () => {
  const vm = await import('node:vm');
  class El {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {};
      this.style = { setProperty() {}, removeProperty() {} }; this.hidden = false; this.disabled = false; this.value = ''; this._text = '';
      const set = new Set();
      this.classList = { add: (...c) => c.forEach((x) => set.add(x)), remove: (...c) => c.forEach((x) => set.delete(x)), contains: (c) => set.has(c) };
    }
    set textContent(v) { this._text = String(v); }
    get textContent() { return this._text; }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(ev, fn) { (this.listeners[ev] || (this.listeners[ev] = [])).push(fn); }
    focus() {}
    click() { (this.listeners.click || []).forEach((fn) => fn({ target: this, preventDefault() {}, stopPropagation() {} })); }
  }
  const document = { createElement: (t) => new El(t), getElementById: () => null, head: new El('head'), createTextNode: (t) => { const e = new El('#text'); e.textContent = t; return e; }, createDocumentFragment: () => new El('fragment') };
  const RENDER_ACTOR = 'renderer-card-actor';
  const renderToken = auth.issueSession(RENDER_ACTOR);
  const previousActor = process.env.TOMORROW_DEMO_ACTOR;
  process.env.TOMORROW_DEMO_ACTOR = RENDER_ACTOR;
  const storageData = {};
  const fakeStorage = { getItem: (k) => Object.prototype.hasOwnProperty.call(storageData, k) ? storageData[k] : null, setItem: (k, v) => { storageData[k] = String(v); }, removeItem: (k) => { delete storageData[k]; } };
  let dropNextCardPost = false; // 服务端已成功落库/应用，但响应在网络中丢失
  let dropBeforeServerPost = false; // 请求未到服务端即断网
  let queueNextCardPost = false; // 服务端已入队但只返回 202 queued（异常中断后待恢复）
  const recordedPostBodies = [];
  const baseFetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    if (url === '/api/tomorrow/feedback/card' && method === 'POST') {
      const body = init.body ? JSON.parse(init.body) : {};
      if (['useful', 'not-interested', 'report', 'adjust'].includes(body.action)) {
        recordedPostBodies.push(body);
        if (dropBeforeServerPost) { dropBeforeServerPost = false; throw new Error('simulated request lost'); }
        if (dropNextCardPost) {
          dropNextCardPost = false;
          // 模拟服务端已成功应用，只是响应未回到浏览器
          const realReq = new Request('http://local' + url, { method, headers: { ...(init.headers || {}), 'x-p5-session': renderToken }, body: init.body });
          await cardRoute.POST(realReq);
          throw new Error('simulated response lost');
        }
        if (queueNextCardPost) {
          queueNextCardPost = false;
          enqueueCardOperation(RENDER_ACTOR, body);
          return new Response(JSON.stringify({ ok: true, object: 'card-feedback', operationStatus: 'queued', action: body.action, operationId: body.operationId }), { status: 202, headers: { 'content-type': 'application/json' } });
        }
      }
    }
    const req = new Request('http://local' + url, { method, headers: { ...(init.headers || {}), 'x-p5-session': renderToken }, body: init.body });
    if (url === '/api/tomorrow/feedback/card') return method === 'GET' ? cardRoute.GET(req) : cardRoute.POST(req);
    return new Response(JSON.stringify({ object: 'error', code: 'fixture.not_found' }), { status: 404 });
  };
  const sandbox = {
    document, console, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, localStorage: fakeStorage,
    fetch: baseFetch,
    };
    sandbox.window = sandbox;
    sandbox.TomorrowAPI = {
      getResult: async (url) => {
        const r = await sandbox.fetch(url, { method: 'GET' });
        let data = null;
        try { data = await r.json(); } catch (e) {}
        return { ok: r.ok, status: r.status, data };
      },
      sendResult: async (method, url, body) => {
        const init = { method, headers: { 'Content-Type': 'application/json' } };
        if (body !== undefined) init.body = JSON.stringify(body);
        const r = await sandbox.fetch(url, init);
        let data = null;
        try { data = await r.json(); } catch (e) {}
        return { ok: r.ok, status: r.status, data };
      },
    };
    sandbox.__tmSessionToken = () => Promise.resolve(renderToken);
  try {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/card-v2-renderer.js'), 'utf8'), sandbox);
    const renderer = sandbox.CardV2Renderer;
    assert.ok(renderer && typeof renderer.renderFeedback === 'function');
    const findBy = (root, pred) => { if (!root || !root.children) return null; if (pred(root)) return root; for (const c of root.children) { const hit = findBy(c, pred); if (hit) return hit; } return null; };
    const makeCtx = (task, events) => ({ reportTarget: { taskId: task.id, taskVersion: task.version }, reportTargetState: { target: { taskId: task.id, taskVersion: task.version }, reason: '' }, hostContext: { onFeedback: (p) => events.push(p) }, feedbackNoteEl: null, manageSnapshot: null });
    const waitFor = async (fn, label, timeoutMs = 5000) => { const end = Date.now() + timeoutMs; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } throw Error('等待超时：' + label); };
    const btn = (wrap, kind) => findBy(wrap, (e) => e.tagName === 'BUTTON' && e.getAttribute('data-feedback') === kind);
    const actorSignals = () => (dynamics().actors[RENDER_ACTOR]?.signals) || {};
    const fbList = (taskId) => defaultFeedbackStore().listFeedback({ actor: RENDER_ACTOR, taskId });
    // --- 有用 ---
    const tUseful = seedTask('渲染器有用任务');
    let events = []; let ctx = makeCtx(tUseful, events); let wrap = renderer.renderFeedback({}, ctx);
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.done === true), 'useful 生效');
    assert.equal(ctx.feedbackNoteEl.textContent, '已生效（applied）');
    assert.equal(btn(wrap, 'useful').textContent, '已生效');
    assert.equal(fbList(tUseful.id)[0].kind, 'rating');
    assert.equal(fbList(tUseful.id)[0].rating, 'up');
    assert.equal(actorSignals()['learning.feedback'], 1);
    // --- 调整：首次点击只提示并切到「允许并提交」，第二次明确同意才授权 + CAS 写入 ---
    const tAdjust = seedTask('渲染器调整任务');
    events = []; ctx = makeCtx(tAdjust, events); wrap = renderer.renderFeedback({}, ctx);
    btn(wrap, 'adjust').click();
    const input = findBy(wrap, (e) => e.tagName === 'TEXTAREA');
    const submit = findBy(wrap, (e) => e.tagName === 'BUTTON' && e.textContent === '提交调整');
    assert.ok(input && submit, '调整表单应出现输入框和提交按钮');
    input.value = '以后都简洁一点';
    submit.click();
    await waitFor(() => events.find((x) => x.code === 'consent_required'), 'adjust 首次提示授权');
    assert.match(ctx.feedbackNoteEl.textContent, /允许并提交/);
    assert.equal(submit.textContent, '允许并提交');
    assert.equal(submit.getAttribute('data-consent'), '1');
    assert.equal(store.managementPreferences.read(RENDER_ACTOR).state.capabilities['preferences.edit'], undefined, '首次点击不得静默授权');
    assert.equal(fbList(tAdjust.id).length, 0);
    submit.click();
    await waitFor(() => events.find((x) => x.done === true), 'adjust 二次同意后生效');
    assert.equal(ctx.feedbackNoteEl.textContent, '已生效（applied）');
    assert.equal(submit.textContent, '已生效');
    assert.equal(store.managementPreferences.read(RENDER_ACTOR).state.capabilities['preferences.edit']?.state, 'granted');
    assert.equal(store.managementPreferences.read(RENDER_ACTOR).state.content.text, '以后都简洁一点');
    const rPrefs = await call(await (async () => { const req = new Request('http://local/api/tomorrow/preferences', { headers: { 'x-p5-session': renderToken } }); return prefsRoute.GET(req); })());
    assert.equal(rPrefs.status, 200);
    assert.ok(rPrefs.body.items.some((row) => row.id === 'manage-text' && row.text === '以后都简洁一点'), '渲染器 adjust 写入后 GET preferences 应读回');
    // --- 反馈问题 ---
    const tReport = seedTask('渲染器反馈问题任务');
    events = []; ctx = makeCtx(tReport, events); wrap = renderer.renderFeedback({}, ctx);
    btn(wrap, 'report').click();
    await waitFor(() => events.find((x) => x.done === true), 'report 生效');
    assert.equal(ctx.feedbackNoteEl.textContent, '已生效（applied）');
    const reportRow = fbList(tReport.id)[0];
    assert.equal(reportRow.reportScope, 'task_version');
    assert.equal(reportRow.reportTargetVersion, tReport.version);
    assert.equal(reportRow.reportSource, 'card-feedback');
    const judgedReport = decideTask(tReport, decideCtx({ actor: RENDER_ACTOR, task: tReport }));
    assert.equal(judgedReport.decision, 'give_brief');
    assert.ok((judgedReport.judgment?.reasons || []).some((x) => x.code === 'OBJECT_REPORT'));
    // --- 不感兴趣 ---
    const tNotInt = seedTask('渲染器不感兴趣任务');
    const beforeSignals = { ...actorSignals() };
    events = []; ctx = makeCtx(tNotInt, events); wrap = renderer.renderFeedback({}, ctx);
    btn(wrap, 'not_interested').click();
    await waitFor(() => events.find((x) => x.done === true), 'not-interested 生效');
    assert.equal(ctx.feedbackNoteEl.textContent, '已生效（applied）');
    assert.equal(fbList(tNotInt.id)[0].kind, 'not_interested');
    assert.equal(fbList(tNotInt.id)[0].theme, null);
    assert.equal((actorSignals()['learning.disposition'] || 0) - (beforeSignals['learning.disposition'] || 0), 1);
    const judgedNotInt = decideTask(tNotInt, decideCtx({ actor: RENDER_ACTOR, task: tNotInt }));
    assert.equal(judgedNotInt.decision, 'skip');
    // --- 失败不静默：同 operationId 异载荷/409 类错误在 note 显示错误且按钮恢复可再试（此处用旧版本 report 触发 409） ---
    const tStale = seedTask('渲染器版本冲突任务');
    events = []; ctx = makeCtx({ ...tStale, version: tStale.version + 5 }, events); wrap = renderer.renderFeedback({}, ctx);
    btn(wrap, 'not_interested').click();
    await waitFor(() => events.find((x) => x.accepted === false), '版本冲突失败事件');
    assert.match(ctx.feedbackNoteEl.textContent, /版本已变化|未提交|未生效/);
    assert.ok(ctx.feedbackNoteEl.classList.contains('is-error'));
    assert.equal(btn(wrap, 'not_interested').disabled, false, '失败后按钮应恢复可重试');
    assert.equal(fbList(tStale.id).length, 0, '版本冲突不得落库');
    // ===== task-120 P2-1 渲染器异常/重试/operationId 恢复（MANAGE_BYPASS=0，不依赖管理队列） =====
    const countActionPosts = (taskId, action) => recordedPostBodies.filter((b) => b.targetId === taskId && b.action === action).length;
    // A. 服务端已 applied 但响应丢失 → 本机 pending operationId 持久化；刷新（新渲染器实例）后同按钮回读恢复，不重复落库/计数
    const tLost = seedTask('渲染器响应丢失任务');
    const sigBeforeLost = { ...actorSignals() };
    events = []; ctx = makeCtx(tLost, events); wrap = renderer.renderFeedback({}, ctx);
    dropNextCardPost = true;
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.accepted === false && x.status === 0), '响应丢失失败事件');
    assert.match(ctx.feedbackNoteEl.textContent, /网络不可用|未提交/);
    assert.equal(fbList(tLost.id).length, 1, '服务端实际已落库（仅响应丢失）');
    assert.equal(countActionPosts(tLost.id, 'useful'), 1);
    assert.ok(storageData['tm-card-feedback-pending-v1'], 'pending operationId 应写入本机存储');
    // 模拟刷新：新页面拿到旧页面已落盘的 localStorage 快照（旧渲染器实例/内存不再存在）
    const reloadData = { ...storageData };
    const reloadStorage = { getItem: (k) => Object.prototype.hasOwnProperty.call(reloadData, k) ? reloadData[k] : null, setItem: (k, v) => { reloadData[k] = String(v); }, removeItem: (k) => { delete reloadData[k]; } };
    const sandbox2 = Object.assign({}, sandbox, { window: null, localStorage: reloadStorage });
    sandbox2.window = sandbox2; sandbox2.TomorrowAPI = sandbox.TomorrowAPI; sandbox2.__tmSessionToken = sandbox.__tmSessionToken;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/card-v2-renderer.js'), 'utf8'), sandbox2);
    const renderer2 = sandbox2.CardV2Renderer;
    const events2 = []; const ctx2 = makeCtx(tLost, events2); const wrap2 = renderer2.renderFeedback({}, ctx2);
    btn(wrap2, 'useful').click();
    await waitFor(() => events2.find((x) => x.done === true), '刷新后响应丢失恢复');
    assert.equal(ctx2.feedbackNoteEl.textContent, '已生效（applied）');
    assert.equal(btn(wrap2, 'useful').textContent, '已生效');
    assert.equal(events2.find((x) => x.done === true)?.recovered, true, '恢复回执应标明 recovered');
    assert.equal(fbList(tLost.id).length, 1, '恢复后不得重复落反馈');
    assert.equal((actorSignals()['learning.feedback'] || 0) - (sigBeforeLost['learning.feedback'] || 0), 1, '恢复不得重复计学习信号');
    assert.equal(countActionPosts(tLost.id, 'useful'), 1, '恢复不得以新 operationId 再次提交动作');
    assert.equal(Object.keys(reloadData).length, 0, '刷新后恢复成功应清理 pending 存储');
    // B. 服务端 202 queued 未生效 → 按钮变「重试确认」可点；再次点击经 recover 用同一 operationId 完成，不重复落库
    const tQueued = seedTask('渲染器202待恢复任务');
    const sigBeforeQueued = { ...actorSignals() };
    events = []; ctx = makeCtx(tQueued, events); wrap = renderer.renderFeedback({}, ctx);
    queueNextCardPost = true;
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.accepted === true && x.done === false && x.status === 'queued'), '202 queued 回执');
    assert.match(ctx.feedbackNoteEl.textContent, /已受理（queued）/);
    assert.equal(btn(wrap, 'useful').textContent, '重试确认');
    assert.equal(btn(wrap, 'useful').disabled, false, 'queued 后应允许用户重试确认');
    assert.equal(fbList(tQueued.id).length, 0, '202 不等于已生效');
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.done === true), '202 queued 后重试恢复');
    assert.equal(ctx.feedbackNoteEl.textContent, '已生效（applied）');
    assert.equal(btn(wrap, 'useful').textContent, '已生效');
    assert.equal(fbList(tQueued.id).length, 1, '重试确认后只落一条反馈');
    assert.equal((actorSignals()['learning.feedback'] || 0) - (sigBeforeQueued['learning.feedback'] || 0), 1, 'queued 恢复只计一次学习信号');
    assert.equal(countActionPosts(tQueued.id, 'useful'), 1, 'queued 恢复不再发第二个动作请求');
    // C. 请求未到服务端即断网：pending 保留；重试复用同一 operationId 重放原载荷，只落一条
    const tOffline = seedTask('渲染器断网重试任务');
    const sigBeforeOffline = { ...actorSignals() };
    events = []; ctx = makeCtx(tOffline, events); wrap = renderer.renderFeedback({}, ctx);
    dropBeforeServerPost = true;
    btn(wrap, 'not_interested').click();
    await waitFor(() => events.find((x) => x.accepted === false && x.status === 0), '断网失败事件');
    assert.equal(fbList(tOffline.id).length, 0);
    btn(wrap, 'not_interested').click();
    await waitFor(() => events.find((x) => x.done === true), '断网后同 operationId 重放恢复');
    const offlinePosts = recordedPostBodies.filter((b) => b.targetId === tOffline.id && b.action === 'not-interested');
    assert.equal(offlinePosts.length, 2, '断网后重试应重放同一请求（而非换新 operationId 丢失旧操作）');
    assert.equal(offlinePosts[0].operationId, offlinePosts[1].operationId, '重试必须复用同一 operationId');
    assert.equal(fbList(tOffline.id).length, 1, '断网重放只落一条反馈');
    assert.equal((actorSignals()['learning.disposition'] || 0) - (sigBeforeOffline['learning.disposition'] || 0), 1, '断网重放只计一次 disposition');
    // D. 页面/进程中断遗留的 queued 操作（无本机 pending）：下次点击先经独立 recover 恢复，不重复新建
    const tCrash = seedTask('渲染器遗留queued恢复任务');
    const sigBeforeCrash = { ...actorSignals() };
    enqueueCardOperation(RENDER_ACTOR, { action: 'not-interested', operationId: 'cf-ui-crash-1', targetType: 'task', targetId: tCrash.id, targetVersion: tCrash.version });
    events = []; ctx = makeCtx(tCrash, events); wrap = renderer.renderFeedback({}, ctx);
    btn(wrap, 'not_interested').click();
    await waitFor(() => events.find((x) => x.done === true), '遗留 queued 自动恢复');
    assert.equal(ctx.feedbackNoteEl.textContent, '已生效（applied）');
    assert.equal(fbList(tCrash.id).length, 1, '遗留 queued 恢复应只落一条');
    assert.equal(fbList(tCrash.id)[0].kind, 'not_interested');
    assert.equal((actorSignals()['learning.disposition'] || 0) - (sigBeforeCrash['learning.disposition'] || 0), 1);
    assert.equal(countActionPosts(tCrash.id, 'not-interested'), 0, '遗留 queued 恢复不得另起新 operationId 动作');
    const remainingPending = JSON.parse(storageData['tm-card-feedback-pending-v1'] || '{}');
    assert.equal(Object.keys(remainingPending).some((k) => k.includes(tQueued.id) || k.includes(tOffline.id) || k.includes(tCrash.id)), false, '本轮成功/恢复的 pending 记录应全部清理');
  } finally {
    if (previousActor === undefined) delete process.env.TOMORROW_DEMO_ACTOR; else process.env.TOMORROW_DEMO_ACTOR = previousActor;
  }
});

// ============================================================================
// 9. task-120 P2-1：operationId 异常恢复与管理队列/开关解耦（MANAGE_BYPASS=0 下独立 recover）。
//    模拟「写入成功但 process 前中断」留下的 queued 操作；独立 recover 完成落库/学习事件，重放不重复；
//    管理队列 recover 仍 404；跨 owner/未知/非法载荷拒绝；同 operationId 异载荷冲突。
// ============================================================================
test('P2-1 operationId 异常恢复：MANAGE_BYPASS=0 独立 recover 完成 queued 反馈/偏好且幂等，管理队列仍关闭', async () => {
  const previousBypass = process.env.MANAGE_BYPASS;
  process.env.MANAGE_BYPASS = '0';
  try {
    assert.equal(process.env.MANAGE_BYPASS, '0');
    // 管理队列恢复仍关闭
    const manageRecover = await call(await recoverRoute.POST(mk('POST', '/api/tomorrow/manage/recover', { body: {} })));
    assert.equal(manageRecover.status, 404);
    // 准备：授权偏好编辑（若前序测试未授权/被撤销）
    let cap = store.managementPreferences.read(ACTOR).state.capabilities['preferences.edit'];
    if (cap?.state !== 'granted') {
      const snap = store.managementPreferences.read(ACTOR).snapshot;
      const granted = casAs(ACTOR, 'p2-1-grant-pref', { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: cap?.version ?? 0 }, snap);
      assert.equal(granted.ok, true, JSON.stringify(granted));
    }
    const task = seedTask('异常恢复反馈任务');
    const before = { ...signals() };
    const usefulInput = { action: 'useful', operationId: 'cf-recover-useful-1', targetType: 'task', targetId: task.id, targetVersion: task.version };
    enqueueCardOperation(ACTOR, usefulInput);
    let state = await getCardState();
    const queued = state.operations.find((op) => op.operationId === usefulInput.operationId);
    assert.equal(queued?.status, 'queued', 'GET 应看到遗留 queued 操作');
    assert.equal(defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length, 0, '恢复前尚未落反馈');
    // 非合法 recover 载荷
    const extraField = await postCard({ action: 'recover', operationId: usefulInput.operationId, targetId: 'x' });
    assert.equal(extraField.status, 400);
    assert.equal(extraField.body.code, 'unknown_field');
    const missingId = await postCard({ action: 'recover' });
    assert.equal(missingId.status, 400);
    assert.equal(missingId.body.code, 'invalid_input');
    const unknown = await postCard({ action: 'recover', operationId: 'cf-recover-does-not-exist' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'not_found');
    // 跨 owner：别人的 queued 操作不可由本账号恢复
    const otherInput = { action: 'not-interested', operationId: 'cf-recover-other-1', targetType: 'task', targetId: task.id, targetVersion: task.version };
    enqueueCardOperation('someone-else', otherInput);
    const cross = await postCard({ action: 'recover', operationId: 'cf-recover-other-1' });
    assert.equal(cross.status, 404, '不得跨 owner 恢复：' + JSON.stringify(cross.body));
    const otherOp = defaultFeedbackStore().manageRead('someone-else').state.operations['cf-recover-other-1'];
    assert.equal(otherOp.status, 'queued', '别人的 queued 操作必须保持原样');
    // 独立 recover：不经过 /manage/recover、不改 MANAGE_BYPASS，完成落库+学习事件
    const rec = await postCard({ action: 'recover', operationId: usefulInput.operationId });
    assert.equal(rec.status, 200, JSON.stringify(rec.body));
    assert.equal(rec.body.operationStatus, 'applied');
    assert.equal(rec.body.recovered, true);
    assert.equal(rec.body.action, 'useful');
    assert.ok(rec.body.feedbackId, '恢复后应返回真实 feedbackId');
    const rows = defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, 'rating');
    assert.equal(rows[0].rating, 'up');
    assert.equal((signals()['learning.feedback'] || 0) - (before['learning.feedback'] || 0), 1, '恢复应用只计一次学习信号');
    assert.equal((await getCardState()).operations.find((op) => op.operationId === usefulInput.operationId)?.status, 'applied');
    // 重放 recover 幂等：不重复落库/不重复计学习信号
    const recAgain = await postCard({ action: 'recover', operationId: usefulInput.operationId });
    assert.equal(recAgain.status, 200, JSON.stringify(recAgain.body));
    assert.equal(recAgain.body.operationStatus, 'applied');
    assert.equal(recAgain.body.feedbackId, rec.body.feedbackId);
    assert.equal(defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length, 1);
    assert.equal((signals()['learning.feedback'] || 0) - (before['learning.feedback'] || 0), 1, '重放 recover 不重复计数');
    // 同 operationId 同载荷普通 POST 重放幂等；异载荷 → 409 operation_conflict（不新建）
    const replay = await postCard(usefulInput);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.feedbackId, rec.body.feedbackId);
    assert.equal(defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length, 1);
    const conflict = await postCard({ ...usefulInput, targetVersion: task.version + 1 });
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
    assert.equal(conflict.body.code, 'operation_conflict');
    assert.equal(defaultFeedbackStore().listFeedback({ actor: ACTOR, taskId: task.id }).length, 1);
    // 遗留 queued adjust 同样独立恢复：授权+CAS 重验在 process 内完成，写偏好并推进版本，重放不重复推进/不重复学习信号
    const taskAdj = seedTask('异常恢复偏好任务');
    const snap0 = store.managementPreferences.read(ACTOR).snapshot;
    const beforePref = signals()['learning.preference'] || 0;
    const adjustInput = { action: 'adjust', operationId: 'cf-recover-adjust-1', targetType: 'task', targetId: taskAdj.id, targetVersion: taskAdj.version, content: { text: '恢复后默认简洁' }, expectedVersion: snap0.version, expectedHash: snap0.contentHash };
    enqueueCardOperation(ACTOR, adjustInput);
    assert.equal((await getCardState()).preferenceText, '', '恢复前管理偏好文本未写');
    const adjRec = await postCard({ action: 'recover', operationId: adjustInput.operationId });
    assert.equal(adjRec.status, 200, JSON.stringify(adjRec.body));
    assert.equal(adjRec.body.operationStatus, 'applied');
    assert.equal(adjRec.body.recovered, true);
    assert.equal(adjRec.body.preferenceText, '恢复后默认简洁');
    assert.equal(adjRec.body.snapshot.version, snap0.version + 1, 'queued adjust 恢复应走同一 CAS，版本 +1');
    assert.equal((await prefs()).items.find((row) => row.id === 'manage-text')?.text, '恢复后默认简洁');
    assert.equal((signals()['learning.preference'] || 0) - beforePref, 1, '恢复 adjust 计一次 preference.changed');
    const adjAgain = await postCard({ action: 'recover', operationId: adjustInput.operationId });
    assert.equal(adjAgain.status, 200, JSON.stringify(adjAgain.body));
    assert.equal(adjAgain.body.snapshot.version, snap0.version + 1, '重放 recover 不重复推进版本');
    assert.equal((signals()['learning.preference'] || 0) - beforePref, 1, '重放 recover 不重复计 preference.changed');
    // 清理管理文本，避免影响后续用例
    const snapClean = store.managementPreferences.read(ACTOR).snapshot;
    const cleaned = casAs(ACTOR, 'p2-1-cleanup-manage-text', { type: 'preferenceEntry', id: 'manage-text', remove: true }, snapClean);
    assert.equal(cleaned.ok, true, JSON.stringify(cleaned));
  } finally {
    if (previousBypass === undefined) delete process.env.MANAGE_BYPASS; else process.env.MANAGE_BYPASS = previousBypass;
  }
});

// ============================================================================
// 10. task-120 P2-2：managed 偏好合并读取 vs 旧修改/删除路径统一。
//     关态（0）下：合并列表里可见的 managed 条目经旧 POST 修改/旧 DELETE 删除命中同一来源；
//     旧表+管理同 id 时按读合并同一权重判定来源，删除同时清两侧/写墓碑，不出现「删了又出现」；
//     开态（1）下：旧表行/管理行都在列表内可改可删，旧表行删除后用墓碑隐藏、改/删不与读取矛盾。
// ============================================================================
test('P2-2 merged 偏好同源更新/删除：MANAGE_BYPASS=0/1 下合并列表每条可改可删、删除不复活', async () => {
  const previousBypass = process.env.MANAGE_BYPASS;
  const actor0 = 'pref-merge-zero';
  const actor0b = 'pref-merge-zero-b';
  const actor1 = 'pref-merge-one';
  try {
    process.env.MANAGE_BYPASS = '0';
    // ---- A. 关态：仅存在于管理权威的条目可经旧接口改/删 ----
    await withExpectedActor(actor0, async (token) => {
      const req = (method, url, body) => mk(method, url, { body, token });
      const get = async () => { const r = await call(await prefsRoute.GET(req('GET', '/api/tomorrow/preferences'))); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
      let snap = store.managementPreferences.read(actor0).snapshot;
      const granted = await casAs(actor0, 'pm0-grant', { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: 0 }, snap);
      assert.equal(granted.ok, true, JSON.stringify(granted));
      snap = store.managementPreferences.read(actor0).snapshot;
      const added = await casAs(actor0, 'pm0-add', { type: 'preferenceEntry', id: 'managed-note', text: '来自管理权威' }, snap);
      assert.equal(added.ok, true, JSON.stringify(added));
      snap = store.managementPreferences.read(actor0).snapshot;
      const textSet = await casAs(actor0, 'pm0-text', { type: 'preferences', text: '管理文本' }, snap);
      assert.equal(textSet.ok, true, JSON.stringify(textSet));
      let list = await get();
      assert.ok(list.items.some((row) => row.id === 'managed-note' && row.text === '来自管理权威'), '关态 GET 合并列出管理条目');
      assert.ok(list.items.some((row) => row.id === 'manage-text' && row.text === '管理文本'), '关态 GET 合并列出管理文本');
      // 旧 POST 修改 managed preferenceEntry（无 CAS 元数据 → 关态以当前快照为基线）
      let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'managed-note', text: '旧改口更新管理条目' })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.preference?.text, '旧改口更新管理条目');
      assert.equal(r.body.modified, true);
      list = await get();
      assert.equal(list.items.find((row) => row.id === 'managed-note')?.text, '旧改口更新管理条目', '修改后 GET 读回新值（不是 404/旧值）');
      assert.equal(store.managementPreferences.read(actor0).state.content.preferenceEntries['managed-note'].text, '旧改口更新管理条目', '修改实际落到管理权威');
      // 旧 POST 修改 manage-text 同样命中管理权威
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'manage-text', text: '旧改口改管理文本' })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.preference?.text, '旧改口改管理文本');
      list = await get();
      assert.equal(list.items.find((row) => row.id === 'manage-text')?.text, '旧改口改管理文本');
      const cardState = await call(await cardRoute.GET(req('GET', '/api/tomorrow/feedback/card')));
      assert.equal(cardState.status, 200);
      assert.equal(cardState.body.preferenceText, '旧改口改管理文本', 'card-feedback 回读同步更新');
      // 旧 POST 带过期 CAS 元数据 → 409，不改写
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'managed-note', text: '过期快照不应覆盖', operationId: 'pm0-stale', expectedVersion: 0, expectedHash: 'stale-hash' })));
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.code, 'version_conflict');
      assert.equal((await get()).items.find((row) => row.id === 'managed-note')?.text, '旧改口更新管理条目');
      // 旧 DELETE 删除仅存在于管理权威的 preferenceEntry → 写墓碑，GET 消失；同 operationId 重放幂等，换/无 operationId 重删 404
      let del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/managed-note', { operationId: 'pm0-del-managed' }), p('managed-note')));
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal((await get()).items.some((row) => row.id === 'managed-note'), false, '删除后 GET 不再出现');
      del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/managed-note', { operationId: 'pm0-del-managed' }), p('managed-note')));
      assert.equal(del.status, 200, '同 operationId 重放删除应幂等成功：' + JSON.stringify(del.body));
      del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/managed-note', {}), p('managed-note')));
      assert.equal(del.status, 404, '无新操作的回执/换 operationId 重删 404');
      // 旧 DELETE manage-text → 清空并读回空
      del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/manage-text', { operationId: 'pm0-del-text' }), p('manage-text')));
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal((await get()).items.some((row) => row.id === 'manage-text'), false);
      assert.equal(store.managementPreferences.read(actor0).state.content.text, '');
      assert.equal((await call(await cardRoute.GET(req('GET', '/api/tomorrow/feedback/card')))).body.preferenceText, '');
      // 旧表行仍保持旧行为：可改可删，重复删 404
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { text: '关态旧表新偏好' })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const legacyId = r.body.preference.id;
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: legacyId, text: '关态旧表偏好改' })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal((await get()).items.find((row) => row.id === legacyId)?.text, '关态旧表偏好改');
      del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/' + legacyId, {}), p(legacyId)));
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal((await get()).items.some((row) => row.id === legacyId), false);
      del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/' + legacyId, {}), p(legacyId)));
      assert.equal(del.status, 404, '旧表行重复删除 404 保持');
    });
    // ---- B. 关态：旧表 + 管理同 id，按合并读同一权重判定来源；删除两侧都清，不能删了又出现 ----
    await withExpectedActor(actor0b, async (token) => {
      const req = (method, url, body) => mk(method, url, { body, token });
      const get = async () => { const r = await call(await prefsRoute.GET(req('GET', '/api/tomorrow/preferences'))); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
      let snap = store.managementPreferences.read(actor0b).snapshot;
      let granted = await casAs(actor0b, 'pm0b-grant', { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: 0 }, snap);
      assert.equal(granted.ok, true, JSON.stringify(granted));
      // B1: 管理条目较新 → 读显示管理值；旧改命中管理源；旧删同时墓碑+删旧表，不复活
      store.explicitPrefs.create({ id: 'shared-pref', ownerId: actor0b, text: '旧表旧值', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
      snap = store.managementPreferences.read(actor0b).snapshot;
      let added = await casAs(actor0b, 'pm0b-shared', { type: 'preferenceEntry', id: 'shared-pref', text: '管理新值' }, snap);
      assert.equal(added.ok, true, JSON.stringify(added));
      let list = await get();
      assert.equal(list.items.find((row) => row.id === 'shared-pref')?.text, '管理新值', '管理较新时读显示管理值');
      let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'shared-pref', text: '旧改口更新管理新值' })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.preference?.text, '旧改口更新管理新值');
      assert.equal(store.explicitPrefs.get('shared-pref').text, '旧表旧值', '旧改命中管理源，不误改旧表行');
      assert.equal((await get()).items.find((row) => row.id === 'shared-pref')?.text, '旧改口更新管理新值');
      let del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/shared-pref', {}), p('shared-pref')));
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal(store.explicitPrefs.get('shared-pref'), null, '删除同 id 时旧表残留行一并清掉');
      assert.equal((await get()).items.some((row) => row.id === 'shared-pref'), false, '删除后 GET 立即消失');
      assert.equal((await get()).items.some((row) => row.id === 'shared-pref'), false, '再次 GET 不复活');
      // B2: 旧表行较新（管理旧） → 读显示旧表值；旧改命中旧表源（不误写管理）；旧删同时墓碑管理旧条目，删后不复活
      const older = Date.now() - 60000;
      const legacyNewerAt = new Date(Date.now() - 30000).toISOString();
      store.explicitPrefs.create({ id: 'legacy-newer', ownerId: actor0b, text: '旧表更新值', createdAt: legacyNewerAt, updatedAt: legacyNewerAt });
      snap = store.managementPreferences.read(actor0b).snapshot;
      added = await store.managementPreferences.compareAndSet({ actor: actor0b, operationId: 'pm0b-older', payload: { type: 'preferenceEntry', id: 'legacy-newer', text: '管理旧值' }, expectedVersion: snap.version, expectedHash: snap.contentHash, nowMs: older });
      assert.equal(added.ok, true, JSON.stringify(added));
      list = await get();
      assert.equal(list.items.find((row) => row.id === 'legacy-newer')?.text, '旧表更新值', '旧表较新时读合并保留旧表值');
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'legacy-newer', text: '旧改口更新旧表行' })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.preference?.text, '旧改口更新旧表行');
      assert.equal(store.explicitPrefs.get('legacy-newer').text, '旧改口更新旧表行', '旧改命中旧表源');
      assert.equal(store.managementPreferences.read(actor0b).state.content.preferenceEntries['legacy-newer'].text, '管理旧值', '旧改未误写管理旧条目');
      assert.equal((await get()).items.find((row) => row.id === 'legacy-newer')?.text, '旧改口更新旧表行');
      del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/legacy-newer', {}), p('legacy-newer')));
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal(store.explicitPrefs.get('legacy-newer'), null);
      assert.equal(store.managementPreferences.read(actor0b).state.content.preferenceEntries['legacy-newer'], null, '管理旧条目写墓碑，防止旧表删除后它又出现');
      assert.equal((await get()).items.some((row) => row.id === 'legacy-newer'), false, '旧表删除后管理旧条目不得再出现');
      assert.equal((await get()).items.some((row) => row.id === 'legacy-newer'), false, '再次 GET 仍不出现');
    });
    // ---- C. 开态（MANAGE_BYPASS=1）：合并列表里的旧表行/管理行都改/删一致 ----
    process.env.MANAGE_BYPASS = '1';
    await withExpectedActor(actor1, async (token) => {
      const req = (method, url, body) => mk(method, url, { body, token });
      const get = async () => { const r = await call(await prefsRoute.GET(req('GET', '/api/tomorrow/preferences'))); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
      let snap = store.managementPreferences.read(actor1).snapshot;
      let granted = await casAs(actor1, 'pm1-grant', { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: 0 }, snap);
      assert.equal(granted.ok, true, JSON.stringify(granted));
      // 旧表行（无管理条目）在开态合并读取可见
      store.explicitPrefs.create({ id: 'legacy-only', ownerId: actor1, text: '旧表行值', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      let list = await get();
      assert.equal(list.items.find((row) => row.id === 'legacy-only')?.text, '旧表行值', '开态合并读可见旧表行');
      // 开态旧 POST（带 CAS）修改旧表行 → CAS 写管理条目覆写，读回新值
      let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'legacy-only', text: '开态改旧表行', operationId: 'pm1-upd-legacy', expectedVersion: list.version, expectedHash: list.contentHash })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.preference?.text, '开态改旧表行');
      list = await get();
      assert.equal(list.items.find((row) => row.id === 'legacy-only')?.text, '开态改旧表行');
      // 开态旧 DELETE（带 CAS）删除这条可见记录 → 管理墓碑隐藏旧表行，GET 不再出现，再 POST 同 id 404
      let del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/legacy-only', { operationId: 'pm1-del-legacy', expectedVersion: list.version, expectedHash: list.contentHash }), p('legacy-only')));
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal((await get()).items.some((row) => row.id === 'legacy-only'), false, '开态删除后 GET 不再出现');
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'legacy-only', text: '已删不应可改', operationId: 'pm1-upd-hidden', expectedVersion: (await get()).version, expectedHash: (await get()).contentHash })));
      assert.equal(r.status, 404, '已删/隐藏记录改应 404：' + JSON.stringify(r.body));
      // 开态新建管理偏好 → 改 → 删（带 CAS）完整一致
      let prefList = await get();
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { text: '开态新建偏好', operationId: 'pm1-create', expectedVersion: prefList.version, expectedHash: prefList.contentHash })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const pid = r.body.preference.id;
      prefList = await get();
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: pid, text: '开态修改偏好', operationId: 'pm1-update', expectedVersion: prefList.version, expectedHash: prefList.contentHash })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      prefList = await get();
      assert.equal(prefList.items.find((row) => row.id === pid)?.text, '开态修改偏好');
      del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/' + pid, { operationId: 'pm1-delete', expectedVersion: prefList.version, expectedHash: prefList.contentHash }), p(pid)));
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal((await get()).items.some((row) => row.id === pid), false);
      // 保护项 setting-* 仍明确 403（不是静默成功/404）
      del = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/setting-theme', { operationId: 'pm1-del-setting', expectedVersion: (await get()).version, expectedHash: (await get()).contentHash }), p('setting-theme')));
      assert.equal(del.status, 403);
      assert.equal(del.body.code, 'preference_protected');
    });
  } finally {
    process.env.MANAGE_BYPASS = previousBypass;
  }
});

// ============================================================================
// 11. task-120 P2-3：POST 成功后 GET 的缓存/epoch/inflight 竞争。
//     真实加载 public/js/tomorrow-core.js（vm + 最小 DOM + 可控 fetch），用 deferred + 真实延时权重覆盖：
//       · 写进行中启动的 GET 在写完成前/后返回两种时序；
//       · 写前启动的旧 GET 在写完成后返回；
//       · 写进行中的 inflight GET 合并与写后必须新拉；
//       · sendResult/syncSettings/post/patch/del 以及正常 TTL 缓存仍命中。
// ============================================================================
test('P2-3 写成功后 GET 不回填 stale 缓存：post/sendResult/patch/del/syncSettings 并发时序与 inflight', async () => {
  const vm = await import('node:vm');
  const coreSource = fs.readFileSync(path.join(ROOT, 'public/js/tomorrow-core.js'), 'utf8');
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
  async function waitUntil(pred, label, timeoutMs = 2000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) { if (pred()) return; await delay(2); }
    throw Error('等待超时：' + label);
  }
  function makeCore(handler) {
    const noop = () => {};
    function mkEl() {
      return {
        tagName: 'DIV', children: [], style: { setProperty: noop, removeProperty: noop }, dataset: {}, hidden: false, disabled: false, value: '', innerHTML: '', textContent: '', scrollTop: 0, scrollHeight: 0,
        classList: { add: noop, remove: noop, toggle: () => false, contains: () => false },
        setAttribute: noop, getAttribute: () => null, removeAttribute: noop, addEventListener: noop, removeEventListener: noop,
        appendChild(c) { return c; }, insertBefore(c) { return c; }, remove: noop, focus: noop, click: noop,
        querySelector: () => mkEl(), querySelectorAll: () => [], closest: () => null,
        getBoundingClientRect: () => ({ width: 0, height: 0, left: 0, top: 0 }), before: noop, after: noop, replaceWith: noop, contains: () => false,
      };
    }
    const doc = {
      documentElement: mkEl(), body: mkEl(), head: mkEl(), activeElement: null, hidden: false, visibilityState: 'visible',
      querySelector: () => mkEl(), querySelectorAll: () => [], getElementById: () => mkEl(),
      createElement: () => mkEl(), createTextNode: (t) => ({ textContent: t }), createComment: () => mkEl(), createDocumentFragment: () => mkEl(),
      addEventListener: noop, removeEventListener: noop,
    };
    const lsData = {};
    const storage = { getItem: (k) => Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null, setItem: (k, v) => { lsData[k] = String(v); }, removeItem: (k) => { delete lsData[k]; } };
    const wrappedFetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith('/api/tomorrow/session')) return jsonResponse({ token: 'test-token' });
      return handler(u, opts || {});
    };
    const win = { TOMORROW_API_BASE: '', matchMedia: () => ({ matches: false, addEventListener: noop, addListener: noop }), addEventListener: noop, removeEventListener: noop, scrollTo: noop, localStorage: storage, document: doc, navigator: {}, location: { href: 'https://fixture.test/' }, setTimeout, clearTimeout, setInterval, clearInterval };
    const sandbox = { console, document: doc, localStorage: storage, window: win, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, fetch: wrappedFetch, AbortController, Promise, Blob, crypto: globalThis.crypto };
    win.window = win; Object.assign(win, { console, URL, TextEncoder, TextDecoder, AbortController, fetch: wrappedFetch, Promise });
    vm.runInNewContext(coreSource, sandbox);
    return win.TomorrowAPI;
  }
  const PATH = '/api/tomorrow/items';
  async function runWriteRace(method, getDelay, writeDelay) {
    const label = method + ' getDelay=' + getDelay + ' writeDelay=' + writeDelay;
    let getCalls = 0, writeCalls = 0;
    const writeGate = deferred(); const staleGate = deferred();
    const api = makeCore(async (url, opts) => {
      const m = String(opts.method || 'GET').toUpperCase();
      if (url === PATH && m === 'GET') {
        getCalls++;
        if (getCalls === 1) { await delay(getDelay); return staleGate.promise; }
        return jsonResponse({ ok: true, value: 'fresh-' + getCalls });
      }
      if (url === PATH && m === (method === 'SEND_POST' ? 'POST' : method)) {
        writeCalls++;
        await delay(writeDelay);
        return writeGate.promise;
      }
      throw Error('unexpected ' + m + ' ' + url);
    });
    let writeP;
    if (method === 'POST') writeP = api.post(PATH, { n: 1 });
    else if (method === 'SEND_POST') writeP = api.sendResult('POST', PATH, { n: 1 });
    else if (method === 'PATCH') writeP = api.patch(PATH, { n: 1 });
    else if (method === 'DELETE') writeP = api.del(PATH);
    else throw Error('bad method ' + method);
    await waitUntil(() => writeCalls === 1, label + ' 写请求发出');
    const staleP = api.getResult(PATH); // 写进行中启动的 GET：旧值
    await waitUntil(() => getCalls === 1, label + ' 写中 GET 发出');
    // 用真实延时权重控制两个响应到达先后：0/25 与 25/0 覆盖「旧 GET 先回填」与「写先完成再回填」两向竞争
    setTimeout(() => { writeGate.resolve(jsonResponse({ ok: true, value: 'written' })); }, writeDelay);
    setTimeout(() => { staleGate.resolve(jsonResponse({ ok: true, value: 'stale-1' })); }, getDelay);
    await writeP;
    const staleRes = await staleP;
    assert.equal(staleRes.ok, true);
    assert.equal(staleRes.data.value, 'stale-1', label + '：写中 GET 本身返回旧值（in-flight 事实）');
    const fresh = await api.getResult(PATH);
    assert.equal(fresh.data.value, 'fresh-2', label + '：写成功后 GET 不得回填/命中 stale 缓存');
    assert.equal(getCalls, 2, label + '：写后应重新发起 GET');
    const cached = await api.getResult(PATH);
    assert.equal(cached.data.value, 'fresh-2');
    assert.equal(getCalls, 2, label + '：正常短 TTL 缓存仍命中');
  }
  for (const method of ['POST', 'SEND_POST', 'PATCH', 'DELETE']) {
    await runWriteRace(method, 0, 25); // 写中 GET 先返回并尝试缓存，写后完成
    await runWriteRace(method, 25, 0); // 写先完成，写中 GET 后返回并尝试缓存
  }
  // 写开始前就发出的旧 GET，在写成功后返回：不得回填
  {
    let getCalls = 0, writeCalls = 0; const oldGate = deferred(); const writeGate = deferred();
    const api = makeCore(async (url, opts) => {
      const m = String(opts.method || 'GET').toUpperCase();
      if (url === PATH && m === 'GET') { getCalls++; if (getCalls === 1) return oldGate.promise; return jsonResponse({ ok: true, value: 'fresh-' + getCalls }); }
      if (url === PATH && m === 'POST') { writeCalls++; return writeGate.promise; }
      throw Error('unexpected ' + m + ' ' + url);
    });
    const oldP = api.getResult(PATH);
    await waitUntil(() => getCalls === 1, '写前 GET 发出');
    const writeP = api.post(PATH, { n: 1 });
    await waitUntil(() => writeCalls === 1, '写发出');
    writeGate.resolve(jsonResponse({ ok: true }));
    await writeP;
    oldGate.resolve(jsonResponse({ ok: true, value: 'stale-before-write' }));
    const oldRes = await oldP;
    assert.equal(oldRes.data.value, 'stale-before-write');
    const fresh = await api.getResult(PATH);
    assert.equal(fresh.data.value, 'fresh-2', '写前启动、写后返回的旧 GET 不得回填缓存');
    assert.equal(getCalls, 2);
  }
  // 写进行中同一路径 inflight 合并：两个读共享旧请求；写成功后下一次读必须新拉，不能命中旧 inflight/缓存
  {
    let getCalls = 0, writeCalls = 0; const staleGate = deferred(); const writeGate = deferred();
    const api = makeCore(async (url, opts) => {
      const m = String(opts.method || 'GET').toUpperCase();
      if (url === PATH && m === 'GET') { getCalls++; if (getCalls === 1) return staleGate.promise; return jsonResponse({ ok: true, value: 'fresh-' + getCalls }); }
      if (url === PATH && m === 'POST') { writeCalls++; return writeGate.promise; }
      throw Error('unexpected ' + m + ' ' + url);
    });
    const writeP = api.post(PATH, { n: 1 });
    await waitUntil(() => writeCalls === 1, 'inflight 场景写发出');
    const g1 = api.getResult(PATH);
    const g2 = api.getResult(PATH);
    await waitUntil(() => getCalls === 1, 'inflight GET 发出');
    await delay(5);
    assert.equal(getCalls, 1, '写中相同 epoch 的 GET 应合并 inflight');
    writeGate.resolve(jsonResponse({ ok: true }));
    await writeP;
    staleGate.resolve(jsonResponse({ ok: true, value: 'stale-inflight' }));
    const [r1, r2] = await Promise.all([g1, g2]);
    assert.equal(r1.data.value, 'stale-inflight');
    assert.equal(r2.data.value, 'stale-inflight');
    const fresh = await api.getResult(PATH);
    assert.equal(fresh.data.value, 'fresh-2', '写成功后新 GET 不得复用旧 inflight/缓存');
    assert.equal(getCalls, 2);
  }
  // syncSettings（sendResult GET→POST→GET）端到端：POST 进行中启动的旧设置 GET 在写成功后不能回填
  {
    let getCalls = 0, postCalls = 0; const postGate = deferred(); const staleGate = deferred(); let postedBody = null;
    const api = makeCore(async (url, opts) => {
      const m = String(opts.method || 'GET').toUpperCase();
      if (url === '/api/tomorrow/settings' && m === 'GET') {
        getCalls++;
        if (getCalls === 1) return jsonResponse({ object: 'settings', theme: null, fontSize: null, voice: { asr: null, tts: null, read: null }, version: 0, contentHash: 'h0' });
        if (getCalls === 2) return staleGate.promise;
        return jsonResponse({ object: 'settings', theme: 'dark', fontSize: null, voice: { asr: null, tts: null, read: null }, version: 1, contentHash: 'h1' });
      }
      if (url === '/api/tomorrow/settings' && m === 'POST') { postCalls++; postedBody = JSON.parse(opts.body || '{}'); return postGate.promise; }
      throw Error('unexpected ' + m + ' ' + url);
    });
    const syncP = api.syncSettings({ theme: 'dark' });
    await waitUntil(() => postCalls === 1, 'syncSettings POST 发出');
    assert.equal(postedBody.theme, 'dark');
    assert.ok(postedBody.operationId, 'syncSettings 应带 operationId');
    assert.equal(postedBody.expectedVersion, 0, 'syncSettings 带最新快照 version');
    assert.equal(postedBody.expectedHash, 'h0', 'syncSettings 带最新快照 contentHash');
    const staleP = api.getResult('/api/tomorrow/settings');
    await waitUntil(() => getCalls === 2, 'syncSettings POST 中旧 GET 发出');
    postGate.resolve(jsonResponse({ object: 'settings', theme: 'dark', version: 1, contentHash: 'h1' }));
    const synced = await syncP;
    assert.equal(synced.ok, true);
    assert.equal(synced.data.theme, 'dark');
    staleGate.resolve(jsonResponse({ object: 'settings', theme: null, version: 0, contentHash: 'h0' }));
    await staleP;
    const after = await api.getResult('/api/tomorrow/settings');
    assert.equal(after.data.theme, 'dark', 'syncSettings POST 成功后 GET 必须读到新值，不能回填旧设置');
    assert.equal(after.data.version, 1);
    assert.equal(getCalls, 3);
  }
});

// ============================================================================
// 12. task-123 P2-1 尾：pending 加载时过滤过期（不重放旧 operationId）、内存/存储按 owner 隔离、
//     切号/退出（存储读取 / storage 事件 / pagehide / 新登录首次加载）清理对应 pending。
//     真实 DOM harness + 真实 card-feedback route；fake clock 推进验证内存过期；owner A/B 双账号隔离。
// ============================================================================
test('P2-1 尾：pending 过期加载即过滤不重放；owner 隔离；切号/退出/新登录清理', async () => {
  const vm = await import('node:vm');
  const previousActor = process.env.TOMORROW_DEMO_ACTOR;
  const previousBypass = process.env.MANAGE_BYPASS;
  process.env.MANAGE_BYPASS = '0';
  const actorA = 'pending-owner-a';
  const actorB = 'pending-owner-b';
  const tokenA = auth.issueSession(actorA);
  const tokenB = auth.issueSession(actorB);
  const PENDING_KEY = 'tm-card-feedback-pending-v1';
  const TTL_MS = 2 * 60 * 60 * 1000;
  const data = {};
  const storage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    removeItem(k) { delete data[k]; },
    get length() { return Object.keys(data).length; },
    key(i) { return Object.keys(data)[i] ?? null; },
  };
  storage.setItem('tm-owner', actorA);
  let fakeNow = Date.now();
  class FakeDate extends Date {
    constructor(...args) { if (args.length) { super(...args); } else { super(fakeNow); } }
    static now() { return fakeNow; }
  }
  const state = { dropBeforeServerPost: false, dropNextCardPost: false, recorded: [] };
  class El {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {};
      this.style = { setProperty() {}, removeProperty() {} }; this.hidden = false; this.disabled = false; this.value = ''; this._text = '';
      const set = new Set();
      this.classList = { add: (...c) => c.forEach((x) => set.add(x)), remove: (...c) => c.forEach((x) => set.delete(x)), contains: (c) => set.has(c) };
    }
    set textContent(v) { this._text = String(v); }
    get textContent() { return this._text; }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(ev, fn) { (this.listeners[ev] || (this.listeners[ev] = [])).push(fn); }
    focus() {}
    click() { (this.listeners.click || []).forEach((fn) => fn({ target: this, preventDefault() {}, stopPropagation() {} })); }
  }
  function makeEnv(sharedStorage) {
    const document = { createElement: (t) => new El(t), getElementById: () => null, head: new El('head'), createTextNode: (t) => { const e = new El('#text'); e.textContent = t; return e; }, createDocumentFragment: () => new El('fragment'), hidden: false, addEventListener() {} };
    const winListeners = {};
    const sandbox = {
      document, console, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, localStorage: sharedStorage, Date: FakeDate,
      addEventListener(ev, fn) { (winListeners[ev] || (winListeners[ev] = [])).push(fn); },
      removeEventListener() {},
      fetch: async (url, init = {}) => {
        const method = String(init.method || 'GET').toUpperCase();
        const owner = sharedStorage.getItem('tm-owner') || '';
        process.env.TOMORROW_DEMO_ACTOR = owner || 'demo-operator';
        const token = owner === actorA ? tokenA : (owner === actorB ? tokenB : TOKEN);
        if (url === '/api/tomorrow/feedback/card' && method === 'POST') {
          const body = init.body ? JSON.parse(init.body) : {};
          if (['useful', 'not-interested', 'report', 'adjust'].includes(body.action)) {
            state.recorded.push({ owner, body });
            if (state.dropBeforeServerPost) { state.dropBeforeServerPost = false; throw new Error('simulated request lost before server'); }
            if (state.dropNextCardPost) {
              state.dropNextCardPost = false;
              const realReq = new Request('http://local' + url, { method, headers: { ...(init.headers || {}), 'x-p5-session': token }, body: init.body });
              await cardRoute.POST(realReq);
              throw new Error('simulated response lost');
            }
          }
        }
        const req = new Request('http://local' + url, { method, headers: { ...(init.headers || {}), 'x-p5-session': token }, body: init.body });
        if (url === '/api/tomorrow/feedback/card') return method === 'GET' ? cardRoute.GET(req) : cardRoute.POST(req);
        return new Response(JSON.stringify({ object: 'error', code: 'fixture.not_found' }), { status: 404 });
      },
    };
    sandbox.window = sandbox;
    sandbox.TomorrowAPI = {
      getResult: async (url) => {
        const r = await sandbox.fetch(url, { method: 'GET' });
        let d = null; try { d = await r.json(); } catch (e) {}
        return { ok: r.ok, status: r.status, data: d };
      },
      sendResult: async (method, url, body) => {
        const init = { method, headers: { 'Content-Type': 'application/json' } };
        if (body !== undefined) init.body = JSON.stringify(body);
        const r = await sandbox.fetch(url, init);
        let d = null; try { d = await r.json(); } catch (e) {}
        return { ok: r.ok, status: r.status, data: d };
      },
    };
    sandbox.__tmSessionToken = () => Promise.resolve(tokenA);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/card-v2-renderer.js'), 'utf8'), sandbox);
    return { renderer: sandbox.CardV2Renderer, emit(ev, payload) { (winListeners[ev] || []).forEach((fn) => fn(payload)); } };
  }
  const findBy = (root, pred) => { if (!root || !root.children) return null; if (pred(root)) return root; for (const c of root.children) { const hit = findBy(c, pred); if (hit) return hit; } return null; };
  const makeCtx = (task, events) => ({ reportTarget: { taskId: task.id, taskVersion: task.version }, reportTargetState: { target: { taskId: task.id, taskVersion: task.version }, reason: '' }, hostContext: { onFeedback: (p) => events.push(p) }, feedbackNoteEl: null, manageSnapshot: null });
  const waitFor = async (fn, label, timeoutMs = 5000) => { const end = Date.now() + timeoutMs; while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } throw Error('等待超时：' + label); };
  const btn = (wrap, kind) => findBy(wrap, (e) => e.tagName === 'BUTTON' && e.getAttribute('data-feedback') === kind);
  const fbRows = (actor, taskId) => defaultFeedbackStore().listFeedback({ actor, taskId });
  const postsFor = (owner, taskId, action) => state.recorded.filter((r) => r.owner === owner && r.body.targetId === taskId && r.body.action === action);
  try {
    const env = makeEnv(storage);
    // ① 加载时过滤已过期 storage pending（>TTL）：不重放旧 operationId，清理旧键
    const tExpired = seedTask('过期pending存储任务');
    const expiredKey = PENDING_KEY + '.' + actorA;
    const expiredIntent = 'useful|task|' + tExpired.id + '|' + tExpired.version + '|';
    storage.setItem(expiredKey, JSON.stringify({ [expiredIntent]: { operationId: 'cardfb-expired-op-1', request: { action: 'useful', operationId: 'cardfb-expired-op-1', targetType: 'task', targetId: tExpired.id, targetVersion: tExpired.version }, at: fakeNow - TTL_MS - 60000 } }));
    let events = []; let ctx = makeCtx(tExpired, events); let wrap = env.renderer.renderFeedback({}, ctx);
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.done === true), '过期 storage pending 后新提交成功');
    let list = postsFor(actorA, tExpired.id, 'useful');
    assert.equal(list.length, 1);
    assert.notEqual(list[0].body.operationId, 'cardfb-expired-op-1', '过期 pending 不得被重放/沿用');
    assert.equal(fbRows(actorA, tExpired.id).length, 1);
    assert.equal(storage.getItem(expiredKey), null, '加载时过滤过期 pending 并清理存储键');
    // ② 内存 pending 过期同样在加载时过滤（不重放首次失败尝试的旧 operationId）
    const tMem = seedTask('过期pending内存任务');
    events = []; ctx = makeCtx(tMem, events); wrap = env.renderer.renderFeedback({}, ctx);
    state.dropBeforeServerPost = true;
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.accepted === false && x.status === 0), '内存过期场景首次断网');
    assert.equal(postsFor(actorA, tMem.id, 'useful').length, 1);
    assert.ok(storage.getItem(PENDING_KEY + '.' + actorA), '失败后 pending 已保存（内存+存储）');
    fakeNow += TTL_MS + 1000; // 推进时钟超过 TTL
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.done === true), '过期内存 pending 后新提交成功');
    list = postsFor(actorA, tMem.id, 'useful');
    assert.equal(list.length, 2);
    assert.notEqual(list[1].body.operationId, list[0].body.operationId, '过期内存 pending 不得重放旧 operationId');
    assert.equal(fbRows(actorA, tMem.id).length, 1);
    assert.equal(storage.getItem(PENDING_KEY + '.' + actorA), null, '内存过期记录同时从存储清理');
    // ③ 直接切换账号（无 storage 事件；下次读取检测）→ A 内存/本地 pending 被清理；B 用新 opId，不读 A 记录
    const tIso = seedTask('切号隔离任务');
    fakeNow += 10;
    events = []; ctx = makeCtx(tIso, events); wrap = env.renderer.renderFeedback({}, ctx);
    state.dropBeforeServerPost = true;
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.accepted === false && x.status === 0), 'A 断网 pending 保存');
    const aOp = postsFor(actorA, tIso.id, 'useful')[0].body.operationId;
    assert.ok(storage.getItem(PENDING_KEY + '.' + actorA), 'A pending 已落本地');
    storage.setItem('tm-owner', actorB);
    events = []; ctx = makeCtx(tIso, events); wrap = env.renderer.renderFeedback({}, ctx);
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.done === true), 'B 切号后提交成功');
    const bPosts = postsFor(actorB, tIso.id, 'useful');
    assert.equal(bPosts.length, 1);
    assert.notEqual(bPosts[0].body.operationId, aOp, 'B 不得复用 A 的 pending operationId');
    assert.equal(fbRows(actorB, tIso.id).length, 1);
    assert.equal(fbRows(actorA, tIso.id).length, 0);
    assert.equal(storage.getItem(PENDING_KEY + '.' + actorA), null, '切号读取检测应清理 A 的本地 pending 键');
    // ④ 其它标签页切号（storage 事件）：立即清理旧 owner 的 pending 存储/内存
    const tEvent = seedTask('storage事件切号任务');
    fakeNow += 10;
    events = []; ctx = makeCtx(tEvent, events); wrap = env.renderer.renderFeedback({}, ctx); // 当前 owner B
    state.dropBeforeServerPost = true;
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.accepted === false && x.status === 0), 'B 断网 pending 保存');
    const bOpEvent = postsFor(actorB, tEvent.id, 'useful')[0].body.operationId;
    assert.ok(storage.getItem(PENDING_KEY + '.' + actorB), 'B pending 已落本地');
    storage.setItem('tm-owner', actorA);
    env.emit('storage', { key: 'tm-owner', oldValue: actorB, newValue: actorA });
    assert.equal(storage.getItem(PENDING_KEY + '.' + actorB), null, 'storage 事件切号应立即清理旧 owner 本地 pending');
    events = []; ctx = makeCtx(tEvent, events); wrap = env.renderer.renderFeedback({}, ctx);
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.done === true), 'storage 事件切号后 A 提交成功');
    const aOpEvent = postsFor(actorA, tEvent.id, 'useful')[0].body.operationId;
    assert.notEqual(aOpEvent, bOpEvent, '切号后不得复用另一账号 pending operationId');
    assert.equal(fbRows(actorA, tEvent.id).length, 1);
    assert.equal(fbRows(actorB, tEvent.id).length, 0);
    // ⑤ 退出登录（同页 pagehide + tm-owner 移除）：清理 pending 内存/存储键
    const tLogout = seedTask('退出清理pending任务');
    fakeNow += 10;
    events = []; ctx = makeCtx(tLogout, events); wrap = env.renderer.renderFeedback({}, ctx); // 当前 owner A
    state.dropBeforeServerPost = true;
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.accepted === false && x.status === 0), '退出前 pending 保存');
    assert.ok(storage.getItem(PENDING_KEY + '.' + actorA), '退出前 pending 存在');
    storage.removeItem('tm-owner');
    env.emit('pagehide', {});
    assert.equal(storage.getItem(PENDING_KEY + '.' + actorA), null, '退出 pagehide 应清理当前 owner pending 本地键');
    assert.equal(Object.keys(data).filter((k) => k.indexOf(PENDING_KEY) === 0).length, 0, '退出后不残留 pending 存储键');
    // ⑥ 登录页切换到 B 后新页面首次加载：清理其它 owner 遗留 pending 键（含无 owner 旧键），B 不读取/不复用
    storage.setItem('tm-owner', actorA);
    const staleIntent = 'useful|task|' + tExpired.id + '|' + tExpired.version + '|';
    storage.setItem(PENDING_KEY + '.' + actorA, JSON.stringify({ [staleIntent]: { operationId: 'cardfb-stale-foreign-1', request: { action: 'useful', operationId: 'cardfb-stale-foreign-1', targetType: 'task', targetId: tExpired.id, targetVersion: tExpired.version }, at: fakeNow } }));
    storage.setItem(PENDING_KEY, JSON.stringify({ [staleIntent]: { operationId: 'cardfb-stale-base-1', request: { action: 'useful', operationId: 'cardfb-stale-base-1', targetType: 'task', targetId: tExpired.id, targetVersion: tExpired.version }, at: fakeNow } }));
    storage.setItem('tm-owner', actorB);
    fakeNow += 10;
    const env2 = makeEnv(storage); // 模拟刷新/新登录后的首次加载（新渲染器实例，独立内存）
    const tFresh = seedTask('新登录清理旧owner pending任务');
    events = []; ctx = makeCtx(tFresh, events); wrap = env2.renderer.renderFeedback({}, ctx);
    btn(wrap, 'useful').click();
    await waitFor(() => events.find((x) => x.done === true), '新登录后 B 提交成功');
    assert.equal(storage.getItem(PENDING_KEY + '.' + actorA), null, '新登录首次加载应清掉其它 owner 遗留 pending 键');
    assert.equal(storage.getItem(PENDING_KEY), null, '无 owner 旧键也不得保留');
    const freshPosts = postsFor(actorB, tFresh.id, 'useful');
    assert.equal(freshPosts.length, 1);
    assert.notEqual(freshPosts[0].body.operationId, 'cardfb-stale-foreign-1');
    assert.equal(fbRows(actorB, tFresh.id).length, 1);
    assert.equal(fbRows(actorA, tFresh.id).length, 0);
  } finally {
    if (previousActor === undefined) delete process.env.TOMORROW_DEMO_ACTOR; else process.env.TOMORROW_DEMO_ACTOR = previousActor;
    if (previousBypass === undefined) delete process.env.MANAGE_BYPASS; else process.env.MANAGE_BYPASS = previousBypass;
  }
});

// ============================================================================
// 13. task-124 P2-2 尾：偏好双存储（旧表 + 管理权威）来源判定/合并读 fail-closed。
//     模拟 managed 读抛错/返回非 ok/损坏，legacy get/listByOwner 抛错：GET、POST(id)、DELETE（env 0/1）
//     必须返回 503 且两存储字节、版本、回执完全不变（不写/不删/无成功回执）；恢复后正常读写。
// ============================================================================
test('task-124 偏好双存储读取失败 fail-closed：GET/POST(id)/DELETE 503 不写不删，恢复后正常', async () => {
  const previousBypass = process.env.MANAGE_BYPASS;
  const actor0 = 'pref-fail-zero';
  const actor1 = 'pref-fail-one';
  const snapshots = (actor) => ({
    legacy: store.explicitPrefs.listByOwner(actor).map((row) => ({ ...row })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
    managed: JSON.parse(JSON.stringify(store.managementPreferences.read(actor).state)),
  });
  const stubManagedRead = (impl) => { const original = store.managementPreferences.read; store.managementPreferences.read = impl; return () => { store.managementPreferences.read = original; }; };
  const stubLegacyGet = (impl) => { const original = store.explicitPrefs.get; store.explicitPrefs.get = impl; return () => { store.explicitPrefs.get = original; }; };
  const stubLegacyList = (impl) => { const original = store.explicitPrefs.listByOwner; store.explicitPrefs.listByOwner = impl; return () => { store.explicitPrefs.listByOwner = original; }; };
  try {
    // ================= A. MANAGE_BYPASS=0 =================
    process.env.MANAGE_BYPASS = '0';
    await withExpectedActor(actor0, async (token) => {
      const req = (method, url, body) => mk(method, url, { body, token });
      const get = async () => call(await prefsRoute.GET(req('GET', '/api/tomorrow/preferences')));
      let snap = store.managementPreferences.read(actor0).snapshot;
      let g = await casAs(actor0, 'pf0-grant', { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: 0 }, snap);
      assert.equal(g.ok, true, JSON.stringify(g));
      snap = store.managementPreferences.read(actor0).snapshot;
      let a = await casAs(actor0, 'pf0-managed', { type: 'preferenceEntry', id: 'pf0-managed', text: '管理值0' }, snap);
      assert.equal(a.ok, true, JSON.stringify(a));
      store.explicitPrefs.create({ id: 'pf0-legacy', ownerId: actor0, text: '旧值0', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      const baseline = await get();
      assert.equal(baseline.status, 200, JSON.stringify(baseline.body));
      assert.ok(baseline.body.items.some((row) => row.id === 'pf0-managed' && row.text === '管理值0'));
      assert.ok(baseline.body.items.some((row) => row.id === 'pf0-legacy' && row.text === '旧值0'));
      const before = snapshots(actor0);
      // (a) managed 读抛错：旧改/旧删/管理删/GET 全部 503，不落任何写入或墓碑
      let restore = stubManagedRead(() => { throw new Error('synthetic managed read failure'); });
      try {
        let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf0-legacy', text: '不应写入-a1' })));
        assert.equal(r.status, 503, 'managed 读抛错时旧改应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'storage_error');
        r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf0-legacy', {}), p('pf0-legacy')));
        assert.equal(r.status, 503, 'managed 读抛错时旧删应 503（不得继续删旧表/报成功）：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'storage_error');
        r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf0-managed', {}), p('pf0-managed')));
        assert.equal(r.status, 503, 'managed 读抛错时管理删应 503：' + JSON.stringify(r.body));
        r = await get();
        assert.equal(r.status, 503, '合并读受 managed 失败影响应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'store.unavailable');
      } finally { restore(); }
      assert.deepEqual(snapshots(actor0), before, 'managed 读抛错：两存储状态/版本/回执必须完全不变');
      // (b) managed 读返回非 ok（损坏/不可用）：同样 fail-closed
      restore = stubManagedRead(() => ({ ok: false, code: 'storage_error', status: 503 }));
      try {
        let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf0-legacy', text: '不应写入-a2' })));
        assert.equal(r.status, 503);
        assert.equal(r.body.code, 'storage_error');
        r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf0-legacy', {}), p('pf0-legacy')));
        assert.equal(r.status, 503);
        assert.equal(r.body.code, 'storage_error');
        r = await get();
        assert.equal(r.status, 503);
      } finally { restore(); }
      assert.deepEqual(snapshots(actor0), before, 'managed 读非 ok：两存储不变');
      // (c) legacy get 抛错：改管理条目/删管理条目/删旧条目都 503，管理墓碑不得写入
      restore = stubLegacyGet(() => { throw new Error('synthetic legacy get failure'); });
      try {
        let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf0-managed', text: '不应写入-a3' })));
        assert.equal(r.status, 503, 'legacy 读抛错时改管理条目应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'storage_error');
        r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf0-managed', {}), p('pf0-managed')));
        assert.equal(r.status, 503, 'legacy 读抛错时删管理条目应 503（不得写墓碑）：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'storage_error');
        r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf0-legacy', {}), p('pf0-legacy')));
        assert.equal(r.status, 503);
        assert.equal(r.body.code, 'storage_error');
      } finally { restore(); }
      assert.deepEqual(snapshots(actor0), before, 'legacy 读抛错：两存储状态/版本/回执必须完全不变');
      // (d) legacy listByOwner 抛错：GET 合并读 503
      restore = stubLegacyList(() => { throw new Error('synthetic legacy list failure'); });
      try {
        const r = await get();
        assert.equal(r.status, 503, 'legacy 列表读抛错时 GET 应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'store.unavailable');
      } finally { restore(); }
      assert.deepEqual(snapshots(actor0), before);
      // (e) managed read 返回 ok 但 state 损坏/缺失：不得当空状态；GET/POST(id)/DELETE 503
      restore = stubManagedRead(() => ({ ok: true }));
      try {
        let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf0-legacy', text: '不应写入-a4' })));
        assert.equal(r.status, 503, 'managed state 损坏时旧改应 503：' + JSON.stringify(r.body));
        r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf0-legacy', {}), p('pf0-legacy')));
        assert.equal(r.status, 503, 'managed state 损坏时旧删应 503：' + JSON.stringify(r.body));
        r = await get();
        assert.equal(r.status, 503, 'managed state 损坏时 GET 应 503：' + JSON.stringify(r.body));
      } finally { restore(); }
      assert.deepEqual(snapshots(actor0), before, 'managed state 损坏：两存储不变');
      // 恢复后正常：旧表/管理条目均可改可删
      let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf0-legacy', text: '恢复后旧表改' })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.preference.text, '恢复后旧表改');
      r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf0-managed', text: '恢复后管理改' })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.preference.text, '恢复后管理改');
      r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf0-managed', {}), p('pf0-managed')));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf0-legacy', {}), p('pf0-legacy')));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const after = await get();
      assert.equal(after.status, 200, JSON.stringify(after.body));
      assert.equal(after.body.items.some((row) => row.id === 'pf0-managed' || row.id === 'pf0-legacy'), false);
    });
    // ================= B. MANAGE_BYPASS=1 =================
    process.env.MANAGE_BYPASS = '1';
    await withExpectedActor(actor1, async (token) => {
      const req = (method, url, body) => mk(method, url, { body, token });
      const get = async () => call(await prefsRoute.GET(req('GET', '/api/tomorrow/preferences')));
      let snap = store.managementPreferences.read(actor1).snapshot;
      let g = await casAs(actor1, 'pf1-grant', { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: 0 }, snap);
      assert.equal(g.ok, true, JSON.stringify(g));
      snap = store.managementPreferences.read(actor1).snapshot;
      let a = await casAs(actor1, 'pf1-managed', { type: 'preferenceEntry', id: 'pf1-managed', text: '管理值1' }, snap);
      assert.equal(a.ok, true, JSON.stringify(a));
      store.explicitPrefs.create({ id: 'pf1-legacy', ownerId: actor1, text: '旧值1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      const baseline = await get();
      assert.equal(baseline.status, 200, JSON.stringify(baseline.body));
      const s0 = { version: baseline.body.version, contentHash: baseline.body.contentHash };
      assert.ok(Number.isSafeInteger(s0.version) && typeof s0.contentHash === 'string');
      assert.ok(baseline.body.items.some((row) => row.id === 'pf1-managed' && row.text === '管理值1'));
      assert.ok(baseline.body.items.some((row) => row.id === 'pf1-legacy' && row.text === '旧值1'));
      const before = snapshots(actor1);
      // (a) managed 读抛错：开态 DELETE（带 CAS）/POST(id)/GET 全 503，无回执/版本推进
      let restore = stubManagedRead(() => { throw new Error('synthetic managed read failure'); });
      try {
        let r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf1-legacy', { operationId: 'pf1-del-legacy', expectedVersion: s0.version, expectedHash: s0.contentHash }), p('pf1-legacy')));
        assert.equal(r.status, 503, '开态 managed 读抛错 DELETE 应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'storage_error');
        r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf1-legacy', text: '不应写入-b1', operationId: 'pf1-upd-legacy', expectedVersion: s0.version, expectedHash: s0.contentHash })));
        assert.equal(r.status, 503, '开态 managed 读抛错 POST(id) 应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'storage_error');
        r = await get();
        assert.equal(r.status, 503, '开态 managed 读抛错 GET 应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'store.unavailable');
      } finally { restore(); }
      assert.deepEqual(snapshots(actor1), before, '开态 managed 读抛错：两存储状态/版本/回执必须完全不变');
      // (b) legacy listByOwner 抛错：开态 DELETE 管理条目/POST(id)/GET 全 503，不写墓碑
      restore = stubLegacyList(() => { throw new Error('synthetic legacy list failure'); });
      try {
        let r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf1-managed', { operationId: 'pf1-del-managed', expectedVersion: s0.version, expectedHash: s0.contentHash }), p('pf1-managed')));
        assert.equal(r.status, 503, '开态 legacy 读抛错 DELETE 应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'storage_error');
        r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf1-managed', text: '不应写入-b2', operationId: 'pf1-upd-managed', expectedVersion: s0.version, expectedHash: s0.contentHash })));
        assert.equal(r.status, 503, '开态 legacy 读抛错 POST(id) 应 503：' + JSON.stringify(r.body));
        assert.equal(r.body.code, 'storage_error');
        r = await get();
        assert.equal(r.status, 503, '开态 legacy 读抛错 GET 应 503：' + JSON.stringify(r.body));
      } finally { restore(); }
      assert.deepEqual(snapshots(actor1), before, '开态 legacy list 抛错：两存储状态/版本/回执必须完全不变');
      // (c) managed 读返回非 ok：开态 DELETE/POST(id) 503 且无回执
      restore = stubManagedRead(() => ({ ok: false, code: 'storage_error', status: 503 }));
      try {
        let r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf1-managed', { operationId: 'pf1-del-managed-b3', expectedVersion: s0.version, expectedHash: s0.contentHash }), p('pf1-managed')));
        assert.equal(r.status, 503);
        assert.equal(r.body.code, 'storage_error');
        r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf1-legacy', text: '不应写入-b3', operationId: 'pf1-upd-legacy-b3', expectedVersion: s0.version, expectedHash: s0.contentHash })));
        assert.equal(r.status, 503);
        assert.equal(r.body.code, 'storage_error');
      } finally { restore(); }
      assert.deepEqual(snapshots(actor1), before, '开态 managed 读非 ok：两存储不变');
      // 恢复后正常：开态旧表行经 CAS 改可读回；管理条目经 CAS 删可消失
      let r = await call(await prefsRoute.POST(req('POST', '/api/tomorrow/preferences', { id: 'pf1-legacy', text: '恢复后管理覆写', operationId: 'pf1-recover-upd', expectedVersion: s0.version, expectedHash: s0.contentHash })));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      let after = await get();
      assert.equal(after.status, 200, JSON.stringify(after.body));
      assert.equal(after.body.version, s0.version + 1);
      assert.equal(after.body.items.find((row) => row.id === 'pf1-legacy')?.text, '恢复后管理覆写');
      r = await call(await prefsIdRoute.DELETE(req('DELETE', '/api/tomorrow/preferences/pf1-managed', { operationId: 'pf1-recover-del', expectedVersion: after.body.version, expectedHash: after.body.contentHash }), p('pf1-managed')));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      after = await get();
      assert.equal(after.status, 200, JSON.stringify(after.body));
      assert.equal(after.body.items.some((row) => row.id === 'pf1-managed'), false);
    });
  } finally {
    if (previousBypass === undefined) delete process.env.MANAGE_BYPASS; else process.env.MANAGE_BYPASS = previousBypass;
  }
});
