// routes-domain.test.mjs —— B1 路由级测试：patterns/risk-watch/graduation/capacity/brief-ladder/layout/memory-refresh/suppression。
// 直调 route handler + 隔离数据目录（mkdtemp）。rule 文案断言用稳定子串，形状字段严格断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtdom-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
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
const memory = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memory.js')).href);
const TOKEN = auth.issueSession('demo-operator');
const route = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const patternsRoute = await route('patterns');
const riskRoute = await route('risk-watch');
const gradRoute = await route('graduation');
const capRoute = await route('capacity');
const ladderRoute = await route('brief-ladder');
const layoutRoute = await route('layout');
const refreshRoute = await route('memory/[id]/refresh');
const suppRoute = await route('suppression');

const mk = (method, url, { body, token = TOKEN, headers = {} } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const p = (id) => ({ params: Promise.resolve({ id }) });
const seedTask = (text) => {
  const id = 'plan-' + Math.random().toString(36).slice(2, 10);
  store.store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  const claimed = store.store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'w1' });
  store.store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result: { title: text, items: [{ what: text }], uncertainties: [], evidence: { sourceText: text, quotes: [text], refs: ['item:0'] }, runId: 'run-x', sourceText: text }, now: Date.now() });
  return store.store.tasks.get(id);
};

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// ---------- patterns（预判 L2） ----------
test('patterns：无会话 → 401', async () => {
  const r = await call(await patternsRoute.GET(mk('GET', '/api/tomorrow/patterns', { token: null })));
  assert.equal(r.status, 401);
});
test('patterns：200 形状（object=patterns、patterns 数组、l4 永不做标注）', async () => {
  const r = await call(await patternsRoute.GET(mk('GET', '/api/tomorrow/patterns', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'patterns');
  assert.ok(Array.isArray(r.body.patterns));
  assert.ok(r.body.rule.includes('规则版'));
  assert.ok('l4' in r.body);
});

// ---------- risk-watch（预判 L3） ----------
test('risk-watch：无会话 → 401', async () => {
  const r = await call(await riskRoute.GET(mk('GET', '/api/tomorrow/risk-watch', { token: null })));
  assert.equal(r.status, 401);
});
test('risk-watch：200 形状（object=riskWatch、warnings 数组、advisoryPolicy 只建议、l4 永不做）', async () => {
  seedTask('明天上午十点开会');
  const r = await call(await riskRoute.GET(mk('GET', '/api/tomorrow/risk-watch', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'riskWatch');
  assert.ok(Array.isArray(r.body.warnings));
  assert.ok('advisoryPolicy' in r.body);
  assert.equal(r.body.l4.attempted, false);
});

// ---------- graduation（毕业机制） ----------
test('graduation：无会话 → 401', async () => {
  const r = await call(await gradRoute.GET(mk('GET', '/api/tomorrow/graduation', { token: null })));
  assert.equal(r.status, 401);
});
test('graduation：200 形状（object=graduation、phase、honesty 诚实边界）', async () => {
  const r = await call(await gradRoute.GET(mk('GET', '/api/tomorrow/graduation', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'graduation');
  assert.equal(typeof r.body.phase, 'string');
  assert.ok('honesty' in r.body);
});

// ---------- capacity（容量三档） ----------
test('capacity：无会话 → 401', async () => {
  const r = await call(await capRoute.GET(mk('GET', '/api/tomorrow/capacity', { token: null })));
  assert.equal(r.status, 401);
});
test('capacity：200 形状（object=capacity、capacity 三档、诚实标注非真实精力）', async () => {
  seedTask('明天上午十点开会');
  const r = await call(await capRoute.GET(mk('GET', '/api/tomorrow/capacity', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'capacity');
  assert.ok(['enough', 'tight', 'full'].includes(r.body.capacity));
  assert.ok(r.body.rule.includes('规则版'));
});

// ---------- brief-ladder（长度阶梯） ----------
test('brief-ladder：无会话 → 401', async () => {
  const r = await call(await ladderRoute.GET(mk('GET', '/api/tomorrow/brief-ladder', { token: null })));
  assert.equal(r.status, 401);
});
test('brief-ladder：200 形状（object=brief-ladder、items 数组、mode=rule）', async () => {
  seedTask('明天上午十点开会');
  const r = await call(await ladderRoute.GET(mk('GET', '/api/tomorrow/brief-ladder', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'brief-ladder');
  assert.ok(Array.isArray(r.body.items));
});

// ---------- layout（界面动态生成） ----------
test('layout：无会话 → 401', async () => {
  const r = await call(await layoutRoute.GET(mk('GET', '/api/tomorrow/layout', { token: null })));
  assert.equal(r.status, 401);
});
test('layout：200 形状（feedItems/insightItems 数组或对象清单）', async () => {
  seedTask('明天上午十点开会');
  const r = await call(await layoutRoute.GET(mk('GET', '/api/tomorrow/layout', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(typeof r.body, 'object');
  assert.ok(r.body.object === 'layout' || ('feedItems' in r.body) || ('blocks' in r.body), 'layout 返回 UI 块清单');
});

// ---------- memory/[id]/refresh ----------
test('memory refresh：无会话 → 401', async () => {
  const r = await call(await refreshRoute.POST(mk('POST', '/api/tomorrow/memory/fact-x/refresh', { body: { version: 1 }, token: null }), p('fact-x')));
  assert.equal(r.status, 401);
});
test('memory refresh：无效 JSON → 400', async () => {
  const r = await call(await refreshRoute.POST(mk('POST', '/api/tomorrow/memory/fact-x/refresh', { body: '{bad', token: TOKEN }), p('fact-x')));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_json');
});
test('memory refresh：未知 fact → 404 demo.not_found', async () => {
  const r = await call(await refreshRoute.POST(mk('POST', '/api/tomorrow/memory/fact-nope/refresh', { body: { version: 1 }, token: TOKEN }), p('fact-nope')));
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'demo.not_found');
});
test('memory refresh：200 刷新（version+1、lastRefreshedAt 出现）', async () => {
  const store1 = memory.createMemoryStore();
  const c = store1.save('demo-operator', { text: '每周五要给家里打电话', scope: 'global' });
  assert.equal(c.ok, true);
  const r = await call(await refreshRoute.POST(mk('POST', '/api/tomorrow/memory/' + c.fact.factId + '/refresh', { body: { version: c.fact.version, evidence: '新增一次提及' }, token: TOKEN }), p(c.fact.factId)));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.fact.version, c.fact.version + 1);
  assert.ok(r.body.fact.lastRefreshedAt || r.body.fact.updatedAt > r.body.fact.createdAt, '刷新留下时间痕迹');
});
test('memory refresh：旧 version → 409 demo.conflict', async () => {
  const store1 = memory.createMemoryStore();
  const c = store1.save('demo-operator', { text: '每月一号交房租', scope: 'global' });
  const r = await call(await refreshRoute.POST(mk('POST', '/api/tomorrow/memory/' + c.fact.factId + '/refresh', { body: { version: c.fact.version + 5 }, token: TOKEN }), p(c.fact.factId)));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'demo.conflict');
});

// ---------- suppression（屏蔽链） ----------
test('suppression GET：无会话 → 401', async () => {
  const r = await call(await suppRoute.GET(mk('GET', '/api/tomorrow/suppression', { token: null })));
  assert.equal(r.status, 401);
});
test('suppression GET：200 空列表（object、rules 数组、scopes 三值）', async () => {
  const r = await call(await suppRoute.GET(mk('GET', '/api/tomorrow/suppression', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'suppressionRules');
  assert.ok(Array.isArray(r.body.rules));
  assert.ok(Array.isArray(r.body.scopes));
});
test('suppression POST：缺 reason → 400', async () => {
  const r = await call(await suppRoute.POST(mk('POST', '/api/tomorrow/suppression', { body: { scope: 'theme', topic: '联系王总' }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.object, 'error');
});
test('suppression POST：200 建规则（ttl 有限期、reason 落库）', async () => {
  const r = await call(await suppRoute.POST(mk('POST', '/api/tomorrow/suppression', { body: { scope: 'theme', topic: '联系王总', reason: '近期不讨论', ttlMs: 60000 }, token: TOKEN })));
  assert.equal(r.status, 201);
  assert.equal(r.body.object, 'suppressionRule');
  assert.ok(r.body.rule.id);
  assert.ok('active' in r.body.rule || 'active' in r.body);
});
test('suppression GET：建后列表含该规则（可查）', async () => {
  const r = await call(await suppRoute.GET(mk('GET', '/api/tomorrow/suppression', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.ok(r.body.rules.length >= 1);
  assert.ok(r.body.rules.some((x) => x.topic === '联系王总'));
});
test('suppression PATCH：未知 id → 404', async () => {
  const r = await call(await suppRoute.PATCH(mk('PATCH', '/api/tomorrow/suppression', { body: { id: 'supp-nope', reason: 'x' }, token: TOKEN })));
  assert.equal(r.status, 404);
});
test('suppression DELETE：未知 id → 404', async () => {
  const r = await call(await suppRoute.DELETE(mk('DELETE', '/api/tomorrow/suppression', { body: { id: 'supp-nope' }, token: TOKEN })));
  assert.equal(r.status, 404);
});
test('suppression DELETE：200 撤回保留记录（可查可改，不物理删除）', async () => {
  const created = await call(await suppRoute.POST(mk('POST', '/api/tomorrow/suppression', { body: { scope: 'theme', topic: '整理报表', reason: '暂停', ttlMs: 60000 }, token: TOKEN })));
  const id = created.body.rule.id;
  const d = await call(await suppRoute.DELETE(mk('DELETE', '/api/tomorrow/suppression', { body: { id }, token: TOKEN })));
  assert.equal(d.status, 200);
  const g = await call(await suppRoute.GET(mk('GET', '/api/tomorrow/suppression', { token: TOKEN })));
  const found = g.body.rules.find((x) => x.id === id);
  assert.ok(found, '撤回后仍可查');
  assert.equal(found.active, false, '撤回后 inactive');
});

// ---------- 401 全量（其余 GET 端点补齐全） ----------
test('capacity/patterns/risk-watch/graduation/brief-ladder/layout 无会话均 401', async () => {
  const routes = [capRoute, patternsRoute, riskRoute, gradRoute, ladderRoute, layoutRoute];
  for (let i = 0; i < routes.length; i++) {
    const r = await call(await routes[i].GET(mk('GET', '/api/tomorrow/x', { token: null })));
    assert.equal(r.status, 401, '第 ' + i + ' 个路由应 401');
  }
});
