// work-receipts-real-tools.test.mjs —— task-116 真实链路回归（补 work-receipts.test 只人工 push payload 的假覆盖）
// 真实走：beginChat → generateReply(runTools) → executeTool → createEventFromTool/createRoutineFromTool → 落库 →
// event.created/reminder.created/routine.created → createReceiptCollector → assistant.receipts → 历史回读/下一轮系统执行记录。
// 以及：agent_commitment / auto 成功落库的 memory.updated 是否随本轮 assistant.receipts 持久化、下一轮可核实；
// 候选待确认不是已存事实（不得误发持久回执）；explicit 记忆语义保持不变。
// 隔离：全部存储/产物目录在 os.tmpdir()；真实模型门禁开但 fetch 全部被本地 mock 接管（DEEPSEEK_BASE_URL=provider.invalid，
// 不外呼、不读 .env、不打印密钥）。真实工具/存储/回执/历史链路不打桩，只有模型输出由 mock 指定。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-receipts-tools-'));
for (const sub of ['store', 'legacy', 'artifacts']) fs.mkdirSync(path.join(dir, sub), { recursive: true });

const TEST_ENV = {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_EXTRACT_PATH: path.join(dir, 'extract-pending.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  TOMORROW_ROUTINES_PATH: path.join(dir, 'routines.json'),
  TOMORROW_MEMORY_FILES_PATH: path.join(dir, 'memory-files.json'),
  TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dir, 'work-notifications.json'),
  TOMORROW_WORK_ARTIFACTS_PATH: path.join(dir, 'work-artifacts.json'),
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  GENERATE_ARTIFACTS_DIR: path.join(dir, 'artifacts'),
  P5_SESSION_SECRET: 'work-receipts-real-tools-secret',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_SESSION: '1',
  TOMORROW_DEMO_ACTOR: 'demo-operator',
  TOMORROW_CALENDAR_EVENTS: '1',
  TOMORROW_MEMORY_TOPICS: '0',
  TOMORROW_MEMORY_CHANGES: '0',
  TOMORROW_MEMORY_MERGE: '0',
  TOMORROW_MEMORY_SUPERSEDE: '0',
  TOMORROW_MEMORY_GLOSS: '0',
  TOMORROW_MEMORY_STEWARD: '0',
  TOMORROW_SIDE_MEMORY: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_RUNTIME_V1: '0',
  TOMORROW_MEMORY_TOOLS: '0',
  TOMORROW_CALC_TOOLS: '0',
  TOMORROW_CHAT_TOOL_LOOP: '0',
  TOMORROW_CHAT_NATIVE_STREAM: '0',
  TOMORROW_CHAT_RATE_MAX: '1000',
  TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '1',
  DEEPSEEK_API_KEY: 'sk-real-tools-test-stub',
  DEEPSEEK_BASE_URL: 'https://provider.invalid',
};
for (const key of ['TOMORROW_MEMORY_AUTO_COMMIT', 'TOMORROW_EXTRACT_MODEL', 'TOMORROW_EXTRACT_AUTO_APPLY', 'TOMORROW_HABITS',
  'DASHSCOPE_API_KEY', 'VOLC_TTS_APP_ID', 'VOLC_TTS_ACCESS_TOKEN', 'PUSH_VAPID_PRIVATE', 'PUSH_VAPID_PUBLIC']) delete process.env[key];
Object.assign(process.env, TEST_ENV);

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { beginChat } = await imp('server/tomorrow/application/chat.js');
const workActions = await imp('server/tomorrow/application/workActions.js');
const scheduleEvents = await imp('server/tomorrow/application/scheduleEvents.js');
const eventContract = await imp('server/tomorrow/calendar/eventContract.js');
const routines = await imp('server/tomorrow/routines/service.js');
const memory = await imp('server/tomorrow/memory.js');
const { createMessageStore } = await imp('server/tomorrow/messageStore.js');
const { receiptStatusNote } = await imp('server/tomorrow/chat/receiptStatus.js');
const { listPending } = await imp('server/tomorrow/extractStore.js');
const { issueSession } = await imp('server/p5/auth.js');
const messagesRoute = await imp('app/api/tomorrow/messages/route.js');

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const FUT = iso(NOW + 26 * 3600e3);

