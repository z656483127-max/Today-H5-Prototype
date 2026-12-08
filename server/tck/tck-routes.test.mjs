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
const { createTckBundleStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tck', 'store', 'index.mjs')).href);
const { businessDayKey } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'businessDay.js')).href);
const todayRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'today', 'route.js')).href);
const generateRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'generate', 'route.js')).href);
const feedbackRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'feedback', 'route.js')).href);
const seenRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'seen', 'route.js')).href);
const bundleRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'bundle', '[hash]', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const H64 = (seed) => seed.padEnd(64, 'B').slice(0, 64);
const STORE_DIR = path.join(process.env.STORE_DATA_DIR, 'tck');
// 业务日口径：与路由默认存储 defaultTckBundleStore（server/tck/feature.mjs）一致（Asia/Shanghai）。
// 机器本地时区 ≠ 业务时区时跨午夜会差一天：断言与测试侧入库都必须用业务日，不能取机器本地日期。
delete process.env.TOMORROW_BUSINESS_TZ; // 业务时区走默认 Asia/Shanghai
const bizDayKey = (ms) => businessDayKey(ms);
const realStore = () => createTckBundleStore({ dir: STORE_DIR, dailyLimit: 3, dayKey: bizDayKey });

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
  const offDeps = { tckEnabled: off, readForOwner: touched, ownerSession: touched, store: touched, collectFacts: touched, generateCards: touched };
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
    assert.equal(body.dayKey, businessDayKey(Date.now()), '清单按业务日（北京）');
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

const okCards = (hashes) => async () => ({ topicBasis: 'model', topics: hashes.map((h) => ({ title: h })),
  cards: hashes.map((h) => ({ ok: true, hash: H64(h), zip: Buffer.from('z' + h), basis: 'model', manifest: { id: 'card.tck.' + h, name: '卡' + h }, topic: { title: '卡' + h, why: 'w', kind: 'unresolved' } })) });
const fakeStore = (seen, { used = 0, limit = 12, saveResult } = {}) => () => ({
  usage: () => ({ ok: true, used, limit, dayKey: '2026-12-07' }),
  save: (input) => { (seen.saves ||= []).push(input); return saveResult ? saveResult(input) : { ok: true, created: true, record: { hash: input.hash, cardId: input.cardId, title: input.title, createdAt: 't' }, quota: { used: used + seen.saves.length, limit, dayKey: '2026-12-07' } }; },
});

test('generate：主流程——采集 actor → 分类 → AI 生成多张 → 同批次入库归属 → 200 tckCards', async () => {
  const seen = {};
  const deps = {
    tckEnabled: () => true,
    collectFacts: async ({ actor }) => { seen.actor = actor; return { facts: [{ id: 'conv:main:m1', kind: 'qa', text: '发票抬头', occurredAt: new Date().toISOString(), meta: { role: 'user' } }], sourceRuns: [{ name: 'conversation', ok: true, count: 1, ms: 1 }] }; },
    generateCards: async (input) => { seen.input = input; return okCards(['g1', 'g2'])(); },
    ports: { selectTopics: async () => ({}), llm: { complete: async () => ({}) } },
    store: fakeStore(seen),
  };
  const res = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), deps);
  const { status, body } = await json(res);
  assert.equal(status, 200);
  assert.equal(body.object, 'tckCards');
  assert.deepEqual(body.items.map((i) => i.hash), [H64('g1'), H64('g2')]);
  assert.equal(body.topicBasis, 'model');
  assert.equal(seen.actor, ACTOR, '采集与存储都以会话 actor 归属');
  assert.ok(seen.saves.every((s) => s.ownerId === ACTOR && s.batchId === body.batchId));
  assert.equal(seen.input.facts[0].text, '用户：发票抬头', '分类刀给对话加角色前缀');
});

