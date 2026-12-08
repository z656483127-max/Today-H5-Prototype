// judgment-fix-p1-proactive-push.test.mjs —— P1 推送链路修复验证（修复 agent 2 写域自测）：
//   ① 推送到期判据：duePushTargets / guardianTick 到期任务进候选（recent-first 候选上限漏掉的老任务补进，到期优先）
//   ② delivery_unconfirmed 预占超时释放：30 分钟未确认释放，当日可重试一次（pushService 预占条目带时龄落盘）
//   ③ 同轮 tick 统一时钟：复验/判定/预占时龄一律用 nowMs，不混读墙钟
//   ④ 主动开口接线：POST /api/tomorrow/proactive/ask（authn 会话校验 → evaluateProactive → 评估 JSON + 推送候选登记）
// 隔离数据目录（mkdtemp，不写仓库 data/）、不联网（fetch 替身）、不启服务、不动冻结反例。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-p1-proactive-push-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-subscriptions.json'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
  P5_SESSION_SECRET: 'judgment-fix-p1-fixture-secret',
  SCHEDULER_ENABLED: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_PLANNER_MODE: 'rule',
});
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite 的迁移/夹具目录按 process.cwd() 解析：本文件要求从仓库根执行。
if (process.cwd() !== ROOT) process.chdir(ROOT);

// Next 路由的 next/server 与 '@/...' 解析（真实处理器，不 mock 业务模块）。
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        const resolved = [base + '.js', path.join(base, 'index.js')].find((candidate) =>
          fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const { guardianTick, duePushTargets } = await import('./pushGuardian.js');
const { createPushService, deriveVapidPublic } = await import('./pushService.js');
const { readPushCandidates } = await import('./pushCandidates.js');
const { storeForOwner } = await import('./authn/ownerStore.js');
const { provisionAccount, loginAccount } = await import('./authn/index.js');
const { createSuppressionStore } = await import('./suppression.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const proactiveAskRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'proactive', 'ask', 'route.js')).href);

after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const at = (hour, minute = 0) => new Date(2026, 0, 8, hour, minute).getTime();
const VAPID = {
  subject: 'mailto:admin@example.com',
  publicKey: deriveVapidPublic(process.env.PUSH_VAPID_PRIVATE),
  privateKey: process.env.PUSH_VAPID_PRIVATE,
};

function subscribe(actor, tag = actor) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const saved = createPushService({ env: process.env }).upsertSubscription({
    actor,
    subscription: {
      endpoint: 'https://push.example/' + tag,
      keys: { p256dh: key.getPublicKey('base64url'), auth: Buffer.alloc(16, 5).toString('base64url') },
    },
  });
  assert.equal(saved.ok, true, '夹具错误：订阅失败 ' + tag);
  return 'https://push.example/' + tag;
}

// 直造任务（绕过计划确认链路）：result 由 store API 无写入口，夹具按公开列直接补 result_json。
function createPlan(actor, { id, name = id, status = 'queued', withResult = false }) {
  const store = storeForOwner(actor);
  const created = store.tasks.create({
    id, name, description: 'judgment-fix 夹具任务', status, taskType: 'plan',
    labels: ['judgment-fix'], createdAt: new Date(2026, 0, 1, 8).toISOString(),
  });
  assert.equal(created.ok, true, '夹具错误：建任务失败 ' + id);
  if (withResult) {
    ensureSqlite().prepare('UPDATE tasks SET result_json=? WHERE id=?')
      .run(JSON.stringify({ title: name, runId: 'jf-fixture-run', sourceText: 'fixture' }), id);
  }
  return id;
}
function setDue(actor, taskId, dueAt) {
  const updated = storeForOwner(actor).tasks.update(taskId, { dueAt });
  assert.equal(updated.ok, true, '夹具错误：写 dueAt 失败 ' + taskId);
}

// ============================================================
// ① 推送到期判据
// ============================================================

test('P1 到期判据：duePushTargets 只命中到期窗口（dueAt, dueAt+60min]，按 dueAt 升序，不读墙钟', () => {
  const actor = 'jf-due-window';
  const now = at(10);
  for (const [id, offsetMin] of [
    ['jf-stale', -90],      // 过期 90 分钟：窗口外
    ['jf-ahead', 5],        // 还有 5 分钟才到点：临近提议窗口不属推送到期判据
    ['jf-due-a', -5],       // 到期 5 分钟：命中
    ['jf-due-b', -59],      // 到期 59 分钟：命中
    ['jf-future', 90],      // 未来 90 分钟：不命中
    ['jf-no-due', null],    // 无 dueAt：不命中
  ]) {
    createPlan(actor, { id: 'plan-' + id });
    if (offsetMin !== null) setDue(actor, 'plan-' + id, now + offsetMin * MIN);
  }
  const rows = duePushTargets({ actor, now });
  assert.deepEqual(
    rows.map((row) => row.taskId),
    ['plan-jf-due-b', 'plan-jf-due-a'],
    '只命中 [dueAt, dueAt+60min] 窗口且按 dueAt 升序',
  );
});

test('P1 到期判据：被 recent-first 候选上限漏掉的到期老任务进候选且优先投递', async (t) => {
  const actor = 'jf-due-entry';
  const nowMs = at(10);
  subscribe(actor, 'jf-due-entry');
  const dueId = 'plan-jf-due-oldest';
  createPlan(actor, { id: dueId, status: 'succeeded', withResult: true });
  setDue(actor, dueId, nowMs - 5 * MIN);
  // 100 条更新、未执行完成的任务挤满 recent-first 前 100：到期老任务被候选读取排除。
  for (let i = 0; i < 100; i += 1) createPlan(actor, { id: 'plan-jf-recent-' + i, status: 'queued' });

  const listed = readPushCandidates({ actor, now: nowMs });
  assert.equal(listed.ok, true, 'readPushCandidates 应成功');
  assert.equal(
    listed.entries.some((entry) => entry.taskId === dueId),
    false,
    '前提校验：recent-first 候选读取（上限 100）确实漏掉到期老任务——到期判据正是为补这个口子',
  );

  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const result = await guardianTick({ actor, nowMs });
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 400));
  assert.equal(result.sent.length, 1, '唯一可投递条目是到期任务（其余未执行完成被刹车拦下）');
  assert.equal(result.sent[0].taskId, dueId, '到期任务必须进候选并投递');
  assert.equal(delivery.mock.callCount(), 1, '只调用一次推送传输');
});

