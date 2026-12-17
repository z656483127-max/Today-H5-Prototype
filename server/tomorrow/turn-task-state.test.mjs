// Phase2C-1 Turn Engine 只读任务状态读取模型测试（2026-12-17）：
// 真实临时 SQLite（mkdtemp + STORE_DATA_DIR 隔离；全部迁移由 server/store/sqlite.js 首次 ensure 应用）
// ＋真实账号模式（TOMORROW_AUTHN_ENABLED=1，owner 按 actor 分区）＋真实 store tasks.create/update 写入夹具；
// 每次读取直调 readTurnTaskState（不 mock 存储、不读生产 data/app.sqlite）。
// 覆盖：空库/默认参数、两 owner 隔离、全量任务口径（含 done/cancelled）、白名单字段（排除 description/result/checkpoint 等）、
// 字段映射（dueAt ms→ISO、缺失→null、projectId/version/createdAt/updatedAt）、limit/hasMore（含默认 50 与 51 条上界）、
// 更新/改状态/完成后新鲜读取（无缓存、完成后仍返回）、返回值不共享可变引用、非法入参、已初始化后读前后零写入、读取失败不吞、
// 源码静态只读边界（唯一 import listTasks / 无写函数 / 无 fs·db·network·process.env）、脏 id 防护（对象/数组等非标量→null 且不泄露秘密）。
// 清理：test.after 关闭本进程 SQLite 单例并删除 mkdtemp 目录。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-task-state-'));
// 必须在动态 import 之前固定隔离环境（server/store/sqlite.js 在模块加载时读取 STORE_DATA_DIR / STORE_BACKEND）。
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_AUTHN_ENABLED = '1'; // 账号模式：owner 按 actor 分区，才能验真实 actor 隔离
process.env.TOMORROW_AUTHN_DB = path.join(dir, 'authn.sqlite');
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_TASK_BOARD = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'turn-task-state-test-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

const url = (relative) => pathToFileURL(path.join(ROOT, ...relative.split('/'))).href;
const { readTurnTaskState } = await import(url('server/tomorrow/turnEngine/taskState.js'));
const { storeForOwner } = await import(url('server/tomorrow/authn/ownerStore.js'));
const { changeTaskDisposition } = await import(url('server/tomorrow/application/tasks.js'));
const { ensureSqlite } = await import(url('server/store/sqlite.js'));
const { createProject } = await import(url('server/tomorrow/projects/projectStore.js'));
const { updateTaskOrganization } = await import(url('server/tomorrow/projects/taskGraphStore.js'));

const TZ_SH = 'Asia/Shanghai';
const READ_AT_MS = Date.parse('2026-12-17T08:00:00.000Z');
const READ_AT = '2026-12-17T08:00:00.000Z';
const TASK_KEYS = ['id', 'title', 'status', 'disposition', 'dueAt', 'completedAt', 'updatedAt', 'createdAt', 'projectId', 'version'];
const RESPONSE_KEYS = ['ok', 'readAt', 'timeZone', 'tasks', 'hasMore', 'returned', 'limit'];
const FORBIDDEN_TASK_KEYS = ['description', 'result', 'checkpoint', 'summary', 'progress', 'labels', 'outputFiles',
  'conversationId', 'threadId', 'taskType', 'owner', 'ownerId', 'leaseUntil', 'leaseToken', 'workerId',
  'memoryRefs', 'salience', 'freshUntil', 'duePrecision', 'boardStatus', 'boardOrder', 'parentId', 'priority',
  'tags', 'dependsOn', 'executionStatus', 'name', 'attempt', 'sourceKind'];

// 先完成真实 SQLite 初始化（迁移/种子/ensure 是既有存储首次访问行为）；此后所有读取必须零写入。
ensureSqlite();

const database = () => ensureSqlite();
const totalChanges = () => database().prepare('SELECT total_changes() AS n').get().n;
const rawTask = (id) => database().prepare('SELECT * FROM tasks WHERE id = ?').get(String(id));
const rawTaskCount = () => database().prepare('SELECT COUNT(*) AS n FROM tasks').get().n;

let seq = 0;
function nextId() {
  seq += 1;
  return 'tts-task-' + seq;
}

// 写入夹具：走 owner 作用域的 store.tasks.create（等价应用层 owner 写入口径，ownerId 由 storeForOwner 注入）。
function createTask(actor, { id = nextId(), name = '任务-' + id, description = '描述-' + id, status = 'queued', ...rest } = {}) {
  const created = storeForOwner(actor).tasks.create({ id, name, description, status, ...rest });
  assert.equal(created.ok, true, 'fixture task create should succeed');
  return id;
}

// 直接向真实临时库写入 result_json/checkpoint_json 正文，验证读取投影确实不返回这些大/敏感字段。
function injectStoredContent(id, { result, checkpoint } = {}) {
  database().prepare('UPDATE tasks SET result_json = ?, checkpoint_json = ? WHERE id = ?').run(
    result === undefined ? null : JSON.stringify(result),
    checkpoint === undefined ? null : JSON.stringify(checkpoint),
    String(id),
  );
}

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('空库：ok/readAt/timeZone/空 tasks/hasMore=false/returned=0/limit=50；缺省参数取当前时刻与 limit=50', () => {
  const result = readTurnTaskState('owner-empty', { nowMs: READ_AT_MS });
  assert.deepEqual(result, { ok: true, readAt: READ_AT, timeZone: TZ_SH, tasks: [], hasMore: false, returned: 0, limit: 50 });
  assert.deepEqual(Object.keys(result), RESPONSE_KEYS);

  const before = Date.now();
  const defaults = readTurnTaskState('owner-empty');
  const after = Date.now();
  assert.equal(defaults.ok, true);
  assert.equal(defaults.readAt, new Date(Date.parse(defaults.readAt)).toISOString(), 'readAt 是 ISO 字符串');
  const at = Date.parse(defaults.readAt);
  assert.ok(Number.isFinite(at) && at >= before && at <= after, '默认 nowMs 取调用时刻');
  assert.equal(defaults.timeZone, TZ_SH);
  assert.deepEqual(defaults.tasks, []);
  assert.equal(defaults.hasMore, false);
  assert.equal(defaults.returned, 0);
  assert.equal(defaults.limit, 50);
});

