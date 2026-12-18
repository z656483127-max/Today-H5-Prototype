// work-receipts.test.mjs —— 2026-12-14 工作域第二轮 P0-4：历史回执可重建（additive）
// 契约：
//   ① 聊天轮里 generateReply emit 的领域事件（event.created / reminder.created / routine.created /
//      artifact.created / memory.updated via explicit|auto|agent_commitment）→ 收集成 receipts 数组，随本轮 assistant 消息落库；
//      user 消息、普通聊天（无领域事件）不写 receipts 字段（既有消息键集不变）。
//   ② GET /api/tomorrow/messages（历史接口）原样返回 receipts（旧消息缺省不报错，不补空数组）。
//   ③ 旧消息（无 receipts 字段）照常可读；JSON 与 SQLite 两种存储都能落库/回读 receipts。
//   ④ 多个回执按事件发生顺序稳定保存（event → reminder）；工具分支 payload 形状（event.created 带
//      reminders / artifact.created 不带 kind）也能得到可用回执（kind2 按模板族反推）。
// 隔离：全部存储/产物目录都在 os.tmpdir() 临时目录，不写仓库 data/、不写生产（C:\todaycap）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-receipts-'));
const OWNER = 'demo-operator';
const NOW_ISO = new Date().toISOString();
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.GENERATE_ARTIFACTS_DIR = path.join(dir, 'artifacts');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_DEMO_ACTOR = OWNER;
process.env.TOMORROW_CALENDAR_EVENTS = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'work-receipts-test-secret';
process.env.TOMORROW_MEMORY_TOPICS = '0';
process.env.TOMORROW_MEMORY_CHANGES = '0';
process.env.REAL_MODEL_ENABLED = '0';
process.env.TOMORROW_EXTRACT_MODEL = '0';
process.env.TOMORROW_RUNTIME_V1 = '0';
delete process.env.TOMORROW_STORE_MESSAGES;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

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
const { beginChat, createReceiptCollector } = await imp('server/tomorrow/application/chat.js');
const workActions = await imp('server/tomorrow/application/workActions.js');
const scheduleEvents = await imp('server/tomorrow/application/scheduleEvents.js');
const routines = await imp('server/tomorrow/routines/service.js');
const memory = await imp('server/tomorrow/memory.js');
const workArtifactStore = await imp('server/tomorrow/workArtifactStore.js');
const { createMessageStore } = await imp('server/tomorrow/messageStore.js');
const { issueSession } = await imp('server/p5/auth.js');
const messagesRoute = await imp('app/api/tomorrow/messages/route.js');

let turnSeq = 0;
// 与 app/api/chat/route.js 注入的 runWorkAction 同形（L2 不直接依赖 L4，执行器由入口注入）。
function workToolContext(actor) {
  return {
    runWorkAction: async ({ kind, text, formatHint = null, conversationId = null, turnId = null, followup = null, eventId = null } = {}) => {
      if (kind === 'taboo') return workActions.applyExplicitTaboo({ actor, text, nowMs: Date.now() });
      if (kind === 'artifact') return workActions.performArtifactFromText({ actor, text, formatHint, nowMs: Date.now() });
      if (kind === 'followup') return workActions.applyFollowupReply({ actor, text, followup, eventId, conversationId: conversationId || 'main', nowMs: Date.now() });
      if (kind === 'past') return workActions.performPast({ actor, text, nowMs: Date.now() });
      return workActions.performWorkAction({ actor, kind, text, nowMs: Date.now(), conversationId, turnId });
    },
  };
}