test('P1 到期判据：到期但未执行完成的任务进候选且显式候选失效跳过（不静默消失）', async (t) => {
  const actor = 'jf-due-inelegible';
  const nowMs = at(10);
  subscribe(actor, 'jf-due-inelegible');
  createPlan(actor, { id: 'plan-jf-due-queued', status: 'queued' });
  setDue(actor, 'plan-jf-due-queued', nowMs - 5 * MIN);

  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const result = await guardianTick({ actor, nowMs });
  assert.equal(result.ok, true);
  assert.equal(result.sent.length, 0, '未执行完成不投递（冻结 D3 口径：candidate_ineligible）');
  const skip = result.skipped.find((entry) => entry && entry.taskId === 'plan-jf-due-queued');
  assert.ok(skip, '到期任务必须在 skipped 显式可见：' + JSON.stringify(result.skipped).slice(0, 400));
  assert.equal(skip.hold, true, '候选失效是 hold 语义');
  assert.equal(skip.code, 'candidate_ineligible');
  assert.equal(delivery.mock.callCount(), 0);
});

// ============================================================
// ② delivery_unconfirmed 预占超时释放（30 分钟 / 当日重试一次）
// ============================================================

// 隔离 JSON 推送域 + 注入时钟 + 传输替身：deliver 的预占时龄走注入时钟，可精确拨钟验证释放窗口。
function newPushFixture({ storeName, fetchImpl, startAt }) {
  const storePath = path.join(dir, storeName);
  const clock = { value: startAt };
  const calls = [];
  const svc = createPushService({
    env: { PUSH_SUBSCRIPTIONS_PATH: storePath },
    now: () => clock.value,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return fetchImpl(url, init, calls.length);
    },
  });
  const key = createECDH('prime256v1');
  key.generateKeys();
  assert.equal(svc.upsertSubscription({
    actor: 'alice',
    subscription: {
      endpoint: 'https://push.example/release',
      keys: { p256dh: key.getPublicKey('base64url'), auth: Buffer.alloc(16, 9).toString('base64url') },
    },
  }).ok, true);
  const req = (nowMs) => ({
    actor: 'alice',
    payload: { title: 't', body: 'b' },
    target: '/tomorrow.html?tab=tasks&taskId=t1',
    dedupKey: svc.dedupKeyOf({ actor: 'alice', taskId: 't1', nowMs }),
    vapid: VAPID,
    nowMs,
  });
  return { svc, storePath, calls, clock, req };
}

