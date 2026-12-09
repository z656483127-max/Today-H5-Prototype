// server/tomorrow/agent-shadow-budget.test.mjs —— Agent 四件套 P1 断点修复验收（2026-12-09 审计 AG-01/AG-02/AG-03）
//
// 背景（recheck-agent四件套.md）：
//   AG-01 影子预算按「内核准入」计次：推送守护每 5 分钟 tick 一次、每次都过一次闸；作业内部的 no_signal/unchanged/busy
//         快速跳过也已经扣过 1 次 → 默认 48 次约 4 小时打满，当天剩余约 20 小时影子零采样（真机 48 准入只出了 6 条判定）。
//         修复口径：按「真判」计次——只有确实要调模型做一次影子判定才扣 runs；准入尝试另记 admissions，互不混淆。
//   AG-02 打满后静默：runJob 直接返回 skipped:budget，tick 路由 fire-and-forget 不读返回值、不落任何日志行；
//         「预算跳过」只在内存 kernelAudit（重启即丢）；导出只有 runs/tokens、无 exceeded，读侧分不清 48 准入 vs 48 真判；
//         超额那一次的对账也因 result.ok===false 不落盘。修复口径：console.warn + blocked/exceededAt 落盘（拒绝也持久化对账）
//         + 导出/只读快照带 admissions/blocked/exceededAt/上限/exceeded。
//   AG-03 影子作业登记 writes:['none']，但读输入的 agentTaskContextText → service.list → sweep 会写 agent-tasks.json
//         并给用户发一条「任务中断」消息。修复口径：读路径走只读列表（不 sweep），交互列表仍保留既有中断补投。
//
// 运行（仓库根）：node --test server/tomorrow/agent-shadow-budget.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-shadow-budget-'));
Object.assign(process.env, {
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
  SCHEDULER_ENABLED: '0',
  TOMORROW_AUTHN_ENABLED: '0',
});
if (process.cwd() !== ROOT) process.chdir(ROOT);
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const budget = await import('./budget/agentTaskBudget.js');
const { shadowAfterTick, shadowInputs } = await import('./application/proactiveShadow.js');
const { readShadowLog } = await import('./readModels/proactiveShadow.js');
const { createAgentTaskStore } = await import('./agentTasks/store.js');
const { createAgentTaskService, agentTaskContextText, agentTaskBudgetSnapshot } = await import('./application/agentTasks.js');
const { createMessageStore } = await import('./messageStore.js');
const { runJob, setBudgetGate, kernelAudit } = await import('./kernel/scheduler.js');

let seq = 0;
function fixture(overrides = {}) {
  const dir = path.join(TMP, 'case-' + (++seq));
  const storeDir = path.join(dir, 'store');
  fs.mkdirSync(storeDir, { recursive: true });
  const env = {
    STORE_DATA_DIR: storeDir,
    TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
    TOMORROW_PROACTIVE_SHADOW: '1',
    TOMORROW_PROACTIVE_SHADOW_PATH: path.join(dir, 'proactive-shadow.json'),
    ...overrides,
  };
  return { dir, env };
}

const budgetFileOf = (env) => path.join(env.STORE_DATA_DIR, 'agent-task-budget.json');
const shadowJob = (actor, env, extra = {}) => ({ actor, kind: 'proactive.shadow', trigger: 'test', env, timeoutMs: 5000, ...extra });
const judgment = (tokens = 60) => async () => ({
  ok: true,
  content: '{"speak":false,"text":"","about":"","reason":"没新事"}',
  usage: { total_tokens: tokens },
});
// shadowInputs 的入参是「原始任务/消息数组」（不是格式化后的文本）：这里给三组确定性输入。
const NOW0 = Date.now();
const SIGNAL = { tasks: [{ name: '交报告', status: 'queued', dueAt: NOW0 + 3600e3 }], messages: [], agentText: '' };
const SIGNAL2 = { tasks: [{ name: '交报告', status: 'queued', dueAt: NOW0 + 3600e3 }, { name: '交房租', status: 'pending', dueAt: NOW0 + 7200e3 }], messages: [], agentText: '' };
const NO_SIGNAL = { tasks: [], messages: [], agentText: '' };