// 跑一整轮（beginChat → turn.run → 真实落库 → 从 store 读回 assistant 消息）
async function runTurn(actor, text, { turnId, conversationId = 'main' } = {}) {
  const id = turnId || ('rcpt-' + (++turnSeq));
  const events = [];
  const turn = beginChat({ actor, conversationId, turnId: id, text, signal: new AbortController().signal, noTools: true }, workToolContext(actor));
  assert.equal(turn.ok, true, 'beginChat: ' + JSON.stringify(turn));
  await turn.run((event, data) => events.push({ event, data }));
  const store = createMessageStore();
  const page = store.list({ actor, conversationId, limit: 50 });
  assert.equal(page.ok, true, 'list 读回: ' + JSON.stringify(page));
  const assistant = page.items.find((m) => m.id === 'assistant-' + id);
  const user = page.items.find((m) => m.id === 'user-' + id);
  return { turnId: id, events, assistant, user };
}

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('① 规则回执·事件：我明天9点上课 → assistant 落库 receipts=[event]，回读与 SSE/领域表一致', async () => {
  const { events, assistant, user } = await runTurn(OWNER, '我明天9点上课', { turnId: 'rcpt-event-1' });
  assert.ok(assistant, 'assistant 消息已落库');
  assert.equal(user.receipts, undefined, 'user 消息不写 receipts');
  assert.ok(Array.isArray(assistant.receipts), 'assistant.receipts 是数组: ' + JSON.stringify(assistant.receipts));
  assert.equal(assistant.receipts.length, 1);
  const r = assistant.receipts[0];
  assert.equal(r.kind, 'event');
  assert.equal(r.title, '上课');
  assert.equal(r.allDay, false);
  assert.equal(typeof r.eventId, 'string');
  assert.ok(r.eventId.length > 0);
  assert.ok(Number.isFinite(Date.parse(r.start)), 'start 可解析: ' + r.start);
  assert.equal(Object.hasOwn(r, 'end'), false, '无 end 时不带 end 字段');
  // 与 SSE event.created / 真实领域表一致
  const sse = events.find((e) => e.event === 'event.created');
  assert.ok(sse, 'SSE event.created');
  assert.equal(sse.data.event.id, r.eventId);
  assert.equal(sse.data.event.start, r.start);
  const listed = scheduleEvents.listEventsFor(OWNER, { limit: 500 }).body.items;
  const stored = listed.find((e) => e.id === r.eventId);
  assert.ok(stored, '事件真落库');
  assert.equal(stored.title, '上课');
  assert.equal(Date.parse(stored.start), Date.parse(r.start));
});

test('② 规则回执·提醒：明天8点半提醒我上课 → receipts 顺序 [event, reminder]；reminder 带可用的 eventId/minutesBefore/fireAt', async () => {
  const { events, assistant } = await runTurn(OWNER, '明天8点半提醒我上课', { turnId: 'rcpt-reminder-1' });
  assert.deepEqual(assistant.receipts.map((r) => r.kind), ['event', 'reminder'], '回执顺序稳定：event → reminder');
  const [ev, rem] = assistant.receipts;
  assert.equal(ev.kind, 'event');
  assert.equal(ev.title, '上课');
  assert.equal(rem.kind, 'reminder');
  assert.equal(rem.eventId, ev.eventId, 'reminder 指回同一日程（「提前提醒」按钮可用）');
  assert.equal(rem.title, '上课');
  assert.equal(rem.minutesBefore, 0, '「明天8点半提醒我上课」= 准点提醒 minutesBefore=0');
  assert.ok(Number.isFinite(Date.parse(rem.fireAt)), 'fireAt 可解析: ' + rem.fireAt);
  assert.equal(Date.parse(rem.fireAt), Date.parse(ev.start), '准点提醒 fireAt === start');
  // SSE 也有 reminder.created；事件表 reminders 已落 [0]
  assert.ok(events.some((e) => e.event === 'reminder.created'));
  const stored = scheduleEvents.listEventsFor(OWNER, { limit: 500 }).body.items.find((e) => e.id === ev.eventId);
  assert.ok(stored && Array.isArray(stored.reminders) && stored.reminders.includes(0));
  // 再读一次顺序不变（重新打开 store）
  const again = createMessageStore().list({ actor: OWNER, conversationId: 'main', limit: 50 }).items.find((m) => m.id === 'assistant-rcpt-reminder-1');
  assert.deepEqual(again.receipts, assistant.receipts);
});

