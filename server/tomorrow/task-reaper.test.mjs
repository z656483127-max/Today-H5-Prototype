// task-reaper.test.mjs —— ④ 任务租约 reaper 接线（DSH 2026-12-05 第6轮 · 任务四件套收尾）：
// ① 开关/周期纯函数：TASK_REAPER_TICK/MANAGE_BYPASS 门控、TASK_REAPER_TICK_INTERVAL_MS 可配（非法/过小回退默认 60s）；
// ② runReaperTick：直连全局 store（无 actor 全表版）调 tasks.reapExpiredLeases({now})；store 可注入；异常收敛 ok:false；
// ③ 真回收链路：sqlite 过期 running → queued（复用 store 层语义，验证接线直连生效）；
// ④ 部署入口接线：server-3803.js 轮询块门控 + 周期轮询 + 直连不经 HTTP（无 token/路由依赖）。
// 隔离：STORE_DATA_DIR 指向 mkdtemp；不启动 HTTP 服务、不联网、不调供应商。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-reaper-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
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

const driver = await import('./taskReaper.js');
const { store } = await import('../store/index.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

// ==================== ① 开关 / 周期纯函数 ====================
test('① 开关：默认关闭；TASK_REAPER_TICK=1 / MANAGE_BYPASS=1 启用；其它开关不误开', () => {
  assert.equal(driver.reaperTickEnabled({}), false, '默认关闭（定时写盘需显式启用）');
  assert.equal(driver.reaperTickEnabled({ TASK_REAPER_TICK: '1' }), true);
  assert.equal(driver.reaperTickEnabled({ MANAGE_BYPASS: '1' }), true);
  assert.equal(driver.reaperTickEnabled({ TASK_REAPER_TICK: '0' }), false);
  assert.equal(driver.reaperTickEnabled({ MANAGE_BYPASS: '0', TASK_REAPER_TICK: '0' }), false);
  assert.equal(driver.reaperTickEnabled({ ROUTINES_TICK: '1' }), false, '例程开关不联动 reaper');
  assert.equal(driver.reaperTickEnabled({ BRIEF_JOBS: '1' }), false, '简报开关不联动 reaper');
});

test('① 周期：默认 60s；TASK_REAPER_TICK_INTERVAL_MS 可配；非法/过小回退默认', () => {
  assert.equal(driver.DEFAULT_REAPER_TICK_INTERVAL_MS, 60000);
  assert.equal(driver.reaperTickIntervalMs({}), 60000);
  assert.equal(driver.reaperTickIntervalMs({ TASK_REAPER_TICK_INTERVAL_MS: '5000' }), 5000, '周期可配（5s）');
  assert.equal(driver.reaperTickIntervalMs({ TASK_REAPER_TICK_INTERVAL_MS: '999' }), 60000, '<1s 回退默认（防忙循环）');
  assert.equal(driver.reaperTickIntervalMs({ TASK_REAPER_TICK_INTERVAL_MS: 'abc' }), 60000);
});

// ==================== ② runReaperTick 薄封装 ====================
test('② runReaperTick：直连 store.tasks.reapExpiredLeases({now})；异常收敛 ok:false 不抛出', async () => {
  const calls = [];
  const fake = { tasks: { reapExpiredLeases: (args) => { calls.push(args); return { ok: true, reaped: 2, taskIds: ['a', 'b'] }; } } };
  const run = await driver.runReaperTick({ now: 1234567890, store: fake });
  assert.equal(run.ok, true);
  assert.deepEqual(calls, [{ now: 1234567890 }], 'now 透传 + 无 actor 全表口径（不传 ownerId）');
  assert.deepEqual(run.result, { ok: true, reaped: 2, taskIds: ['a', 'b'] });
  const broken = await driver.runReaperTick({ now: 1, store: { tasks: { reapExpiredLeases: () => { throw new Error('store down'); } } } });
  assert.equal(broken.ok, false, '异常收敛');
  assert.match(broken.error, /store down/);
  assert.equal(broken.result, undefined);
});

// ==================== ③ 真回收链路 ====================
test('③ 真回收链路：runReaperTick 直连全局 store，过期 running 回收 queued；未过期不动', async () => {
  const id = 'reap-tick-1';
  const r = store.tasks.create({ id, name: 't', description: 'x', status: 'queued', taskType: 'plan' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const claimed = store.tasks.claimQueued({ taskId: id, now: 1000, leaseMs: 60_000, workerId: 'reaper-test' });
  assert.ok(claimed);
  const early = await driver.runReaperTick({ now: 1000 + 30_000 });
  assert.deepEqual(early.result, { ok: true, reaped: 0, taskIds: [] }, '未过期租约不动');
  const run = await driver.runReaperTick({ now: 1000 + 60_001 });
  assert.equal(run.ok, true);
  assert.deepEqual(run.result, { ok: true, reaped: 1, taskIds: [id] });
  const t = store.tasks.get(id);
  assert.equal(t.status, 'queued', '过期 running 回收为 queued');
  assert.equal(t.leaseUntil, null, '租约清空');
  assert.equal(t.workerId, null, 'worker 清空');
  const again = await driver.runReaperTick({ now: 1000 + 120_000 });
  assert.equal(again.result.reaped, 0, '已回收的再扫不动（幂等）');
});

// ==================== ④ 部署入口接线（唯一节拍器直连，不经 HTTP） ====================
test('④ 部署入口接线：两个入口都只调用一次节拍器；reaper 门控/周期/首轮在到期表里直连驱动', () => {
  for (const file of ['server.js', 'server-3803.js']) {
    const entry = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.equal((entry.match(/startLoopScheduler\(/g) || []).length, 1, file + '：只留一处节拍器调用');
    assert.doesNotMatch(entry, /TASK_REAPER_TICK/, file + '：租约回收轮询块已收进节拍器');
  }
  const source = fs.readFileSync(path.join(ROOT, 'server/tomorrow/loopScheduler.cjs'), 'utf8');
  assert.match(source, /env\.MANAGE_BYPASS === '1' \|\| env\.TASK_REAPER_TICK === '1'/, '双开关门控');
  assert.match(source, /load\('\.\/taskReaper\.js'/, '动态直连 reaper 驱动模块');
  assert.match(source, /reaperTickIntervalMs\(env\)/, '周期从 env 解析（可配）');
  assert.match(source, /everyMs: reaperIntervalMs/, '按可配周期进到期表');
  assert.match(source, /firstDelayMs: 0/, '启动即跑首轮（重启后立即回收遗留过期租约）');
  assert.doesNotMatch(source, /\/api\/tomorrow\/.*reap/i, '直连不经 HTTP（无 token/路由依赖）');
});
