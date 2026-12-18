// work-notifications-store.test.mjs —— task-117/119：通知存储读取异常禁止当空覆盖 + 调用/inbox 错误传播 + 记录级 schema 回归。
// 覆盖：
//   1) 文件不存在 = 合法空（只读不建文件）；正常写入创建文件；读写往返/去重/已读/来源字段不变；
//   2) 损坏 JSON = 读取抛 WorkNotificationsStoreError；record/mark/collect/tick 全部失败且原文件字节不变；
//      stats 带 ok:false/code（不抛错）；inbox 返回 503 错误信封而不是 200 空；
//   3) 损坏形状（null/数组/标量/items 非数组/非法条目）= corrupt；版本不支持（缺 version/0/2/字符串/null）= unsupported_schema；
//      均拒绝写入并保留原文件字节；inbox 503；
//   4) 读失败（路径被目录占用 EISDIR）= read_failed；读/写路径都报错、不覆盖、inbox 503；
//   5) 写盘失败（rename 抛错）= record/mark 返回 ok:false/write_failed，原文件字节不变、不谎报成功；恢复后可正常写；
//   6) inbox 行为：缺失/正常 200；损坏/版本不支持 503（无 items 字段）；修复后恢复 200。
//   7) HTTP inbox 路由：缺失 200；损坏/版本不支持 503 错误信封 + private,no-store；修复后恢复 200。
//   8) task-119 记录级 schema：非法 fireAt/owner/id/kind/refId/空值/类型/可选字段类型 → corrupt；
//      list/notificationsForActor/record/mark/collect/tick/stats/inbox 全拒绝且原文件字节 hash 不变；
//   9) GPT P1-2 复现：坏记录存在时另一 owner 新增正常通知不得覆盖/清除坏记录；修复文件后两端可正常读写；
//   10) 旧合法/最小字段记录兼容（仅必需五字段、kind:'event'、可选字段缺省或 null）可读可统计可继续追加；
//   11) 待写入条目非法 → recordNotifications 返回 corrupt、不写盘/不创建/不部分写入，原文件字节不变。
//   12) inbox 补收失败但读取成功（锁占用写阻塞）→ 200 带 degraded:true（仅安全布尔、不丢已保存列表）；锁释放后恢复并落库。
//   13) task-122 GPT 复现 1：带首尾空白的 fireAt 记录被同一解析器判 corrupt；notificationStats ok:false/total:0（不谎报 total:1）；
//       另一 owner 新增正常通知被拒且原文件字节/hash 不变（不静默删除原记录）；
//   14) task-122 GPT 复现 2：新增带前后空格 fireAt 通知不会 ok:true/added:1 却 storedCount=0（整批 corrupt 拒绝、不创建/不改原文件）；
//   15) task-122 写入统计与最终持久化一致：合法但被 14 天保留期/每 owner 200 条上限清理掉的新增不计 added/items，返回的 items 均真实落盘。
// 隔离：临时目录 + 独立 TOMORROW_WORK_NOTIFICATIONS_PATH；不写主仓 data；不调模型；不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'work-ntf-store-'));
const INBOX_FILE = path.join(DIR, 'work-notifications.json');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
Object.assign(process.env, {
  STORE_DATA_DIR: DIR,
  STORE_BACKEND: 'sqlite',
  P5_STORE_PATH: path.join(DIR, 'p5.sqlite'),
  TOMORROW_CALENDAR_EVENTS: '1',
  REAL_MODEL_ENABLED: '0',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_AUTHN_DB: path.join(DIR, 'authn.sqlite'),
  P5_SESSION_SECRET: 'work-notifications-store-test-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
});
for (const k of ['TOMORROW_DEMO_ACTOR', 'TOMORROW_WORK_FOLLOWUPS_PATH', 'TOMORROW_WORK_NOTIFICATIONS_PATH', 'TOMORROW_SQLITE_PATH', 'PUSH_VAPID_PRIVATE', 'DASHSCOPE_API_KEY', 'DEEPSEEK_API_KEY']) delete process.env[k];
process.env.TOMORROW_SQLITE_PATH = path.join(DIR, 'tomorrow.sqlite');
process.env.TOMORROW_WORK_NOTIFICATIONS_PATH = INBOX_FILE;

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

const store = await import('./workDeliveryStore.js');
const delivery = await import('./application/workDelivery.js');
const views = await import('./application/uiViews.js');
const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const inboxRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'views', 'inbox', 'route.js')).href);

const CODES = store.WORK_NOTIFICATIONS_ERROR_CODES;
const FIXED = Date.parse('2026-12-18T12:00:00.000Z');
const SRC_KEYS = [
  'id', 'owner', 'kind', 'refId', 'title', 'text', 'fireAt', 'meta', 'seenAt',
  'sourceKind', 'sourceBasis', 'sourceObject', 'createdAt',
];

let seq = 0;
function freshEnv(name) {
  const file = path.join(DIR, (name || 'store') + '-' + (++seq) + '.json');
  return { file, env: { ...process.env, STORE_DATA_DIR: DIR, TOMORROW_WORK_NOTIFICATIONS_PATH: file } };
}
function entry(over = {}) {
  return {
    owner: 'alice', kind: 'reminder', refId: 'ev-1', fireAt: '2026-12-18T01:00:00.000Z',
    title: '晨会', text: '到点提醒：晨会',
    sourceKind: 'event_reminder', sourceBasis: 'derived_from_event_reminder',
    sourceObject: { type: 'scheduleEvent', id: 'ev-1' },
    meta: { eventId: 'ev-1', occurrenceStart: '2026-12-18T01:00:00.000Z', minutesBefore: 0 },
    ...over,
  };
}
// 盘上完整记录（store 正常写出的形状）。
function storedItem(over = {}) {
  return {
    id: 'ntf-valid-1', owner: 'alice', kind: 'reminder', refId: 'ev-valid-1',
    title: '晨会', text: '到点提醒：晨会', fireAt: '2026-12-18T01:00:00.000Z',
    meta: {}, createdAt: '2026-12-18T00:00:00.000Z', seenAt: null,
    ...over,
  };
}
function without(obj, key) {
  const out = { ...obj };
  delete out[key];
  return out;
}
function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
function withInboxFile(file, fn) {
  const prev = process.env.TOMORROW_WORK_NOTIFICATIONS_PATH;
  process.env.TOMORROW_WORK_NOTIFICATIONS_PATH = file;
  try { return fn(); } finally { process.env.TOMORROW_WORK_NOTIFICATIONS_PATH = prev; }
}
function assertBytes(file, expected, label) {
  const now = fs.readFileSync(file);
  assert.equal(now.equals(expected), true, (label || '原文件') + '字节不得变化（len ' + now.length + ' vs ' + expected.length + '）');
}

test.after(() => { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {} });

