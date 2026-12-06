// tck-routes.test.mjs —— TCK 三接口（任务卡⑨）：开关关=404 零读、today 清单、generate 触发（含 429/422/401）、
// bundle 指纹取包（越权 403 / 不存在 404 / 非法指纹 404）。
// 直调 route handler（Node registerHooks 映射 next/server 与 @/ 别名）+ 隔离数据目录（mkdtemp，不碰主仓 data）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-routes-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_SESSION_SECRET = 'tck-route-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.TCK_CARD = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TCK_DAILY_LIMIT;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });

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
const { createTckBundleStore, dayKeyOf } = await import(pathToFileURL(path.join(ROOT, 'server', 'tck', 'store', 'index.mjs')).href);
const todayRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'today', 'route.js')).href);
const generateRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'generate', 'route.js')).href);
const bundleRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'bundle', '[hash]', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const H64 = (seed) => seed.padEnd(64, 'B').slice(0, 64);
const STORE_DIR = path.join(process.env.STORE_DATA_DIR, 'tck');
const realStore = () => createTckBundleStore({ dir: STORE_DIR, dailyLimit: 3 });

const mk = (method, url, { body, token = TOKEN, headers = {} } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const json = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const pHash = (hash) => ({ params: Promise.resolve({ hash }) });

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

test('开关关 = 404 零读：三接口不碰会话/采集/存储', async () => {
  const touched = () => { throw new Error('switch-off 不得触碰'); };
  const off = () => false;
  const offDeps = { tckEnabled: off, readForOwner: touched, ownerSession: touched, store: touched, collectFacts: touched, generateCard: touched };
  const r1 = await todayRoute.tckToday(mk('GET', '/api/tomorrow/tck/today'), offDeps);
  assert.equal(r1.status, 404);
  assert.equal((await r1.json()).code, 'tck.disabled');
  const r2 = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), offDeps);
  assert.equal(r2.status, 404);
  assert.equal((await r2.json()).code, 'tck.disabled');
  const r3 = await bundleRoute.tckBundle(mk('GET', '/api/tomorrow/tck/bundle/' + H64('x')), pHash(H64('x')), offDeps);
  assert.equal(r3.status, 404);
  assert.equal((await r3.json()).code, 'tck.disabled');
});

test('today：返回本人当日清单（真实会话 + 真实存储）', async () => {
  process.env.TCK_CARD = '1';
  try {
    const store = realStore();
    store.save({ hash: H64('a1'), zip: Buffer.from('z1'), ownerId: ACTOR, cardId: 'card.tck.1', title: '卡一' });
    store.save({ hash: H64('a2'), zip: Buffer.from('z2'), ownerId: ACTOR, cardId: 'card.tck.2', title: '卡二' });
    store.save({ hash: H64('a3'), zip: Buffer.from('z3'), ownerId: 'other-owner', cardId: 'card.tck.3' });
    const res = await todayRoute.GET(mk('GET', '/api/tomorrow/tck/today'));
    const { status, body } = await json(res);
    assert.equal(status, 200);
    assert.equal(body.object, 'tckCards');
    assert.equal(body.dayKey, dayKeyOf(Date.now()), '清单按真实本地日');
    assert.deepEqual(body.items.map((i) => i.hash).sort(), [H64('a1'), H64('a2')].sort(), '只含本人当日');
    assert.ok(!body.items.some((i) => i.hash === H64('a3')), '他人卡片不出现');
  } finally {
    process.env.TCK_CARD = '0';
  }
});

test('today：未带会话 → 401', async () => {
  process.env.TCK_CARD = '1';
  try {
    const res = await todayRoute.GET(mk('GET', '/api/tomorrow/tck/today', { token: null }));
    assert.equal((await json(res)).status, 401);
  } finally {
    process.env.TCK_CARD = '0';
  }
});