// ---- 本地 mock 模型：真实 LLM 门禁开、BASE 指向 provider.invalid；只替换模型输出，不替换工具/存储/回执 ----
let scenario = { toolCalls: [], decisionText: '', finalText: '好的。', extract: null };
const requests = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  let body = {};
  try { body = JSON.parse(options.body || '{}'); } catch {}
  const system = String(((body.messages || []).find((m) => m && m.role === 'system') || {}).content || '');
  const isExtract = !!body.response_format && /抽取值得长期记住的信息/.test(system);
  const isDecision = body.stream !== true && Array.isArray(body.tools) && body.tools.length > 0;
  const isFollowUp = body.stream === true;
  requests.push({ url: String(url), decision: isDecision, stream: isFollowUp, extract: isExtract, system, body });
  if (isExtract) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ memories: scenario.extract || [] }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
  }
  if (isDecision) {
    const calls = Array.isArray(scenario.toolCalls) ? scenario.toolCalls : [];
    return Response.json({
      choices: [{ message: { role: 'assistant', content: calls.length ? '' : String(scenario.decisionText || ''), tool_calls: calls }, finish_reason: calls.length ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
  }
  if (isFollowUp) {
    const text = String(scenario.finalText || '好的。');
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n' + 'data: [DONE]\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  // 其它后台记忆维护/画像请求：给空结构，避免真实外呼；不参与断言。
  return Response.json({ choices: [{ message: { content: JSON.stringify({ memories: [], updates: [], facts: [], summary: '', sensitive: {}, outdated: [] }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
};

function toolContext(actor, conversationId, turnId) {
  const context = { conversationId, turnId, sourceConversationId: conversationId, sourceTurnId: turnId };
  return {
    createEvent: (input) => workActions.createEventFromTool({ actor, input, context }),
    createRoutine: (input) => workActions.createRoutineFromTool({ actor, input, context }),
  };
}

async function runTurn(actor, conversationId, turnId, text, nextScenario, { noTools = false } = {}) {
  scenario = { toolCalls: [], decisionText: '', finalText: '好的。', extract: null, ...nextScenario };
  requests.length = 0;
  const events = [];
  const turn = beginChat({ actor, conversationId, turnId, text, signal: new AbortController().signal, noTools }, toolContext(actor, conversationId, turnId));
  assert.equal(turn.ok, true, 'beginChat: ' + JSON.stringify(turn));
  await turn.run((event, data) => events.push({ event, data }));
  const taken = requests.slice();
  const store = createMessageStore();
  const page = store.list({ actor, conversationId, limit: 50 });
  assert.equal(page.ok, true, 'list 回读: ' + JSON.stringify(page));
  const assistant = page.items.find((m) => m.id === 'assistant-' + turnId);
  const user = page.items.find((m) => m.id === 'user-' + turnId);
  return { turnId, events, assistant, user, requests: taken };
}

// 取本轮之后「下一轮」模型请求里给模型看的历史（含系统执行记录/注入记忆）。
const decisionMessagesText = (requestsList) => {
  const decision = requestsList.filter((r) => r.decision).at(-1);
  assert.ok(decision, '应有一次带 tools 的模型决策请求');
  return (decision.body.messages || []).map((m) => String((m && m.content) || '')).join('\n');
};

test.after(() => {
  globalThis.fetch = originalFetch;
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('eventContract：end 缺省/null/空串为可选（null end），显式非法/早于 start 仍拒', () => {
  const start = '2026-12-20T09:00:00+08:00';
  const end = '2026-12-20T10:00:00+08:00';
  for (const body of [
    { title: '无 end', start },
    { title: 'end null', start, end: null },
    { title: 'end 空串', start, end: '' },
    { title: 'end 空白', start, end: '   ' },
    { title: 'endAt null', start, endAt: null },
    { title: 'endAt 空串', start, endAt: '' },
  ]) {
    const r = eventContract.normalizeEventInput(body);
    assert.equal(r.ok, true, JSON.stringify(body) + ' → ' + JSON.stringify(r));
    assert.equal(r.value.end, null, JSON.stringify(body) + ' end 应为 null');
    assert.equal(r.value.endMs, null);
  }
  const valid = eventContract.normalizeEventInput({ title: '带 end', start, end });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.end, new Date(Date.parse(end)).toISOString());
  // end 空但 endAt 显式非法：仍拒绝（只对显式非法值拒）
  assert.equal(eventContract.normalizeEventInput({ title: 'bad endAt', start, end: null, endAt: 'not-a-time' }).ok, false);
  for (const bad of ['not-a-time', '2026-13-40T10:00:00+08:00', 123, true, {}, ['x'], '2026-12-20T08:00:00+08:00']) {
    const r = eventContract.normalizeEventInput({ title: '非法 end', start, end: bad });
    assert.equal(r.ok, false, '显式非法 end 应拒: ' + JSON.stringify(bad));
  }
  // 上层 create 路径：end:null / 空串 可建（end=null），非法 end 仍 400；不破坏规则/日历契约。
  const actor = 'contract-end-owner';
  const a = scheduleEvents.createEventFor(actor, { title: '空 end 可建', start, end: null });
  assert.equal(a.status, 201, JSON.stringify(a));
  assert.equal(a.body.event.end, null);
  const b = scheduleEvents.createEventFor(actor, { title: '空串 end 可建', start, end: '  ' });
  assert.equal(b.status, 201, JSON.stringify(b));
  assert.equal(b.body.event.end, null);
  const c = scheduleEvents.createEventFor(actor, { title: '非法 end 必拒', start, end: 'not-a-time' });
  assert.equal(c.status, 400);
  assert.match(c.body.message, /end/);
  assert.equal(scheduleEvents.listEventsFor(actor, { limit: 50 }).body.items.filter((e) => e.title === '非法 end 必拒').length, 0);
});

test('真实工具路径 event_create：不传 end → 成功落库 + event.created/reminder.created + receipts 持久化 + 下一轮系统执行记录可核实；重复幂等', async () => {
  const actor = 'real-tool-event-owner';
  const conv = 'tool-event-conv';
  const start = iso(NOW + 30 * 3600e3);
  const args = { title: '跟设计组过方案', start, reminders: [{ minutesBefore: 15 }] }; // 模型 schema 里 end 可选：故意不传
  const first = await runTurn(actor, conv, 'tool-event-1', '后天下午两点跟设计组过方案，帮我记到日历里', {
    toolCalls: [{ id: 'call_event_1', type: 'function', function: { name: 'event_create', arguments: JSON.stringify(args) } }],
    finalText: '已记到日程，提前 15 分钟提醒你。',
  });
  assert.ok(first.events.some((e) => e.event === 'tool.started' && e.data.tool === 'event_create'));
  const toolResult = first.events.find((e) => e.event === 'tool.result' && e.data.tool === 'event_create');
  assert.ok(toolResult && toolResult.data.ok === true, 'event_create 工具应执行成功（end 可选）: ' + JSON.stringify(toolResult));
  const created = first.events.find((e) => e.event === 'event.created');
  assert.ok(created, '真实 runTools 必须发 event.created；实际事件: ' + first.events.map((e) => e.event).join(','));
  const ev = created.data.event;
  assert.equal(ev.title, '跟设计组过方案');
  assert.equal(ev.end, null, '未传 end → 不设结束时间（null），不是报错');
  assert.deepEqual(ev.reminders, [15]);
  assert.equal(typeof ev.id, 'string');
  const rem = first.events.find((e) => e.event === 'reminder.created');
  assert.ok(rem, '带 reminders 的工具事件需补 reminder.created');
  assert.equal(rem.data.eventId, ev.id);
  assert.equal(rem.data.minutesBefore, 15);
  assert.equal(Date.parse(rem.data.fireAt), Date.parse(ev.start) - 15 * 60000);
  // 真落库（同一 owner 列表可查）且未重复
  const stored = scheduleEvents.listEventsFor(actor, { limit: 100 }).body.items.filter((e) => e.id === ev.id);
  assert.equal(stored.length, 1, '事件真落库且只有一条');
  assert.equal(stored[0].end, null);
  assert.deepEqual(stored[0].reminders, [15]);
  // receipt 随 assistant 落库；重新打开 messageStore 仍可读回（刷新/历史重建）
  assert.ok(first.assistant, 'assistant 消息已落库');
  assert.deepEqual(first.assistant.receipts, [
    { kind: 'event', eventId: ev.id, title: '跟设计组过方案', start: ev.start, allDay: false },
    { kind: 'reminder', eventId: ev.id, title: '跟设计组过方案', minutesBefore: 15, fireAt: rem.data.fireAt },
  ]);
  const reopened = createMessageStore().list({ actor, conversationId: conv, limit: 50 }).items.find((m) => m.id === 'assistant-tool-event-1');
  assert.deepEqual(reopened.receipts, first.assistant.receipts, '重开 store（刷新）回执仍在');
  assert.equal(first.user.receipts, undefined, 'user 消息不写 receipts');
  const note = receiptStatusNote(actor, reopened.receipts, { nowMs: NOW });
  assert.match(note, /系统执行记录/);
  assert.match(note, /提醒「跟设计组过方案」已经建好/);
  assert.match(note, /记录还在/);

  // 幂等：同 title+start 再调一次 event_create → 不新建、不再发 event.created/回执（已有实体不是本轮新建）
  const dup = await runTurn(actor, conv, 'tool-event-dup', '再记一遍后天下午两点跟设计组过方案', {
    toolCalls: [{ id: 'call_event_dup', type: 'function', function: { name: 'event_create', arguments: JSON.stringify(args) } }],
    finalText: '这条已经在日程里了。',
  });
  const dupTool = dup.events.find((e) => e.event === 'tool.result' && e.data.tool === 'event_create');
  assert.ok(dupTool && dupTool.data.ok === true, '重复调用仍幂等成功: ' + JSON.stringify(dupTool));
  assert.equal(dup.events.some((e) => e.event === 'event.created'), false, '幂等命中不重复发 event.created');
  assert.equal(dup.events.some((e) => e.event === 'reminder.created'), false);
  assert.equal(dup.assistant.receipts, undefined, '幂等命中不产生新的持久回执（与规则链 duplicate 口径一致）');
  assert.equal(scheduleEvents.listEventsFor(actor, { limit: 100 }).body.items.filter((e) => e.title === args.title && Date.parse(e.start) === Date.parse(start)).length, 1, '仍只有一条事件');

  // 下一轮：历史副本带系统执行记录（模型可核实上一轮真实建过），且 SSE/历史显示同一事件 id
  const next = await runTurn(actor, conv, 'tool-event-next', '刚才那个安排记好了吗？', { toolCalls: [], decisionText: '记好了，日程里能看到。' });
  assert.equal(next.events.some((e) => e.event === 'event.created'), false, '下一轮不重发旧事件');
  const modelHistory = decisionMessagesText(next.requests);
  assert.match(modelHistory, /系统执行记录（只给你看，不是他说的）/);
  assert.match(modelHistory, /提醒「跟设计组过方案」已经建好/);
  assert.match(modelHistory, /记录还在/);
});

test('真实工具路径 event_create：显式合法 end 落库带 end；显式非法 end/早于 start 被拒且不落库、不发回执', async () => {
  const actor = 'real-tool-event-end-owner';
  const conv = 'tool-event-end-conv';
  const start = iso(NOW + 32 * 3600e3);
  const end = iso(NOW + 33 * 3600e3);
  const ok = await runTurn(actor, conv, 'tool-event-end-1', '后天下午两点跟设计组过方案，四十分钟结束', {
    toolCalls: [{ id: 'call_event_end', type: 'function', function: { name: 'event_create', arguments: JSON.stringify({ title: '带结束的评审', start, end }) } }],
    finalText: '已记到日程。',
  });
  const evCreated = ok.events.find((e) => e.event === 'event.created');
  assert.ok(evCreated, '合法 end 应发 event.created');
  assert.equal(evCreated.data.event.end, end);
  assert.equal(evCreated.data.event.reminders.length, 0);
  assert.equal(ok.events.some((e) => e.event === 'reminder.created'), false);
  assert.deepEqual(ok.assistant.receipts, [{ kind: 'event', eventId: evCreated.data.event.id, title: '带结束的评审', start: evCreated.data.event.start, end, allDay: false }]);
  const stored = scheduleEvents.listEventsFor(actor, { limit: 100 }).body.items.find((e) => e.id === evCreated.data.event.id);
  assert.ok(stored && stored.end === end, 'end 真落库');

  for (const [i, badEnd] of ['not-a-time', iso(NOW + 31 * 3600e3), 12345].entries()) {
    const title = '非法结束的评审-' + i;
    const bad = await runTurn(actor, conv, 'tool-event-bad-' + i, '后天下午两点记一个安排', {
      toolCalls: [{ id: 'call_event_bad_' + i, type: 'function', function: { name: 'event_create', arguments: JSON.stringify({ title, start, end: badEnd }) } }],
      finalText: '结束时间不对，没记上。',
    });
    const tr = bad.events.find((e) => e.event === 'tool.result' && e.data.tool === 'event_create');
    assert.ok(tr && tr.data.ok === false, '非法 end 必须失败: ' + JSON.stringify(badEnd));
    assert.equal(bad.events.some((e) => e.event === 'event.created'), false, '失败不发 event.created');
    assert.equal(bad.assistant.receipts, undefined, '失败不产生 receipts');
    assert.equal(scheduleEvents.listEventsFor(actor, { limit: 100 }).body.items.some((e) => e.title === title), false, '失败不落库');
  }
});

test('真实工具路径 routine_create：routine.created + receipts 持久化 + 下一轮系统执行记录可核实；重复设置幂等', async () => {
  const actor = 'real-tool-routine-owner';
  const conv = 'tool-routine-conv';
  const args = { title: '背单词', schedule: { type: 'daily', at: '08:30' }, action: { type: 'message', text: '背单词提醒' } };
  const first = await runTurn(actor, conv, 'tool-routine-1', '帮我把早上背单词这件事排进日常', {
    toolCalls: [{ id: 'call_routine_1', type: 'function', function: { name: 'routine_create', arguments: JSON.stringify(args) } }],
    finalText: '已建好每天八点半的背单词例程。',
  });
  const tr = first.events.find((e) => e.event === 'tool.result' && e.data.tool === 'routine_create');
  assert.ok(tr && tr.data.ok === true, 'routine_create 应成功: ' + JSON.stringify(tr));
  const created = first.events.find((e) => e.event === 'routine.created');
  assert.ok(created, '真实 runTools 必须发 routine.created；实际: ' + first.events.map((e) => e.event).join(','));
  const rt = created.data.routine;
  assert.equal(rt.title, '背单词');
  assert.deepEqual(rt.schedule, { type: 'daily', at: '08:30' });
  assert.equal(typeof rt.id, 'string');
  const stored = routines.listRoutines(actor).body.items.filter((r) => r.id === rt.id);
  assert.equal(stored.length, 1, '例程真落库且只有一条');
  assert.deepEqual(first.assistant.receipts, [{ kind: 'routine', routineId: rt.id, title: '背单词', schedule: { type: 'daily', at: '08:30' } }]);
  const reopened = createMessageStore().list({ actor, conversationId: conv, limit: 50 }).items.find((m) => m.id === 'assistant-tool-routine-1');
  assert.deepEqual(reopened.receipts, first.assistant.receipts, '刷新后 routine 回执仍在');
  assert.match(receiptStatusNote(actor, reopened.receipts, { nowMs: NOW }), /定时任务「背单词」当时已经建好（有系统回执）/);

  // 重复设置：不新建、不重复发 routine.created/回执
  const dup = await runTurn(actor, conv, 'tool-routine-dup', '帮我把早上背单词这件事排进日常', {
    toolCalls: [{ id: 'call_routine_dup', type: 'function', function: { name: 'routine_create', arguments: JSON.stringify(args) } }],
    finalText: '这个例程已经在例程里了。',
  });
  const dupTool = dup.events.find((e) => e.event === 'tool.result' && e.data.tool === 'routine_create');
  assert.ok(dupTool && dupTool.data.ok === true, '重复调用仍幂等成功: ' + JSON.stringify(dupTool));
  assert.equal(dup.events.some((e) => e.event === 'routine.created'), false, '幂等命中不重复发 routine.created');
  assert.equal(dup.assistant.receipts, undefined);
  assert.equal(routines.listRoutines(actor).body.items.filter((r) => r.title === args.title && JSON.stringify(r.schedule) === JSON.stringify(args.schedule)).length, 1, '例程仍只有一条');

  // 下一轮系统执行记录可核实
  const next = await runTurn(actor, conv, 'tool-routine-next', '刚才那个例程建好了吗？', { toolCalls: [], decisionText: '建好了，例程里能看到。' });
  const modelHistory = decisionMessagesText(next.requests);
  assert.match(modelHistory, /系统执行记录（只给你看，不是他说的）/);
  assert.match(modelHistory, /定时任务「背单词」当时已经建好（有系统回执）/);
});

test('真实对话 explicit 记忆：保留原回执形状（无 via）与 explicit 语义；auto/commitment 才带 via', async () => {
  const actor = 'real-explicit-owner';
  const conv = 'explicit-conv';
  delete process.env.TOMORROW_MEMORY_AUTO_COMMIT;
  delete process.env.TOMORROW_EXTRACT_MODEL;
  const r = await runTurn(actor, conv, 'explicit-1', '记一下：我对花生过敏', { toolCalls: [], decisionText: '好的，记下了。' });
  const mu = r.events.find((e) => e.event === 'memory.updated');
  assert.ok(mu && mu.data.via === 'explicit', 'explicit memory.updated 仍在 turn.started 前发');
  assert.ok(r.events.findIndex((e) => e.event === 'memory.updated') < r.events.findIndex((e) => e.event === 'turn.started'));
  assert.equal(r.assistant.receipts.length, 1);
  const rec = r.assistant.receipts[0];
  assert.deepEqual(Object.keys(rec).sort(), ['factId', 'kind', 'op', 'text'], 'explicit 回执字段集保持原样（不带 via）');
  assert.equal(rec.kind, 'memory');
  assert.equal(rec.text, '我对花生过敏');
  assert.equal(rec.op, 'create');
  assert.equal(rec.factId, mu.data.items[0].factId);
  const facts = memory.createMemoryStore().list({ actor, scope: 'global' }).items;
  assert.deepEqual(facts.map((f) => f.factId), [rec.factId]);
  assert.match(receiptStatusNote(actor, r.assistant.receipts, { nowMs: NOW }), /记忆当时已经写入（有系统回执）/);
});

test('真实对话 agent_commitment：成功落库后 memory.updated 在 turn.completed 后发，且回执落库、下一轮系统执行记录与【关于我自己】可核实', async () => {
  const actor = 'real-commit-owner';
  const conv = 'commit-conv';
  delete process.env.TOMORROW_MEMORY_AUTO_COMMIT;
  delete process.env.TOMORROW_EXTRACT_MODEL;
  const r = await runTurn(actor, conv, 'commit-1', '以后回答简短点，别啰嗦', { toolCalls: [], decisionText: '好，以后先给结论，短说。' });
  const completedIdx = r.events.findIndex((e) => e.event === 'turn.completed');
  const muIdx = r.events.findIndex((e) => e.event === 'memory.updated' && e.data.via === 'agent_commitment');
  assert.ok(completedIdx >= 0 && muIdx > completedIdx, 'live SSE 顺序保持：memory.updated(via=agent_commitment) 在 turn.completed 之后');
  const item = r.events[muIdx].data.items[0];
  assert.equal(item.text, '我答应过：以后先给结论，短说');
  assert.equal(item.op, 'create');
  // 真实落库（subject=agent）
  const facts = memory.createMemoryStore().list({ actor, scope: 'global' }).items;
  const fact = facts.find((f) => f.factId === item.factId);
  assert.ok(fact, 'agent_commitment 事实真落库');
  assert.equal(fact.subject, 'agent');
  assert.equal(fact.source, '对话 · 我答应的');
  // 回执随 assistant 落库；重开 store（刷新）后回执仍在，factId 可用于撤销/核对
  assert.deepEqual(r.assistant.receipts, [{ kind: 'memory', factId: item.factId, text: item.text, op: 'create', via: 'agent_commitment' }]);
  const reopened = createMessageStore().list({ actor, conversationId: conv, limit: 50 }).items.find((m) => m.id === 'assistant-commit-1');
  assert.deepEqual(reopened.receipts, r.assistant.receipts, '刷新后 commitment 回执仍在');
  assert.equal(reopened.receipts[0].factId, fact.factId, '回执 factId 指回真实落库事实（撤销锚点）');
  const note = receiptStatusNote(actor, reopened.receipts, { nowMs: NOW });
  assert.match(note, /系统已写入记忆（我答应过的做法，有系统回执）/);
  assert.doesNotMatch(note, /以后先给结论/, '系统执行记录不复述记忆原文');

  // 下一轮：历史副本带系统执行记录 + 【关于我自己】里带承诺事实（模型可核实，不会当成编的）
  const next = await runTurn(actor, conv, 'commit-next', '你以后会怎么回答我？', { toolCalls: [], decisionText: '以后先给结论。' });
  const modelHistory = decisionMessagesText(next.requests);
  assert.match(modelHistory, /系统执行记录（只给你看，不是他说的）/);
  assert.match(modelHistory, /系统已写入记忆（我答应过的做法，有系统回执）/);
  assert.match(modelHistory, /【关于我自己】/);
  assert.match(modelHistory, /我答应过：以后先给结论，短说/);

  // 撤销：用回执 factId 找到当前事实并移除（CAS），移除后不再在当前记忆里；历史回执仍保留（仅作历史凭据）。
  const mem = memory.createMemoryStore();
  const removed = mem.remove(actor, fact.factId, fact.version);
  assert.equal(removed.ok, true, 'memory.remove 撤销成功: ' + JSON.stringify(removed));
  assert.equal(memory.createMemoryStore().list({ actor, scope: 'global' }).items.some((f) => f.factId === fact.factId), false, '撤销后当前记忆不再有该事实');
  assert.equal(createMessageStore().list({ actor, conversationId: conv, limit: 50 }).items.find((m) => m.id === 'assistant-commit-1').receipts[0].factId, fact.factId, '历史消息回执保留 factId');
});

test('真实对话 auto 记忆：成功直写项有持久回执（via=auto）且下一轮可核实；候选/待确认项不落回执', async () => {
  const prevAuto = process.env.TOMORROW_MEMORY_AUTO_COMMIT;
  const prevExtract = process.env.TOMORROW_EXTRACT_MODEL;
  process.env.TOMORROW_MEMORY_AUTO_COMMIT = '1';
  process.env.TOMORROW_EXTRACT_MODEL = '1';
  try {
    // ① 真实 auto 落库：明说记住（explicit 先存「我喜欢弹吉他」），模型抽取额外得到「用户会弹吉他」→ 非 duplicate、非 known → 自动直写。
    //    （这就是 chat.js 里 via:'auto' 分支的真实可达路径；只把模型抽取结果由本地 mock 指定，存储/抽取判定/回执全真实。）
    const actor = 'real-auto-owner';
    const conv = 'auto-conv';
    const r = await runTurn(actor, conv, 'auto-1', '你要记得我喜欢弹吉他', {
      toolCalls: [],
      decisionText: '好的，记下了。',
      extract: [{ content: '用户会弹吉他', subject: 'self', kind: 'fact', basis: 'said', evidence: '我喜欢弹吉他' }],
    });
    const explicitMu = r.events.find((e) => e.event === 'memory.updated' && e.data.via === 'explicit');
    assert.ok(explicitMu, 'explicit 记忆仍先写先发');
    const autoIdx = r.events.findIndex((e) => e.event === 'memory.updated' && e.data.via === 'auto');
    assert.ok(autoIdx > 0, 'auto 记忆成功直写后应发 memory.updated(via=auto)；事件: ' + JSON.stringify(r.events.map((e) => e.event + ':' + (e.data && e.data.via || ''))));
    assert.ok(autoIdx > r.events.findIndex((e) => e.event === 'turn.completed'), 'live 时序：auto memory.updated 仍在 turn.completed 之后');
    const autoItem = r.events[autoIdx].data.items[0];
    assert.equal(autoItem.text, '用户会弹吉他');
    assert.equal(autoItem.op, 'create');
    const facts = memory.createMemoryStore().list({ actor, scope: 'global' }).items;
    assert.ok(facts.some((f) => f.factId === autoItem.factId && f.text === '用户会弹吉他'), 'auto 事实真落库');
    // 持久回执：explicit（原形）+ auto（带 via）
    assert.deepEqual(r.assistant.receipts, [
      { kind: 'memory', factId: explicitMu.data.items[0].factId, text: '我喜欢弹吉他', op: 'create' },
      { kind: 'memory', factId: autoItem.factId, text: '用户会弹吉他', op: 'create', via: 'auto' },
    ]);
    const reopened = createMessageStore().list({ actor, conversationId: conv, limit: 50 }).items.find((m) => m.id === 'assistant-auto-1');
    assert.deepEqual(reopened.receipts, r.assistant.receipts, '刷新后 auto 回执仍在');
    const note = receiptStatusNote(actor, reopened.receipts, { nowMs: NOW });
    assert.match(note, /记忆当时已经写入（有系统回执）/);
    assert.match(note, /系统已写入记忆（自动直写，有系统回执）/);
    assert.equal(note.split('系统已写入记忆（自动直写').length, 2, 'auto 记忆说明只说一次');
    const next = await runTurn(actor, conv, 'auto-next', '你还记得我会什么吗？', { toolCalls: [], decisionText: '记得，你会弹吉他。' });
    const modelHistory = decisionMessagesText(next.requests);
    assert.match(modelHistory, /系统执行记录（只给你看，不是他说的）/);
    assert.match(modelHistory, /系统已写入记忆（自动直写，有系统回执）/);

    // ② 候选/待确认不是已存事实：非明说自述只进待确认，不直写 → 不发 memory.updated，不产生 receipts。
    const candidateActor = 'real-auto-pending-owner';
    const pendingTurn = await runTurn(candidateActor, 'auto-pending-conv', 'auto-pending-1', '我对芒果过敏', {
      toolCalls: [],
      decisionText: '好的。',
      extract: [{ content: '用户对芒果过敏', subject: 'self', kind: 'fact', basis: 'said', evidence: '我对芒果过敏' }],
    });
    assert.equal(pendingTurn.events.some((e) => e.event === 'memory.updated'), false, '候选待确认不得发 memory.updated');
    assert.equal(pendingTurn.assistant.receipts, undefined, '候选待确认不得产生持久记忆回执');
    const pendingFacts = memory.createMemoryStore().list({ actor: candidateActor, scope: 'global' }).items;
    assert.equal(pendingFacts.length, 0, '候选待确认不算已存事实（记忆库为空）');
    assert.ok(listPending(candidateActor).some((p) => /芒果/.test(String(p.text || ''))), '候选确实进了待确认队列');
    // 候选轮下一轮系统执行记录不应声称「已写入记忆」
    assert.equal(receiptStatusNote(candidateActor, pendingTurn.assistant.receipts || [], { nowMs: NOW }), '');
  } finally {
    if (prevAuto === undefined) delete process.env.TOMORROW_MEMORY_AUTO_COMMIT; else process.env.TOMORROW_MEMORY_AUTO_COMMIT = prevAuto;
    if (prevExtract === undefined) delete process.env.TOMORROW_EXTRACT_MODEL; else process.env.TOMORROW_EXTRACT_MODEL = prevExtract;
  }
});

test('历史接口 GET /api/tomorrow/messages：刷新后原样返回工具/承诺/auto 回执（含 factId/via），可重建旧轮；用户消息不带', async () => {
  const url = 'http://localhost/api/tomorrow/messages';
  async function getMessages(actor, conversationId) {
    // 单 owner demo 边界：guardOwner 只认 TOMORROW_DEMO_ACTOR；测试按本轮 actor 临时切到该 owner（GET 同步完成即恢复）。
    const prevDemoActor = process.env.TOMORROW_DEMO_ACTOR;
    process.env.TOMORROW_DEMO_ACTOR = actor;
    let res;
    try {
      res = messagesRoute.GET(new Request(url + '?conversationId=' + encodeURIComponent(conversationId) + '&limit=50', { headers: { 'x-p5-session': issueSession(actor) } }));
    } finally {
      if (prevDemoActor === undefined) delete process.env.TOMORROW_DEMO_ACTOR; else process.env.TOMORROW_DEMO_ACTOR = prevDemoActor;
    }
    assert.equal(res.status, 200, 'GET messages status');
    const body = await res.json();
    assert.equal(body.ok, true);
    return body;
  }
  // 工具事件轮（不传 end 的那条）：刷新后 receipts 与落库时一致
  const evBody = await getMessages('real-tool-event-owner', 'tool-event-conv');
  const evMsg = evBody.items.find((m) => m.id === 'assistant-tool-event-1');
  assert.ok(evMsg && Array.isArray(evMsg.receipts));
  assert.deepEqual(evMsg.receipts.map((r) => r.kind), ['event', 'reminder']);
  assert.equal(evMsg.receipts[0].eventId, evMsg.receipts[1].eventId);
  assert.equal(evBody.items.find((m) => m.id === 'user-tool-event-1').receipts, undefined);
  // 例程轮
  const rtBody = await getMessages('real-tool-routine-owner', 'tool-routine-conv');
  const rtMsg = rtBody.items.find((m) => m.id === 'assistant-tool-routine-1');
  assert.deepEqual(rtMsg && rtMsg.receipts.map((r) => r.kind), ['routine']);
  // 自动记忆 + explicit 轮：两条 memory 回执，auto 带 via/factId
  const autoBody = await getMessages('real-auto-owner', 'auto-conv');
  const autoMsg = autoBody.items.find((m) => m.id === 'assistant-auto-1');
  assert.ok(autoMsg && Array.isArray(autoMsg.receipts));
  assert.deepEqual(autoMsg.receipts.map((r) => r.kind), ['memory', 'memory']);
  assert.equal(autoMsg.receipts[1].via, 'auto');
  assert.ok(autoMsg.receipts[1].factId && autoMsg.receipts[1].text === '用户会弹吉他');
  // 承诺轮：带 via=agent_commitment/factId，历史可重建「记忆已更新」并可定位撤销锚点
  const commitBody = await getMessages('real-commit-owner', 'commit-conv');
  const commitMsg = commitBody.items.find((m) => m.id === 'assistant-commit-1');
  assert.ok(commitMsg && Array.isArray(commitMsg.receipts));
  assert.equal(commitMsg.receipts.length, 1);
  assert.equal(commitMsg.receipts[0].kind, 'memory');
  assert.equal(commitMsg.receipts[0].via, 'agent_commitment');
  assert.ok(commitMsg.receipts[0].factId);
  assert.equal(commitMsg.receipts[0].op, 'create');
});