test('缺失=合法空且只读不建文件；正常写入创建；读写往返/去重/已读/来源字段不变', () => {
  const { env, file } = freshEnv('roundtrip');
  assert.equal(fs.existsSync(file), false, '起始文件应不存在');

  // 1) 文件不存在 = 合法空（不是错误，也不应创建文件）
  assert.deepEqual(store.listNotifications('alice', { limit: 50, env }), { items: [], total: 0, unread: 0 });
  const emptyStats = store.notificationStats(env);
  assert.equal(emptyStats.ok, true);
  assert.equal(emptyStats.total, 0);
  assert.equal(emptyStats.failCount, 0);
  assert.equal(fs.existsSync(file), false, '只读缺失文件不得创建存储文件');

  // 2) 缺失文件上正常写入 → 创建文件并落盘完整条目（含来源字段）
  const entries = [
    entry({
      refId: 'ev-1', fireAt: '2026-12-18T01:00:00.000Z', title: '晨会', text: '到点提醒：晨会',
      sourceObject: { type: 'scheduleEvent', id: 'ev-1' },
      meta: { eventId: 'ev-1', occurrenceStart: '2026-12-18T01:00:00.000Z', minutesBefore: 0 },
    }),
    entry({
      kind: 'task_due', refId: 'task-1', fireAt: '2026-12-18T02:00:00.000Z', title: '交房租', text: '到点提醒：交房租',
      sourceKind: 'task_due', sourceBasis: 'derived_from_task_dueAt', sourceObject: { type: 'task', id: 'task-1' },
      meta: { taskId: 'task-1', dueAt: Date.parse('2026-12-18T02:00:00.000Z') },
    }),
  ];
  const first = store.recordNotifications(entries, { nowMs: FIXED, env });
  assert.equal(first.ok, true);
  assert.equal(first.added, 2);
  assert.equal(first.skipped, 0);
  assert.equal(first.items.length, 2);
  assert.equal(first.items.every((x) => x.id.startsWith('ntf-')), true, '新增条目带稳定 id');
  assert.equal(fs.existsSync(file), true, '正常写入应创建文件');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.version, 1);
  assert.equal(onDisk.items.length, 2);
  for (const item of onDisk.items) {
    assert.deepEqual(Object.keys(item).sort(), [...SRC_KEYS].sort(), '条目字段集合保持既有契约');
  }
  const persisted = onDisk.items.find((x) => x.refId === 'task-1');
  assert.equal(persisted.sourceKind, 'task_due');
  assert.equal(persisted.sourceBasis, 'derived_from_task_dueAt');
  assert.deepEqual(persisted.sourceObject, { type: 'task', id: 'task-1' });
  assert.deepEqual(persisted.meta, { taskId: 'task-1', dueAt: Date.parse('2026-12-18T02:00:00.000Z') });

  // 3) 幂等去重 + 追加新通知
  const second = store.recordNotifications([
    ...entries,
    entry({ refId: 'ev-2', fireAt: '2026-12-18T03:00:00.000Z', title: '晚饭', text: '到点提醒：晚饭', sourceObject: { type: 'scheduleEvent', id: 'ev-2' }, meta: { eventId: 'ev-2' } }),
  ], { nowMs: FIXED + 1000, env });
  assert.equal(second.ok, true);
  assert.equal(second.added, 1, '只新增未出现过的 key');
  assert.equal(second.skipped, 2, '同 key 幂等跳过');
  assert.equal(second.items.length, 1);

  // 4) 列表：按 fireAt 降序、limit 截断但 total/unread 为过滤后全量、owner 隔离
  const limited = store.listNotifications('alice', { limit: 2, env });
  assert.equal(limited.total, 3);
  assert.equal(limited.unread, 3);
  assert.deepEqual(limited.items.map((x) => x.refId), ['ev-2', 'task-1']);
  const all = store.listNotifications('alice', { limit: 200, env });
  assert.deepEqual(all.items.map((x) => x.fireAt), ['2026-12-18T03:00:00.000Z', '2026-12-18T02:00:00.000Z', '2026-12-18T01:00:00.000Z']);
  assert.equal(all.items[1].sourceKind, 'task_due');
  assert.deepEqual(all.items[1].sourceObject, { type: 'task', id: 'task-1' });
  assert.deepEqual(store.listNotifications('bob', { limit: 50, env }), { items: [], total: 0, unread: 0 });

  // 5) 标记已读：单条/全部；只改 seenAt，其它字段不变
  const target = all.items.find((x) => x.refId === 'ev-1');
  const seenOne = store.markNotificationsSeen('alice', [target.id], { nowMs: FIXED + 2000, env });
  assert.deepEqual(seenOne, { ok: true, changed: 1 });
  let after = store.listNotifications('alice', { limit: 200, env });
  assert.equal(after.unread, 2);
  const seenItem = after.items.find((x) => x.refId === 'ev-1');
  assert.equal(seenItem.seenAt, new Date(FIXED + 2000).toISOString());
  assert.deepEqual({ ...seenItem, seenAt: target.seenAt }, target, '已读只动 seenAt，其他字段不变');
  const seenAll = store.markNotificationsSeen('alice', null, { nowMs: FIXED + 3000, env });
  assert.deepEqual(seenAll, { ok: true, changed: 2 });
  after = store.listNotifications('alice', { limit: 200, env });
  assert.equal(after.unread, 0);
  assert.equal(after.total, 3);
  const stats = store.notificationStats(env);
  assert.deepEqual({ ok: stats.ok, total: stats.total, failCount: stats.failCount }, { ok: true, total: 3, failCount: 0 });
});

test('损坏 JSON：读抛错；record/mark/collect/tick 拒绝写且原文件字节不变；inbox 503 而非 200 空', () => {
  const { env, file } = freshEnv('corrupt');
  const original = Buffer.from('{"version":1,"items":[{"id":"ntf-old","owner":"alice","kind":"reminder","refId":"ev-old","fireAt":"2026-12-17T00:00:00.000Z","title":"旧通知"}]} trailing-broken', 'utf8');
  fs.writeFileSync(file, original);

  const isCorrupt = (e) => e instanceof store.WorkNotificationsStoreError && e.code === CODES.CORRUPT && e.status === 503;
  assert.throws(() => store.listNotifications('alice', { env }), isCorrupt, 'list 必须抛 corrupt 错误而不是返回空');
  assert.throws(() => delivery.notificationsForActor('alice', { env }), isCorrupt, 'notificationsForActor 必须透传存储错误');

  // 写路径全部 fail-closed：有 entries 的 record
  const rec = store.recordNotifications([entry({ refId: 'ev-new' })], { nowMs: FIXED, env });
  assert.equal(rec.ok, false);
  assert.equal(rec.added, 0);
  assert.equal(rec.skipped, 0);
  assert.deepEqual(rec.items, []);
  assert.equal(rec.code, CODES.CORRUPT);
  assert.equal(typeof rec.message, 'string');
  assertBytes(file, original, 'record 失败后');

  // 本批为空也要校验既有文件（不能把损坏文件当空跳过）
  const recEmpty = store.recordNotifications([], { env });
  assert.equal(recEmpty.ok, false);
  assert.equal(recEmpty.code, CODES.CORRUPT);
  assertBytes(file, original, '空批 record 后');

  // 标记已读不能覆盖
  const seen = store.markNotificationsSeen('alice', null, { nowMs: FIXED, env });
  assert.equal(seen.ok, false);
  assert.equal(seen.changed, 0);
  assert.equal(seen.code, CODES.CORRUPT);
  assertBytes(file, original, 'markSeen 失败后');

  // 生成/收集链路：collectDueDeliveries / 全量 tick 都必须报错（不再 ok:true）
  const collected = delivery.collectDueDeliveries('alice', { nowMs: FIXED, lookbackMs: 180 * 60000, env });
  assert.equal(collected.ok, false);
  assert.equal(collected.added, 0);
  assert.equal(collected.code, CODES.CORRUPT);
  assertBytes(file, original, 'collectDueDeliveries 后');
  const tick = delivery.runWorkDeliveryTick({ now: FIXED, actors: ['alice'], env });
  assert.equal(tick.ok, false);
  assert.equal(tick.errors, 1);
  assert.equal(tick.owners, 1);
  assert.equal(tick.added, 0);
  assertBytes(file, original, 'runWorkDeliveryTick 后');

  // 观测口保持不抛错，但明确 ok:false/code，不是「真实空」
  const stats = store.notificationStats(env);
  assert.equal(stats.ok, false);
  assert.equal(stats.code, CODES.CORRUPT);
  assert.equal(stats.total, 0);
  assert.equal(stats.failCount, 0);
  assertBytes(file, original, 'stats 后');

  // inbox：503 错误信封，不是 200 空列表
  const inbox = withInboxFile(file, () => views.readInboxView('alice', { nowMs: FIXED }));
  assert.equal(inbox.status, 503);
  assert.deepEqual(inbox.body, { object: 'error', code: 'demo.storage_error', message: '通知暂时无法读取，请重试' });
  assert.equal('items' in inbox.body, false, '错误响应不得带空 items 伪装列表');
  assertBytes(file, original, 'readInboxView 后');

  // 全程之后文件仍是损坏原字节，未被任何读写路径重建/清空
  assert.throws(() => store.listNotifications('alice', { env }), isCorrupt);
});

