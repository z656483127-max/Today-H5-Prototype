// routines-driver.test.mjs —— P0 例程驱动接线（DSH 2026-12-05 第5轮）：
// ① 开关/周期纯函数：ROUTINES_TICK/MANAGE_BYPASS 门控、ROUTINES_TICK_INTERVAL_MS 可配（非法/过小回退默认）；
// ② runRoutinesTick：直连全量 tick（all:true + 注入 now）；tick 抛错收敛为 ok:false，不打死轮询；
// ③ 真执行链路：同一到点只执行一次（同刻重 tick 0 认领；快照回滚重放只落一条任务）；
// ④ 重启语义：到期状态持久化，进程「重启」（新模块实例）后到期例程仍被认领执行；daily 跨天继续跑；
// ⑤ 部署入口接线：server-3803.js 轮询块直连 driver（不经 HTTP tick 路由、不依赖 guardian token）。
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-driver-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_ROUTINES_PATH = path.join(dir, 'routines.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.P5_SESSION_SECRET = 'routines-driver-test-secret';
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

// bust 非空时用 query 击穿模块缓存，模拟进程重启后的全新模块实例。
const load = (relative, bust = '') => import(pathToFileURL(path.join(ROOT, relative)).href + (bust ? '?v=' + bust : ''));
const driver = await load('server/tomorrow/routines/driver.js');
const service = await load('server/tomorrow/routines/service.js');
const { routinesFilePath } = await load('server/tomorrow/routines/store.js');
const { storeForOwner } = await load('server/tomorrow/authn/ownerStore.js');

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

// ==================== ① 开关 / 周期纯函数 ====================
test('① 开关：默认关闭；ROUTINES_TICK=1 / MANAGE_BYPASS=1 启用；其它开关不误开', () => {
  assert.equal(driver.routinesTickEnabled({}), false, '默认关闭（定时写盘需显式启用）');
  assert.equal(driver.routinesTickEnabled({ ROUTINES_TICK: '1' }), true);
  assert.equal(driver.routinesTickEnabled({ MANAGE_BYPASS: '1' }), true);
  assert.equal(driver.routinesTickEnabled({ ROUTINES_TICK: '0' }), false);
  assert.equal(driver.routinesTickEnabled({ MANAGE_BYPASS: '0', ROUTINES_TICK: '0' }), false);
  assert.equal(driver.routinesTickEnabled({ BRIEF_JOBS: '1' }), false, '简报开关不联动例程');
});

test('① 周期：默认 60s；ROUTINES_TICK_INTERVAL_MS 可配；非法/过小回退默认', () => {
  assert.equal(driver.DEFAULT_ROUTINES_TICK_INTERVAL_MS, 60000);
  assert.equal(driver.routinesTickIntervalMs({}), 60000);
  assert.equal(driver.routinesTickIntervalMs({ ROUTINES_TICK_INTERVAL_MS: '5000' }), 5000, '周期可配（5s）');
  assert.equal(driver.routinesTickIntervalMs({ ROUTINES_TICK_INTERVAL_MS: '60000' }), 60000);
  assert.equal(driver.routinesTickIntervalMs({ ROUTINES_TICK_INTERVAL_MS: '999' }), 60000, '<1s 回退默认（防忙循环）');
  assert.equal(driver.routinesTickIntervalMs({ ROUTINES_TICK_INTERVAL_MS: '0' }), 60000);
  assert.equal(driver.routinesTickIntervalMs({ ROUTINES_TICK_INTERVAL_MS: '-5000' }), 60000);
  assert.equal(driver.routinesTickIntervalMs({ ROUTINES_TICK_INTERVAL_MS: 'abc' }), 60000);
  assert.equal(driver.routinesTickIntervalMs({ ROUTINES_TICK_INTERVAL_MS: '' }), 60000);
});

// ==================== ② runRoutinesTick 薄封装 ====================
test('② runRoutinesTick：直连全量（all:true + 注入 now）；tick 抛错收敛为 ok:false 不抛出', () => {
  const calls = [];
  const fake = (args) => { calls.push(args); return { status: 200, body: { object: 'routines-tick' } }; };
  const run = driver.runRoutinesTick({ now: 1234567890, tick: fake });
  assert.equal(run.ok, true);
  assert.deepEqual(calls, [{ all: true, now: 1234567890 }], '全量 tick + now 透传');
  assert.deepEqual(run.result, { status: 200, body: { object: 'routines-tick' } });
  const broken = driver.runRoutinesTick({ now: 1, tick: () => { throw new Error('store down'); } });
  assert.equal(broken.ok, false, '异常收敛');
  assert.match(broken.error, /store down/);
  assert.equal(broken.result, undefined);
});

// ==================== ③ 真执行链路：同一到点只执行一次 ====================
test('③ 真执行链路：同一到点只执行一次（同刻重 tick 0 认领 + 回滚重放只一条任务）', () => {
  resetStore();
  const when = nextMinute();
  const created = service.createRoutine('owner-driver', {
    title: '驱动验收', schedule: { type: 'daily', at: when.text }, action: { type: 'task', text: '到点建一条' },
  }).body.routine;
  const tickAt = when.dueMs + 30_000;
  const first = driver.runRoutinesTick({ now: tickAt });
  assert.equal(first.ok, true);
  assert.equal(first.result.status, 200);
  assert.equal(first.result.body.totals.owners, 1, '全量 tick 扫到 owner');
  assert.equal(first.result.body.totals.claimed, 1, '到点认领');
  assert.equal(first.result.body.totals.executed, 1, '真执行');
  assert.equal(first.result.body.totals.failed, 0);
  const taskId = first.result.body.groups[0].results[0].targetId;
  assert.match(taskId, /^task-routine-[0-9a-f]{16}$/, '确定性任务 id');

  // 同一时刻重复 tick：at-most-once（claimDue 已推进 nextRunAt，0 认领、不重复执行）
  const again = driver.runRoutinesTick({ now: tickAt });
  assert.equal(again.result.body.totals.claimed, 0, '同一到点只执行一次');

  // 快照回滚重放（与 routines-idempotency 同口径）：确定性 id + INSERT OR IGNORE 合并，任务表仍一条
  const state = JSON.parse(fs.readFileSync(routinesFilePath(), 'utf8'));
  state.routines = state.routines.map((row) =>
    row.id === created.id ? { ...row, nextRunAt: new Date(tickAt - 60_000).toISOString() } : row);
  fs.writeFileSync(routinesFilePath(), JSON.stringify(state), 'utf8');
  const replay = driver.runRoutinesTick({ now: tickAt });
  assert.equal(replay.result.body.totals.claimed, 1, '回滚后同一到点被再次认领（动作重执行）');
  assert.equal(replay.result.body.groups[0].results[0].targetId, taskId, '重执行派生出同一任务 id');
  const stored = storeForOwner('owner-driver').tasks.get(taskId);
  assert.equal(stored.name, '驱动验收');
  assert.equal(stored.sourceKind, 'routine');
  assert.equal(stored.status, 'queued');
});

// ==================== ④ 重启语义：持久化到点，重启后仍执行 ====================
test('④ 重启语义：到期状态落盘，重启（新模块实例）后第一次 tick 仍认领执行；daily 跨天继续跑', async () => {
  resetStore();
  const when = nextMinute();
  service.createRoutine('owner-reboot', {
    title: '重启验收', schedule: { type: 'daily', at: when.text }, action: { type: 'task', text: '重启后仍跑' },
  });
  const tickAt = when.dueMs + 30_000;
  // 模拟进程重启：query 击穿缓存，拿全新 driver 实例（到期状态全在 routines.json 落盘）
  const fresh = await load('server/tomorrow/routines/driver.js', 'reboot-' + Date.now());
  const run = fresh.runRoutinesTick({ now: tickAt });
  assert.equal(run.ok, true);
  assert.equal(run.result.body.totals.claimed, 1, '重启后到期例程仍被认领');
  assert.equal(run.result.body.totals.executed, 1, '重启后到期例程真执行');
  const day1TaskId = run.result.body.groups[0].results[0].targetId;
  assert.equal(storeForOwner('owner-reboot').tasks.get(day1TaskId).name, '重启验收');

  // daily 例程：第二天同一时间继续触发（nextRunAt 按天推进，不因重启丢状态）
  const tomorrow = tickAt + 24 * 60 * 60 * 1000;
  const day2 = fresh.runRoutinesTick({ now: tomorrow });
  assert.equal(day2.result.body.totals.claimed, 1, '跨天继续触发');
  const day2TaskId = day2.result.body.groups[0].results[0].targetId;
  assert.notEqual(day2TaskId, day1TaskId, '不同天 → 不同确定性 id（各一条任务）');
  assert.equal(storeForOwner('owner-reboot').tasks.get(day2TaskId).sourceKind, 'routine');
});

// ==================== ⑤ 部署入口接线（唯一节拍器直连，不经 HTTP） ====================
test('⑤ 部署入口接线：两个入口都只调用一次节拍器；routines 门控/周期/首轮在到期表里直连 driver', () => {
  for (const file of ['server.js', 'server-3803.js']) {
    const entry = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.equal((entry.match(/startLoopScheduler\(/g) || []).length, 1, file + '：只留一处节拍器调用');
    assert.doesNotMatch(entry, /ROUTINES_TICK/, file + '：例程轮询块已收进节拍器');
  }
  const source = fs.readFileSync(path.join(ROOT, 'server/tomorrow/loopScheduler.cjs'), 'utf8');
  assert.match(source, /env\.MANAGE_BYPASS === '1' \|\| env\.ROUTINES_TICK === '1'/, '双开关门控');
  assert.match(source, /import\('\.\/routines\/driver\.js'\)|load\('\.\/routines\/driver\.js'/, '动态直连 driver 模块');
  assert.match(source, /routinesTickIntervalMs\(env\)/, '周期从 env 解析（可配）');
  assert.match(source, /everyMs: routinesIntervalMs/, '按可配周期进到期表');
  assert.match(source, /firstDelayMs: 0/, '启动即跑首轮（重启后立即补齐到期例程）');
  assert.doesNotMatch(source, /\/api\/tomorrow\/routines\/tick/, '直连不经 HTTP tick 路由（无 token/路由依赖）');
});
