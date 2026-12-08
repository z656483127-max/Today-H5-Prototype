// routines-idempotency.test.mjs —— P0-2 验收：
// ① routine 任务 id 确定性化：同一例程同一天同参数 → 同一 id（跨天/异参数 → 不同）；
// ② 重执行不重复建任务：同一到点被重放（快照回滚 nextRunAt）→ 第二次 tick 仍只落一条任务行；
// ③ source_kind 审计：tasks 列记录 'routine'（投影 + DB 原始列双核实）；
//    receipts 缺省从所属任务行派生、显式值优先、无来源不编造、非法枚举不落库；
// ④ 列补齐幂等：旧库缺列时 ensure 自动 ALTER 补齐，重复调用不报错。
// 隔离：STORE_DATA_DIR / TOMORROW_ROUTINES_PATH / TOMORROW_MESSAGES_PATH 全部指向 mkdtemp；
// 不启动 HTTP 服务、不联网、不调供应商。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-idem-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_ROUTINES_PATH = path.join(dir, 'routines.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.P5_SESSION_SECRET = 'routines-idem-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.GUARDIAN_TOKEN;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

if (typeof module.registerHooks === 'function') {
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
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const load = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href);
const service = await load('server/tomorrow/routines/service.js');
const { routinesFilePath } = await load('server/tomorrow/routines/store.js');
const { storeForOwner } = await load('server/tomorrow/authn/ownerStore.js');
const { ensureSqlite } = await load('server/store/sqlite.js');
const { routineTaskIdOf } = service;

const pad = (value) => String(value).padStart(2, '0');
const atOf = (date) => pad(date.getHours()) + ':' + pad(date.getMinutes());

// 「下一个整分钟」的 HH:mm 与 epoch（与 routines.test.mjs 同口径）。
function nextMinute() {
  const base = new Date();
  const at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), base.getHours(), base.getMinutes() + 1, 0, 0);
  return { text: atOf(at), dueMs: at.getTime() };
}

const resetStore = () => { try { fs.rmSync(routinesFilePath(), { force: true }); } catch {} };

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// ==================== ① id 确定性派生 ====================
test('① routineTaskIdOf：同 routine 同一天同参数 → 同一 id；跨天/异参数 → 不同', () => {
  const routine = {
    id: 'routine-00000000-0000-0000-0000-000000000000',
    title: '每天跟进',
    action: { type: 'task', text: '问一下进度' },
    schedule: { type: 'daily', at: '09:00' },
  };
  const dayA = new Date(2026, 11, 3, 9, 5, 0, 0).getTime(); // 2026-12-03 09:05
  const dayASame = new Date(2026, 11, 3, 23, 59, 0, 0).getTime();
  const dayB = new Date(2026, 11, 4, 9, 5, 0, 0).getTime();
  const a = routineTaskIdOf(routine, dayA);
  assert.match(a, /^task-routine-[0-9a-f]{16}$/);
  assert.equal(routineTaskIdOf(routine, dayASame), a, '同一天不同时刻 → 同一 id');
  assert.notEqual(routineTaskIdOf(routine, dayB), a, '跨天 → 不同 id（每天各一条）');
  assert.notEqual(routineTaskIdOf({ ...routine, id: 'routine-11111111-1111-1111-1111-111111111111' }, dayA), a, '不同例程 → 不同 id');
  assert.notEqual(routineTaskIdOf({ ...routine, action: { type: 'task', text: '改了动作参数' } }, dayA), a, '动作参数变化 → 不同 id');
  assert.notEqual(routineTaskIdOf({ ...routine, title: '改了标题' }, dayA), a, '标题变化 → 不同 id');
  assert.notEqual(routineTaskIdOf({ ...routine, schedule: { type: 'daily', at: '10:00' } }, dayA), a, '时间表变化 → 不同 id');
});