test('两 owner 隔离＋全量任务口径（含 pending/done/cancelled）＋白名单排除 description/result/checkpoint 等＋读取零写', async () => {
  const A = 'owner-iso-alpha';
  const B = 'owner-iso-beta';
  // A：活跃（带私密正文/结果/检查点/标签/输出文件）、已完成、已取消；B：活跃＋已完成。交替写入验证按 owner 各自排序。
  const aActive = createTask(A, {
    id: 'tts-iso-a-active', name: 'A-进行中-私有', description: 'SECRET-DESC-A-ACTIVE', status: 'queued',
    dueAt: Date.parse('2026-12-20T02:00:00.000Z'), createdAt: '2026-12-17T01:00:00.000Z', updatedAt: '2026-12-17T01:00:00.000Z',
    labels: ['LABEL-SECRET-A'], outputFiles: [{ name: 'OUTPUT-SECRET-A' }],
  });
  injectStoredContent(aActive, {
    result: { title: 'RESULT-TITLE-SECRET-A', secret: 'RESULT-SECRET-A' },
    checkpoint: { progress: 42, secret: 'CHECKPOINT-SECRET-A' },
  });
  const aDone = createTask(A, {
    id: 'tts-iso-a-done', name: 'A-已完成', description: 'SECRET-DESC-A-DONE', status: 'succeeded',
    createdAt: '2026-12-17T01:01:00.000Z', updatedAt: '2026-12-17T01:01:00.000Z',
  });
  const bActive = createTask(B, {
    id: 'tts-iso-b-active', name: 'B-私有-活跃', description: 'SECRET-DESC-B-ACTIVE', status: 'queued',
    createdAt: '2026-12-17T01:02:00.000Z', updatedAt: '2026-12-17T01:02:00.000Z',
  });
  const aCancelled = createTask(A, {
    id: 'tts-iso-a-cancelled', name: 'A-已取消', description: 'SECRET-DESC-A-CANCELLED', status: 'queued',
    createdAt: '2026-12-17T01:03:00.000Z', updatedAt: '2026-12-17T01:03:00.000Z',
  });
  const bDone = createTask(B, {
    id: 'tts-iso-b-done', name: 'B-私有-完成', description: 'SECRET-DESC-B-DONE', status: 'succeeded',
    createdAt: '2026-12-17T01:04:00.000Z', updatedAt: '2026-12-17T01:04:00.000Z',
  });
  // 用真实应用处置函数完成/取消（CAS 写路径），确认读取看到的是落库后的真实状态。
  assert.equal((await changeTaskDisposition(A, aDone, 'complete')).status, 200);
  assert.equal((await changeTaskDisposition(A, aCancelled, 'cancel')).status, 200);
  assert.equal((await changeTaskDisposition(B, bDone, 'complete')).status, 200);

  const snapA = rawTask(aActive);
  const snapB = rawTask(bActive);
  const changesBefore = totalChanges();
  const resultA = readTurnTaskState(A, { nowMs: READ_AT_MS });
  const resultB = readTurnTaskState(B, { nowMs: READ_AT_MS });
  assert.equal(totalChanges(), changesBefore, '只读：两次读取前后连接 total_changes 不变（零写入）');
  assert.deepEqual(rawTask(aActive), snapA, '读取前后该行逐字段不变');
  assert.deepEqual(rawTask(bActive), snapB, '读取前后该行逐字段不变');

  // A：只看到自己的 3 条（含 done/cancelled，全量口径不过滤），最新创建在前；不混入 B。
  assert.deepEqual(Object.keys(resultA), RESPONSE_KEYS);
  assert.equal(resultA.ok, true);
  assert.equal(resultA.readAt, READ_AT);
  assert.equal(resultA.timeZone, TZ_SH);
  assert.equal(resultA.limit, 50);
  assert.equal(resultA.returned, 3);
  assert.equal(resultA.hasMore, false);
  assert.deepEqual(resultA.tasks.map((t) => t.id), [aCancelled, aDone, aActive], '最新在前且含 pending/done/cancelled 全部任务');
  const ownA = new Map(resultA.tasks.map((t) => [t.id, t]));
  assert.equal(ownA.get(aActive).disposition, 'pending');
  assert.equal(ownA.get(aActive).status, 'queued');
  assert.equal(ownA.get(aDone).disposition, 'done');
  assert.equal(ownA.get(aDone).status, 'succeeded');
  assert.ok(ownA.get(aDone).completedAt, '完成后 completedAt 有值');
  assert.equal(ownA.get(aCancelled).disposition, 'cancelled');
  assert.equal(ownA.get(aCancelled).status, 'canceled');
  for (const task of [...resultA.tasks, ...resultB.tasks]) {
    assert.deepEqual(Object.keys(task), TASK_KEYS, '只返回紧凑白名单字段且键序固定');
    for (const key of FORBIDDEN_TASK_KEYS) assert.ok(!Object.hasOwn(task, key), '不外泄非白名单字段：' + key);
  }
  const jsonA = JSON.stringify(resultA);
  for (const hidden of [bActive, bDone, 'B-私有-活跃', 'B-私有-完成', 'SECRET-DESC-A-ACTIVE', 'SECRET-DESC-A-DONE',
    'SECRET-DESC-A-CANCELLED', 'RESULT-TITLE-SECRET-A', 'RESULT-SECRET-A', 'CHECKPOINT-SECRET-A',
    'LABEL-SECRET-A', 'OUTPUT-SECRET-A', 'SECRET-DESC-B-ACTIVE', 'SECRET-DESC-B-DONE']) {
    assert.ok(!jsonA.includes(hidden), 'A 的读取不泄露他人任务或已排除的敏感/大字段：' + hidden);
  }

  // B：只看到自己的 2 条，看不到 A 的（反向隔离）。
  assert.equal(resultB.ok, true);
  assert.equal(resultB.returned, 2);
  assert.equal(resultB.hasMore, false);
  assert.deepEqual(resultB.tasks.map((t) => t.id), [bDone, bActive]);
  assert.equal(resultB.tasks[0].disposition, 'done');
  assert.equal(resultB.tasks[1].title, 'B-私有-活跃');
  const jsonB = JSON.stringify(resultB);
  for (const hidden of [aActive, aDone, aCancelled, 'A-进行中-私有', 'A-已完成', 'A-已取消', 'SECRET-DESC-A-ACTIVE',
    'SECRET-DESC-A-DONE', 'SECRET-DESC-A-CANCELLED', 'RESULT-TITLE-SECRET-A', 'RESULT-SECRET-A',
    'CHECKPOINT-SECRET-A', 'LABEL-SECRET-A', 'OUTPUT-SECRET-A', 'SECRET-DESC-B-ACTIVE', 'SECRET-DESC-B-DONE']) {
    assert.ok(!jsonB.includes(hidden), 'B 的读取不泄露 A 的任务或已排除的敏感/大字段：' + hidden);
  }
});