test('损坏形状 → corrupt；不支持 schema/版本 → unsupported_schema；都拒绝写并保留原字节', () => {
  const corruptShapes = [
    ['top-null', 'null'],
    ['top-array', '[]'],
    ['top-scalar', '"hello"'],
    ['items-object', JSON.stringify({ version: 1, items: { owner: 'alice' } })],
    ['items-string', JSON.stringify({ version: 1, items: 'nope' })],
    ['item-null', JSON.stringify({ version: 1, items: [null] })],
    ['item-array', JSON.stringify({ version: 1, items: [[]] })],
  ];
  for (const [name, text] of corruptShapes) {
    const { env, file } = freshEnv('shape-' + name);
    const original = Buffer.from(text, 'utf8');
    fs.writeFileSync(file, original);
    assert.throws(() => store.listNotifications('alice', { env }), (e) => e.code === CODES.CORRUPT, name + ' 应判 corrupt');
    const rec = store.recordNotifications([entry({ refId: 'new-' + name })], { nowMs: FIXED, env });
    assert.equal(rec.ok, false, name + ' 写应拒绝');
    assert.equal(rec.code, CODES.CORRUPT, name + ' 写错误码');
    assertBytes(file, original, name + ' 写后');
    const seen = store.markNotificationsSeen('alice', null, { env });
    assert.equal(seen.ok, false, name + ' 已读应拒绝');
    assert.equal(seen.code, CODES.CORRUPT, name + ' 已读错误码');
    assertBytes(file, original, name + ' 已读后');
  }

  // 版本不支持：保留在文件里的旧通知绝不能丢（缺 version、version 0/2/字符串/null）
  const legacy = [entry({ id: 'ntf-legacy', refId: 'ev-legacy', fireAt: '2026-12-18T01:00:00.000Z' })];
  const unsupportedStates = [
    ['missing-version', { items: legacy }],
    ['version-0', { version: 0, items: legacy }],
    ['version-2', { version: 2, items: legacy }],
    ['version-3', { version: 3, items: [...legacy, entry({ refId: 'ev-future' })] }],
    ['version-string', { version: '1', items: legacy }],
    ['version-null', { version: null, items: legacy }],
  ];
  for (const [name, state] of unsupportedStates) {
    const { env, file } = freshEnv('schema-' + name);
    const original = Buffer.from(JSON.stringify(state, null, 2), 'utf8');
    fs.writeFileSync(file, original);
    assert.throws(() => store.listNotifications('alice', { env }), (e) => e.code === CODES.UNSUPPORTED_SCHEMA && e.status === 503, name + ' 应判 unsupported_schema');
    const rec = store.recordNotifications([entry({ refId: 'new-' + name })], { nowMs: FIXED, env });
    assert.equal(rec.ok, false, name + ' 写应拒绝');
    assert.equal(rec.code, CODES.UNSUPPORTED_SCHEMA, name + ' 写错误码');
    assertBytes(file, original, name + ' 写后');
    const seen = store.markNotificationsSeen('alice', null, { nowMs: FIXED, env });
    assert.equal(seen.ok, false, name + ' 已读应拒绝');
    assert.equal(seen.code, CODES.UNSUPPORTED_SCHEMA, name + ' 已读错误码');
    assertBytes(file, original, name + ' 已读后');
    const collected = delivery.collectDueDeliveries('alice', { nowMs: FIXED, lookbackMs: 180 * 60000, env });
    assert.equal(collected.ok, false, name + ' collect 应失败');
    assert.equal(collected.code, CODES.UNSUPPORTED_SCHEMA, name + ' collect 错误码');
    assertBytes(file, original, name + ' collect 后');
    const stats = store.notificationStats(env);
    assert.equal(stats.ok, false);
    assert.equal(stats.code, CODES.UNSUPPORTED_SCHEMA);
    const inbox = withInboxFile(file, () => views.readInboxView('alice', { nowMs: FIXED }));
    assert.equal(inbox.status, 503, name + ' inbox 应 503');
    assert.equal(inbox.body.code, 'demo.storage_error', name + ' inbox 错误码');
    assertBytes(file, original, name + ' inbox 后');
  }
});

test('读失败（路径被目录占用 EISDIR）：read_failed 抛错/写路径拒绝/inbox 503，不创建也不清空', () => {
  const dirPath = path.join(DIR, 'read-fail-store.json');
  fs.mkdirSync(dirPath, { recursive: true });
  const env = { ...process.env, STORE_DATA_DIR: DIR, TOMORROW_WORK_NOTIFICATIONS_PATH: dirPath };
  const isReadFailed = (e) => e instanceof store.WorkNotificationsStoreError && e.code === CODES.READ_FAILED && e.status === 503;

  assert.throws(() => store.listNotifications('alice', { env }), isReadFailed, '目录占位应判 read_failed 而非 missing');
  assert.throws(() => delivery.notificationsForActor('alice', { env }), isReadFailed);

  const rec = store.recordNotifications([entry({ refId: 'ev-new' })], { nowMs: FIXED, env });
  assert.equal(rec.ok, false);
  assert.equal(rec.added, 0);
  assert.equal(rec.code, CODES.READ_FAILED);
  const seen = store.markNotificationsSeen('alice', null, { nowMs: FIXED, env });
  assert.equal(seen.ok, false);
  assert.equal(seen.changed, 0);
  assert.equal(seen.code, CODES.READ_FAILED);
  const collected = delivery.collectDueDeliveries('alice', { nowMs: FIXED, lookbackMs: 180 * 60000, env });
  assert.equal(collected.ok, false);
  assert.equal(collected.code, CODES.READ_FAILED);
  const tick = delivery.runWorkDeliveryTick({ now: FIXED, actors: ['alice'], env });
  assert.equal(tick.ok, false);
  assert.equal(tick.errors, 1);
  const stats = store.notificationStats(env);
  assert.equal(stats.ok, false);
  assert.equal(stats.code, CODES.READ_FAILED);
  assert.equal(stats.total, 0);

  const inbox = withInboxFile(dirPath, () => views.readInboxView('alice', { nowMs: FIXED }));
  assert.equal(inbox.status, 503);
  assert.equal(inbox.body.object, 'error');
  assert.equal(inbox.body.code, 'demo.storage_error');
  assert.equal('items' in inbox.body, false);

  // 路径仍是目录、内部为空：没有把目录当成可写文件或清空
  assert.equal(fs.statSync(dirPath).isDirectory(), true);
  assert.deepEqual(fs.readdirSync(dirPath), []);
  assert.equal(fs.existsSync(dirPath + '.lock'), false, '锁文件应已释放');
});

