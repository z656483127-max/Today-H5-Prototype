// TEST SCOPE: unit-level re-host with injected ports; not evidence of CSRF/session/rate-limit enforcement. See audit-entry-security.test.mjs.
// 今日页数据链（用户主动看今日页 ≠ 推送）三条修复的验收：
//  ② Feed 今日浏览视图（view=today）：今天相关的全部任务返回（含判定 later/skip），decision 照常保留；
//     默认无参数仍是推送语义（行为不变），muted/禁提/已完成等明确不该展示的仍排除。
//  ③ 批次流（今日页）改用 view=today 数据源：今天建的任务（即使判定未到时间）出现在今天批次。
//  ④ 卡片 API 解除对「此刻该给」的硬耦合：今天相关任务（含 decision later/skip）也能出卡，并明示「还没到时间」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-today-view-'));
for (const [key, file] of Object.entries({
  STORE_DATA_DIR: 'store', LEGACY_STORE_DIR: 'legacy', P5_STORE_PATH: 'p5.sqlite',
  TOMORROW_STATE_PATH: 'feedback.json', TOMORROW_MEMORY_PATH: 'memory.json',
  TOMORROW_SCENE_PATH: 'scene.json', TOMORROW_SUPPRESSION_PATH: 'suppression.json',
  TOMORROW_RELATIONS_PATH: 'relations.json', TOMORROW_CALENDAR_PATH: 'calendar.json',
  TOMORROW_BRAKE_PATH: 'brake.json', TOMORROW_WAKE_PATH: 'wake.json',
})) process.env[key] = path.join(dir, file);
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', TOMORROW_AUTHN_ENABLED: '0', TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  SCHEDULER_ENABLED: '0',
});

