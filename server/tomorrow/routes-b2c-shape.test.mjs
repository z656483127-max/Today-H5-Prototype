// routes-b2c-shape.test.mjs —— B2C 契约映射形状断言（FIX-B2C 修正后语义）：
// capacity night 折叠 level=「低（安静时段）」/ timing not_now=「不合适」/ profile 四层内容对齐材料 / taboos 去重+任务名。
// 直调 route handler + registerHooks + 隔离数据目录；只验证形状，纯函数逻辑各自测试负责。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtb2c-'));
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
const feedback = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'feedback.js')).href);
const TOKEN = auth.issueSession('demo-operator');
const route = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const capRoute = await route('capacity');
const timingRoute = await route('timing');
const taboosRoute = await route('taboos');
const profileRoute = await route('profile');
const planRoute = await route('plan');
const sceneRoute = await route('scene');
const atlasRoute = await route('atlas');
const relationsRoute = await route('relations');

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

// ---------- capacity（FIX-B2C：night 折叠） ----------
test('capacity：night=false → level ∈ 够/紧/满 且与 capacity 枚举一致；night=true → level=「低（安静时段）」', async () => {
  const r = await call(await capRoute.GET(mk('GET', '/api/tomorrow/capacity', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.night, 'boolean');
  if (r.body.night) {
    assert.equal(r.body.level, '低（安静时段）');
  } else {
    const map = { enough: '够', tight: '紧', full: '满' };
    assert.equal(r.body.level, map[r.body.capacity]);
  }
  assert.ok(['enough', 'tight', 'full'].includes(r.body.capacity));
  assert.equal(typeof r.body.label, 'string');
  assert.equal(typeof r.body.basis, 'object');
});

// ---------- timing（FIX-B2C：not_now=不合适） ----------
test('timing：suitable/label 与 decision 一致（now→true/合适，not_now→false/不合适，unknown→null/待定；「可延后」不出现）', async () => {
  const cases = [['?scene=work&hour=14'], ['?scene=work&hour=23'], ['']];
  for (const q of cases) {
    const r = await call(await timingRoute.GET(mk('GET', '/api/tomorrow/timing' + q, { token: TOKEN })));
    assert.equal(r.status, 200);
    const expect = {
      now: { suitable: true, label: '合适' },
      not_now: { suitable: false, label: '不合适' },
      unknown: { suitable: null, label: '待定' },
    }[r.body.decision];
    assert.ok(expect, 'decision 必须在三档内：' + r.body.decision);
    assert.equal(r.body.suitable, expect.suitable, 'query=' + q);
    assert.equal(r.body.label, expect.label, 'query=' + q);
    assert.notEqual(r.body.label, '可延后', '「可延后」不出现（deferTo 未实现）');
  }
});

// ---------- taboos（FIX-B2C：去重 + task 名） ----------
test('taboos GET：空数组=合法（200，不是错误）', async () => {
  const r = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, []);
});
test('taboos POST：{text,source} → 四字段条目 + GET 读到', async () => {
  const w = await call(await taboosRoute.POST(mk('POST', '/api/tomorrow/taboos', { body: { text: '联系王总', source: '你刚刚在对话里说别再提' }, token: TOKEN })));
  assert.equal(w.status, 200);
  assert.ok(w.body.item.id);
  const g = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  assert.equal(g.body.length, 1);
  assert.deepEqual(Object.keys(g.body[0]).sort(), ['at', 'id', 'source', 'text']);
});
test('taboos DELETE：撤回后 GET 回到空数组（一切可撤回）', async () => {
  const g1 = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  const id = g1.body[0].id;
  const d = await call(await taboosRoute.DELETE(mk('DELETE', '/api/tomorrow/taboos?id=' + encodeURIComponent(id), { token: TOKEN })));
  assert.equal(d.status, 200);
  const g2 = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  assert.deepEqual(g2.body, []);
});
test('taboos：muted 任务并入 + muted- 恢复走 taskStates', async () => {
  const t = seedTask('整理季度报表', '2026-11-28T02:00:00.000Z');
  assert.equal(feedback.defaultFeedbackStore().setTaskState({ taskId: t.id, actor: 'demo-operator', state: 'muted' }).ok, true);
  const g = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  const muted = g.body.find((x) => x.id === 'muted-' + t.id);
  assert.ok(muted);
  assert.equal(muted.text, '整理季度报表');
  const d = await call(await taboosRoute.DELETE(mk('DELETE', '/api/tomorrow/taboos?id=' + encodeURIComponent('muted-' + t.id), { token: TOKEN })));
  assert.equal(d.body.path, 'taskStates.pending');
});
test('taboos：同一任务 muted + task 规则 → 去重为一条，source 合并', async () => {
  const t = seedTask('准备项目周报', '2026-11-28T02:00:00.000Z');
  assert.equal(feedback.defaultFeedbackStore().setTaskState({ taskId: t.id, actor: 'demo-operator', state: 'muted' }).ok, true);
  // task-scope 屏蔽规则（走 suppression POST 更贴路由，直接 store 调用省一步）
  const supp = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'suppression.js')).href);
  const cr = supp.createSuppressionStore().create({ actor: 'demo-operator', scope: 'task', taskId: t.id, reason: '本周不催' });
  assert.equal(cr.ok, true);
  const g = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  const mine = g.body.filter((x) => x.text === '准备项目周报');
  assert.equal(mine.length, 1, '同一任务只出一条');
  assert.ok(mine[0].source.includes('你在任务上点了不再提醒'));
  assert.ok(mine[0].source.includes('屏蔽链 · 单任务'));
});
test('taboos：task-scope 规则的 text 用任务名（查不到才 taskId）', async () => {
  const t = seedTask('联系李总确认合同', '2026-11-28T02:00:00.000Z');
  const supp = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'suppression.js')).href);
  assert.equal(supp.createSuppressionStore().create({ actor: 'demo-operator', scope: 'task', taskId: t.id, reason: '别催' }).ok, true);
  const g = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  const item = g.body.find((x) => x.text === '联系李总确认合同');
  assert.ok(item);
  assert.equal(item.text, '联系李总确认合同');
});

