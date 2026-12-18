// work-notifications-store.test.mjs —— task-117：通知存储读取异常禁止当空覆盖 + 调用/inbox 错误传播回归。
// 覆盖：
//   1) 文件不存在 = 合法空（只读不建文件）；正常写入创建文件；读写往返/去重/已读/来源字段不变；
//   2) 损坏 JSON = 读取抛 WorkNotificationsStoreError；record/mark/collect/tick 全部失败且原文件字节不变；
//      stats 带 ok:false/code（不抛错）；inbox 返回 503 错误信封而不是 200 空；
//   3) 损坏形状（null/数组/标量/items 非数组/非法条目）= corrupt；版本不支持（缺 version/0/2/字符串/null）= unsupported_schema；
//      均拒绝写入并保留原文件字节；inbox 503；
//   4) 读失败（路径被目录占用 EISDIR）= read_failed；读/写路径都报错、不覆盖、inbox 503；
//   5) 写盘失败（rename 抛错）= record/mark 返回 ok:false/write_failed，原文件字节不变、不谎报成功；恢复后可正常写；
//   6) inbox 行为：缺失/正常 200；损坏/版本不支持 503（无 items 字段）；修复后恢复 200。
// 隔离：临时目录 + 独立 TOMORROW_WORK_NOTIFICATIONS_PATH；不写主仓 data；不调模型；不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