test('generate：触发链路——采集 actor → 生成缝 → 存储归属 → 200 指纹+quota', async () => {
  const seen = {};
  const deps = {
    tckEnabled: () => true,
    collectFacts: async ({ actor }) => { seen.actor = actor; return { facts: [{ id: 'conv:main:m1' }], sourceRuns: [{ name: 'conversation', ok: true, count: 1, ms: 1 }] }; },
    generateCard: async () => ({ ok: true, hash: H64('g1'), cardId: 'card.tck.g', manifest: { name: '卡' }, zip: Buffer.from('gz') }),
    store: () => ({
      save: (input) => {
        seen.save = input;
        return { ok: true, created: true, record: { hash: input.hash }, quota: { used: 1, limit: 12, dayKey: '2026-12-07' } };
      },
    }),
  };
  const res = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: { conversationId: 'main' } }), deps);
  const { status, body } = await json(res);
  assert.equal(status, 200);
  assert.equal(body.object, 'tckCard');
  assert.equal(body.hash, H64('g1'));
  assert.equal(body.created, true);
  assert.deepEqual(body.quota, { used: 1, limit: 12, dayKey: '2026-12-07' });
  assert.equal(seen.actor, ACTOR, '采集与存储都以会话 actor 归属');
  assert.equal(seen.save.ownerId, ACTOR);
  assert.deepEqual(seen.save.zip, Buffer.from('gz'));
});

test('generate：无素材 422 / 超限 429 / 生成失败 502 / 未登录 401', async () => {
  const base = {
    tckEnabled: () => true,
    collectFacts: async () => ({ facts: [{ id: 'f1' }], sourceRuns: [] }),
  };
  const noFacts = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), {
    ...base,
    generateCard: async () => ({ ok: false, code: 'tck.no_facts', status: 422, message: '没有素材' }),
    store: () => { throw new Error('不应触存储'); },
  });
  assert.equal((await json(noFacts)).status, 422);
  const overLimit = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), {
    ...base,
    generateCard: async () => ({ ok: true, hash: H64('g2'), cardId: 'card.tck.g', manifest: { name: '卡' }, zip: Buffer.from('gz') }),
    store: () => ({ save: () => ({ ok: false, status: 429, code: 'tck.daily_limit', message: '已达上限', quota: { used: 12, limit: 12, dayKey: '2026-12-07' } }) }),
  });
  const over = await json(overLimit);
  assert.equal(over.status, 429);
  assert.equal(over.body.code, 'tck.daily_limit');
  assert.deepEqual(over.body.quota, { used: 12, limit: 12, dayKey: '2026-12-07' });
  const failed = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), {
    ...base,
    generateCard: async () => ({ ok: false, code: 'tck.bundle_failed', status: 502, stage: 'gate', errors: ['x'] }),
    store: () => { throw new Error('不应触存储'); },
  });
  const failedBody = await json(failed);
  assert.equal(failedBody.status, 502);
  assert.equal(failedBody.body.stage, 'gate');
  const unauthorized = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {}, token: null }), base);
  assert.equal((await json(unauthorized)).status, 401);
});

test('bundle：本人取包 → zip 字节；他人 → 403；不存在/非法指纹 → 404', async () => {
  process.env.TCK_CARD = '1';
  try {
    const store = realStore();
    const hash = H64('b1');
    store.save({ hash, zip: Buffer.from('bundle-bytes'), ownerId: ACTOR, cardId: 'card.tck.b' });
    const ok = await bundleRoute.GET(mk('GET', '/api/tomorrow/tck/bundle/' + hash), pHash(hash));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'application/zip');
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), Buffer.from('bundle-bytes'));
    const foreignHash = H64('b2');
    store.save({ hash: foreignHash, zip: Buffer.from('x'), ownerId: 'other-owner' });
    const foreign = await bundleRoute.GET(mk('GET', '/api/tomorrow/tck/bundle/' + foreignHash), pHash(foreignHash));
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json()).code, 'tck.forbidden');
    const missing = await bundleRoute.GET(mk('GET', '/api/tomorrow/tck/bundle/' + H64('nope')), pHash(H64('nope')));
    assert.equal(missing.status, 404);
    const invalid = await bundleRoute.GET(mk('GET', '/api/tomorrow/tck/bundle/not-a-hash'), pHash('not-a-hash'));
    assert.equal(invalid.status, 404);
    const unauthorized = await bundleRoute.GET(mk('GET', '/api/tomorrow/tck/bundle/' + hash, { token: null }), pHash(hash));
    assert.equal(unauthorized.status, 401);
  } finally {
    process.env.TCK_CARD = '0';
  }
});
