// P1 复盘/统计（2026-12-12）：读模型（L3）+ 报告快照存储（L3）验收 —— 业务日归一、owner 隔离、
// 习惯域跨分支兼容（表存在/不存在）、migration 055 + down、同周期 upsert 与修剪。
// 隔离：STORE_DATA_DIR / 记忆 / 日历路径全部指向 mkdtemp，不碰主仓数据；不启动 HTTP、不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-store-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
});
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });

const { ensureSqlite } = await import('../../store/sqlite.js');
const { createMemoryStore } = await import('../memory.js');
const { storeForOwner } = await import('../authn/ownerStore.js');
const { businessDayOf, hasTable, readHabits, readOwnerFacts } = await import('./read.js');
const store = await import('./store.js');

const OWNER = 'demo-operator';
const NOW = Date.parse('2026-12-10T12:00:00+08:00');
const db = () => ensureSqlite();

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function dayOf(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

test('migration 055：表存在且形状正确（唯一键 + 索引）；down 文件存在且 DROP 表', () => {
  assert.equal(hasTable(db(), 'tomorrow_review_reports'), true);
  const sql = db().prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tomorrow_review_reports'").get().sql;
  assert.match(sql, /UNIQUE \(owner_id, kind, period_start\)/);
  assert.match(sql, /kind TEXT NOT NULL CHECK \(kind IN \('week', 'month'\)\)/);
  const index = db().prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name='idx_tomorrow_review_reports_owner'").get();
  assert.equal(index.n, 1);
  const downFile = path.join(ROOT, 'server', 'data', 'migrations', 'down', '055_review_reports.down.sql');
  assert.equal(fs.existsSync(downFile), true);
  const down = fs.readFileSync(downFile, 'utf8');
  assert.match(down, /DROP TABLE IF EXISTS tomorrow_review_reports/);
  assert.match(down, /DROP INDEX IF EXISTS idx_tomorrow_review_reports_owner/);
  // down 不得放在迁移根目录（否则会被迁移器当正向迁移执行）
  assert.equal(fs.existsSync(path.join(ROOT, 'server', 'data', 'migrations', '055_review_reports.down.sql')), false);
});

test('业务日归一：epoch ms 与 ISO 都按 Asia/Shanghai 折日；周五 00:00(+08) 不折成 UTC 周四；非法 → null', () => {
  assert.equal(businessDayOf(Date.parse('2026-12-10T23:30:00+08:00')), '2026-12-10');
  assert.equal(businessDayOf(Date.parse('2026-12-10T16:30:00Z')), '2026-12-11'); // UTC 12-10 16:30 = 北京 12-11 00:30
  assert.equal(businessDayOf('2026-12-10T23:30:00+08:00'), '2026-12-10');
  assert.equal(businessDayOf('not-a-date'), null);
  assert.equal(businessDayOf(null), null);
  assert.equal(businessDayOf(undefined), null);
  assert.equal(businessDayOf(''), null);
});

test('习惯域已接入（P1 习惯合并后）：available:true / 空数据不臆造 0 打卡', () => {
  const result = readHabits(OWNER, 'Asia/Shanghai');
  assert.equal(result.available, true);
  assert.deepEqual(result.habits, []);
  assert.deepEqual(result.checkins, []);
});

test('习惯域已接入（跨分支兼容）：只读本 owner 的习惯与打卡，频率归一；表删掉后回到 unavailable', () => {
  // 模拟并行分支 feature/p1-habits-goals 的 054 迁移落地（本分支不建这两张表，只在测试里造）
  db().exec(`CREATE TABLE IF NOT EXISTS tomorrow_habits (habit_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, freq TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  db().exec(`CREATE TABLE IF NOT EXISTS tomorrow_habit_checkins (habit_id TEXT NOT NULL, owner_id TEXT NOT NULL, day TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (habit_id, day))`);
  try {
    const insertHabit = db().prepare('INSERT INTO tomorrow_habits VALUES (?,?,?,?,?,?)');
    insertHabit.run('habit-a', OWNER, '早起', 'daily', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z');
    insertHabit.run('habit-b', OWNER, '健身', 'weekly', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z');
    insertHabit.run('habit-x', 'someone-else', '别人的习惯', 'daily', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z');
    const insertCheckin = db().prepare('INSERT INTO tomorrow_habit_checkins VALUES (?,?,?,?)');
    insertCheckin.run('habit-a', OWNER, '2026-12-07', '2026-12-07T09:00:00.000Z');
    insertCheckin.run('habit-a', OWNER, '2026-12-09', '2026-12-09T09:00:00.000Z');
    insertCheckin.run('habit-x', 'someone-else', '2026-12-07', '2026-12-07T09:00:00.000Z');
    const result = readHabits(OWNER, 'Asia/Shanghai');
    assert.equal(result.available, true);
    assert.deepEqual(result.habits.map((h) => h.id).sort(), ['habit-a', 'habit-b']);
    assert.equal(result.habits.find((h) => h.id === 'habit-b').freq, 'weekly');
    assert.deepEqual(result.checkins.map((c) => c.habitId + ':' + c.day).sort(), ['habit-a:2026-12-07', 'habit-a:2026-12-09']);
  } finally {
    db().exec('DROP TABLE IF EXISTS tomorrow_habit_checkins');
    db().exec('DROP TABLE IF EXISTS tomorrow_habits');
  }
  assert.equal(readHabits(OWNER, 'Asia/Shanghai').available, false);
});

test('读模型：注入 reader 时按 owner 归一（任务 created/due/completed、记忆排除禁忌、日程 startAt）', () => {
  const deps = {
    storeForOwner: () => ({
      tasks: {
        list: () => [
          { id: 't1', createdAt: '2026-12-07T02:00:00.000Z', completedAt: '2026-12-08T10:00:00.000Z' },
          { id: 't2', createdAt: '2026-12-09T02:00:00.000Z', dueAt: Date.parse('2026-12-11T12:00:00+08:00') },
        ],
      },
    }),
    memory: {
      profileSnapshot: () => ({
        ok: true,
        state: {
          facts: [
            { createdAt: '2026-12-07T02:00:00.000Z', type: 'fact' },
            { createdAt: '2026-12-07T03:00:00.000Z', type: 'goal' },
            { createdAt: '2026-12-07T04:00:00.000Z', type: 'taboo' }, // 禁忌不算「记忆新增」
            { createdAt: 'bad-date', type: 'fact' }, // 非法时间不计入
          ],
        },
      }),
    },
    calendar: {
      list: ({ actor }) => [{ actor, startAt: '2026-12-10T01:00:00.000Z' }, { actor, startAt: 'bad' }],
    },
    sqlite: () => ({ prepare: () => ({ get: () => undefined }) }), // 习惯域未接入
  };
  const facts = readOwnerFacts({ actor: OWNER, now: NOW, zone: 'Asia/Shanghai', deps });
  assert.deepEqual(facts.tasks, [
    { id: 't1', createdDay: '2026-12-07', dueDay: null, completedDay: '2026-12-08' },
    { id: 't2', createdDay: '2026-12-09', dueDay: '2026-12-11', completedDay: null },
  ]);
  assert.deepEqual(facts.memories, [{ day: '2026-12-07' }, { day: '2026-12-07' }]);
  assert.deepEqual(facts.events, [{ day: '2026-12-10' }]);
  assert.equal(facts.habits, null);
  assert.deepEqual(facts.checkins, []);
  assert.equal(facts.habitDomainAvailable, false);
});

// B4（2026-12-13 DSH）：readEvents 的 SQLite 分支契约——工作台日程（tomorrow_schedule_events）
// 必须计入复盘；只读未删除行（deleted_at IS NULL）；SQLite 故障时旧 calendar.json 仍计（双读互不阻断）。
test('读模型：日程双读——SQLite 工作台日程计入 + 只读未删除 + SQLite 故障时旧日历仍计', () => {
  const fakeSqlite = () => ({
    prepare(sql) {
      if (/sqlite_master/.test(sql)) {
        return { get: (name) => (name === 'tomorrow_schedule_events' ? { name } : undefined) };
      }
      if (/tomorrow_schedule_events/.test(sql)) {
        assert.match(sql, /deleted_at IS NULL/, '只读未删除的日程');
        assert.match(sql, /owner_id IS \?/, 'NULL-safe owner 键（B6）');
        return { all: (key) => (key === OWNER ? [
          { start_at: '2026-12-09T02:00:00.000Z', end_at: null, all_day: 0, repeat_rule: null },
          { start_at: '2026-12-10T02:00:00.000Z', end_at: null, all_day: 0, repeat_rule: null },
        ] : []) };
      }
      throw Error('unexpected sql: ' + sql);
    },
  });
  const deps = {
    storeForOwner: () => ({ tasks: { list: () => [] } }),
    memory: { profileSnapshot: () => ({ ok: true, state: { facts: [] } }) },
    calendar: { list: () => [{ actor: OWNER, startAt: '2026-12-10T01:00:00.000Z' }] },
    sqlite: fakeSqlite,
    authnEnabled: () => true,
  };
  const facts = readOwnerFacts({ actor: OWNER, now: NOW, zone: 'Asia/Shanghai', deps });
  assert.deepEqual(facts.events.map((e) => e.day), ['2026-12-09', '2026-12-10', '2026-12-10'],
    'SQLite 两行 + 旧日历一行都应计入');
  // owner 隔离：fake 对别的 actor 返回空
  const other = readOwnerFacts({ actor: 'other-owner', now: NOW, zone: 'Asia/Shanghai', deps });
  assert.deepEqual(other.events.map((e) => e.day), ['2026-12-10'], '别的 actor 的 SQLite 行不计入（旧日历 mock 仍返回）');
  // SQLite 故障：旧日历仍计，不整段挂
  const facts2 = readOwnerFacts({
    actor: OWNER, now: NOW, zone: 'Asia/Shanghai',
    deps: { ...deps, sqlite: () => { throw Error('sqlite down'); } },
  });
  assert.deepEqual(facts2.events.map((e) => e.day), ['2026-12-10'], 'SQLite 不可用时旧日历照常');
});

// B5+B6（2026-12-13 DSH）：重复日程按 RRULE 展开；demo 模式 owner 键为 NULL（与 eventStore 写侧一致）。
test('读模型：B5 重复日程按 RRULE 展开 + B6 demo 模式 owner 键为 NULL', () => {
  const rows = [{ start_at: '2026-12-07T02:00:00.000Z', end_at: null, all_day: 0, repeat_rule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=2' }];
  let seenKey = 'unset';
  const fake = () => ({
    prepare(sql) {
      if (/sqlite_master/.test(sql)) return { get: (name) => (name === 'tomorrow_schedule_events' ? { name } : undefined) };
      if (/tomorrow_schedule_events/.test(sql)) {
        assert.match(sql, /owner_id IS \?/);
        return { all: (key) => { seenKey = key; return rows; } };
      }
      throw Error('unexpected sql: ' + sql);
    },
  });
  const deps = {
    storeForOwner: () => ({ tasks: { list: () => [] } }),
    memory: { profileSnapshot: () => ({ ok: true, state: { facts: [] } }) },
    calendar: { list: () => [] },
    sqlite: fake,
    authnEnabled: () => false, // demo 模式
  };
  const facts = readOwnerFacts({ actor: OWNER, now: NOW, zone: 'Asia/Shanghai', deps });
  assert.equal(seenKey, null, 'demo 模式 owner 键为 NULL（否则复盘日程恒为 0）');
  assert.deepEqual(facts.events.map((e) => e.day).sort(), ['2026-12-07', '2026-12-14'], '每周一 COUNT=2 应展开为 2 天');
});

test('读模型 fail-closed：记忆读取失败抛出（L4 据此回 503），不静默给空', () => {
  const deps = {
    storeForOwner: () => ({ tasks: { list: () => [] } }),
    memory: { profileSnapshot: () => ({ ok: false, code: 'storage_error' }) },
    calendar: { list: () => [] },
    sqlite: () => ({ prepare: () => ({ get: () => undefined }) }),
  };
  assert.throws(() => readOwnerFacts({ actor: OWNER, now: NOW, zone: 'Asia/Shanghai', deps }), /memory unavailable/);
});

test('读模型（真实 StorePort）：owner 隔离（其他 owner 的任务不出现）+ 真实记忆/日历文件读取', () => {
  const taskStore = storeForOwner(OWNER);
  taskStore.tasks.create({ id: 'real-null-owner', name: '本周完成的任务', createdAt: '2026-12-07T02:00:00.000Z' });
  db().prepare('UPDATE tasks SET completed_at=? WHERE id=?').run('2026-12-08T10:00:00.000Z', 'real-null-owner');
  taskStore.tasks.create({ id: 'real-other-owner', name: '别人的任务', createdAt: '2026-12-07T02:00:00.000Z', ownerId: 'other-owner' });
  const memory = createMemoryStore({ filePath: process.env.TOMORROW_MEMORY_PATH, now: () => Date.parse('2026-12-09T02:00:00+08:00') });
  memory.save(OWNER, { text: '我喜欢早上跑步', scope: 'global' });
  memory.save('other-owner', { text: '别人的记忆', scope: 'global' });
  fs.writeFileSync(process.env.TOMORROW_CALENDAR_PATH, JSON.stringify({
    version: 1,
    entries: [
      { id: 'cal-1', actor: OWNER, title: '周会', startAt: '2026-12-10T01:00:00.000Z', allDay: false, createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'cal-2', actor: 'other-owner', title: '别人的会', startAt: '2026-12-10T02:00:00.000Z', allDay: false, createdAt: '2026-12-01T00:00:00.000Z' },
    ],
  }), 'utf8');
  const facts = readOwnerFacts({ actor: OWNER, now: NOW, zone: 'Asia/Shanghai' });
  const taskIds = facts.tasks.map((t) => t.id);
  assert.ok(taskIds.includes('real-null-owner'));
  assert.ok(!taskIds.includes('real-other-owner'), '其他 owner 的任务不能进我的复盘');
  assert.deepEqual(facts.memories.map((m) => m.day), ['2026-12-09']);
  assert.deepEqual(facts.events.map((e) => e.day), ['2026-12-10']);
});

test('报告存储：落库/读回（stats 快照 + 正文 + 审计字段），格式错误显式拒绝', () => {
  const saved = store.saveReviewReport({
    ownerId: OWNER,
    kind: 'week',
    periodStart: '2026-12-07',
    periodEnd: '2026-12-13',
    stats: { period: { startDay: '2026-12-07' }, scorecard: { taskCompletion: { done: 2, total: 3, rate: 0.6667 } } },
    text: '## 本周复盘\n- 任务完成率：67%',
    source: 'rule',
    model: null,
    promptVersion: 'files.weekly_review@1.0.0',
    now: NOW,
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.report.ownerId, OWNER);
  assert.equal(saved.report.kind, 'week');
  assert.equal(saved.report.text, '## 本周复盘\n- 任务完成率：67%');
  assert.equal(saved.report.stats.scorecard.taskCompletion.done, 2);
  assert.equal(saved.report.promptVersion, 'files.weekly_review@1.0.0');
  const read = store.getReviewReport({ ownerId: OWNER, kind: 'week', periodStart: '2026-12-07' });
  assert.equal(read.ok, true);
  assert.equal(read.report.reportId, saved.report.reportId);
  assert.equal(store.getReviewReport({ ownerId: 'other-owner', kind: 'week', periodStart: '2026-12-07' }).report, null);

  for (const bad of [
    { ownerId: '', kind: 'week', periodStart: '2026-12-07', periodEnd: '2026-12-13', text: 'x', source: 'rule' },
    { ownerId: OWNER, kind: 'year', periodStart: '2026-12-07', periodEnd: '2026-12-13', text: 'x', source: 'rule' },
    { ownerId: OWNER, kind: 'week', periodStart: '2026-12-13', periodEnd: '2026-12-07', text: 'x', source: 'rule' },
    { ownerId: OWNER, kind: 'week', periodStart: '2026-12-07', periodEnd: '2026-12-13', text: '', source: 'rule' },
    { ownerId: OWNER, kind: 'week', periodStart: '2026-12-07', periodEnd: '2026-12-13', text: 'x', source: 'magic' },
  ]) {
    const r = store.saveReviewReport(bad);
    assert.equal(r.ok, false, JSON.stringify(bad) + ' 必须被拒绝');
    assert.equal(r.code, 'review.invalid_input');
  }
});

test('同周期重生成 = upsert（仍是一行，report_id 不变，正文更新）；不同周期分开存', () => {
  const first = store.saveReviewReport({ ownerId: OWNER, kind: 'month', periodStart: '2026-11-01', periodEnd: '2026-11-30', stats: {}, text: 'v1', source: 'rule', now: NOW });
  assert.equal(first.ok, true);
  const second = store.saveReviewReport({ ownerId: OWNER, kind: 'month', periodStart: '2026-11-01', periodEnd: '2026-11-30', stats: {}, text: 'v2', source: 'model', model: 'fake', now: NOW + 1000 });
  assert.equal(second.ok, true);
  assert.equal(second.report.reportId, first.report.reportId);
  assert.equal(second.report.text, 'v2');
  assert.equal(second.report.source, 'model');
  const rows = db().prepare("SELECT count(*) AS n FROM tomorrow_review_reports WHERE owner_id=? AND kind='month'").get(OWNER);
  assert.equal(rows.n, 1);
  store.saveReviewReport({ ownerId: OWNER, kind: 'month', periodStart: '2026-12-01', periodEnd: '2026-12-31', stats: {}, text: 'dec', source: 'rule', now: NOW });
  assert.equal(store.latestReviewReport({ ownerId: OWNER, kind: 'month' }).report.periodStart, '2026-12-01');
});

test('修剪：每个 owner 每种周期只留最近 24 份（旧的删掉，不无限增长）', () => {
  // 造 26 个周周期（2026 年第 1 周起），每次 upsert；最后只应剩 24 行且包含最新
  const start = Date.parse('2026-01-05T00:00:00+08:00');
  const dayOfMs = (ms) => dayOf(new Date(ms).toISOString());
  for (let i = 0; i < 26; i += 1) {
    const periodStart = dayOfMs(start + i * 7 * 864e5);
    const periodEnd = dayOfMs(start + (i * 7 + 6) * 864e5);
    const saved = store.saveReviewReport({
      ownerId: OWNER, kind: 'week', periodStart, periodEnd, stats: {}, text: 'W' + i, source: 'rule', now: NOW + i,
    });
    assert.equal(saved.ok, true, 'save ' + i);
  }
  const count = db().prepare("SELECT count(*) AS n FROM tomorrow_review_reports WHERE owner_id=? AND kind='week'").get(OWNER).n;
  assert.equal(count, 24);
  const rows = db().prepare("SELECT period_start FROM tomorrow_review_reports WHERE owner_id=? AND kind='week' ORDER BY period_start ASC").all(OWNER);
  assert.ok(!rows.some((row) => row.period_start === '2026-01-05'), '最早的两份应被修剪');
  assert.ok(rows.some((row) => row.period_start === dayOfMs(start + 25 * 7 * 864e5)), '最新一份必须保留');
});