test('写盘失败（rename 抛错）：record/mark 返回 ok:false/write_failed，不谎报成功、原文件字节不变；恢复后可写', () => {
  const { env, file } = freshEnv('write-fail');
  const original = Buffer.from(JSON.stringify({ version: 1, items: [entry({ id: 'ntf-old', refId: 'ev-old', fireAt: '2026-12-17T00:00:00.000Z' })] }, null, 2), 'utf8');
  fs.writeFileSync(file, original);

  const realRename = fs.renameSync;
  let injected = 0;
  fs.renameSync = function patchedRename(from, to) {
    if (String(to) === file) {
      injected += 1;
      const error = new Error('injected rename failure');
      error.code = 'EIO';
      throw error;
    }
    return realRename.apply(fs, arguments);
  };
  try {
    const rec = store.recordNotifications([entry({ refId: 'ev-new' })], { nowMs: FIXED, env });
    assert.equal(rec.ok, false, '写盘失败不得返回 ok:true');
    assert.equal(rec.added, 0);
    assert.equal(rec.skipped, 0);
    assert.equal(rec.code, CODES.WRITE_FAILED);
    assert.match(rec.message, /写入失败/);
    assert.equal(injected, 1);
    assertBytes(file, original, 'record 写盘失败后');
    assert.equal(fs.readdirSync(DIR).filter((n) => n.startsWith(path.basename(file) + '.tmp-')).length, 0, '临时文件应清理');

    const seen = store.markNotificationsSeen('alice', null, { nowMs: FIXED, env });
    assert.equal(seen.ok, false, '已读写盘失败不得返回 ok:true');
    assert.equal(seen.changed, 0);
    assert.equal(seen.code, CODES.WRITE_FAILED);
    assert.equal(injected, 2);
    assertBytes(file, original, 'markSeen 写盘失败后');

    // 原有效文件仍可读回旧条目（不是被清空）
    const listed = store.listNotifications('alice', { limit: 50, env });
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].refId, 'ev-old');
  } finally {
    fs.renameSync = realRename;
  }

  // 恢复写盘后可正常写/读
  const ok = store.recordNotifications([entry({ refId: 'ev-new' })], { nowMs: FIXED, env });
  assert.equal(ok.ok, true);
  assert.equal(ok.added, 1);
  const after = store.listNotifications('alice', { limit: 50, env });
  assert.equal(after.total, 2);
  assert.equal(after.items.some((x) => x.refId === 'ev-new'), true);
});

test('inbox：缺失/正常 200；损坏/版本不支持 503 而非 200 空；修复回正常文件后恢复 200', () => {
  const file = path.join(DIR, 'inbox-behavior.json');
  fs.rmSync(file, { force: true });

  let r = withInboxFile(file, () => views.readInboxView('alice', { nowMs: FIXED }));
  assert.equal(r.status, 200);
  assert.equal(r.body.object, 'inbox-view');
  assert.deepEqual(r.body.items, []);
  assert.equal(r.body.total, 0);
  assert.equal(r.body.unread, 0);
  assert.equal(fs.existsSync(file), false, '缺失读不应创建存储文件');

  const validState = {
    version: 1,
    items: [
      entry({ id: 'ntf-keep', refId: 'ev-keep', fireAt: '2026-12-18T01:00:00.000Z', seenAt: null }),
      entry({ id: 'ntf-seen', refId: 'ev-seen', fireAt: '2026-12-18T00:30:00.000Z', seenAt: '2026-12-18T00:35:00.000Z' }),
    ],
  };
  fs.writeFileSync(file, JSON.stringify(validState));
  r = withInboxFile(file, () => views.readInboxView('alice', { nowMs: FIXED }));
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  assert.equal(r.body.unread, 1);
  assert.deepEqual(r.body.items.map((x) => x.id), ['ntf-keep', 'ntf-seen']);

  for (const [label, text] of [
    ['corrupt', '{"version":1,"items":[{"id":"ntf-keep","owner":"alice","kind":"reminder","refId":"ev-keep","fireAt":"2026-12-18T01:00:00.000Z"}]'],
    ['unsupported', JSON.stringify({ version: 2, items: validState.items })],
  ]) {
    const original = Buffer.from(text, 'utf8');
    fs.writeFileSync(file, original);
    r = withInboxFile(file, () => views.readInboxView('alice', { nowMs: FIXED }));
    assert.equal(r.status, 503, label + ' inbox 应 503 而非 200 空');
    assert.deepEqual(r.body, { object: 'error', code: 'demo.storage_error', message: '通知暂时无法读取，请重试' }, label + ' 错误信封');
    assert.equal('items' in r.body, false, label + ' 不得伪装空列表');
    assertBytes(file, original, label + ' inbox 后');
  }

  // 文件修复为合法后自动恢复 200（无需删文件）
  fs.writeFileSync(file, JSON.stringify(validState));
  r = withInboxFile(file, () => views.readInboxView('alice', { nowMs: FIXED }));
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2);
  assert.equal(r.body.unread, 1);
});

test('HTTP inbox 路由：缺失 200 空；损坏/版本不支持 503 错误信封（不再 200 空）+ private,no-store', async () => {
  const file = path.join(DIR, 'inbox-route.json');
  fs.rmSync(file, { force: true });
  const token = auth.issueSession('demo-operator');
  assert.ok(token, '测试会话签发');
  const callInbox = async () => {
    const req = new Request('http://127.0.0.1:3912/api/tomorrow/views/inbox?limit=50', {
      method: 'GET', headers: { 'x-p5-session': token },
    });
    const res = await inboxRoute.GET(req);
    return { status: res.status, cacheControl: String(res.headers.get('cache-control') || ''), body: await res.json() };
  };

  // 缺失 = 合法空 → 200 inbox-view
  let r = await withInboxFileAsync(file, callInbox);
  assert.equal(r.status, 200);
  assert.match(r.cacheControl, /private/);
  assert.match(r.cacheControl, /no-store/);
  assert.equal(r.body.object, 'inbox-view');
  assert.deepEqual(r.body.items, []);
  assert.equal(r.body.total, 0);
  assert.equal(fs.existsSync(file), false, '只读路由不得创建存储文件');

  // 损坏 → 503 demo.storage_error；响应不得是 200 空列表
  const corrupt = Buffer.from('{"version":1,"items":[{"id":"ntf-old","owner":"demo-operator","kind":"reminder","refId":"ev-old","fireAt":"2026-12-17T00:00:00.000Z"}]} broken', 'utf8');
  fs.writeFileSync(file, corrupt);
  r = await withInboxFileAsync(file, callInbox);
  assert.equal(r.status, 503);
  assert.match(r.cacheControl, /private/);
  assert.match(r.cacheControl, /no-store/);
  assert.deepEqual(r.body, { object: 'error', code: 'demo.storage_error', message: '通知暂时无法读取，请重试' });
  assert.equal('items' in r.body, false, '503 响应不得带空 items');
  assertBytes(file, corrupt, 'HTTP inbox 损坏读后');

  // 版本不支持 → 503；保留原文件字节
  const unsupported = Buffer.from(JSON.stringify({ version: 2, items: [] }, null, 2), 'utf8');
  fs.writeFileSync(file, unsupported);
  r = await withInboxFileAsync(file, callInbox);
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'demo.storage_error');
  assert.equal('items' in r.body, false);
  assertBytes(file, unsupported, 'HTTP inbox 不支持版本后');

  // 修复后恢复 200
  fs.writeFileSync(file, JSON.stringify({ version: 1, items: [entry({ id: 'ntf-ok', owner: 'demo-operator', refId: 'ev-ok' })] }));
  r = await withInboxFileAsync(file, callInbox);
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.deepEqual(r.body.items.map((x) => x.id), ['ntf-ok']);
});

async function withInboxFileAsync(file, fn) {
  const prev = process.env.TOMORROW_WORK_NOTIFICATIONS_PATH;
  process.env.TOMORROW_WORK_NOTIFICATIONS_PATH = file;
  try { return await fn(); } finally { process.env.TOMORROW_WORK_NOTIFICATIONS_PATH = prev; }
}

