// calendar-unified-source.test.mjs —— task-125（P1-1）日程双轨统一：真实 SQLite + 旧 calendar.json 兼容回归。
//
// 验收重点（不 mock 日程读口；真实 SQLite 迁移、真实 eventStore/application 写链、真实日历/建议/feed/push 读链）：
//   1) 旧 calendar.json（手工旧字段 + 推断 derivedFrom）仍被 /calendar 读取，inferred/derivedFrom 原样保留，
//      不被自动迁移成 SQLite 正式日程，旧文件字节不变；
//   2) SQLite 新建日程 → /api/tomorrow/calendar（application.listCalendar）、今日实时组件真实 pickNext、
//      我的页 N5 真实 fetchCalendar+mapCalItem、建议/灵感 collectOwnerSuggestSignals、feed / pushJudge 的 dayLoad 全部可见；
//   3) 陈旧 CAS 409 不生效；正确改期后所有读口一致迁移到明天；陈旧删除 409；正确软删后所有读口消失（DB 行 deleted_at 非空）；
//   4) owner 隔离：authn 账号模式下 alice/bob 的 SQLite 日程与旧 calendar.json 互不串；
//   5) 重复日程按 RRULE 在“今天/接下来/日负载”看到今天的发生，删除后全部发生消失。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-unified-source-'));
const storeDir = path.join(dir, 'store');
fs.mkdirSync(storeDir, { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: storeDir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'calendar-unified-source-test-secret',
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_DEMO_SESSION: '0',
  TOMORROW_CALENDAR_EVENTS: '1',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_STATE_PATH: path.join(dir, 'feedback.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_RELATIONS_PATH: path.join(dir, 'relations.json'),
  TOMORROW_BRAKE_PATH: path.join(dir, 'brake.json'),
  TOMORROW_WAKE_PATH: path.join(dir, 'wake.json'),
  TOMORROW_CALENDAR_PATH: path.join(storeDir, 'calendar.json'),
  TOMORROW_EXTRACT_PATH: path.join(storeDir, 'extract-pending.json'),
  TOMORROW_WORK_ARTIFACTS_PATH: path.join(storeDir, 'work-artifacts.json'),
  TOMORROW_CONVOS_PATH: path.join(storeDir, 'convos.json'),
  PUSH_JUDGE_DRYRUN: '0',
  SCHEDULER_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;

const { createEventFor, updateEventFor, deleteEventFor, listEventsFor } = await import('./application/scheduleEvents.js');
const { listCalendar } = await import('./application/calendar.js');
const { readUnifiedCalendarEntries, calendarEntries } = await import('../store/calendarEntries.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { deriveCalendarEntries } = await import('./calendarRelation.js');
const { collectOwnerSuggestSignals } = await import('./application/suggestions.js');
const { readJudgedFeed } = await import('./readModels/feed.js');
const { buildPushJudgeContext } = await import('./readModels/pushJudge.js');
const { defaultFeedbackStore } = await import('./feedback.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const H = 3600e3;
const iso = (ms) => new Date(ms).toISOString();
const localToday = new Date();
localToday.setHours(10, 0, 0, 0);
const NOW = localToday.getTime(); // 固定本地 10:00，避免测试跨午夜抖动
const TODAY_EVENT_START = NOW + 4 * H; // 本地今天 14:00
const TODAY_EVENT_END = TODAY_EVENT_START + H;
const TOMORROW_EVENT_START = new Date(localToday.getFullYear(), localToday.getMonth(), localToday.getDate() + 1, 14, 0, 0, 0).getTime();
const TOMORROW_EVENT_END = TOMORROW_EVENT_START + H;

const LEGACY_USER = 'calendar-legacy-user';
const ALICE = 'calendar-alice';
const BOB = 'calendar-bob';
const REPEAT_USER = 'calendar-repeat-user';
const CALENDAR_FILE = process.env.TOMORROW_CALENDAR_PATH;

const liveSource = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-live-widgets.js'), 'utf8');
const memorySource = fs.readFileSync(path.join(ROOT, 'public', 'js', 'tomorrow-memory.js'), 'utf8');
function fnSource(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, '未找到函数定义 ' + name);
  let depth = 0;
  let i = source.indexOf('{', start);
  for (; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') { depth -= 1; if (depth === 0) break; }
  }
  assert.ok(i < source.length, name + ' 大括号不配对');
  return source.slice(start, i + 1);
}

// 真实执行 public/tomorrow-live-widgets.js#pickNext：M.calendar 即 /api/tomorrow/calendar 的响应。
function liveNext(calendarResponse, nowMs) {
  const ctx = vm.createContext({ M: { calendar: calendarResponse, tasks: [] }, now: () => nowMs });
  vm.runInContext(fnSource(liveSource, 'pickNext') + '\n;globalThis.__pickNext = pickNext;', ctx);
  return ctx.__pickNext();
}

// 真实执行 public/js/tomorrow-memory.js#fetchCalendar + mapCalItem：仅替身 DOM 渲染为收集器，验证 N5 “今天桶” 真实取值。
async function n5TodayItems(calendarResponse) {
  const ctx = vm.createContext({
    TomorrowAPI: {
      base: () => 'http://local',
      endpoints: { calendar: '/api/tomorrow/calendar' },
      get: () => Promise.resolve(calendarResponse),
    },
  });
  const code = [
    'var calData = { items: [], source: "local" };',
    fnSource(memorySource, 'mapCalItem'),
    fnSource(memorySource, 'fetchCalendar'),
    'function renderCalCard(){ globalThis.__n5 = { items: calData.items, source: calData.source }; }',
    'fetchCalendar();',
  ].join('\n');
  vm.runInContext(code, ctx);
  await new Promise((resolve) => setImmediate(resolve));
  return ctx.__n5;
}

const db = () => ensureSqlite();
const rowOf = (id) => db().prepare('SELECT id, owner_id, title, start_at, deleted_at, version FROM tomorrow_schedule_events WHERE id = ?').get(String(id));

function todayBucketOf(calendarResponse) {
  return calendarResponse.buckets.find((b) => b.bucket === 'today');
}
function byId(items, id) {
  return items.find((item) => item.id === id);
}
function eventIdsIn(signals) {
  return [...(signals.todayEvents || []), ...(signals.weekEvents || [])].map((event) => event.id);
}
function readJudgedFeedFor(actor, nowMs) {
  return readJudgedFeed({
    actor, all: [], tasks: [], scene: null, suppressionRules: [], explicitState: {},
    fbSnapshot: defaultFeedbackStore().fresh(), now: nowMs, timeZone: 'Asia/Shanghai',
  }, new Map());
}

// ================= 夹具：旧 calendar.json（手工旧字段 + 推断 derivedFrom）与另一端 owner 的 SQLite 日程 =================
fs.writeFileSync(CALENDAR_FILE, JSON.stringify({
  version: 1,
  entries: [{
    id: 'legacy-old-manual', actor: LEGACY_USER, title: '旧日历-拜访',
    startAt: iso(NOW + 6 * H), endAt: null, allDay: false, createdAt: iso(NOW),
    // 故意不带 inferred/derivedFrom：模拟旧版本写入的字段。
  }],
}));
const derivedLegacy = deriveCalendarEntries({
  events: [{ id: 'legacy-evt-1', title: '旧推断-复诊', startAt: iso(NOW + 7 * H) }],
}).entries[0];
const derivedSaved = calendarEntries.create({ ...derivedLegacy, actor: LEGACY_USER });
assert.equal(derivedSaved.ok, true, '夹具：旧推断条目必须可写入旧 calendar.json');
const derivedLegacyId = derivedSaved.entry.id; // 旧 store 生成 cal-<uuid>；对外以实际存储 id 为准
const LEGACY_BYTES_BEFORE = fs.readFileSync(CALENDAR_FILE, 'utf8');

// bob 的真实 SQLite 日程（owner 隔离对照；authn=1 → owner_id = actor）。
const bobCreated = createEventFor(BOB, { title: 'B的私密行程', start: iso(NOW + 5 * H), end: iso(NOW + 6 * H) });
assert.equal(bobCreated.status, 201, '夹具：bob SQLite 日程创建失败 ' + JSON.stringify(bobCreated.body));
const BOB_EVENT = bobCreated.body.event;

// ================= 1) 旧 calendar.json 兼容 + 不自动迁移 =================
test('旧 calendar.json 兼容：手工/推断条目仍在统一读口，推断保持 inferred+derivedFrom，不自动转 SQLite 正式日程', async () => {
  const cal = listCalendar(LEGACY_USER, { now: NOW });
  assert.equal(cal.object, 'calendar');
  assert.equal(Array.isArray(cal.buckets) && cal.buckets.length, 5, '旧 /calendar 五桶形状不变');
  const manual = byId(cal.items, 'legacy-old-manual');
  assert.ok(manual, '旧手工条目未丢失');
  assert.equal(manual.title, '旧日历-拜访');
  assert.equal(manual.inferred, false, '旧手工条目 inferred=false');
  assert.deepEqual(manual.derivedFrom, []);
  assert.equal(manual.source, 'legacy', '来源标记为旧兼容层');
  assert.equal(manual.when, manual.startAt, 'when=startAt 旧双字段契约不变');
  assert.equal(manual.bucket, 'today');

  const inferred = byId(cal.items, derivedLegacyId);
  assert.ok(inferred, '旧推断条目未丢失');
  assert.equal(inferred.inferred, true, '推断标记原样保留，不冒充正式日程');
  assert.deepEqual(inferred.derivedFrom, ['legacy-evt-1'], '推断来源原样保留');
  assert.equal(inferred.source, 'legacy');
  assert.ok(todayBucketOf(cal).items.some((item) => item.id === derivedLegacyId), 'N5/实时组件消费的今天桶仍可见旧推断条目');

  const raw = readUnifiedCalendarEntries(LEGACY_USER, { now: NOW });
  assert.equal(raw.find((entry) => entry.id === 'legacy-old-manual').source, 'legacy');
  assert.deepEqual(raw.find((entry) => entry.id === derivedLegacyId).derivedFrom, ['legacy-evt-1']);

  // N5 真实映射：推断条目仍带 inferred/derivedFrom（前端据此显示「待你确认」）。
  const n5 = await n5TodayItems(cal);
  const n5Manual = n5.items.find((item) => item.id === 'legacy-old-manual');
  const n5Inferred = n5.items.find((item) => item.id === derivedLegacyId);
  assert.ok(n5Manual && n5Manual.inferred === false, 'N5 仍显示旧手工条目');
  assert.ok(n5Inferred && n5Inferred.inferred === true, 'N5 对旧推断条目保留待确认标记');
  assert.deepEqual(Array.from(n5Inferred.derivedFrom), ['legacy-evt-1']);

  // 实时组件真实 pickNext：旧手工条目（16:00）是接下来；旧推断仍标注「推断，待你确认」。
  const next = liveNext(cal, NOW);
  assert.ok(next && next.title === '旧日历-拜访', '实时组件仍可消费旧手工条目: ' + JSON.stringify(next));

  // 兼容层只读：旧推断/旧手工都没有被自动迁移为 SQLite 正式日程，旧文件字节不变、旧条目仍在。
  assert.equal(listEventsFor(LEGACY_USER).body.total, 0, 'legacy owner 在 SQLite 正式日程中仍为 0（不自动转正式）');
  assert.equal(db().prepare("SELECT count(*) AS n FROM tomorrow_schedule_events WHERE title IN ('旧日历-拜访','旧推断-复诊')").get().n, 0, 'SQLite 未被偷偷写入旧条目');
  assert.equal(calendarEntries.list({ actor: LEGACY_USER }).length, 2, '旧 calendar.json 条目仍完整保留');
  assert.equal(fs.readFileSync(CALENDAR_FILE, 'utf8'), LEGACY_BYTES_BEFORE, '任何读口都不得改写旧 calendar.json');

  // 旧数据在建议/feed/push 的兼容读口里仍可见（旧手工条目；window 是否含推断不影响本断言）。
  const signals = collectOwnerSuggestSignals(LEGACY_USER, { now: NOW });
  assert.equal(signals.reads.calendar, true);
  assert.ok(!signals.sourceErrors.includes('calendar'));
  assert.ok(eventIdsIn(signals).includes('legacy-old-manual'), '建议信号仍能看到旧手工条目');
  const feed = readJudgedFeedFor(LEGACY_USER, NOW);
  assert.ok(feed.judgment.day.dayLoad.count >= 1, 'feed dayLoad 仍计入旧手工条目');
  assert.equal(feed.judgment.day.dayLoad.next && feed.judgment.day.dayLoad.next.title, '旧日历-拜访');
  const push = buildPushJudgeContext({ actor: LEGACY_USER, now: NOW });
  assert.equal(push.ok, true, 'push 上下文应可构建: ' + JSON.stringify(push));
  assert.ok(push.ctx.day.dayLoad.count >= 1, 'push dayLoad 仍计入旧手工条目');
  assert.equal(push.ctx.day.dayLoad.next && push.ctx.day.dayLoad.next.title, '旧日历-拜访');
});

// ================= 2) 新建 → 所有读口一致；owner 隔离；陈旧 CAS/改期/删除 =================
test('SQLite 新建→所有读口一致（/calendar、实时组件、N5、建议、feed/push）+ owner 隔离', async () => {
  // 新建前：alice 的读口看不到 bob 的 SQLite 日程，也看不到 legacy 用户的旧条目。
  const beforeCal = listCalendar(ALICE, { now: NOW });
  assert.equal(beforeCal.items.length, 0, '新建前 alice 不应看到他人日程/旧条目');
  assert.equal(readUnifiedCalendarEntries(ALICE, { now: NOW }).length, 0);
  assert.equal(liveNext(beforeCal, NOW), null);

  const created = createEventFor(ALICE, {
    title: '统一日程-复诊', start: iso(TODAY_EVENT_START), end: iso(TODAY_EVENT_END), reminders: [15],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const event = created.body.event;
  assert.equal(event.version, 1);
  const row = rowOf(event.id);
  assert.equal(row.owner_id, ALICE, 'SQLite 日程按 actor 分区');
  assert.equal(row.title, '统一日程-复诊');
  assert.equal(row.deleted_at, null);

  // /api/tomorrow/calendar（application.listCalendar 即路由 GET 的读函数）
  const cal = listCalendar(ALICE, { now: NOW });
  const item = byId(cal.items, event.id);
  assert.ok(item, '/api/tomorrow/calendar 必须看到 SQLite 新建日程');
  assert.equal(item.title, '统一日程-复诊');
  assert.equal(item.startAt, event.start, 'startAt 与 SQLite 事件视图一致');
  assert.equal(item.when, event.start, 'when=startAt 双字段兼容');
  assert.equal(item.endAt, event.end);
  assert.equal(item.bucket, 'today');
  assert.equal(item.expired, false);
  assert.equal(item.inferred, false, 'SQLite 正式日程不是推断条目');
  assert.deepEqual(item.derivedFrom, []);
  assert.equal(item.source, 'schedule');
  assert.equal(item.eventId, event.id);
  assert.equal(item.version, 1);
  assert.ok(todayBucketOf(cal).items.some((x) => x.id === event.id), '今天桶包含新建日程');
  assert.ok(!JSON.stringify(cal).includes('B的私密行程'), 'alice /calendar 不得出现 bob 日程');
  assert.ok(!JSON.stringify(cal).includes('旧日历-拜访'), 'alice /calendar 不得出现 legacy 用户条目');

  const raw = readUnifiedCalendarEntries(ALICE, { now: NOW });
  assert.deepEqual(raw.map((entry) => entry.id), [event.id]);
  assert.equal(raw[0].source, 'schedule');
  assert.equal(raw[0].eventId, event.id);

  // 今日实时组件「现在/接下来」：真实 pickNext 的输入就是上面的 /calendar 响应。
  const next = liveNext(cal, NOW);
  assert.ok(next, '实时组件必须看到新建日程');
  assert.equal(next.kind, '日程');
  assert.equal(next.title, '统一日程-复诊');
  assert.equal(next.at, Date.parse(event.start));
  assert.equal(next.note, '');

  // 我的页 N5：真实 fetchCalendar + mapCalItem 走今天桶。
  const n5 = await n5TodayItems(cal);
  assert.equal(n5.source, 'remote');
  const n5Item = n5.items.find((x) => x.id === event.id);
  assert.ok(n5Item, 'N5 今天 Bucket 必须看到 SQLite 新建日程');
  assert.equal(n5Item.title, '统一日程-复诊');
  assert.equal(n5Item.inferred, false);
  assert.equal(n5Item.expired, false);
  assert.ok(!n5.items.some((x) => x.title === 'B的私密行程'), 'N5 不得显示 bob 日程');

  // 建议 / 灵感：统一读口信号（真实 collectOwnerSuggestSignals）。
  const signals = collectOwnerSuggestSignals(ALICE, { now: NOW });
  assert.equal(signals.reads.calendar, true, '建议日历读口成功');
  assert.ok(!signals.sourceErrors.includes('calendar'));
  assert.ok(eventIdsIn(signals).includes(event.id), '建议/灵感信号必须包含 SQLite 新建日程: ' + JSON.stringify(eventIdsIn(signals)));
  assert.ok(!JSON.stringify(signals).includes('B的私密行程'), '建议信号不得含 bob 日程');
  assert.ok(!JSON.stringify(signals).includes('旧日历-拜访'), '建议信号不得含 legacy 用户条目');

  // feed：readJudgedFeed 内 buildDecideContext.day.dayLoad（经 finalizeFeed 的 judgment 返回）。
  const feed = readJudgedFeedFor(ALICE, NOW);
  assert.equal(feed.judgment.day.dayLoad.count, 1, 'feed dayLoad 必须计入 SQLite 新建日程');
  assert.equal(feed.judgment.day.dayLoad.next && feed.judgment.day.dayLoad.next.title, '统一日程-复诊');
  assert.equal(feed.judgment.day.dayLoad.next && feed.judgment.day.dayLoad.next.startAt, event.start);

  // pushJudge：buildPushJudgeContext.day.dayLoad。
  const push = buildPushJudgeContext({ actor: ALICE, now: NOW });
  assert.equal(push.ok, true, JSON.stringify(push));
  assert.equal(push.ctx.day.dayLoad.count, 1, 'pushJudge dayLoad 必须计入 SQLite 新建日程');
  assert.equal(push.ctx.day.dayLoad.next && push.ctx.day.dayLoad.next.title, '统一日程-复诊');
  assert.equal(push.ctx.day.dayLoad.next && push.ctx.day.dayLoad.next.startAt, event.start);

  // owner 隔离：bob 只看到自己的 SQLite 日程，alice 的数据不影响 bob。
  const bobCal = listCalendar(BOB, { now: NOW });
  assert.ok(byId(bobCal.items, BOB_EVENT.id), 'bob 应看到自己的 SQLite 日程');
  assert.ok(!byId(bobCal.items, event.id), 'bob 不得看到 alice 的 SQLite 日程');
  assert.equal(bobCal.items.length, 1, 'bob /calendar 只含自己的 1 条');
  const bobFeed = readJudgedFeedFor(BOB, NOW);
  assert.equal(bobFeed.judgment.day.dayLoad.count, 1, 'bob feed dayLoad 只计自己的日程');
  assert.equal(bobFeed.judgment.day.dayLoad.next && bobFeed.judgment.day.dayLoad.next.title, 'B的私密行程');
  const bobPush = buildPushJudgeContext({ actor: BOB, now: NOW });
  assert.equal(bobPush.ok, true, JSON.stringify(bobPush));
  assert.equal(bobPush.ctx.day.dayLoad.count, 1);
  assert.equal(bobPush.ctx.day.dayLoad.next && bobPush.ctx.day.dayLoad.next.title, 'B的私密行程');
  const bobSignals = collectOwnerSuggestSignals(BOB, { now: NOW });
  assert.ok(eventIdsIn(bobSignals).includes(BOB_EVENT.id));
  assert.ok(!eventIdsIn(bobSignals).includes(event.id), 'bob 建议信号不得含 alice 的日程');
});

test('CAS/改期/删除：陈旧版本 409 不生效；改期后所有读口一致；软删后所有读口消失且旧数据不受影响', async () => {
  const calBefore = listCalendar(ALICE, { now: NOW });
  const item = calBefore.items.find((x) => x.title === '统一日程-复诊');
  assert.ok(item, '前置：alice 新建日程仍在');
  const eventId = item.id;
  const originalRow = rowOf(eventId);
  assert.equal(originalRow.version, 1);

  // —— 陈旧版本更新：409 + 零写入 + 所有读口仍显示旧值 ——
  const staleUpdate = updateEventFor(ALICE, eventId, { expectedVersion: 99, title: '陈旧写不应生效', start: iso(TOMORROW_EVENT_START), end: iso(TOMORROW_EVENT_END) });
  assert.equal(staleUpdate.status, 409, JSON.stringify(staleUpdate.body));
  assert.equal(staleUpdate.body.code, 'version_conflict');
  assert.equal(staleUpdate.body.currentVersion, 1);
  assert.equal(rowOf(eventId).title, '统一日程-复诊');
  assert.equal(rowOf(eventId).version, 1);
  assert.equal(byId(listCalendar(ALICE, { now: NOW }).items, eventId).title, '统一日程-复诊');

  // —— 正确改期：今天 14:00 → 明天 14:00，标题同时更新，version 1 → 2 ——
  const moved = updateEventFor(ALICE, eventId, {
    expectedVersion: 1, title: '统一日程-复诊（改期）',
    start: iso(TOMORROW_EVENT_START), end: iso(TOMORROW_EVENT_END),
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.event.version, 2);
  assert.equal(Date.parse(moved.body.event.start), TOMORROW_EVENT_START);
  assert.equal(rowOf(eventId).version, 2);

  const calAfterMove = listCalendar(ALICE, { now: NOW });
  const movedItem = byId(calAfterMove.items, eventId);
  assert.ok(movedItem, '改期后仍可见');
  assert.equal(movedItem.bucket, 'tomorrow', '改期后进入明天桶');
  assert.equal(movedItem.title, '统一日程-复诊（改期）');
  assert.equal(Date.parse(movedItem.startAt), TOMORROW_EVENT_START);
  assert.equal(movedItem.version, 2);
  assert.ok(!todayBucketOf(calAfterMove).items.some((x) => x.id === eventId), '今天桶不再出现旧时间');
  const movedNext = liveNext(calAfterMove, NOW);
  assert.ok(movedNext && movedNext.title === '统一日程-复诊（改期）');
  assert.equal(movedNext.at, TOMORROW_EVENT_START, '实时组件 next 跟随改期后的时间');
  const movedN5 = await n5TodayItems(calAfterMove);
  assert.ok(!movedN5.items.some((x) => x.id === eventId), '改期到明天后 N5 今天卡不再显示');

  const movedSignals = collectOwnerSuggestSignals(ALICE, { now: NOW });
  assert.equal(movedSignals.reads.calendar, true);
  assert.ok(!(movedSignals.todayEvents || []).some((x) => x.id === eventId), '改期后建议 todayEvents 不再含旧今天日程');
  assert.ok((movedSignals.weekEvents || []).some((x) => x.id === eventId), '改期后建议 weekEvents 含明天日程');
  assert.ok(JSON.stringify(movedSignals).includes('统一日程-复诊（改期）'));
  assert.ok(!JSON.stringify(movedSignals).includes('陈旧写不应生效'));

  const feedAfterMove = readJudgedFeedFor(ALICE, NOW);
  assert.equal(feedAfterMove.judgment.day.dayLoad.count, 0, '改期到明天后 feed 今天 dayLoad=0');
  assert.equal(feedAfterMove.judgment.day.dayLoad.next, null);
  const pushAfterMove = buildPushJudgeContext({ actor: ALICE, now: NOW });
  assert.equal(pushAfterMove.ok, true);
  assert.equal(pushAfterMove.ctx.day.dayLoad.count, 0, '改期到明天后 push 今天 dayLoad=0');
  assert.equal(pushAfterMove.ctx.day.dayLoad.next, null);

  // —— 陈旧版本删除：409 + 不删 + 读口仍可见 ——
  const staleDelete = deleteEventFor(ALICE, eventId, { expectedVersion: 1 });
  assert.equal(staleDelete.status, 409, JSON.stringify(staleDelete.body));
  assert.equal(staleDelete.body.code, 'version_conflict');
  assert.equal(staleDelete.body.currentVersion, 2);
  assert.equal(rowOf(eventId).deleted_at, null, '陈旧删除不得软删');
  assert.ok(byId(listCalendar(ALICE, { now: NOW }).items, eventId), '陈旧删除后仍可见');

  // —— 正确软删（expectedVersion=2）：200 + 行仍在但 deleted_at 非空 + 所有读口消失 ——
  const removed = deleteEventFor(ALICE, eventId, { expectedVersion: 2 });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.removed, true);
  assert.equal(removed.body.version, 3);
  const deletedRow = rowOf(eventId);
  assert.equal(deletedRow.version, 3);
  assert.ok(deletedRow.deleted_at, '应为软删（行保留 + deleted_at 置位）');

  const calAfterDelete = listCalendar(ALICE, { now: NOW });
  assert.equal(calAfterDelete.items.length, 0, '软删后 /calendar 不再出现该日程');
  assert.equal(readUnifiedCalendarEntries(ALICE, { now: NOW }).length, 0, '统一原始读口也不再出现');
  assert.equal(liveNext(calAfterDelete, NOW), null, '实时组件 next 消失');
  const n5AfterDelete = await n5TodayItems(calAfterDelete);
  assert.equal(n5AfterDelete.items.length, 0, 'N5 今天卡消失');
  const signalsAfterDelete = collectOwnerSuggestSignals(ALICE, { now: NOW });
  assert.ok(!eventIdsIn(signalsAfterDelete).includes(eventId), '建议信号不再含已删日程');
  assert.ok(!JSON.stringify(signalsAfterDelete).includes('统一日程-复诊'));
  const feedAfterDelete = readJudgedFeedFor(ALICE, NOW);
  assert.equal(feedAfterDelete.judgment.day.dayLoad.count, 0, 'feed dayLoad 不含已删日程');
  const pushAfterDelete = buildPushJudgeContext({ actor: ALICE, now: NOW });
  assert.equal(pushAfterDelete.ok, true);
  assert.equal(pushAfterDelete.ctx.day.dayLoad.count, 0, 'push dayLoad 不含已删日程');
  assert.equal(listEventsFor(ALICE).body.total, 0, '新 events 列表也同步消失');

  // 另一 owner 的日程不受 alice 改期/删除影响；旧 calendar.json 全流程未被改写。
  assert.ok(byId(listCalendar(BOB, { now: NOW }).items, BOB_EVENT.id), 'bob 日程不受 alice 删除影响');
  assert.equal(fs.readFileSync(CALENDAR_FILE, 'utf8'), LEGACY_BYTES_BEFORE, 'alice 全生命周期读写不得改写旧 calendar.json');
  assert.equal(calendarEntries.list({ actor: LEGACY_USER }).length, 2, '旧数据仍完整保留');
});

// ================= 3) 重复日程：今天的那一次进入各读口，删除后全部消失 =================
test('重复日程按 RRULE 展开：今天/接下来/建议/feed/push 看到今天的发生，软删后全部发生消失', async () => {
  const startMs = NOW - 20 * H; // 本地昨天 14:00（上海口径同日 24h 递增 → 今天 14:00 是第 2 次发生）
  const endMs = startMs + H;
  const created = createEventFor(REPEAT_USER, { title: '每日复盘', start: iso(startMs), end: iso(endMs), repeat: 'FREQ=DAILY;COUNT=5' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const event = created.body.event;
  assert.ok(event.repeat, '重复规则已持久化');

  const tomorrowStart = NOW + 4 * H;
  const todayOccurrenceId = event.id + '@' + iso(tomorrowStart);
  const cal = listCalendar(REPEAT_USER, { now: NOW });
  const occurrences = cal.items.filter((item) => item.eventId === event.id);
  assert.equal(occurrences.length, 5, '昨天~未来共 5 次发生都在统一读口');
  assert.equal(new Set(occurrences.map((item) => item.id)).size, 5, '重复发生 id 唯一');
  const todayItems = todayBucketOf(cal).items.filter((item) => item.eventId === event.id);
  assert.equal(todayItems.length, 1, '今天桶只出现今天那一次发生');
  assert.equal(todayItems[0].id, todayOccurrenceId);
  assert.equal(todayItems[0].startAt, iso(tomorrowStart));
  assert.equal(todayItems[0].inferred, false);
  assert.equal(todayItems[0].recurring, true);
  assert.equal(todayItems[0].source, 'schedule');

  const next = liveNext(cal, NOW);
  assert.ok(next && next.title === '每日复盘', '实时组件应取今天那次发生');
  assert.equal(next.at, tomorrowStart, '实时组件取今天 14:00 而不是已过期的昨天首次发生');
  const n5 = await n5TodayItems(cal);
  assert.ok(n5.items.some((item) => item.id === todayOccurrenceId), 'N5 今天桶显示今天那次发生');
  const signals = collectOwnerSuggestSignals(REPEAT_USER, { now: NOW });
  assert.ok(eventIdsIn(signals).includes(todayOccurrenceId), '建议信号看到今天这次发生');
  const feed = readJudgedFeedFor(REPEAT_USER, NOW);
  assert.equal(feed.judgment.day.dayLoad.count, 1, 'feed dayLoad 只计今天这次发生');
  assert.equal(feed.judgment.day.dayLoad.next && feed.judgment.day.dayLoad.next.title, '每日复盘');
  const push = buildPushJudgeContext({ actor: REPEAT_USER, now: NOW });
  assert.equal(push.ok, true, JSON.stringify(push));
  assert.equal(push.ctx.day.dayLoad.count, 1, 'push dayLoad 只计今天这次发生');

  const removed = deleteEventFor(REPEAT_USER, event.id, { expectedVersion: 1 });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(listCalendar(REPEAT_USER, { now: NOW }).items.filter((item) => item.eventId === event.id).length, 0, '软删后全部发生消失');
  assert.equal(liveNext(listCalendar(REPEAT_USER, { now: NOW }), NOW), null);
  assert.equal(readJudgedFeedFor(REPEAT_USER, NOW).judgment.day.dayLoad.count, 0);
  const pushAfterDelete = buildPushJudgeContext({ actor: REPEAT_USER, now: NOW });
  assert.equal(pushAfterDelete.ok, true);
  assert.equal(pushAfterDelete.ctx.day.dayLoad.count, 0);
});
