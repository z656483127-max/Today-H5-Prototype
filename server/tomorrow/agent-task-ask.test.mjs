// 后台任务停下来问他（cc 2026-12-09，对齐 Today 任务八态的 planning / pending_user_answer）：
// 排队 → 想怎么做 → 在做 → 缺他本人才知道的信息就问 → 问题发回原对话 → 他回答（主控转给任务）→ 带着现场接着做 → 交卷。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentTaskStore, trimCheckpoint, AGENT_TASK_STATUSES } from './agentTasks/store.js';
import { runAgentTask } from './agentTasks/executor.js';
import { createAgentTaskService, questionText, agentTaskContextText, deliveryText } from './application/agentTasks.js';
import { createMessageStore } from './messageStore.js';
import { executeTool, AGENT_TOOLS } from '../../lib/tools.js';
import { EXECUTOR_TOOLS } from './agentTasks/tools.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ask-'));
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const scripted = (steps) => { let i = 0; const seen = []; const fn = async (opts) => { seen.push(JSON.parse(JSON.stringify(opts.messages))); const s = steps[Math.min(i++, steps.length - 1)]; return typeof s === 'function' ? s(opts) : s; }; fn.seen = seen; return fn; };
const tools = { web_search: async () => ({ ok: true, sources: [{ title: '亲子乐园', url: 'https://example.com/park' }] }) };

function setup(complete) {
  const dir = tmp();
  const store = createAgentTaskStore({ filePath: path.join(dir, 'agent-tasks.json') });
  const messages = createMessageStore({ filePath: path.join(dir, 'messages.json') });
  const svc = createAgentTaskService({ store, messages, env: { TOMORROW_AGENT_TASKS: '1' }, executorDeps: { complete, tools } });
  return { store, messages, svc };
}

test('状态集：Today 八态里我们补上 planning / pending_user_answer；执行者有 ask_user 工具', () => {
  assert.deepEqual(AGENT_TASK_STATUSES, ['queued', 'planning', 'running', 'pending_user_answer', 'succeeded', 'failed', 'cancelled']);
  assert.ok(EXECUTOR_TOOLS.some((t) => t.function.name === 'ask_user'));
});

test('全链路：想怎么做→动手→问他→问题发回对话→他回答→接着做→交卷（带着之前的现场，不从头来）', async () => {
  const complete = scripted([
    { content: '先搜杭州亲子去处，再问预算。', toolCalls: [call('c1', 'web_search', { query: '杭州 室内 亲子' })] },
    { content: '', toolCalls: [call('c2', 'ask_user', { question: '预算大概多少？', options: ['200 以内', '500 以内', '不限'] })] },
    // —— 他回答后接着做 ——
    { content: '', toolCalls: [call('c3', 'finish', { summary: '推荐亲子乐园', report: '预算 200 以内，推荐亲子乐园 [1]', sources: [{ title: '亲子乐园', url: 'https://example.com/park' }] })] },
  ]);
  const { store, messages, svc } = setup(complete);
  const r = svc.create({ actor: 'u1', name: '杭州亲子去处', kind: 'research', brief: '周末带 5 岁孩子在杭州去哪玩，室内' });
  await r.job;
  let t = store.get({ actor: 'u1', taskId: r.task.taskId }).task;
  assert.equal(t.status, 'pending_user_answer');
  assert.deepEqual(t.question.options, ['200 以内', '500 以内', '不限']);
  assert.ok(t.steps.some((s) => s.kind === 'plan' && /先搜杭州亲子去处/.test(s.text)), '记下打算');
  assert.ok(t.steps.some((s) => s.kind === 'ask'));
  const asked = messages.list({ actor: 'u1' }).items;
  assert.equal(asked.length, 1);
  assert.match(asked[0].text, /后台任务「杭州亲子去处」需要你定一下：\n预算大概多少？\n（可以选：200 以内 \/ 500 以内 \/ 不限）/);
  assert.equal(t.delivered, false, '问题不算交卷');
  assert.match(agentTaskContextText('u1', { service: svc }), /等你回答：问他「预算大概多少？」[\s\S]*agent_task_message/);

  // 主控把他的回答转过去
  const ans = await executeTool('agent_task_message', { name: '杭州亲子去处', text: '200 以内吧' }, { agentTasks: { create() {}, message: (a) => svc.message({ actor: 'u1', ...a }) } });
  assert.equal(ans.ok, true);
  assert.match(ans.text, /它接着做了/);
  await svc.get({ actor: 'u1', taskId: r.task.taskId }); // noop
  // 等接着做的那次跑完
  for (let i = 0; i < 50 && store.get({ actor: 'u1', taskId: r.task.taskId }).task.status !== 'succeeded'; i++) await new Promise((res) => setTimeout(res, 10));
  t = store.get({ actor: 'u1', taskId: r.task.taskId }).task;
  assert.equal(t.status, 'succeeded');
  assert.match(t.result.report, /预算 200 以内/);
  const third = complete.seen[2];
  assert.ok(third.some((m) => m.role === 'tool' && /亲子乐园/.test(m.content)), '接着做时带着之前搜到的现场');
  assert.ok(third.some((m) => m.role === 'user' && /【他的回答，按这个接着做】\n200 以内吧/.test(m.content)));
  assert.equal(store.checkpoint({ actor: 'u1', taskId: r.task.taskId }).checkpoint, null, '结束后现场清掉');
  const all = messages.list({ actor: 'u1' }).items;
  assert.equal(all.length, 2);
  assert.ok(all.some((m) => /后台任务「杭州亲子去处」做完了/.test(m.text)), '结果照常回报到原对话');
});

