// routes-basic.test.mjs —— B1 路由级测试：session/plan/plan-confirm/runs/runs[id]/stream/scene/quota/ask/preferences。
// 直调 route handler（Node registerHooks 映射 next/server 与 @/ 别名）+ 隔离数据目录（mkdtemp，不写主仓 data）。
// 不启服务、不联网、不调供应商；限流桶按 actor×method+path，本文件不设 RATE_LIMIT_MAX（默认 120，不测 429，429 见 routes-rate.test.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtbasic-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.TOMORROW_QUOTA_PATH = path.join(dir, 'quota.json');
process.env.TOMORROW_PROFILE_PATH = path.join(dir, 'profile.json');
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
const TOKEN = auth.issueSession('demo-operator');
const route = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const sessionRoute = await route('session');
const planRoute = await route('plan');
const confirmRoute = await route('plan/confirm');
const runsRoute = await route('runs');
const runIdRoute = await route('runs/[runId]');
const streamRoute = await route('runs/[runId]/stream');
const sceneRoute = await route('scene');
const quotaRoute = await route('quota');
const askRoute = await route('ask');
const prefsRoute = await route('preferences');
const prefIdRoute = await route('preferences/[id]');

const mk = (method, url, { body, token = TOKEN, headers = {} } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const p = (id) => ({ params: Promise.resolve({ id }) });
const pRun = (runId) => ({ params: Promise.resolve({ runId }) });

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// ---------- session ----------
test('session：200 签发 demo 会话（object/actor/token/synthetic）', async () => {
  const r = await call(await sessionRoute.POST(mk('POST', '/api/tomorrow/session', { token: null })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'demo_session');
  assert.equal(r.body.actor, 'demo-operator');
  assert.equal(typeof r.body.token, 'string');
  assert.equal(r.body.synthetic, true);
});
test('session：DEMO_SESSION 关闭 → 403 demo.session_disabled', async () => {
  const prev = process.env.TOMORROW_DEMO_SESSION;
  process.env.TOMORROW_DEMO_SESSION = '0';
  try {
    const r = await call(await sessionRoute.POST(mk('POST', '/api/tomorrow/session', { token: null })));
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'demo.session_disabled');
  } finally { process.env.TOMORROW_DEMO_SESSION = prev; }
});
test('session：缺 secret → 503 demo.session_unavailable', async () => {
  const prev = process.env.P5_SESSION_SECRET;
  delete process.env.P5_SESSION_SECRET;
  try {
    const r = await call(await sessionRoute.POST(mk('POST', '/api/tomorrow/session', { token: null })));
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'demo.session_unavailable');
  } finally { process.env.P5_SESSION_SECRET = prev; }
});

// ---------- plan ----------
test('plan：无会话 → 401 demo.unauthorized', async () => {
  const r = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: 'x', operationId: 'op-a' }, token: null })));
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 'demo.unauthorized');
});
test('plan：无效 JSON → 400 demo.invalid_json', async () => {
  const r = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: '{broken', token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_json');
});
test('plan：字段白名单外 → 400 demo.invalid_input', async () => {
  const r = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: 'x', operationId: 'op-b', extra: 1 }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});
test('plan：200 返回 run 形状（runId/draftVersion/draft/questions/mode=rule）', async () => {
  const r = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: '明天联系王总确认合作方案', operationId: 'op-1' }, token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'run');
  assert.ok(r.body.runId.startsWith('run-'));
  assert.equal(r.body.draftVersion, 1);
  assert.ok(Array.isArray(r.body.draft.items));
  assert.ok(Array.isArray(r.body.questions));
  assert.equal(r.body.mode, 'rule');
});
test('plan：同 operationId 异载荷 → 409 语义冲突', async () => {
  const first = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: '明天上午开会', operationId: 'op-2' }, token: TOKEN })));
  assert.equal(first.status, 200);
  const second = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: '完全不同的内容', operationId: 'op-2' }, token: TOKEN })));
  assert.equal(second.status, 409);
  assert.equal(second.body.object, 'error');
  assert.equal(typeof second.body.code, 'string');
});

