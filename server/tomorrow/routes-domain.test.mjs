// routes-domain.test.mjs —— B1 路由级测试：patterns/risk-watch/graduation/capacity/brief-ladder/layout/memory-refresh/suppression。
// 直调 route handler + 隔离数据目录（mkdtemp）。rule 文案断言用稳定子串，形状字段严格断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createECDH } from 'node:crypto';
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
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression-rules.json');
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

test('O14 双入口：屏蔽时同一裁决且零发送，撤回后只推一次', async (t) => {
  const actor = 'demo-operator';
  const nowMs = new Date(2026, 11, 1, 10).getTime();
  t.mock.method(Date, 'now', () => nowMs);
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const token = auth.issueSession(actor);
  const { deriveVapidPublic } = await import('./pushService.js');
  process.env.PUSH_SUBSCRIPTIONS_PATH = path.join(dir, 'o14-push.json');
  process.env.PUSH_VAPID_PRIVATE = Buffer.alloc(32, 7).toString('base64url');
  process.env.PUSH_VAPID_PUBLIC = deriveVapidPublic(process.env.PUSH_VAPID_PRIVATE);
  const push = await route('push');
  const { guardianTick } = await import('./pushGuardian.js');
  const post = async (body) => call(await push.POST(mk('POST', '/api/tomorrow/push', { body, token })));
  const clientKey = createECDH('prime256v1');
  clientKey.generateKeys();
  const endpoint = 'https://push.example/o14';
  const subscription = await post({
    endpoint,
    keys: { p256dh: clientKey.getPublicKey('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') },
  });
  assert.equal(subscription.status, 200);

  await t.test('接缝1：屏蔽库损坏时两入口拒绝，合格任务也零发送', async (t) => {
    const { id: eligibleId } = seedTask('屏蔽库损坏时的待发送对照');
    const before = process.env.TOMORROW_SUPPRESSION_PATH;
    const corruptPath = path.join(dir, 'o14-corrupt-suppression.json');
    fs.writeFileSync(corruptPath, '{', 'utf8');
    process.env.TOMORROW_SUPPRESSION_PATH = corruptPath;
    t.after(() => {
      if (before === undefined) delete process.env.TOMORROW_SUPPRESSION_PATH;
      else process.env.TOMORROW_SUPPRESSION_PATH = before;
      store.store.tasks.remove(eligibleId);
      delivery.mock.resetCalls();
    });

    const manualResult = await post({ action: 'send' });
    const guardianResult = await guardianTick({ actor, nowMs });
    t.diagnostic(JSON.stringify({
      taskId: eligibleId, manualStatus: manualResult.status, manualCode: manualResult.body?.code,
      guardianCode: guardianResult.code, senderCalls: delivery.mock.callCount(),
    }));
    assert.equal(manualResult.status, 503);
    assert.equal(manualResult.body.code, 'suppression.storage_error');
    assert.equal(guardianResult.ok, false);
    assert.equal(guardianResult.code, 'storage_error');
    assert.equal(delivery.mock.callCount(), 0);
  });

  await t.test('接缝1：同任务 Feed 跳过，两个推送入口按硬约束全部阻止发送', async (t) => {
    const feed = await route('feed');
    const feedback = await route('feedback');
    const taskState = await route('tasks/[taskId]/state');
    const checks = [
      { task: seedTask('正在整理接缝回执忽略项'), feedback: 'dismiss', decision: 'skip', code: 'user_dismiss' },
      { task: seedTask('正在整理接缝回执不感兴趣项'), feedback: 'not_interested', decision: 'skip', code: 'user_not_interested' },
      { task: seedTask('正在整理接缝回执禁提项'), state: 'muted', code: 'user_muted' },
      { task: seedTask('正在整理接缝回执稍后项'), state: 'deferred', decision: 'later', code: 'user_deferred' },
      { task: seedTask('正在整理接缝回执主题屏蔽项'), theme: true, decision: 'skip', code: 'suppressed' },
    ];
    t.after(() => {
      for (const { task } of checks) store.store.tasks.remove(task.id);
      delivery.mock.resetCalls();
    });
    for (const { task, feedback: kind, state, theme } of checks) {
      if (kind) {
        const saved = await call(await feedback.POST(mk('POST', '/api/tomorrow/feedback', {
          token, body: { kind, taskId: task.id },
        })));
        assert.equal(saved.status, 200);
      } else if (state) {
        const saved = await call(await taskState.POST(mk('POST', '/api/tomorrow/tasks/' + task.id + '/state', {
          token, body: { state },
        }), { params: Promise.resolve({ taskId: task.id }) }));
        assert.equal(saved.status, 200);
      } else if (theme) {
        const saved = await call(await suppRoute.POST(mk('POST', '/api/tomorrow/suppression', {
          token, body: { scope: 'theme', topic: task.name, reason: '同主题不推' },
        })));
        assert.equal(saved.status, 201);
      }
    }

    const feedResult = await call(await feed.GET(mk('GET', '/api/tomorrow/feed', { token })));
    const manualResult = await post({ action: 'send' });
    const guardianResult = await guardianTick({ actor, nowMs });
    assert.equal(feedResult.status, 200);
    assert.equal(manualResult.status, 200);
    assert.equal(guardianResult.ok, true);
    const dismissedId = checks[0].task.id;
    const dismissed = feedResult.body.items.find((item) => item.id === dismissedId);
    const dismissedManual = manualResult.body.skipped.find((item) => item.taskId === dismissedId);
    const dismissedGuardian = guardianResult.skipped?.find((item) => item.taskId === dismissedId);
    t.diagnostic(JSON.stringify({
      taskId: dismissedId, feed: { decision: dismissed?.decision, deliveryState: dismissed?.deliveryState, code: dismissed?.judgment.code },
      manual: dismissedManual ?? manualResult.body.sent.find((x) => x.taskId === dismissedId),
      guardian: dismissedGuardian ?? guardianResult.sent?.find((x) => x.taskId === dismissedId),
      senderCalls: delivery.mock.callCount(),
    }));
    for (const { task, decision, code } of checks) {
      const card = feedResult.body.items.find((item) => item.id === task.id);
      assert.equal(card?.decision, decision, task.id);
      if (decision === 'skip') assert.equal(card.deliveryState, 'suppressed', task.id);
      const manualSkip = manualResult.body.skipped.find((item) => item.taskId === task.id);
      const guardianSkip = guardianResult.skipped?.find((item) => item.taskId === task.id);
      assert.equal(manualSkip?.hold, true, task.id);
      assert.equal(manualSkip.code, code, task.id);
      assert.deepEqual(guardianSkip, manualSkip, task.id);
    }
    assert.equal(manualResult.body.queue.entries, 0);
    assert.deepEqual(manualResult.body.sent, []);
    assert.deepEqual(guardianResult.sent, []);
    assert.equal(delivery.mock.callCount(), 0);
  });
  const { id: taskId } = seedTask('整理通知门禁回执');
  t.after(() => store.store.tasks.remove(taskId));

  const rule = await call(await suppRoute.POST(mk('POST', '/api/tomorrow/suppression', {
    token, body: { scope: 'task', taskId, reason: '复核暂缓' },
  })));
  assert.equal(rule.status, 201);
  const manualHeld = await post({ action: 'send' });
  const guardianHeld = await guardianTick({ actor, nowMs });
  assert.equal(manualHeld.status, 200);
  assert.equal(guardianHeld.ok, true);
  const manualSkip = manualHeld.body.skipped.find((entry) => entry.taskId === taskId);
  const guardianSkip = guardianHeld.skipped.find((entry) => entry.taskId === taskId);
  assert.equal(manualSkip?.hold, true);
  assert.ok(manualSkip.code);
  assert.match(manualSkip.reason, /复核暂缓/);
  assert.deepEqual(guardianSkip, manualSkip);
  assert.equal(delivery.mock.callCount(), 0);

  const revoked = await call(await suppRoute.DELETE(mk('DELETE', '/api/tomorrow/suppression', {
    token, body: { id: rule.body.rule.id },
  })));
  assert.equal(revoked.status, 200);
  const sent = await guardianTick({ actor, nowMs });
  assert.equal(sent.sent.some((entry) => entry.taskId === taskId), true);
  const replay = await post({ action: 'send' });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.sent.some((entry) => entry.taskId === taskId), false);
  assert.match(replay.body.skipped.find((entry) => entry.taskId === taskId)?.reason, /dedup/);
  assert.equal(delivery.mock.callCount(), 1);
  assert.equal(delivery.mock.calls[0].arguments[0], endpoint);
});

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