// ---------------- ① AG-01：真判计次（no_signal/unchanged/busy 不扣次） ----------------
test('① AG-01 影子预算按真判计次：no_signal/unchanged/busy 不扣次，只有实际调模型才计', async () => {
  const { env } = fixture({ TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS: '48' });
  budget.installAgentTaskBudgetGate({ env });
  const seen = new Map();
  let calls = 0;
  const complete = async () => { calls += 1; return judgment()(); };
  const run = (deps = {}) => shadowAfterTick('u-jit', { ok: true, skipped: 'none' }, {
    env,
    deps: { complete, filePath: env.TOMORROW_PROACTIVE_SHADOW_PATH, seen, ...deps },
  });
  try {
    // tick1：有信号 → 真判，计 1 次
    assert.equal((await run({ inputs: SIGNAL })).ok, true);
    assert.equal(calls, 1);
    // tick2：同一输入 1 小时内 → unchanged，不调模型、不扣次
    assert.deepEqual(await run({ inputs: SIGNAL }), { ok: true, skipped: 'unchanged' });
    // tick3：没信号 → no_signal，不调模型、不扣次
    assert.deepEqual(await run({ inputs: NO_SIGNAL }), { ok: true, skipped: 'no_signal' });
    // tick4：输入变了 → 再真判，计第 2 次
    assert.equal((await run({ inputs: SIGNAL2 })).ok, true);
    assert.equal(calls, 2);
    // busy：上一轮影子判定还占着 key=tick（内核单飞 busy:skip）→ 这一轮跳过，不扣次
    let release;
    const blocker = new Promise((resolve) => { release = resolve; });
    const inflight = runJob('proactive.shadow', shadowJob('u-jit', env, { key: 'tick', busy: 'skip' }), async () => {
      await blocker;
      return { ok: true };
    });
    const busyResult = await run({ inputs: { ...SIGNAL2, recent: '他：在吗' } });
    assert.equal(busyResult.skipped, 'busy', '上一轮没跑完：这一轮被内核跳过');
    release();
    await inflight;
    assert.equal(calls, 2, 'busy 跳过不得调模型');
    const status = budget.agentTaskBudgetStatus({ actor: 'u-jit', env });
    assert.equal(status.jobs['proactive.shadow'].runs, 2, '预算只按真判计 2 次（不是按每 5 分钟一次准入计几十次）');
    assert.equal(status.jobs['proactive.shadow'].tokens, 120, 'tokens 按影子日志两条真实值对账（2 × 60）');
    assert.ok(status.jobs['proactive.shadow'].admissions >= 5, '准入尝试仍单独计数（读侧能分清准入 vs 真判）');
  } finally {
    setBudgetGate(null);
  }
});

