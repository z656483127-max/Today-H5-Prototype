// app/api/tomorrow/agent-tasks/agent-budget-cover.test.mjs —— A5 验收：预算闸覆盖检查员/主动开口影子/关系抽取
//
// 改前（cc 交接 §8 / DSH 接手复盘 §五-2）：agentTaskBudget 只拦 task.run；三个新作业的模型调用不进预算账：
//   · verify.check（检查员抽查，readModels/verifier.js 里经角色 verifier 调模型）
//   · proactive.shadow（主动开口影子，readModels/proactiveShadow.js 里经角色 chat 调模型）
//   · 关系抽取（B3：记忆维护 memory.maintain 的同一次模型调用里顺带抽，不单独调模型）
// 本文件逐条验收 A5 补齐后的行为：
//   ① 接线：3 种作业在 kernel/jobs.js 都是 model:true（会过内核闸）；预算闸仍挂 globalThis（跨 bundle 共享，不破坏）；
//   ② 上限：3 类作业各有每日准入 + token 上限（env 可覆盖，非法回落默认；关系抽取只在开关开时计入）；
//   ③ 闸门：超额 → runJob 返回 {ok:false, code:'budget_exhausted', skipped:'budget'}，kernelAudit 出现 skipped:budget，
//      原因随结果 budget 字段返回；作业函数不得被调用（不花模型钱）；
//   ④ 计量：检查员/关系抽取按保守估算预扣 token；影子按 proactive-shadow.json 每条真实 tokens 对账；
//   ⑤ 降级：各调用方按既有路径降级（检查员少一条记录 / 影子少一条日志 / 记忆少一次维护），会话/任务不受影响；
//   ⑥ 不误伤：其它 model:true 作业（content.insight 等）仍不拦；task.run 原有口径不变。
//
// 运行（仓库根）：node --test app/api/tomorrow/agent-tasks/agent-budget-cover.test.mjs
// 本文件不登记进 scripts/p5-manifest.json（清单是冻结的哈希完整性门；同 #14 的 agent-task-budget.test.mjs 先例），
// 直接 node --test 可复跑，作为本卡验收证据；未进 p5 全量门禁这一点在交付报告里如实写明。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-budget-cover-'));
Object.assign(process.env, {
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
  SCHEDULER_ENABLED: '0',
  TOMORROW_AUTHN_ENABLED: '0',
});
if (process.cwd() !== ROOT) process.chdir(ROOT);
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const { JOBS } = await import('../../../../server/tomorrow/kernel/jobs.js');
const { runJob, setBudgetGate, kernelAudit } = await import('../../../../server/tomorrow/kernel/scheduler.js');
const { createAgentTaskStore } = await import('../../../../server/tomorrow/agentTasks/store.js');
const { createAgentTaskService } = await import('../../../../server/tomorrow/application/agentTasks.js');
const { createMessageStore } = await import('../../../../server/tomorrow/messageStore.js');
const { shadowAfterTick } = await import('../../../../server/tomorrow/application/proactiveShadow.js');
const { appendShadowLog, readShadowLog } = await import('../../../../server/tomorrow/readModels/proactiveShadow.js');
const { readVerifierLog } = await import('../../../../server/tomorrow/readModels/verifier.js');
const budget = await import('../../../../server/tomorrow/budget/agentTaskBudget.js');

const SCHEDULER_URL = new URL('../../../../server/tomorrow/kernel/scheduler.js', import.meta.url).href;
let seq = 0;

// 每个用例一套隔离夹具：独立数据目录 + 自定义预算上限 env
function fixture(overrides = {}) {
  const dir = path.join(TMP, 'case-' + (++seq));
  const env = {
    STORE_DATA_DIR: path.join(dir, 'store'),
    TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
    ...overrides,
  };
  fs.mkdirSync(env.STORE_DATA_DIR, { recursive: true });
  return { dir, env };
}

const budgetFile = (env) => path.join(env.STORE_DATA_DIR, 'agent-task-budget.json');
const age = (actor, kind, env, trigger = 'test') => ({ actor, kind, trigger, env, timeoutMs: 5000 });

