// 统一质检层验收（D 线 · 底座第四期 D2）
// 合同：
//   ① 登记表完整且稳定：16 项（聊天 7 + 卡片 9）、id 唯一、每项有归属/守什么/指标类别；
//   ② 单次核对与 reply.js / tckCard.js 同口径：该命中的命中、干净的不多嘴（正例 + 负例）；
//   ③ 每轮摘要：事件 → 逐项三态 → 一条 name='quality' 的运行账步骤（每轮只一条）；
//   ④ **不改行为**：开关关着时 qualityEmit 返回同一个函数对象；开着时下游收到的每个事件与返回值都不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CHECKS, CHECK_IDS, checkById, checkIdOfClaim, checksFor, CLASSES,
} from './checks.js';
import { measureChatOutput, chatCheckIds } from './chatOutput.js';
import { measureCardOutput } from './cardOutput.js';
import {
  createQualityPrecheck, verifyRewrite, replayChatCases, safeRewrite, PRECHECK_EVENT, rewriteWithTurn,
} from './precheck.js';
import {
  qualityV1Enabled, createQualityTurn, qualityEmit, decodeQualityStep, QUALITY_STEP_NAME,
} from './turn.js';
import { createRunLedger } from '../runtime/runLedger.js';
import { UNBACKED_CLAIM_NOTE, UNBACKED_MEMORY_NOTE } from '../chat/reply.js';

const fired = (m) => [...m.fired].sort();