test('③ 规则回执·例程：以后每天9点提醒我上课 → receipts=[routine]（routineId/title/schedule）', async () => {
  const { events, assistant } = await runTurn(OWNER, '以后每天9点提醒我上课', { turnId: 'rcpt-routine-1' });
  assert.deepEqual(assistant.receipts.map((r) => r.kind), ['routine']);
  const r = assistant.receipts[0];
  assert.equal(typeof r.routineId, 'string');
  assert.ok(r.routineId.length > 0);
  assert.equal(r.title, '上课');
  assert.deepEqual(r.schedule, { type: 'daily', at: '09:00' });
  const sse = events.find((e) => e.event === 'routine.created');
  assert.ok(sse && sse.data.routine.id === r.routineId);
  const stored = routines.listRoutines(OWNER).body.items.find((x) => x.id === r.routineId);
  assert.ok(stored, '例程真落库');
  assert.equal(stored.title, '上课');
  assert.deepEqual(stored.schedule, r.schedule);
});

test('④ 规则回执·禁忌：别再提年会的事了 → receipts=[taboo]（text=「别再提：年会」，factId 可回查）', async () => {
  const { events, assistant } = await runTurn(OWNER, '别再提年会的事了', { turnId: 'rcpt-taboo-1' });
  assert.deepEqual(assistant.receipts.map((r) => r.kind), ['taboo']);
  const r = assistant.receipts[0];
  assert.equal(r.text, '别再提：年会');
  assert.equal(typeof r.factId, 'string');
  assert.ok(r.factId.length > 0);
  const mu = events.find((e) => e.event === 'memory.updated');
  assert.ok(mu && mu.data.via === 'explicit' && mu.data.items[0].type === 'taboo');
  assert.equal(mu.data.items[0].text, r.text);
  const facts = memory.createMemoryStore().profileSnapshot(OWNER).state.facts.filter((f) => f.actor === OWNER);
  assert.ok(facts.some((f) => f.type === 'taboo' && f.text === '年会'), 'taboo 事实真落库');
});

test('⑤ 规则回执·产物（显式模板脚手架）：用提案模板给客户提案生成一份提案文档 → receipts=[artifact]（hash/kind2/template/链接/gaps）', async () => {
  // 种子：一条真实来源记忆（产物管线不编数字；没有来源会 artifact.no_source 不落库）
  const seeded = memory.createMemoryStore().saveAs('chat', OWNER, {
    text: '客户提案三块：报价沿用 12 月 9 日底稿，交付周期按标准档排；案例还没定。',
    scope: 'global', certainty: 'stated', type: 'fact', source: '对话 · 你说的',
  });
  assert.equal(seeded.ok, true, 'seed memory: ' + JSON.stringify(seeded));
  // R7 P1-A：常见关键词默认走模型 + 真实来源；显式模板/脚手架请求仍走规则模板管线（本条验证规则回执契约本身）。
  const { events, assistant } = await runTurn(OWNER, '用提案模板给客户提案生成一份提案文档', { turnId: 'rcpt-artifact-1' });
  assert.deepEqual(assistant.receipts.map((r) => r.kind), ['artifact'], '实际回执: ' + JSON.stringify(assistant.receipts));
  const r = assistant.receipts[0];
  assert.match(r.hash, /^[A-Za-z0-9_-]{64}$/);
  assert.equal(typeof r.title, 'string');
  assert.ok(r.title.length > 0);
  assert.equal(r.template, 'proposal');
  assert.equal(r.kind2, 'document', '产物 kind=document → receipt.kind2');
  assert.ok(typeof r.downloadUrl === 'string' && r.downloadUrl.startsWith('/api/generate/v1/artifacts/'));
  // docx 没有在线预览（产物层 artifactLinks 的 previewUrl=null）→ 回执如实保留 null（前端用 downloadUrl）
  assert.equal(r.previewUrl, null, 'docx 的 previewUrl 与产物层一致为 null');
  assert.ok(Array.isArray(r.gaps));
  const sse = events.find((e) => e.event === 'artifact.created');
  assert.ok(sse && sse.data.hash === r.hash);
  const reg = workArtifactStore.listWorkArtifacts(OWNER, { limit: 50 });
  assert.ok(reg.ok && reg.items.some((it) => it.hash === r.hash && it.kind === 'document' && it.template === 'proposal'), '产物登记表有同 hash 条目');
});

