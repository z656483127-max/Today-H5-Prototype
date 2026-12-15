// R7.1 P0-1 写侧来源/外键测试（2026-12-15）
// 覆盖：新建 fact（明说记住 / autoCommit 直写 / 抽取自动入库）、task（settleChatTask + result source* + facts.workRefs 投影）、
// routine、notification、document → 写侧字段真实落盘、可核验（消息/对象存在）、无来源不编造；按 P0 新 coverage 口径断言各域可达。
// 隔离：临时 STORE_DATA_DIR + 临时 authn.sqlite + 临时 sqlite/artifacts；不调模型/网络；不碰生产数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-write-source-'));
const dataDir = path.join(dir, 'store');
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dataDir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_DEMO_SESSION: '0',
  TOMORROW_SQLITE_PATH: path.join(dataDir, 'tomorrow.sqlite'),
  TOMORROW_CALENDAR_EVENTS: '1',
  TOMORROW_MEMORY_TASK_LINK: '0',
  TOMORROW_VERIFIER: '0',
  TOMORROW_AGENT_TASKS: '1',
  TOMORROW_TASK_BOARD: '1',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_MEMORY_TOPICS: '0',
  TOMORROW_MEMORY_CHANGES: '0',
  TOMORROW_MEMORY_FTS: '0',
  TOMORROW_MEMORY_CONCEPT: '0',
  TOMORROW_MEMORY_CONFLICT: '0',
  TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dataDir, 'work-notifications.json'),
  GENERATE_ARTIFACTS_DIR: path.join(dir, 'artifacts'),
  GENERATE_BYPASS: '1',
  TOMORROW_DOC_ENTITY: '1',
  SCHEDULER_ENABLED: '0',
  ROUTINES_TICK: '0',
  TASK_REAPER_TICK: '0',
  RATE_LIMIT_MAX: '1000',
  P5_SESSION_SECRET: 'p0-write-source-test-secret',
  REAL_MODEL_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });
