// P1 复盘/统计（2026-12-12）：HTTP 入口验收 —— 周/月统计、生成周报、开关、鉴权、owner 隔离、
// 习惯域跨分支兼容、stale 判定、迁移 055。
// 隔离：STORE_DATA_DIR / 记忆 / 日历全部指向 mkdtemp；不启动 HTTP 服务、不联网、不调真实模型。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-api-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'review-api-test-secret',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_SESSION: '1',
  TOMORROW_DEMO_ACTOR: 'demo-operator',
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
  TOMORROW_REVIEW_STATS: '1',
  REAL_MODEL_ENABLED: '0',
  SCHEDULER_ENABLED: '0',
});
delete process.env.DEEPSEEK_API_KEY;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const candidate of [base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const auth = await import('../../p5/auth.js');
const { storeForOwner } = await import('../authn/ownerStore.js');
const { createMemoryStore } = await import('../memory.js');
const { ensureSqlite } = await import('../../store/sqlite.js');
const weekly = await import('../../../app/api/tomorrow/stats/weekly/route.js');
const monthly = await import('../../../app/api/tomorrow/stats/monthly/route.js');
const review = await import('../../../app/api/tomorrow/review/route.js');

const OWNER = 'demo-operator';
const TOKEN = auth.issueSession(OWNER);
const OTHER_TOKEN = auth.issueSession('someone-else');
// 2026-12-10 周四 → 周窗口 12-07 ~ 12-13；月窗口 2026-12-01 ~ 2026-12-31
const NOW = Date.parse('2026-12-10T12:00:00+08:00');
const WEEK = '2026-12-07';
const NEXT_NOW = Date.parse('2026-12-15T12:00:00+08:00'); // 下周二 → 12-14 ~ 12-20

const db = () => ensureSqlite();
const ownerStore = storeForOwner(OWNER);

function request(method, url, { body, token = TOKEN } = {}) {
  const hasBody = body !== undefined;
  return new Request('http://local' + url, {
    method,
    headers: {
      ...(token ? { 'x-p5-session': token } : {}),
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
    },
    body: hasBody ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
}

async function call(handler, req) {
  const response = await handler(req);
  return { status: response.status, body: await response.json() };
}

const getWeekly = (now = NOW, token = TOKEN) => call(weekly.GET, request('GET', '/api/tomorrow/stats/weekly?now=' + now, { token }));
const getMonthly = (now = NOW, token = TOKEN) => call(monthly.GET, request('GET', '/api/tomorrow/stats/monthly?now=' + now, { token }));
const postReview = (body) => call(review.POST, request('POST', '/api/tomorrow/review', { body }));

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function createTask({ id, createdAt, completedAt = null, dueAt = null, ownerId = null }) {
  ownerStore.tasks.create({ id, name: '任务 ' + id, createdAt, ownerId, dueAt });
  if (completedAt) db().prepare('UPDATE tasks SET completed_at=? WHERE id=?').run(completedAt, id);
}

function createFact({ text, createdAt, type = 'fact', actor = OWNER }) {
  const memory = createMemoryStore({ filePath: process.env.TOMORROW_MEMORY_PATH, now: () => Date.parse(createdAt) });
  const result = memory.save(actor, { text, scope: 'global', ...(type !== 'fact' ? { type } : {}) });
  assert.equal(result.ok, true, 'seed memory failed: ' + JSON.stringify(result));
}

function writeCalendar(entries) {
  fs.writeFileSync(process.env.TOMORROW_CALENDAR_PATH, JSON.stringify({ version: 1, entries }), 'utf8');
}

function seedReviewData() {
  createTask({ id: 't-done-1', createdAt: '2026-12-07T02:00:00.000Z', completedAt: '2026-12-08T10:00:00.000Z' });
  createTask({ id: 't-open-1', createdAt: '2026-12-09T02:00:00.000Z' });
  createTask({ id: 't-done-early', createdAt: '2026-11-20T02:00:00.000Z', completedAt: '2026-12-09T10:00:00.000Z' });
  createTask({ id: 't-other-owner', createdAt: '2026-12-07T02:00:00.000Z', ownerId: 'other-owner' });
  createTask({ id: 't-prev-week', createdAt: '2026-11-30T02:00:00.000Z', completedAt: '2026-12-01T10:00:00.000Z' });
  createFact({ text: '我喜欢早上跑步', createdAt: '2026-12-07T02:00:00.000Z' });
  createFact({ text: '我最近在学做饭', createdAt: '2026-12-09T02:00:00.000Z' });
  createFact({ text: '别在晚上提醒我工作', createdAt: '2026-12-08T02:00:00.000Z', type: 'taboo' });
  createFact({ text: '别人的记忆', createdAt: '2026-12-08T02:00:00.000Z', actor: 'other-owner' });
  writeCalendar([
    { id: 'cal-1', actor: OWNER, title: '周会', startAt: '2026-12-07T01:00:00.000Z', allDay: false, createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'cal-2', actor: OWNER, title: '评审', startAt: '2026-12-11T02:00:00.000Z', allDay: false, createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'cal-out', actor: OWNER, title: '下周的事', startAt: '2026-12-20T02:00:00.000Z', allDay: false, createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'cal-other', actor: 'other-owner', title: '别人的会', startAt: '2026-12-08T02:00:00.000Z', allDay: false, createdAt: '2026-12-01T00:00:00.000Z' },
  ]);
}

test('鉴权：无会话 401；会话 actor 非预期 403；不发假数据', async () => {
  const none = await call(weekly.GET, request('GET', '/api/tomorrow/stats/weekly', { token: null }));
  assert.equal(none.status, 401);
  assert.equal(none.body.object, 'error');
  const foreign = await getWeekly(NOW, OTHER_TOKEN);
  assert.equal(foreign.status, 403);
  const postNone = await call(review.POST, request('POST', '/api/tomorrow/review', { token: null, body: { kind: 'week' } }));
  assert.equal(postNone.status, 401);
});

test('开关：TOMORROW_REVIEW_STATS=0 → 三个端点全 404 review.disabled（库不读不写）；恢复 1 后可用', async () => {
  process.env.TOMORROW_REVIEW_STATS = '0';
  try {
    for (const result of [await getWeekly(), await getMonthly(), await postReview({ kind: 'week' })]) {
      assert.equal(result.status, 404);
      assert.equal(result.body.object, 'error');
      assert.equal(result.body.code, 'review.disabled');
    }
  } finally {
    process.env.TOMORROW_REVIEW_STATS = '1';
  }
  assert.equal((await getWeekly()).status, 200);
});

test('GET weekly：四指标 + 7 天热力图 + 8 周趋势；口径固定（任务 2/3、记忆 2、日程 2、习惯未接入）', async () => {
  seedReviewData();
  const result = await getWeekly();
  assert.equal(result.status, 200);
  const body = result.body;
  assert.equal(body.object, 'tomorrow-review-stats');
  assert.equal(body.schemaVersion, 'review-stats/1');
  assert.equal(body.kind, 'week');
  assert.deepEqual(body.period, { startDay: '2026-12-07', endDay: '2026-12-13', label: '2026-12-07 ~ 2026-12-13', days: 7 });
  assert.deepEqual(body.scorecard.taskCompletion, { done: 2, total: 3, rate: 0.6667 });
  assert.deepEqual(body.scorecard.habitCheckin, { available: true, habits: 0, checked: 0, expected: 0, rate: null });
  assert.deepEqual(body.scorecard.scheduleCount, { count: 2 });
  assert.deepEqual(body.scorecard.memoryAdded, { count: 2 });
  assert.equal(body.heatmap.length, 7);
  assert.deepEqual(body.heatmap.map((row) => row.day), body.period.label.split(' ~ ')[0] === '2026-12-07'
    ? ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'] : []);
  assert.equal(body.trend.length, 8);
  assert.equal(body.trend[7].current, true);
  assert.equal(body.trend[7].taskRate, 0.6667);
  assert.equal(body.report, null);
  assert.equal(body.empty, false);
  assert.equal(body.habitDomainAvailable, true);
  assert.equal(body.generatedAt, new Date(NOW).toISOString());
});

test('GET monthly：自然月窗口（12-01 ~ 12-31、31 天）+ 6 个月趋势，口径与周一致', async () => {
  const result = await getMonthly();
  assert.equal(result.status, 200);
  const body = result.body;
  assert.equal(body.kind, 'month');
  assert.deepEqual(body.period, { startDay: '2026-12-01', endDay: '2026-12-31', label: '2026-12-01 ~ 2026-12-31', days: 31 });
  assert.equal(body.heatmap.length, 31);
  assert.equal(body.trend.length, 6);
  assert.equal(body.trend[5].current, true);
  // 12 月内：t-done-1（12-08 完成）、t-done-early（12-09 完成）、t-prev-week（12-01 完成）→ done 3；
  // 另有 t-open-1（12-09 创建未完成）→ 涉及 4。
  assert.deepEqual(body.scorecard.taskCompletion, { done: 3, total: 4, rate: 0.75 });
});

test('给定 now 跨周到下一周：上一周的数据不串进下一周（任务/记忆空态、rate null）', async () => {
  const result = await getWeekly(NEXT_NOW);
  assert.equal(result.status, 200);
  assert.equal(result.body.period.startDay, '2026-12-14');
  assert.equal(result.body.period.endDay, '2026-12-20');
  assert.deepEqual(result.body.scorecard.taskCompletion, { done: 0, total: 0, rate: null });
  assert.deepEqual(result.body.scorecard.habitCheckin, { available: true, habits: 0, checked: 0, expected: 0, rate: null });
  assert.deepEqual(result.body.scorecard.memoryAdded, { count: 0 });
  // 种子日历里有一条 12-20 的日程 → 落在下一周（不是串数据）
  assert.deepEqual(result.body.scorecard.scheduleCount, { count: 1 });
  assert.equal(result.body.empty, false);
});

test('POST /review：生成规则版周报并落库；再次 GET 带 report（stale=false）；同周期不 force 不重复生成', async () => {
  // 跨周日期锚：显式传 now（默认用真实时钟时，12-14 周切换会让夹具落到上周 → flaky）
  const created = await postReview({ kind: 'week', now: NOW });
  assert.equal(created.status, 200);
  assert.equal(created.body.object, 'tomorrow-review-report');
  assert.equal(created.body.kind, 'week');
  assert.equal(created.body.created, true);
  assert.equal(created.body.persisted, true);
  assert.equal(created.body.report.source, 'rule');
  assert.equal(created.body.report.promptVersion, 'files.weekly_review@1.0.0');
  assert.match(created.body.report.text, /## 本周复盘/);
  assert.match(created.body.report.text, /任务完成率：67%/);
  const saved = db().prepare("SELECT count(*) AS n FROM tomorrow_review_reports WHERE owner_id=? AND kind='week'").get(OWNER);
  assert.equal(saved.n, 1);

  const listed = await getWeekly();
  assert.ok(listed.body.report, 'GET 应带最近一份报告');
  assert.equal(listed.body.report.stale, false);
  assert.match(listed.body.report.text, /习惯打卡率/);

  const second = await postReview({ kind: 'week', now: NOW });
  assert.equal(second.status, 200);
  assert.equal(second.body.created, false, '未变化且不 force → 不重复生成');
  assert.equal(second.body.report.text, created.body.report.text);
});

test('stale：本期数据变了 → GET 标记 stale:true；再次生成 → created:true 且正文按新数据重写', async () => {
  createTask({ id: 't-new-done', createdAt: '2026-12-10T02:00:00.000Z', completedAt: '2026-12-10T09:00:00.000Z' });
  const listed = await getWeekly();
  assert.equal(listed.body.report.stale, true);
  assert.equal(listed.body.scorecard.taskCompletion.done, 3);
  assert.equal(listed.body.scorecard.taskCompletion.total, 4);
  const regenerated = await postReview({ kind: 'week', now: NOW });
  assert.equal(regenerated.status, 200);
  assert.equal(regenerated.body.created, true);
  assert.match(regenerated.body.report.text, /完成 3 \/ 涉及 4/);
  assert.equal((await getWeekly()).body.report.stale, false);
});

test('owner 隔离：其他账号的任务/记忆/日程不进我的复盘（加数据前后我的四指标不变）', async () => {
  const before = (await getWeekly()).body.scorecard;
  createTask({ id: 't-other-done', createdAt: '2026-12-10T02:00:00.000Z', completedAt: '2026-12-10T03:00:00.000Z', ownerId: 'someone-else' });
  createFact({ text: '别人今天记的事', createdAt: '2026-12-10T02:00:00.000Z', actor: 'someone-else' });
  const calendar = JSON.parse(fs.readFileSync(process.env.TOMORROW_CALENDAR_PATH, 'utf8'));
  calendar.entries.push({ id: 'cal-new-other', actor: 'someone-else', title: '别人的日程', startAt: '2026-12-10T02:00:00.000Z', allDay: false, createdAt: '2026-12-01T00:00:00.000Z' });
  fs.writeFileSync(process.env.TOMORROW_CALENDAR_PATH, JSON.stringify(calendar), 'utf8');
  const after = (await getWeekly()).body.scorecard;
  assert.deepEqual(after.taskCompletion, before.taskCompletion);
  assert.deepEqual(after.memoryAdded, before.memoryAdded);
  assert.deepEqual(after.scheduleCount, before.scheduleCount);
});

test('习惯域跨分支兼容：表存在 → 打卡率进统计；表不在 → available:false（不臆造 0 次打卡）', async () => {
  db().exec(`CREATE TABLE IF NOT EXISTS tomorrow_habits (habit_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, freq TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  db().exec(`CREATE TABLE IF NOT EXISTS tomorrow_habit_checkins (habit_id TEXT NOT NULL, owner_id TEXT NOT NULL, day TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (habit_id, day))`);
  try {
    db().prepare('INSERT INTO tomorrow_habits VALUES (?,?,?,?,?,?)').run('habit-api-1', OWNER, '早起', 'daily', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z');
    db().prepare('INSERT INTO tomorrow_habit_checkins VALUES (?,?,?,?)').run('habit-api-1', OWNER, '2026-12-07', '2026-12-07T09:00:00.000Z');
    db().prepare('INSERT INTO tomorrow_habit_checkins VALUES (?,?,?,?)').run('habit-api-1', OWNER, '2026-12-09', '2026-12-09T09:00:00.000Z');
    const withHabits = await getWeekly();
    assert.equal(withHabits.body.scorecard.habitCheckin.available, true);
    assert.equal(withHabits.body.scorecard.habitCheckin.expected, 7);
    assert.equal(withHabits.body.scorecard.habitCheckin.checked, 2);
    assert.equal(withHabits.body.scorecard.habitCheckin.rate, 0.2857);
    assert.equal(withHabits.body.habitDomainAvailable, true);
  } finally {
    db().exec('DROP TABLE IF EXISTS tomorrow_habit_checkins');
    db().exec('DROP TABLE IF EXISTS tomorrow_habits');
  }
  const without = await getWeekly();
  assert.deepEqual(without.body.scorecard.habitCheckin, { available: false, habits: 0, checked: 0, expected: 0, rate: null });
});

test('POST 月报：kind=month 生成月报；正文按月措辞；落库 kind=month', async () => {
  const created = await postReview({ kind: 'month', now: NOW });
  assert.equal(created.status, 200);
  assert.equal(created.body.kind, 'month');
  assert.equal(created.body.created, true);
  assert.equal(created.body.report.periodStart, '2026-12-01');
  assert.match(created.body.report.text, /^## 本月复盘 · 2026-12-01 ~ 2026-12-31/);
  assert.match(created.body.report.text, /### 下月计划/);
  const row = db().prepare("SELECT count(*) AS n FROM tomorrow_review_reports WHERE owner_id=? AND kind='month'").get(OWNER);
  assert.equal(row.n, 1);
});

test('POST 入参与体：非法 kind / 非法 now / 未知字段 / 非法 JSON / 非对象体 → 400 统一信封', async () => {
  const badKind = await postReview({ kind: 'year' });
  assert.equal(badKind.status, 400);
  assert.equal(badKind.body.code, 'demo.invalid_input');
  const badNow = await postReview({ kind: 'week', now: -1 });
  assert.equal(badNow.status, 400);
  const unknown = await postReview({ kind: 'week', title: 'x' });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.message, /不支持的字段/);
  const badJson = await call(review.POST, request('POST', '/api/tomorrow/review', { body: '{bad json' }));
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, 'demo.invalid_json');
  const nonObject = await call(review.POST, request('POST', '/api/tomorrow/review', { body: '[]' }));
  assert.equal(nonObject.status, 400);
  assert.equal(nonObject.body.code, 'demo.invalid_input');
  const badForce = await postReview({ kind: 'week', force: 'yes' });
  assert.equal(badForce.status, 400);
});

test('GET 非法 now：400 统一信封（不静默用当前时间）', async () => {
  const result = await call(weekly.GET, request('GET', '/api/tomorrow/stats/weekly?now=nope'));
  assert.equal(result.status, 400);
  assert.equal(result.body.code, 'demo.invalid_input');
  const monthlyBad = await call(monthly.GET, request('GET', '/api/tomorrow/stats/monthly?now=0'));
  assert.equal(monthlyBad.status, 400);
});