test('最多问 2 次：第 3 次被拒、执行者用假设接着做', async () => {
  const complete = scripted([{ content: '', toolCalls: [call('a', 'ask_user', { question: 'Q3' })] }, { content: '', toolCalls: [call('f', 'finish', { summary: 's', report: '按默认假设做了', sources: [] })] }]);
  const out = await runAgentTask({ task: { taskId: 'at-1', name: 'n', kind: 'generic', brief: 'bbbb' }, actor: 'u', complete, tools: {}, resume: { messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], asked: 2 } });
  assert.equal(out.status, 'succeeded');
  assert.ok(complete.seen[1].some((m) => m.role === 'tool' && /已经问过 2 次了/.test(m.content)));
});

test('等回答时停掉 / 3 天不回答收掉；同一批里问之后的工具不执行但补占位（对话合法）', async () => {
  const { store, svc, messages } = setup(scripted([{ content: '', toolCalls: [call('a', 'ask_user', { question: '哪天去？' }), call('b', 'web_search', { query: 'x' })] }]));
  const r = svc.create({ actor: 'u2', name: '出行', brief: '安排一次出行' });
  await r.job;
  const cp = store.checkpoint({ actor: 'u2', taskId: r.task.taskId }).checkpoint;
  assert.deepEqual(cp.messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id), ['a', 'b']);
  assert.equal(svc.stop({ actor: 'u2', name: '出行' }).ok, true, '等回答时也能停');
  assert.equal(store.get({ actor: 'u2', taskId: r.task.taskId }).task.status, 'cancelled');

  const s2 = setup(scripted([{ content: '', toolCalls: [call('a', 'ask_user', { question: '预算？' })] }]));
  const r2 = s2.svc.create({ actor: 'u3', name: '买东西', brief: '帮我挑个东西' });
  await r2.job;
  const swept = s2.store.failStale({ actor: 'u3', nowMs: Date.now() + 4 * 86400e3 });
  assert.equal(swept.failed, 1);
  assert.equal(s2.store.get({ actor: 'u3', taskId: r2.task.taskId }).task.error.code, 'no_answer');
  assert.equal(s2.store.failStale({ actor: 'u3', nowMs: Date.now() + 3600e3 }).failed, 0);
  void messages;
});

test('现场瘦身：超长时把较早的工具结果截短；实在放不下返回 null', () => {
  const big = [{ role: 'system', content: 's' }, ...Array.from({ length: 12 }, (_, i) => ({ role: 'tool', tool_call_id: 't' + i, content: 'x'.repeat(15000) }))];
  const t = trimCheckpoint(big, 120000);
  assert.ok(t && JSON.stringify(t).length <= 120000);
  assert.ok(t[t.length - 1].content.length === 15000, '最近的不动');
  assert.equal(trimCheckpoint([{ role: 'user', content: 'x'.repeat(200000) }], 1000), null);
  assert.equal(questionText({ name: 'n', question: { text: 'q?', options: [] } }), '后台任务「n」需要你定一下：\nq?\n直接回我就行，我转给它接着做。');
  assert.ok(AGENT_TOOLS.find((t) => t.function.name === 'agent_task_message').function.description.includes('等你回答'));
});

test('交叉验证补：补充多了也还能回答（只数没读走的）；开关关着回答直接拒、不留半条', async () => {
  const dir = tmp();
  const store = createAgentTaskStore({ filePath: path.join(dir, 'agent-tasks.json') });
  const a = store.create({ actor: 'u9', name: 'n', brief: 'bbbb' });
  for (let i = 0; i < 10; i++) { assert.equal(store.appendInput({ actor: 'u9', taskId: a.task.taskId, text: 'x' + i }).ok, true); store.takeInputs({ actor: 'u9', taskId: a.task.taskId }); }
  assert.equal(store.appendInput({ actor: 'u9', taskId: a.task.taskId, text: '回答' }).ok, true, '读走的不占名额');
  const { store: s2, svc } = setup(scripted([{ content: '', toolCalls: [call('a', 'ask_user', { question: '预算？' })] }]));
  const r = svc.create({ actor: 'u8', name: '买', brief: '帮我挑一个东西' });
  assert.equal(r.ok, true);
  await r.job;
  const off = createAgentTaskService({ store: s2, messages: createMessageStore({ filePath: path.join(tmp(), 'm.json') }), env: {} });
  assert.equal(off.message({ actor: 'u8', name: '买', text: '2000' }).code, 'agent_tasks.disabled');
  assert.equal(s2.get({ actor: 'u8', taskId: r.task.taskId }).task.inputs.length, 0, '没留下接不上的回答');
});

test('交付文案：正文里的网址换成（域名），来源写「标题 · 域名」，手机上不铺长网址', () => {
  const t = deliveryText({ status: 'succeeded', name: '查', result: { report: '看这里 https://www.example.com/a/b?c=1 和 http://x.org', sources: [{ title: '例子', url: 'https://www.example.com/a' }, { title: '', url: 'https://y.cn/z' }] } });
  assert.match(t, /看这里 （example\.com） 和 （x\.org）/);
  assert.match(t, /1\. 例子 · example\.com\n2\. y\.cn/);
  assert.ok(!/https?:\/\//.test(t));
});

test('交付文本：模型写的「（仅见标题）」噪音去掉，正文不丢', async () => {
  const { deliveryText } = await import('./application/agentTasks.js');
  const t = deliveryText({ status: 'succeeded', name: '查', result: { report: '1. 万象城（Klook，仅见标题）· 2. 博物馆（仅见标题）开放', sources: [] } });
  assert.ok(!t.includes('仅见标题'), t);
  assert.ok(t.includes('博物馆') && t.includes('开放'));
});