test('⑥ 追问闭环回执：先建无提醒事件，再回「要」→ 该轮 receipts=[reminder] 指回同一 eventId（不新建事件）', async () => {
  const conv = 'receipts-followup';
  const first = await runTurn(OWNER, '我后天10点开会', { turnId: 'rcpt-fu-1', conversationId: conv });
  assert.deepEqual(first.assistant.receipts.map((r) => r.kind), ['event']);
  const eventId = first.assistant.receipts[0].eventId;
  const beforeEvents = scheduleEvents.listEventsFor(OWNER, { limit: 500 }).body.items.filter((e) => e.title === '开会');
  const second = await runTurn(OWNER, '要', { turnId: 'rcpt-fu-2', conversationId: conv });
  assert.ok(Array.isArray(second.assistant.receipts), 'followup 轮 assistant.receipts: ' + JSON.stringify(second.assistant.receipts));
  assert.deepEqual(second.assistant.receipts.map((r) => r.kind), ['reminder']);
  const rem = second.assistant.receipts[0];
  assert.equal(rem.eventId, eventId, 'reminder.eventId === 上一条日程');
  assert.equal(rem.title, '开会');
  assert.equal(rem.minutesBefore, 15, '「要」→ 默认提前 15 分钟');
  assert.equal(Date.parse(rem.fireAt), Date.parse(first.assistant.receipts[0].start) - 15 * 60000);
  assert.ok(second.events.some((e) => e.event === 'reminder.created'), 'followup emit reminder.created');
  const afterEvents = scheduleEvents.listEventsFor(OWNER, { limit: 500 }).body.items.filter((e) => e.title === '开会');
  assert.equal(afterEvents.length, beforeEvents.length, '不新建第二个事件');
  assert.ok(afterEvents.find((e) => e.id === eventId).reminders.includes(15), '事件 reminders 已更新为 15');
});

test('⑦ 普通聊天不写 receipts 字段（既有消息键集不变）；无领域事件 = 无 receipts', async () => {
  const { events, assistant } = await runTurn(OWNER, '你好', { turnId: 'rcpt-plain-1', conversationId: 'plain-conv' });
  assert.ok(assistant, '普通回复落库');
  assert.equal(Object.hasOwn(assistant, 'receipts'), false, '无回执不写 receipts（旧结构键集保持）');
  assert.equal(events.some((e) => ['event.created', 'reminder.created', 'routine.created', 'artifact.created'].includes(e.event)), false);
  // 普通 assistant 消息可读、mode 仍在
  assert.ok(['mock', 'real', 'rule'].includes(assistant.mode));
});

test('⑧ 旧消息兼容：无 receipts 的旧文件读写/追加不报错；旧消息保持无该字段、不补空数组', () => {
  const legacyFile = path.join(dir, 'legacy-messages.json');
  const ts = '2026-12-13T01:00:00.000Z';
  fs.writeFileSync(legacyFile, JSON.stringify({
    version: 1,
    conversations: [{ actor: 'legacy-owner', conversationId: 'main', items: [
      { id: 'user-old', role: 'user', text: '旧问题', ts },
      { id: 'assistant-old', role: 'assistant', text: '旧回复', ts, mode: 'rule' },
    ] }],
  }));
  const store = createMessageStore({ filePath: legacyFile, mode: 'json' });
  const before = store.list({ actor: 'legacy-owner' });
  assert.equal(before.ok, true, '旧文件读取不报错: ' + JSON.stringify(before));
  assert.deepEqual(before.items.map((m) => m.id), ['assistant-old', 'user-old']);
  assert.equal('receipts' in before.items[0], false, '旧消息没有 receipts 字段也不补空数组');
  // 新消息（带 receipts）追加进同一旧文件 → 成功；旧消息照旧
  const receipts = [{ kind: 'event', eventId: 'evt-old-file-1', title: '上课', start: '2026-12-15T09:00:00+08:00', allDay: false }];
  const added = store.append({ actor: 'legacy-owner', id: 'assistant-new', role: 'assistant', text: '新回复', mode: 'rule', ts, receipts });
  assert.equal(added.ok, true, '旧文件追加新消息: ' + JSON.stringify(added));
  assert.deepEqual(added.item.receipts, receipts);
  const after = createMessageStore({ filePath: legacyFile, mode: 'json' }).list({ actor: 'legacy-owner' });
  assert.equal(after.ok, true);
  assert.equal(after.items.find((m) => m.id === 'assistant-old').receipts, undefined);
  assert.deepEqual(after.items.find((m) => m.id === 'assistant-new').receipts, receipts);
});

