// 第五轮 P0-R1（2026-12-14）：显式待办句确定性建任务 + 假回执 guard 单元/集成测试。
// 事故：长历史 main 首次「帮我记一件待办：…」模型没调 task_create 却回「已经记进待办里了」（未落库）。
// 覆盖：标题/时间确定性派生；幂等已有（同会话同标题未关闭）不重复建；诚实失败；关闭/跨会话不误幂等；
//      prepareReply 显式待办走 rule/task 分支（长历史无关）；开关=0 回退模型路径；generateReply 回执=落库;
//      taskUnbackedClaim 只认动作声称、不误伤「已经在任务页里了」/记忆/否定/引用。
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.REAL_MODEL_ENABLED = process.env.REAL_MODEL_ENABLED || '0';
const { deriveChatTaskDraft, performDeterministicChatTask } = await import('./application/chatTasks.js');
const replyMod = await import('./chat/reply.js');
const { prepareReply, generateReply, taskUnbackedClaim, taskRuleEnabled, deterministicTaskEligible } = replyMod;

const NOW = Date.parse('2026-12-15T09:20:00+08:00');
const drafts = (text) => deriveChatTaskDraft(text, { nowMs: NOW });

test('R1 draft：显式待办句确定性取标题 + 时间短语（duePlan 同口径；不编日期）', () => {
  assert.deepEqual(drafts('帮我记一件待办：周末带豆包去洗澡'), { title: '带豆包去洗澡', timeText: '周末', dueAt: null, precision: null });
  const a = drafts('帮我记一件待办：周五前把报销单交给财务');
  assert.equal(a.title, '把报销单交给财务'); assert.equal(a.timeText, '周五前'); assert.equal(a.precision, 'day'); assert.ok(Number.isFinite(a.dueAt));
  const b = drafts('记个待办：下周把合同寄给客户');
  assert.equal(b.title, '把合同寄给客户'); assert.equal(b.timeText, '下周'); assert.equal(b.precision, 'week');
  const c = drafts('帮我记一下：下周三交季度报告');
  assert.equal(c.title, '交季度报告'); assert.equal(c.timeText, '下周三'); assert.equal(c.precision, 'day');
  assert.equal(drafts('帮我记一件待办：把借同事的充电宝还回去').dueAt, null, '没提时间不编造');
  assert.equal(drafts('记个待办：周五晚上八点给妈妈打电话').title, '给妈妈打电话');
  assert.equal(drafts('帮我记一件待办：周末带豆包去洗澡').timeText, '周末', '标题不含时间，时间原话留在 timeText');
  assert.equal(drafts(''), null);
});

test('R1 performDeterministicChatTask：复用 createTask 真落库回执；幂等已有不重复建；关闭/跨会话不误幂等', async () => {
  const calls = [];
  const createTask = async (input) => { calls.push(input); return { ok: true, task: { id: 'task-r1-1', title: input.title, conversationId: '76' } }; };
  const r = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', turnId: 't1', createTask, listTasksFn: () => [] });
  assert.equal(r.ok, true); assert.equal(r.duplicate, false);
  assert.equal(calls.length, 1); assert.equal(calls[0].title, '把报销单交给财务'); assert.ok(calls[0].dueAt, '有 dueAt 就传给 createTask（ISO）');
  assert.match(r.receiptText, /已建好待办「把报销单交给财务」/); assert.match(r.receiptText, /按原话「周五前」/); assert.match(r.receiptText, /在任务页能看到/);
  assert.deepEqual(r.events.map((e) => [e.event, e.data.tool, e.data.ok]).slice(0, 2), [['tool.started', 'task_create', undefined], ['tool.result', 'task_create', true]]);
  assert.equal(r.events[0].data.via, 'rule');

  // 同会话已有同标题未关闭 → duplicate（不再调用 createTask）
  const again = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', turnId: 't2', createTask, listTasksFn: () => [{ id: 'task-r1-1', title: '把报销单交给财务', conversationId: '76', status: 'succeeded', disposition: 'pending' }] });
  assert.equal(again.ok, true); assert.equal(again.duplicate, true); assert.equal(calls.length, 1, '幂等已有：不重复调用 createTask');
  assert.match(again.receiptText, /已经在任务页里了/); assert.ok(!/已建好待办/.test(again.receiptText), '重复时不说已建好');
  assert.deepEqual(again.events, []);

  // 已关闭（done/cancelled）不算已有 → 可新建
  const reopened = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', turnId: 't3', createTask, listTasksFn: () => [{ id: 'old', title: '把报销单交给财务', conversationId: '76', status: 'succeeded', disposition: 'done' }] });
  assert.equal(reopened.duplicate, false); assert.equal(calls.length, 2);
  // 跨会话不误幂等（新会话同句应能建）
  const other = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: 'fresh-conv', turnId: 't4', createTask, listTasksFn: () => [{ id: 'task-r1-1', title: '把报销单交给财务', conversationId: '76', status: 'succeeded', disposition: 'pending' }] });
  assert.equal(other.duplicate, false); assert.equal(calls.length, 3);
});