// ── task-119：记录级 schema 校验 ───────────────────────────────────────────────
test('记录级 schema：非法 fireAt/owner/id/kind/refId/空值/类型/可选字段类型 → corrupt，所有读写路径拒绝且原字节 hash 不变', () => {
  const badRecords = [
    ['fireAt-invalid', storedItem({ fireAt: 'invalid' })],
    ['fireAt-empty', storedItem({ fireAt: '' })],
    ['fireAt-whitespace', storedItem({ fireAt: '   ' })],
    ['fireAt-padded-iso', storedItem({ fireAt: ' 2026-12-18T01:00:00.000Z ' })],
    ['fireAt-leading-space', storedItem({ fireAt: ' 2026-12-18T01:00:00.000Z' })],
    ['fireAt-trailing-space', storedItem({ fireAt: '2026-12-18T01:00:00.000Z ' })],
    ['fireAt-padded-tab-newline', storedItem({ fireAt: '\t2026-12-18T01:00:00.000Z\n' })],
    ['fireAt-missing', without(storedItem(), 'fireAt')],
    ['fireAt-number', storedItem({ fireAt: Date.parse('2026-12-18T01:00:00.000Z') })],
    ['fireAt-null', storedItem({ fireAt: null })],
    ['fireAt-object', storedItem({ fireAt: { at: '2026-12-18T01:00:00.000Z' } })],
    ['fireAt-invalid-month', storedItem({ fireAt: '2026-13-01T00:00:00.000Z' })],
    ['fireAt-rollover-day', storedItem({ fireAt: '2026-02-30T00:00:00.000Z' })],
    ['fireAt-invalid-hour', storedItem({ fireAt: '2026-12-18T25:00:00.000Z' })],
    ['owner-missing', without(storedItem(), 'owner')],
    ['owner-empty', storedItem({ owner: '' })],
    ['owner-whitespace', storedItem({ owner: '  \t ' })],
    ['owner-number', storedItem({ owner: 42 })],
    ['owner-object', storedItem({ owner: { id: 'alice' } })],
    ['id-missing', without(storedItem(), 'id')],
    ['id-empty', storedItem({ id: '' })],
    ['id-whitespace', storedItem({ id: '   ' })],
    ['id-number', storedItem({ id: 123 })],
    ['kind-missing', without(storedItem(), 'kind')],
    ['kind-empty', storedItem({ kind: '' })],
    ['kind-whitespace', storedItem({ kind: ' ' })],
    ['kind-number', storedItem({ kind: 7 })],
    ['refId-missing', without(storedItem(), 'refId')],
    ['refId-empty', storedItem({ refId: '' })],
    ['refId-number', storedItem({ refId: 99 })],
    ['title-number', storedItem({ title: 123 })],
    ['text-object', storedItem({ text: { value: 'x' } })],
    ['meta-array', storedItem({ meta: [] })],
    ['meta-null', storedItem({ meta: null })],
    ['meta-string', storedItem({ meta: 'x' })],
    ['createdAt-invalid', storedItem({ createdAt: 'not-a-date' })],
    ['createdAt-number', storedItem({ createdAt: 1797552000000 })],
    ['createdAt-padded', storedItem({ createdAt: ' 2026-12-18T00:00:00.000Z ' })],
    ['seenAt-invalid', storedItem({ seenAt: 'yesterday' })],
    ['seenAt-number', storedItem({ seenAt: 1 })],
    ['seenAt-padded', storedItem({ seenAt: ' 2026-12-18T00:00:00.000Z ' })],
    ['sourceKind-number', storedItem({ sourceKind: 5 })],
    ['sourceObject-array', storedItem({ sourceObject: [] })],
    ['sourceObject-null', storedItem({ sourceObject: null })],
    ['sourceObject-empty-id', storedItem({ sourceObject: { type: 'task', id: '' } })],
    ['sourceObject-type-number', storedItem({ sourceObject: { type: 1, id: 'task-1' } })],
    ['failed-string', storedItem({ failed: 'true' })],
  ];
  for (const [name, bad] of badRecords) {
    const { env, file } = freshEnv('bad-record-' + name);
    const original = Buffer.from(JSON.stringify({ version: 1, items: [bad] }, null, 2), 'utf8');
    fs.writeFileSync(file, original);
    const originalHash = sha256(original);
    const isCorrupt = (e) => e instanceof store.WorkNotificationsStoreError && e.code === CODES.CORRUPT && e.status === 503;

    // 读：即使查的是另一个 owner，也必须先整体校验并报 corrupt（不能跳过坏记录）
    assert.throws(() => store.listNotifications('bob', { env }), isCorrupt, name + ' list 应 corrupt');
    assert.throws(() => delivery.notificationsForActor('bob', { env }), isCorrupt, name + ' notificationsForActor 应 corrupt');

    // 写：另一 owner 正常记录也不得覆盖/清除坏记录
    const rec = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-bob-new', fireAt: '2026-12-18T06:00:00.000Z' })], { nowMs: FIXED, env });
    assert.equal(rec.ok, false, name + ' record 应拒绝');
    assert.equal(rec.added, 0, name + ' record added');
    assert.equal(rec.skipped, 0, name + ' record skipped');
    assert.equal(rec.code, CODES.CORRUPT, name + ' record code');
    assertBytes(file, original, name + ' record 后');
    assert.equal(sha256(fs.readFileSync(file)), originalHash, name + ' 原文件 hash 不得变');

    // mark / collect / tick / stats / inbox 都拒绝
    const seen = store.markNotificationsSeen('bob', null, { nowMs: FIXED, env });
    assert.equal(seen.ok, false, name + ' markSeen 应拒绝');
    assert.equal(seen.changed, 0, name + ' markSeen changed');
    assert.equal(seen.code, CODES.CORRUPT, name + ' markSeen code');
    assertBytes(file, original, name + ' markSeen 后');

    const collected = delivery.collectDueDeliveries('bob', { nowMs: FIXED, lookbackMs: 180 * 60000, env });
    assert.equal(collected.ok, false, name + ' collect 应拒绝');
    assert.equal(collected.added, 0, name + ' collect added');
    assert.equal(collected.code, CODES.CORRUPT, name + ' collect code');
    assertBytes(file, original, name + ' collect 后');

    const tick = delivery.runWorkDeliveryTick({ now: FIXED, actors: ['bob'], env });
    assert.equal(tick.ok, false, name + ' tick 应失败');
    assert.equal(tick.errors, 1, name + ' tick errors');
    assert.equal(tick.added, 0, name + ' tick added');
    assertBytes(file, original, name + ' tick 后');

    const stats = store.notificationStats(env);
    assert.equal(stats.ok, false, name + ' stats ok');
    assert.equal(stats.code, CODES.CORRUPT, name + ' stats code');
    assert.equal(stats.total, 0, name + ' stats 不应把坏记录计入总数');

    const inbox = withInboxFile(file, () => views.readInboxView('bob', { nowMs: FIXED }));
    assert.equal(inbox.status, 503, name + ' inbox 应 503');
    assert.deepEqual(inbox.body, { object: 'error', code: 'demo.storage_error', message: '通知暂时无法读取，请重试' }, name + ' inbox 错误信封');
    assert.equal('items' in inbox.body, false, name + ' inbox 不得伪装空列表');
    assertBytes(file, original, name + ' inbox 后');
    assert.equal(sha256(fs.readFileSync(file)), originalHash, name + ' 全程后 hash 不得变');
  }
});

test('GPT P1-2 复现：坏记录存在时另一 owner 新增正常通知不得覆盖/清除；修复文件后两端可正常读写', () => {
  const { env, file } = freshEnv('p1-2-repro');
  // GPT 复现实例：只有 owner/id/fireAt 且 fireAt 非法（同时缺 kind/refId）
  const original = Buffer.from(JSON.stringify({ version: 1, items: [{ owner: 'alice', id: 'ntf-lost', fireAt: 'invalid' }] }), 'utf8');
  fs.writeFileSync(file, original);
  const originalHash = sha256(original);

  // 另一个 owner 新增一条完全正常的通知：必须 fail-closed，原文件逐字节保留（旧实现会重写并清掉坏记录）
  const rec = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-bob', fireAt: '2026-12-18T05:00:00.000Z' })], { nowMs: FIXED, env });
  assert.equal(rec.ok, false);
  assert.equal(rec.added, 0);
  assert.equal(rec.code, CODES.CORRUPT);
  assertBytes(file, original, '另一 owner 写入后');
  assert.equal(sha256(fs.readFileSync(file)), originalHash, '坏记录原文件 hash 不变（未被覆盖/清除）');
  assert.throws(() => store.listNotifications('bob', { env }), (e) => e.code === CODES.CORRUPT);
  assert.equal(store.notificationStats(env).ok, false);

  // 修复为合法旧数据后：原 alice 记录仍在，bob 也可正常新增/读取（不误伤修复后的数据）
  fs.writeFileSync(file, JSON.stringify({ version: 1, items: [storedItem({ id: 'ntf-alice', owner: 'alice', refId: 'ev-alice' })] }));
  const ok = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-bob', fireAt: '2026-12-18T05:00:00.000Z' })], { nowMs: FIXED, env });
  assert.equal(ok.ok, true);
  assert.equal(ok.added, 1);
  const alice = store.listNotifications('alice', { limit: 50, env });
  const bob = store.listNotifications('bob', { limit: 50, env });
  assert.equal(alice.total, 1);
  assert.equal(alice.items[0].id, 'ntf-alice');
  assert.equal(bob.total, 1);
  assert.equal(bob.items[0].refId, 'ev-bob');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).items.length, 2);
});