const { store } = await import('../store/index.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { defaultFeedbackStore } = await import('./feedback.js');
const { readJudgedFeed } = await import('./readModels/feed.js');
const { readTodayFeed } = await import('./application/feed.js');
const { readFeedBatches } = await import('./application/feedBatches.js');
const { presentTask } = await import('./presentation/feed.js');
const { generateCardJson } = await import('./generate/service.js');
const { validateCardV2 } = await import('./generate/schemaV2.js');

test.after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

// 固定时钟与「今天」：2026-12-05 06:00Z = Asia/Shanghai 2026-12-05 14:00。
const NOW = Date.parse('2026-12-05T06:00:00Z');
const TODAY_CREATED = '2026-12-05T02:00:00Z'; // 上海今天 10:00
const OLD_CREATED = '2026-11-20T02:00:00Z';   // 上海更早
const TODAY_DUE = Date.parse('2026-12-05T15:00:00Z'); // 上海今天 23:00
const HEADER = 'capacity=ok;context=work;timing=yes';
const UNIT_ACTOR = 'today-view-unit';
const APP_ACTOR = 'today-view-app';
const TZ = 'Asia/Shanghai';

// ---------------- ② Feed 今日浏览视图（读模型级，判断结果完整保留） ----------------
function fixtureTask(id, overrides = {}) {
  return {
    id, name: id, description: '', status: 'succeeded', disposition: 'pending', taskType: 'plan',
    createdAt: TODAY_CREATED,
    result: { title: id + ' 的结果', items: [], uncertainties: [], evidence: { sourceText: id, quotes: [id] } },
    ...overrides,
  };
}

test('② view=today returns all of today (incl. later/skip with truthful decisions) while default push feed is unchanged', () => {
  const tasks = [
    fixtureTask('today-later', { disposition: 'deferred' }),                 // 今天建、未到时间 → later
    fixtureTask('today-failed', { status: 'failed' }),                       // 今天建、执行失败 → skip
    fixtureTask('due-today-old', { createdAt: OLD_CREATED, disposition: 'deferred', dueAt: TODAY_DUE }), // dueAt 在今天 → 今天相关
    fixtureTask('old-later', { createdAt: OLD_CREATED, disposition: 'deferred' }), // 更早、今天无关 → 排除
    fixtureTask('done-today', { disposition: 'done' }),                      // 已完成 → 排除
    fixtureTask('suppressed-today'),                                         // 禁提 → 排除
    fixtureTask('muted-today'),                                              // muted → 两视图都不出现
  ];
  const suppressionRules = [{
    id: 'unit-block', actor: UNIT_ACTOR, scope: 'task', taskId: 'suppressed-today',
    reason: '用户禁提', createdAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 60 * 60 * 1000).toISOString(), revokedAt: null,
  }];
  const real = defaultFeedbackStore().fresh();
  const fbSnapshot = {
    ...real,
    getTaskState: (key) => (key && key.taskId === 'muted-today' ? { state: 'muted' } : real.getTaskState(key)),
  };
  const read = (extra = {}) => readJudgedFeed({
    actor: UNIT_ACTOR, all: tasks, tasks, scene: 'work', suppressionRules, explicitState: {
      capacity: 'ok', context: 'work', timing: 'yes',
    }, fbSnapshot, now: NOW, timeZone: TZ, ...extra,
  }, new Map());
  const idsOf = (result) => result.items.map(item => item.id);

  // 默认推送语义：不按今天过滤（历史/未来任务仍在），禁提保留 suppressed 标记、已完成仍是 give_brief。
  const push = read();
  assert.ok(!idsOf(push).includes('muted-today'), 'muted stays out of the default feed');
  for (const id of ['today-later', 'today-failed', 'old-later', 'due-today-old', 'done-today', 'suppressed-today']) {
    assert.ok(idsOf(push).includes(id), 'default feed keeps its original membership: ' + id);
  }
  assert.equal(push.items.find(item => item.id === 'today-later').decision, 'later');
  assert.equal(push.items.find(item => item.id === 'today-failed').decision, 'skip');
  assert.equal(push.items.find(item => item.id === 'done-today').decision, 'give_brief');
  assert.equal(push.items.find(item => item.id === 'suppressed-today').suppressed, true);

  // 今日浏览视图：今天相关全部返回（含 defer/drop），判定照实保留；明确不该展示的排除。
  const browsing = read({ view: 'today' });
  const ids = idsOf(browsing);
  assert.ok(ids.includes('today-later'), 'today-created later task must be visible to the browser');
  assert.ok(ids.includes('today-failed'), 'today-created dropped task must be visible to the browser');
  assert.ok(ids.includes('due-today-old'), 'dueAt today makes an older task today-relevant');
  assert.ok(!ids.includes('old-later'), 'old non-today task is not part of today browsing');
  assert.ok(!ids.includes('done-today'), 'completed task is not part of today browsing');
  assert.ok(!ids.includes('suppressed-today'), 'banned card is not part of today browsing');
  assert.ok(!ids.includes('muted-today'), 'muted task is never browsable');
  assert.equal(browsing.items.find(item => item.id === 'today-later').decision, 'later', 'decision is reported truthfully, not rewritten');
  assert.equal(browsing.items.find(item => item.id === 'today-failed').decision, 'skip', 'drop verdict is reported truthfully');
  const countSum = Object.values(browsing.judgment.counts).reduce((sum, n) => sum + n, 0);
  assert.equal(countSum, browsing.items.length, 'judgment counts are recomputed over the browsed set');
});

// ---------------- ② 应用层：readTodayFeed 的 view 开关 ----------------
let seeded = 0;
function seedStoreTask(id, { createdAt, disposition = 'pending', status = 'succeeded', dueAt } = {}) {
  store.tasks.remove(id);
  store.tasks.create({ id, name: id, description: id, status: 'queued', taskType: 'plan', createdAt });
  const claimed = store.tasks.claimQueued({ now: NOW, leaseMs: 60000, workerId: 'w', taskId: id });
  assert.ok(claimed, 'fixture task must be claimable');
  const done = store.tasks.finishRun({
    taskId: id, leaseToken: claimed.lease_token, status: 'succeeded',
    result: { title: id + ' 的结果', items: [], uncertainties: [], evidence: { sourceText: id, quotes: [id] }, runId: 'run-' + id },
    now: NOW,
  });
  assert.ok(done.ok, JSON.stringify(done));
  ensureSqlite().prepare('UPDATE tasks SET status=?, disposition=?, due_at=?, completed_at=? WHERE id=?')
    .run(status, disposition === 'pending' ? null : disposition, dueAt ?? null,
      disposition === 'done' ? new Date(NOW).toISOString() : null, id);
  seeded += 1;
  return store.tasks.get(id);
}