test('R1 performDeterministicChatTask：失败/异常如实说没记上，不假称已建好（fail-honest）', async () => {
  const fail = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', createTask: async () => ({ ok: false, code: 'task.queue_capacity_exceeded', message: '任务队列已满' }), listTasksFn: () => [] });
  assert.equal(fail.ok, false); assert.equal(fail.code, 'task.queue_capacity_exceeded');
  assert.match(fail.message, /没记上/); assert.match(fail.message, /任务队列已满/); assert.match(fail.message, /再试/);
  assert.ok(!/已建好|已记好|记进待办/.test(fail.message), '失败文案绝不能出现已建好/已记好');
  assert.equal(fail.events, undefined);
  const thrown = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', createTask: async () => { throw new Error('boom'); }, listTasksFn: () => [] });
  assert.equal(thrown.ok, false); assert.match(thrown.message, /没记上/);
});

// ── Phase1.5B（task-51）：createTask 已落库证据（created:true / task.id / task.taskId / taskId）────────────
// 事故：任务本体已写入、只是截止时间写失败/收尾异常（route 返回 ok:false + created:true + task），
// chatTasks 旧逻辑只看 ok → 回“这条待办没记上…要我现在再试一次吗？”→ 诱导重试 → 重复建任务。
test('task-51 performDeterministicChatTask：带 created 证据的部分成功 → 如实说已创建但不完整、不称没记上、不诱导重试、只调一次 createTask', async () => {
  const cases = [
    ['created:true+task', { ok: false, created: true, task: { id: 'task-partial-1', taskId: 'task-partial-1', title: '把报销单交给财务', status: 'queued' }, message: '任务已创建，但截止时间没写进任务：写入失败' }, 'task-partial-1', /截止时间没写进任务/],
    ['仅 task.id', { ok: false, task: { id: 'task-id-only', title: '把报销单交给财务' } }, 'task-id-only', /部分信息（如截止时间）没有写入/],
    ['仅 task.taskId', { ok: false, task: { taskId: 'task-key-only', title: '把报销单交给财务' } }, 'task-key-only', /部分信息（如截止时间）没有写入/],
    ['仅顶层 taskId', { ok: false, taskId: 'task-top-only' }, 'task-top-only', /部分信息（如截止时间）没有写入/],
    ['仅 created:true', { ok: false, created: true }, null, /部分信息（如截止时间）没有写入/],
  ];
  for (const [label, response, expectId, reasonRe] of cases) {
    const calls = [];
    const r = await performDeterministicChatTask({
      actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', turnId: 'partial-' + label,
      createTask: async (input) => { calls.push(input); return response; }, listTasksFn: () => [],
    });
    assert.equal(calls.length, 1, label + '：只调用一次 createTask（不重试、不换写入口）');
    assert.equal(calls[0].title, '把报销单交给财务'); assert.ok(calls[0].dueAt, '仍把到期时间交给 createTask 尝试写入');
    assert.equal(r.ok, false, label + '：保留 ok:false（上层知道是部分失败）');
    assert.equal(r.created, true, label + '：结构化 created:true');
    assert.equal(r.partial, true, label + '：结构化 partial:true');
    assert.equal(r.code, 'task.created_partial', label + '：专用 code');
    assert.equal(r.duplicate, false);
    if (expectId) assert.equal(r.task && r.task.id, expectId, label + '：返回 task 证据');
    else assert.equal(r.task, null);
    for (const field of ['message', 'receiptText']) {
      const text = r[field];
      assert.equal(typeof text, 'string', label + '：' + field + ' 应为文本');
      assert.match(text, /任务已创建/, label + '：' + field + ' 说明已创建');
      assert.match(text, /部分信息（如截止时间）没有写入/, label + '：' + field + ' 说明是部分信息没写入');
      assert.match(text, reasonRe, label + '：' + field + ' 带上真实原因/缺省说明');
      assert.match(text, /任务页/, label + '：' + field + ' 指向任务页');
      assert.match(text, /核对或补写/, label + '：' + field + ' 请用户核对/补写');
      assert.match(text, /不要重复创建/, label + '：' + field + ' 明确不要重复创建');
      assert.match(text, /不用再建一次/, label + '：' + field + ' 说明不需要再建');
      assert.ok(!/没记上|没建成|要我现在再试一次吗|再试一次|重试/.test(text), label + '：' + field + ' 绝不称没记上/不诱导重试：' + text);
      assert.ok(!/已建好待办|已记好|已记进待办/.test(text), label + '：' + field + ' 不假称完整成功：' + text);
    }
    assert.equal(r.message, r.receiptText, 'message 与 receiptText 同口径');
    assert.equal(r.events.length, 2);
    assert.deepEqual(r.events.map((e) => [e.event, e.data.tool, e.data.ok, e.data.partial, e.data.created]), [
      ['tool.started', 'task_create', undefined, undefined, undefined],
      ['tool.result', 'task_create', false, true, true],
    ]);
    assert.equal(r.events[0].data.via, 'rule'); assert.equal(r.events[1].data.via, 'rule');
    assert.match(r.events[1].data.preview, /^任务已创建/);
  }
  // 无 created 证据的失败保持原文案（仍可如实请用户再试，不误报已创建）
  const noEvidence = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', createTask: async () => ({ ok: false, created: false, task: { title: '只有标题不算证据' }, code: 'task.queue_capacity_exceeded', message: '任务队列已满' }), listTasksFn: () => [] });
  assert.equal(noEvidence.ok, false); assert.equal(noEvidence.partial, undefined); assert.equal(noEvidence.created, undefined); assert.equal(noEvidence.events, undefined);
  assert.equal(noEvidence.code, 'task.queue_capacity_exceeded');
  assert.equal(noEvidence.message, '这条待办没记上：任务队列已满。要我现在再试一次吗？');
  // 真成功保持原行为（不出现 partial/created 额外字段，回执原文案）
  const okRes = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', createTask: async (input) => ({ ok: true, task: { id: 'task-full', title: input.title } }), listTasksFn: () => [] });
  assert.equal(okRes.ok, true); assert.equal(okRes.duplicate, false); assert.equal(okRes.partial, undefined); assert.equal(okRes.created, undefined);
  assert.equal(okRes.receiptText, '已建好待办「把报销单交给财务」，截止按原话「周五前」，在任务页能看到。');
  assert.deepEqual(okRes.events.map((e) => [e.event, e.data.ok]), [['tool.started', undefined], ['tool.result', true]]);
  // 幂等仍生效：部分创建后任务已在任务页 → 同一句重发按 duplicate 返回，不再调 createTask
  let againCalls = 0;
  const again = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', createTask: async () => { againCalls++; return { ok: true, task: {} }; }, listTasksFn: () => [{ id: 'task-partial-1', title: '把报销单交给财务', conversationId: '76', status: 'queued', disposition: 'pending' }] });
  assert.equal(again.ok, true); assert.equal(again.duplicate, true); assert.equal(againCalls, 0, '幂等已有：不再调用 createTask');
  assert.match(again.receiptText, /已经在任务页里了/); assert.match(again.receiptText, /没有重复建/);
});

