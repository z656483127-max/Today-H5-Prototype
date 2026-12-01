// ds-batch1-decay.test.mjs —— T1.6 自然衰减（Today D5c）DSH 冻结验收反例
// 基线：923a00f（功能已实现，全量 1367 全绿）。本文件只写断言，不改产品代码。
// 用途：把已实现行为冻结成可执行口径；应直接绿。若红 → 实现与口径不符（报告，不改产品代码）。
//
// 验收口径（对齐 Codex 交付描述）：
//   1) 确认任务与来源事件共享 freshUntil（自然衰减字段；来源 occurredAt + TTL 派生）
//   2) 照见在截取候选前降低「全过期证据」的排序；已保存的候选也随时钟降排
// 反例（至少三条，全部应绿）：
//   a) 录入带时效的事件/任务 → 读回 freshUntil 存在且与来源一致
//   b) 全过期证据候选在照见排序中降级（对比新鲜证据顺序；降排发生在 slice(10) 之前）
//   c) 时钟推进（注入 now）→ 同一候选排序变化（降排，且降排先于 limit）
// 补充：a2 显式/派生时效读回；d 照见热度端点的过期降排。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd5c-decay-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(tmp, 'store');
process.env.LEGACY_STORE_DIR = path.join(tmp, 'legacy');
process.env.TOMORROW_STATE_PATH = path.join(tmp, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(tmp, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(tmp, 'messages.json');
process.env.P5_STORE_PATH = path.join(tmp, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'd5c-decay-test-secret';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_AUTHN_ENABLED; // demo 单 owner 边界
delete process.env.TOMORROW_DEMO_ACTOR;    // → expectedActor 默认 demo-operator
fs.mkdirSync(path.join(tmp, 'store'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'legacy'), { recursive: true });
// server/store/sqlite.js 的迁移/fixtures 目录按 process.cwd() 解析：须从仓库根跑 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const candidate of [base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
      return { url: pathToFileURL(base).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const importFile = (...segments) => import(pathToFileURL(path.join(ROOT, ...segments)).href);
const { ensureSqlite } = await importFile('server', 'store', 'sqlite.js');
const db = ensureSqlite(); // 触发迁移（031 事件 / 034 候选 / 040 fresh_until）
const { store } = await importFile('server', 'store', 'index.js');
const { acceptRun } = await importFile('server', 'tomorrow', 'runService.js');
const { recordEvent } = await importFile('server', 'tomorrow', 'events', 'record.js');
const { listEventsFor } = await importFile('server', 'tomorrow', 'discovery', 'eventReader.js');
const { saveCandidates, listPending } = await importFile('server', 'tomorrow', 'discovery', 'candidateStore.js');
const { findCandidates } = await importFile('server', 'tomorrow', 'discovery', 'finder.js');
const { briefOf } = await importFile('server', 'tomorrow', 'brief.js');
const { EVIDENCE_TTL_MS } = await importFile('server', 'tomorrow', 'evidenceChain.js');
const { hotOf } = await importFile('app', 'api', 'tomorrow', 'insight', 'hot', 'route.js');
const auth = await importFile('server', 'p5', 'auth.js');
const confirmRoute = await importFile('app', 'api', 'tomorrow', 'plan', 'confirm', 'route.js');
const taskDetailRoute = await importFile('app', 'api', 'tomorrow', 'tasks', '[taskId]', 'route.js');

test.after(() => {
  try { hooks.deregister(); } catch (_) { /* ignore */ }
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const request = (method, url, body) => new Request('http://local' + url, {
  method,
  headers: { 'x-p5-session': TOKEN, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const call = async (response) => ({ status: response.status, body: await response.json().catch(() => null) });

// ---------- a) 确认任务与来源事件共享 freshUntil（端到端） ----------
test('D5c-a 确认任务与来源事件共享同一 freshUntil：任务详情/事件/简报三处读回一致，重复确认不延寿', async () => {
  const text = '明天上午整理会议材料';
  const accepted = acceptRun(store, { actor: ACTOR, text, operationId: 'd5c-decay-confirm-1' });
  assert.equal(accepted.ok, true, '造草案应成功：' + JSON.stringify(accepted));
  const source = accepted.draft.evidence;
  assert.equal(typeof source.freshUntil, 'string', '来源证据应带 freshUntil 字段');
  assert.ok(Number.isFinite(Date.parse(source.freshUntil)), 'freshUntil 应为可解析的 ISO 时间：' + source.freshUntil);
  assert.equal(
    source.freshUntil,
    new Date(Date.parse(source.occurredAt) + EVIDENCE_TTL_MS).toISOString(),
    '任务 freshUntil 应由来源 occurredAt + EVIDENCE_TTL 派生（与来源一致）',
  );

  // 真实确认入口（POST /api/tomorrow/plan/confirm）：任务成功 + 来源事件落库
  const confirmed = await call(await confirmRoute.POST(request('POST', '/api/tomorrow/plan/confirm', {
    runId: accepted.run.id, draftVersion: accepted.draftVersion, decision: 'approved',
  })));
  assert.equal(confirmed.status, 200, '确认应成功：' + JSON.stringify(confirmed.body));
  const taskId = confirmed.body.taskId;
  assert.ok(taskId, '确认应返回 taskId');
  assert.equal(confirmed.body.task.result.freshUntil, source.freshUntil, '确认任务成果的 freshUntil 必须与冻结草案来源一致');
  assert.equal(confirmed.body.run.draft.evidence.freshUntil, source.freshUntil, '确认不得改写冻结草案证据的 freshUntil');

  // 读回 1：任务详情（GET → tasks/[taskId] → projectTask 投影）
  const detail = await call(await taskDetailRoute.GET(
    request('GET', '/api/tomorrow/tasks/' + taskId),
    { params: Promise.resolve({ taskId }) },
  ));
  assert.equal(detail.status, 200, '任务详情应可读：' + JSON.stringify(detail.body));
  assert.equal(detail.body.task.executionStatus, 'succeeded');
  assert.equal(detail.body.task.freshUntil, source.freshUntil, '任务详情读回应带 freshUntil 且与来源一致');

  // 读回 2：来源事件（照见事件读口）
  const planEvents = () => listEventsFor(ACTOR, { feedbackIds: '[]' }).filter((event) => event.channel === 'plan');
  const events = planEvents();
  assert.equal(events.length, 1, '确认应写出一条 plan 来源事件（实际=' + events.length + '）');
  const event = events[0];
  assert.equal(event.freshUntil, source.freshUntil, '来源事件与确认任务共享同一 freshUntil');
  const row = db.prepare('SELECT fresh_until FROM tomorrow_events WHERE event_id = ?').get(event.event_id);
  assert.equal(row.fresh_until, source.freshUntil, '库列 fresh_until 与事件读口一致');

  // 读回 3：简报出处（briefOf.source.freshUntil）
  assert.equal(briefOf(store.tasks.get(taskId)).source.freshUntil, source.freshUntil, '简报出处应带同一 freshUntil');

  // 自然衰减：重复确认（幂等）不得刷新/延长时效
  const again = await call(await confirmRoute.POST(request('POST', '/api/tomorrow/plan/confirm', {
    runId: accepted.run.id, draftVersion: accepted.draftVersion, decision: 'approved',
  })));
  assert.equal(again.status, 200, '重复确认应幂等成功：' + JSON.stringify(again.body));
  const persisted = store.tasks.get(taskId);
  assert.equal(persisted.result.freshUntil, source.freshUntil, '重复确认不得刷新任务成果的 freshUntil');
  assert.ok(
    planEvents().every((e) => e.freshUntil === source.freshUntil),
    '重复确认不得延长来源事件的新鲜度（自然衰减只减不增）',
  );
});

// ---------- a2) 录入带显式/派生时效的事件 → 读回与来源一致 ----------
// 缺省口径（实现与 hot.test「天然衰减采用观察时间」一致）：freshUntil = recordedAt（观察时刻）+ TTL。
test('D5c-a2 录入带时效的事件：显式 freshUntil 原样读回；缺省按记录时刻 + TTL 派生', () => {
  const actor = 'd5c-a2';
  const occurredAt = '2026-11-30T08:00:00.000Z';
  const recordedAt = '2026-11-30T09:00:00.000Z'; // 观察时刻，与 occurredAt 区分
  const explicit = '2026-12-05T00:00:00.000Z'; // 晚于默认 TTL，证明来源字段优先
  const timed = recordEvent({ actor, channel: 'insight', occurredAt, recordedAt, text: '显式时效的观察', tags: { T1: { value: '显式时效' } }, freshUntil: explicit });
  const derived = recordEvent({ actor, channel: 'insight', occurredAt, recordedAt, text: '只给发生时间的观察', tags: { T1: { value: '派生时效' } } });
  assert.equal(timed.ok, true, '带显式时效的事件应写入成功：' + JSON.stringify(timed));
  assert.equal(derived.ok, true, '只给发生时间的事件应写入成功：' + JSON.stringify(derived));

  const events = listEventsFor(actor, { feedbackIds: '[]' });
  const byText = (text) => events.find((event) => event.text === text);
  const explicitEvent = byText('显式时效的观察');
  const derivedEvent = byText('只给发生时间的观察');
  assert.ok(explicitEvent && derivedEvent, '两条事件都应可读回：' + JSON.stringify(events.map((e) => e.text)));
  assert.equal(explicitEvent.freshUntil, explicit, '显式 freshUntil 必须原样保留（来源自述优先于默认 TTL）');
  assert.equal(
    derivedEvent.freshUntil,
    new Date(Date.parse(recordedAt) + EVIDENCE_TTL_MS).toISOString(),
    '缺省 freshUntil = recordedAt（观察时刻）+ EVIDENCE_TTL',
  );
  for (const event of [explicitEvent, derivedEvent]) {
    const row = db.prepare('SELECT fresh_until FROM tomorrow_events WHERE event_id = ?').get(event.event_id);
    assert.equal(row.fresh_until, event.freshUntil, '库列 fresh_until 与事件读口一致：' + event.text);
  }
  assert.ok(Date.parse(explicitEvent.freshUntil) > Date.parse(derivedEvent.freshUntil), '显式时效晚于默认 TTL，证明来源字段未被默认值覆盖');
});

// ---------- b) 照见：全过期依据在截取前降排（否则新鲜候选会被 slice(10) 截掉） ----------
const eventOf = (id, topic, freshUntil, at) => ({
  event_id: id, identity_key: id + '|', topicKey: topic, channel: 'memory', depth: 'shallow',
  occurred_at: at, recorded_at: at, freshUntil,
});

test('D5c-b 照见：全过期依据的候选在 slice(10) 前降排，新鲜依据候选不被截掉（过期只降级不丢弃）', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = new Date(now - 60 * 60 * 1000).toISOString();
  const expired = new Date(now - 60 * 1000).toISOString();
  const fresh = new Date(now + 60 * 1000).toISOString();
  const events = [];
  // 规则产生顺序：11 个全过期主题在前（候选 1..11），1 个新鲜主题最后（候选 12，未降排时会被截掉）
  for (let topic = 0; topic < 11; topic += 1) {
    for (let index = 0; index < 3; index += 1) {
      events.push(eventOf('old-' + topic + '-' + index, '旧主题' + topic, expired, at));
    }
  }
  for (let index = 0; index < 3; index += 1) {
    events.push(eventOf('fresh-11-' + index, '新主题11', fresh, at));
  }

  const out = findCandidates({ events, actor: 'd5c-b', now });
  assert.equal(out.length, 10, '照见候选上限 10 条不变（实际=' + out.length + '）');
  const freshIndex = out.findIndex((candidate) => candidate.text.includes('新主题11'));
  assert.equal(
    freshIndex, 0,
    '新鲜依据候选应升到首位（未降排时它是第 12 个候选、会被 slice(10) 截掉）；实际顺序=' + out.map((c) => c.text).join(' | '),
  );
  const expiryById = new Map(events.map((event) => [event.event_id, Date.parse(event.freshUntil)]));
  const isExpiredOnly = (candidate) => candidate.basis.length > 0 && candidate.basis.every((id) => expiryById.get(id) <= now);
  assert.ok(out.slice(1).every(isExpiredOnly), '降排后的全过期候选应集中在列表尾部，不与新鲜候选混排');
  assert.equal(out.filter((candidate) => candidate.text.includes('新主题11')).length, 1, '新鲜候选只出现一次');
  assert.ok(out.some((candidate) => candidate.text.includes('旧主题0')), '过期候选只降级、不丢弃');
});

test('D5c-b2 照见降排只针对「全部依据过期」：混合新旧依据与未知时效保持当前层、只降排不丢弃', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = new Date(now - 60 * 60 * 1000).toISOString();
  const expired = new Date(now - 60 * 1000).toISOString();
  const fresh = new Date(now + 60 * 1000).toISOString();
  const events = [];
  const addTopic = (prefix, title, expiries) => {
    for (const [index, expiry] of expiries.entries()) events.push(eventOf(prefix + '-' + index, title, expiry, at));
  };
  addTopic('mix', '混合主题', [expired, expired, fresh]); // 含一条新依据 → 当前
  addTopic('fre', '全新主题', [fresh, fresh, fresh]);
  addTopic('unk', '未知时效主题', [null, null, null]);    // 历史事件无时效字段 → 不当作过期
  addTopic('exp', '全过期主题', [expired, expired, expired]);

  const out = findCandidates({ events, actor: 'd5c-b2', now });
  const indexOf = (title) => out.findIndex((candidate) => candidate.text.includes(title));
  assert.ok(indexOf('混合主题') >= 0 && indexOf('全新主题') >= 0 && indexOf('未知时效主题') >= 0 && indexOf('全过期主题') >= 0,
    '四类候选都应返回（降排≠丢弃）：' + JSON.stringify(out.map((c) => c.text)));
  assert.ok(indexOf('混合主题') < indexOf('全过期主题'), '混合新旧依据的候选不降排');
  assert.ok(indexOf('全新主题') < indexOf('全过期主题'), '全新依据候选在当前层');
  assert.ok(indexOf('未知时效主题') < indexOf('全过期主题'), '历史无时效字段的候选保持可入选（不因缺字段被当成过期）');
  assert.deepEqual(
    [indexOf('混合主题'), indexOf('全新主题'), indexOf('未知时效主题')].sort((a, b) => a - b), [0, 1, 2],
    '当前层保持规则产生顺序',
  );
});

// ---------- c) 已保存候选随时钟（注入 now）自然降排，降排先于 limit ----------
test('D5c-c 已保存的照见候选随时钟自然降排：同一候选排序变化、降排先于 limit、全过期仍保留', () => {
  const actor = 'd5c-c';
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = new Date(now).toISOString();
  const insert = db.prepare(
    'INSERT INTO tomorrow_events (event_id, actor, identity_key, channel, occurred_at, recorded_at, depth, fresh_until) VALUES (?,?,?,?,?,?,?,?)',
  );
  insert.run('c-evt-soon', actor, '主题|', 'memory', at, at, 'shallow', new Date(now + 1 * 3600000).toISOString());
  insert.run('c-evt-late', actor, '主题|', 'memory', at, at, 'shallow', new Date(now + 3 * 3600000).toISOString());

  const candidates = [
    { candidateId: 'cand-late', kind: 'change', category: 'achieve', text: '只有晚到期依据', basis: ['c-evt-late'] },
    { candidateId: 'cand-soon', kind: 'change', category: 'achieve', text: '只有早到期依据', basis: ['c-evt-soon'] },
    { candidateId: 'cand-mixed', kind: 'change', category: 'achieve', text: '新旧混合依据', basis: ['c-evt-soon', 'c-evt-late'] },
  ];
  const saved = saveCandidates({ actor, candidates, feedbackIds: '[]' });
  assert.equal(saved.ok, true, '保存照见候选应成功：' + JSON.stringify(saved));
  assert.equal(saved.saved, 3, '三条候选都应落库（实际=' + saved.saved + '）');
  const stamp = (candidateId, atMs) => db.prepare('UPDATE insight_candidates SET created_at = ? WHERE candidate_id = ? AND actor = ?')
    .run(new Date(atMs).toISOString(), candidateId, actor);
  stamp('cand-late', now + 10000);
  stamp('cand-soon', now + 20000);
  stamp('cand-mixed', now + 30000);

  const order = (time, limit = 10) => listPending({ actor, now: time, limit, feedbackIds: '[]' }).map((candidate) => candidate.candidateId);
  const expiredOf = (time) => Object.fromEntries(listPending({ actor, now: time, feedbackIds: '[]' }).map((candidate) => [candidate.candidateId, candidate.evidenceExpired]));

  // 时钟 0（now）：三条依据都未到期 → 按 created_at 新→旧
  assert.deepEqual(order(now), ['cand-mixed', 'cand-soon', 'cand-late'], '未过期时按创建时间排序');
  assert.deepEqual(expiredOf(now), { 'cand-mixed': false, 'cand-soon': false, 'cand-late': false }, '未过期候选不应标记 evidenceExpired');

  // 时钟 +2h：cand-soon 依据过期 → 同一候选降排；cand-mixed 仍有一条新依据 → 不降
  assert.deepEqual(order(now + 2 * 3600000), ['cand-mixed', 'cand-late', 'cand-soon'], '时钟推进后同一候选降排到尾部');
  assert.deepEqual(expiredOf(now + 2 * 3600000), { 'cand-mixed': false, 'cand-late': false, 'cand-soon': true }, '全过期才标记 evidenceExpired');

  // 降排先于 limit：limit=2 时被降掉的过期候选不得占用展示位
  assert.deepEqual(order(now + 2 * 3600000, 2), ['cand-mixed', 'cand-late'], '降排发生在 limit 截取之前');

  // 时钟 +4h：全部依据过期 → 只降级、不丢弃；顺序回到 created_at 新→旧
  assert.deepEqual(order(now + 4 * 3600000), ['cand-mixed', 'cand-soon', 'cand-late'], '全过期后候选仍保留（降级≠删除）');
  assert.deepEqual(expiredOf(now + 4 * 3600000), { 'cand-mixed': true, 'cand-soon': true, 'cand-late': true }, '全部依据过期后逐条标记');

  // actor 隔离：别的 actor 读不到这些候选
  assert.deepEqual(listPending({ actor: 'd5c-c-other', now, feedbackIds: '[]' }), [], '候选读取按 actor 隔离');
});

// ---------- d) 照见热度端点：过期组降排、真实次数保真、时钟推进后降排 ----------
test('D5c-d 照见热度：全过期组降排但保留真实次数，时钟推进后由首位降排；未知时效不降排', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = new Date(now - 60 * 60 * 1000).toISOString();
  const past = new Date(now - 60 * 1000).toISOString();
  const future = new Date(now + 60 * 1000).toISOString();
  const hotEvent = (topic, freshUntil, observationCount) => ({
    identity_key: topic + '|', occurred_at: at, recorded_at: at, observation_count: observationCount, freshUntil,
  });
  const events = [hotEvent('旧事', past, 3), hotEvent('新鲜事', future, 1), hotEvent('历史未知', null, 2)];

  const first = hotOf(events, { now });
  assert.equal(first.object, 'insight-hot', '照见热度 object 不变');
  assert.deepEqual(first.items.map((item) => item.key), ['历史未知', '新鲜事', '旧事'],
    '全过期组（次数 3）应排到新鲜组之后；未知时效组不降排。实际=' + JSON.stringify(first.items));
  const staleGroup = first.items.find((item) => item.key === '旧事');
  assert.equal(staleGroup.count, 3, '降排不得篡改真实次数（仍显示观察 3 次）');
  assert.equal(staleGroup.observationCount, 3);
  assert.equal(staleGroup.text, '最近 7 天出现 3 次', '聚合文案仍按真实次数');

  // 时钟推进：新鲜组也过期 → 同一组由第 2 位降到末位
  const later = hotOf(events, { now: now + 2 * 60 * 1000 });
  assert.deepEqual(later.items.map((item) => item.key), ['历史未知', '旧事', '新鲜事'],
    '时钟推进后原先的新鲜组也过期并降排。实际=' + JSON.stringify(later.items));
  assert.equal(later.items.find((item) => item.key === '新鲜事').count, 1, '降排不篡改新鲜组的真实次数');
});