test('② application readTodayFeed: default is unchanged, view=today is additive and today-scoped', async () => {
  seedStoreTask('app-today-deferred', { createdAt: TODAY_CREATED, disposition: 'deferred' });
  seedStoreTask('app-old-deferred', { createdAt: OLD_CREATED, disposition: 'deferred' });
  seedStoreTask('app-today-failed', { createdAt: TODAY_CREATED, status: 'failed' });
  seedStoreTask('app-due-today-old', { createdAt: OLD_CREATED, disposition: 'deferred', dueAt: TODAY_DUE });

  // 默认（2 参同步 / 3 参空 options）都保持推送语义：不按今天过滤、不带 view 标记。
  const legacy = readTodayFeed(APP_ACTOR, HEADER);
  assert.ok(legacy && typeof legacy === 'object' && !(legacy instanceof Promise), '2-arg call stays synchronous');
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.view, undefined, 'default feed carries no browsing marker');
  const push = await readTodayFeed(APP_ACTOR, HEADER, {});
  assert.equal(push.status, 200);
  assert.equal(push.body.view, undefined);
  for (const id of ['app-today-deferred', 'app-old-deferred', 'app-today-failed', 'app-due-today-old']) {
    assert.ok(push.body.items.some(item => item.id === id), 'default feed keeps original membership: ' + id);
  }

  const browsing = await readTodayFeed(APP_ACTOR, HEADER, { view: 'today', now: NOW, timeZone: TZ });
  assert.equal(browsing.status, 200);
  assert.equal(browsing.body.view, 'today', 'browsing view is explicitly marked');
  const ids = browsing.body.items.map(item => item.id);
  assert.ok(ids.includes('app-today-deferred'), 'today-created deferred task is returned');
  assert.ok(ids.includes('app-today-failed'), 'today-created failed task is returned');
  assert.ok(ids.includes('app-due-today-old'), 'task due today is returned');
  assert.ok(!ids.includes('app-old-deferred'), 'unrelated old task stays out of the browsing view');
  assert.equal(browsing.body.items.find(item => item.id === 'app-today-deferred').decision, 'later');
  assert.equal(browsing.body.items.find(item => item.id === 'app-today-failed').decision, 'skip');
});

// ---------------- ③ 批次流（今日页）用 view=today 数据源 ----------------
test('③ batches: current grouping reads view=today so today-created tasks (later/skip) show up; historical read keeps its own semantics', async () => {
  const env = { FEED_BATCHES: '1', FEED_BATCHES_CURSOR_SECRET: 'fixture-secret-at-least-thirty-two-characters' };
  const live = await readFeedBatches(APP_ACTOR, HEADER, { env, nowMs: NOW, timeZone: TZ });
  assert.equal(live.status, 200, JSON.stringify(live.body));
  const today = live.body.batches.find(batch => batch.dayKey === '2026-12-05');
  assert.ok(today, 'today batch exists');
  assert.equal(today.label, '今天');
  const ids = today.items.map(item => item.id);
  assert.ok(ids.includes('app-today-deferred'), 'today-created deferred task appears in the today batch');
  assert.ok(ids.includes('app-today-failed'), 'today-created dropped task appears in the today batch');
  assert.equal(today.items.find(item => item.id === 'app-today-deferred').decision, 'later', 'decision stays truthful in the batch');
  assert.equal(today.items.find(item => item.id === 'app-today-deferred').suppressed, false, 'browsable cards are not marked suppressed');
  assert.ok(!live.body.batches.some(batch => batch.items.some(item => item.id === 'app-old-deferred')),
    'today browsing source does not leak unrelated old tasks into batches');

  // 历史日读取语义不变：仍只保留「此刻可给」与被撤回/禁提的卡；单纯的 later 卡不虚构为已撤回。
  const historical = await readFeedBatches(APP_ACTOR, HEADER, { env, nowMs: NOW, timeZone: TZ, dayKey: '2026-12-05' });
  assert.equal(historical.status, 200, JSON.stringify(historical.body));
  const histIds = historical.body.batches.flatMap(batch => batch.items.map(item => item.id));
  assert.ok(!histIds.includes('app-today-deferred'), 'historical read keeps its original presented/controlled gate');
});