test('⑨ SQLite 落库回读：tm_messages.body 保留 receipts；非法 receipts 写入被拒；库内旧消息正常读', () => {
  const sub = path.join(dir, 'sqlite-receipts');
  fs.mkdirSync(sub, { recursive: true });
  const filePath = path.join(sub, 'messages.json');
  const dbPath = path.join(sub, 'tomorrow.sqlite');
  const store = createMessageStore({ filePath, mode: 'sqlite', dbPath });
  const ts = '2026-12-14T03:00:00.000Z';
  const receipts = [
    { kind: 'event', eventId: 'evt-sql-1', title: '上课', start: '2026-12-15T08:30:00+08:00', allDay: false },
    { kind: 'reminder', eventId: 'evt-sql-1', title: '上课', minutesBefore: 0, fireAt: '2026-12-15T00:30:00.000Z' },
  ];
  const a = store.append({ actor: 'sqlite-owner', id: 'assistant-r', role: 'assistant', text: '已设提醒', mode: 'rule', ts, receipts });
  assert.equal(a.ok, true, JSON.stringify(a));
  // 重新打开连接读回（无需迁移：schema 未变，body 是整条 JSON）
  const reopened = createMessageStore({ filePath, mode: 'sqlite', dbPath });
  const listed = reopened.list({ actor: 'sqlite-owner' });
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.items[0].receipts, receipts);
  // 同库旧形状消息（无 receipts）正常读写
  const old = reopened.append({ actor: 'sqlite-owner', id: 'assistant-old', role: 'assistant', text: '旧回复', mode: 'rule', ts });
  assert.equal(old.ok, true);
  assert.equal('receipts' in reopened.list({ actor: 'sqlite-owner' }).items.find((m) => m.id === 'assistant-old'), false);
  assert.equal(reopened.list({ actor: 'sqlite-owner' }).items.length, 2);
  // 非法 receipts：非数组 / 挂在 user 消息 / 元素缺 kind → 写入拒绝（不污染存储）
  assert.equal(store.append({ actor: 'sqlite-owner', id: 'bad-1', role: 'assistant', text: 'x', receipts: 'nope' }).code, 'messages.invalid_input');
  assert.equal(store.append({ actor: 'sqlite-owner', id: 'bad-2', role: 'user', text: 'x', receipts: [] }).code, 'messages.invalid_input');
  assert.equal(store.append({ actor: 'sqlite-owner', id: 'bad-3', role: 'assistant', text: 'x', receipts: [{ text: 'no kind' }] }).code, 'messages.invalid_input');
  assert.equal(store.list({ actor: 'sqlite-owner' }).items.length, 2, '非法写入未落库');
});