// ---------- profile（FIX-B2C：内容对齐材料） ----------
test('profile：四层键与 values 键对齐材料（身份=称呼/身份/先盯什么；节律=节律/精力/专注；处境=场合/阶段/关系；偏好=认知需求/偏好/禁忌）', async () => {
  const r = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile', { token: TOKEN })));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.layers.map((l) => l.key), ['identity', 'rhythm', 'context', 'preference']);
  const keysOf = (k) => r.body.layers.find((l) => l.key === k).values.map((v) => v.key);
  assert.deepEqual(keysOf('identity'), ['name', 'identity', 'focus']);
  assert.deepEqual(keysOf('rhythm'), ['rhythm', 'energy', 'focus']);
  assert.deepEqual(keysOf('context'), ['scene', 'stage', 'relations']);
  assert.deepEqual(keysOf('preference'), ['cognitiveNeed', 'prefs', 'tabooCount']);
  for (const layer of r.body.layers) {
    for (const v of layer.values) {
      assert.deepEqual(Object.keys(v).sort(), ['inferred', 'key', 'label', 'source', 'value']);
      assert.ok(!('score' in v) && !('level' in v) && !('confidence' in v), '无分数/等级/置信度');
      assert.ok(['你填的', '你改的', '推断', ''].includes(v.source));
    }
  }
  assert.equal(r.body.object, 'profile');
});
test('profile：空态值——身份/节律未设置；处境 relations=三层人数格式；偏好禁忌=「禁忌 N 条」格式', async () => {
  const r = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile', { token: TOKEN })));
  const layer = (k) => r.body.layers.find((l) => l.key === k);
  const val = (k, key) => layer(k).values.find((v) => v.key === key);
  assert.equal(val('identity', 'name').value, '未设置');
  assert.equal(val('identity', 'identity').value, '未设置');
  assert.equal(val('identity', 'focus').value, '未设置');
  assert.equal(val('rhythm', 'rhythm').value, '未设置');
  assert.equal(val('rhythm', 'energy').value, '未设置');
  assert.equal(val('context', 'scene').value, '未设置');
  assert.match(val('context', 'relations').value, /^核心 \d+ 人 · 经常 \d+ 人 · 偶尔 \d+ 人$/);
  assert.equal(val('preference', 'cognitiveNeed').value, '未设置');
  assert.match(val('preference', 'tabooCount').value, /^禁忌 \d+ 条$/);
});
test('profile：scene 用户设过 → 你填的；关系三层人数随关系库更新', async () => {
  await call(await sceneRoute.POST(mk('POST', '/api/tomorrow/scene', { body: { scene: 'work' }, token: TOKEN })));
  await call(await relationsRoute.POST(mk('POST', '/api/tomorrow/relations', { body: { from: '我', to: '王总', kind: 'fact', depth: 'core' }, token: TOKEN })));
  await call(await relationsRoute.POST(mk('POST', '/api/tomorrow/relations', { body: { from: '我', to: '李四', kind: 'dynamic', depth: 'peripheral' }, token: TOKEN })));
  const r = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile', { token: TOKEN })));
  const scene = r.body.layers.find((l) => l.key === 'context').values.find((v) => v.key === 'scene');
  assert.equal(scene.value, 'work');
  assert.equal(scene.source, '你填的');
  assert.equal(scene.inferred, false);
  const rel = r.body.layers.find((l) => l.key === 'context').values.find((v) => v.key === 'relations');
  assert.equal(rel.value, '核心 1 人 · 经常 1 人 · 偶尔 0 人');
});
test('profile：偏好修改过 → source=你改的；禁忌条数随 muted 增加', async () => {
  const p1 = await call(await (await route('preferences')).POST(mk('POST', '/api/tomorrow/preferences', { body: { text: '简报不超过 3 句' }, token: TOKEN })));
  const prefId = p1.body.preference.id;
  await call(await (await route('preferences/[id]')).DELETE(mk('DELETE', '/api/tomorrow/preferences/' + prefId, { token: TOKEN }), { params: Promise.resolve({ id: prefId }) }));
  const before = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile', { token: TOKEN })));
  const countBefore = Number(String(before.body.layers.find((l) => l.key === 'preference').values.find((v) => v.key === 'tabooCount').value).replace(/[^0-9]/g, '')) || 0;
  const t = seedTask('下周出差安排', '2026-11-28T02:00:00.000Z');
  feedback.defaultFeedbackStore().setTaskState({ taskId: t.id, actor: 'demo-operator', state: 'muted' });
  const r = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile', { token: TOKEN })));
  const taboo = r.body.layers.find((l) => l.key === 'preference').values.find((v) => v.key === 'tabooCount');
  const countAfter = Number(String(taboo.value).replace(/[^0-9]/g, '')) || 0;
  assert.equal(countAfter, countBefore + 1, 'muted 一条 → 禁忌 +1');
});