test('task-51 generateReply 确定性任务部分成功：回执=已创建但不完整；不追加“没记上/再试”更正、不重复建', async () => {
  const calls = [];
  const events = []; const emit = (ev, data) => events.push({ ev, data });
  const reply = prepareReply({ history: [{ role: 'user', content: '帮我记一件待办：周五前把报销单交给财务' }], workMeta: { actor: 'u1', turnId: 'tg-partial', conversationId: '76' }, toolContext: {} });
  assert.equal(reply.workAction && reply.workAction.kind, 'task');
  reply.toolContext.runWorkAction = (args) => performDeterministicChatTask({ ...args, actor: 'u1', nowMs: NOW,
    createTask: async (input) => {
      calls.push(input);
      return { ok: false, created: true, task: { id: 'task-g-partial', taskId: 'task-g-partial', title: '把报销单交给财务', status: 'queued' }, message: '任务已创建，但截止时间没写进任务：写入失败' };
    }, listTasksFn: () => [] });
  const out = await generateReply({ actor: 'u1', reply, signal: new AbortController().signal, emit });
  assert.equal(calls.length, 1, '只创建一次，不自动重试');
  assert.equal(out.ok, true);
  assert.equal(out.work && out.work.kind, 'task');
  assert.equal(out.work.ok, false, '部分失败不冒充完全成功');
  assert.equal(out.work.taskId, 'task-g-partial', 'work 里仍带已创建任务 id');
  assert.deepEqual(out.tools, []);
  const text = events.filter((e) => e.ev === 'message.delta').map((e) => e.data.delta).join('');
  assert.equal(text, out.text);
  assert.match(text, /任务已创建：「把报销单交给财务」/);
  assert.match(text, /部分信息（如截止时间）没有写入/);
  assert.match(text, /任务页核对或补写/);
  assert.match(text, /不要重复创建/);
  assert.ok(!/没记上|没建成|再试一次|重新记|更正/.test(text), '不得出现“没记上/再试”类更正：' + text);
  assert.equal(events.filter((e) => e.ev === 'chat.claim').length, 0, '不触发 task_create_receipt_unbacked 误更正');
  const started = events.filter((e) => e.ev === 'tool.started' && e.data.tool === 'task_create');
  const results = events.filter((e) => e.ev === 'tool.result' && e.data.tool === 'task_create');
  assert.equal(started.length, 1); assert.equal(started[0].data.via, 'rule');
  assert.equal(results.length, 1); assert.equal(results[0].data.via, 'rule');
  assert.equal(results[0].data.ok, false); assert.equal(results[0].data.partial, true); assert.equal(results[0].data.created, true);
  assert.match(String(results[0].data.preview), /^任务已创建/);
});