// ---------------- ① 接线核对：3 个作业会过闸；闸仍挂 globalThis（跨 bundle 共享） ----------------
test('① 接线：verify.check / proactive.shadow / memory.maintain 都是 model:true；预算闸仍在 globalThis 上（跨 bundle 不破坏）', () => {
  for (const kind of ['verify.check', 'proactive.shadow', 'memory.maintain']) {
    assert.equal(JOBS[kind].model, true, kind + ' 必须标 model:true 才会过内核预算闸');
  }
  const schedulerSource = fs.readFileSync(path.join(ROOT, 'server/tomorrow/kernel/scheduler.js'), 'utf8');
  assert.match(schedulerSource, /Symbol\.for\('tomorrow\.budgetGate'\)/, '预算闸必须用 Symbol.for 跨 bundle 共享');
  assert.match(schedulerSource, /globalThis\[BUDGET_GATE_KEY\]/, '预算闸必须挂 globalThis（不是模块级变量）');
  const moduleSource = fs.readFileSync(path.join(ROOT, 'server/tomorrow/budget/agentTaskBudget.js'), 'utf8');
  for (const kind of ['verify.check', 'proactive.shadow', 'memory.maintain', 'TOMORROW_RELATION_EXTRACT']) {
    assert.ok(moduleSource.includes(kind), '预算模块必须覆盖 ' + kind);
  }
  assert.match(moduleSource, /setBudgetGate\(/, '预算模块必须把闸装进内核');
});

test('①-2 跨 bundle：另一份调度器模块实例（模拟 instrumentation 与 route 两套 webpack bundle）看到同一个闸', async () => {
  const { env } = fixture({ TOMORROW_VERIFIER_DAILY_RUNS: '1' });
  const other = await import(SCHEDULER_URL + '?bundle=2');
  budget.installAgentTaskBudgetGate({ env });
  try {
    assert.equal(typeof globalThis[Symbol.for('tomorrow.budgetGate')], 'function', '闸要挂在 globalThis');
    assert.equal((await runJob('verify.check', age('u-bundle', 'verify.check', env), async () => ({ ok: true }))).ok, true);
    // 换个模块实例调 runJob：仍必须被同一道闸拦住
    const blocked = await other.runJob('verify.check', age('u-bundle', 'verify.check', env), async () => ({ ok: true }));
    assert.equal(blocked.ok, false);
    assert.equal(blocked.skipped, 'budget');
  } finally {
    setBudgetGate(null);
    assert.equal(globalThis[Symbol.for('tomorrow.budgetGate')], null, '卸载后 globalThis 上不留旧闸');
  }
});

// ---------------- ② 上限：3 类作业各自的每日准入 + token 上限 ----------------
test('② 上限可配：检查员/影子/关系抽取各有默认与 env 覆盖；非法回落默认；未覆盖作业返回 null', () => {
  assert.deepEqual(budget.jobBudgetCaps('verify.check', {}), { maxRuns: budget.DEFAULT_VERIFY_DAILY_RUNS, maxTokens: budget.DEFAULT_VERIFY_DAILY_TOKENS });
  assert.deepEqual(
    budget.jobBudgetCaps('verify.check', { TOMORROW_VERIFIER_DAILY_RUNS: '3', TOMORROW_VERIFIER_DAILY_TOKENS: '12345' }),
    { maxRuns: 3, maxTokens: 12345 },
  );
  assert.deepEqual(
    budget.jobBudgetCaps('proactive.shadow', { TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS: '7', TOMORROW_PROACTIVE_SHADOW_DAILY_TOKENS: '9000' }),
    { maxRuns: 7, maxTokens: 9000 },
  );
  // 关系抽取只在 TOMORROW_RELATION_EXTRACT=1 时计入（默认关：不改变记忆维护原行为）
  assert.equal(budget.jobBudgetCaps('memory.maintain', {}), null);
  assert.deepEqual(
    budget.jobBudgetCaps('memory.maintain', { TOMORROW_RELATION_EXTRACT: '1', TOMORROW_RELATION_DAILY_RUNS: '5', TOMORROW_RELATION_DAILY_TOKENS: '2500' }),
    { maxRuns: 5, maxTokens: 2500 },
  );
  for (const bad of ['0', '-2', '1.5', 'abc', '']) {
    assert.deepEqual(
      budget.jobBudgetCaps('verify.check', { TOMORROW_VERIFIER_DAILY_RUNS: bad, TOMORROW_VERIFIER_DAILY_TOKENS: bad }),
      { maxRuns: budget.DEFAULT_VERIFY_DAILY_RUNS, maxTokens: budget.DEFAULT_VERIFY_DAILY_TOKENS },
      '非法上限必须回落默认：' + bad,
    );
  }
  // 其它 model:true 作业不在 A5 覆盖范围（全量按角色预算属 A3 #12）
  assert.equal(budget.jobBudgetCaps('content.insight', {}), null);
  assert.equal(budget.jobBudgetCaps('memory.extract', {}), null);
});

// ---------------- ③ 检查员：准入计次 + 估算 token，超额 → skipped:budget ----------------
test('③ 检查员 verify.check：每日准入到顶 → 内核 skipped:budget；token 按保守估算预扣并进子账', async () => {
  const { env } = fixture({ TOMORROW_VERIFIER_DAILY_RUNS: '2' });
  budget.installAgentTaskBudgetGate({ env });
  try {
    let ran = 0;
    for (let i = 0; i < 2; i += 1) {
      const r = await runJob('verify.check', age('u-verify', 'verify.check', env), async () => { ran += 1; return { ok: true }; });
      assert.equal(r.ok, true, '第 ' + (i + 1) + ' 次在上限内必须放行');
    }
    const third = await runJob('verify.check', age('u-verify', 'verify.check', env), async () => { ran += 1; return { ok: true }; });
    assert.equal(ran, 2, '超额时作业函数不得被调用（不花模型钱）');
    assert.equal(third.ok, false);
    assert.equal(third.code, 'budget_exhausted');
    assert.equal(third.skipped, 'budget');
    assert.equal(third.budget.kind, 'verify.check', '拒绝原因随结果返回（便于审计/测试）');
    assert.match(third.budget.message, /检查员抽查/);

    const rows = kernelAudit({ actor: 'u-verify' });
    assert.ok(rows.some((row) => row.kind === 'verify.check' && row.code === 'skipped:budget'), 'kernelAudit 应留 skipped:budget');

    const status = budget.agentTaskBudgetStatus({ actor: 'u-verify', env });
    assert.equal(status.ok, true);
    assert.equal(status.jobs['verify.check'].runs, 2);
    assert.equal(status.jobs['verify.check'].tokens, 2 * budget.VERIFY_EST_TOKENS, '检查员 token 按估算预扣');
    assert.equal(status.jobs['verify.check'].exceeded, true);
    // 落盘：账本子账可读、带 accounted 明细便于核对
    const saved = JSON.parse(fs.readFileSync(budgetFile(env), 'utf8'));
    assert.equal(saved.version, budget.AGENT_TASK_BUDGET_VERSION);
    assert.equal(saved.actors['u-verify'].jobs['verify.check'].runs, 2);
  } finally {
    setBudgetGate(null);
  }
});

test('③-2 检查员 token 上限：到期 → 拦；等预算的人不受影响（按人隔离）', async () => {
  const { env } = fixture({ TOMORROW_VERIFIER_DAILY_RUNS: '100', TOMORROW_VERIFIER_DAILY_TOKENS: String(budget.VERIFY_EST_TOKENS) });
  budget.installAgentTaskBudgetGate({ env });
  try {
    assert.equal((await runJob('verify.check', age('u-vtok', 'verify.check', env), async () => ({ ok: true }))).ok, true);
    const blocked = await runJob('verify.check', age('u-vtok', 'verify.check', env), async () => ({ ok: true }));
    assert.equal(blocked.skipped, 'budget');
    assert.match(blocked.budget.message, /额度用完了/);
    assert.equal((await runJob('verify.check', age('u-vtok-other', 'verify.check', env), async () => ({ ok: true }))).ok, true, '别人的额度不进我的账');
  } finally {
    setBudgetGate(null);
  }
});

// ---------------- ④ 主动开口影子：真判计次（准入不扣次）+ 影子日志真实 tokens 对账 ----------------
test('④ 主动开口影子 proactive.shadow：准入不扣次、真判计次 + 影日志真实 tokens 对账；超额 → skipped:budget', async () => {
  const { dir, env } = fixture({ TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS: '2' });
  env.TOMORROW_PROACTIVE_SHADOW_PATH = path.join(dir, 'proactive-shadow.json');
  const at = new Date().toISOString();
  appendShadowLog({ actor: 'u-shadow', at, rule: {}, model: null, error: null, tokens: 4000 }, { filePath: env.TOMORROW_PROACTIVE_SHADOW_PATH });
  budget.installAgentTaskBudgetGate({ env });
  try {
    // 准入不扣次（AG-01，2026-12-09）：tick 的 no_signal/unchanged 只是过闸进作业，作业 quick-skip 不调模型 → runs 不涨。
    for (let i = 0; i < 3; i += 1) {
      const r = await runJob('proactive.shadow', age('u-shadow', 'proactive.shadow', env), async () => ({ ok: true, skipped: 'unchanged' }));
      assert.equal(r.ok, true, '准入在次数上限内必须放行（作业自己决定是否真判）');
    }
    let status = budget.agentTaskBudgetStatus({ actor: 'u-shadow', env });
    assert.equal(status.jobs['proactive.shadow'].runs, 0, 'no_signal/unchanged 准入不得扣真判次数');
    assert.equal(status.jobs['proactive.shadow'].admissions, 3, '准入尝试单独记（读侧分得清「准入」与「真判」）');
    // 真判计次：影子确认真要调模型时（作业体内）调 consumeJobRun，每次计 1 次。
    for (let i = 0; i < 2; i += 1) {
      assert.equal(budget.consumeJobRun({ kind: 'proactive.shadow', actor: 'u-shadow', env }).ok, true, '第 ' + (i + 1) + ' 次真判在上限内必须放行');
    }
    status = budget.agentTaskBudgetStatus({ actor: 'u-shadow', env });
    assert.equal(status.jobs['proactive.shadow'].runs, 2, '只有真判计次');
    assert.equal(status.jobs['proactive.shadow'].tokens, 4000, '影子日志里的真实 tokens 必须计入预算（不是估算）');
    assert.equal(status.jobs['proactive.shadow'].exceeded, true);
    // 打满后：真判被拒；准入预检也被拦（打满不再静默，落盘/日志见 AG-02 专项用例）
    const fourthCharge = budget.consumeJobRun({ kind: 'proactive.shadow', actor: 'u-shadow', env });
    assert.equal(fourthCharge.ok, false);
    assert.equal(fourthCharge.code, 'agent_task_budget.exceeded');
    const blocked = await runJob('proactive.shadow', age('u-shadow', 'proactive.shadow', env), async () => ({ ok: true }));
    assert.equal(blocked.skipped, 'budget', '打满后准入被拦（不调模型）');
    assert.equal(blocked.budget.kind, 'proactive.shadow');
    assert.match(blocked.budget.message, /主动开口影子/);
  } finally {
    setBudgetGate(null);
  }
});

test('④-2 影子 token 上限：影日志已用 token 到顶 → 直接拦；上限内准入后再对账', async () => {
  const { dir, env } = fixture({ TOMORROW_PROACTIVE_SHADOW_DAILY_TOKENS: '3000' });
  env.TOMORROW_PROACTIVE_SHADOW_PATH = path.join(dir, 'proactive-shadow.json');
  appendShadowLog({ actor: 'u-stok', at: new Date().toISOString(), rule: {}, model: null, error: null, tokens: 4000 }, { filePath: env.TOMORROW_PROACTIVE_SHADOW_PATH });
  budget.installAgentTaskBudgetGate({ env });
  try {
    const blocked = await runJob('proactive.shadow', age('u-stok', 'proactive.shadow', env), async () => ({ ok: true }));
    assert.equal(blocked.skipped, 'budget');
    assert.match(blocked.budget.message, /额度用完了/);
    assert.equal((await runJob('proactive.shadow', age('u-stok-other', 'proactive.shadow', env), async () => ({ ok: true }))).ok, true);
  } finally {
    setBudgetGate(null);
  }
});

// ---------------- ⑤ 关系抽取：随记忆维护计入（开关开才计） ----------------
test('⑤ 关系抽取（memory.maintain 同一次调用）：开关开 → 准入计入关系预算，超额 skipped:budget；开关关 → 不改变维护原行为', async () => {
  const { env } = fixture({ TOMORROW_RELATION_EXTRACT: '1', TOMORROW_RELATION_DAILY_RUNS: '2' });
  budget.installAgentTaskBudgetGate({ env });
  try {
    let ran = 0;
    for (let i = 0; i < 2; i += 1) {
      const r = await runJob('memory.maintain', age('u-rel', 'memory.maintain', env), async () => { ran += 1; return { ok: true }; });
      assert.equal(r.ok, true, '第 ' + (i + 1) + ' 次在上限内必须放行');
    }
    const third = await runJob('memory.maintain', age('u-rel', 'memory.maintain', env), async () => { ran += 1; return { ok: true }; });
    assert.equal(ran, 2, '超额时不得调模型（少一次记忆维护）');
    assert.equal(third.skipped, 'budget');
    assert.equal(third.budget.kind, 'memory.maintain');
    assert.equal(third.budget.bucket, 'memory.relations');
    assert.match(third.budget.message, /关系抽取/);
    const status = budget.agentTaskBudgetStatus({ actor: 'u-rel', env });
    assert.equal(status.jobs['memory.relations'].runs, 2);
    assert.equal(status.jobs['memory.relations'].tokens, 2 * budget.RELATION_EST_TOKENS);
    // 关系抽取预算超额只影响记忆维护准入，不连带其它作业
    assert.equal((await runJob('content.insight', age('u-rel', 'content.insight', env), async () => ({ ok: true }))).ok, true);
  } finally {
    setBudgetGate(null);
  }

  // 开关关：memory.maintain 不进预算闸（默认关闭时行为与 A5 前一致）
  const { env: offEnv } = fixture({ TOMORROW_RELATION_DAILY_RUNS: '1' });
  budget.installAgentTaskBudgetGate({ env: offEnv });
  try {
    for (let i = 0; i < 3; i += 1) {
      const r = await runJob('memory.maintain', age('u-rel-off', 'memory.maintain', offEnv), async () => ({ ok: true }));
      assert.equal(r.ok, true, '关系抽取开关关时，记忆维护不应被关系预算拦');
    }
  } finally {
    setBudgetGate(null);
  }
});

// ---------------- ⑥ 降级路径：各调用方按既有分支走，不抛、不破坏主流程 ----------------
test('⑥ 检查员降级（application/agentTasks 既有分支）：预算被拦 → 任务照常成功、少一条检查记录、不抛', async () => {
  const { dir, env } = fixture({ TOMORROW_AGENT_TASKS: '1', TOMORROW_VERIFIER: '1', TOMORROW_VERIFIER_DAILY_RUNS: '1' });
  const store = createAgentTaskStore({ filePath: path.join(dir, 'agent-tasks.json') });
  const messages = createMessageStore({ filePath: path.join(dir, 'messages.json') });
  const verifierFile = path.join(dir, 'verifier-log.json');
  let checks = 0;
  const service = createAgentTaskService({
    store,
    messages,
    env,
    run: async () => ({
      status: 'succeeded',
      result: { summary: '查完了', report: '门票免费[1]', sources: [{ title: '官网', url: 'https://museum.example/ticket' }] },
      evidence: ['官网原文：门票免费'],
      usage: { calls: 2, tokens: 300 },
    }),
    verifierDeps: { filePath: verifierFile, complete: async () => { checks += 1; return { ok: true, content: '{"supported":true,"unsupported":[],"note":"有依据"}' }; } },
  });
  budget.installAgentTaskBudgetGate({ env, store });
  try {
    // 先把检查员预算用完（第 1 次能过，任务交卷后的 verify.check 被拦）
    assert.equal((await runJob('verify.check', age('u-deg', 'verify.check', env), async () => ({ ok: true }))).ok, true);
    const job = service.create({ actor: 'u-deg', conversationId: 'main', name: '查门票', kind: 'research', brief: '查西湖博物馆门票' });
    assert.equal(job.ok, true);
    const result = await job.job;
    assert.equal(result.ok, true, '任务本身照常成功（检查员只是抽查，不影响任务）');
    const saved = store.get({ actor: 'u-deg', taskId: job.task.taskId }).task;
    assert.equal(saved.status, 'succeeded');
    assert.equal(checks, 0, '预算被拦时检查员不得调模型');
    assert.deepEqual(readVerifierLog({ actor: 'u-deg', filePath: verifierFile }), [], '被拦时少一条检查记录（不报错、不阻塞）');
    assert.ok(kernelAudit({ actor: 'u-deg' }).some((row) => row.kind === 'verify.check' && row.code === 'skipped:budget'));
  } finally {
    setBudgetGate(null);
  }
});

test('⑥-2 影子降级（application/proactiveShadow 既有分支）：真判预算打满 → 不调模型、不写日志、返回 ok:false', async () => {
  const { dir, env } = fixture({ TOMORROW_PROACTIVE_SHADOW: '1', TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS: '1' });
  env.TOMORROW_PROACTIVE_SHADOW_PATH = path.join(dir, 'proactive-shadow.json');
  budget.installAgentTaskBudgetGate({ env });
  try {
    // 用掉影子真判预算（AG-01 起准入不再扣次，必须真的计一次真判）
    assert.equal(budget.consumeJobRun({ kind: 'proactive.shadow', actor: 'u-sdeg', env }).ok, true);
    let called = 0;
    const r = await shadowAfterTick('u-sdeg', { ok: true, skipped: 'none' }, {
      env,
      deps: {
        complete: async () => { called += 1; return { ok: true, content: '{"speak":false,"text":"","about":"","reason":""}', usage: { total_tokens: 50 } }; },
        inputs: { tasks: '- 交报告（到期 x）', recent: '', agentTasks: '' },
        seen: new Map(),
        filePath: env.TOMORROW_PROACTIVE_SHADOW_PATH,
      },
    });
    assert.equal(called, 0, '真判预算被拦时影子不得调模型');
    assert.equal(r.ok, false);
    assert.equal(r.skipped, 'budget');
    assert.deepEqual(readShadowLog({ actor: 'u-sdeg', filePath: env.TOMORROW_PROACTIVE_SHADOW_PATH }), [], '被拦时少一条影子日志（不报错）');
    assert.ok(kernelAudit({ actor: 'u-sdeg' }).some((row) => row.kind === 'proactive.shadow' && row.code === 'skipped:budget'));
  } finally {
    setBudgetGate(null);
  }
});

// ---------------- ⑦ 不误伤：其它 model:true 作业照旧放行；task.run 原有口径不变 ----------------
test('⑦ task.run 原有口径不变（次数上限仍生效）；content.insight 等其它 model:true 作业不被误伤', async () => {
  const { dir, env } = fixture({ TOMORROW_AGENT_TASK_DAILY_RUNS: '1', TOMORROW_VERIFIER_DAILY_RUNS: '1', TOMORROW_RELATION_EXTRACT: '1', TOMORROW_RELATION_DAILY_RUNS: '1' });
  const store = createAgentTaskStore({ filePath: path.join(dir, 'agent-tasks.json') });
  budget.installAgentTaskBudgetGate({ env, store });
  try {
    assert.equal((await runJob('task.run', age('u-task', 'task.run', env), async () => ({ ok: true }))).ok, true);
    const second = await runJob('task.run', age('u-task', 'task.run', env), async () => ({ ok: true }));
    assert.equal(second.skipped, 'budget', '#14 的 task.run 次数上限必须继续生效');
    assert.equal(second.budget.message !== undefined, true, '拒绝原因可带出（任务侧仍按额度用完回报）');
    // 其它 model:true 作业（content.insight）不走 A5 子账，放行
    for (let i = 0; i < 3; i += 1) {
      const r = await runJob('content.insight', age('u-task', 'content.insight', env), async () => ({ ok: true }));
      assert.equal(r.ok, true, 'content.insight 不应被 A5 预算误伤');
      assert.equal(r.skipped, undefined);
    }
    // 任务用量对账仍进顶层老账
    const status = budget.agentTaskBudgetStatus({ actor: 'u-task', env, store });
    assert.equal(status.runs, 1);
  } finally {
    setBudgetGate(null);
  }
});