test('字段投影：title 来自 name、dueAt ms→ISO、缺失时间/项目→null、projectId/version/createdAt/updatedAt 准确、默认 disposition=pending', () => {
  const actor = 'owner-fields';
  const bare = createTask(actor, {
    id: 'tts-field-bare', name: '字段-缺省', status: null,
    createdAt: '2026-12-17T02:00:00.000Z', updatedAt: '2026-12-17T02:00:00.000Z',
  });
  const full = createTask(actor, {
    id: 'tts-field-full', name: '字段-完整', description: 'SECRET-FIELD-DESC', status: 'queued',
    dueAt: Date.parse('2026-12-20T02:30:00.000Z'), createdAt: '2026-12-17T01:02:03.000Z',
    updatedAt: '2026-12-17T01:02:04.000Z', version: 3,
  });
  const project = createProject(actor, { name: '项目甲', color: '#5B8DEF', now: '2026-12-17T01:05:00.000Z' });
  assert.ok(project && project.id);
  const org = updateTaskOrganization(actor, full, { projectId: project.id }, '2026-12-17T01:06:00.000Z');
  assert.equal(org.ok, true);
  assert.equal(org.changed, true);

  const result = readTurnTaskState(actor, { nowMs: READ_AT_MS });
  assert.deepEqual(result.tasks.map((t) => t.id), [full, bare], '最新创建在前');
  assert.deepEqual(result.tasks[0], {
    id: 'tts-field-full',
    title: '字段-完整',
    status: 'queued',
    disposition: 'pending',
    dueAt: '2026-12-20T02:30:00.000Z',
    completedAt: null,
    updatedAt: '2026-12-17T01:06:00.000Z',
    createdAt: '2026-12-17T01:02:03.000Z',
    projectId: project.id,
    version: 4,
  }, '完整字段：组织字段写入推进 version→4 且 updatedAt 更新；dueAt 由毫秒转 ISO');
  assert.deepEqual(result.tasks[1], {
    id: 'tts-field-bare',
    title: '字段-缺省',
    status: null,
    disposition: 'pending',
    dueAt: null,
    completedAt: null,
    updatedAt: '2026-12-17T02:00:00.000Z',
    createdAt: '2026-12-17T02:00:00.000Z',
    projectId: null,
    version: 1,
  }, '缺失字段投影为 null；disposition 缺省 pending；version 缺省 1');
  assert.ok(!JSON.stringify(result).includes('SECRET-FIELD-DESC'), 'description 不外泄');
});

test('limit/hasMore：用 limit+1 探测；tasks 最多 limit、returned/limit 准确；恰好等于总数时 hasMore=false；超出部分不外泄', () => {
  const actor = 'owner-limit';
  for (let i = 1; i <= 5; i += 1) {
    createTask(actor, { id: 'tts-limit-' + i, name: 'L' + i, createdAt: '2026-12-17T04:00:0' + i + '.000Z' });
  }
  const p1 = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 1 });
  assert.deepEqual(p1.tasks.map((t) => t.title), ['L5']);
  assert.deepEqual([p1.limit, p1.returned, p1.hasMore], [1, 1, true]);
  assert.ok(!JSON.stringify(p1).includes('L4'), '第 limit+1 条不外泄');

  const p2 = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 2 });
  assert.deepEqual(p2.tasks.map((t) => t.title), ['L5', 'L4'], '只返回前 limit 条');
  assert.deepEqual([p2.limit, p2.returned, p2.hasMore], [2, 2, true]);
  assert.ok(!JSON.stringify(p2).includes('L3'), '第 3 条不外泄');

  const p4 = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 4 });
  assert.deepEqual(p4.tasks.map((t) => t.title), ['L5', 'L4', 'L3', 'L2']);
  assert.deepEqual([p4.limit, p4.returned, p4.hasMore], [4, 4, true]);
  assert.ok(!JSON.stringify(p4).includes('L1'), '第 5 条不外泄');

  const p5 = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 5 });
  assert.deepEqual(p5.tasks.map((t) => t.title), ['L5', 'L4', 'L3', 'L2', 'L1']);
  assert.deepEqual([p5.limit, p5.returned, p5.hasMore], [5, 5, false], '恰好取完时 hasMore=false（limit+1 只多要 1 条）');

  const p50 = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 50 });
  assert.deepEqual(p50.tasks.map((t) => t.title), ['L5', 'L4', 'L3', 'L2', 'L1']);
  assert.deepEqual([p50.limit, p50.returned, p50.hasMore], [50, 5, false], '总数少于 limit 时全部返回且 hasMore=false');
});

test('默认 limit=50 与上限 50：51 条时只返回前 50 条且 hasMore=true，第 51 条不外泄；limit=51 被拒', () => {
  const actor = 'owner-limit-51';
  for (let i = 0; i < 51; i += 1) {
    createTask(actor, { id: 'tts-l51-' + i, name: 'E' + String(i + 1).padStart(2, '0'), createdAt: '2026-12-17T06:00:00.000Z' });
  }
  const defaults = readTurnTaskState(actor, { nowMs: READ_AT_MS });
  assert.equal(defaults.limit, 50, '默认 limit=50');
  assert.equal(defaults.returned, 50);
  assert.equal(defaults.tasks.length, 50);
  assert.equal(defaults.hasMore, true, '还有第 51 条未返回');
  assert.equal(defaults.tasks[0].title, 'E51', '最新创建在前');
  assert.equal(defaults.tasks[49].title, 'E02');
  assert.ok(!JSON.stringify(defaults).includes('E01'), '第 51 条（最早一条）不得外泄');

  const max = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 50 });
  assert.deepEqual([max.limit, max.returned, max.hasMore], [50, 50, true]);
  assert.deepEqual(max.tasks, defaults.tasks, '显式 limit=50 与默认一致');

  assert.throws(
    () => readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 51 }),
    (error) => error instanceof RangeError && error.code === 'TURN_TASK_STATE_INVALID_LIMIT',
    '上限为 50，51 被拒（不 clamp）',
  );
});