test('R1 prepareReply：显式待办句（长历史）走 rule/task 确定性分支；非显式任务句/记忆/event/routine/document/chat 不误入', () => {
  const long = [];
  for (let i = 0; i < 80; i++) { long.push({ role: 'user', content: '聊一句 ' + i }); long.push({ role: 'assistant', content: '好 ' + i }); }
  const toolContext = { runWorkAction: async () => ({ ok: true, receiptText: 'stub' }) };
  const mk = (text, h = [{ role: 'user', content: text }]) => prepareReply({ history: h, workMeta: { actor: 'u1', turnId: 'tt', conversationId: '76' }, toolContext });
  for (const text of ['帮我记一件待办：周末带豆包去洗澡', '帮我记一件待办：周五前把报销单交给财务', '记个待办：下周把合同寄给客户', '帮我记一件待办：下周一给阳台的绿萝换盆', '帮我记一件待办：把借同事的充电宝还回去']) {
    const r = mk(text, [...long, { role: 'user', content: text }]);
    assert.equal(r.model.requestMode, 'rule', text + ' 应走规则确定性分支');
    assert.equal(r.workAction && r.workAction.kind, 'task', text + ' → workAction.kind=task');
    assert.equal(r.intent && r.intent.reasonCode, 'ak7-task-explicit');
    assert.equal(r.tools, undefined, '确定性分支不把工具集给模型');
    assert.equal(r.workAction.conversationId, '76'); assert.equal(r.workAction.turnId, 'tt');
  }
  // 非显式任务句（时间+动作）仍走模型工具路径，由 guard 兜底
  const timed = mk('周五前把报销单交给财务');
  assert.equal(timed.intent.intent, 'task'); assert.equal(timed.intent.reasonCode, 'ak7-task-time-action'); assert.equal(timed.workAction, undefined);
  // 复合/条件请求（查天气→如果下雨就提醒我带伞）虽被规则判为 task/ak7-task-explicit，也不能抢跑去确定性建任务（既有 T1/T5 多步链）
  assert.equal(deterministicTaskEligible('帮我记一件待办：周末带豆包去洗澡'), true);
  assert.equal(deterministicTaskEligible('记个待办：下周把合同寄给客户'), true);
  assert.equal(deterministicTaskEligible('帮我记一下：下周三交季度报告'), true);
  assert.equal(deterministicTaskEligible('帮我查一下明天的天气，如果下雨就提醒我带伞'), false);
  assert.equal(deterministicTaskEligible('查一下天气，如果明天有雨就提醒我带伞'), false);
  const compound = mk('帮我查一下明天的天气，如果下雨就提醒我带伞');
  assert.equal(compound.intent.intent, 'task'); assert.equal(compound.workAction, undefined, '复合/条件请求不抢跑（交模型工具链）');
  // 不误伤：记忆/event/routine/document/普通聊天
  const mem = mk('记住：我喜欢喝乌龙茶'); assert.equal(mem.intent.intent, 'memory'); assert.equal(mem.workAction, undefined);
  const mem2 = mk('帮我记一下，我喜欢猫'); assert.equal(mem2.intent.intent, 'memory', '显式存储意图（喜欢猫）仍是 memory，不被待办接管'); assert.equal(mem2.workAction, undefined);
  const ev = mk('明天8点半提醒我上课'); assert.equal(ev.intent.intent, 'event'); assert.equal(ev.workAction && ev.workAction.kind, 'event');
  const rt = mk('以后每天9点提醒我上课'); assert.equal(rt.intent.intent, 'routine'); assert.equal(rt.workAction && rt.workAction.kind, 'routine');
  // R7 P1-A：显式「按周报模板」才走规则模板脚手架；「帮我写一份周报模板」默认模型材料（不再被固定模板截胡）。
  const doc = mk('帮我按周报模板写一份周报'); assert.equal(doc.intent.intent, 'document'); assert.equal(doc.workAction && doc.workAction.kind, 'artifact');
  assert.equal(deterministicTaskEligible('给这件事列个待办计划'), false, '待办计划=材料请求，不抢建任务（V2 before 探针）');
  const ch = mk('我上次让你提醒我什么来着？'); assert.equal(ch.intent.intent, 'chat'); assert.equal(ch.workAction, undefined);
});