test('⑩ 采集器：工具分支 payload / 多回执顺序 / 去重 / artifact kind2 按模板反推 / auto 记忆也采并带 via、候选不采', () => {
  const c = createReceiptCollector();
  c.push('event.created', { object: 'event', event: { id: 'ev-tool', title: '评审', start: '2026-12-16T15:00:00+08:00', end: '2026-12-16T16:00:00+08:00', allDay: false, reminders: [15, 0] } });
  c.push('artifact.created', { object: 'artifact', hash: 'A'.repeat(64), template: 'proposal', title: '客户提案', downloadUrl: '/api/generate/v1/artifacts/' + 'A'.repeat(64) + '?dl=1', previewUrl: '/api/generate/v1/artifacts/' + 'A'.repeat(64), gaps: [{ sectionId: 'pricing', need: '报价' }] });
  c.push('artifact.created', { hash: 'B'.repeat(64), template: 'timeline', title: '时间线', downloadUrl: '/d', previewUrl: '/p', gaps: [] });
  c.push('routine.created', { object: 'routine', routine: { id: 'rt-1', title: '上课', schedule: { type: 'weekly', at: '09:00', days: [1] }, action: { type: 'message' } } });
  c.push('memory.updated', { via: 'explicit', items: [{ factId: 'f-1', text: '别再提：年会', op: 'create', type: 'taboo' }] });
  c.push('memory.updated', { via: 'explicit', items: [{ factId: 'f-2', text: '我对花生过敏', op: 'create' }] });
  c.push('memory.updated', { via: 'auto', items: [{ factId: 'f-3', text: '自动记住的事', op: 'create' }] });
  c.push('memory.updated', { via: 'agent_commitment', items: [{ factId: 'f-4', text: '我答应过：以后先给结论', op: 'create' }] });
  // 候选/待确认不是已存事实：memory.admission 与未知 via 都不得落成记忆回执。
  c.push('memory.admission', { turnId: 't1', ok: true, added: 2 });
  c.push('memory.updated', { via: 'candidate', items: [{ factId: 'f-candidate', text: '待确认的候选' }] });
  c.push('intent.route', { intent: 'event' });
  const out = c.finish();
  // 工具分支 event_create 只发 event.created（带 reminders）→ finish 时补出 reminder 回执，顺序稳定
  assert.deepEqual(out.map((r) => r.kind), ['event', 'artifact', 'artifact', 'routine', 'taboo', 'memory', 'memory', 'memory', 'reminder', 'reminder']);
  const ev = out[0];
  assert.deepEqual(Object.keys(ev).sort(), ['allDay', 'end', 'eventId', 'kind', 'start', 'title']);
  assert.equal(ev.eventId, 'ev-tool');
  assert.equal(ev.end, '2026-12-16T16:00:00+08:00');
  assert.equal(ev.allDay, false);
  // artifact：规则分支带 kind → 直接用；工具分支不带 kind → 按模板族反推 kind2
  assert.equal(out[1].kind2, 'document');
  assert.equal(out[1].template, 'proposal');
  assert.equal(out[1].hash, 'A'.repeat(64));
  assert.deepEqual(out[1].gaps, [{ sectionId: 'pricing', need: '报价' }]);
  assert.equal(out[2].kind2, 'visual');
  assert.equal(out[2].template, 'timeline');
  // routine：只取稳定字段（不带 action/时间戳等噪声）
  assert.deepEqual(out[3], { kind: 'routine', routineId: 'rt-1', title: '上课', schedule: { type: 'weekly', at: '09:00', days: [1] } });
  // taboo + 普通 explicit memory：字段集保持原样（不带 via）
  assert.deepEqual(out[4], { kind: 'taboo', factId: 'f-1', text: '别再提：年会' });
  assert.deepEqual(out[5], { kind: 'memory', factId: 'f-2', text: '我对花生过敏', op: 'create' });
  // task-116：auto / agent_commitment 成功落库的 memory.updated 同样进 receipts，并带 via 供 receiptStatus 区分说明
  assert.deepEqual(out[6], { kind: 'memory', factId: 'f-3', text: '自动记住的事', op: 'create', via: 'auto' });
  assert.deepEqual(out[7], { kind: 'memory', factId: 'f-4', text: '我答应过：以后先给结论', op: 'create', via: 'agent_commitment' });
  assert.ok(!out.some((r) => r.factId === 'f-candidate' || /待确认/.test(r.text || '')), '候选/待确认不得进回执');
  // 事件视图 reminders 是分钟数字 [0,15]；补出的 reminder 与手指令同形（fireAt = start − minutesBefore，ISO UTC）
  assert.deepEqual(out[8], { kind: 'reminder', eventId: 'ev-tool', title: '评审', minutesBefore: 0, fireAt: new Date(Date.parse('2026-12-16T15:00:00+08:00')).toISOString() });
  assert.deepEqual(out[9], { kind: 'reminder', eventId: 'ev-tool', title: '评审', minutesBefore: 15, fireAt: new Date(Date.parse('2026-12-16T15:00:00+08:00') - 15 * 60000).toISOString() });
  // finish 幂等：重复调用不重复补 reminder
  assert.deepEqual(c.finish(), out);
  // 上游 reminder.created 丢了 minutesBefore（event 视图 reminders=[30] 时的旧形状）→ 用 event.start 反推，不写 undefined
  const c2 = createReceiptCollector();
  c2.push('event.created', { event: { id: 'ev-bug', title: '开会', start: '2026-12-16T09:00:00+08:00', allDay: false, reminders: [30] } });
  c2.push('reminder.created', { object: 'reminder', eventId: 'ev-bug', title: '开会', minutesBefore: undefined, fireAt: '2026-12-16T09:00:00+08:00' });
  const out2 = c2.finish();
  assert.deepEqual(out2.map((r) => r.kind), ['event', 'reminder']);
  assert.equal(out2[1].minutesBefore, 30);
  assert.equal(out2[1].fireAt, new Date(Date.parse('2026-12-16T09:00:00+08:00') - 30 * 60000).toISOString());
});

