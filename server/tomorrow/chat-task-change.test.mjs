// Q2（cc 2026-12-07，按 Today）：聊天里取消 / 改时间——按名字唯一对上才动、可恢复；工具只在"改动说法 + 有任务清单"时开。
import test from 'node:test';
import assert from 'node:assert/strict';
const { changeStatement } = await import('./intentRouter.js');
const { cancelTaskByName, rescheduleTaskByName } = await import('./application/cardTaskSync.js');
const { TOOLS, executeTool } = await import('../../lib/tools.js');

const tasks = [
  { id: 'a', name: '面试', status: 'succeeded', taskType: 'plan', version: 3 },
  { id: 'b', name: '买牛奶', status: 'succeeded', taskType: 'plan', version: 1 },
  { id: 'c', name: '买牛奶和面包', status: 'succeeded', taskType: 'plan', version: 1 },
  { id: 'd', name: '体检', status: 'succeeded', taskType: 'plan', disposition: 'cancelled' },
];
const list = () => tasks;

test('改动说法识别：取消/改到/推迟…；家常话不算', () => {
  for (const t of ['取消明天的面试', '把牛奶那个提醒改到后天', '面试推迟到周五', '体检不去了', '那个提醒删掉吧']) assert.equal(changeStatement(t), true, t);
  for (const t of ['今天好累', '提醒我明天买牛奶', '面试去过了', '我们聊聊周末安排吧']) assert.equal(changeStatement(t), false, t);
});

test('取消：唯一对上才动；已取消/多件/没有 → 不动回候选；409 先恢复再取消', async () => {
  const calls = [];
  const change = async (actor, id, step) => { calls.push([id, step]); return { status: 200 }; };
  assert.deepEqual(await cancelTaskByName('u', '面试', { list, change }), { ok: true, taskId: 'a', name: '面试' });
  assert.equal((await cancelTaskByName('u', '牛奶', { list, change })).code, 'task.ambiguous');
  assert.equal((await cancelTaskByName('u', '体检', { list, change })).code, 'task.not_found');
  assert.deepEqual(calls, [['a', 'cancel']]);
  const seq = []; let first = true;
  const deferred = async (a, id, step) => { seq.push(step); if (step === 'cancel' && first) { first = false; return { status: 409 }; } return { status: 200 }; };
  assert.equal((await cancelTaskByName('u', '面试', { list, change: deferred })).ok, true);
  assert.deepEqual(seq, ['cancel', 'restore', 'cancel']);
});

test('改时间：带任务版本走 CAS；时间缺失/已过去/对不上 → 不动', async () => {
  const now = Date.parse('2026-12-07T10:00:00+08:00');
  const got = [];
  const reschedule = (actor, id, body) => { got.push([id, body]); return { status: 200 }; };
  const r = await rescheduleTaskByName('u', '买牛奶', '2026-12-09T09:00:00+08:00', { list, reschedule, now });
  assert.equal(r.ok, true); assert.equal(r.taskId, 'b');
  assert.deepEqual(got, [['b', { dueAt: Date.parse('2026-12-09T09:00:00+08:00'), expectedVersion: 1 }]]);
  assert.equal((await rescheduleTaskByName('u', '买牛奶', '后天', { list, reschedule, now })).code, 'task.due_required');
  assert.equal((await rescheduleTaskByName('u', '买牛奶', '2026-12-01T09:00:00+08:00', { list, reschedule, now })).code, 'task.due_past');
  assert.equal((await rescheduleTaskByName('u', '开会', '2026-12-09T09:00:00+08:00', { list, reschedule, now })).code, 'task.not_found');
  assert.equal(got.length, 1);
  const conflict = await rescheduleTaskByName('u', '面试', '2026-12-09T09:00:00+08:00', { list, reschedule: () => ({ status: 409, body: { message: '任务在别处变过' } }), now });
  assert.equal(conflict.code, 'task.reschedule_failed');
});

test('工具：声明在册；执行器经 ctx 注入，没接入就如实说做不了', async () => {
  const names = TOOLS.map((t) => t.function && t.function.name);
  assert.ok(names.includes('task_cancel') && names.includes('task_reschedule'));
  assert.equal((await executeTool('task_cancel', { name: '面试' }, {})).ok, false);
  const ok = await executeTool('task_cancel', { name: '面试' }, { cancelTask: async () => ({ ok: true, taskId: 'a', name: '面试' }) });
  assert.match(ok.text, /已把「面试」取消/);
  const rs = await executeTool('task_reschedule', { name: '买牛奶', dueAt: '2026-12-09T09:00:00+08:00' }, { rescheduleTask: async () => ({ ok: true, taskId: 'b', name: '买牛奶', dueAt: 1 }) });
  assert.match(rs.text, /已把「买牛奶」改到/);
});