test('R1 开关 TOMORROW_CHAT_TASK_RULE=0：显式待办句回退模型路径（可回滚），=1 默认确定性', () => {
  const prev = process.env.TOMORROW_CHAT_TASK_RULE;
  try {
    process.env.TOMORROW_CHAT_TASK_RULE = '1'; assert.equal(taskRuleEnabled(), true);
    process.env.TOMORROW_CHAT_TASK_RULE = '0'; assert.equal(taskRuleEnabled(), false);
    const r = prepareReply({ history: [{ role: 'user', content: '帮我记一件待办：周末带豆包去洗澡' }], workMeta: { actor: 'u1', turnId: 't0', conversationId: '76' }, toolContext: { runWorkAction: async () => ({ ok: true }) } });
    assert.equal(r.workAction, undefined, '开关=0 回退模型工具路径（task_create + guard 仍生效）');
    assert.equal(r.intent.intent, 'task');
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_CHAT_TASK_RULE; else process.env.TOMORROW_CHAT_TASK_RULE = prev;
  }
});

test('R1 taskUnbackedClaim：只认动作声称（记进待办/已建任务/记好了/已经建好）；不误伤已有态/否定/引用/记忆', () => {
  for (const t of ['周末带豆包去洗澡，已经记进待办里了。', '已经记进待办里了', '已经记在任务页里了', '已经建好了，在任务页能看到。', '记好了，去任务页看吧。', '已经建好待办「交报销单」。', '已建任务「买牛奶」。', '已帮你记好了。']) {
    assert.ok(taskUnbackedClaim(t), '应认作任务完成声称：' + t);
  }
  for (const t of ['这条待办已经在任务页里了，我没有再建一条。', '这条已经在任务页里了，没有再建。', '没有记进待办，存储失败了。', '还没建好，稍后再试。', '我不能说「已经记进待办里了」。', '记住：你喜欢喝乌龙茶。', '这条待办没记上：任务存储不可用。', '提醒已经设好了。', '我记下了你的口味。', '']) {
    assert.equal(taskUnbackedClaim(t), null, '不应误伤：' + t);
  }
});