test('P1 预占释放：30 分钟未确认释放，当日重试一次成功投递，随后 dedup', async () => {
  const { svc, calls, clock, req } = newPushFixture({
    storeName: 'jf-release-ok.json',
    startAt: at(10),
    fetchImpl: async (url, init, n) => {
      if (n === 1) throw new Error('response interrupted'); // 首次：传输中断 → 不确定
      return new Response(null, { status: 201 });           // 重试：成功
    },
  });

  const first = await svc.deliver(req(clock.value));
  assert.equal(first.ok, true);
  assert.equal(first.sent, 0);
  assert.equal(first.reason, 'delivery_unconfirmed', '首次传输中断必须进入待核对');
  assert.equal(calls.length, 1);

  // 30 分钟内：预占保留，不得重试
  clock.value = at(10, 20);
  const within = await svc.deliver(req(clock.value));
  assert.equal(within.reason, 'delivery_unconfirmed', '30 分钟内预占保留');
  assert.equal(calls.length, 1, '窗口内不得再次派发');

  // 31 分钟后：释放 → 当日重试一次 → 成功
  clock.value = at(10, 31);
  const retry = await svc.deliver(req(clock.value));
  assert.equal(retry.ok, true);
  assert.equal(retry.sent, 1, '释放后重试必须成功投递');
  assert.equal(calls.length, 2, '重试恰好一次传输');

  // 成功回执后：同键 dedup
  const dedup = await svc.deliver(req(clock.value));
  assert.equal(dedup.reason, 'dedup');
  assert.equal(calls.length, 2);
});

test('P1 预占释放：重试仍不确定 → 当日不再第三次派发（attempts 上限）', async () => {
  const { svc, calls, clock, req } = newPushFixture({
    storeName: 'jf-release-cap.json',
    startAt: at(10),
    fetchImpl: async () => { throw new Error('response interrupted'); }, // 始终传输中断
  });

  assert.equal((await svc.deliver(req(clock.value))).reason, 'delivery_unconfirmed');
  assert.equal(calls.length, 1);

  clock.value = at(10, 31);
  const retry = await svc.deliver(req(clock.value));
  assert.equal(retry.reason, 'delivery_unconfirmed', '释放后重试一次仍不确定');
  assert.equal(calls.length, 2, '重试恰好发生一次');

  clock.value = at(11, 5);
  const exhausted = await svc.deliver(req(clock.value));
  assert.equal(exhausted.reason, 'delivery_unconfirmed', '当日重试次数已耗尽');
  assert.equal(calls.length, 2, '不得第三次派发');
});

test('P1 预占释放：旧版字符串预占（无时龄）按已过释放窗口处理，当日可重试一次', async () => {
  const storeName = 'jf-release-legacy.json';
  const storePath = path.join(dir, storeName);
  const { svc, calls, clock, req } = newPushFixture({
    storeName,
    startAt: at(10),
    fetchImpl: async () => new Response(null, { status: 201 }),
  });
  const key = svc.dedupKeyOf({ actor: 'alice', taskId: 't1', nowMs: clock.value });
  // 升级前格式：pending 为字符串数组（无时龄）——必须视为已过释放窗口，而不是永久锁死。
  const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  raw.pending = [key];
  fs.writeFileSync(storePath, JSON.stringify(raw));

  const released = await svc.deliver(req(clock.value));
  assert.equal(released.ok, true);
  assert.equal(released.sent, 1, '旧版卡死预占必须获得一次重试并成功');
  assert.equal(calls.length, 1);
  const dedup = await svc.deliver(req(clock.value));
  assert.equal(dedup.reason, 'dedup');
});

// ============================================================
// ③ 同轮 tick 统一时钟
// ============================================================

test('P1 统一时钟：复验读当前时钟（Date.now）——时钟前进后已过期的屏蔽规则不拦到期任务', async (t) => {
  const actor = 'jf-clock';
  const T = at(10);
  subscribe(actor, 'jf-clock');
  const taskId = 'plan-jf-clock-due';
  createPlan(actor, { id: taskId, status: 'succeeded', withResult: true });
  setDue(actor, taskId, T + 5 * MIN); // 到期窗口内

  // 屏蔽规则：T 时点创建，8 分钟后过期。
  const created = createSuppressionStore({ now: () => T }).create({
    id: 'jf-clock-sup', actor, scope: 'task', taskId, reason: '时钟前进后已过期的复核暂缓', ttlMs: 8 * MIN,
  });
  assert.equal(created.ok, true, '夹具错误：建屏蔽规则失败 ' + JSON.stringify(created));

  // 复验读当前时钟（Date.now()，与 T2.5 冻结契约同源）：时钟前进 10 分钟后规则已过期 → 到期任务放行。
  t.mock.method(Date, 'now', () => T + 10 * MIN);
  const delivery = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  const result = await guardianTick({ actor, nowMs: T + 10 * MIN });
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 400));
  assert.equal(result.sent.length, 1, '时钟前进后过期规则不拦到期任务，应投递');
  assert.equal(result.sent[0].taskId, taskId);
  assert.equal(delivery.mock.callCount(), 1);
});