test('旧合法/最小字段记录兼容：仅必需五字段/kind:event/可选字段缺省或 null 可读可统计，正常追加不丢旧记录', () => {
  const { env, file } = freshEnv('legacy-compat');
  const legacyItems = [
    // 与 work-health.test 同款最小旧记录：只有必需五字段（title/text/meta/createdAt/seenAt 全缺省）
    { id: 'n1', owner: 'alice', kind: 'reminder', refId: 'ev-1', fireAt: '2026-12-18T01:00:00.000Z' },
    // 历史 kind:'event' + 可选 title/text 存在、seenAt 缺省
    { id: 'n2', owner: 'alice', kind: 'event', refId: 'e1', fireAt: '2026-12-18T02:00:00.000Z', title: '旧标题', text: '旧文案' },
    // seenAt null、meta/createdAt 存在、title/text 为空串
    { id: 'n3', owner: 'alice', kind: 'routine', refId: 'r1', fireAt: '2026-12-18T03:00:00.000Z', title: '', text: '', meta: {}, createdAt: '2026-12-17T00:00:00.000Z', seenAt: null },
    // 全部合法可选字段（source*/origin/failed）都通过；seenAt 为合法时间
    {
      id: 'n4', owner: 'bob', kind: 'task_due', refId: 't1', fireAt: '2026-12-18T04:00:00.000Z',
      title: '交房租', text: '到点提醒：交房租', meta: { taskId: 't1' },
      seenAt: '2026-12-18T04:05:00.000Z', createdAt: '2026-12-18T04:00:00.000Z',
      sourceKind: 'task_due', sourceBasis: 'derived_from_task_dueAt', sourceObject: { type: 'task', id: 't1' }, source: 'unit-test', origin: 'workDelivery', failed: false,
      futureAdditiveField: 'keep-me',
    },
  ];
  fs.writeFileSync(file, JSON.stringify({ version: 1, items: legacyItems }));

  const stats = store.notificationStats(env);
  assert.deepEqual({ ok: stats.ok, total: stats.total, failCount: stats.failCount }, { ok: true, total: 4, failCount: 0 });
  const alice = store.listNotifications('alice', { limit: 50, env });
  assert.equal(alice.total, 3);
  assert.equal(alice.unread, 3, '缺省 seenAt 的旧记录按未读处理');
  assert.deepEqual(alice.items.map((x) => x.id), ['n3', 'n2', 'n1'], '旧记录按 fireAt 降序可读');
  assert.equal(alice.items[1].kind, 'event');
  const bob = store.listNotifications('bob', { limit: 50, env });
  assert.equal(bob.total, 1);
  assert.equal(bob.unread, 0);
  assert.equal(bob.items[0].id, 'n4');

  // 正常新增：旧记录（含最小五字段记录）全部保留，不被清理/误杀
  const rec = store.recordNotifications([entry({ owner: 'alice', refId: 'ev-new', fireAt: '2026-12-18T05:00:00.000Z' })], { nowMs: FIXED, env });
  assert.equal(rec.ok, true);
  assert.equal(rec.added, 1);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.items.map((x) => x.id).sort(), ['n1', 'n2', 'n3', 'n4', rec.items[0].id].sort());
  assert.equal(onDisk.items.find((x) => x.id === 'n4').futureAdditiveField, 'keep-me', '未知 additive 字段应保留而不是误判 corrupt');
  const after = store.listNotifications('alice', { limit: 50, env });
  assert.equal(after.total, 4);
  assert.equal(after.unread, 4);
  // 旧记录 n1 仍可标记已读（只改 seenAt，其它不变）
  const seen = store.markNotificationsSeen('alice', ['n1'], { nowMs: FIXED, env });
  assert.deepEqual(seen, { ok: true, changed: 1 });
  const afterSeen = store.listNotifications('alice', { limit: 50, env });
  assert.equal(afterSeen.unread, 3);
  assert.equal(afterSeen.items.find((x) => x.id === 'n1').seenAt, new Date(FIXED).toISOString());
});

test('待写入条目非法：recordNotifications 返回 corrupt、不创建/不部分写入，原文件字节不变；正常条目仍可写', () => {
  const { env, file } = freshEnv('incoming-invalid');
  const badIncoming = [
    ['fireAt-invalid', entry({ fireAt: 'invalid' })],
    ['fireAt-empty', entry({ fireAt: '' })],
    ['fireAt-missing', (() => { const x = entry(); delete x.fireAt; return x; })()],
    ['fireAt-rollover', entry({ fireAt: '2026-02-30T00:00:00.000Z' })],
    ['fireAt-number', entry({ fireAt: 1797555600000 })],
    ['fireAt-padded-iso', entry({ fireAt: ' 2026-12-18T12:00:00.000Z ' })],
    ['fireAt-leading-space', entry({ fireAt: ' 2026-12-18T12:00:00.000Z' })],
    ['fireAt-trailing-space', entry({ fireAt: '2026-12-18T12:00:00.000Z ' })],
    ['fireAt-padded-tab', entry({ fireAt: '\t2026-12-18T12:00:00.000Z\n' })],
    ['owner-empty', entry({ owner: '' })],
    ['owner-whitespace', entry({ owner: '   ' })],
    ['owner-number', entry({ owner: 42 })],
    ['kind-empty', entry({ kind: '' })],
    ['kind-number', entry({ kind: 7 })],
    ['refId-empty', entry({ refId: '' })],
    ['refId-object', entry({ refId: { id: 'ev-1' } })],
    ['meta-array', entry({ meta: [] })],
  ];
  // 缺失文件上写非法条目：报 corrupt 且不创建文件
  for (const [name, bad] of badIncoming) {
    const rec = store.recordNotifications([bad], { nowMs: FIXED, env });
    assert.equal(rec.ok, false, name + ' 应拒绝');
    assert.equal(rec.added, 0, name + ' added');
    assert.equal(rec.skipped, 0, name + ' skipped');
    assert.equal(rec.code, CODES.CORRUPT, name + ' code');
    assert.equal(fs.existsSync(file), false, name + ' 非法条目不应创建文件');
  }

  // 已有合法文件：合法+非法混合批次整批拒绝（不部分写入），原字节不变
  const original = Buffer.from(JSON.stringify({ version: 1, items: [storedItem({ id: 'ntf-keep', owner: 'alice', refId: 'ev-keep' })] }, null, 2), 'utf8');
  fs.writeFileSync(file, original);
  for (const [name, bad] of badIncoming) {
    const rec = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-bob-ok', fireAt: '2026-12-18T05:00:00.000Z' }), bad], { nowMs: FIXED, env });
    assert.equal(rec.ok, false, name + ' 混合批次应整批拒绝');
    assert.equal(rec.added, 0, name + ' 混合批次 added');
    assert.equal(rec.code, CODES.CORRUPT, name + ' 混合批次 code');
    assertBytes(file, original, name + ' 混合批次后');
  }

  // 正常条目照常写入/读取
  const ok = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-bob-ok', fireAt: '2026-12-18T05:00:00.000Z' })], { nowMs: FIXED, env });
  assert.equal(ok.ok, true);
  assert.equal(ok.added, 1);
  assert.equal(store.listNotifications('bob', { limit: 50, env }).total, 1);
  assert.equal(store.listNotifications('alice', { limit: 50, env }).total, 1);
});