test('R1 generateReply 确定性任务：成功回执=落库（tools:task_create）；重复如实说已有；失败诚实不假称', async () => {
  const toolContext = { runWorkAction: async () => ({ ok: true }) };
  const mkReply = () => prepareReply({ history: [{ role: 'user', content: '帮我记一件待办：周末带豆包去洗澡' }], workMeta: { actor: 'u1', turnId: 'tg1', conversationId: '76' }, toolContext });
  // 成功：stub 与 route 的 chatTasks 返回同形状
  {
    const events = []; const emit = (ev, data) => events.push({ ev, data });
    const reply = mkReply();
    reply.toolContext.runWorkAction = async () => ({
      ok: true, duplicate: false, task: { id: 'task-g1', title: '带豆包去洗澡' },
      receiptText: '已建好待办「带豆包去洗澡」；没提具体时间，先不设截止时间，在任务页能看到。',
      events: [{ event: 'tool.started', data: { tool: 'task_create', args: { title: '带豆包去洗澡' }, risk: 'low', approval: 'read-only', demo: true, via: 'rule' } }, { event: 'tool.result', data: { tool: 'task_create', ok: true, preview: '已建好待办', demo: true, via: 'rule' } }],
    });
    const out = await generateReply({ actor: 'u1', reply, signal: new AbortController().signal, emit });
    assert.equal(out.ok, true); assert.equal(out.work.ok, true); assert.equal(out.work.taskId, 'task-g1');
    assert.deepEqual(out.tools, ['task_create']);
    assert.ok(events.some((e) => e.ev === 'tool.started' && e.data.via === 'rule' && e.data.tool === 'task_create'));
    assert.ok(events.some((e) => e.ev === 'tool.result' && e.data.ok === true));
    const text = events.filter((e) => e.ev === 'message.delta').map((e) => e.data.delta).join('');
    assert.match(text, /已建好待办「带豆包去洗澡」/);
    assert.equal(events.filter((e) => e.ev === 'chat.claim').length, 0, '真落库不走更正');
    assert.ok(!events.some((e) => e.ev === 'loop.round'), '无 loop.round（没调模型）');
  }
  // 重复：如实说已有、不新建
  {
    const events = []; const emit = (ev, data) => events.push({ ev, data });
    const reply = mkReply();
    reply.toolContext.runWorkAction = async () => ({ ok: true, duplicate: true, task: { id: 'task-g1', title: '带豆包去洗澡' }, receiptText: '这条待办已经在任务页里了：「带豆包去洗澡」——没有重复建。', events: [] });
    const out = await generateReply({ actor: 'u1', reply, signal: new AbortController().signal, emit });
    assert.equal(out.ok, true); assert.equal(out.work.duplicate, true); assert.equal(out.work.taskId, 'task-g1');
    assert.deepEqual(out.tools, []);
    const text = events.filter((e) => e.ev === 'message.delta').map((e) => e.data.delta).join('');
    assert.match(text, /已经在任务页里了/); assert.equal(events.filter((e) => e.ev === 'tool.started').length, 0);
    assert.equal(events.filter((e) => e.ev === 'chat.claim').length, 0);
  }
  // 失败：诚实文案，不追加「已记好」更正、不假称
  {
    const events = []; const emit = (ev, data) => events.push({ ev, data });
    const reply = mkReply();
    reply.toolContext.runWorkAction = async () => ({ ok: false, code: 'task.queue_capacity_exceeded', message: '这条待办没记上：任务队列已满。要我现在再试一次吗？' });
    const out = await generateReply({ actor: 'u1', reply, signal: new AbortController().signal, emit });
    assert.equal(out.ok, true); assert.equal(out.work.ok, false);
    const text = events.filter((e) => e.ev === 'message.delta').map((e) => e.data.delta).join('');
    assert.match(text, /没记上/); assert.match(text, /再试一次/);
    assert.ok(!/已建好|已记好|记进待办/.test(text), '失败不出现假完成措辞');
    assert.equal(events.filter((e) => e.ev === 'chat.claim').length, 0);
  }
});

// ── 第六轮 P1-2（2026-12-15）：边界锁定（只加断言，不改既有期望；不扩大确定性范围）──────────────
const mkRuleReply = (text, h) => prepareReply({
  history: h || [{ role: 'user', content: text }],
  workMeta: { actor: 'u1', turnId: 't-boundary', conversationId: '76' },
  toolContext: { runWorkAction: async () => ({ ok: true, receiptText: 'stub' }) },
});