// ---------------- ③b 批次翻页：真实 feed（不 stub、不用固定时钟）+ cursor 第二页必须 200 ----------------
test('③b batches cursor: second page succeeds with real feed at a later wall-clock (regression: snapshot_changed 409)', async () => {
  const env = { FEED_BATCHES: '1', FEED_BATCHES_CURSOR_SECRET: 'fixture-secret-at-least-thirty-two-characters' };
  const first = await readFeedBatches(APP_ACTOR, HEADER, { env, nowMs: NOW, timeZone: TZ, limit: 1 });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.hasMore, true, 'fixture must have a next page');
  assert.ok(first.body.nextCursor);
  await new Promise((resolve) => setTimeout(resolve, 15)); // 真实墙钟前进，旧实现会因 deliveryId/pushedAt 变化 409
  const second = await readFeedBatches(APP_ACTOR, HEADER, { env, nowMs: NOW + 5000, timeZone: TZ, limit: 1, cursor: first.body.nextCursor });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.ok(Array.isArray(second.body.batches) && second.body.batches.length > 0, 'second page has batches');
  const firstIds = first.body.batches.flatMap((b) => b.items.map((i) => i.id));
  const secondIds = second.body.batches.flatMap((b) => b.items.map((i) => i.id));
  assert.equal(new Set([...firstIds, ...secondIds]).size, firstIds.length + secondIds.length, 'no duplicates across pages');
});