fs.mkdirSync(process.env.GENERATE_ARTIFACTS_DIR, { recursive: true });

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const cand of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return { url: pathToFileURL(cand).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const authn = await imp('server/tomorrow/authn/index.js');
const memoryMod = await imp('server/tomorrow/memory.js');
const messageMod = await imp('server/tomorrow/messageStore.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');
const explicit = await imp('server/tomorrow/application/explicitMemory.js');
const admission = await imp('server/tomorrow/chat/admission.js');
const extractStore = await imp('server/tomorrow/extractStore.js');
const extractApply = await imp('server/tomorrow/application/extractAutoApply.js');
const tasksApp = await imp('server/tomorrow/application/tasks.js');
const workActions = await imp('server/tomorrow/application/workActions.js');
const scheduleApp = await imp('server/tomorrow/application/scheduleEvents.js');
const workDelivery = await imp('server/tomorrow/application/workDelivery.js');
const notificationsStore = await imp('server/tomorrow/workDeliveryStore.js');
const docs = await imp('server/tomorrow/documents/entityService.js');

const NOW = Date.parse('2026-12-15T10:00:00+08:00');
const CONV = 'conv-p0w';
const TURN = 'turn-p0w-1';
const MSG = 'user-' + TURN;

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const acc = await authn.provisionAccount({ username: 'p0w-owner-a', password: 'p0w-fixture-pass-2026' });
assert.equal(acc.ok, true, 'provision owner: ' + JSON.stringify(acc));
const OWNER = acc.ownerId;
const accB = await authn.provisionAccount({ username: 'p0w-owner-b', password: 'p0w-fixture-pass-2026' });
assert.equal(accB.ok, true, 'provision owner B: ' + JSON.stringify(accB));
const OWNER_B = accB.ownerId;
const store = ownerStore.storeForOwner(OWNER);
const mem = memoryMod.createMemoryStore();
const getFact = (id) => { const r = mem.get(OWNER, id); return r && r.ok ? r.fact : null; };

test('seed：本轮用户消息真实落盘（messages.json）', () => {
  const appended = messageMod.createMessageStore().append({
    actor: OWNER, conversationId: CONV, id: MSG, role: 'user', text: '记住：我对花生过敏', ts: new Date(NOW).toISOString(),
  });
  assert.equal(appended.ok, true, 'append user message: ' + JSON.stringify(appended));
  const listed = messageMod.createMessageStore().list({ actor: OWNER, conversationId: CONV, limit: 20 });
  assert.equal(listed.ok, true);
  assert.ok(listed.items.some((m) => m.id === MSG && m.role === 'user'), '消息可按 id 核验');
});

test('facts 写侧：明说「记住」→ origin/conversationId/messageId/turnId/sourceKind 落盘且可核验', () => {
  const r = explicit.rememberExplicit(OWNER, '记住：我对花生过敏', {
    source: { conversationId: CONV, messageId: MSG, turnId: TURN, sourceKind: 'explicit_remember' },
  });
  assert.ok(r && r.factId, 'rememberExplicit 落库: ' + JSON.stringify(r));
  const fact = getFact(r.factId);
  assert.ok(fact, 'fact 可读回');
  assert.equal(fact.origin, 'user_statement');
  assert.equal(fact.conversationId, CONV);
  assert.equal(fact.messageId, MSG);
  assert.equal(fact.turnId, TURN);
  assert.equal(fact.sourceKind, 'explicit_remember');
  // 可核验：messageId 必须真实存在于同 owner 会话
  const msgs = messageMod.createMessageStore().list({ actor: OWNER, conversationId: CONV, limit: 50 });
  assert.ok(msgs.items.some((m) => m.id === fact.messageId), 'fact.messageId 可核验');
  assert.equal(typeof fact.factKind, 'string', 'A2 factKind 规则未被破坏（仍由原规则产出）');
});

test('facts 写侧：autoCommit 直写（commitStated）带 origin=auto_commit + 真实上下文', () => {
  const out = admission.commitStated(OWNER, [{ text: '我每天早上七点起床', type: 'fact', scope: 'global' }], {
    source: { origin: 'auto_commit', conversationId: CONV, messageId: MSG, turnId: TURN, sourceKind: 'auto_commit' },
  });
  assert.equal(out.length, 1, 'commitStated 写 1 条: ' + JSON.stringify(out));
  const fact = getFact(out[0].factId);
  assert.equal(fact.origin, 'auto_commit');
  assert.equal(fact.conversationId, CONV);
  assert.equal(fact.messageId, MSG);
  assert.equal(fact.turnId, TURN);
  assert.equal(fact.sourceKind, 'auto_commit');
});

test('facts 写侧：extract 待确认候选带来源 → 自动入库后 origin=extract + 候选上下文', () => {
  const added = extractStore.addPending(OWNER, [{ text: '我周末喜欢去爬山', type: 'fact', certainty: 'stated', scope: 'global' }], {
    originText: '我周末喜欢去爬山', conversationId: CONV, messageId: MSG, turnId: TURN,
  });
  assert.equal(added.ok, true);
  const pending = extractStore.listPending(OWNER, { limit: 50 }) || [];
  const cand = pending.find((c) => c && c.text === '我周末喜欢去爬山');
  assert.ok(cand, '候选入队');
  assert.equal(cand.conversationId, CONV);
  assert.equal(cand.messageId, MSG);
  assert.equal(cand.turnId, TURN);
  const applied = extractApply.applyPendingCandidate(mem, OWNER, cand);
  assert.equal(applied.applied, true, '候选自动入库: ' + JSON.stringify(applied));
  const fact = getFact(applied.factId);
  assert.equal(fact.origin, 'extract');
  assert.equal(fact.sourceKind, 'extract');
  assert.equal(fact.conversationId, CONV);
  assert.equal(fact.messageId, MSG);
  assert.equal(fact.turnId, TURN);
});

let F_REF = null;
let TASK_ID = 'task-p0w-1';
test('tasks 写侧：settleChatTask 落 source* 到 result_json；真实 memoryRefs → fact.workRefs（仅真实引用投影）', async () => {
  const refFact = explicit.rememberExplicit(OWNER, '记住：周报要发给王经理', {
    source: { conversationId: CONV, messageId: MSG, turnId: TURN, sourceKind: 'explicit_remember' },
  });
  assert.ok(refFact && refFact.factId, '引用 fact 落库');
  F_REF = refFact.factId;
  const before = getFact(F_REF);
  assert.ok(!Array.isArray(before.workRefs) || before.workRefs.length === 0, '投影前无 workRefs');

  const title = '周五前提交报销单';
  const created = store.tasks.create({
    id: TASK_ID, taskId: TASK_ID, name: title, title, status: 'queued', taskType: 'plan',
    sourceKind: 'chat', conversationId: CONV, source: 'tool', createdAt: new Date(NOW).toISOString(),
  });
  assert.equal(created.ok, true, 'task create: ' + JSON.stringify(created));
  const links = [{ factId: F_REF, label: '周报要发给王经理', excerpt: '周报要发给王经理', matchedBy: 'memory_search_lexical' }];
  const settled = await tasksApp.settleChatTask(store, TASK_ID, title, {
    actor: OWNER,
    source: { sourceConversationId: CONV, sourceMessageId: MSG, sourceTurnId: TURN, sourceKind: 'tool', sourceBasis: 'chat_user_statement' },
    memoryRefs: [F_REF], memoryLinks: links,
  });
  assert.equal(settled.ok, true, 'settleChatTask: ' + JSON.stringify(settled)?.slice(0, 200));
  const after = store.tasks.get(TASK_ID);
  assert.equal(after.sourceKind, 'chat', 'top-level source_kind 列（既有枚举）');
  assert.equal(after.conversationId, CONV, '既有 conversation_id 列');
  assert.equal(after.result.sourceText, title, '既有 sourceText 保留');
  assert.equal(after.result.sourceConversationId, CONV);
  assert.equal(after.result.sourceMessageId, MSG);
  assert.deepEqual(after.result.sourceMessageIds, [MSG]);
  assert.equal(after.result.sourceTurnId, TURN);
  assert.equal(after.result.sourceKind, 'tool');
  assert.equal(after.result.sourceBasis, 'chat_user_statement');
  assert.deepEqual(after.result.memoryRefs, [F_REF], '既有 memoryRefs 保留');
  // 可核验：result.sourceMessageId 真实存在于同 owner 会话
  const msgs = messageMod.createMessageStore().list({ actor: OWNER, conversationId: CONV, limit: 50 });
  assert.ok(msgs.items.some((m) => m.id === after.result.sourceMessageId), 'task.sourceMessageId 可核验');

  // facts→workRefs：仅被真实引用的 fact 有反向投影；未被引用的事实不造 workRefs
  const refAfter = getFact(F_REF);
  assert.ok(Array.isArray(refAfter.workRefs) && refAfter.workRefs.length === 1, '引用 fact 有且仅有 1 条 workRef: ' + JSON.stringify(refAfter.workRefs));
  assert.equal(refAfter.workRefs[0].type, 'task');
  assert.equal(refAfter.workRefs[0].id, TASK_ID);
  assert.equal(refAfter.workRefs[0].basis, 'task_memoryRefs');
  const otherFacts = JSON.parse(fs.readFileSync(path.join(dataDir, 'memory.json'), 'utf8')).facts.filter((f) => f.factId !== F_REF);
  for (const f of otherFacts) {
    assert.ok(!Array.isArray(f.workRefs) || f.workRefs.length === 0, '未被工作引用的 fact 不造 workRefs: ' + f.factId);
  }
});

test('tasks 写侧：无来源上下文时不写 source* 字段（不编造），既有无来源任务形状不变', async () => {
  const T2 = 'task-p0w-nosource';
  const title = '无来源测试任务';
  store.tasks.create({ id: T2, taskId: T2, name: title, title, status: 'queued', taskType: 'plan', createdAt: new Date(NOW).toISOString() });
  await tasksApp.settleChatTask(store, T2, title, {});
  const t = store.tasks.get(T2);
  assert.equal(t.sourceKind || null, null);
  assert.equal(t.conversationId || null, null);
  for (const k of ['sourceConversationId', 'sourceMessageId', 'sourceMessageIds', 'sourceTurnId', 'sourceKind', 'sourceBasis']) {
    assert.equal(t.result[k], undefined, '无来源不写 ' + k);
  }
  assert.equal(t.result.sourceText, title, '既有 sourceText 行为保留');
});

test('routines 写侧：createRoutineFromTool 带真实上下文 → origin/source* 落 routines.json 并在读口回显', () => {
  const context = { sourceConversationId: CONV, sourceMessageId: MSG, sourceTurnId: TURN, sourceKind: 'tool', sourceBasis: 'chat_user_statement' };
  const made = workActions.createRoutineFromTool({
    actor: OWNER,
    input: { title: '每周一整理票据', schedule: { type: 'weekly', at: '08:00', days: [1] }, action: { type: 'message', text: '整理票据提醒' } },
    context,
  });
  assert.equal(made.ok, true, 'createRoutineFromTool: ' + JSON.stringify(made));
  const routine = made.routine;
  assert.ok(routine && routine.id, 'routine 返回');
  for (const [k, v] of Object.entries(context)) assert.equal(routine[k], v, 'routine 读口回显 ' + k);
  const file = JSON.parse(fs.readFileSync(path.join(dataDir, 'routines.json'), 'utf8'));
  const row = (file.routines || []).find((r) => r.id === routine.id);
  assert.ok(row, 'routines.json 持久化');
  for (const [k, v] of Object.entries(context)) assert.equal(row[k], v, 'routines.json 落盘 ' + k);
});

test('notifications 写侧：到点提醒 → refId/sourceKind/sourceObject/sourceBasis 落 work-notifications.json 且 ref 可解析', () => {
  const created = scheduleApp.createEventFor(OWNER, {
    title: 'P0写侧提醒验证', start: new Date(NOW + 30 * 60000).toISOString(), reminders: [45],
  });
  assert.equal(created.status, 201, 'create event: ' + JSON.stringify(created).slice(0, 300));
  const event = created.body.event;
  assert.ok(event && event.id);
  const collected = workDelivery.collectDueDeliveries(OWNER, { nowMs: NOW, lookbackMs: 180 * 60000, env: process.env });
  assert.equal(collected.ok, true, 'collectDueDeliveries: ' + JSON.stringify(collected).slice(0, 200));
  assert.ok(collected.added >= 1, '到点提醒新增 >=1: ' + JSON.stringify(collected));
  const listed = notificationsStore.listNotifications(OWNER, { limit: 50, env: process.env });
  const n = listed.items.find((x) => x && x.refId === event.id);
  assert.ok(n, '通知按真实 event refId 可读回');
  assert.equal(n.kind, 'reminder');
  assert.equal(n.sourceKind, 'event_reminder');
  assert.equal(n.sourceBasis, 'derived_from_event_reminder');
  assert.deepEqual(n.sourceObject, { type: 'scheduleEvent', id: event.id });
  assert.equal((n.meta || {}).eventId, event.id, '既有 meta 保留');
  // ref 可解析：同 owner 日程存在
  const got = scheduleApp.getEventFor(OWNER, n.refId);
  assert.equal(got.status, 200, '通知 refId → scheduleEvent 可解析');
});

test('documents 写侧：新建文档实体登记进 work-artifacts（docId 外键）→ document.registration 可达', async () => {
  // 调用方给出真实会话锚点（同 owner 且 messages.json 有真实消息）→ 登记带 conversationId，artifact.anchor 可解析。
  const made = await docs.createDocument({ owner: OWNER, body: { format: 'docx', title: 'P0写侧来源验证文档', markdown: '# 写侧来源验证\n\n本段用于验证新建文档的登记归属。', conversationId: CONV } });
  assert.equal(made.ok, true, 'createDocument: ' + JSON.stringify(made).slice(0, 300));
  const docId = made.doc.docId;
  const reg = JSON.parse(fs.readFileSync(path.join(dataDir, 'work-artifacts.json'), 'utf8'));
  const entry = (reg.items || []).find((a) => a && a.docId === docId);
  assert.ok(entry, 'work-artifacts 按 docId 命中新文档: ' + docId);
  assert.equal(entry.owner, OWNER);
  assert.equal(String(entry.hash), String(made.artifactHash));
  assert.equal(entry.conversationId, CONV, '真实会话锚点透传到登记条目');
  assert.ok(Array.isArray(entry.sections) && entry.sections.length > 0, '登记条目带 sections（既有序结构）');

  // 不编造锚点：不存在的会话 id 不落 conversationId；无真实锚点 → 只建 doc，**不登记 work-artifacts**
  // （p0-coverage D1：artifact.anchor 必达；绝不静默产出 anchor gap 的 artifact；无锚点手动文档属 known residual）。
  const madeB = await docs.createDocument({ owner: OWNER_B, body: { format: 'docx', title: '无锚点文档', markdown: '# 无锚点\n\n正文。', conversationId: 'conv-not-exist' } });
  assert.equal(madeB.ok, true, 'createDocument B: ' + JSON.stringify(madeB).slice(0, 200));
  assert.equal(madeB.workArtifactRegistered, false, '无锚点不登记 work-artifacts');
  assert.equal(madeB.registrationSkipped, 'no_anchor');
  const reg2 = JSON.parse(fs.readFileSync(path.join(dataDir, 'work-artifacts.json'), 'utf8'));
  const entryB = (reg2.items || []).find((a) => a && a.docId === madeB.doc.docId);
  assert.equal(entryB, undefined, '无锚点文档不产生 work-artifacts 条目（不造 anchor gap artifact）');
  // 不存在的 task/project 同样不算锚点（不硬挂）。
  const madeC = await docs.createDocument({ owner: OWNER_B, body: { format: 'docx', title: '无效锚点文档', markdown: '# 无效锚点\n\n正文。', taskId: 'task-not-exist', projectId: 'prj-not-exist' } });
  assert.equal(madeC.ok, true);
  assert.equal(madeC.workArtifactRegistered, false, '无效 task/project 不构成锚点');
  const reg3 = JSON.parse(fs.readFileSync(path.join(dataDir, 'work-artifacts.json'), 'utf8'));
  assert.equal((reg3.items || []).some((a) => a && a.docId === madeC.doc.docId), false, '无效锚点不登记 artifact');
});

// ---- P0 新 coverage 口径（p0-coverage 2026-12-15 对齐）本地断言：新建对象逐域可达，不是靠历史数据/不造来源 ----
test('coverage 口径：本轮新建对象全部满足「保留对象必须有真实来源/归属」', () => {
  const facts = JSON.parse(fs.readFileSync(path.join(dataDir, 'memory.json'), 'utf8')).facts;
  const byId = new Map(facts.map((f) => [String(f.factId), f]));
  const msgs = messageMod.createMessageStore().list({ actor: OWNER, conversationId: CONV, limit: 50 }).items || [];
  const msgIds = new Set(msgs.map((m) => m.id));
  // facts：本轮写入的 4 条都带真实来源；messageId 全部可核验
  const ours = facts.filter((f) => f.actor === OWNER && f.messageId === MSG);
  assert.ok(ours.length >= 4, '本轮带来源 fact 数: ' + ours.length);
  for (const f of ours) {
    assert.ok(f.origin && (f.conversationId || f.messageId || f.turnId), 'fact 来源字段完整: ' + f.factId);
    assert.ok(msgIds.has(f.messageId), 'fact.messageId 可核验: ' + f.messageId);
  }
  // facts→workRefs：只对被 task.memoryRefs 引用的 fact 必达
  const taskRow = store.tasks.get(TASK_ID);
  const refIds = Array.isArray(taskRow.result.memoryRefs) ? taskRow.result.memoryRefs : [];
  assert.ok(refIds.length >= 1, 'task.result.memoryRefs 非空');
  for (const id of refIds) {
    const f = byId.get(String(id));
    assert.ok(f, 'memoryRefs 指向存在 fact: ' + id);
    assert.ok(Array.isArray(f.workRefs) && f.workRefs.some((r) => r && r.type === 'task' && String(r.id) === TASK_ID), '被引用 fact 有反向 workRefs: ' + id);
  }
  // tasks：result source* 全部可核验（sourceMessageId 在 messages.json；conversationId 同 owner）
  assert.ok(taskRow.result.sourceMessageId && msgIds.has(taskRow.result.sourceMessageId), 'task.sourceMessageId 可核验');
  assert.ok(taskRow.result.sourceConversationId === CONV && taskRow.result.sourceKind === 'tool' && taskRow.result.sourceBasis, 'task source* 完整');
  // routines：来源字段非空
  const routines = JSON.parse(fs.readFileSync(path.join(dataDir, 'routines.json'), 'utf8')).routines || [];
  const oursRoutine = routines.filter((r) => r.ownerId === OWNER && r.sourceMessageId === MSG);
  assert.ok(oursRoutine.length >= 1, '本轮新建 routine 带来源');
  assert.ok(oursRoutine.every((r) => r.sourceConversationId === CONV && r.sourceKind === 'tool' && r.sourceBasis), 'routine 来源字段完整');
  // notifications：refId 解析到同 owner 真实日程；sourceObject/sourceKind 非空
  const ntf = JSON.parse(fs.readFileSync(path.join(dataDir, 'work-notifications.json'), 'utf8')).items || [];
  const oursNtf = ntf.filter((n) => n.owner === OWNER && n.sourceObject && n.sourceObject.type === 'scheduleEvent');
  assert.ok(oursNtf.length >= 1, '本轮新建 notification 带来源对象');
  for (const n of oursNtf) {
    assert.equal(scheduleApp.getEventFor(OWNER, n.refId).status, 200, 'notification.refId 可解析');
    assert.ok(n.sourceKind && n.sourceBasis, 'notification sourceKind/sourceBasis 非空');
  }
  // documents：新建文档 docId 在 work-artifacts 有登记（explicit）
  const docsActive = JSON.parse(fs.readFileSync(path.join(dataDir, 'routines.json'), 'utf8')) && true;
  const reg = JSON.parse(fs.readFileSync(path.join(dataDir, 'work-artifacts.json'), 'utf8')).items || [];
  assert.ok(reg.some((a) => a.owner === OWNER && a.docId && reg.length > 0), 'document 有 work-artifacts 登记');
  const docArtifact = reg.find((a) => a.owner === OWNER && a.docId);
  assert.equal(docArtifact.conversationId, CONV, 'document artifact 有可解析真实会话锚点（artifact.anchor）');
  assert.ok(docsActive, 'sanity');
});

test('addWorkRefs：不存在的 fact / 非法参数 → no-op，不造引用', () => {
  const before = fs.readFileSync(path.join(dataDir, 'memory.json'), 'utf8');
  const r1 = mem.addWorkRefs(OWNER, ['fact-does-not-exist'], { type: 'task', id: TASK_ID });
  assert.equal(r1.ok, true);
  assert.equal(r1.updated, 0);
  const r2 = mem.addWorkRefs(OWNER, [F_REF], { type: 'bogus', id: TASK_ID });
  assert.equal(r2.updated, 0);
  const after = JSON.parse(fs.readFileSync(path.join(dataDir, 'memory.json'), 'utf8'));
  const f = after.facts.find((x) => x.factId === F_REF);
  assert.equal(f.workRefs.filter((x) => x.type === 'task' && x.id === TASK_ID).length, 1, '幂等：不重复追加');
  assert.ok(before.length > 0);
});

test('任务入口来源上下文（chatSourceContext）：只取本轮真实存在的用户消息 id；查不到/无匹配就不写 messageId', () => {
  const hit = tasksApp.chatSourceContext(OWNER, { conversationId: CONV, turnId: TURN, text: '记住：我对花生过敏' });
  assert.equal(hit.sourceConversationId, CONV);
  assert.equal(hit.sourceTurnId, TURN);
  assert.equal(hit.sourceMessageId, MSG);
  assert.deepEqual(hit.sourceMessageIds, [MSG]);
  const miss = tasksApp.chatSourceContext(OWNER, { conversationId: CONV, turnId: TURN, text: '这句话没有落进消息存储' });
  assert.equal(miss.sourceMessageId, undefined, '无真实消息不编造 messageId');
  assert.equal(miss.sourceConversationId, CONV);
  assert.equal(miss.sourceTurnId, TURN);
  const bare = tasksApp.chatSourceContext(OWNER, {});
  assert.deepEqual(bare, {}, '没有任何上下文 → 空对象（字段全部省略）');
});