test('任务草案占位进模型前改写成事实陈述，不让模型照抄「行动草案：」格式', async () => {
  const { planEcho } = await import('./chat/turn.js');
  assert.match(planEcho({ role: 'assistant', text: '行动草案：买牛奶', planRunId: 'run-1' }), /「买牛奶」我收成任务草案/);
  assert.doesNotMatch(planEcho({ role: 'assistant', text: '行动草案：买牛奶', planRunId: 'run-1' }), /^行动草案/);
  assert.equal(planEcho({ role: 'assistant', text: '好的' }), '好的');
  assert.equal(planEcho({ role: 'user', text: '明天买牛奶', planRunId: 'run-1' }), '明天买牛奶');
});

test('口语指代：「牛奶那个提醒 / 牛奶提醒」能对上「买牛奶」；多件仍问', async () => {
  const one = [{ id: 'b', name: '买牛奶', status: 'succeeded', taskType: 'plan', version: 1 }];
  const change = async () => ({ status: 200 });
  assert.equal((await cancelTaskByName('u', '牛奶那个提醒', { list: () => one, change })).taskId, 'b');
  assert.equal((await cancelTaskByName('u', '牛奶提醒', { list: () => one, change })).taskId, 'b');
  assert.equal((await cancelTaskByName('u', '牛奶提醒', { list, change })).code, 'task.ambiguous');
});

test('改动说法 + 有任务清单 → 开工具并加【改任务】引导（覆盖历史里旧的"动不了"）；没清单不加', async () => {
  const { prepareReply } = await import('./chat/reply.js');
  const history = [{ role: 'assistant', content: '取消面试这个我这边动不了，你去任务页把它删掉就行。' }, { role: 'user', content: '取消明天的面试' }];
  const r = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true, taskContext: '【任务清单】\n- 面试（明天 15:00）' });
  assert.match(r.messages[0].content, /【改任务】/);
  assert.ok(Array.isArray(r.tools) ? r.tools.some((t) => t.function.name === 'task_cancel') : true);
  const n = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true });
  assert.doesNotMatch(n.messages[0].content, /【改任务】/);
});

test('长对话预算紧张时：可选引导可以让位，但任务清单与【改任务】不丢', async () => {
  const { prepareReply } = await import('./chat/reply.js');
  const longGuide = '前情：' + '他之前聊过很多事。'.repeat(300);
  for (const L of [100, 400, 800, 1200, 1600]) {
    const history = [];
    for (let i = 0; i < 10; i++) history.push({ role: i % 2 ? 'assistant' : 'user', content: (i % 2 ? '好的，' : '我说，') + '这件事'.repeat(L / 3) });
    history.push({ role: 'user', content: '取消明天的看牙' });
    const r = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: false, earlier: { text: longGuide }, taskContext: '【任务清单】\n- 看牙（明天 15:00）' });
    if (!r.ok) continue;
    assert.match(r.messages[0].content, /看牙（明天 15:00）/, 'L=' + L);
    assert.match(r.messages[0].content, /【改任务】/, 'L=' + L);
  }
});

test('时间 + 开X会/复诊/练车 → 进任务草案（真机脚本换名字时发现：「明天下午三点开家长会」此前进了聊天）', async () => {
  const { composerRoute } = await import('./intentRouter.js');
  for (const t of ['明天下午三点开家长会', '明天下午三点复诊', '周六上午练车', '明天早上开周会']) assert.equal(composerRoute(t).route, 'plan', t);
  for (const t of ['开完会了', '今天开了个会好累', '明天开心']) assert.equal(composerRoute(t).route, 'chat', t);
});

test('大窗口：改任务这一轮把执行提醒贴在最新用户消息后（只进模型副本），压住历史里旧的"改不了"范例', async () => {
  const { prepareReply } = await import('./chat/reply.js');
  const history = [];
  for (let i = 0; i < 30; i++) history.push({ role: 'user', content: '取消面试' }, { role: 'assistant', content: '这个我改不了，得你在任务页操作。' });
  history.push({ role: 'user', content: '取消明天的看牙' });
  const r = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: false, taskContext: '【任务清单】\n- 看牙（明天 15:00）' });
  const last = r.messages.at(-1);
  assert.equal(last.role, 'user');
  assert.match(last.content, /^取消明天的看牙\n\n（系统提醒，只对这一轮：【改任务】/);
  assert.equal(history.at(-1).content, '取消明天的看牙', '不改调用方的历史（不落库）');
  const plain = prepareReply({ history: [{ role: 'user', content: '今天好累' }], taskTurns: null, replay: null, memory: null, noTools: true, taskContext: '【任务清单】\n- 看牙' });
  assert.equal(plain.messages.at(-1).content, '今天好累', '普通轮不加');
});
