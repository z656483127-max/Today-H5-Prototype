// 2026-12-19 收敛 T5：回复说「到点会提醒你」→ 发出前与系统状态对账（意图对齐 D02：提醒已删，回「好，到点我提醒你」）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 模型环境须在首次 import reply.js 之前就绪（lib/llm.js 加载时读 KEY/BASE）
const ENV_KEYS = ['REAL_MODEL_ENABLED', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL'];
const SAVED_ENV = {};
for (const k of ENV_KEYS) SAVED_ENV[k] = process.env[k];
Object.assign(process.env, { REAL_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: 'sk-t5-stub', DEEPSEEK_BASE_URL: 'https://provider.invalid' });
test.after(() => { for (const k of ENV_KEYS) { if (SAVED_ENV[k] === undefined) delete process.env[k]; else process.env[k] = SAVED_ENV[k]; } });

const { futureReminderClaim, NO_PENDING_REMINDER_NOTE, prepareReply, generateReply } = await import('./chat/reply.js');

test('只认肯定的将来时「会提醒你」；提议、否定、条件句不算', () => {
  for (const t of ['嗯，到点我会提醒你。', '好，到点我提醒你。', '提醒还在，20:53 会响。', '明天 8 点那条跑步提醒到点会响。']) assert.ok(futureReminderClaim(t), t);
  for (const t of ['几点能走？说一个时间，我到点提醒你收工。', '要的话我到点提醒你。', '那条已经删了，到点不会提醒你。', '若想让它到点提醒你，请告诉我哪天几点。', '已设提醒：今天 15:00 开会。', '你到点记得提醒你妈妈。']) {
    assert.equal(futureReminderClaim(t), null, t);
  }
});

async function runTurn(modelText, pendingReminders) {
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    if (body.stream) {
      const chunk = 'data: ' + JSON.stringify({ choices: [{ delta: { content: modelText } }] }) + '\n\ndata: [DONE]\n\n';
      return new Response(chunk, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: modelText } }] }), { status: 200 });
  };
  try {
    const reply = prepareReply({ history: [{ role: 'user', content: '1小时后提醒我拿快递' }, { role: 'assistant', content: '已设提醒：今天 20:53 拿快递。' }, { role: 'user', content: '嗯。' }],
      taskTurns: null, replay: null, memory: null, noTools: true, toolContext: { pendingReminders }, thinking: undefined });
    const events = [];
    const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
    return { result, events };
  } finally { globalThis.fetch = saved; }
}

test('系统里没有任何会到点的东西 → 追加如实更正并记 chat.claim', async () => {
  const { result, events } = await runTurn('好，到点我提醒你。', () => ({ events: 0, routines: 0, dueTasks: 0, total: 0 }));
  assert.ok(result.text.includes(NO_PENDING_REMINDER_NOTE.trim()), result.text);
  assert.ok(events.some(([e, d]) => e === 'chat.claim' && d.claim === 'reminder_state_unbacked'));
});

test('还有会到点的提醒 / 状态读不到 / 没这么说 → 不更正', async () => {
  for (const [text, pending] of [
    ['好，到点我提醒你。', () => ({ events: 1, routines: 0, dueTasks: 0, total: 1 })],
    ['好，到点我提醒你。', () => null],
    ['好，到点我提醒你。', () => { throw new Error('store down'); }],
    ['好的。', () => ({ total: 0 })],
  ]) {
    const { result, events } = await runTurn(text, pending);
    assert.equal(result.text.includes('现在系统里没有会到点的提醒'), false, text);
    assert.equal(events.some(([e, d]) => e === 'chat.claim' && d.claim === 'reminder_state_unbacked'), false);
  }
});