// ---------------- ② AG-01/AG-02：打满不再静默（日志 + 落盘 + 导出可见 exceeded） ----------------
test('② AG-02 打满不再静默：超额拒绝 console.warn + blocked/exceededAt 落盘 + 导出/只读快照可见 exceeded', async () => {
  const { env } = fixture({ TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS: '1' });
  budget.installAgentTaskBudgetGate({ env });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.map((x) => String(x)).join(' ')); };
  const seen = new Map();
  const run = (inputs) => shadowAfterTick('u-full', { ok: true }, {
    env,
    deps: { complete: judgment(70), filePath: env.TOMORROW_PROACTIVE_SHADOW_PATH, seen, inputs },
  });
  try {
    assert.equal((await run(SIGNAL)).ok, true);
    // 打满（runs=1/1）：下一次不同输入的真判在准入预检就被拦，不调模型、不写影子日志
    const blocked = await run(SIGNAL2);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.skipped, 'budget');
    assert.equal(blocked.code, 'budget_exhausted');
    assert.ok(warnings.some((w) => w.includes('超额拒绝') && w.includes('proactive.shadow')), '打满必须 console.warn（不再静默）');

    // 落盘：拒绝也要持久化对账/计数（withBudget 的 ok:false 分支不再丢结果）
    const saved = JSON.parse(fs.readFileSync(budgetFileOf(env), 'utf8'));
    const bucket = saved.actors['u-full'].jobs['proactive.shadow'];
    assert.equal(bucket.runs, 1, '真判次数');
    assert.ok(bucket.blocked >= 1, '被拦次数必须落盘（重启不丢）');
    assert.ok(Number.isFinite(Date.parse(bucket.exceededAt)), '首次超限时间必须落盘');
    assert.ok(bucket.admissions >= 2, '准入尝试必须落盘');
    assert.equal(bucket.tokens, 70, '影子日志真实 tokens 对账结果不能被拒绝吞掉');

    // 读侧/导出：admissions 与 runs 分开，exceeded 可见 —— 能分清「48 准入」与「N 真判」
    const readonly = budget.readAgentTaskBudget({ actor: 'u-full', env });
    assert.equal(readonly.ok, true);
    const job = readonly.jobs['proactive.shadow'];
    assert.equal(job.runs, 1, '真判次数');
    assert.ok(job.admissions >= 2, '准入次数');
    assert.equal(job.maxRuns, 1);
    assert.equal(job.exceeded, true);
    assert.ok(job.blocked >= 1);
    assert.ok(Number.isFinite(Date.parse(job.exceededAt)));
    assert.equal(job.charge, 'actual', '读侧可见计次口径');

    // 导出实际读口（export/route → agentTaskBudgetSnapshot → readAgentTaskBudget）
    const snapshot = agentTaskBudgetSnapshot({ actor: 'u-full', env });
    assert.equal(snapshot.jobs['proactive.shadow'].exceeded, true);
    assert.equal(snapshot.jobs['proactive.shadow'].runs, 1);
    assert.ok(snapshot.jobs['proactive.shadow'].admissions >= 2);
  } finally {
    console.warn = originalWarn;
    setBudgetGate(null);
  }
});