// ==================== ② tick：确定性 id + source_kind 落库 ====================
test('② service tick：任务 id=派生口径且 source_kind=routine（投影 + DB 原始列双核实）', () => {
  resetStore();
  const when = nextMinute();
  const created = service.createRoutine('owner-idem', {
    title: 'follow up 王总', schedule: { type: 'daily', at: when.text }, action: { type: 'task', text: '问一下方案进度' },
  }).body.routine;
  const tickAt = when.dueMs + 30_000;
  const tick = service.tickRoutines({ actor: 'owner-idem', now: tickAt });
  assert.equal(tick.status, 200);
  assert.equal(tick.body.totals.claimed, 1);
  assert.equal(tick.body.totals.executed, 1);
  const result = tick.body.groups[0].results[0];
  assert.equal(result.ok, true);
  // 不再是 randomUUID 的 task-<36>；与派生函数口径完全一致
  assert.equal(result.targetId, routineTaskIdOf(created, tickAt));
  assert.match(result.targetId, /^task-routine-[0-9a-f]{16}$/);
  // 任务落库：投影与 SQLite 原始列都带 source_kind='routine'
  const stored = storeForOwner('owner-idem').tasks.get(result.targetId);
  assert.equal(stored.name, 'follow up 王总');
  assert.equal(stored.status, 'queued');
  assert.equal(stored.sourceKind, 'routine', '任务投影记录 sourceKind=routine');
  const row = ensureSqlite().prepare('SELECT source_kind FROM tasks WHERE id=?').get(result.targetId);
  assert.equal(row.source_kind, 'routine', 'tasks.source_kind 原始列 = routine');
});

// ==================== ③ 重执行不重复建（核心回归） ====================
test('③ 重执行不重复建：同一到点被重放（快照回滚 nextRunAt）→ 第二次 tick 仍只一条任务', () => {
  resetStore();
  const when = nextMinute();
  const created = service.createRoutine('owner-replay', {
    title: '重放例程', schedule: { type: 'daily', at: when.text }, action: { type: 'task', text: '只建一次' },
  }).body.routine;
  const tickAt = when.dueMs + 30_000;
  const first = service.tickRoutines({ actor: 'owner-replay', now: tickAt });
  assert.equal(first.body.totals.claimed, 1);
  assert.equal(first.body.totals.executed, 1);
  const taskId = first.body.groups[0].results[0].targetId;
  // 模拟「例程状态快照回滚 / 多实例重放」：把 nextRunAt 拨回过去 → 同一到点被再次认领执行。
  // 修复前此处 randomUUID 会再建一条重复任务；修复后确定性 id + INSERT OR IGNORE 合并掉。
  const state = JSON.parse(fs.readFileSync(routinesFilePath(), 'utf8'));
  state.routines = state.routines.map((row) =>
    row.id === created.id ? { ...row, nextRunAt: new Date(tickAt - 60_000).toISOString() } : row);
  fs.writeFileSync(routinesFilePath(), JSON.stringify(state), 'utf8');
  const second = service.tickRoutines({ actor: 'owner-replay', now: tickAt });
  assert.equal(second.body.totals.claimed, 1, '回滚后同一到点被再次认领（动作重执行）');
  assert.equal(second.body.totals.executed, 1);
  assert.equal(second.body.groups[0].results[0].targetId, taskId, '重执行派生出同一任务 id');
  const count = ensureSqlite().prepare('SELECT COUNT(*) AS c FROM tasks WHERE id=?').get(taskId);
  assert.equal(count.c, 1, '同一到点重执行只落一条任务');
  assert.equal(storeForOwner('owner-replay').tasks.get(taskId).sourceKind, 'routine');
  // 普通同刻 tick 不重复认领（既有 at-most-once 语义仍成立）
  assert.equal(service.tickRoutines({ actor: 'owner-replay', now: tickAt }).body.totals.claimed, 0);
  assert.equal(ensureSqlite().prepare('SELECT COUNT(*) AS c FROM tasks WHERE id=?').get(taskId).c, 1);
});