test('R1 边界：裸提醒仍走 event（不是 rule task；deterministicTaskEligible 不扩大）', () => {
  for (const text of ['明天8点半提醒我上课', '提醒我明天8点半上课']) {
    assert.equal(deterministicTaskEligible(text), false, '裸提醒不在确定性待办范围：' + text);
    const r = mkRuleReply(text);
    assert.equal(r.intent.intent, 'event', text + ' 仍应是 event');
    assert.equal(r.intent.reasonCode, 'ak7-event-reminder', text + ' 仍走 event 规则路由');
    assert.equal(r.workAction && r.workAction.kind, 'event', text + ' → workAction.kind=event');
    assert.notEqual(r.workAction && r.workAction.kind, 'task', '裸提醒不得被当成待办确定性建任务');
    assert.equal(r.tools, undefined, 'event 规则分支不把工具集给模型');
    assert.equal(r.model.requestMode, 'rule');
  }
});

test('R1 边界：复合/条件句不走确定性（交模型工具链，不抢跑）', () => {
  const compound = ['帮我查一下明天的天气，如果下雨就提醒我带伞', '查一下天气，如果明天有雨就提醒我带伞', '先帮我记一下，等我查完天气再提醒我带伞'];
  for (const text of compound) {
    assert.equal(deterministicTaskEligible(text), false, '复合/条件句不进入确定性待办：' + text);
    const r = mkRuleReply(text);
    assert.equal(r.workAction, undefined, '复合/条件句不产生 workAction：' + text);
    assert.equal(r.model.requestMode !== 'rule', true, '复合/条件句仍走模型路径：' + text);
    assert.ok(Array.isArray(r.tools) && r.tools.length > 0, '复合/条件句保留模型工具集：' + text);
  }
  // 纯查天气是普通请求（chat/工具），同样不是确定性待办
  assert.equal(deterministicTaskEligible('帮我查一下明天天气'), false);
  const weather = mkRuleReply('帮我查一下明天天气');
  assert.equal(weather.workAction, undefined);
  assert.notEqual(weather.intent.reasonCode, 'ak7-task-explicit');
});

test('R1 边界：否定/引用/转述不误判 taskUnbackedClaim，真实声称仍命中（guard 不削弱）', () => {
  for (const t of ['没有记进待办', '并没有记进待办', '没有把这件事记进待办', '我没有说已经记进待办里了', '我不能说『已经记进待办里了』', '“已经记进待办里了”只是引用', '「已经建好待办」只是示例', '你记进待办里了吗？', '还没建好，稍后再试。']) {
    assert.equal(taskUnbackedClaim(t), null, '否定/引用/转述不应命中：' + t);
  }
  for (const t of ['已经记进待办里了', '已建好待办「交报销单」。', '记好了，去任务页看吧。', '已帮你记好了。']) {
    assert.ok(taskUnbackedClaim(t), '真实完成声称仍应命中：' + t);
  }
});

test('R1 边界：「帮我记一件事。」仍 chat 非确定性；明说记住/帮我记一下（喜欢猫）仍 memory', () => {
  for (const text of ['帮我记一件事。', '帮我记一件事']) {
    assert.equal(deterministicTaskEligible(text), false, '泛指「记一件事」不是显式待办：' + text);
    const r = mkRuleReply(text);
    assert.equal(r.intent.intent, 'chat', text + ' 仍应是 chat');
    assert.equal(r.intent.reasonCode, 'ak7-chat-fallback');
    assert.equal(r.workAction, undefined, text + ' 不产生 workAction');
    assert.notEqual(r.model.requestMode, 'rule', text + ' 仍走模型路径');
    assert.ok(Array.isArray(r.tools) && r.tools.length > 0);
  }
  for (const text of ['记住：我喜欢猫', '帮我记一下，我喜欢猫']) {
    const r = mkRuleReply(text);
    assert.equal(r.intent.intent, 'memory', text + ' 仍应是 memory');
    assert.equal(r.intent.reasonCode, 'ak7-memory-statement');
    assert.equal(r.workAction, undefined, text + ' 不被待办接管');
    assert.notEqual(r.model.requestMode, 'rule', text + ' 仍走模型路径');
    assert.ok(Array.isArray(r.tools) && r.tools.length > 0);
  }
});