test('非法 limit 一律抛 TURN_TASK_STATE_INVALID_LIMIT（不 clamp、不读库、不写库）；合法边界 1/50 与整数 50.0 可用', () => {
  const actor = 'owner-invalid-limit';
  const id = createTask(actor, {
    id: 'tts-invalid-limit', name: '校验用', description: 'SECRET-INVALID-LIMIT-DESC',
    status: 'queued', createdAt: '2026-12-17T07:00:00.000Z', updatedAt: '2026-12-17T07:00:00.000Z',
  });
  const before = rawTask(id);
  const changesBefore = totalChanges();
  const badLimits = [0, -1, -50, 1.5, 50.1, '1', '50', '', null, true, false, [], [1], {}, NaN, Infinity, -Infinity, 51, 100, 1e9, Number.MAX_SAFE_INTEGER];
  for (const bad of badLimits) {
    assert.throws(
      () => readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: bad }),
      (error) => error instanceof RangeError && error.code === 'TURN_TASK_STATE_INVALID_LIMIT',
      '非法 limit 应抛 TURN_TASK_STATE_INVALID_LIMIT：' + String(bad),
    );
  }
  assert.equal(totalChanges(), changesBefore, '非法 limit 的调用不写库');
  // 合法边界（含 50.0 整数值）正常读取。
  for (const good of [1, 50, 50.0]) {
    const r = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: good });
    assert.equal(r.ok, true);
    assert.equal(r.limit, good);
    assert.equal(r.returned, 1);
    assert.equal(r.hasMore, false);
    assert.deepEqual(r.tasks.map((item) => item.id), [id]);
  }
  assert.deepEqual(rawTask(id), before, '非法/合法 limit 的读取前后该行逐字段不变');
  assert.equal(totalChanges(), changesBefore, '合法读取同样零写入');
});

test('非法 actor / 非法 nowMs 显式抛错（fail-closed、校验先于读库）；合法调用与缺省 nowMs 不受影响', () => {
  const actor = 'owner-validation';
  const id = createTask(actor, {
    id: 'tts-validation', name: '入参校验', status: 'queued',
    createdAt: '2026-12-17T07:10:00.000Z', updatedAt: '2026-12-17T07:10:00.000Z',
  });
  const changesBefore = totalChanges();

  for (const badActor of [undefined, null, '', '   ', '\t\n', 123, 0, true, false, {}, [], () => {}, Symbol('actor')]) {
    assert.throws(
      () => readTurnTaskState(badActor, { nowMs: READ_AT_MS }),
      (error) => error instanceof TypeError && error.code === 'TURN_TASK_STATE_INVALID_ACTOR',
      '非法 actor 应抛 TURN_TASK_STATE_INVALID_ACTOR：' + String(badActor),
    );
  }
  assert.throws(
    () => readTurnTaskState(),
    (error) => error instanceof TypeError && error.code === 'TURN_TASK_STATE_INVALID_ACTOR',
    '完全不传参也按非法 actor 拒绝',
  );
  for (const badNow of [NaN, Infinity, -Infinity, '2026-12-17T08:00:00.000Z', '123', null, true, false, [], {},
    new Date('invalid'), 8.64e15 + 1, Number.MAX_VALUE]) {
    assert.throws(
      () => readTurnTaskState(actor, { nowMs: badNow }),
      (error) => error instanceof RangeError && error.code === 'TURN_TASK_STATE_INVALID_NOW',
      '非法 nowMs 应抛 TURN_TASK_STATE_INVALID_NOW：' + String(badNow),
    );
  }
  assert.equal(totalChanges(), changesBefore, '非法入参校验先于读库，不产生任何写入');

  // 合法调用不受影响；readAt 精确等于 new Date(nowMs).toISOString()。
  const r = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 1 });
  assert.equal(r.readAt, READ_AT);
  assert.deepEqual(r.tasks.map((item) => item.id), [id]);
  // 仅传 nowMs、不传 limit → 走默认 50。
  const onlyNow = readTurnTaskState(actor, { nowMs: READ_AT_MS });
  assert.equal(onlyNow.limit, 50);
  assert.equal(onlyNow.returned, 1);
  assert.equal(onlyNow.hasMore, false);
  // 合法 actor 原样透传（不擅自 trim）：带尾随空格的字符串是另一个 owner，读不到该 actor 的任务。
  const otherOwner = readTurnTaskState(actor + ' ', { nowMs: READ_AT_MS });
  assert.equal(otherOwner.ok, true);
  assert.deepEqual(otherOwner.tasks, []);
});