// ---------------- ③ AG-03：读路径不写（不在读输入时 sweep / 发中断消息） ----------------
test('③ AG-03 读路径不写：影子读输入（agentTaskContextText/shadowInputs）不写 agent-tasks.json、不发中断消息；交互列表仍保留既有 sweep', async () => {
  const { dir, env } = fixture({ TOMORROW_AGENT_TASKS: '1' });
  const tasksFile = path.join(dir, 'agent-tasks.json');
  const messagesFile = path.join(dir, 'messages.json');
  const store = createAgentTaskStore({ filePath: tasksFile });
  const created = store.create({ actor: 'u-read', name: '久未动的任务', brief: '慢慢做的事' });
  assert.equal(created.ok, true);
  assert.equal(store.transition({ actor: 'u-read', taskId: created.task.taskId, to: 'running' }).ok, true);
  // 把 updatedAt 改成 40 分钟前：模拟进程重启后遗留的「在跑」任务（sweep 会把它标中断并回报）
  const raw = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
  raw.tasks[0].updatedAt = new Date(Date.now() - 40 * 60e3).toISOString();
  raw.tasks[0].createdAt = raw.tasks[0].updatedAt;
  fs.writeFileSync(tasksFile, JSON.stringify(raw, null, 2));
  const before = fs.readFileSync(tasksFile);
  assert.equal(fs.existsSync(messagesFile), false);

  const messages = createMessageStore({ filePath: messagesFile });
  const service = createAgentTaskService({ store, messages, env: { ...env, TOMORROW_AGENT_TASKS: '1' } });

  // 只读列表：不跑 sweep —— 不改文件、不发消息
  const listed = service.listReadOnly({ actor: 'u-read', limit: 10 });
  assert.equal(listed.ok, true);
  assert.equal(listed.items[0].status, 'running', '只读列表不得把陈旧在跑任务改成中断');
  assert.deepEqual(fs.readFileSync(tasksFile), before, '只读列表不得写 agent-tasks.json');
  assert.equal(fs.existsSync(messagesFile), false, '只读列表不得发中断消息');

  // 主控上下文（影子的读输入来源）走只读列表
  const text = agentTaskContextText('u-read', { service });
  assert.match(text, /久未动的任务/);
  assert.match(text, /进行中/);
  assert.deepEqual(fs.readFileSync(tasksFile), before, 'agentTaskContextText 不得写 agent-tasks.json');
  assert.equal(fs.existsSync(messagesFile), false, 'agentTaskContextText 不得发中断消息');

  // 影子读输入调用链：shadowInputs 在缺省输入时经 agentTaskContextText 读后台任务 → 仍不得写
  const oldTasksFlag = process.env.TOMORROW_AGENT_TASKS;
  const oldTasksPath = process.env.TOMORROW_AGENT_TASKS_PATH;
  process.env.TOMORROW_AGENT_TASKS = '1';
  process.env.TOMORROW_AGENT_TASKS_PATH = tasksFile;
  try {
    const inputs = shadowInputs('u-read', { tasks: [], messages: [] });
    assert.match(inputs.agentTasks, /久未动的任务/);
    assert.deepEqual(fs.readFileSync(tasksFile), before, 'shadowInputs 读输入不得写 agent-tasks.json');
    assert.equal(fs.existsSync(messagesFile), false, 'shadowInputs 读输入不得发中断消息');
  } finally {
    if (oldTasksFlag === undefined) delete process.env.TOMORROW_AGENT_TASKS; else process.env.TOMORROW_AGENT_TASKS = oldTasksFlag;
    if (oldTasksPath === undefined) delete process.env.TOMORROW_AGENT_TASKS_PATH; else process.env.TOMORROW_AGENT_TASKS_PATH = oldTasksPath;
  }

  // 对照：交互列表（页面 GET/主控工具/派活前）保留既有断点兜底 —— 说明不是把 sweep 删了，只是读输入不再触发
  const after = service.list({ actor: 'u-read', limit: 10 });
  assert.equal(after.items[0].status, 'failed');
  assert.equal(after.items[0].error.code, 'interrupted');
  assert.equal(fs.existsSync(messagesFile), true, '交互列表保留既有中断补投');
  assert.match(messages.list({ actor: 'u-read' }).items[0].text, /中断/);
});

// ---------------- ④ AG-01：内核准入只预检（不扣 runs，只记 admissions） ----------------
test('④ AG-01 内核准入只预检：经 runJob 进影子作业的 quick-skip 不扣 runs；打满后准入预检被拦并留 skipped:budget', async () => {
  const { env } = fixture({ TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS: '2' });
  budget.installAgentTaskBudgetGate({ env });
  try {
    for (let i = 0; i < 3; i += 1) {
      const r = await runJob('proactive.shadow', shadowJob('u-adm', env, { key: 'tick-' + i, busy: 'skip' }), async () => ({ ok: true, skipped: 'unchanged' }));
      assert.equal(r.ok, true, '准入在次数上限内必须放行（扣不扣次由作业体内是否真判决定）');
    }
    let status = budget.agentTaskBudgetStatus({ actor: 'u-adm', env });
    assert.equal(status.jobs['proactive.shadow'].runs, 0, '准入不扣真判次数');
    assert.equal(status.jobs['proactive.shadow'].admissions, 3, '3 次准入尝试单独计数');
    // 两次真判打满
    for (let i = 0; i < 2; i += 1) {
      assert.equal(budget.consumeJobRun({ kind: 'proactive.shadow', actor: 'u-adm', env }).ok, true);
    }
    const pre = await runJob('proactive.shadow', shadowJob('u-adm', env, { key: 'tick-y', busy: 'skip' }), async () => ({ ok: true }));
    assert.equal(pre.skipped, 'budget', '打满后准入预检直接拦（不调模型）');
    assert.equal(pre.budget.kind, 'proactive.shadow');
    assert.ok(kernelAudit({ actor: 'u-adm' }).some((row) => row.kind === 'proactive.shadow' && row.code === 'skipped:budget'), 'kernelAudit 留痕 skipped:budget');
    status = budget.agentTaskBudgetStatus({ actor: 'u-adm', env });
    assert.equal(status.jobs['proactive.shadow'].runs, 2);
    assert.equal(status.jobs['proactive.shadow'].exceeded, true);
  } finally {
    setBudgetGate(null);
  }
});