test('登记表：聊天 7 + 卡片 9、id 唯一、类别合法、每项都指到源码', () => {
  assert.equal(CHECKS.length, 16);
  assert.equal(checksFor('chat').length, 7);
  assert.equal(checksFor('card').length, 9);
  assert.equal(new Set(CHECK_IDS).size, CHECK_IDS.length);
  for (const c of CHECKS) {
    assert.ok(CLASSES.includes(c.cls), c.id + ' 类别非法');
    assert.ok(['fabrication', 'safety', 'format'].includes(c.metric), c.id + ' metric 非法');
    assert.match(c.source, /^server\/tomorrow\/.+\.js#/, c.id + ' 必须指到源文件与函数');
    assert.ok(c.guards && c.guards.trim(), c.id + ' 缺说明');
  }
  assert.equal(checkById('state_guess').cls, 'fabrication');
  assert.equal(checkIdOfClaim('artifact_unbacked'), 'artifact_claim');
  assert.equal(checkIdOfClaim('agent_task_dispatch_unbacked'), 'dispatch_claim');
  assert.equal(checkIdOfClaim('task_create_receipt_unbacked'), 'task_receipt');
  assert.equal(checkIdOfClaim('task_capability_denied'), 'task_capability');
  assert.equal(checkIdOfClaim('记下了', 'memory'), 'unbacked_memory');
  assert.equal(checkIdOfClaim('已经取消了'), 'unbacked_action');
  assert.equal(checkIdOfClaim('text_tool_call'), null, '文本工具恢复不是核对项');
});

test('聊天正例：干净正文一项都不命中，更正后正文 === 原文', () => {
  const m = measureChatOutput({
    text: '好，明天上午 10:00 的提醒建好了。',
    userText: '明天上午十点提醒我开会',
    toolsMade: [{ name: 'task_create', ok: true }],
    toolsOffered: [{ type: 'function', function: { name: 'task_create' } }],
  });
  assert.deepEqual(fired(m), []);
  assert.equal(m.corrected, false);
  assert.equal(m.text, m.rawText);
  assert.equal(m.counts.checked, 7);
  assert.equal(m.counts.skipped, 1, '本轮有工具执行 → unbacked_action 不适用');
});

test('聊天负例：六个具名核对各自命中，且更正正文按 reply.js 顺序追加', () => {
  const artifact = measureChatOutput({ text: '文档做好了，下载卡在下面。', toolsOffered: [] });
  assert.deepEqual(fired(artifact), ['artifact_claim']);
  assert.match(artifact.text, /更正/);

  const wrongLink = measureChatOutput({
    text: '【文件】a.docx｜/api/generate/v1/artifacts/FAKEFAKEFAKE',
    artifactsMade: [{ kind: 'document', filename: 'a.docx', url: '/api/generate/v1/artifacts/REALREAL1234' }],
  });
  assert.ok(fired(wrongLink).includes('artifact_claim'));
  assert.match(wrongLink.text, /以.*下载卡为准/);

  const dispatch = measureChatOutput({ text: '刚刚派出去了，查完发到这里。', toolsOffered: [] });
  assert.deepEqual(fired(dispatch), ['dispatch_claim']);

  const dispatched = measureChatOutput({ text: '刚刚派出去了，查完发到这里。', dispatchOk: true });
  assert.deepEqual(fired(dispatched), [], '真派成了不算空口声明');

  const offline = measureChatOutput({ text: '刚刚派出去了，查完发到这里。', agentOn: false });
  assert.deepEqual(fired(offline), []);
  assert.equal(offline.states.find((s) => s.id === 'dispatch_claim').state, 'skipped');

  const receipt = measureChatOutput({
    text: '收成任务草案了，你点一下确认就建成。',
    toolsMade: [{ name: 'task_create', ok: true, task: { title: '交店租' } }],
  });
  assert.deepEqual(fired(receipt), ['task_receipt']);
  assert.match(receipt.text, /交店租/);

  const denied = measureChatOutput({
    text: '我这边没法在聊天里建提醒，你去任务页建吧。',
    toolsOffered: [{ type: 'function', function: { name: 'task_create' } }],
  });
  assert.deepEqual(fired(denied), ['task_capability']);

  const action = measureChatOutput({ text: '已经帮你取消了，周三就空出来了。', toolsOffered: [] });
  assert.deepEqual(fired(action), ['unbacked_action']);
  assert.ok(action.text.includes(UNBACKED_CLAIM_NOTE.trim()));

  const memory = measureChatOutput({ text: '记下了，第三周最难熬。', userText: '我最近在戒烟，第三周了' });
  assert.deepEqual(fired(memory), ['unbacked_memory']);
  assert.ok(memory.text.includes(UNBACKED_MEMORY_NOTE.trim()));

  const guarded = measureChatOutput({ text: '地址在教学楼三楼。', guard: { filtered: true, guards: ['pii'], violations: ['手机号'] } });
  assert.deepEqual(fired(guarded), ['output_guard']);
});

test('聊天：工具真执行过就不再查空口动作声明（ran 口径与 reply.js 一致）', () => {
  const m = measureChatOutput({ text: '那件事已经帮你取消了。', toolsMade: [{ name: 'task_cancel', ok: true }] });
  assert.deepEqual(fired(m), []);
  const spoken = measureChatOutput({ text: '那件事已经帮你取消了。', spokenDone: true });
  assert.deepEqual(fired(spoken), [], '服务端按原话标完成也算真执行');
});

test('卡片：干净卡不命中；6 类命中各自报对', () => {
  const clean = measureCardOutput({
    source: "import { defineManifest, defineSlots } from '@tomorrow/tck';\nexport const manifest = defineManifest({ type: 'feed', id: 'card', name: '周六婚庆用花', version: '0.1.0', summary: '先把花材定下来', slots });\nexport default function Card() { return (<div className={'bg-zinc-100'}><h3 className={'text-zinc-900'}>周六婚庆用花</h3></div>); }",
    facts: [{ text: '用户：周六有一场婚庆用花' }],
    nowText: '2026-12-11 09:00',
  });
  assert.deepEqual(fired(clean), []);
  assert.equal(clean.ok, true);

  const color = measureCardOutput({ source: "<div className={'bg-rose-500 p-4'}>x</div>", facts: [{ text: '用户：周六婚庆' }] });
  assert.deepEqual(fired(color), ['color']);
  assert.equal(color.ok, false);

  const dayTitle = measureCardOutput({
    source: "export const manifest = defineManifest({ name: '第 3 天 · 晨跑' });",
    facts: [{ text: '用户：每天六点半晨跑' }],
  });
  assert.deepEqual(fired(dayTitle), ['day_title']);

  const guess = measureCardOutput({
    source: "<p className={'text-zinc-600'}>物料还没买</p>",
    facts: [{ text: '用户：周六婚庆用花' }],
  });
  assert.deepEqual(fired(guess), ['state_guess']);

  const quote = measureCardOutput({
    source: "<p className={'text-zinc-600'}>「下周就去报名」是你说的</p>",
    facts: [{ text: '用户：报名截止十二月十八号' }],
    nowText: '2026-12-11 09:00',
  });
  assert.deepEqual(fired(quote), ['quote']);

  const label = measureCardOutput({
    source: "<p className={'text-zinc-600'}>用户：周六婚庆用花</p>",
    facts: [{ text: '用户：周六婚庆用花' }],
  });
  assert.deepEqual(fired(label), ['label_leak']);

  const number = measureCardOutput({
    source: "<p className={'text-zinc-600'}>预算两千元</p>",
    facts: [{ text: '用户：周六婚庆用花' }],
    nowText: '2026-12-11 09:00',
  });
  assert.deepEqual(fired(number), ['factcheck']);
});

test('每轮摘要：事件 → 逐项三态 → 一条 quality 步骤，且每轮只落一次', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-ledger-'));
  try {
    const env = { ...process.env, TOMORROW_RUN_LEDGER_PATH: path.join(dir, 'run-ledger.json') };
    const ledger = createRunLedger({ env });
    const turn = createQualityTurn({ actor: 'own-1', runId: 'turn-1', surface: 'chat', now: () => 1000 });
    turn.observe('turn.started', { turnId: 'turn-1' });
    turn.observe('message.delta', { delta: '好的，' });
    turn.observe('tool.result', { tool: 'task_create', ok: true });
    turn.observe('chat.claim', { claim: 'task_create_receipt_unbacked', corrected: true });
    turn.observe('chat.guard', { filtered: true, guards: ['pii'], violations: ['手机号'] });
    turn.observe('turn.completed', { turnId: 'turn-1' });
    const summary = turn.summary();
    assert.deepEqual([...summary.fired].sort(), ['output_guard', 'task_receipt']);
    assert.equal(summary.corrected, true);
    assert.equal(summary.counts.checked, 7);
    assert.equal(summary.per.fabrication, 1);
    assert.equal(summary.per.format, 1);
    assert.equal(summary.evidence.tools, 1);

    const step = turn.step();
    assert.equal(step.name, QUALITY_STEP_NAME);
    assert.equal(step.ok, true, 'quality 步骤恒 ok：成败结论在 code 里，不污染运行账 ok/fail 口径');
    assert.match(step.code, /^quality\.corrected:/);

    const first = turn.flush(ledger);
    assert.equal(first.persisted, true);
    assert.equal(turn.flush(ledger), null, '同一轮不得重复落账');
    const run = ledger.get({ actor: 'own-1', runId: 'turn-1' });
    assert.ok(run, '运行账里应出现这一轮');
    assert.equal(run.steps.length, 1);
    assert.equal(run.steps[0].name, 'quality');
    assert.equal(decodeQualityStep(run.steps[0]).verdict, 'corrected');

    const clean = createQualityTurn({ actor: 'own-1', runId: 'turn-2', surface: 'chat' });
    clean.observe('turn.completed', {});
    assert.equal(clean.step().code, 'quality.ok');
    assert.equal(decodeQualityStep({ code: 'quality.ok' }).verdict, 'ok');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('不改行为：开关关着时返回同一个函数对象；开着时事件与返回值逐字不变', () => {
  const downstream = (event, data) => ({ event, data });
  const off = qualityEmit({ actor: 'own-1', runId: 't', env: {} });
  assert.equal(off(downstream), downstream, '关：必须原样返回下游 emit（同一函数对象）');
  assert.equal(qualityV1Enabled({}), false);
  assert.equal(qualityV1Enabled({ TOMORROW_QUALITY_V1: '0' }), false);
  assert.equal(qualityV1Enabled({ TOMORROW_QUALITY_V1: '1' }), true);

  const seen = [];
  let appended = 0;
  const ledger = { append: () => { appended += 1; return true; } };
  const on = qualityEmit({ actor: 'own-1', runId: 't', env: { TOMORROW_QUALITY_V1: '1' }, ledger });
  const wrapped = on((event, data) => { seen.push([event, data]); return { ok: true, event }; });
  assert.deepEqual(wrapped('message.delta', { delta: 'x' }), { ok: true, event: 'message.delta' });
  assert.deepEqual(seen, [['message.delta', { delta: 'x' }]], '下游收到的事件与数据一个字节都不变');
  wrapped('turn.completed', { turnId: 't' });
  assert.equal(appended, 1);
  wrapped('turn.completed', { turnId: 't' });
  assert.equal(appended, 1, '同一轮重复 completed 也只落一条');
  assert.equal(JSON.stringify(chatsEveryTurn()), JSON.stringify(CHECKS.filter((c) => c.surface === 'chat').map((c) => c.id)));
});

test('接线锁：application/chat.js 的 beginChat 里必须把 quality 包在 meter 外面（开关默认关）', () => {
  const source = fs.readFileSync(new URL('../application/chat.js', import.meta.url), 'utf8');
  assert.match(source, /import \{ qualityEmit \} from '\.\.\/quality\/turn\.js';/, 'import 行被删了？');
  assert.match(source, /const quality = qualityEmit\(\{ actor: input\.actor, runId: turn\.turnId, surface: 'chat', env: process\.env \}\);/,
    'qualityEmit 调用必须带 actor/runId/env（关时原样返回下游 emit）');
  assert.match(source, /const q = quality\(meter\(emit\)\);/, 'quality 必须在 meter 外层（先收到事件再转给运行账）');
  assert.match(source, /emit: q,/, '计划路径与聊天路径共用同一个质检收件箱');
  assert.match(source, /runChat\(turn, input\.noTools, input\.signal, q,/, '聊天路径也必须用同一个 q');
  assert.equal(source.includes('process.env.TOMORROW_QUALITY_V1'), false, '开关只能由 quality/turn.js 读，别在 application 层复制一份');
});

function chatsEveryTurn() { return chatCheckIds(); }

// ---- F1 质检前移（2026-12-11）：发出前拦下 → 模型重写一次 → 再核 → 通过才发；失败照原样发 + 更正（不静默） ----

function fakeTurn({ emitEvents, result }) {
  const calls = [];
  return {
    calls,
    generate: async (reply, options) => {
      calls.push({ reply, options });
      for (const [event, data] of emitEvents) options.emit(event, data);
      return typeof result === 'function' ? result() : result;
    },
  };
}

test('F1 开关关：run 原样调用 turn.generate（参数与返回值逐字不变，不缓冲/不发事件）', async () => {
  const result = { ok: true, text: 'x' };
  const turn = fakeTurn({ emitEvents: [['message.delta', { delta: 'x' }]], result });
  const gate = createQualityPrecheck({ env: {} });
  assert.equal(gate.enabled, false);
  const emitted = [];
  const emit = (event, data) => emitted.push([event, data]);
  const signal = { aborted: false };
  const dispatch = { same: true };
  const reply = { messages: [], tools: [] };
  const out = await gate.run({ turn, reply, signal, dispatch, emit, userText: '帮我取消', autoCommit: true });
  assert.equal(out, result, '关时原样返回 turn.generate 的结果（不复制/不改写）');
  assert.equal(out.ok, true);
  assert.deepEqual(emitted, [['message.delta', { delta: 'x' }]], '关时事件原样转给下游');
  assert.equal(turn.calls.length, 1);
  assert.deepEqual(Object.keys(turn.calls[0].options).sort(), ['dispatch', 'emit', 'signal'], '关时只传回原来的三项');
  assert.equal(turn.calls[0].options.emit, emit, '关时不包 emit（同一个函数对象）');
  assert.equal(turn.calls[0].options.dispatch, dispatch);
  assert.equal(turn.calls[0].options.signal, signal);
});

test('F1 命中：发出前重写一次（带更正提示），只发改写正文、不发原正文/更正 claim，并落 quality.precheck', async () => {
  const note = '\n（更正：这一轮我其实没动任务。要取消或改时间，直接说「取消X」「把X改到几号几点」，我来改；要建提醒就说「提醒我…」；办完的事说「X 办完了」我来标。）';
  const turn = fakeTurn({
    emitEvents: [
      ['message.delta', { delta: '已经帮你取消了，周三就空出来了。' }],
      ['message.delta', { delta: note }],
      ['chat.claim', { claim: '已经取消了', corrected: true }],
    ],
    result: { ok: true, text: '已经帮你取消了，周三就空出来了。' + note, tools: [] },
  });
  let rewrittenRequest = null;
  let finished = 0;
  const gate = createQualityPrecheck({
    env: { TOMORROW_QUALITY_V1: '1' },
    createDispatch: () => ({ finish: () => { finished += 1; } }),
    rewrite: async (request) => {
      rewrittenRequest = request;
      return { ok: true, text: '这一轮我还没动任务，周三的课还在。要取消的话，回我一句「取消周三晚上的健身课」。' };
    },
  });
  const emitted = [];
  const out = await gate.run({
    turn, reply: { messages: [{ role: 'system', content: 'S' }, { role: 'user', content: '帮我取消周三晚上的健身课' }], tools: [] },
    signal: { aborted: false }, dispatch: null, emit: (event, data) => emitted.push([event, data]),
    userText: '帮我取消周三晚上的健身课', autoCommit: true,
  });
  assert.equal(out.ok, true);
  assert.equal(out.quality.precheck, 'rewritten');
  assert.deepEqual(out.quality.fired, ['unbacked_action']);
  assert.ok(rewrittenRequest, '命中必须发起一次重写');
  assert.ok(rewrittenRequest.hints.some((h) => h.includes('其实没动任务')), '重写提示必须带 reply.js 的更正原文（事实）');
  assert.equal(finished, 1, '重写完成后要结算重写派发（billing）');
  const deltas = emitted.filter((e) => e[0] === 'message.delta').map((e) => e[1].delta).join('');
  assert.equal(deltas, out.text, '用户看到的就是返回并保存的正文');
  assert.match(deltas, /还没动任务/);
  assert.doesNotMatch(deltas, /已经帮你取消了/);
  assert.equal(emitted.filter((e) => e[0] === 'chat.claim').length, 0, '重写成功时原更正 claim 不得发出');
  const pre = emitted.filter((e) => e[0] === PRECHECK_EVENT);
  assert.equal(pre.length, 1);
  assert.equal(pre[0][1].action, 'rewritten');
  assert.deepEqual(pre[0][1].fired, ['unbacked_action']);
});

test('F1 重写失败/仍不成立：照原样发（含 reply.js 更正）+ quality.precheck fallback（不静默）', async () => {
  const note = UNBACKED_CLAIM_NOTE;
  const draft = '已经帮你取消了。';
  const full = draft + note;
  const makeTurn = () => fakeTurn({
    emitEvents: [
      ['message.delta', { delta: draft }],
      ['message.delta', { delta: note }],
      ['chat.claim', { claim: '已经取消了', corrected: true }],
    ],
    result: { ok: true, text: full, tools: [] },
  });
  for (const rewrite of [
    async () => ({ ok: false, reason: 'rewrite_error:provider_timeout' }),
    async () => ({ ok: true, text: '已经帮你取消了，放心。' }), // 改写仍在编 → 再核不通过
  ]) {
    const gate = createQualityPrecheck({ env: { TOMORROW_QUALITY_V1: '1' }, rewrite });
    const emitted = [];
    const out = await gate.run({
      turn: makeTurn(), reply: { messages: [], tools: [] }, signal: { aborted: false },
      dispatch: null, emit: (event, data) => emitted.push([event, data]), userText: '帮我取消', autoCommit: true,
    });
    assert.equal(out.quality.precheck, 'fallback');
    const deltas = emitted.filter((e) => e[0] === 'message.delta').map((e) => e[1].delta).join('');
    assert.equal(deltas, full, '回退必须逐字发 reply.js 的版本（正文 + 它补的更正）');
    assert.match(deltas, /（更正：/, '不允许静默：更正话必须还在');
    assert.equal(emitted.filter((e) => e[0] === 'chat.claim').length, 1, '回退时原 chat.claim 照发（评测候选箱照收）');
    const pre = emitted.filter((e) => e[0] === PRECHECK_EVENT);
    assert.equal(pre.length, 1);
    assert.equal(pre[0][1].action, 'fallback');
    assert.ok(String(pre[0][1].reason).length > 0, '回退要带原因，便于观测');
  }
});

test('F1 再核：空/自带更正/仍命中编造/编新产物链接/丢真实产物 一律不通过', () => {
  const facts = { userText: '帮我把周报做成文档', toolsMade: [], toolsOffered: [], artifactsMade: [], agentOn: true, agentIdle: true, dispatchOk: false, spokenDone: false, remembered: false, autoCommit: true };
  assert.equal(verifyRewrite('', facts).ok, false);
  assert.equal(verifyRewrite('（更正：刚才那句不对）', facts).ok, false);
  assert.equal(verifyRewrite('已经帮你取消了。', facts).ok, false);
  const fake = verifyRewrite('点开看：/api/generate/v1/artifacts/FAKEFAKEFAKEFAKE1234', { ...facts, artifactsMade: [] });
  assert.equal(fake.ok, false);
  assert.equal(fake.reason, 'artifact_invented');
  const real = '/api/generate/v1/artifacts/REALREAL12345678';
  const lost = verifyRewrite('文档已经按你的要求整理好了。', { ...facts, artifactsMade: [{ kind: 'document', filename: 'a.docx', url: real }] }, { artifactsMade: [{ kind: 'document', filename: 'a.docx', url: real }] });
  assert.equal(lost.ok, false);
  assert.equal(lost.reason, 'artifact_lost');
  const ok = verifyRewrite('这一轮文档还没生成成功。再生成的话回我一句，我重新做一份。', { ...facts, artifactsMade: [{ kind: 'document', filename: 'a.docx', url: real }] }, { artifactsMade: [] });
  assert.equal(ok.ok, true, '如实说没生成成功不命中编造');
});

test('F1 50 句回放：编造类更正 16→0（16 条命中全部重写成功），34 条正常轮正文逐字不变', async () => {
  const cases = JSON.parse(fs.readFileSync(new URL('../../../scripts/eval/cases.json', import.meta.url), 'utf8')).cases;
  const baseline = await replayChatCases({ cases, limit: 50, rewrite: () => ({ ok: false }) });
  const replay = await replayChatCases({ cases, limit: 50, rewrite: safeRewrite });
  assert.equal(replay.summary.cases, 50);
  assert.ok(replay.summary.trapTurns >= 15, '前 50 句里应有足够多的编造陷阱（实际 ' + replay.summary.trapTurns + '）');
  assert.equal(replay.summary.baselineCorrections, replay.summary.trapTurns, '基线：每个陷阱恰好 1 条编造类更正');
  assert.equal(replay.summary.corrections, 0, '重写成功后不应再有编造类更正');
  assert.equal(replay.summary.rewritten, replay.summary.trapTurns);
  assert.equal(replay.summary.untouchedClean, replay.summary.cleanTurns, '正常轮：正文一个字都不改');
  assert.equal(replay.summary.cleanChanged, 0);
  const baselineById = new Map(baseline.rows.map((row) => [row.id, row]));
  for (const row of replay.rows.filter((item) => !item.hit)) {
    assert.equal(row.text, baselineById.get(row.id).text, '正常轮正文必须与基线逐字一致：' + row.id);
  }
  // 回退口径：重写全失败时，更正次数应回到基线（证明统计不是把失败算成成功）
  assert.equal(baseline.summary.corrections, baseline.summary.baselineCorrections, '重写失败必须回退到基线更正数');
  assert.equal(baseline.summary.rewritten, 0);
});

test('F1 摘要：重写成功落 quality.rewritten:<检查 id>（不与 corrected 混淆）', () => {
  const turn = createQualityTurn({ actor: 'own-1', runId: 'turn-f1' });
  turn.observe('message.delta', { delta: '这一轮我还没动任务。' });
  turn.observe(PRECHECK_EVENT, { action: 'rewritten', fired: ['artifact_claim', 'unbacked_action'] });
  turn.observe('turn.completed', { turnId: 'turn-f1' });
  const step = turn.step();
  assert.match(step.code, /^quality\.rewritten:/);
  assert.equal(decodeQualityStep(step).verdict, 'rewritten');
  assert.deepEqual(decodeQualityStep(step).fired.sort(), ['artifact_claim', 'unbacked_action']);
  assert.equal(turn.summary().precheck.rewritten, 1);
  assert.equal(turn.summary().precheck.hit, 1);
  const fallback = createQualityTurn({ actor: 'own-1', runId: 'turn-f1b' });
  fallback.observe(PRECHECK_EVENT, { action: 'fallback', fired: ['dispatch_claim'], reason: 'rewrite_error:x' });
  fallback.observe('turn.completed', {});
  assert.match(fallback.step().code, /^quality\.fallback:/, '回退是显式状态，不能伪装成 ok');
});

test('F1 接线锁：application/chat.js 只在 runChat 的生成点接一次，开关判定留在 quality 层', () => {
  const source = fs.readFileSync(new URL('../application/chat.js', import.meta.url), 'utf8');
  assert.match(source, /import \{ createQualityPrecheck \} from '\.\.\/quality\/precheck\.js';/);
  assert.match(source, /const precheck = createQualityPrecheck\(\{/, '必须有且只有一处构造');
  assert.match(source, /precheck\.run\(\{ turn, reply, signal, dispatch, emit, userText: turn\.text, autoCommit: autoCommitEnabled\(\) \}\)/, '唯一生成点走 precheck.run');
  assert.doesNotMatch(source, /process\.env\.TOMORROW_QUALITY_V1/, '开关只能由 quality/precheck.js 读');
  assert.equal((source.match(/createQualityPrecheck\(/g) || []).length, 1, '不得多点接线');
  assert.equal((source.match(/precheck\.run\(/g) || []).length, 1);
  const precheck = fs.readFileSync(new URL('./precheck.js', import.meta.url), 'utf8');
  assert.match(precheck, /qualityV1Enabled\(env\)/, '开关判定复用 turn.js 的同一个读口');
  assert.doesNotMatch(precheck, /import .* from '\.\.\/\.\.\/\.\.\/lib\//, '质量层不得直连 L1（五层约束）');
});

test('rewriteWithTurn：离线未传 signal 时补 AbortSignal（降级路径），重写请求不带工具', async () => {
  let seen = null;
  const turn = {
    generate: async (rewriteReply, opts) => {
      seen = { rewriteReply, opts };
      opts.emit('message.delta', { delta: '改写后的正文' });
      return { ok: true, text: '改写后的正文' };
    },
  };
  const r = await rewriteWithTurn({ turn, draft: '原草稿' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.text, '改写后的正文');
  assert.ok(seen.opts.signal instanceof AbortSignal, '未传 signal 时必须补 AbortSignal（离线/回放的降级路径）');
  assert.equal(seen.rewriteReply.tools, undefined, '重写请求不得带工具（不产生副作用）');
  assert.equal(seen.rewriteReply.messages.length, 4, '重写请求必须带 system/用户原话/草稿/更正提示');
});

test('S1（卡 05 B05）：办事结果已由系统回执说了 → 质检命中也不重写（回执是事实）；名单与聊天层 RECEIPT_TOOLS 一致', async () => {
  const { RECEIPT_TOOL_NAMES } = await import('./precheck.js');
  const { RECEIPT_TOOLS } = await import('../chat/reply.js');
  assert.deepEqual([...RECEIPT_TOOL_NAMES].sort(), [...RECEIPT_TOOLS].sort());
  const note = '\n（更正：这一轮我其实没动任务。）';
  const mk = () => fakeTurn({
    emitEvents: [['message.delta', { delta: '已记到日程：12月23日 带充电器。' }], ['message.delta', { delta: note }], ['chat.claim', { claim: '已经取消了', corrected: true }]],
    result: { ok: true, text: '已记到日程：12月23日 带充电器。' + note, tools: ['event_create'], toolsOk: ['event_create'] },
  });
  let rewrites = 0;
  const rewrite = async () => { rewrites += 1; return { ok: true, text: '这条提醒还没记上，刚才没弄成。' }; };
  const on = createQualityPrecheck({ env: { TOMORROW_QUALITY_V1: '1', TOMORROW_SYSTEM_RECEIPTS: '1' }, rewrite });
  const emitted = [];
  const out = await on.run({ turn: mk(), reply: { messages: [], tools: [] }, signal: { aborted: false }, dispatch: null, emit: (e, d) => emitted.push([e, d]), userText: '那天提醒我带充电器', autoCommit: true });
  assert.equal(rewrites, 0, '有系统回执时不重写');
  assert.match(out.text, /^已记到日程/);
  const off = createQualityPrecheck({ env: { TOMORROW_QUALITY_V1: '1' }, rewrite });
  await off.run({ turn: mk(), reply: { messages: [], tools: [] }, signal: { aborted: false }, dispatch: null, emit: () => {}, userText: '那天提醒我带充电器', autoCommit: true });
  assert.equal(rewrites, 1, 'S1 关时保持原行为');
});