test('generate：无素材 422 / 无题 422 / 超限 429 / 生成失败 502 / 未登录 401', async () => {
  const base = { tckEnabled: () => true, ports: {}, collectFacts: async () => ({ facts: [{ id: 'f1', kind: 'memory', text: '记忆' }], sourceRuns: [] }) };
  const noFacts = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), {
    ...base, collectFacts: async () => ({ facts: [], sourceRuns: [] }), store: () => ({ ...fakeStore({})(), logRun() {} }),
    buildStarter: async () => ({ ok: false, stage: 'build', errors: ['x'] }),
    generateCards: async () => { throw new Error('不应调用生成'); },
  });
  assert.equal((await json(noFacts)).body.code, 'tck.no_facts');
  const noTopic = await json(await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), {
    ...base, store: fakeStore({}), generateCards: async () => ({ topicBasis: 'model', topics: [], cards: [] }) }));
  assert.equal(noTopic.status, 422); assert.equal(noTopic.body.code, 'tck.no_topic');
  const over = await json(await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), {
    ...base, store: fakeStore({}, { used: 12, limit: 12 }), generateCards: async () => { throw new Error('超限不应调模型'); } }));
  assert.equal(over.status, 429);
  assert.equal(over.body.code, 'tck.daily_limit');
  const failed = await json(await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: {} }), {
    ...base, store: fakeStore({}), generateCards: async () => { throw new Error('boom'); } }));
  assert.equal(failed.status, 502);
  assert.equal(failed.body.code, 'tck.generate_failed');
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

test('feedback：本人卡反馈后今天页隐藏、近期反馈可读；他人 403；非法动作 400；不存在 404；开关关 404；运行留痕可查', async () => {
  const off = await feedbackRoute.tckFeedback(mk('POST', '/api/tomorrow/tck/feedback', { body: {} }), { tckEnabled: () => false, ownerSession: () => { throw new Error('不得触碰'); } });
  assert.equal(off.status, 404);
  process.env.TCK_CARD = '1';
  try {
    const store = createTckBundleStore({ dir: STORE_DIR }); // 不设上限：前面用例已用掉当日配额
    const mine = H64('f1'); const other = H64('f2');
    store.save({ hash: mine, zip: Buffer.from('m'), ownerId: ACTOR, title: '发票抬头', batchId: 'fb1', meta: { factIds: ['conv:main:1'] } });
    store.save({ hash: other, zip: Buffer.from('o'), ownerId: 'other-owner', batchId: 'fb2' });
    const bad = await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { hash: mine, action: 'explode' } })));
    assert.equal(bad.status, 400);
    const forbidden = await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { hash: other, action: 'dismiss' } })));
    assert.equal(forbidden.status, 403);
    assert.equal((await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { hash: H64('zz'), action: 'done' } })))).status, 404);
    const ok = await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { hash: mine, action: 'done' } })));
    assert.equal(ok.status, 200); assert.equal(ok.body.action, 'done');
    assert.ok(!store.list({ ownerId: ACTOR }).items.some((i) => i.hash === mine), '已处理的卡今天页不再显示');
    assert.deepEqual(store.recentFeedback({ ownerId: ACTOR }).items.map((x) => [x.title, x.action, x.factIds]), [['发票抬头', 'done', ['conv:main:1']]]);
    store.logRun({ ownerId: ACTOR, run: { jobId: 'j1', topicBasis: 'model' } });
    const runs = await json(await todayRoute.GET(mk('GET', '/api/tomorrow/tck/today?view=runs')));
    assert.equal(runs.body.object, 'tckRuns'); assert.equal(runs.body.items[0].jobId, 'j1');
  } finally {
    process.env.TCK_CARD = '0';
  }
});

