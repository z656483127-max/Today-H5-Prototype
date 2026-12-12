// routes-b1c-shape.test.mjs —— B1C 契约映射形状断言：atlas/patterns/risk-watch/layout/insight-board/relations 的 Muse 形状字段。
// 只验证路由返回形状（muse 字段 + 旧字段兼容）；不验证纯函数逻辑（纯函数测试各自负责）。
// 直调 route handler + registerHooks + 隔离数据目录。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtb1c-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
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
const store = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const TOKEN = auth.issueSession('demo-operator');
const route = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const atlasRoute = await route('atlas');
const patternsRoute = await route('patterns');
const riskRoute = await route('risk-watch');
const layoutRoute = await route('layout');
const boardRoute = await route('insight-board');
const relationsRoute = await route('relations');
const feedback = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'feedback.js')).href);

const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });

function seedTask(text, createdAt) {
  const id = 'plan-' + Math.random().toString(36).slice(2, 10);
  store.store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'], createdAt });
  const claimed = store.store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'w1' });
  store.store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result: { title: text, items: [{ what: text }], uncertainties: [], evidence: { sourceText: text, quotes: [text], refs: ['item:0'] }, runId: 'run-x', sourceText: text }, now: Date.now() });
  return store.store.tasks.get(id);
}

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// ---------- atlas ----------
test('atlas：Muse 形状 {updated,layers[4]} 且旧字段兼容（空态 state 全 "null"）', async () => {
  const r = await call(await atlasRoute.GET(mk('GET', '/api/tomorrow/atlas', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.match(r.body.updated, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(r.body.layers.length, 4);
  for (const l of r.body.layers) {
    assert.deepEqual(Object.keys(l).sort(), ['desc', 'name', 'obs', 'state', 'title']);
    assert.equal(l.state, 'null');
  }
  assert.equal(r.body.layers[0].name, '成因');
  assert.equal(r.body.layers[3].name, '状态');
  // 旧字段兼容
  assert.equal(r.body.object, 'atlas');
  assert.ok(r.body.L0 && r.body.L1 && r.body.L2 && r.body.L3);
  assert.ok(typeof r.body.rule === 'string' && r.body.rule.length > 0);
});
test('atlas：L1 自述后 layers[1] state=ready 且 desc 为自述值', async () => {
  await call(await atlasRoute.POST(mk('POST', '/api/tomorrow/atlas', { body: { layer: 'L1', fourSelf: '真我' }, token: TOKEN })));
  const r = await call(await atlasRoute.GET(mk('GET', '/api/tomorrow/atlas', { token: TOKEN })));
  assert.equal(r.body.layers[1].state, 'ready');
  assert.equal(r.body.layers[1].desc, '真我');
  assert.equal(r.body.layers[0].state, 'null');
});

// ---------- patterns ----------
test('patterns：空态 muse=[] 且旧字段兼容', async () => {
  const r = await call(await patternsRoute.GET(mk('GET', '/api/tomorrow/patterns', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.muse, []);
  assert.ok(Array.isArray(r.body.patterns));
  assert.equal(r.body.object, 'patterns');
});
test('patterns：≥3 同主题同槽位共现 → muse [{t,n,conf:"低置信"}]', async () => {
  const at = '2026-11-28T02:00:00.000Z';
  seedTask('准备项目周报', at);
  seedTask('准备项目周报', at);
  seedTask('准备项目周报', at);
  const r = await call(await patternsRoute.GET(mk('GET', '/api/tomorrow/patterns', { token: TOKEN })));
  assert.equal(r.body.muse.length, 1);
  const m = r.body.muse[0];
  assert.ok(m.t.includes('项目周报'));
  assert.equal(m.n, 3);
  assert.equal(m.conf, '低置信');
  assert.equal('nullDesc' in m, false, '非样本不足不带 nullDesc');
  assert.ok(r.body.patterns.length === 1);
});

// ---------- risk-watch ----------
test('risk-watch：deferred 临期任务 → muse [{t,basis[]}] + 旧字段兼容 + advisory 恒 null', async () => {
  const t = seedTask('明天上午十点开会', '2026-11-28T02:00:00.000Z');
  const fb = feedback.defaultFeedbackStore();
  const setRes = fb.setTaskState({ taskId: t.id, actor: 'demo-operator', state: 'deferred', until: new Date(Date.now() + 3600 * 1000).toISOString() });
  assert.equal(setRes.ok, true);
  const r = await call(await riskRoute.GET(mk('GET', '/api/tomorrow/risk-watch', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.muse));
  const miss = r.body.muse.find((x) => x.t.includes('延后窗口'));
  assert.ok(miss, '存在 miss_due 映射条目');
  assert.ok(miss.basis.length >= 1);
  for (const b of miss.basis) assert.equal(typeof b, 'string');
  const warn = r.body.warnings.find((w) => w.risk === 'miss_due');
  assert.equal(warn.advisory, null, 'advisory 恒 null');
  assert.equal(r.body.object, 'riskWatch');
});

// ---------- layout ----------
test('layout：Muse 缺省 {form:"card",len:"m"} + 旧 layoutOf 字段兼容', async () => {
  const r = await call(await layoutRoute.GET(mk('GET', '/api/tomorrow/layout', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.form, 'card');
  assert.equal(r.body.len, 'm');
  assert.equal(r.body.object, 'layout');
  assert.ok(Array.isArray(r.body.blocks));
});

// ---------- insight-board ----------
test('insight-board：空态 muse=[] + 旧字段兼容', async () => {
  const r = await call(await boardRoute.GET(mk('GET', '/api/tomorrow/insight-board', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.muse, []);
  assert.ok(Array.isArray(r.body.grid));
});
test('insight-board：一条记录 → muse 映射（cat/layer/title/text/basis/step/state/stepType/stepTo）', async () => {
  store.store.tasks.list({ limit: 0 }); // 触发 sqlite 初始化（024/025 迁移）
  const db = globalThis.__todaySqlite;
  db.prepare('INSERT INTO insight_board(id, actor, type, layer, content, source_quote, outcome, outcome_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('rec-b1c-1', 'demo-operator', '盲区', '思考层', '你常在开会前临时抱佛脚', '上次会议你提到没准备', null, null, new Date().toISOString(), new Date().toISOString());
  const r = await call(await boardRoute.GET(mk('GET', '/api/tomorrow/insight-board', { token: TOKEN })));
  assert.equal(r.body.muse.length, 1);
  const m = r.body.muse[0];
  assert.equal(m.cat, '懂你');
  assert.equal(m.layer, 1);
  assert.ok(m.title.length > 0);
  assert.equal(m.text, '你常在开会前临时抱佛脚');
  assert.equal(m.basis, '上次会议你提到没准备');
  assert.equal(m.step, '');
  assert.equal(m.state, 'new');
  assert.equal(m.stepType, 'task');
  assert.equal(m.stepTo, '');
});

// 永久归档契约（Codex 风险二）："不是" 的记录不得再出现在默认 GET 的 grid/muse/counts/ignored；
// 非归档三态（对/先放着/没反应）仍返回；响应结构不变（只过滤数据，不改形状）。
test('insight-board：永久归档（不是）后 grid/muse 均不含；非归档态仍返回；响应 schema 不变', async () => {
  store.store.tasks.list({ limit: 0 }); // 触发 sqlite 初始化（024/025 迁移）
  const db = globalThis.__todaySqlite;
  const at = new Date().toISOString();
  const seed = db.prepare('INSERT INTO insight_board(id, actor, type, layer, content, source_quote, outcome, outcome_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
  seed.run('rec-arch-1', 'demo-operator', '盲区', '思考层', '已归档的发现', '原话A', '不是', at, at, at);
  seed.run('rec-park-1', 'demo-operator', '惯性', '行为层', '先放着的发现', '原话B', '先放着', at, at, at);
  seed.run('rec-none-1', 'demo-operator', '拉扯', '规划层', '没反应的发现', '原话C', '没反应', at, at, at);
  seed.run('rec-bad-arch', 'demo-operator', '评分', '进度层', '非 12 格里的归档记录', '原话D', '不是', at, at, at);
  const r = await call(await boardRoute.GET(mk('GET', '/api/tomorrow/insight-board', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['counts', 'grid', 'gridLayers', 'gridTypes', 'ignored', 'mode', 'muse', 'object', 'outcomes', 'stageZones'], '响应顶层结构不变');
  assert.equal(r.body.grid.length, 12);
  for (const cell of r.body.grid) assert.deepEqual(Object.keys(cell).sort(), ['empty', 'key', 'layer', 'note', 'records', 'type'], '12 格形状不变：' + cell.key);
  const gridIds = r.body.grid.flatMap((cell) => cell.records.map((x) => x.id));
  assert.ok(!gridIds.includes('rec-arch-1'), '永久归档记录不得出现在 grid');
  assert.ok(!gridIds.includes('rec-bad-arch'), '永久归档记录不得出现在 grid（含非 12 格记录）');
  assert.ok(gridIds.includes('rec-park-1'), '先放着仍返回（未归档）');
  assert.ok(gridIds.includes('rec-none-1'), '没反应仍返回（未归档）');
  const museIds = r.body.muse.map((x) => x.id);
  assert.ok(!museIds.includes('rec-arch-1'), '永久归档记录不得出现在 muse');
  assert.ok(!museIds.includes('rec-bad-arch'), '永久归档记录不得出现在 muse');
  assert.ok(!r.body.ignored.some((x) => x.id === 'rec-arch-1' || x.id === 'rec-bad-arch'), '永久归档记录不得出现在 ignored');
  assert.equal(r.body.counts.filled, gridIds.length, 'counts.filled 只数本读口返回的记录');
  assert.equal(r.body.muse.find((x) => x.id === 'rec-none-1').state, 'rejected', '没反应的 muse state 映射保持既有口径（经典版把没反应显示为 rejected）');
  assert.equal(r.body.muse.find((x) => x.id === 'rec-park-1').state, 'new');
});

test('insight-board：POST 回应"不是"后，同账号 GET 不再返回该条', async () => {
  store.store.tasks.list({ limit: 0 });
  const db = globalThis.__todaySqlite;
  const at = new Date().toISOString();
  db.prepare('INSERT INTO insight_board(id, actor, type, layer, content, source_quote, outcome, outcome_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('rec-post-arch', 'demo-operator', '苗头', '思考层', '待归档的发现', '原话E', null, null, at, at);
  const post = await call(await boardRoute.POST(mk('POST', '/api/tomorrow/insight-board', { body: { recordId: 'rec-post-arch', outcome: '不是' }, token: TOKEN })));
  assert.equal(post.status, 200);
  assert.deepEqual(Object.keys(post.body).sort(), ['growthEvent', 'object', 'record'], 'POST 响应结构不变');
  assert.equal(post.body.object, 'insight-outcome');
  assert.equal(post.body.record.outcome, '不是');
  assert.equal(post.body.growthEvent.kind, 'corrected');
  const r = await call(await boardRoute.GET(mk('GET', '/api/tomorrow/insight-board', { token: TOKEN })));
  assert.equal(r.status, 200);
  const gridIds = r.body.grid.flatMap((cell) => cell.records.map((x) => x.id));
  assert.ok(!gridIds.includes('rec-post-arch'), 'POST 归档后 GET 的 grid 不得再返回该条');
  assert.ok(!r.body.muse.some((x) => x.id === 'rec-post-arch'), 'POST 归档后 GET 的 muse 不得再返回该条');
});

// ---------- relations ----------
test('relations：一条边 → muse 映射（KG-04 v2：旧七字段 + 叫法/别名/层级/来源/起始）', async () => {
  const w = await call(await relationsRoute.POST(mk('POST', '/api/tomorrow/relations', { body: { from: '我', to: '王总', kind: 'fact', depth: 'core', strength: 2 }, token: TOKEN })));
  assert.equal(w.status, 200);
  const r = await call(await relationsRoute.GET(mk('GET', '/api/tomorrow/relations', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(r.body.muse.length, 1);
  const m = r.body.muse[0];
  assert.deepEqual(Object.keys(m).sort(), ['aliases', 'depth', 'former', 'id', 'last', 'name', 'pref', 'relationLabel', 'role', 'source', 'status', 'statusText', 'taboo', 'tier', 'validFrom', 'validTo']);
  assert.equal(m.name, '王总');
  assert.equal(m.role, 'fact');
  assert.equal(m.tier, 'core');
  assert.equal(typeof m.last, 'string');
  assert.equal(m.pref, '');
  assert.equal(m.taboo, '');
  assert.equal(m.relationLabel, '', '没叫法时是空串，不编');
  assert.deepEqual(m.aliases, []);
  assert.equal(m.depth, 'core');
  assert.equal(m.source, 'manual', '关系页 POST 建的边来源=manual');
  assert.equal(typeof m.validFrom, 'string');
  // L2 时效契约：新建边 = active、无 validTo、无时效标签
  assert.equal(m.status, 'active');
  assert.equal(m.statusText, '');
  assert.equal(m.validTo, '');
  assert.equal(m.former, false);
  assert.equal(r.body.object, 'list');
  assert.equal(r.body.total, 1);
  assert.ok(Array.isArray(r.body.persons), 'KG-03：GET 增合并视图 persons');
});
test('relations：peripheral 边 tier 映射 often', async () => {
  await call(await relationsRoute.POST(mk('POST', '/api/tomorrow/relations', { body: { from: '我', to: '李四', kind: 'dynamic', depth: 'peripheral' }, token: TOKEN })));
  const r = await call(await relationsRoute.GET(mk('GET', '/api/tomorrow/relations', { token: TOKEN })));
  const m = r.body.muse.find((x) => x.name === '李四');
  assert.equal(m.tier, 'often');
});