test('⑪ GET /api/tomorrow/messages：历史接口原样返回 receipts（旧消息无该字段不报错）；鉴权边界不变', async () => {
  const token = issueSession(OWNER);
  const headers = { 'x-p5-session': token };
  const url = 'http://localhost/api/tomorrow/messages';
  const res = messagesRoute.GET(new Request(url + '?conversationId=main&limit=50', { headers }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  const assistant = body.items.find((m) => m.id === 'assistant-rcpt-event-1');
  assert.ok(assistant, '历史列表包含 assistant-rcpt-event-1');
  assert.ok(Array.isArray(assistant.receipts) && assistant.receipts.length === 1);
  assert.equal(assistant.receipts[0].kind, 'event');
  assert.equal(assistant.receipts[0].title, '上课');
  const reminderMsg = body.items.find((m) => m.id === 'assistant-rcpt-reminder-1');
  assert.deepEqual(reminderMsg.receipts.map((r) => r.kind), ['event', 'reminder']);
  const user = body.items.find((m) => m.id === 'user-rcpt-event-1');
  assert.equal('receipts' in user, false, 'user 消息不带 receipts');
  // 旧消息（无 receipts 字段）通过同一 GET 正常读回
  const store = createMessageStore();
  store.append({ actor: OWNER, conversationId: 'legacy-conv', id: 'user-old', role: 'user', text: '旧问题' });
  store.append({ actor: OWNER, conversationId: 'legacy-conv', id: 'assistant-old', role: 'assistant', text: '旧回复', mode: 'rule' });
  const oldRes = messagesRoute.GET(new Request(url + '?conversationId=legacy-conv', { headers }));
  assert.equal(oldRes.status, 200);
  const oldBody = await oldRes.json();
  assert.equal(oldBody.ok, true);
  assert.equal(oldBody.items.length, 2);
  assert.ok(oldBody.items.every((m) => !('receipts' in m)), '旧消息不补 receipts: []');
  // 鉴权边界保持：无会话 401 / 非本 owner 403
  assert.equal(messagesRoute.GET(new Request(url + '?conversationId=main')).status, 401);
  assert.equal(messagesRoute.GET(new Request(url + '?conversationId=main', { headers: { 'x-p5-session': issueSession('other-owner') } })).status, 403);
});

test('⑫ 普通 explicit 记忆（记一下：…）：additive 的 memory 回执带 factId/text/op；非 taboo 不误标 taboo', async () => {
  const { events, assistant } = await runTurn(OWNER, '记一下：我对花生过敏', { turnId: 'rcpt-memory-1', conversationId: 'memory-conv' });
  assert.ok(assistant, 'assistant 消息落库');
  assert.ok(Array.isArray(assistant.receipts) && assistant.receipts.length >= 1, 'explicit 记忆应带回执: ' + JSON.stringify(assistant.receipts));
  const r = assistant.receipts.find((x) => x.kind === 'memory');
  assert.ok(r, '存在 kind=memory 回执: ' + JSON.stringify(assistant.receipts));
  assert.equal(r.text, '我对花生过敏');
  assert.equal(typeof r.factId, 'string');
  assert.ok(r.factId.length > 0);
  assert.ok(!assistant.receipts.some((x) => x.kind === 'taboo'), '非禁忌不误标 taboo');
  const mu = events.find((e) => e.event === 'memory.updated');
  assert.ok(mu && mu.data.via === 'explicit');
  const facts = memory.createMemoryStore().profileSnapshot(OWNER).state.facts.filter((f) => f.actor === OWNER);
  assert.ok(facts.some((f) => f.text.includes('花生过敏')), '记忆真落库');
});