test('对照 Today 补齐：today 返回 hidden/updatedAt/slot/currentSlot/paused/pins；restore 找回；pin/unpin；seen 曝光；generate auto 透传', async () => {
  const off = await seenRoute.tckSeen(mk('POST', '/api/tomorrow/tck/seen', { body: {} }), { tckEnabled: () => false, ownerSession: () => { throw new Error('不得触碰'); } });
  assert.equal(off.status, 404);
  process.env.TCK_CARD = '1';
  try {
    const store = createTckBundleStore({ dir: STORE_DIR, dayKey: bizDayKey });
    const a = H64('p1'); const b = H64('p2');
    store.save({ hash: a, zip: Buffer.from('a'), ownerId: ACTOR, title: '学吉他', batchId: 'pb1', meta: { slot: 'morning', why: '练到第 3 课' } });
    store.save({ hash: b, zip: Buffer.from('b'), ownerId: ACTOR, title: '报销', batchId: 'pb1', meta: { slot: 'morning' } });
    await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { hash: b, action: 'dismiss' } }));
    let t = await json(await todayRoute.GET(mk('GET', '/api/tomorrow/tck/today')));
    assert.equal(t.status, 200);
    assert.ok(t.body.hidden.some((h) => h.hash === b));
    assert.equal(t.body.slot, 'morning'); assert.ok(['morning', 'evening'].includes(t.body.currentSlot));
    assert.equal(t.body.paused, false); assert.ok(t.body.updatedAt);
    const r = await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { hash: b, action: 'restore' } })));
    assert.equal(r.status, 200);
    t = await json(await todayRoute.GET(mk('GET', '/api/tomorrow/tck/today')));
    assert.ok(t.body.items.some((i) => i.hash === b) && !t.body.hidden.some((h) => h.hash === b), '找回后重新显示');
    const pin = await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { hash: a, action: 'pin' } })));
    assert.equal(pin.status, 200); assert.equal(pin.body.items[0].title, '学吉他');
    t = await json(await todayRoute.GET(mk('GET', '/api/tomorrow/tck/today')));
    assert.equal(t.body.pins[0].title, '学吉他');
    const un = await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { action: 'unpin', pinId: pin.body.items[0].id } })));
    assert.equal(un.status, 200); assert.equal(un.body.items.length, 0);
    assert.equal((await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { action: 'unpin', pinId: 'nope' } })))).status, 404);
    const seen = await json(await seenRoute.POST(mk('POST', '/api/tomorrow/tck/seen', { body: { hashes: [a, b, 'x'] } })));
    assert.equal(seen.status, 200); assert.equal(seen.body.marked, 2);
    assert.equal((await seenRoute.POST(mk('POST', '/api/tomorrow/tck/seen', { body: { hashes: [a] }, token: null }))).status, 401);
    let got;
    await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', { body: { auto: true } }), { tckEnabled: () => true, store: fakeStore({}), generate: async (actor, d) => { got = d.auto; return { status: 200, body: {} }; } });
    assert.equal(got, true);
    await generateRoute.tckGenerate(new Request('http://local/api/tomorrow/tck/generate', { method: 'POST', headers: { 'x-p5-session': TOKEN, 'X-Requested-With': 'fetch', origin: 'http://local' } }), { tckEnabled: () => true, store: fakeStore({}), generate: async (actor, d) => { got = d.auto; return { status: 200, body: {} }; } });
    assert.equal(got, false, '空体 = 手动生成');
  } finally {
    process.env.TCK_CARD = '0';
  }
});

test('跨 owner：他人卡 opened/restore/pin 403；他人 pinId unpin 404；seen 他人 hash 标记 0；打开今天页记一次访问', async () => {
  process.env.TCK_CARD = '1';
  try {
    const store = createTckBundleStore({ dir: STORE_DIR });
    const theirs = H64('xo1');
    store.save({ hash: theirs, zip: Buffer.from('x'), ownerId: 'other-owner', title: '他人卡', batchId: 'xo' });
    const theirPin = store.pin({ ownerId: 'other-owner', hash: theirs }).pins[0].id;
    for (const action of ['opened', 'restore', 'pin']) {
      const r = await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { hash: theirs, action } })));
      assert.equal(r.status, 403, action);
    }
    assert.equal((await json(await feedbackRoute.POST(mk('POST', '/api/tomorrow/tck/feedback', { body: { action: 'unpin', pinId: theirPin } })))).status, 404);
    assert.equal(store.pins({ ownerId: 'other-owner' }).items.length, 1, '他人常驻主题不受影响');
    const seen = await json(await seenRoute.POST(mk('POST', '/api/tomorrow/tck/seen', { body: { hashes: [theirs] } })));
    assert.equal(seen.body.marked, 0);
    await todayRoute.GET(mk('GET', '/api/tomorrow/tck/today'));
    assert.ok(store.activeOwners({ days: 3 }).items.includes(ACTOR), '打开今天页 = 活跃');
  } finally {
    process.env.TCK_CARD = '0';
  }
});