test('R1 跨会话同句策略（强化）：同会话+同规范化标题+未关闭=幂等；不同会话各建；已取消/已关闭不挡', async () => {
  const rows = [];
  const calls = [];
  let activeConv = 'conv-a';
  const createTask = async (input) => {
    calls.push({ ...input, conversationId: activeConv });
    const task = { id: 'task-x' + (rows.length + 1), title: input.title, conversationId: activeConv, status: 'succeeded', disposition: 'pending' };
    rows.push(task);
    return { ok: true, task };
  };
  const run = (conversationId, turnId) => {
    activeConv = conversationId;
    return performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId, turnId, createTask, listTasksFn: () => rows });
  };
  const a1 = await run('conv-a', 'a1');
  assert.equal(a1.duplicate, false); assert.equal(a1.ok, true); assert.equal(calls.length, 1);
  const a2 = await run('conv-a', 'a2');
  assert.equal(a2.duplicate, true, '同会话同规范化标题且未关闭 → 幂等已有'); assert.equal(calls.length, 1);
  assert.match(a2.receiptText, /已经在任务页里了/);
  const b1 = await run('conv-b', 'b1');
  assert.equal(b1.duplicate, false, '不同会话同句可各建一条（fresh 对照/新会话正常）'); assert.equal(calls.length, 2);
  assert.notEqual(a1.task.id, b1.task.id);
  const a3 = await run('conv-a', 'a3');
  const b2 = await run('conv-b', 'b2');
  assert.equal(a3.duplicate, true); assert.equal(b2.duplicate, true); assert.equal(calls.length, 2, '各自会话重复询问都不再建');

  // 同会话已有同标题但已关闭/已取消 → 不挡新建
  for (const disposition of ['done', 'completed', 'cancelled', 'canceled']) {
    const reopened = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', turnId: 'r-' + disposition, createTask: async (input) => { calls.push(input); return { ok: true, task: { id: 'task-re-' + disposition, title: input.title } }; }, listTasksFn: () => [{ id: 'old', title: '把报销单交给财务', conversationId: '76', status: 'succeeded', disposition }] });
    assert.equal(reopened.duplicate, false, disposition + ' 不挡新建');
  }
  // 同会话不同标题 → 不误幂等；同规范化标题（尾标点/空白差异）→ 幂等
  const before = calls.length;
  const otherTitle = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：买牛奶', nowMs: NOW, conversationId: '76', turnId: 'other-title', createTask, listTasksFn: () => [{ id: 'o', title: '把报销单交给财务', conversationId: '76', status: 'succeeded', disposition: 'pending' }] });
  assert.equal(otherTitle.duplicate, false); assert.equal(calls.length, before + 1);
  const normalized = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: '76', turnId: 'norm', createTask, listTasksFn: () => [{ id: 'n', title: '把报销单交给财务。', conversationId: '76', status: 'succeeded', disposition: 'pending' }] });
  assert.equal(normalized.duplicate, true, '同规范化标题（尾标点）算已有'); assert.equal(calls.length, before + 1);
  // 同标题在不同会话（仅另一会话有未关闭）→ 本会话可建
  const crossAgain = await performDeterministicChatTask({ actor: 'u1', text: '帮我记一件待办：周五前把报销单交给财务', nowMs: NOW, conversationId: 'conv-c', turnId: 'c1', createTask, listTasksFn: () => [{ id: 'a-only', title: '把报销单交给财务', conversationId: 'conv-a', status: 'succeeded', disposition: 'pending' }] });
  assert.equal(crossAgain.duplicate, false, '其他会话的未关闭同标题不挡本会话新建'); assert.equal(calls.length, before + 2);
});

test('R1 回退：TOMORROW_CHAT_TASK_RULE=0 显式待办回退模型工具路径，guard 仍生效', () => {
  const prev = process.env.TOMORROW_CHAT_TASK_RULE;
  try {
    process.env.TOMORROW_CHAT_TASK_RULE = '0';
    assert.equal(taskRuleEnabled(), false);
    const r = mkRuleReply('帮我记一件待办：周五前把报销单交给财务');
    assert.equal(r.intent.intent, 'task'); assert.equal(r.intent.reasonCode, 'ak7-task-explicit');
    assert.equal(r.workAction, undefined, 'flag=0 不由聊天层确定性建任务');
    assert.equal(r.model.requestMode !== 'rule', true, 'flag=0 回退模型路径');
    assert.ok(Array.isArray(r.tools) && r.tools.length > 0, 'flag=0 模型可用 task_create 等工具');
    // guard 不依赖该开关：模型仍空口声称时最终防线照常识别
    assert.equal(taskUnbackedClaim('已经记进待办里了'), '已经记进待办里了');
    assert.ok(taskUnbackedClaim('已建好待办「交报销单」。'));
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_CHAT_TASK_RULE; else process.env.TOMORROW_CHAT_TASK_RULE = prev;
  }
});