test('新鲜读取：改标题/到期/状态/标完成后立即读到新值（无缓存）；完成后仍返回（全量口径）且 completedAt 落库时间准确', async () => {
  const actor = 'owner-fresh';
  const other = createTask(actor, {
    id: 'tts-fresh-other', name: '旁路任务', status: 'queued',
    createdAt: '2026-12-17T03:00:00.000Z', updatedAt: '2026-12-17T03:00:00.000Z',
  });
  const target = createTask(actor, {
    id: 'tts-fresh-target', name: '旧标题', description: 'SECRET-FRESH-DESC', status: 'queued',
    dueAt: Date.parse('2026-12-23T07:00:00.000Z'), createdAt: '2026-12-17T03:00:01.000Z', updatedAt: '2026-12-17T03:00:01.000Z',
  });
  const t2 = Date.parse('2026-12-17T09:00:00.000Z');
  const first = readTurnTaskState(actor, { nowMs: READ_AT_MS });
  assert.deepEqual(first.tasks.map((t) => t.id), [target, other], '第一次读取（未缓存）');
  assert.deepEqual(first.tasks[0], {
    id: target, title: '旧标题', status: 'queued', disposition: 'pending',
    dueAt: '2026-12-23T07:00:00.000Z', completedAt: null, updatedAt: '2026-12-17T03:00:01.000Z',
    createdAt: '2026-12-17T03:00:01.000Z', projectId: null, version: 1,
  });
  assert.equal(first.tasks[1].title, '旁路任务');

  // 一次真实写入：改标题（内容→version+1）、改到更早的到期时间、状态 queued→running。
  const newDue = Date.parse('2026-12-21T23:00:00.000Z');
  const stampBefore = Date.now();
  const updated = storeForOwner(actor).tasks.update(target, { name: '新标题', dueAt: newDue, status: 'running' });
  const stampAfter = Date.now();
  assert.equal(updated.ok, true);
  assert.equal(updated.changed, true);
  assert.equal(updated.version, 2);

  const rawAfterUpdate = rawTask(target);
  const second = readTurnTaskState(actor, { nowMs: t2 });
  assert.equal(second.readAt, new Date(t2).toISOString());
  assert.notEqual(second, first, '每次返回新的顶层对象');
  assert.notEqual(second.tasks, first.tasks, '每次返回新的 tasks 数组');
  assert.notEqual(second.tasks[0], first.tasks[0], '每次返回新的 task 对象');
  assert.deepEqual(second.tasks[0], {
    id: target, title: '新标题', status: 'running', disposition: 'pending',
    dueAt: new Date(newDue).toISOString(), completedAt: null, updatedAt: rawAfterUpdate.updated_at,
    createdAt: '2026-12-17T03:00:01.000Z', projectId: null, version: 2,
  }, '第二次读取立即拿到更新后的完整新值（无缓存）');
  const updatedAtMs = Date.parse(rawAfterUpdate.updated_at);
  assert.ok(updatedAtMs >= stampBefore && updatedAtMs <= stampAfter, 'updatedAt 是本次写入时间');
  assert.equal(second.tasks[1].title, '旁路任务');
  assert.equal(second.tasks[1].version, 1);
  assert.ok(!JSON.stringify(second).includes('SECRET-FRESH-DESC'), '更新后读取仍不含 description');

  // 再改执行状态 running→succeeded：下一次读取立即看到新状态；仅状态变化不推进内容版本。
  const finished = storeForOwner(actor).tasks.update(target, { status: 'succeeded' });
  assert.equal(finished.ok, true);
  assert.equal(finished.version, 2, '仅 status 变化不推进内容版本');
  const third = readTurnTaskState(actor, { nowMs: t2 });
  assert.equal(third.tasks[0].status, 'succeeded');
  assert.equal(third.tasks[0].disposition, 'pending', '执行状态与处置状态分轴：完成前 disposition 仍 pending');
  assert.equal(third.tasks[0].completedAt, null);
  assert.equal(third.tasks[0].version, 2);

  // 真实应用处置：标完成 → disposition done、completedAt 落库时间、updatedAt 更新；下一次读取立即看到。
  const doneBefore = Date.now();
  const completed = await changeTaskDisposition(actor, target, 'complete');
  const doneAfter = Date.now();
  assert.equal(completed.status, 200);
  const rawAfterDone = rawTask(target);
  const fourth = readTurnTaskState(actor, { nowMs: t2 });
  assert.equal(fourth.tasks[0].disposition, 'done');
  assert.equal(fourth.tasks[0].status, 'succeeded');
  assert.ok(fourth.tasks[0].completedAt, '完成后 completedAt 非空');
  assert.equal(fourth.tasks[0].completedAt, rawAfterDone.completed_at, 'completedAt 取落库值（ISO）');
  const completedMs = Date.parse(fourth.tasks[0].completedAt);
  assert.ok(completedMs >= doneBefore && completedMs <= doneAfter, 'completedAt 是本次完成时间');
  assert.equal(fourth.tasks[0].version, 2, '处置不推进内容版本');
  assert.equal(fourth.tasks[0].updatedAt, rawAfterDone.updated_at);
  assert.equal(fourth.tasks[0].dueAt, new Date(newDue).toISOString(), '完成后 dueAt 保留');
  assert.deepEqual(fourth.tasks.map((t) => t.id), [target, other], '完成任务仍在返回集合（全量口径，不按 status/disposition 过滤）');
});

test('返回值不与库或后续读取共享可变引用：篡改返回值不影响重新读取与数据库行', () => {
  const actor = 'owner-alias';
  const id = createTask(actor, {
    id: 'tts-alias', name: '原始标题', description: 'SECRET-ALIAS-DESC', status: 'queued',
    dueAt: Date.parse('2026-12-22T01:00:00.000Z'), createdAt: '2026-12-17T03:10:00.000Z', updatedAt: '2026-12-17T03:10:00.000Z',
  });
  const rawBefore = rawTask(id);
  const first = readTurnTaskState(actor, { nowMs: READ_AT_MS });
  assert.equal(first.tasks.length, 1);
  // 调用方改写：改字段、改数组、塞入伪任务。
  first.tasks[0].title = '调用方篡改';
  first.tasks[0].id = 'fake-id';
  first.tasks[0].status = 'failed';
  first.tasks[0].disposition = 'done';
  first.tasks[0].dueAt = null;
  first.tasks.push({ id: 'fake-task' });
  first.timeZone = 'UTC';
  first.ok = false;

  const second = readTurnTaskState(actor, { nowMs: READ_AT_MS });
  assert.equal(second.ok, true);
  assert.equal(second.timeZone, TZ_SH);
  assert.equal(second.tasks.length, 1);
  assert.deepEqual(second.tasks[0], {
    id: 'tts-alias', title: '原始标题', status: 'queued', disposition: 'pending',
    dueAt: '2026-12-22T01:00:00.000Z', completedAt: null, updatedAt: '2026-12-17T03:10:00.000Z',
    createdAt: '2026-12-17T03:10:00.000Z', projectId: null, version: 1,
  }, '重新读取得到未被篡改的新对象');
  assert.notEqual(first, second);
  assert.notEqual(first.tasks, second.tasks);
  assert.notEqual(first.tasks[0], second.tasks[0]);
  assert.deepEqual(second, readTurnTaskState(actor, { nowMs: READ_AT_MS }), '同 nowMs 重复读取深度相等');
  assert.deepEqual(rawTask(id), rawBefore, '调用方篡改返回值不影响数据库行');
});

