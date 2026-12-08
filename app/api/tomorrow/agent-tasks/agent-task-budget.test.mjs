// app/api/tomorrow/agent-tasks/agent-task-budget.test.mjs —— 任务 #14④ 验收：A3 预算闸覆盖后台任务（task.run）
//
// 核对结论（改前）：内核 `setBudgetGate()` 在运行代码里没有任何调用方 → 预算闸恒放行；
// `task_agent` 执行者只把模型 usage 写回 agent-tasks 记录，不进任何用量/预算账。本文件逐条验收补齐后的行为：
//   ① 接线存在：instrumentation 启动时装预算闸；task.run 在作业登记表里是 model:true；
//   ② 模型调用计入预算：task.usage.tokens 对账进每日预算账（同一 taskId 只记一次；跨业务日归零）；
//   ③ 有上限：每日次数/token 上限到顶 → 内核把 task.run 拦成 {ok:false, skipped:'budget'}，
//      kernelAudit({actor}) 出现 'skipped:budget'；application/agentTasks 按既有分支把任务标失败并回报
//      「今天的额度用完了，任务没跑」；
//   ④ 只拦后台任务：其它 model:true 作业（content.insight）不被本闸误伤。
//
// 运行（仓库根）：node --test app/api/tomorrow/agent-tasks/agent-task-budget.test.mjs
// 本文件不登记进 scripts/p5-manifest.json（p5 清单冻结、测试内容有哈希完整性门；避免与并行改动争抢清单），
// 直接 node --test 可复跑，作为本卡验收证据；未进 p5 全量门禁这一点在交付报告里如实写明。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-task-budget-'));
Object.assign(process.env, {
  STORE_DATA_DIR: path.join(TMP, 'store'),
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
  TOMORROW_AGENT_TASKS: '1',
  SCHEDULER_ENABLED: '0',
  TOMORROW_AUTHN_ENABLED: '0',
});
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const { JOBS } = await import('../../../../server/tomorrow/kernel/jobs.js');
const { runJob, setBudgetGate, kernelAudit } = await import('../../../../server/tomorrow/kernel/scheduler.js');
const { createAgentTaskStore } = await import('../../../../server/tomorrow/agentTasks/store.js');
const { createAgentTaskService } = await import('../../../../server/tomorrow/application/agentTasks.js');
const { createMessageStore } = await import('../../../../server/tomorrow/messageStore.js');
const budget = await import('../../../../server/tomorrow/budget/agentTaskBudget.js');

const BUDGET = 'agentTaskBudget.js';
const DAY_MS = 24 * 3600 * 1000;

// 每个用例一套隔离夹具：独立数据目录 + 独立任务存储 + 自定义预算上限 env
let seq = 0;
function fixture(overrides = {}) {
  const dir = path.join(TMP, 'case-' + (++seq));
  const store = createAgentTaskStore({ filePath: path.join(dir, 'agent-tasks.json') });
  const env = {
    STORE_DATA_DIR: path.join(dir, 'store'),
    TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
    TOMORROW_AGENT_TASKS: '1',
    ...overrides,
  };
  fs.mkdirSync(env.STORE_DATA_DIR, { recursive: true });
  return { dir, store, env };
}

// 直接落一条「已完成」的后台任务记录（等价于 executor 跑完后 application 写回的 usage/结果）
function seedFinished(store, { actor, name, tokens = 0, calls = 1, status = 'succeeded' }) {
  const created = store.create({ actor, name, kind: 'research', brief: '说明说明：' + name });
  assert.equal(created.ok, true);
  assert.equal(store.transition({ actor, taskId: created.task.taskId, to: 'running' }).ok, true);
  const patch = status === 'succeeded'
    ? { result: { summary: '做完', report: '结论[1]', sources: [{ title: '来源', url: 'https://example.com/a' }] }, usage: { calls, tokens } }
    : { error: { code: 'failed', message: '失败' }, usage: { calls, tokens } };
  assert.equal(store.transition({ actor, taskId: created.task.taskId, to: status, patch }).ok, true);
  return store.get({ actor, taskId: created.task.taskId }).task;
}