test('taboos FIX3：muted 任务 + 同主题 theme-scope 规则 → 按 topicKey 合并一条，source 合并', async () => {
  const t = seedTask('整理季度报表', '2026-11-28T02:00:00.000Z');
  assert.equal(feedback.defaultFeedbackStore().setTaskState({ taskId: t.id, actor: 'demo-operator', state: 'muted' }).ok, true);
  const supp = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'suppression.js')).href);
  assert.equal(supp.createSuppressionStore().create({ actor: 'demo-operator', scope: 'theme', topic: '整理季度报表', reason: '本周不讨论' }).ok, true);
  const g = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  const mine = g.body.filter((x) => x.text === '整理季度报表');
  assert.equal(mine.length, 1, '同主题 muted+规则只出一条');
  assert.ok(mine[0].source.includes('你在任务上点了不再提醒'));
  assert.ok(mine[0].source.includes('屏蔽链 · 同主题'));
});
test('taboos FIX3：重复 DELETE → alreadyRevoked 标注（与 /suppression 一致）', async () => {
  const supp = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'suppression.js')).href);
  const cr = supp.createSuppressionStore().create({ actor: 'demo-operator', scope: 'theme', topic: '重复撤回主题', reason: '测试' });
  assert.equal(cr.ok, true);
  const id = cr.rule.id;
  const d1 = await call(await taboosRoute.DELETE(mk('DELETE', '/api/tomorrow/taboos?id=' + encodeURIComponent(id), { token: TOKEN })));
  assert.equal(d1.status, 200);
  assert.equal(d1.body.object, 'taboo-restored');
  const d2 = await call(await taboosRoute.DELETE(mk('DELETE', '/api/tomorrow/taboos?id=' + encodeURIComponent(id), { token: TOKEN })));
  assert.equal(d2.status, 200);
  assert.equal(d2.body.alreadyRevoked, true, '重复删除带 alreadyRevoked');
});
test('taboos FIX3：muted 重复恢复 → alreadyRevoked 标注', async () => {
  const t = seedTask('重复恢复任务', '2026-11-28T02:00:00.000Z');
  feedback.defaultFeedbackStore().setTaskState({ taskId: t.id, actor: 'demo-operator', state: 'muted' });
  const mid = 'muted-' + t.id;
  const d1 = await call(await taboosRoute.DELETE(mk('DELETE', '/api/tomorrow/taboos?id=' + encodeURIComponent(mid), { token: TOKEN })));
  assert.equal(d1.status, 200);
  const d2 = await call(await taboosRoute.DELETE(mk('DELETE', '/api/tomorrow/taboos?id=' + encodeURIComponent(mid), { token: TOKEN })));
  assert.equal(d2.status, 200);
  assert.equal(d2.body.alreadyRevoked, true);
});

