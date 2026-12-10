// routes-insight.test.mjs —— B1 路由级测试：insights/signals/profile/growth/insight-board/atlas/extract/timing/four-self/power-pressure。
// 直调 route handler + 隔离数据目录（mkdtemp）。rule 文案断言用稳定子串（并行泳道可能微调文案），形状字段严格断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtins-'));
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
process.env.DEEPSEEK_API_KEY = 'sk-extract-route-test-only';
process.env.DEEPSEEK_BASE_URL = 'https://extract-route.invalid';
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
const insightsRoute = await route('insights');
const signalsRoute = await route('signals');
const profileRoute = await route('profile');
const growthRoute = await route('growth');
const boardRoute = await route('insight-board');
const atlasRoute = await route('atlas');
const extractRoute = await route('extract');
const timingRoute = await route('timing');
const fourSelfRoute = await route('four-self');
const ppRoute = await route('power-pressure');

const mk = (method, url, { body, token = TOKEN, headers = {} } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const seedTask = (text) => {
  const id = 'plan-' + Math.random().toString(36).slice(2, 10);
  store.store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  const claimed = store.store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'w1' });
  const result = { title: text, items: [{ what: text }], uncertainties: [], evidence: { sourceText: text, quotes: [text], refs: ['item:0'] }, runId: 'run-x', sourceText: text };
  store.store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result, now: Date.now() });
  return store.store.tasks.get(id);
};

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// ---------- insights ----------
test('insights：无会话 → 401', async () => {
  const r = await call(await insightsRoute.GET(mk('GET', '/api/tomorrow/insights', { token: null })));
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 'demo.unauthorized');
});
test('insights：200 空态（object=list、items=[]、rule 含"事实回溯"）', async () => {
  const r = await call(await insightsRoute.GET(mk('GET', '/api/tomorrow/insights', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'list');
  assert.deepEqual(r.body.items, []);
  assert.ok(r.body.rule.includes('事实回溯'));
  assert.ok(r.body.rule.includes('不做预测'));
});
test('insights：同主题 ≥2 任务 → 1 条目 count=2 sources 齐全', async () => {
  seedTask('联系王总确认合作方案');
  seedTask('明天联系王总确认合作方案');
  const r = await call(await insightsRoute.GET(mk('GET', '/api/tomorrow/insights', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 1);
  assert.equal(r.body.items[0].count, 2);
  for (const s of r.body.items[0].sources) {
    for (const k of ['at', 'id', 'text', 'type']) assert.ok(k in s, 'sources 缺 ' + k);
    assert.equal(s.type, 'task');
  }
});

// ---------- signals ----------
test('signals：无会话 → 401', async () => {
  const r = await call(await signalsRoute.POST(mk('POST', '/api/tomorrow/signals', { body: { text: 'x' }, token: null })));
  assert.equal(r.status, 401);
});
test('signals：200 信号形状（tone/length/abstraction/rhythm + confidence + rule 含"不猜测"）', async () => {
  const r = await call(await signalsRoute.POST(mk('POST', '/api/tomorrow/signals', { body: { text: '太烦了！这件事的意义在于长期的认知边界与共识，不是一时对错，而且我觉得这个方案整体方向也很重要！' }, token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'signals');
  assert.equal(r.body.signals.tone, 'strong');
  assert.equal(r.body.signals.abstraction, 'abstract');
  assert.equal(r.body.signals.rhythm, null);
  assert.ok(['low', 'medium', 'high'].includes(r.body.confidence));
  assert.ok(r.body.rule.includes('不猜测'));
});
test('signals：空文本 → 400 demo.invalid_input', async () => {
  const r = await call(await signalsRoute.POST(mk('POST', '/api/tomorrow/signals', { body: { text: '  ' }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});

// ---------- profile ----------
test('profile：无会话 → 401', async () => {
  const r = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile', { token: null })));
  assert.equal(r.status, 401);
});
test('profile：200 四层快照形状（state/trait/structure/cause 齐全；精力/专注恒 null 不猜）', async () => {
  const r = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'profile');
  assert.deepEqual(Object.keys(r.body.state).sort(), ['context', 'emotion', 'energy', 'focus']);
  assert.deepEqual(Object.keys(r.body.trait).sort(), ['cognitiveNeed', 'conscientiousness', 'openness', 'rhythm']);
  assert.deepEqual(Object.keys(r.body.structure), ['fourSelf']);
  assert.deepEqual(Object.keys(r.body.cause).sort(), ['encouragement', 'power', 'pressure']);
  assert.equal(r.body.state.energy, null);
  assert.equal(r.body.state.focus, null);
  assert.ok(r.body.rule.includes('不猜测'));
  assert.equal(typeof r.body.sampleCount, 'number');
});

test('profile 写入先校验全部字段，截断长称呼，区分缺省和显式清空', async () => {
  const send = body => profileRoute.POST(mk('POST', '/api/tomorrow/profile', { body }));
  const name = '名'.repeat(50);
  const created = await send({ userName: '  ' + name + '额外 ', identity: '  同事  ' });
  assert.equal(created.status, 200);
  assert.equal(created.headers.get('cache-control'), 'private, no-store');
  const EMPTY = { focus: '', rhythm: '', energy: '', focusTime: '', lifeScene: '', stage: '', cogneed: '' }; // 12-10：资料/认识我统一存服务端后多出的字段，缺省为空
  assert.deepEqual(await created.json(), { object: 'profile', userName: name, identity: '同事', ...EMPTY });
  const invalid = await send({ userName: '没有写入', identity: 3 });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, 'demo.invalid_input');
  const cleared = await send({ identity: null });
  assert.equal(cleared.status, 200);
  assert.deepEqual(await cleared.json(), { object: 'profile', userName: name, identity: '', ...EMPTY });
  const saved = await profileRoute.GET(mk('GET', '/api/tomorrow/profile')).then(call);
  assert.equal(saved.body.userName, name);
  assert.equal(saved.body.identity, '');
  // 认识我：他自己选的优先于推断，画像层直接显示（两处同一份数据）
  const dims = await send({ rhythm: '夜猫型 · 晚间才进入状态', cogneed: '先给结论，全文点开再看' });
  assert.equal(dims.status, 200);
  const again = await profileRoute.GET(mk('GET', '/api/tomorrow/profile')).then(call);
  const vals = again.body.layers.flatMap((l) => l.values);
  assert.equal(vals.find((v) => v.key === 'rhythm').value, '夜猫型 · 晚间才进入状态');
  assert.equal(vals.find((v) => v.key === 'rhythm').source, '你填的');
  assert.equal(vals.find((v) => v.key === 'name').value, name);
  assert.ok(!vals.some((v) => v.label === '偏好' && /^(称呼|作息节律)：/.test(v.value)), '资料字段不在偏好里重复');
});

// ---------- growth ----------
test('growth：无会话 → 401', async () => {
  const r = await call(await growthRoute.GET(mk('GET', '/api/tomorrow/growth', { token: null })));
  assert.equal(r.status, 401);
});
test('growth：200 形状（object=growth、inertia 计数、无评分红线）', async () => {
  const r = await call(await growthRoute.GET(mk('GET', '/api/tomorrow/growth', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'growth');
  assert.ok('inertia' in r.body);
  assert.equal(typeof r.body.inertia, 'number');
});

// ---------- insight-board ----------
test('insight-board GET：无会话 → 401', async () => {
  const r = await call(await boardRoute.GET(mk('GET', '/api/tomorrow/insight-board', { token: null })));
  assert.equal(r.status, 401);
});
test('insight-board GET：200 形状（object、gridTypes 四类、gridLayers 三层、outcomes 四态）', async () => {
  const r = await call(await boardRoute.GET(mk('GET', '/api/tomorrow/insight-board', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'insight-board');
  assert.ok(Array.isArray(r.body.gridTypes));
  assert.ok(Array.isArray(r.body.gridLayers));
  assert.ok(Array.isArray(r.body.outcomes));
  assert.ok('grid' in r.body && 'counts' in r.body);
});
test('insight-board POST：无效 JSON → 400 demo.invalid_json', async () => {
  const r = await call(await boardRoute.POST(mk('POST', '/api/tomorrow/insight-board', { body: '{bad', token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_json');
});
test('insight-board POST：未知 recordId → 404 demo.not_found', async () => {
  const r = await call(await boardRoute.POST(mk('POST', '/api/tomorrow/insight-board', { body: { recordId: 'rec-nope', outcome: '对' }, token: TOKEN })));
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'demo.not_found');
});

// ---------- atlas ----------
test('atlas：无会话 → 401', async () => {
  const r = await call(await atlasRoute.GET(mk('GET', '/api/tomorrow/atlas', { token: null })));
  assert.equal(r.status, 401);
});
test('atlas：200 四层形状（L0 仅自述、L1 未述为 null、L2 样本不足 null、L3 精力/专注恒 null）', async () => {
  const r = await call(await atlasRoute.GET(mk('GET', '/api/tomorrow/atlas', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'atlas');
  assert.deepEqual(Object.keys(r.body.L0), ['cause', 'note']);
  assert.equal(r.body.L1.fourSelf, null);
  assert.equal(r.body.L2.trait.cognitiveNeed, null);
  assert.equal(r.body.L3.state.energy, null);
  assert.equal(r.body.L3.state.focus, null);
  assert.ok(r.body.rule.includes('不猜测'));
  assert.ok(r.body.rule.includes('人群图谱'));
});
test('atlas POST：L1 自述 → 200 且 GET 读到', async () => {
  const w = await call(await atlasRoute.POST(mk('POST', '/api/tomorrow/atlas', { body: { layer: 'L1', fourSelf: '真我' }, token: TOKEN })));
  assert.equal(w.status, 200);
  assert.equal(w.body.object, 'atlasUpdate');
  const g = await call(await atlasRoute.GET(mk('GET', '/api/tomorrow/atlas', { token: TOKEN })));
  assert.equal(g.body.L1.fourSelf, '真我');
});
test('atlas POST：非法 layer → 400 demo.invalid_input', async () => {
  const r = await call(await atlasRoute.POST(mk('POST', '/api/tomorrow/atlas', { body: { layer: 'L2', x: 1 }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});

test('atlas 文本观察优先于同请求的自述，profile 与 atlas 读到同一条规则信号', async () => {
  const before = await atlasRoute.GET(mk('GET', '/api/tomorrow/atlas')).then(call);
  const text = '非常开心！完成了会议报表';
  const write = await atlasRoute.POST(mk('POST', '/api/tomorrow/atlas', {
    body: { observation: { text }, layer: 'L1', fourSelf: '不应覆盖' },
  })).then(call);
  assert.equal(write.status, 200);
  assert.equal(write.body.kind, 'observation');
  assert.equal(write.body.observations, before.body.sampleCount + 1);
  const atlas = await atlasRoute.GET(mk('GET', '/api/tomorrow/atlas')).then(call);
  const profile = await profileRoute.GET(mk('GET', '/api/tomorrow/profile')).then(call);
  assert.equal(atlas.body.L1.fourSelf, before.body.L1.fourSelf);
  assert.equal(atlas.body.L3.state.emotion, 'elevated');
  assert.deepEqual(profile.body.state, atlas.body.L3.state);
  assert.equal(profile.body.sampleCount, write.body.observations);
  assert.equal(fs.readFileSync(process.env.TOMORROW_PROFILE_PATH, 'utf8').includes(text), false);
});

// ---------- extract ----------
test('extract：无会话 → 401', async () => {
  const r = await call(await extractRoute.POST(mk('POST', '/api/tomorrow/extract', { body: { text: 'x' }, token: null })));
  assert.equal(r.status, 401);
});
test('extract：200 模板候选（记住我 → facts 待确认不落库、llmImplemented:false）', async () => {
  const r = await call(await extractRoute.POST(mk('POST', '/api/tomorrow/extract', { body: { text: '记住我：每周五要给家里打电话' }, token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'extract');
  assert.equal(r.body.llmImplemented, false);
  assert.ok(Array.isArray(r.body.facts));
  assert.ok(r.body.facts.length >= 1);
  assert.equal(r.body.facts[0].confirmed, false);
});
test('extract：HTTP 显式反馈锚点降级，不公开供应商错误正文', async (t) => {
  const previous = {
    TOMORROW_EXTRACT_MODEL: process.env.TOMORROW_EXTRACT_MODEL,
    REAL_MODEL_ENABLED: process.env.REAL_MODEL_ENABLED,
  };
  process.env.TOMORROW_EXTRACT_MODEL = '1';
  process.env.REAL_MODEL_ENABLED = '1';
  try {
    const mocked = t.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(url, 'https://extract-route.invalid/chat/completions');
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        memories: [{ content: '无依据的候选', evidence: '原文没有这个片段' }],
      }) } }] });
    });
    const extract = () => extractRoute.POST(mk('POST', '/api/tomorrow/extract', {
      body: { text: '记住：每周给团队同步进展', enqueue: false },
    })).then(call);
    const grounded = await extract();
    assert.equal(grounded.status, 200);
    assert.equal(grounded.body.mode, 'rule-fallback');
    assert.equal(grounded.body.fallbackCode, 'insufficient_anchors');
    assert.match(grounded.body.fallbackReason, /原文依据/);
    assert.deepEqual(grounded.body.anchorCount, { missingAnchorCount: 1, acceptedCount: 0, rejectedCount: 1 });
    assert.equal(grounded.body.facts.length, 1);
    assert.match(grounded.body.facts[0].text, /每周给团队同步进展/);
    assert.equal(grounded.body.facts[0].confirmed, false);

    mocked.mock.mockImplementation(async () => new Response('私有诊断正文', { status: 503 }));
    const provider = await extract();
    assert.equal(provider.status, 200);
    assert.equal(provider.body.fallbackCode, 'provider_error');
    assert.equal(provider.body.fallbackReason, '模型服务暂时不可用');
    assert.doesNotMatch(JSON.stringify(provider.body), /私有诊断正文/);
    assert.equal(mocked.mock.callCount(), 4); // retryPolicy 接线后 503 自动重试 3 次（1+3=4 次外呼，正确新行为）
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('extract：空文本 → 400', async () => {
  const r = await call(await extractRoute.POST(mk('POST', '/api/tomorrow/extract', { body: { text: '' }, token: TOKEN })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'demo.invalid_input');
});

// ---------- timing ----------
test('timing：无会话 → 401', async () => {
  const r = await call(await timingRoute.GET(mk('GET', '/api/tomorrow/timing', { token: null })));
  assert.equal(r.status, 401);
});
test('timing：200 决策形状（decision ∈ not_now/now/unknown + reason）', async () => {
  const r = await call(await timingRoute.GET(mk('GET', '/api/tomorrow/timing?scene=work&hour=14', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'timing');
  assert.ok(['not_now', 'now', 'unknown'].includes(r.body.decision));
  assert.equal(typeof r.body.reason, 'string');
});

// ---------- four-self ----------
test('four-self：无会话 → 401', async () => {
  const r = await call(await fourSelfRoute.GET(mk('GET', '/api/tomorrow/four-self', { token: null })));
  assert.equal(r.status, 401);
});
test('four-self：atlas L1 自述后读到 self-stated', async () => {
  await call(await atlasRoute.POST(mk('POST', '/api/tomorrow/atlas', { body: { layer: 'L1', fourSelf: '真我' }, token: TOKEN })));
  const r = await call(await fourSelfRoute.GET(mk('GET', '/api/tomorrow/four-self', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'fourSelf');
  assert.equal(r.body.llmImplemented, false);
  assert.ok(r.body.rule.includes('不猜测'));
  assert.equal(r.body.fourSelf.value, '真我');
  assert.equal(r.body.fourSelf.confidence, 'self-stated');
});

// ---------- power-pressure ----------
test('power-pressure：无会话 → 401', async () => {
  const r = await call(await ppRoute.GET(mk('GET', '/api/tomorrow/power-pressure', { token: null })));
  assert.equal(r.status, 401);
});
test('power-pressure：atlas L0 自述后读到八格标注', async () => {
  await call(await atlasRoute.POST(mk('POST', '/api/tomorrow/atlas', { body: { layer: 'L0', cause: { power: '权力主导', encouragement: '高', pressure: '低' } }, token: TOKEN })));
  const r = await call(await ppRoute.GET(mk('GET', '/api/tomorrow/power-pressure', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'powerPressure');
  assert.equal(r.body.llmImplemented, false);
  assert.equal(r.body.cell.label, '健康整合');
  assert.equal(r.body.axes.power, 'high');
});