// ---------- plan/confirm ----------
test('confirm：无会话 → 401', async () => {
  const r = await call(await confirmRoute.POST(mk('POST', '/api/tomorrow/plan/confirm', { body: { decision: 'approved' }, token: null })));
  assert.equal(r.status, 401);
});
test('confirm：缺 runId → 404 demo.not_found', async () => {
  const r = await call(await confirmRoute.POST(mk('POST', '/api/tomorrow/plan/confirm', { body: { decision: 'approved' }, token: TOKEN })));
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'demo.not_found');
});
test('confirm：非法 decision → 400 demo.invalid_input', async () => {
  const r = await call(await confirmRoute.POST(mk('POST', '/api/tomorrow/plan/confirm', { body: { runId: 'run-x', decision: 'maybe' }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});
test('confirm：旧 draftVersion → 409（版本保护）', async () => {
  const pl = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: '明天下午联系供应商', operationId: 'op-3' }, token: TOKEN })));
  const r = await call(await confirmRoute.POST(mk('POST', '/api/tomorrow/plan/confirm', { body: { runId: pl.body.runId, decision: 'approved', draftVersion: 0 }, token: TOKEN })));
  assert.equal(r.status, 409);
  assert.equal(r.body.object, 'error');
});
test('confirm：200 生成任务（object=task、taskId、双轴字段）', async () => {
  const pl = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: '明天上午整理项目方案', operationId: 'op-4' }, token: TOKEN })));
  const r = await call(await confirmRoute.POST(mk('POST', '/api/tomorrow/plan/confirm', { body: { runId: pl.body.runId, decision: 'approved', draftVersion: pl.body.draftVersion }, token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'task');
  assert.ok(r.body.taskId.startsWith('plan-'));
  assert.equal(r.body.task.status, 'succeeded');
  assert.ok(r.body.task.name);
});

// ---------- runs ----------
test('runs GET：无会话 → 401', async () => {
  const r = await call(await runsRoute.GET(mk('GET', '/api/tomorrow/runs', { token: null })));
  assert.equal(r.status, 401);
});
test('runs GET：200 list 形状', async () => {
  const r = await call(await runsRoute.GET(mk('GET', '/api/tomorrow/runs', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'list');
  assert.ok(Array.isArray(r.body.items));
});
test('runs/[id] GET：无会话 → 401', async () => {
  const r = await call(await runIdRoute.GET(mk('GET', '/api/tomorrow/runs/run-nope', { token: null }), pRun('run-nope')));
  assert.equal(r.status, 401);
});
test('runs/[id] GET：未知 run → 404 demo.not_found', async () => {
  const r = await call(await runIdRoute.GET(mk('GET', '/api/tomorrow/runs/run-nope', { token: TOKEN }), pRun('run-nope')));
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'demo.not_found');
});
test('runs/[id] POST：无效 JSON → 400 demo.invalid_json', async () => {
  const r = await call(await runIdRoute.POST(mk('POST', '/api/tomorrow/runs/run-nope', { body: '{bad', token: TOKEN }), pRun('run-nope')));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_json');
});
test('runs/[id] POST：不支持的 action → 400 demo.invalid_action', async () => {
  const r = await call(await runIdRoute.POST(mk('POST', '/api/tomorrow/runs/run-nope', { body: { action: 'bogus' }, token: TOKEN }), pRun('run-nope')));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_action');
});

// ---------- stream ----------
test('stream GET：无会话 → 401', async () => {
  const r = await call(await streamRoute.GET(mk('GET', '/api/tomorrow/runs/run-nope/stream', { token: null }), pRun('run-nope')));
  assert.equal(r.status, 401);
});
test('stream GET：未知 run → 404 demo.not_found', async () => {
  const r = await call(await streamRoute.GET(mk('GET', '/api/tomorrow/runs/run-nope/stream', { token: TOKEN }), pRun('run-nope')));
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'demo.not_found');
});

// ---------- scene ----------
test('scene GET：无会话 → 401', async () => {
  const r = await call(await sceneRoute.GET(mk('GET', '/api/tomorrow/scene', { token: null })));
  assert.equal(r.status, 401);
});
test('scene GET：空态（scene:null + 四值清单 + rule）', async () => {
  const r = await call(await sceneRoute.GET(mk('GET', '/api/tomorrow/scene', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'sceneState');
  assert.equal(r.body.scene, null);
  assert.equal(r.body.scenes.length, 4);
  assert.equal(r.body.rule, '场景（规则版）· 非真实环境感知');
});
test('scene POST：200 写入并读回', async () => {
  const w = await call(await sceneRoute.POST(mk('POST', '/api/tomorrow/scene', { body: { scene: 'commute' }, token: TOKEN })));
  assert.equal(w.status, 200);
  assert.equal(w.body.scene, 'commute');
  const g = await call(await sceneRoute.GET(mk('GET', '/api/tomorrow/scene', { token: TOKEN })));
  assert.equal(g.body.scene, 'commute');
});
test('scene POST：非法值 → 400 demo.invalid_input', async () => {
  const r = await call(await sceneRoute.POST(mk('POST', '/api/tomorrow/scene', { body: { scene: 'party' }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});

// ---------- quota ----------
test('quota GET：无会话 → 401', async () => {
  const r = await call(await quotaRoute.GET(mk('GET', '/api/tomorrow/quota?topic=x', { token: null })));
  assert.equal(r.status, 401);
});
test('quota GET：缺 topic → 200 三态聚合（B3 契约：state∈normal/nearing/exhausted，不返回计数）', async () => {
  const r = await call(await quotaRoute.GET(mk('GET', '/api/tomorrow/quota', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.ok(['normal', 'nearing', 'exhausted'].includes(r.body.state), 'state 三态');
  assert.equal(typeof r.body.note, 'string');
  assert.ok(!('timesAsked' in r.body) && !('count' in r.body), '不返回计数（红线）');
});
test('quota POST：同主题 3 次 → 1/2 accommodate、3 truth', async () => {
  const phases = [];
  for (let i = 0; i < 3; i++) {
    const r = await call(await quotaRoute.POST(mk('POST', '/api/tomorrow/quota', { body: { topic: '联系王总确认合作' }, token: TOKEN })));
    assert.equal(r.status, 200);
    phases.push(r.body.timesAsked + ':' + r.body.phase);
  }
  assert.deepEqual(phases, ['1:accommodate', '2:accommodate', '3:truth']);
});
test('quota GET：读回 3 次 truth + rule', async () => {
  const r = await call(await quotaRoute.GET(mk('GET', '/api/tomorrow/quota?topic=' + encodeURIComponent('联系王总确认合作'), { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.timesAsked, 3);
  assert.equal(r.body.phase, 'truth');
  assert.equal(r.body.quotaN, 3);
});
test('quota POST：缺 topic → 400', async () => {
  const r = await call(await quotaRoute.POST(mk('POST', '/api/tomorrow/quota', { body: {}, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});

// ---------- ask ----------
test('ask GET：无会话 → 401', async () => {
  const r = await call(await askRoute.GET(mk('GET', '/api/tomorrow/ask', { token: null })));
  assert.equal(r.status, 401);
});
test('ask GET：200 生成问题（object=ask、question、rule）', async () => {
  const r = await call(await askRoute.GET(mk('GET', '/api/tomorrow/ask?topic=' + encodeURIComponent('联系王总'), { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'ask');
  assert.equal(typeof r.body.question, 'string');
  assert.ok(r.body.rule.includes('规则版'));
});
test('ask POST：非法 type → 400 demo.invalid_input', async () => {
  const r = await call(await askRoute.POST(mk('POST', '/api/tomorrow/ask', { body: { type: 'bad', topic: 'x' }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});
test('ask POST：200 拒答记账（direct → remember_boundary）', async () => {
  const r = await call(await askRoute.POST(mk('POST', '/api/tomorrow/ask', { body: { type: 'direct', topic: '联系王总' }, token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'ask_log');
  assert.equal(r.body.action, 'remember_boundary');
  assert.ok(r.body.entryId);
});

// ---------- preferences ----------
test('preferences GET：无会话 → 401', async () => {
  const r = await call(await prefsRoute.GET(mk('GET', '/api/tomorrow/preferences', { token: null })));
  assert.equal(r.status, 401);
});
test('preferences GET：200 空列表', async () => {
  const r = await call(await prefsRoute.GET(mk('GET', '/api/tomorrow/preferences', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'list');
  assert.deepEqual(r.body.items, []);
});
test('preferences POST：200 创建', async () => {
  const r = await call(await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { text: '简报不超过 3 句' }, token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'preference');
  assert.equal(r.body.created, true);
  assert.ok(r.body.preference.id);
});
test('preferences POST：无效 JSON → 400 demo.invalid_json', async () => {
  const r = await call(await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: '{bad', token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_json');
});
test('preferences/[id] DELETE：未知 id → 404 demo.not_found', async () => {
  const r = await call(await prefIdRoute.DELETE(mk('DELETE', '/api/tomorrow/preferences/pref-nope', { token: TOKEN }), p('pref-nope')));
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'demo.not_found');
});
test('preferences/[id] DELETE：200 删除后列表消失', async () => {
  const c = await call(await prefsRoute.POST(mk('POST', '/api/tomorrow/preferences', { body: { text: '临时偏好' }, token: TOKEN })));
  const d = await call(await prefIdRoute.DELETE(mk('DELETE', '/api/tomorrow/preferences/' + c.body.preference.id, { token: TOKEN }), p(c.body.preference.id)));
  assert.equal(d.status, 200);
  const g = await call(await prefsRoute.GET(mk('GET', '/api/tomorrow/preferences', { token: TOKEN })));
  assert.equal(g.body.items.some((x) => x.id === c.body.preference.id), false, '已删条目不在列表');
});