test('pendingReminderSources：只读计数日程/例程/带到期任务（真实存储）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reminder-state-'));
  Object.assign(process.env, { STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, TOMORROW_SQLITE_PATH: path.join(dir, 't.sqlite'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'), TOMORROW_ROUTINES_PATH: path.join(dir, 'routines.json') });
  const { pendingReminderSources } = await import('./application/cardTaskSync.js');
  const schedule = await import('./application/scheduleEvents.js');
  const actor = 'rs-owner';
  const empty = pendingReminderSources(actor);
  assert.equal(empty.total, 0);
  const ev = schedule.createEventFor(actor, { title: '拿快递', start: new Date(Date.now() + 3600e3).toISOString(), reminders: [0] }).body.event;
  assert.equal(pendingReminderSources(actor).events, 1);
  assert.equal(schedule.deleteEventFor(actor, ev.id, { expectedVersion: ev.version }).status, 200);
  assert.equal(pendingReminderSources(actor).total, 0, '删除后不再计入');
});

// ── 收敛 T5b：写工具越界闸（意图对齐 A05/F04/G02：他没要，模型自己建了提醒/例程/任务） ──
test('writeRequested：有动作说法或「嗯/好」回应助手的提议才算要求新建', async () => {
  const { writeRequested } = await import('./chat/reply.js');
  for (const [u, a] of [['那天提醒我带充电器', ''], ['明早8点叫我', ''], ['帮我记一下明天交房租', ''], ['嗯嗯', '已记到日程：周六全天去爬山。要提前提醒吗？'], ['好', '要我帮你设个提醒吗？'], ['交电费', '提醒你什么事？说一句就好，比如「交电费」。'], ['不是开会，是面试', '已设提醒：今天 18:24 开会。']]) assert.equal(writeRequested(u, a), true, u);
  for (const [u, a] of [['嗯', '说清楚是哪种，我才能给对办法'], ['以后周报都发我邮箱', ''], ['我最近睡得不好', ''], ['烦死了老板又让加班', '']]) assert.equal(writeRequested(u, a), false, u);
});

test('他没要求新建时，模型调 event_create 不执行（tool.refused），执行器不被调用', async () => {
  const saved = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    calls += 1;
    if (body.stream) return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '好，你先睡，有事再说。' } }] }) + '\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    if (calls === 1) return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'c1', function: { name: 'event_create', arguments: '{"title":"睡觉","start":"2026-12-19T22:30:00+08:00","reminders":[{"minutesBefore":0}]}' } }] } }] }), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '好，你先睡，有事再说。' } }] }), { status: 200 });
  };
  let created = 0;
  try {
    const toolContext = { createEvent: async () => { created += 1; return { ok: true, event: { id: 'e1' } }; } };
    const reply = prepareReply({ history: [{ role: 'user', content: '最近睡得不太好' }, { role: 'assistant', content: '是躺下睡不着，还是半夜醒？' }, { role: 'user', content: '嗯' }],
      taskTurns: null, replay: null, memory: null, noTools: false, toolContext, thinking: undefined });
    const events = [];
    await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
    assert.equal(created, 0, '执行器没被调用');
    assert.ok(events.some(([e, d]) => e === 'tool.refused' && d.reason === 'write_not_requested'));
  } finally { globalThis.fetch = saved; }
});

// ── B5 结果验证：工具调了但失败（对不上/没找到），模型仍说「已经取消了」→ 不算有依据，照样补更正 ──
test('工具执行失败时「已经取消了」仍按空口声明更正；工具成功时不更正', async () => {
  const { UNBACKED_CLAIM_NOTE } = await import('./chat/reply.js');
  async function run(cancelResult) {
    const saved = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (url, options) => {
      const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
      calls += 1;
      if (body.stream) return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '已经取消了。' } }] }) + '\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      if (calls === 1) return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'c1', function: { name: 'task_cancel', arguments: '{"name":"面试"}' } }] } }] }), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { content: '已经取消了。' } }] }), { status: 200 });
    };
    try {
      const toolContext = { cancelTask: async () => cancelResult };
      const reply = prepareReply({ history: [{ role: 'user', content: '取消明天的面试' }], taskTurns: null, replay: null, memory: null, noTools: false, toolContext, thinking: undefined,
        taskContext: '【他在任务页的未完成事项（按轻重排，只读）】\n- 面试（截止 明天 15:00）\n' });
      const events = [];
      const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
      return { result, events };
    } finally { globalThis.fetch = saved; }
  }
  const failed = await run({ ok: false, code: 'task.not_found', text: '没找到叫「面试」的事' });
  assert.ok(failed.events.some(([e]) => e === 'tool.result'), '工具确实执行过');
  assert.ok(failed.result.text.includes(UNBACKED_CLAIM_NOTE.trim()), failed.result.text);
  const ok = await run({ ok: true, text: '已取消「面试」' });
  assert.equal(ok.result.text.includes(UNBACKED_CLAIM_NOTE.trim()), false, ok.result.text);
});