test('inbox 补收失败但读取成功：200 带 degraded:true（不冒充正常/空、不丢已保存列表）；锁释放后恢复并落库', async () => {
  const { env, file } = freshEnv('inbox-degraded');
  const savedState = { version: 1, items: [storedItem({ id: 'ntf-keep', owner: 'alice', refId: 'ev-keep', fireAt: '2026-12-18T01:00:00.000Z' })] };
  const original = Buffer.from(JSON.stringify(savedState, null, 2), 'utf8');
  fs.writeFileSync(file, original);

  // 造一条已到点的例程投递：readInboxView 惰性补收时会有待写入条目（走 withFileLock 写路径）。
  const routines = await import('./routines/service.js');
  const created = routines.createRoutine('alice', { title: '补收锁测试', schedule: { type: 'daily', at: '09:00' }, action: { type: 'message', text: '补收锁测试提醒' } });
  assert.equal(created.status, 200, '创建例程: ' + JSON.stringify(created).slice(0, 200));
  const routine = created.body.routine;
  const nextRunMs = Date.parse(routine.nextRunAt);
  const tick = routines.tickRoutines({ actor: 'alice', now: nextRunMs + 30 * 1000 });
  assert.equal(tick.status, 200, '例程 tick: ' + JSON.stringify(tick).slice(0, 200));
  assert.equal(tick.body.totals.executed, 1, '例程到点执行一次');
  const at = nextRunMs + 60 * 1000;

  // 用未过期锁文件占住通知存储锁：recordNotifications 获取锁失败（write_failed）→ collect 返回 ok:false；
  // 但通知文件本身可读，readInboxView 必须仍 200 并带 degraded:true，而不是静默当正常/最新。
  const lockFile = file + '.lock';
  fs.writeFileSync(lockFile, String(process.pid), 'utf8');
  try {
    const inbox = withInboxFile(file, () => views.readInboxView('alice', { nowMs: at }));
    assert.equal(inbox.status, 200, '补收失败但读取成功仍应 200（已保存列表可展示）');
    assert.equal(inbox.body.degraded, true, '补收失败必须带 degraded:true，不得静默当最新');
    assert.equal(inbox.body.object, 'inbox-view');
    assert.equal(inbox.body.total, 1);
    assert.equal(inbox.body.unread, 1);
    assert.deepEqual(inbox.body.items.map((x) => x.id), ['ntf-keep'], '不丢已保存提醒');
    assert.deepEqual(Object.keys(inbox.body).sort(), ['degraded', 'items', 'object', 'schemaVersion', 'serverNow', 'total', 'unread'], '降级只加安全布尔，不携带内部错误/路径/owner 细节');
    assertBytes(file, original, '补收失败后原通知文件不得被改写');
    assert.equal(fs.existsSync(lockFile), true, '外部锁文件不被删除/覆盖');
  } finally {
    try { fs.unlinkSync(lockFile); } catch {}
  }

  // 锁释放后重试：补收成功落库，响应恢复标准形状（无 degraded 字段），新例程通知可读
  const recovered = withInboxFile(file, () => views.readInboxView('alice', { nowMs: at }));
  assert.equal(recovered.status, 200);
  assert.equal('degraded' in recovered.body, false, '恢复正常后响应不得残留 degraded');
  assert.equal(recovered.body.total, 2, '补收成功应新增例程通知');
  assert.equal(recovered.body.items.some((x) => x.kind === 'routine' && x.id !== 'ntf-keep'), true);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.items.length, 2);
  assert.equal(onDisk.items.some((x) => x.id === 'ntf-keep'), true, '旧通知保留');
});

// ── task-122：GPT 二次复审 P1-2 尾（fireAt 校验/清理解析口径统一）──────────────────
test('GPT 二次复审复现 1：带首尾空白的 fireAt 记录判 corrupt，stats 不谎报 total:1；另一 owner 新增不删除/不覆盖原文件', () => {
  const { env, file } = freshEnv('gpt2-padded-record');
  const padded = ' 2026-12-18T12:00:00.000Z ';
  assert.equal(Number.isFinite(Date.parse(padded)), false, '前提：Node 对带首尾空白的 ISO 原串 Date.parse 为 NaN');
  const original = Buffer.from(JSON.stringify({
    version: 1,
    items: [storedItem({ id: 'ntf-padded-old', owner: 'alice', refId: 'ev-padded-old', fireAt: padded })],
  }, null, 2), 'utf8');
  fs.writeFileSync(file, original);
  const originalHash = sha256(original);

  // 旧 bug：校验 trim 后通过 → stats ok:true total:1；现在同一解析口径下必须判 corrupt 且不谎报可读总数
  const stats = store.notificationStats(env);
  assert.equal(stats.ok, false, '带空格 fireAt 的记录不得被当正常数据统计');
  assert.equal(stats.code, CODES.CORRUPT);
  assert.equal(stats.total, 0, '损坏存储不得谎报 total:1');
  assert.equal(stats.failCount, 0);
  for (const who of ['alice', 'bob']) {
    assert.throws(() => store.listNotifications(who, { limit: 50, env }), (e) => e.code === CODES.CORRUPT && e.status === 503, who + ' list 应 corrupt');
  }

  // 另一 owner 新增正常通知：必须拒绝写；原文件字节/hash 不变；原记录仍在磁盘上（不被 cleanup 当 NaN 静默删除）
  const rec = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-bob-new', fireAt: '2026-12-18T05:00:00.000Z' })], { nowMs: FIXED, env });
  assert.equal(rec.ok, false, '另一 owner 写入应被拒');
  assert.equal(rec.added, 0);
  assert.equal(rec.skipped, 0);
  assert.deepEqual(rec.items, []);
  assert.equal(rec.code, CODES.CORRUPT);
  assertBytes(file, original, '另一 owner 新增被拒后');
  assert.equal(sha256(fs.readFileSync(file)), originalHash, '原文件 hash 不变（未删除/未覆盖原记录）');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.items.length, 1);
  assert.equal(disk.items[0].id, 'ntf-padded-old');
  assert.equal(disk.items[0].fireAt, padded, '坏记录原样保留供人工修复，不被 cleanup 抹掉');

  // collect/tick/inbox 同样拒绝且不改字节
  const collected = delivery.collectDueDeliveries('bob', { nowMs: FIXED, lookbackMs: 180 * 60000, env });
  assert.equal(collected.ok, false);
  assert.equal(collected.code, CODES.CORRUPT);
  assertBytes(file, original, 'collect 后');
  const tick = delivery.runWorkDeliveryTick({ now: FIXED, actors: ['bob'], env });
  assert.equal(tick.ok, false);
  assert.equal(tick.errors, 1);
  assertBytes(file, original, 'tick 后');
  const inbox = withInboxFile(file, () => views.readInboxView('alice', { nowMs: FIXED }));
  assert.equal(inbox.status, 503, 'inbox 应 503 而不是 200 空/1 条');
  assert.equal(inbox.body.code, 'demo.storage_error');
  assert.equal('items' in inbox.body, false);
  assertBytes(file, original, 'inbox 后');
});

