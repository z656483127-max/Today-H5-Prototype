// server/tck/labelFacts.test.mjs —— 任务卡十四 DSH 接入：模型标签口胶水（createLabelFacts）+ 生成路由注入 + 预生成路径注入。
// 全程注入假 transport，不发真实模型请求；数据目录 mkdtemp 隔离；直调 route handler（registerHooks 映射 next/server 与 @/ 别名）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-labels-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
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

const { createLabelFacts, LABEL_FACTS_CACHE_MAX } = await import(pathToFileURL(path.join(ROOT, 'server', 'tck', 'labelFacts.mjs')).href);
const { generateTodayTckCards } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'tckCards.js')).href);
const { runTckPregenTick } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'tckPregen.js')).href);
const pregen = await import(pathToFileURL(path.join(ROOT, 'server', 'tck', 'pregenerate.mjs')).href);
const generateRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'generate', 'route.js')).href);

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const ON = { LABEL_PRODUCER_ENABLED: '1' };
const canned = (labels, confidence = 0.85) => ({ ok: true, mocked: false, content: JSON.stringify({ labels, confidence }), toolCalls: [], usage: {} });
const FOUR = { domain: 'work', kind: 'task', intent: 'act', urgency: 'now' };
const H64 = (seed) => String(seed).padEnd(64, 'B').slice(0, 64);
const mk = (method, url, body) => new Request('http://local' + url, {
  method,
  headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const session = { ownerSession: () => ({ ok: true, actor: 'u1', headers: {} }) };
const fakeRouteStore = (seen) => () => ({
  usage: () => ({ ok: true, used: 0, limit: 12, dayKey: '2026-12-07' }),
  save: (input) => { (seen.saves ||= []).push(input); return { ok: true, created: true, record: { hash: input.hash, cardId: input.cardId, title: input.title, createdAt: 't' }, quota: { used: seen.saves.length, limit: 12 } }; },
});
const okCards = (h) => async () => ({ topicBasis: 'model', topics: [{ title: 't' }],
  cards: [{ ok: true, hash: H64(h), zip: Buffer.from('z'), basis: 'model', manifest: { id: 'card.tck.' + h, name: '卡' }, topic: { title: 't', why: 'w', kind: 'unresolved' } }] });
const taskFact = { id: 'task:1', source: 'task', kind: 'task', text: '交周报', occurredAt: new Date().toISOString(), meta: { status: 'open' } };

// ==================== 胶水（labelFacts 工厂） ====================
test('胶水：开关关 → 返回 {}，零模型调用（规则标签路径不变）', async () => {
  let calls = 0;
  const lf = createLabelFacts({ env: {}, transport: async () => { calls += 1; return canned(FOUR); } });
  assert.deepEqual(await lf([{ id: 'a', text: '素材A' }, { id: 'b', text: '素材B' }]), {});
  assert.equal(calls, 0);
});

test('胶水：开关开 → 逐条 produceLabels，只透四轴标签（confidence 不进入结果）', async () => {
  const lf = createLabelFacts({ env: ON, transport: async () => canned(FOUR, 0.99) });
  const out = await lf([{ id: 'a', text: '素材A' }, { id: 'b', text: '素材B' }]);
  assert.deepEqual(out.a, FOUR); assert.deepEqual(out.b, FOUR);
  for (const labels of Object.values(out)) {
    assert.deepEqual(Object.keys(labels).sort(), ['domain', 'intent', 'kind', 'urgency'], 'labels 只 4 轴键');
    assert.equal('confidence' in labels, false, '置信度不对外露出');
  }
  assert.ok(Number.isInteger(LABEL_FACTS_CACHE_MAX) && LABEL_FACTS_CACHE_MAX > 0);
});

test('胶水：同 text 哈希缓存——同一素材跨调用只打一次；同批重复文本只打一次；不同文本各自打', async () => {
  const calls = [];
  const lf = createLabelFacts({ env: ON, transport: async ({ messages }) => { calls.push(messages[1].content); return canned(FOUR); } });
  const a = { id: 'a', text: '明天交周报' };
  const b = { id: 'b', text: '明天交周报' }; // 同文本不同 id
  const c = { id: 'c', text: '周末爬山' };
  const r1 = await lf([a, b]);
  assert.deepEqual(r1, { a: FOUR, b: FOUR });
  assert.equal(calls.length, 1, '同 text 哈希同一批只打一次');
  const r2 = await lf([a, c]);
  assert.deepEqual(r2, { a: FOUR, c: FOUR });
  assert.equal(calls.length, 2, 'a 命中缓存复用；c 新打一次');
  assert.deepEqual(calls, ['明天交周报', '周末爬山']);
});

test('可观测性（2026-12-09 清单受管化）：开关开 → 每批一行 [tck.labels] 聚合日志（只记数量/耗时，不记文本）', async () => {
  const lines = [];
  const orig = console.info;
  console.info = (...args) => lines.push(args.join(' '));
  try {
    const lf = createLabelFacts({ env: ON, transport: async () => canned(FOUR), now: () => 12345 });
    await lf([{ id: 'a', text: '素材A' }, { id: 'b', text: '素材B' }]);
    await lf([]); // 空批不打日志（不刷屏）
  } finally { console.info = orig; }
  assert.equal(lines.length, 1, '每批恰好一行（空批不打）');
  assert.match(lines[0], /^\[tck\.labels\] /);
  const payload = JSON.parse(lines[0].slice('[tck.labels] '.length));
  assert.deepEqual(payload, { enabled: true, need: 2, ok: 2, failed: 0, ms: 0 });
  assert.equal(lines[0].includes('素材A'), false, '日志不记素材文本（隐私）');
  assert.equal(lines[0].includes('work'), false, '日志不记标签内容');
});

test('胶水：失败/异常 → 跳过不抛；失败不缓存，下次重试成功', async () => {
  let mode = 'fail';
  const lf = createLabelFacts({ env: ON, transport: async () => (mode === 'fail' ? { ok: false, code: 'provider_error' } : canned(FOUR)) });
  assert.deepEqual(await lf([{ id: 'x', text: '素材X' }]), {}, '失败素材不给模型标签、不影响生成');
  mode = 'ok';
  assert.deepEqual(await lf([{ id: 'x', text: '素材X' }]), { x: FOUR }, '失败不缓存，下次重试成功');
  const boom = createLabelFacts({ env: ON, transport: async () => { throw new Error('down'); } });
  assert.deepEqual(await boom([{ id: 'y', text: '素材Y' }]), {}, 'transport 异常不抛');
});

// ==================== 生成路由注入 ====================
test('生成路由：开关关（默认）→ 素材走规则标签、不调模型（旧行为锁定）', async () => {
  delete process.env.LABEL_PRODUCER_ENABLED;
  const seen = {};
  const deps = {
    tckEnabled: () => true,
    ...session,
    collectFacts: async () => ({ facts: [taskFact], sourceRuns: [{ name: 'task', ok: true, count: 1, ms: 1 }] }),
    generateCards: async (input) => { seen.input = input; return okCards('g1')(); },
    store: fakeRouteStore(seen),
    ports: {},
  };
  const res = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', {}), deps);
  const body = await res.json();
  assert.equal(res.status, 200); assert.equal(body.object, 'tckCards');
  assert.deepEqual(seen.input.facts[0].labels,
    { domain: 'unknown', kind: 'task', intent: 'act', urgency: 'unknown', by: 'rule' }, '开关关：规则标签逐字不变');
});

test('生成路由：开关开 → 素材带四轴模型标签（只补 unknown 轴；confidence 不进入生成输入）', async () => {
  process.env.LABEL_PRODUCER_ENABLED = '1';
  try {
    const seen = {};
    const transport = async () => canned({ domain: 'work', kind: 'news', intent: 'inform', urgency: 'today' }, 0.88);
    const deps = {
      tckEnabled: () => true,
      ...session,
      labelFacts: createLabelFacts({ env: ON, transport }),
      collectFacts: async () => ({ facts: [taskFact], sourceRuns: [{ name: 'task', ok: true, count: 1, ms: 1 }] }),
      generateCards: async (input) => { seen.input = input; return okCards('g2')(); },
      store: fakeRouteStore(seen),
      ports: {},
    };
    const res = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', {}), deps);
    assert.equal(res.status, 200);
    assert.deepEqual(seen.input.facts[0].labels,
      { domain: 'work', kind: 'task', intent: 'act', urgency: 'today', by: 'model' }, '规则轴 kind/intent 不被覆盖；domain/urgency 由模型补；by=model');
    assert.equal(JSON.stringify(seen.input).includes('confidence'), false, 'confidence 不进入生成输入');
  } finally {
    delete process.env.LABEL_PRODUCER_ENABLED;
  }
});

test('生成路由：默认注入 labelFacts 胶水（不带 deps 的生产路径同样有模型标签口）', async () => {
  delete process.env.LABEL_PRODUCER_ENABLED;
  let got;
  const res = await generateRoute.tckGenerate(mk('POST', '/api/tomorrow/tck/generate', {}), {
    tckEnabled: () => true,
    ...session,
    store: fakeRouteStore({}),
    generate: async (actor, d) => { got = d; return { status: 200, body: {} }; },
  });
  assert.equal(res.status, 200);
  assert.equal(typeof got.labelFacts, 'function', '路由默认注入 labelFacts');
  assert.deepEqual(await got.labelFacts([{ id: 'x', text: '素材' }]), {}, '开关关 → 胶水零模型返回 {}');
});

// ==================== 主流程缓存复用 ====================
test('主流程缓存复用：同一素材两次生成只打一次标签（同 text 哈希复用）', async () => {
  let calls = 0;
  const lf = createLabelFacts({ env: ON, transport: async () => { calls += 1; return canned(FOUR); } });
  const store = () => ({
    usage: () => ({ ok: true, used: 0, limit: 12, dayKey: '2026-12-07' }),
    save: (input) => ({ ok: true, created: true, record: { hash: input.hash, cardId: input.cardId, title: input.title, createdAt: 't' }, quota: { used: 1, limit: 12 } }),
    logRun() {}, recentFeedback: () => ({ ok: true, items: [] }), pins: () => ({ ok: true, items: [] }), recentShown: () => ({ ok: true, items: [] }),
  });
  const run = () => generateTodayTckCards('u1', {
    store: store(), ports: {}, now: Date.now(), env: ON,
    taboos: async () => [], feed: async () => ({ status: 200, body: { items: [] } }),
    collectFacts: async () => ({ facts: [taskFact], sourceRuns: [{ name: 'task', ok: true, count: 1, ms: 1 }] }),
    labelFacts: lf,
    generateCards: async () => ({ topicBasis: 'model', topics: [{ title: 't' }],
      cards: [{ ok: true, hash: H64('c'), zip: Buffer.from('c'), basis: 'model', manifest: { id: 'c', name: '卡' }, topic: { title: 't', why: 'w', kind: 'unresolved' } }] }),
  });
  assert.equal((await run()).status, 200);
  assert.equal((await run()).status, 200);
  assert.equal(calls, 1, '同 text 哈希缓存：两次生成只调一次 produceLabels');
});

// ==================== 预生成路径 ====================
test('预生成（应用层）：runTckPregenTick 把 labelFacts 原样透传给生成主流程；未注入不加键（旧行为不变）', async () => {
  const env = { TCK_CARD: '1', TCK_PREGEN: '1', TOMORROW_BUSINESS_TZ: 'Asia/Shanghai' };
  const M = Date.parse('2026-12-06T23:30:00Z'); // 上海 12-07 07:30 早窗口
  const lf = async () => ({});
  const store = { sweepExpired() {}, activeOwners: () => ({ ok: true, items: ['u1'] }), runs: () => ({ ok: true, items: [] }), logRun() {} };
  let got = null;
  const generate = async (owner, d) => { got = d; return { status: 200, body: {} }; };
  await runTckPregenTick({ env, now: M, store, generate, collectFacts: async () => ({ facts: [] }), labelFacts: lf });
  assert.equal(got.labelFacts, lf, '预生成透传 labelFacts');
  assert.equal(got.auto, true); assert.equal(got.trigger, 'pregen');
  await runTckPregenTick({ env, now: M + 86400e3, store, generate, collectFacts: async () => ({ facts: [] }) });
  assert.equal('labelFacts' in got, false, '未注入不加键，旧行为不变');
});

test('预生成入口：生产委托路径默认 labelFacts 工厂 = labelProducer 胶水（开关关零模型）', async () => {
  const lf = pregen.defaultPregenerateLabelFacts({});
  assert.equal(typeof lf, 'function');
  assert.deepEqual(await lf([{ id: 'x', text: '素材' }]), {}, '开关关 → {}');
});

// ==================== 第 6 项：截止 / 中止（cc 2026-12-06） ====================
test('截止：传输层卡死（不理 signal）→ 到点即返回部分结果，不拖住生成；过点不再发起新调用', async () => {
  let calls = 0; const startedAt = [];
  const transport = async ({ messages }) => {
    calls += 1; startedAt.push(Date.now());
    const txt = JSON.stringify(messages);
    if (txt.includes('慢')) return new Promise(() => {}); // 永不返回
    return canned(FOUR);
  };
  const lf = createLabelFacts({ env: ON, transport, concurrency: 2 });
  const facts = [{ id: 'a', text: '快A' }, { id: 's', text: '慢S' }, ...Array.from({ length: 10 }, (_, i) => ({ id: 'q' + i, text: '慢Q' + i }))];
  const t0 = Date.now();
  const deadlineAt = Date.now() + 150;
  const out = await lf(facts, { deadlineAt });
  const ms = Date.now() - t0;
  assert.ok(ms < 1000, '到点返回，实测 ' + ms + 'ms');
  assert.deepEqual(out.a, FOUR, '已拿到的照用');
  assert.equal(out.s, undefined);
  // 负载下单次调用可能因内部超时提前失败、工人接着取下一条（正常）；要锁的是"过点后不再发起"
  assert.ok(startedAt.every((t) => t <= deadlineAt + 5), '过点后不再发起新调用：' + startedAt.map((t) => t - deadlineAt).join(','));
  assert.ok(calls < facts.length, '没有把 12 条全打一遍，实际 ' + calls);
});

test('中止：signal 已中止 → 零调用；中途中止 → 立即返回', async () => {
  let calls = 0;
  const lf = createLabelFacts({ env: ON, transport: async () => { calls += 1; return new Promise(() => {}); } });
  const ac = new AbortController(); ac.abort();
  assert.deepEqual(await lf([{ id: 'a', text: 'x' }], { signal: ac.signal }), {});
  assert.equal(calls, 0);
  const ac2 = new AbortController();
  setTimeout(() => ac2.abort(), 50);
  const t0 = Date.now();
  await lf([{ id: 'b', text: 'y' }], { signal: ac2.signal });
  assert.ok(Date.now() - t0 < 1000);
});

test('生成主流程：labelFacts 卡死时，打标最多占 labelDeadlineMs，素材按规则标签继续生成', async () => {
  const { generateTodayTckCards } = await import('../tomorrow/application/tckCards.js');
  let gotOpts = null; let generated = null;
  const seen = {};
  const t0 = Date.now();
  const r = await generateTodayTckCards('u-deadline', {
    env: ON, store: fakeRouteStore(seen)(), labelDeadlineMs: 100,
    collectFacts: async () => ({ facts: [taskFact], sourceRuns: [] }),
    labelFacts: (need, opts) => { gotOpts = opts; return new Promise(() => {}); },
    generateCards: async (a) => { generated = a; return okCards('dl')(); },
  });
  assert.ok(Date.now() - t0 < 3000, '没被卡死');
  assert.ok(gotOpts && gotOpts.signal && typeof gotOpts.deadlineAt === 'number', '截止与中止信号透传给胶水');
  assert.ok(gotOpts.signal.aborted, '到点已中止');
  assert.ok(generated, '继续生成');
  assert.notEqual(r.status, 500);
});