// ---------------- ① 缺口核对：作业登记 + 启动接线 ----------------
test('① 接线核对：task.run 登记为 model:true 的角色作业；启动钩子已装预算闸（改前无任何 setBudgetGate 调用方）', () => {
  assert.equal(JOBS['task.run'].model, true, 'task.run 必须标 model:true 才会过内核预算闸');
  assert.equal(JOBS['task.run'].role, 'task_agent');
  assert.deepEqual(JOBS['task.run'].writes, ['agent_tasks']);

  const instrumentation = fs.readFileSync(path.join(ROOT, 'instrumentation.js'), 'utf8');
  assert.match(instrumentation, /installAgentTaskBudgetGate/, 'Next 启动钩子必须装后台任务预算闸');

  const scheduler = fs.readFileSync(path.join(ROOT, 'server/tomorrow/kernel/scheduler.js'), 'utf8');
  assert.match(scheduler, /export function setBudgetGate/, '内核预算闸入口存在');
  const moduleSource = fs.readFileSync(path.join(ROOT, 'server/tomorrow/budget/agentTaskBudget.js'), 'utf8');
  assert.match(moduleSource, /setBudgetGate\(/, BUDGET + ' 必须把闸装进内核');
  assert.match(moduleSource, /task\.run/, '预算闸只拦 task.run');
});

// ---------------- ② 上限解析 ----------------
test('② 上限可配：env 覆盖次数/token 上限；非法值回落默认（默认 10 次 / 400000 tokens）', () => {
  assert.deepEqual(budget.agentTaskBudgetCaps({}), { maxRuns: budget.DEFAULT_DAILY_RUNS, maxTokens: budget.DEFAULT_DAILY_TOKENS });
  assert.deepEqual(
    budget.agentTaskBudgetCaps({ TOMORROW_AGENT_TASK_DAILY_RUNS: '3', TOMORROW_AGENT_TASK_DAILY_TOKENS: '12345' }),
    { maxRuns: 3, maxTokens: 12345 },
  );
  for (const bad of ['0', '-2', '1.5', 'abc', '']) {
    assert.deepEqual(
      budget.agentTaskBudgetCaps({ TOMORROW_AGENT_TASK_DAILY_RUNS: bad, TOMORROW_AGENT_TASK_DAILY_TOKENS: bad }),
      { maxRuns: budget.DEFAULT_DAILY_RUNS, maxTokens: budget.DEFAULT_DAILY_TOKENS },
      '非法上限必须回落默认：' + bad,
    );
  }
});

// ---------------- ③ 计量：模型用量计入预算（对账幂等） ----------------
test('③ 模型调用计入预算：task.usage.tokens 对账进每日预算账，同一 taskId 只记一次', () => {
  const { store, env } = fixture();
  const a = seedFinished(store, { actor: 'u-budget-a', name: '查门票', tokens: 1234, calls: 2 });
  assert.equal(a.usage.tokens, 1234);
  const before = budget.agentTaskBudgetStatus({ actor: 'u-budget-b', env, store });
  assert.equal(before.ok, true);
  assert.equal(before.tokens, 0, '没跑过后台任务的人不占预算');

  const first = budget.agentTaskBudgetStatus({ actor: 'u-budget-a', env, store });
  assert.equal(first.tokens, 1234, '执行者记录的 usage.tokens 必须计入预算');
  assert.equal(first.runs, 0, '已完成任务不占「准入次数」（准入在闸门处计）');
  assert.equal(first.exceeded, false);
  const again = budget.agentTaskBudgetStatus({ actor: 'u-budget-a', env, store });
  assert.equal(again.tokens, 1234, '同一 taskId 不得重复记账');
  assert.ok(again.remainingTokens === budget.DEFAULT_DAILY_TOKENS - 1234);

  // 第二条任务（不同账号）按人隔离
  seedFinished(store, { actor: 'u-budget-b', name: '查路线', tokens: 66 });
  assert.equal(budget.agentTaskBudgetStatus({ actor: 'u-budget-b', env, store }).tokens, 66);
  assert.equal(budget.agentTaskBudgetStatus({ actor: 'u-budget-a', env, store }).tokens, 1234, '别人的用量不进我的账');

  // 账本落盘：JSON 域可读、带 accounted 明细（便于核对）
  const budgetFile = path.join(env.STORE_DATA_DIR, 'agent-task-budget.json');
  assert.equal(fs.existsSync(budgetFile), true);
  const saved = JSON.parse(fs.readFileSync(budgetFile, 'utf8'));
  assert.equal(saved.version, budget.AGENT_TASK_BUDGET_VERSION);
  assert.equal(saved.actors['u-budget-a'].tokens, 1234);
});

test('③-2 业务日切换：跨日用量/次数归零（不把昨天的账带到今天）', () => {
  const { store, env } = fixture();
  seedFinished(store, { actor: 'u-day', name: '昨天的任务', tokens: 999 });
  const now = Date.now();
  const today = budget.agentTaskBudgetStatus({ actor: 'u-day', env, store, now });
  assert.equal(today.ok, true);
  assert.equal(today.tokens, 999);
  const tomorrow = budget.agentTaskBudgetStatus({ actor: 'u-day', env, store, now: now + DAY_MS });
  assert.equal(tomorrow.ok, true);
  assert.equal(tomorrow.tokens, 0, '跨业务日必须归零');
  assert.equal(tomorrow.runs, 0);
});

// ---------------- ④ 有上限：闸门拦截（内核层 + 应用层既有分支） ----------------
test('④ 预算到顶：内核把 task.run 拦成 skipped:budget，kernelAudit 留痕，调用方走既有失败分支', async () => {
  const { store, env } = fixture({ TOMORROW_AGENT_TASK_DAILY_TOKENS: '1000' });
  seedFinished(store, { actor: 'u-gate', name: '花超预算的任务', tokens: 1500 });
  budget.installAgentTaskBudgetGate({ env, store });
  try {
    let ran = false;
    const result = await runJob('task.run', { actor: 'u-gate', key: 'gate-key', trigger: 'chat', env }, async () => {
      ran = true;
      return { ok: true };
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'budget_exhausted');
    assert.equal(result.skipped, 'budget');
    assert.equal(ran, false, '超额时执行者不得被调用（不花模型钱）');

    const audit = kernelAudit({ actor: 'u-gate' });
    assert.ok(audit.some((row) => row.kind === 'task.run' && row.code === 'skipped:budget'), 'kernelAudit 应留 skipped:budget');
  } finally {
    setBudgetGate(null);
  }
});

test('④-2 次数上限：放行 N 次后第 N+1 次拒绝；只拦 task.run，其它 model:true 作业不被误伤', async () => {
  const { store, env } = fixture({ TOMORROW_AGENT_TASK_DAILY_RUNS: '2' });
  budget.installAgentTaskBudgetGate({ env, store });
  try {
    const allowed = [];
    for (let i = 0; i < 2; i += 1) {
      const r = await runJob('task.run', { actor: 'u-runs', key: 'run-' + i, trigger: 'chat', env }, async () => ({ ok: true }));
      allowed.push(r.skipped || 'ran');
      assert.notEqual(r.skipped, 'budget', '第 ' + (i + 1) + ' 次在次数上限内，必须放行');
    }
    assert.deepEqual(allowed, ['ran', 'ran']);
    const third = await runJob('task.run', { actor: 'u-runs', key: 'run-3', trigger: 'chat', env }, async () => ({ ok: true }));
    assert.equal(third.skipped, 'budget', '超过次数上限必须拦');

    // 其它 model:true 作业不经过本闸（A3 #12 全量预算的职责），不能被后台任务预算误伤
    let insightRan = false;
    const insight = await runJob('content.insight', { actor: 'u-runs', trigger: 'page', env }, async () => { insightRan = true; return { ok: true }; });
    assert.equal(insight.ok, true);
    assert.equal(insight.skipped, undefined);
    assert.equal(insightRan, true, 'content.insight 不应被后台任务预算闸拦截');

    const status = budget.agentTaskBudgetStatus({ actor: 'u-runs', env, store });
    assert.equal(status.ok, true);
    assert.equal(status.runs, 2, '准入次数按放行次数计');
  } finally {
    setBudgetGate(null);
  }
});

test('④-3 端到端（application/agentTasks 既有分支）：第 1 个任务跑完，第 2 个因预算被拦并标失败回报', async () => {
  const { dir, store, env } = fixture({ TOMORROW_AGENT_TASK_DAILY_RUNS: '1', TOMORROW_AGENT_TASK_DAILY_TOKENS: '100000' });
  const messages = createMessageStore({ filePath: path.join(dir, 'messages.json') });
  let runs = 0;
  const service = createAgentTaskService({
    store,
    messages,
    env,
    run: async () => {
      runs += 1;
      return { status: 'succeeded', result: { summary: '免费', report: '门票免费[1]', sources: [{ title: '官网', url: 'https://museum.example/ticket' }] }, usage: { calls: 2, tokens: 300 } };
    },
  });
  budget.installAgentTaskBudgetGate({ env, store });
  try {
    const first = service.create({ actor: 'u2e', conversationId: 'main', name: '查门票', kind: 'research', brief: '查西湖博物馆门票' });
    assert.equal(first.ok, true);
    await first.job;
    assert.equal(runs, 1);
    assert.equal(store.get({ actor: 'u2e', taskId: first.task.taskId }).task.status, 'succeeded');

    // 模型用量（executor 写回任务记录的 usage.tokens）已计入预算账
    const status = budget.agentTaskBudgetStatus({ actor: 'u2e', env, store });
    assert.equal(status.runs, 1);
    assert.equal(status.tokens, 300, '第 1 个任务的 300 tokens 应计入预算');

    // 第 2 个任务：次数上限 1 → 闸门拦下；application/agentTasks 既有分支标失败并回报
    const second = service.create({ actor: 'u2e', conversationId: 'main', name: '查路线', kind: 'research', brief: '查杭州到上海的高铁' });
    assert.equal(second.ok, true);
    const secondJob = await second.job;
    assert.equal(secondJob.ok, false);
    assert.equal(secondJob.skipped, 'budget');
    assert.equal(runs, 1, '被拦的任务不得调用执行者（不花模型钱）');
    const failed = store.get({ actor: 'u2e', taskId: second.task.taskId }).task;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error.message, /额度用完了/, '失败原因必须是「今天的额度用完了，任务没跑」');
    // 结果按既有模板回报到原对话（主控工具回报口径不变）
    const delivered = messages.list({ actor: 'u2e', conversationId: 'main' }).items;
    assert.ok(delivered.some((m) => m.role === 'assistant' && /额度用完了/.test(m.text)), '被预算拦下的任务要回报原因');
  } finally {
    setBudgetGate(null);
  }
});