// ---------------- ⑤ AG-01/AG-02：闸未装（fail-open）时作业体内拒绝也可见 ----------------
test('⑤ 闸未装（fail-open 配置）时作业体内预算拒绝：不调模型、返回 skipped:budget、kernelAudit 记 skipped:budget', async () => {
  const { env } = fixture({ TOMORROW_PROACTIVE_SHADOW_DAILY_RUNS: '1' });
  setBudgetGate(null);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.map((x) => String(x)).join(' ')); };
  try {
    assert.equal(budget.consumeJobRun({ kind: 'proactive.shadow', actor: 'u-nogate', env }).ok, true);
    let called = 0;
    const r = await shadowAfterTick('u-nogate', { ok: true }, {
      env,
      deps: {
        complete: async () => { called += 1; return judgment()(); },
        inputs: SIGNAL,
        seen: new Map(),
        filePath: env.TOMORROW_PROACTIVE_SHADOW_PATH,
      },
    });
    assert.equal(called, 0, '预算打满时不得调模型');
    assert.equal(r.ok, false);
    assert.equal(r.skipped, 'budget');
    assert.equal(r.code, 'budget_exhausted');
    assert.ok(warnings.some((w) => w.includes('超额拒绝') && w.includes('proactive.shadow')), '作业体内拒绝也要有日志');
    assert.ok(kernelAudit({ actor: 'u-nogate' }).some((row) => row.kind === 'proactive.shadow' && row.code === 'skipped:budget'), '作业体内拒绝在 kernelAudit 记 skipped:budget');
    assert.deepEqual(readShadowLog({ actor: 'u-nogate', filePath: env.TOMORROW_PROACTIVE_SHADOW_PATH }), [], '被拦时少一条影子日志');
  } finally {
    console.warn = originalWarn;
    setBudgetGate(null);
  }
});

// ---------------- ⑥ 不误伤：准入计次的作业仍然准入即计次 ----------------
test('⑥ 不误伤：检查员等准入计次作业仍是准入即计次（runs 与 admissions 同步增长）', async () => {
  const { env } = fixture({ TOMORROW_VERIFIER_DAILY_RUNS: '3' });
  budget.installAgentTaskBudgetGate({ env });
  try {
    let ran = 0;
    for (let i = 0; i < 3; i += 1) {
      const r = await runJob('verify.check', { actor: 'u-v', kind: 'verify.check', trigger: 'test', env, timeoutMs: 5000 }, async () => { ran += 1; return { ok: true }; });
      assert.equal(r.ok, true);
    }
    const blocked = await runJob('verify.check', { actor: 'u-v', kind: 'verify.check', trigger: 'test', env, timeoutMs: 5000 }, async () => { ran += 1; return { ok: true }; });
    assert.equal(blocked.skipped, 'budget');
    assert.equal(ran, 3, '超额时作业函数不得被调用');
    const status = budget.agentTaskBudgetStatus({ actor: 'u-v', env });
    assert.equal(status.jobs['verify.check'].runs, 3);
    assert.equal(status.jobs['verify.check'].admissions, 4, '准入计次作业：准入尝试（3 放行 + 1 被拦）都计入');
    assert.equal(status.jobs['verify.check'].blocked, 1);
    assert.equal(status.jobs['verify.check'].tokens, 3 * budget.VERIFY_EST_TOKENS);
  } finally {
    setBudgetGate(null);
  }
});