// ── S1 系统回执（TOMORROW_SYSTEM_RECEIPTS=1）：办没办成由代码按工具结果说，模型的「已经取消了」不发 ──
test('S1 系统回执：成功 → 代码回执在前、模型的办事声明被去掉；失败 → 「没办成：…」且不再出更正；循环开关两条路径一致；开关关逐字旧行为', async () => {
  const { UNBACKED_CLAIM_NOTE } = await import('./chat/reply.js');
  async function run(cancelResult, env) {
    const saved = globalThis.fetch; const old = {};
    for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; }
    let calls = 0;
    const modelText = '已经取消了。明天记得早点出门。';
    globalThis.fetch = async (url, options) => {
      const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
      calls += 1;
      if (body.stream) return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: modelText } }] }) + '\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      if (calls === 1) return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'c1', function: { name: 'task_cancel', arguments: '{"name":"面试"}' } }] } }] }), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { content: modelText } }] }), { status: 200 });
    };
    try {
      const reply = prepareReply({ history: [{ role: 'user', content: '取消明天的面试' }], taskTurns: null, replay: null, memory: null, noTools: false, toolContext: { cancelTask: async () => cancelResult }, thinking: undefined,
        taskContext: '【他在任务页的未完成事项（按轻重排，只读）】\n- 面试（截止 明天 15:00）\n' });
      const events = [];
      const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
      return result.text;
    } finally {
      globalThis.fetch = saved;
      for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; }
    }
  }
  for (const loop of ['0', '1']) {
    const env = { TOMORROW_SYSTEM_RECEIPTS: '1', TOMORROW_CHAT_TOOL_LOOP: loop };
    const ok = await run({ ok: true, name: '面试', taskId: 't1' }, env);
    assert.ok(ok.startsWith('已把「面试」取消'), loop + ' ' + ok);
    assert.ok(!ok.includes('已经取消了'), '模型的办事声明不发：' + ok);
    assert.ok(ok.includes('明天记得早点出门'), '模型的自然补充保留：' + ok);
    const bad = await run({ ok: false, code: 'task.not_found', message: '没找到叫「面试」的事' }, env);
    assert.ok(bad.startsWith('没办成：没找到叫「面试」的事'), loop + ' ' + bad);
    assert.ok(!bad.includes('已经取消了') && !bad.includes(UNBACKED_CLAIM_NOTE.trim()), bad);
  }
  const off = await run({ ok: true, name: '面试', taskId: 't1' }, { TOMORROW_SYSTEM_RECEIPTS: '0', TOMORROW_CHAT_TOOL_LOOP: '0' });
  assert.equal(off.startsWith('已把「面试」取消'), false, '开关关：旧行为（模型自己说）');
});

test('S1 延伸（卡 05 E04/S02/I01）：系统回执开着时，模型自称「记下了 / 我记着」的整句不发；否定、指已有记录、显式记住的轮不动', async () => {
  const { memoryClaimSentence } = await import('./chat/reply.js');
  for (const t of ['记下了。', '睡不好这件事我记着，你哪天想聊再说。', '真有明天非办不可的，你告诉我一句，我记着。']) assert.equal(memoryClaimSentence(t), true, t);
  for (const t of ['这个我记着的记忆里没有。', '我没记住这个。', '你说「记下了」是什么意思？', '明天见。']) assert.equal(memoryClaimSentence(t), false, t);
  async function say(modelText, env) {
    const saved = globalThis.fetch; const old = {};
    for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; }
    globalThis.fetch = async (url, options) => {
      const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
      if (body.stream) return new Response(modelText.split('').map((c) => 'data: ' + JSON.stringify({ choices: [{ delta: { content: c } }] }) + '\n\n').join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      return new Response(JSON.stringify({ choices: [{ message: { content: modelText } }] }), { status: 200 });
    };
    try {
      const reply = prepareReply({ history: [{ role: 'user', content: '最近睡得不太好' }], taskTurns: null, replay: null, memory: null, noTools: true, toolContext: {}, thinking: undefined });
      const r = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit: () => {}, onUsage: () => {} });
      return r.text;
    } finally {
      globalThis.fetch = saved;
      for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; }
    }
  }
  const text = '今晚先把手机放远一点。睡不好这件事我记着，你哪天想聊再说。明天见。';
  const on = await say(text, { TOMORROW_SYSTEM_RECEIPTS: '1' });
  assert.equal(on, '今晚先把手机放远一点。明天见。', on);
  const off = await say(text, { TOMORROW_SYSTEM_RECEIPTS: '0' });
  assert.ok(off.includes('我记着'), '开关关：原行为');
});

test('卡 06 复核：整段回复都是「记下了」类句子被滤空时补「好。」，不发空消息；系统更正不预设「之前有过一条」', async () => {
  const { NO_PENDING_REMINDER_NOTE } = await import('./chat/reply.js');
  assert.ok(!NO_PENDING_REMINDER_NOTE.includes('之前那条'), NO_PENDING_REMINDER_NOTE);
  const saved = globalThis.fetch; const old = process.env.TOMORROW_SYSTEM_RECEIPTS;
  process.env.TOMORROW_SYSTEM_RECEIPTS = '1';
  const modelText = '记下了，以后不给你推辣的。';
  globalThis.fetch = async (url, options) => {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    if (body.stream) return new Response(modelText.split('').map((c) => 'data: ' + JSON.stringify({ choices: [{ delta: { content: c } }] }) + '\n\n').join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    return new Response(JSON.stringify({ choices: [{ message: { content: modelText } }] }), { status: 200 });
  };
  try {
    const reply = prepareReply({ history: [{ role: 'user', content: '我不吃辣' }], taskTurns: null, replay: null, memory: null, noTools: true, toolContext: {}, thinking: undefined });
    const r = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit: () => {}, onUsage: () => {} });
    assert.equal(r.text, '好。');
  } finally {
    globalThis.fetch = saved;
    if (old === undefined) delete process.env.TOMORROW_SYSTEM_RECEIPTS; else process.env.TOMORROW_SYSTEM_RECEIPTS = old;
  }
});