test('GPT 二次复审复现 2：新增带前后空格 fireAt 的通知不得 ok:true/added:1 而 storedCount=0', () => {
  const { env, file } = freshEnv('gpt2-padded-incoming');
  const padded = ' 2026-12-18T12:00:00.000Z ';
  assert.equal(Number.isFinite(Date.parse(padded)), false, '前提：Node 对带首尾空白的 ISO 原串 Date.parse 为 NaN');

  // A) 缺失文件上新增带空格 fireAt：应 corrupt 拒绝，不创建文件，不能报 ok:true/added:1
  const a = store.recordNotifications([entry({ owner: 'alice', refId: 'ev-padded-new', fireAt: padded })], { nowMs: FIXED, env });
  assert.equal(a.ok, false);
  assert.equal(a.added, 0);
  assert.equal(a.skipped, 0);
  assert.deepEqual(a.items, []);
  assert.equal(a.code, CODES.CORRUPT);
  assert.equal(fs.existsSync(file), false, '非法新增不应创建文件');

  // B) 已有合法文件 + 另一 owner 新增带空格 fireAt：整批拒绝，原文件字节不变、storedCount 不变
  const original = Buffer.from(JSON.stringify({
    version: 1,
    items: [storedItem({ id: 'ntf-keep', owner: 'alice', refId: 'ev-keep' })],
  }, null, 2), 'utf8');
  fs.writeFileSync(file, original);
  const b = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-padded-new', fireAt: padded })], { nowMs: FIXED, env });
  assert.equal(b.ok, false);
  assert.equal(b.added, 0, '不得报 added=1');
  assert.equal(b.skipped, 0);
  assert.deepEqual(b.items, []);
  assert.equal(b.code, CODES.CORRUPT);
  assertBytes(file, original, '带空格新增被拒后');
  let disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.items.length, 1, 'storedCount 不变（不会报 added 后实际 0 条）');
  assert.equal(disk.items[0].id, 'ntf-keep');
  assert.equal(store.listNotifications('bob', { limit: 50, env }).total, 0);
  assert.equal(store.listNotifications('alice', { limit: 50, env }).total, 1);

  // C) 合法新条 + 带空格条目混合批次：整批拒绝，不部分写入、不报 added=1
  const c = store.recordNotifications([
    entry({ owner: 'bob', refId: 'ev-valid-new', fireAt: '2026-12-18T05:00:00.000Z' }),
    entry({ owner: 'carol', refId: 'ev-padded-new', fireAt: padded }),
  ], { nowMs: FIXED, env });
  assert.equal(c.ok, false);
  assert.equal(c.added, 0);
  assert.deepEqual(c.items, []);
  assert.equal(c.code, CODES.CORRUPT);
  assertBytes(file, original, '混合批次被拒后');
  assert.equal(store.listNotifications('bob', { limit: 50, env }).total, 0, '合法条目不得被部分写入');

  // D) 去掉首尾空白后正常写入：ok:true added:1 且真实落盘 1 条
  const fixed = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-valid-new', fireAt: '2026-12-18T05:00:00.000Z' })], { nowMs: FIXED, env });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.added, 1);
  assert.equal(fixed.items.length, 1);
  assert.equal(fixed.items[0].fireAt, '2026-12-18T05:00:00.000Z');
  disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.items.length, 2, '新增报告 added=1 必须真实落盘');
  assert.equal(disk.items.some((it) => it.owner === 'bob' && it.refId === 'ev-valid-new' && it.fireAt === '2026-12-18T05:00:00.000Z'), true);
});

test('写入统计与最终持久化一致：被保留期/每 owner 200 条上限清理的新增不计 added/items，返回 items 均真实落盘', () => {
  // A) 14 天保留期：合法但过期的新增被清理 → added=0/items=[]/pruned=1，不谎报成功写入
  const { env, file } = freshEnv('stats-consistency');
  const existing = storedItem({ id: 'ntf-alice-keep', owner: 'alice', refId: 'ev-keep', fireAt: '2026-12-18T10:00:00.000Z' });
  fs.writeFileSync(file, JSON.stringify({ version: 1, items: [existing] }, null, 2));
  const expiredFireAt = '2026-11-01T00:00:00.000Z';
  assert.equal(Date.parse(expiredFireAt) < FIXED - 14 * 24 * 3600e3, true, '前提：该条早于 14 天保留期');
  const expired = store.recordNotifications([entry({ owner: 'bob', refId: 'ev-expired', fireAt: expiredFireAt })], { nowMs: FIXED, env });
  assert.equal(expired.ok, true);
  assert.equal(expired.added, 0, '被 14 天清理的新增不得计 added');
  assert.deepEqual(expired.items, [], '返回 items 必须是最终保存的条目');
  assert.equal(expired.pruned, 1);
  let disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(disk.items.map((x) => x.id), ['ntf-alice-keep'], '过期新增未落盘、旧记录保留');
  assert.equal(store.listNotifications('bob', { limit: 50, env }).total, 0);
  assert.equal(store.notificationStats(env).total, 1);

  // B) 混合批次：只计最终落盘的 1 条；返回 items 全部可从磁盘读回，added === items.length
  const mixed = store.recordNotifications([
    entry({ owner: 'bob', refId: 'ev-bob-new', fireAt: '2026-12-18T11:00:00.000Z' }),
    entry({ owner: 'carol', refId: 'ev-carol-expired', fireAt: expiredFireAt }),
  ], { nowMs: FIXED, env });
  assert.equal(mixed.ok, true);
  assert.equal(mixed.added, 1, '只计最终落盘的新增');
  assert.equal(mixed.items.length, 1);
  assert.equal(mixed.pruned, 1);
  assert.equal(mixed.items[0].owner, 'bob');
  disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.items.length, 2);
  const keys = new Set(disk.items.map((it) => [it.owner, it.kind, it.refId, it.fireAt].join('|')));
  for (const it of mixed.items) assert.equal(keys.has([it.owner, it.kind, it.refId, it.fireAt].join('|')), true, '返回的 items 必须真实落盘');
  assert.equal(mixed.added, mixed.items.length);
  assert.equal(store.listNotifications('bob', { limit: 50, env }).total, 1);
  assert.equal(store.listNotifications('carol', { limit: 50, env }).total, 0);

  // C) 每 owner 200 条上限：新条早于该 owner 已有 200 条（但仍在 14 天内）→ 被上限清理，added=0/pruned=1
  const capEnv = freshEnv('stats-consistency-cap');
  const capItems = [];
  const base = Date.parse('2026-12-05T00:00:00.000Z');
  for (let i = 0; i < 200; i += 1) {
    capItems.push(storedItem({ id: 'ntf-cap-' + i, owner: 'carol', kind: 'reminder', refId: 'ev-cap-' + i, fireAt: new Date(base + i * 60000).toISOString() }));
  }
  fs.writeFileSync(capEnv.file, JSON.stringify({ version: 1, items: capItems }, null, 2));
  const capRec = store.recordNotifications([entry({ owner: 'carol', refId: 'ev-cap-oldest', fireAt: '2026-12-04T23:00:00.000Z' })], { nowMs: FIXED, env: capEnv.env });
  assert.equal(capRec.ok, true);
  assert.equal(capRec.added, 0, '被每 owner 200 条上限清理的新增不得计 added');
  assert.deepEqual(capRec.items, []);
  assert.equal(capRec.pruned, 1);
  let capDisk = JSON.parse(fs.readFileSync(capEnv.file, 'utf8'));
  assert.equal(capDisk.items.length, 200, '每 owner 保留 200 条不变');
  assert.equal(capDisk.items.some((x) => x.refId === 'ev-cap-oldest'), false);
  assert.equal(store.listNotifications('carol', { limit: 200, env: capEnv.env }).total, 200);

  // D) 同一 owner 已有 200 条但新条最新 → 保留新条、清最旧一条；added=1/items=1 且真实落盘
  const newerFireAt = new Date(base + 200 * 60000).toISOString();
  const capNew = store.recordNotifications([entry({ owner: 'carol', refId: 'ev-cap-newest', fireAt: newerFireAt })], { nowMs: FIXED, env: capEnv.env });
  assert.equal(capNew.ok, true);
  assert.equal(capNew.added, 1);
  assert.equal(capNew.items.length, 1);
  assert.equal(capNew.items[0].refId, 'ev-cap-newest');
  assert.equal(capNew.pruned, undefined, '未清理新增时不返回 pruned');
  capDisk = JSON.parse(fs.readFileSync(capEnv.file, 'utf8'));
  assert.equal(capDisk.items.length, 200);
  assert.equal(capDisk.items.some((x) => x.refId === 'ev-cap-newest' && x.fireAt === newerFireAt), true, '新增报告 added=1 的记录必须真实落盘');
  assert.equal(capDisk.items.some((x) => x.refId === 'ev-cap-0'), false, '最旧一条被保留策略清理');
});