test('profile FIX3：tabooCount 与 taboos 列表长度一致（同一去重口径）', async () => {
  const t = seedTask('口径一致性任务', '2026-11-28T02:00:00.000Z');
  feedback.defaultFeedbackStore().setTaskState({ taskId: t.id, actor: 'demo-operator', state: 'muted' });
  const supp = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'suppression.js')).href);
  assert.equal(supp.createSuppressionStore().create({ actor: 'demo-operator', scope: 'task', taskId: t.id, reason: '口径' }).ok, true);
  const g = await call(await taboosRoute.GET(mk('GET', '/api/tomorrow/taboos', { token: TOKEN })));
  const r = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile', { token: TOKEN })));
  const taboo = r.body.layers.find((l) => l.key === 'preference').values.find((v) => v.key === 'tabooCount');
  const profileCount = Number(String(taboo.value).replace(/[^0-9]/g, '')) || 0;
  assert.equal(profileCount, g.body.length, 'profile 禁忌条数 === taboos 列表长度（muted+task 规则合并后 1 条）');
});

// ---------- plan（ask A 方案） ----------
test('plan：outcome 与 questions 联动（有澄清问题→"ask"，无→null）', async () => {
  const a = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: '联系王总确认合作方案', operationId: 'b2c-op-a' }, token: TOKEN })));
  assert.equal(a.status, 200);
  assert.equal(a.body.outcome, a.body.questions.length ? 'ask' : null);
  const b = await call(await planRoute.POST(mk('POST', '/api/tomorrow/plan', { body: { text: '明天上午十点开会', operationId: 'b2c-op-b' }, token: TOKEN })));
  assert.equal(b.status, 200);
  assert.equal(b.body.outcome, b.body.questions.length ? 'ask' : null);
});
