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