// ==================== ④ source_kind 审计：receipts 派生/显式/不编造 ====================
test('④ source_kind 审计：tasks 投影 + receipts 派生/显式 + 非法值不落库 + 幂等命中补写', () => {
  const taskStore = storeForOwner('owner-audit');
  const created = taskStore.tasks.create({
    id: 'task-audit-routine', name: '审计任务', description: 'x', status: 'queued', taskType: 'plan', sourceKind: 'routine',
  });
  assert.equal(created.ok, true);
  assert.equal(created.created, true);
  assert.equal(taskStore.tasks.get('task-audit-routine').sourceKind, 'routine', 'get 投影回读 sourceKind');
  assert.equal(taskStore.tasks.list({ limit: 50 }).find((x) => x.id === 'task-audit-routine').sourceKind, 'routine', 'list 投影回读 sourceKind');
  // 回执缺省从所属任务行派生（审计链不断）
  taskStore.tasks.receipts.create({ id: 'rcpt-derived', taskId: 'task-audit-routine', attempt: 1, leaseToken: 'lt', operationId: null, status: 'started' });
  assert.equal(taskStore.tasks.receipts.listByTask('task-audit-routine')[0].sourceKind, 'routine', 'receipts 缺省派生自任务');
  // 显式 sourceKind 优先
  taskStore.tasks.receipts.create({ id: 'rcpt-explicit', taskId: 'task-audit-routine', attempt: 2, leaseToken: 'lt2', operationId: null, status: 'succeeded', sourceKind: 'manual' });
  assert.equal(taskStore.tasks.receipts.listByTask('task-audit-routine').find((r) => r.id === 'rcpt-explicit').sourceKind, 'manual', '显式 sourceKind 优先');
  // 旧任务（无来源）→ 回执 NULL，不编造
  taskStore.tasks.create({ id: 'task-audit-legacy', name: '旧任务', description: '', status: 'queued', taskType: 'plan' });
  taskStore.tasks.receipts.create({ id: 'rcpt-legacy', taskId: 'task-audit-legacy', attempt: 1, leaseToken: 'lt3', operationId: null, status: 'started' });
  assert.equal(taskStore.tasks.receipts.listByTask('task-audit-legacy')[0].sourceKind, null, '无来源不编造');
  // 非法枚举不落库
  taskStore.tasks.create({ id: 'task-audit-bad', name: '非法审计值', description: '', status: 'queued', taskType: 'plan', sourceKind: 'hacker' });
  assert.equal(taskStore.tasks.get('task-audit-bad').sourceKind, null, '非法 sourceKind 不落库');
  // 幂等命中（同一确定性 id 重放）→ 不覆写内容，但旧行缺审计标记时补写
  const replay = taskStore.tasks.create({ id: 'task-audit-legacy', name: '不应覆盖', sourceKind: 'routine' });
  assert.equal(replay.created, false);
  assert.equal(taskStore.tasks.get('task-audit-legacy').name, '旧任务', '幂等命中不覆写既有行');
  assert.equal(taskStore.tasks.get('task-audit-legacy').sourceKind, 'routine', '幂等命中补写审计标记');
});

// ==================== ⑤ 列补齐幂等 ====================
test('⑤ 列补齐幂等：旧库缺列时 ensure 自动 ALTER 补齐，重复调用不报错', () => {
  const db = ensureSqlite();
  ensureSqlite(); // 已初始化 → 直接返回，不重复执行
  // 模拟旧库：拆掉两列后重开连接 → 下一次 ensure 补回
  db.exec('ALTER TABLE tasks DROP COLUMN source_kind');
  db.exec('ALTER TABLE receipts DROP COLUMN source_kind');
  db.close();
  delete globalThis.__todaySqlite;
  const reopened = ensureSqlite();
  const cols = (table) => reopened.prepare("SELECT name FROM pragma_table_info('" + table + "')").all().map((r) => r.name);
  assert.ok(cols('tasks').includes('source_kind'), '重开后 tasks 自动补齐 source_kind');
  assert.ok(cols('receipts').includes('source_kind'), '重开后 receipts 自动补齐 source_kind');
  ensureSqlite(); // 再重复调用也不抛
});