test('已初始化后读前后零写入：total_changes 不变、行逐字段不变、行数不变、重复读取稳定', async () => {
  const actor = 'owner-readonly';
  const active = createTask(actor, {
    id: 'tts-readonly-active', name: '只读-活跃', description: 'SECRET-READONLY-ACTIVE', status: 'queued',
    dueAt: Date.parse('2026-12-24T01:00:00.000Z'), createdAt: '2026-12-17T04:00:00.000Z', updatedAt: '2026-12-17T04:00:00.000Z',
  });
  const done = createTask(actor, {
    id: 'tts-readonly-done', name: '只读-完成', description: 'SECRET-READONLY-DONE', status: 'succeeded',
    createdAt: '2026-12-17T04:00:01.000Z', updatedAt: '2026-12-17T04:00:01.000Z',
  });
  injectStoredContent(active, { result: { secret: 'SECRET-READONLY-RESULT' }, checkpoint: { secret: 'SECRET-READONLY-CHECKPOINT' } });
  assert.equal((await changeTaskDisposition(actor, done, 'complete')).status, 200);

  // 读取前：确保 ensure 已完成（前面 fixture 已多次触发，这里显式取句柄再次确认）。
  const db = ensureSqlite();
  const changesBefore = totalChanges();
  const countBefore = rawTaskCount();
  const snapActive = rawTask(active);
  const snapDone = rawTask(done);
  const ownerCountBefore = db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE owner_id = ?').get(actor).n;

  const first = readTurnTaskState(actor, { nowMs: READ_AT_MS });
  const limited = readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 1 });
  const later = readTurnTaskState(actor, { nowMs: READ_AT_MS + 5000 });
  const again = readTurnTaskState(actor, { nowMs: READ_AT_MS });

  assert.equal(totalChanges(), changesBefore, '多次读取前后连接 total_changes 不变（零写入）');
  assert.equal(rawTaskCount(), countBefore, 'tasks 行数不变');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE owner_id = ?').get(actor).n, ownerCountBefore, '该 owner 行数不变');
  assert.deepEqual(rawTask(active), snapActive, '活跃行逐字段不变（含 result_json/checkpoint_json 未被改写）');
  assert.deepEqual(rawTask(done), snapDone, '已完成行逐字段不变');
  assert.equal(first.returned, 2);
  assert.equal(first.hasMore, false);
  assert.equal(first.tasks[0].id, done, '最新创建在前');
  assert.equal(limited.limit, 1);
  assert.equal(limited.returned, 1);
  assert.equal(limited.hasMore, true);
  assert.equal(later.readAt, new Date(READ_AT_MS + 5000).toISOString());
  assert.equal(later.returned, 2);
  assert.deepEqual(again, first, '相同 nowMs 重复读取结果稳定（无隐藏状态/缓存）');
  assert.ok(!JSON.stringify(first).includes('SECRET-READONLY'), '读取不返回正文/结果/检查点');
});

test('读取失败不吞：底层 SQLite 读错原样上抛（不返回 ok:true/空列表），恢复后可继续读；入参校验先于读库', () => {
  const actor = 'owner-failure';
  const id = createTask(actor, {
    id: 'tts-failure-1', name: '故障前后', status: 'queued',
    createdAt: '2026-12-17T05:00:00.000Z', updatedAt: '2026-12-17T05:00:00.000Z',
  });
  const db = ensureSqlite();
  db.exec('ALTER TABLE tasks RENAME TO tasks_turn_task_state_fault');
  try {
    // 校验先于读库：表缺失时，非法 limit / actor / nowMs 仍报入参错误（未触碰存储）。
    assert.throws(() => readTurnTaskState(actor, { nowMs: READ_AT_MS, limit: 0 }),
      (error) => error instanceof RangeError && error.code === 'TURN_TASK_STATE_INVALID_LIMIT');
    assert.throws(() => readTurnTaskState('', { nowMs: READ_AT_MS }),
      (error) => error instanceof TypeError && error.code === 'TURN_TASK_STATE_INVALID_ACTOR');
    assert.throws(() => readTurnTaskState(actor, { nowMs: NaN }),
      (error) => error instanceof RangeError && error.code === 'TURN_TASK_STATE_INVALID_NOW');

    let thrown = null;
    let result;
    try {
      result = readTurnTaskState(actor, { nowMs: READ_AT_MS });
    } catch (error) {
      thrown = error;
    }
    assert.equal(result, undefined, '读取失败时不得返回 ok:true / 空列表');
    assert.ok(thrown instanceof Error, '读取失败必须抛出错误');
    assert.match(String(thrown.message), /no such table: tasks/i, '保留底层错误语义，不包装吞掉');
    assert.equal(thrown.code, 'ERR_SQLITE_ERROR', '原样上抛底层 SQLite 错误');
    assert.notEqual(thrown.code, 'TURN_TASK_STATE_INVALID_ACTOR');
  } finally {
    db.exec('ALTER TABLE tasks_turn_task_state_fault RENAME TO tasks');
  }
  // 存储恢复后，后续调用照常读到既有任务（无坏缓存残留）。
  const recovered = readTurnTaskState(actor, { nowMs: READ_AT_MS });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.tasks.map((item) => item.id), [id]);
  assert.equal(recovered.tasks[0].title, '故障前后');
});