// ============================================================
// ④ 主动开口接线：POST /api/tomorrow/proactive/ask
// ============================================================

const ORIGIN = 'http://127.0.0.1:3912';
const callRoute = async (cookie, body) => {
  const request = new Request(ORIGIN + '/api/tomorrow/proactive/ask', {
    method: 'POST',
    headers: {
      ...(cookie ? { cookie } : {}),
      'content-type': 'application/json',
      'x-requested-with': 'fetch',
      origin: ORIGIN,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await proactiveAskRoute.POST(request);
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* 非 JSON */ }
  return { status: response.status, raw, body: json };
};

test('P1 主动开口端点：会话校验 + 评估 JSON（候选+克制判定）+ 建议发送条目进推送候选', async () => {
  const created = await provisionAccount({ username: 'jf-proactive', password: 'jf-fixture-passphrase' });
  assert.equal(created.ok, true, '夹具错误：provisionAccount 失败 ' + JSON.stringify(created));
  const login = await loginAccount({ username: 'jf-proactive', password: 'jf-fixture-passphrase' });
  assert.equal(login.ok, true, '夹具错误：loginAccount 失败');
  const cookie = 'tomorrow_session=' + login.token;
  const actor = login.actor;

  const dueId = 'plan-jf-ask-due';
  createPlan(actor, { id: dueId, status: 'succeeded', withResult: true });
  setDue(actor, dueId, Date.now() - 5 * MIN);
  const mutedId = 'plan-jf-ask-sup';
  createPlan(actor, { id: mutedId, status: 'succeeded', withResult: true });
  setDue(actor, mutedId, Date.now() - 5 * MIN);
  const ruled = createSuppressionStore().create({
    id: 'jf-ask-sup', actor, scope: 'task', taskId: mutedId, reason: '用户禁提该任务',
  });
  assert.equal(ruled.ok, true, '夹具错误：建屏蔽规则失败');

  // 未登录 → 401
  const anon = await callRoute(null, {});
  assert.equal(anon.status, 401, '未登录必须 401：' + anon.raw.slice(0, 300));

  // 非法 now → 400 proactive.invalid_input（显式拒绝，不静默换墙钟）
  const badNow = await callRoute(cookie, { now: 'not-a-number' });
  assert.equal(badNow.status, 400);
  assert.equal(badNow.body.code, 'proactive.invalid_input');

  // 正常评估 → 200 评估 JSON
  const ok = await callRoute(cookie, {});
  assert.equal(ok.status, 200, ok.raw.slice(0, 400));
  assert.equal(ok.body.object, 'proactive-ask');
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.quota.cap, 5);
  const dueItem = ok.body.items.find((item) => item.taskId === dueId);
  assert.ok(dueItem, '到期任务必须产出 reminder 候选：' + JSON.stringify(ok.body.items).slice(0, 400));
  assert.equal(dueItem.kind, 'reminder');
  assert.equal(dueItem.suppressed, false);
  const supItem = ok.body.items.find((item) => item.taskId === mutedId);
  assert.equal(supItem.suppressed, true, '被屏蔽任务必须 suppressed:true（克制判定可见）');
  assert.equal(supItem.reasonCode, 'suppressed');

  assert.equal(ok.body.suggestSend, true, '存在可投递候选 → suggestSend=true');
  const pc = ok.body.pushCandidates.find((entry) => entry.taskId === dueId);
  assert.ok(pc, '建议发送且带 taskId 的条目必须进入推送候选登记：' + JSON.stringify(ok.body.pushCandidates));
  assert.equal(pc.inPushCandidates, true, '到期条目按推送守护到期判据核对为候选内');
  assert.equal(ok.body.pushCandidates.some((entry) => entry.taskId === mutedId), false, '被抑制条目不得进推送候选');
});
