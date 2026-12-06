// 更新刀断点（cc 2026-12-06 全链审计）：聊天里说「房租交了」，任务不动、卡还催——
// ① 办完了的陈述不再被当成建任务；② 聊天能按名字把未完成任务里唯一对上的那件标完成；③ 今天卡跟着任务走。
import test from 'node:test';
import assert from 'node:assert/strict';
const { doneStatement, composerRoute, routeIntent } = await import('./intentRouter.js');
const { completeTaskByName } = await import('./application/cardTaskSync.js');
const { settleResolvedCards } = await import('./application/tckCards.js');
const { TOOLS, executeTool } = await import('../../lib/tools.js');

test('办完了的陈述：识别，且不建任务（「明天的报告交了」此前被判成建任务）', () => {
  for (const t of ['房租交了', '今天的会开完了', '明天的报告交了', '交了房租', '我已经交了房租', '搞定了', '面试去过了', '体检做完了', '我刚把报告发给老板了']) {
    assert.equal(doneStatement(t), true, t);
    assert.equal(composerRoute(t).route, 'chat', t);
    assert.notEqual(routeIntent(t).intent, 'task', t);
  }
  for (const t of ['我要去了', '房租还没交', '交房租了吗', '明天交房租', '提醒我交房租', '别交了', '好了', '我到家了', '下雨了']) {
    assert.equal(doneStatement(t), false, t);
  }
  assert.equal(composerRoute('提醒我交房租').route, 'plan');
});

const tasks = [
  { id: 'a', name: '交房租', status: 'succeeded', taskType: 'plan' },
  { id: 'b', name: '交报告', status: 'succeeded', taskType: 'plan' },
  { id: 'c', name: '交报告给王总', status: 'succeeded', taskType: 'plan' },
  { id: 'd', name: '体检', status: 'succeeded', taskType: 'plan', disposition: 'done' },
];
const calls = [];
const change = async (actor, id, step) => { calls.push([id, step]); return { status: 200, body: { task: { disposition: 'done' } } }; };

test('按名字标完成：完全相同优先；唯一对上才动；多件都像/没有 → 不动、回候选', async () => {
  calls.length = 0;
  assert.deepEqual(await completeTaskByName('u', '房租', { list: () => tasks, change }), { ok: true, taskId: 'a', name: '交房租' });
  assert.equal((await completeTaskByName('u', '交报告', { list: () => tasks, change })).taskId, 'b', '完全相同压过包含');
  const amb = await completeTaskByName('u', '报告', { list: () => tasks, change });
  assert.equal(amb.code, 'task.ambiguous'); assert.deepEqual(amb.candidates, ['交报告', '交报告给王总']);
  assert.equal((await completeTaskByName('u', '体检', { list: () => tasks, change })).code, 'task.not_found', '已完成的不算');
  assert.equal((await completeTaskByName('u', '买牛奶', { list: () => tasks, change })).code, 'task.not_found');
  assert.deepEqual(calls, [['a', 'complete'], ['b', 'complete']], '对不上时一次都没动');
});

test('延后中的任务：先恢复再完成（处置状态机只允许 待处置→完成）', async () => {
  const seq = [];
  const ch = async (a, id, step) => { seq.push(step); return { status: seq.length === 1 ? 409 : 200, body: {} }; };
  assert.equal((await completeTaskByName('u', '交房租', { list: () => tasks, change: ch })).ok, true);
  assert.deepEqual(seq, ['complete', 'restore', 'complete']);
});

test('聊天工具：task_complete 已注册，执行器经 ctx 注入，失败如实回报候选', async () => {
  assert.ok(TOOLS.some((t) => t.function.name === 'task_complete'));
  const ok = await executeTool('task_complete', { name: '房租' }, { completeTask: async () => ({ ok: true, taskId: 'a', name: '交房租' }) });
  assert.match(ok.text, /已把「交房租」标成完成/);
  const no = await executeTool('task_complete', { name: '报告' }, { completeTask: async () => ({ ok: false, code: 'task.ambiguous', message: '有好几件都像', candidates: ['交报告', '交报告给王总'] }) });
  assert.equal(no.ok, false); assert.deepEqual(no.data.candidates, ['交报告', '交报告给王总']);
  assert.equal((await executeTool('task_complete', { name: 'x' }, {})).ok, false, '没注入执行器不假装成功');
});

test('今天卡跟着任务走：任务办完/不在了的卡移到 resolved；读不到任务照旧显示', () => {
  const items = [
    { hash: 'h1', title: '房租', meta: { taskId: 'a' } },
    { hash: 'h2', title: '体检', meta: { taskId: 'd' } },
    { hash: 'h3', title: '天气', meta: {} },
    { hash: 'h4', title: '已删', meta: { taskId: 'gone' } },
    { hash: 'h5', title: '读失败', meta: { taskId: 'err' } },
  ];
  const get = (id) => { if (id === 'err') throw new Error('io'); return tasks.find((t) => t.id === id) ?? null; };
  const r = settleResolvedCards(items, get);
  assert.deepEqual(r.items.map((i) => i.hash), ['h1', 'h3', 'h5']);
  assert.deepEqual(r.resolved.map((i) => i.hash), ['h2', 'h4']);
});

test('服务端先对：核心字全在这句话里且只有一件对得上才标；模糊的交给模型', async () => {
  const { spokenDoneMatch, autoCompleteSpoken } = await import('./application/cardTaskSync.js');
  const open = [
    { id: 'm', name: '吃药', status: 'succeeded', taskType: 'plan' },
    { id: 'r', name: '交报告', status: 'succeeded', taskType: 'plan' },
    { id: 'w', name: '跟老王开会', status: 'succeeded', taskType: 'plan' },
    { id: 'z', name: '交房租', status: 'succeeded', taskType: 'plan' },
  ];
  assert.equal(spokenDoneMatch('药吃了', open)?.id, 'm');
  assert.equal(spokenDoneMatch('报告我已经交了', open)?.id, 'r');
  assert.equal(spokenDoneMatch('房租交了', open)?.id, 'z');
  assert.equal(spokenDoneMatch('今天的会开完了', open), null, '对不全（老王）→ 交给模型');
  assert.equal(spokenDoneMatch('我吃了', open), null);
  const seen = [];
  const r = await autoCompleteSpoken('u', '药吃了', { list: () => open, change: async (a, id, step) => { seen.push([id, step]); return { status: 200, body: {} }; } });
  assert.deepEqual(r, { taskId: 'm', name: '吃药' }); assert.deepEqual(seen, [['m', 'complete']]);
  assert.equal(await autoCompleteSpoken('u', '药还没吃', { list: () => open, change: async () => { throw new Error('不该调'); } }), null, '没办完的话不动');
});

test('对话：服务端已标完成时，模型说「标好了」不被当成空口声明', async () => {
  const { unbackedActionClaim } = await import('./chat/reply.js');
  assert.ok(unbackedActionClaim('体检标好了。'), '没执行时「标好了」要被更正');
});