test('源码静态只读边界：唯一 import 为 { listTasks } from ../application/tasks.js；无其它 import/require/动态 import；无写函数/IO/环境变量/SQL', () => {
  const sourcePath = path.join(ROOT, 'server', 'tomorrow', 'turnEngine', 'taskState.js');
  const source = fs.readFileSync(sourcePath, 'utf8');
  // 只审可执行代码：头部/行内注释本身会说明“不 import 写函数”，不能把注释当代码命中。
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  // ① 唯一静态 import 必须逐字等于 { listTasks } from '../application/tasks.js'（仅具名 listTasks，无默认/命名空间/其它依赖）。
  const importLines = code.split(/\r?\n/).filter((line) => /^\s*import\b/.test(line));
  assert.deepEqual(importLines, ["import { listTasks } from '../application/tasks.js';"], '唯一静态 import 必须精确为 { listTasks } from ../application/tasks.js');
  assert.deepEqual([...code.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1]), ['../application/tasks.js'], '唯一模块说明符为 ../application/tasks.js（无 export-from 转出口）');
  assert.equal((code.match(/\bimport\b/g) || []).length, 1, '可执行代码中 import 关键字只出现一次');
  assert.ok(!/^\s*export\s+[^;]*\bfrom\b/m.test(code), '无 export ... from 转出口');
  assert.ok(!/\brequire\s*\(/.test(code), '无 require()');
  assert.ok(!/\bimport\s*\(/.test(code), '无动态 import()');
  assert.ok(!/\bimport\.meta\b/.test(code), '无 import.meta');
  assert.ok(!/\bcreateRequire\b/.test(code), '无 createRequire');

  // ② 唯一导出仍是只读入口；唯一读取调用固定为 listTasks(actor, limit + 1)（limit+1 探测 hasMore）。
  assert.equal((code.match(/\bexport\b/g) || []).length, 1, '仅导出 readTurnTaskState 一个入口');
  assert.match(code, /^export function readTurnTaskState\(actor, \{ nowMs = Date\.now\(\), limit = 50 \} = \{\}\) \{$/m, '导出签名保持单行契约');
  assert.equal((code.match(/\blistTasks\s*\(/g) || []).length, 1, 'listTasks 仅调用一次');
  assert.match(code, /const rows = listTasks\(actor, limit \+ 1\);/, '真实读取用 listTasks(actor, limit + 1)');
  assert.match(code, /\bnew Date\(nowMs\)\.toISOString\(\)/, 'readAt 由 nowMs 生成 ISO');

  // ③ 无写函数/写入口：任务写函数、store 写/取方法、处置/worker/落盘函数一律不得出现（本模块只经 listTasks 读）。
  const bannedWriteFns = ['createTask', 'updateTask', 'deleteTask', 'changeTaskDisposition', 'changeTaskDueAt',
    'applyDisposition', 'runOne', 'storeForOwner', 'saveDb', 'ensureSqlite', 'setBoardStatus',
    'updateTaskOrganization', 'reapExpiredLeases', 'finishRun', 'claimQueued'];
  for (const name of bannedWriteFns) assert.ok(!new RegExp('\\b' + name + '\\b').test(code), '不得出现写函数/写入口：' + name);
  assert.ok(!/\btasks\s*\.\s*(?:create|update|remove|claim|claimQueued|compareAndSetDisposition|rescheduleDueAt|list|get|finishRun|heartbeat|reapExpiredLeases)\b/.test(code), '不得直接调用 tasks 的写/取方法');
  assert.ok(!/\b(?:create|update|remove|delete|insert|claim|write|save|mutate|transaction|exec)\b/.test(code), '可执行代码不得出现写动作词');

  // ④ 无 fs/db/network/环境变量/SQL/动态执行：唯一读取依赖来自 application/tasks.js 的 listTasks。
  assert.ok(!/\bnode:(?:fs|sqlite|http|https|net|tls|dns|child_process|worker_threads|vm)\b/.test(code), '不 import node: IO/DB/网络/执行器模块');
  assert.ok(!/\b(?:fs|DatabaseSync|sqlite|sqlite3|better-sqlite3|fetch|XMLHttpRequest|WebSocket|axios|undici|http|https|net|tls|dns|child_process)\b/.test(code), '不含 fs/db/network 运行时标识符');
  assert.ok(!/\bprocess\b/.test(code) && !/process\.env/.test(source), '不读取 process / process.env（源码含注释亦不含）');
  assert.ok(!/\b(?:SELECT|INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|PRAGMA)\b/.test(code), '不含 SQL 语句');
  assert.ok(!/\b(?:eval|Function)\s*\(/.test(code), '无动态执行');
  assert.ok(!/\b(?:globalThis|window|document)\b/.test(code), '不触碰全局对象/浏览器宿主');
});

test('脏 id 防护：listTasks 返回对象/数组/数字/空串/布尔/null 等非安全标量 id 时输出 id=null 且不泄露秘密；正常 string id 原样保留；其余字段只保留安全标量', async () => {
  const SECRET_OBJECT_ID = 'DIRTY-ID-SECRET-OBJECT-7f3a';
  const SECRET_ARRAY_ID = 'DIRTY-ID-SECRET-ARRAY-9c1e';
  // 通过临时 module hook 把 taskState 的唯一依赖 ../application/tasks.js 换为内存 fake listTasks：
  // 仅本次带 ?dirty-id-probe=1 的模块实例使用 fake，真实 SQLite 与其它测试完全不受影响。
  const dirtyRows = [
    { id: { secret: SECRET_OBJECT_ID, nested: { token: 'TOKEN-NESTED' } }, title: '脏-id-对象', name: '脏-id-对象',
      status: 'queued', disposition: 'pending', dueAt: null, completedAt: null,
      createdAt: '2026-12-17T10:00:00.000Z', updatedAt: '2026-12-17T10:00:00.000Z', projectId: null, version: 1 },
    { id: ['x', SECRET_ARRAY_ID, { deep: 'SECRET-DEEP' }], title: '脏-id-数组', name: '脏-id-数组',
      status: 'queued', disposition: 'pending', createdAt: '2026-12-17T10:00:01.000Z', updatedAt: '2026-12-17T10:00:01.000Z', version: 1 },
    { id: 42, title: '数字-id', name: '数字-id', status: 'queued', disposition: 'pending',
      createdAt: '2026-12-17T10:00:02.000Z', updatedAt: '2026-12-17T10:00:02.000Z', version: 1 },
    { id: '', title: '空串-id', name: '空串-id', status: 'queued', disposition: 'pending',
      createdAt: '2026-12-17T10:00:03.000Z', updatedAt: '2026-12-17T10:00:03.000Z', version: 1 },
    { id: '   ', title: '空白-id', name: '空白-id', status: 'queued', disposition: 'pending',
      createdAt: '2026-12-17T10:00:04.000Z', updatedAt: '2026-12-17T10:00:04.000Z', version: 1 },
    { id: true, title: '布尔-id', name: '布尔-id', status: 'queued', disposition: 'pending',
      createdAt: '2026-12-17T10:00:05.000Z', updatedAt: '2026-12-17T10:00:05.000Z', version: 1 },
    { id: null, title: 'null-id', name: 'null-id', status: 'queued', disposition: 'pending',
      createdAt: '2026-12-17T10:00:06.000Z', updatedAt: '2026-12-17T10:00:06.000Z', version: 1 },
    { id: 'tts-clean-id', title: '正常-字符串-id', name: '正常-字符串-id', status: 'queued', disposition: 'pending',
      dueAt: Date.parse('2026-12-22T01:00:00.000Z'), createdAt: '2026-12-17T10:00:07.000Z', updatedAt: '2026-12-17T10:00:07.000Z',
      projectId: 'prj-clean', version: 2 },
    { id: 'tts-dirty-fields', title: { secret: 'SECRET-TITLE-OBJECT' }, name: { secret: 'SECRET-TITLE-OBJECT' },
      status: ['SECRET-STATUS-ARRAY'], disposition: { secret: 'SECRET-DISPOSITION' }, dueAt: { secret: 'SECRET-DUE-OBJECT' },
      completedAt: ['SECRET-COMPLETED-ARRAY'], updatedAt: { secret: 'SECRET-UPDATED' }, createdAt: ['SECRET-CREATED-ARRAY'],
      projectId: { secret: 'SECRET-PROJECT' }, version: { secret: 'SECRET-VERSION' } },
  ];
  const taskUrl = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'turnEngine', 'taskState.js')).href;
  const fakeSource = [
    'export function listTasks(actor, limit) {',
    '  globalThis.__turnTaskStateFakeCalls.push([actor, limit]);',
    '  return globalThis.__turnTaskStateFakeRows.slice(0, limit);',
    '}',
  ].join('\n');
  const fakeUrl = 'data:text/javascript,' + encodeURIComponent(fakeSource);
  globalThis.__turnTaskStateFakeRows = dirtyRows;
  globalThis.__turnTaskStateFakeCalls = [];
  const hook = module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '../application/tasks.js' && typeof context.parentURL === 'string' && context.parentURL.includes('taskState.js?dirty-id-probe=1')) {
        return { url: fakeUrl, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    let probe;
    try {
      probe = await import(taskUrl + '?dirty-id-probe=1');
    } finally {
      try { hook?.deregister?.(); } catch { /* ignore */ }
    }
    assert.deepEqual(globalThis.__turnTaskStateFakeCalls, [], '模块加载阶段只定义函数，不调用 listTasks');

    const result = probe.readTurnTaskState('owner-dirty-id', { nowMs: READ_AT_MS });
    assert.deepEqual(globalThis.__turnTaskStateFakeCalls, [['owner-dirty-id', 51]], '读取恰好调用一次 listTasks(actor, limit+1=51)');
    assert.deepEqual(Object.keys(result), RESPONSE_KEYS);
    assert.equal(result.ok, true);
    assert.equal(result.readAt, READ_AT);
    assert.equal(result.timeZone, TZ_SH);
    assert.equal(result.limit, 50);
    assert.equal(result.returned, dirtyRows.length);
    assert.equal(result.tasks.length, dirtyRows.length);
    assert.equal(result.hasMore, false);
    for (const task of result.tasks) {
      assert.deepEqual(Object.keys(task), TASK_KEYS, '每 task 仍只有白名单 10 键（不夹带秘密对象）');
      assert.ok(task.id === null || typeof task.id === 'string', 'id 只能是 string 或 null，不得是对象/数组/数字/布尔');
    }
    assert.deepEqual(result.tasks.map((t) => t.id),
      [null, null, null, null, null, null, null, 'tts-clean-id', 'tts-dirty-fields'],
      '对象/数组/数字/空串/空白/布尔/null 脏 id→null；正常字符串 id 原样保留');
    assert.deepEqual(result.tasks[0], {
      id: null, title: '脏-id-对象', status: 'queued', disposition: 'pending',
      dueAt: null, completedAt: null, updatedAt: '2026-12-17T10:00:00.000Z',
      createdAt: '2026-12-17T10:00:00.000Z', projectId: null, version: 1,
    }, '脏对象 id 变为 null，其余正常标量字段不受影响');
    assert.deepEqual(result.tasks[1], {
      id: null, title: '脏-id-数组', status: 'queued', disposition: 'pending',
      dueAt: null, completedAt: null, updatedAt: '2026-12-17T10:00:01.000Z',
      createdAt: '2026-12-17T10:00:01.000Z', projectId: null, version: 1,
    }, '脏数组 id 变为 null');
    assert.deepEqual(result.tasks[7], {
      id: 'tts-clean-id', title: '正常-字符串-id', status: 'queued', disposition: 'pending',
      dueAt: '2026-12-22T01:00:00.000Z', completedAt: null, updatedAt: '2026-12-17T10:00:07.000Z',
      createdAt: '2026-12-17T10:00:07.000Z', projectId: 'prj-clean', version: 2,
    }, '正常字符串 id 与全部标量字段原样保留（不规范化改写）');
    assert.deepEqual(result.tasks[8], {
      id: 'tts-dirty-fields', title: null, status: null, disposition: 'pending',
      dueAt: null, completedAt: null, updatedAt: null, createdAt: null, projectId: null, version: null,
    }, '其余字段的脏对象/数组也只投影安全标量或 null（不外泄秘密）');

    // 输出（含嵌套序列化）不得出现任何脏对象/数组内容或秘密。
    const json = JSON.stringify(result);
    for (const secret of [SECRET_OBJECT_ID, SECRET_ARRAY_ID, 'TOKEN-NESTED', 'SECRET-DEEP', 'SECRET-TITLE-OBJECT',
      'SECRET-STATUS-ARRAY', 'SECRET-DISPOSITION', 'SECRET-DUE-OBJECT', 'SECRET-COMPLETED-ARRAY', 'SECRET-UPDATED',
      'SECRET-CREATED-ARRAY', 'SECRET-PROJECT', 'SECRET-VERSION', '[object Object]']) {
      assert.ok(!json.includes(secret), '输出不得包含脏对象/数组/秘密：' + secret);
    }
    assert.ok(!Object.values(result.tasks[0]).some((value) => value !== null && typeof value === 'object'), 'task 字段值均为标量或 null');

    // fake 同样按 limit+1 截断：limit=2 时只多要 3 条，hasMore=true，只返回前 2 条（脏 id 仍为 null）。
    globalThis.__turnTaskStateFakeCalls.length = 0;
    const limited = probe.readTurnTaskState('owner-dirty-id', { nowMs: READ_AT_MS, limit: 2 });
    assert.deepEqual(globalThis.__turnTaskStateFakeCalls, [['owner-dirty-id', 3]], 'limit+1 探测仍生效');
    assert.deepEqual([limited.limit, limited.returned, limited.hasMore], [2, 2, true]);
    assert.deepEqual(limited.tasks.map((t) => t.id), [null, null]);
  } finally {
    delete globalThis.__turnTaskStateFakeRows;
    delete globalThis.__turnTaskStateFakeCalls;
  }
});
