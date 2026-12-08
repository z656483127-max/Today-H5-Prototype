// routines-backlog-envelope.test.mjs —— ⑦ 积压上游信封（agent-145）：
// 例程 task 动作在积压水位达上限时，store 的显式拒绝（queue_capacity_exceeded）必须透传到
// tick 结果与 lastRun.error（超限显式反馈），而不是静默吞成笼统的「任务存储不可用」；
// 聊天 task_create 工具的 create().ok=false 分支同样透传真实原因 + 稳定 code（源码断言）。
// 隔离：STORE_DATA_DIR / TOMORROW_ROUTINES_PATH 指向 mkdtemp；TASK_QUEUE_CAP 只在测试内设置/恢复；
// 不启动 HTTP 服务、不联网、不调供应商。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-backlog-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_ROUTINES_PATH = path.join(dir, 'routines.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.P5_SESSION_SECRET = 'routines-backlog-test-secret';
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

const { store } = await import('../../store/index.js');
const driver = await import('./driver.js');
const service = await import('./service.js');
const { routinesFilePath } = await import('./store.js');

const pad = (value) => String(value).padStart(2, '0');
const atOf = (date) => pad(date.getHours()) + ':' + pad(date.getMinutes());

function nextMinute() {
  const base = new Date();
  const at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), base.getHours(), base.getMinutes() + 1, 0, 0);
  return { text: atOf(at), dueMs: at.getTime() };
}

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑦ 例程 task 动作撞积压上限：create().ok=false 透传 queue_capacity_exceeded 原因，不静默吞因', () => {
  try { fs.rmSync(routinesFilePath(), { force: true }); } catch {}
  for (const t of store.tasks.list({ limit: 500 })) store.tasks.remove(t.id);
  const prior = process.env.TASK_QUEUE_CAP;
  process.env.TASK_QUEUE_CAP = '2';
  try {
    // 先占满积压（cap=2）：两条未终态任务
    store.tasks.create({ id: 'bk-1', name: '积压一', description: 'x', status: 'queued', taskType: 'plan' });
    store.tasks.create({ id: 'bk-2', name: '积压二', description: 'x', status: 'queued', taskType: 'plan' });

    const when = nextMinute();
    const created = service.createRoutine('owner-bk', {
      title: '积压例程', schedule: { type: 'daily', at: when.text }, action: { type: 'task', text: '到点建任务' },
    });
    assert.equal(created.status, 200);
    const tickAt = when.dueMs + 30_000;
    const run = driver.runRoutinesTick({ now: tickAt });
    assert.equal(run.ok, true);
    assert.equal(run.result.status, 200);
    assert.equal(run.result.body.totals.claimed, 1, '例程到点照常认领');
    assert.equal(run.result.body.totals.executed, 0, '任务动作未成功');
    assert.equal(run.result.body.totals.failed, 1);
    const result = run.result.body.groups[0].results[0];
    assert.equal(result.ok, false);
    assert.match(result.error, /积压已达上限/, '超限原因透传（不静默为「任务存储不可用」）');

    // lastRun.error 落盘同样透传真实原因，排障可见
    const state = JSON.parse(fs.readFileSync(routinesFilePath(), 'utf8'));
    const row = state.routines.find((item) => item.id === created.body.routine.id);
    assert.equal(row.lastRun.ok, false);
    assert.match(row.lastRun.error, /积压已达上限/, 'lastRun.error 透传超限原因');
    assert.equal(store.tasks.get('bk-1').status, 'queued', '被拒动作不落新任务、不动既有积压');
  } finally {
    if (prior === undefined) delete process.env.TASK_QUEUE_CAP; else process.env.TASK_QUEUE_CAP = prior;
  }
});

test('⑦ 聊天 task_create 信封：create().ok=false 分支透传真实原因 + 稳定 code（源码断言）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'app', 'api', 'chat', 'route.js'), 'utf8');
  assert.match(source, /created\.ok === false/, '检查 create().ok 失败分支');
  assert.match(source, /\(created && created\.code\) \|\| 'task\.create_failed'/, '失败信封带稳定 code（超限显式反馈）');
  assert.match(source, /created\.error \|\| created\.message/, '真实原因透传，不静默');
});