// ---------------- ④ 卡片 API：今天相关（含 later/skip）也可出卡 ----------------
test('④ card API: today-relevant later/skip tasks can generate cards with a not-yet-time note', async () => {
  const laterItem = presentTask({
    id: 'card-later', title: '明天要交的东西', decision: 'later', feedbackItems: [], calendarLabel: '1 天后',
    brief: { conclusion: '还没到时间，但要交的东西', evidence: ['用户原文'], uncertainties: [], sourceText: '用户原文', taskId: 'card-later' },
  });
  const giveItem = presentTask({
    id: 'card-give', title: '此刻该给的事', decision: 'give_now', feedbackItems: [],
    brief: { conclusion: '现在就说的事', evidence: ['用户原文'], uncertainties: [], sourceText: '用户原文', taskId: 'card-give' },
  });
  const feedCalls = [];
  globalThis.__cardRoute = {
    storeForOwner: () => ({ tasks: { get: (id) => (id === 'card-later' ? { id, version: 3 } : id === 'card-give' ? { id, version: 4 } : null) } }),
    ownerWriteSession: () => ({ ok: true, actor: 'card-actor', headers: {} }),
    parseJsonObject: async (request) => ({ ok: true, body: await request.json() }),
    readTodayFeed: async (actor, header, options = {}) => {
      feedCalls.push(options);
      return { status: 200, body: { items: options.view === 'today' ? [laterItem] : [giveItem] } };
    },
    generateCardJson,
  };
  const routeCode = fs.readFileSync(new URL('../../app/api/generate/v1/card/route.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/mg, '');
  const api = await import('data:text/javascript;base64,' + Buffer.from(
    'const {storeForOwner,ownerWriteSession,parseJsonObject,readTodayFeed,generateCardJson}=globalThis.__cardRoute;' + routeCode,
  ).toString('base64'));
  const old = process.env.CARD_SCHEMA_V2;
  process.env.CARD_SCHEMA_V2 = '1';
  const send = (body) => api.POST(new Request('https://fixture/api/generate/v1/card', { method: 'POST', body: JSON.stringify(body) }));
  try {
    // 既有行为不变：give_now 卡片照旧直接出，不额外走今日浏览视图。
    feedCalls.length = 0;
    const given = await send({ taskId: 'card-give' });
    assert.equal(given.status, 200);
    const givenBody = await given.json();
    assert.equal(givenBody.taskVersion, 4);
    assert.equal(givenBody.decision, undefined, 'presented cards keep the original response shape');
    assert.equal(feedCalls.length, 1, 'presented card does not need the fallback feed read');

    // 修复：默认 Feed 里没有（未到时间）→ 回退「今日浏览视图」，今天相关 → 允许出卡，卡片明示「还没到时间」。
    feedCalls.length = 0;
    const deferred = await send({ taskId: 'card-later' });
    assert.equal(deferred.status, 200, 'card_v2.not_found must no longer block a today-relevant deferred task');
    const deferredBody = await deferred.json();
    assert.equal(deferredBody.taskVersion, 3);
    assert.equal(deferredBody.decision, 'later', 'response reports the truthful deferred decision');
    assert.equal(validateCardV2(deferredBody.card).ok, true, JSON.stringify(validateCardV2(deferredBody.card)));
    const bodySection = deferredBody.card.sections.find(section => section.role === 'body');
    assert.ok((bodySection?.children ?? []).some(node => node.type === 'callout' && /还没到时间/.test(String(node.text))),
      'card carries the not-yet-time note instead of silently pretending it is deliverable');
    assert.deepEqual(feedCalls, [{}, { view: 'today' }], 'fallback reads the today browsing view exactly once');

    // 今天无关/不存在的任务仍然显式 404。
    const missing = await send({ taskId: 'card-missing' });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'card_v2.not_found');
  } finally {
    if (old === undefined) delete process.env.CARD_SCHEMA_V2; else process.env.CARD_SCHEMA_V2 = old;
    delete globalThis.__cardRoute;
  }
});

// ---------------- ② 路由参数：view=today / all=1 / 默认 ----------------
test('② feed route forwards the browsing switch additively (view=today / all=1) and defaults to push semantics', async () => {
  const calls = [];
  globalThis.__feedRoute = {
    verifyOwnerRequest: () => ({ ok: true, actor: 'route-actor' }),
    gateOwnerRequest: () => ({ ok: true }),
    readTodayFeed: async (actor, header, options) => {
      calls.push({ actor, options });
      return { status: 200, body: { object: 'feed', items: [] } };
    },
    NextResponse: { json: (body, init) => Response.json(body, init) },
  };
  const routeCode = fs.readFileSync(new URL('../../app/api/tomorrow/feed/route.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/mg, '');
  const api = await import('data:text/javascript;base64,' + Buffer.from(
    'const {verifyOwnerRequest,gateOwnerRequest,readTodayFeed,NextResponse}=globalThis.__feedRoute;' + routeCode,
  ).toString('base64'));
  try {
    const get = async (suffix) => {
      const response = await api.GET(new Request('https://fixture/api/tomorrow/feed' + suffix, { headers: { 'x-tomorrow-state': HEADER } }));
      assert.equal(response.status, 200);
      return response;
    };
    await get('');
    await get('?view=today');
    await get('?all=1');
    await get('?unrelated=1');
    assert.deepEqual(calls.map(call => call.options), [{}, { view: 'today' }, { view: 'today' }, {}],
      'view=today / all=1 enable the browsing view; unknown queries keep the default push semantics');
    assert.ok(calls.every(call => call.actor === 'route-actor'), 'route stays a thin owner-scoped entry');
  } finally {
    delete globalThis.__feedRoute;
  }
});
