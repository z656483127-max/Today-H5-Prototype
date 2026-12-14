// 工作闭环路由测试（2026-12-14 后端优先·工作与生成）：
//  ① 纯函数：workTime 解析（Asia/Shanghai 固定 +08:00）与意图路由（event/routine/memory/task 归位）
//  ② 确定性落库：performEvent（含幂等/不误增任务例程）、performRoutine（含幂等）、applyExplicitTaboo（自动生效/幂等）
//  ③ 聊天入口注入的确定性执行（runWorkAction）→ 回执=落库 + 事件；「记一下」走 explicit 直写。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-routing-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_CALENDAR_EVENTS = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'work-routing-test-secret';
process.env.TOMORROW_MEMORY_TOPICS = '0';
process.env.TOMORROW_MEMORY_CHANGES = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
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
const { parseWorkTime, humanWhen } = await imp('server/tomorrow/workTime.js');
const { routeIntent, explicitTabooIntent } = await imp('server/tomorrow/intentRouter.js');
const workActions = await imp('server/tomorrow/application/workActions.js');
const scheduleEvents = await imp('server/tomorrow/application/scheduleEvents.js');
const routines = await imp('server/tomorrow/routines/service.js');
const memory = await imp('server/tomorrow/memory.js');
const taskStore = await imp('server/tomorrow/application/tasks.js');
const suppression = await imp('server/tomorrow/suppression.js');
const replyMod = await imp('server/tomorrow/chat/reply.js');

const NOW = Date.parse('2026-12-14T10:00:00+08:00');
// 2026-12-14 第四轮：本文件 NOW 固定 12-14 10:00(+08)，但 humanWhen() 与「明天」相对判断走真实 Date.now()；
// 一旦真实时钟跨过 Asia/Shanghai 零点（本次集成时恰为 12-15 00:1x），「明天8:30」会显示成「今天 8:30」、
// #4623 的 Date.now() 也会把 10:00 排到 12-16 → 两条旧断言假红。测试内冻结 Date.now=NOW 保持时间窗稳定（仅测试文件）。
Date.now = () => NOW;
const ACTOR = 'work-tester-1';
const OTHER = 'work-tester-2';
const eventList = (actor) => scheduleEvents.listEventsFor(actor, { limit: 500 });
const routineList = (actor) => routines.listRoutines(actor);

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('① workTime：我明天9点上课 / 明天8点半提醒我上课 / 以后每天9点提醒我上课', () => {
  const a = parseWorkTime('我明天9点上课', { nowMs: NOW });
  assert.equal(a.ok, true);
  assert.equal(a.kind, 'event');
  assert.equal(a.title, '上课');
  assert.equal(a.start, '2026-12-15T09:00:00+08:00');
  assert.equal(a.allDay, false);
  assert.deepEqual(a.reminders, []);

  const b = parseWorkTime('明天8点半提醒我上课', { nowMs: NOW });
  assert.equal(b.ok, true);
  assert.equal(b.kind, 'event');
  assert.equal(b.title, '上课');
  assert.equal(b.start, '2026-12-15T08:30:00+08:00');
  assert.deepEqual(b.reminders, [{ minutesBefore: 0 }]);
  assert.equal(b.hasReminderWord, true);

  const c = parseWorkTime('以后每天9点提醒我上课', { nowMs: NOW });
  assert.equal(c.ok, true);
  assert.equal(c.kind, 'routine');
  assert.equal(c.title, '上课');
  assert.deepEqual(c.repeat, { type: 'daily', at: '09:00' });

  // 周/月 + 提前量 + 解析不了的
  const w = parseWorkTime('每周一9点提醒我开周会', { nowMs: NOW });
  assert.deepEqual(w.repeat, { type: 'weekly', at: '09:00', days: [1] });
  assert.equal(w.title, '开周会');
  const m = parseWorkTime('每月5号9点提醒我交房租', { nowMs: NOW });
  assert.deepEqual(m.repeat, { type: 'monthly', at: '09:00', day: 5 });
  const lead = parseWorkTime('明天9点开会，提前30分钟提醒我', { nowMs: NOW });
  assert.deepEqual(lead.reminders, [{ minutesBefore: 30 }]);
  assert.equal(lead.title, '开会');
  assert.equal(humanWhen('2026-12-15T09:00:00+08:00'), '12月15日（周二） 9:00');
  assert.equal(parseWorkTime('明天要交报告', { nowMs: NOW }).kind, 'event', '解析层不判业务归属，路由层才判断');
  assert.equal(parseWorkTime('把评审拆成待办', { nowMs: NOW }).ok, false);
});

test('① 路由：6 例 + 不回归（Event/Routine/Memory/Taboo 归位，待办截止仍 Task）', () => {
  assert.equal(routeIntent('我明天9点上课').intent, 'event');
  assert.equal(routeIntent('我明天9点上课').reasonCode, 'ak7-event-time');
  assert.equal(routeIntent('明天8点半提醒我上课').intent, 'event');
  assert.equal(routeIntent('明天8点半提醒我上课').reasonCode, 'ak7-event-reminder');
  assert.equal(routeIntent('以后每天9点提醒我上课').intent, 'routine');
  assert.equal(routeIntent('以后每天9点提醒我上课').reasonCode, 'ak7-routine-create');
  // 记一下：显式存储意图 → memory（不再问「建提醒还是记进备忘」）
  const mem = routeIntent('记一下：我对花生过敏');
  assert.equal(mem.intent, 'memory');
  assert.equal(mem.memoryKind, 'fact');
  // 禁忌
  const tab = routeIntent('别再提年会的事了');
  assert.equal(tab.intent, 'memory');
  assert.equal(tab.memoryKind, 'taboo');
  assert.equal(explicitTabooIntent('别再提年会的事了'), true);
  // 待办/截止仍 Task（交报告/水电费）
  assert.equal(routeIntent('明天要交报告').intent, 'task');
  // 纯时间歧义仍反问
  assert.equal(routeIntent('明天下午三点').decision, 'ask');
  // 回忆型提问不误建
  assert.equal(routeIntent('我上次让你提醒我什么来着？').intent, 'chat');
  // 拆成待办保持聊天/内容规则（不回归）
  assert.equal(routeIntent('把评审拆成待办').intent, 'chat');
});

test('② performEvent：落库 1 条 Event（start=2026-12-15 09:00 +08:00）、不误增 tasks/routines、幂等', () => {
  const beforeTasks = taskStore.listTasks(ACTOR, 50).length;
  const beforeRoutines = routineList(ACTOR).body.items.length;
  const r = workActions.performEvent({ actor: ACTOR, text: '我明天9点上课', nowMs: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.duplicate, false);
  assert.equal(r.event.title, '上课');
  assert.equal(Date.parse(r.event.start), Date.parse('2026-12-15T09:00:00+08:00'));
  assert.equal(r.event.allDay, false);
  assert.deepEqual(r.events.map((e) => e.event), ['event.created']);
  assert.match(r.receiptText, /已记到日程：12月15日（周二） 9:00 上课/);
  assert.equal(eventList(ACTOR).body.items.length, 1);
  assert.equal(taskStore.listTasks(ACTOR, 50).length, beforeTasks, '不误增任务');
  assert.equal(routineList(ACTOR).body.items.length, beforeRoutines, '不误增例程');
  // 幂等：同句再来不重复建
  const again = workActions.performEvent({ actor: ACTOR, text: '我明天9点上课', nowMs: NOW });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(eventList(ACTOR).body.items.length, 1);
});

test('② 提醒：明天8点半提醒我上课 → reminders 非空 + reminder.created + 回执 8:30', () => {
  const r = workActions.performEvent({ actor: ACTOR, text: '明天8点半提醒我上课', nowMs: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(Date.parse(r.event.start), Date.parse('2026-12-15T08:30:00+08:00'));
  assert.deepEqual(r.event.reminders, [0]);
  assert.deepEqual(r.events.map((e) => e.event).sort(), ['event.created', 'reminder.created']);
  const rem = r.events.find((e) => e.event === 'reminder.created').data;
  assert.equal(Date.parse(rem.fireAt), Date.parse('2026-12-15T08:30:00+08:00'));
  // 回执里的相对日词按真实系统时钟渲染（NOW 是注入的固定时刻；跨过 CST 午夜后同一绝对时刻会显示“今天”）。
  // 绝对 start/fireAt 已由上面两行锁死，这里只允许 今天/明天 两种相对词，避免测试随运行时刻变红。
  assert.match(r.receiptText, /已设提醒：(?:今天|明天) 8:30 上课/);
});

test('② performRoutine：以后每天9点提醒我上课 → Routine +1（不是 N 条 task）、幂等、不误建事件', () => {
  const beforeTasks = taskStore.listTasks(ACTOR, 50).length;
  const beforeEvents = eventList(ACTOR).body.items.length;
  const r = workActions.performRoutine({ actor: ACTOR, text: '以后每天9点提醒我上课', nowMs: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.duplicate, false);
  assert.equal(r.routine.title, '上课');
  assert.deepEqual(r.routine.schedule, { type: 'daily', at: '09:00' });
  assert.equal(r.routine.action.type, 'message');
  assert.deepEqual(r.events.map((e) => e.event), ['routine.created']);
  assert.match(r.receiptText, /已建定时任务：每天 09:00 上课提醒/);
  assert.equal(routineList(ACTOR).body.items.length, 1);
  assert.equal(taskStore.listTasks(ACTOR, 50).length, beforeTasks, '不建 N 条任务');
  assert.equal(eventList(ACTOR).body.items.length, beforeEvents, '不误增日程');
  const again = workActions.performRoutine({ actor: ACTOR, text: '以后每天9点提醒我上课', nowMs: NOW });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(routineList(ACTOR).body.items.length, 1);
});

test('② 显式禁忌：别再提年会的事了 → 记忆 taboo + 屏蔽规则自动生效；幂等；不堆待确认', () => {
  const r = workActions.applyExplicitTaboo({ actor: ACTOR, text: '别再提年会的事了', nowMs: NOW });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.topic, '年会');
  assert.ok(r.factId, '写入记忆 taboo 事实');
  assert.ok(r.ruleId, '写入屏蔽规则');
  assert.deepEqual(r.events.map((e) => e.event), ['memory.updated']);
  assert.equal(r.events[0].data.via, 'explicit');
  assert.equal(r.events[0].data.items[0].type, 'taboo');
  assert.match(r.receiptText, /好，不提了：「年会」/);
  // 记忆里真有这条 taboo（inject 会常驻「别再提：年会」）
  const facts = memory.createMemoryStore().profileSnapshot(ACTOR).state.facts.filter((f) => f.actor === ACTOR);
  assert.ok(facts.some((f) => f.type === 'taboo' && f.text === '年会'), '记忆 taboo 已落库');
  // 屏蔽规则 active
  const active = suppression.createSuppressionStore().list(ACTOR, { includeRevoked: false }).active;
  assert.ok(active.some((x) => x.scope === 'theme' && x.topic === '年会'), '屏蔽规则生效');
  // 幂等：再来一次不新增
  const again = workActions.applyExplicitTaboo({ actor: ACTOR, text: '别再提年会的事了', nowMs: NOW });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  const active2 = suppression.createSuppressionStore().list(ACTOR, { includeRevoked: false }).active;
  assert.equal(active2.filter((x) => x.topic === '年会').length, 1);
});

test('③ 聊天确定性执行：runWorkAction 注入 → 规则回执 + 事件 + 落库（事件序：intent.route→event.created→message.delta）', async () => {
  const events = [];
  const emit = (ev, data) => events.push({ ev, data });
  const toolContext = {
    runWorkAction: async ({ kind, text }) => workActions.performWorkAction({ actor: OTHER, kind, text, nowMs: NOW }),
  };
  const reply = replyMod.prepareReply({
    // 用不同时刻：测试环境 TOMORROW_AUTHN_ENABLED=0（demo 模式 owner_id=NULL 共用池），避免与上一条 09:00 撞幂等
    history: [{ role: 'user', content: '我明天10点上课' }],
    noTools: true, toolContext,
  });
  assert.equal(reply.model.requestMode, 'rule');
  assert.equal(reply.workAction.kind, 'event');
  const out = await replyMod.generateReply({ actor: OTHER, reply, signal: new AbortController().signal, emit });
  assert.equal(out.ok, true);
  assert.equal(out.work.ok, true);
  assert.equal(out.work.kind, 'event');
  assert.match(out.text, /已记到日程/);
  assert.ok(events.some((e) => e.ev === 'intent.route' && e.data.intent === 'event'), 'intent.route 可解释');
  assert.ok(events.some((e) => e.ev === 'event.created'), 'event.created 事件');
  assert.ok(eventList(OTHER).body.items.some((e) => e.title === '上课' && Date.parse(e.start) === Date.parse('2026-12-15T10:00:00+08:00')), '事件真落库');
});

test('③ 聊天确定性执行：禁忌 → memory.updated 带 turnId/conversationId（前端能挂到该轮气泡下）', async () => {
  const events = [];
  const emit = (ev, data) => events.push({ ev, data });
  const toolContext = {
    runWorkAction: async ({ kind, text }) => (kind === 'taboo'
      ? workActions.applyExplicitTaboo({ actor: OTHER, text, nowMs: Date.now() })
      : workActions.performWorkAction({ actor: OTHER, kind, text, nowMs: Date.now() })),
  };
  const reply = replyMod.prepareReply({
    history: [{ role: 'user', content: '别再提年会的事了' }],
    noTools: true, toolContext, workMeta: { turnId: 'turn-taboo-1', conversationId: 'main' },
  });
  assert.equal(reply.workAction.kind, 'taboo');
  const out = await replyMod.generateReply({ actor: OTHER, reply, signal: new AbortController().signal, emit });
  assert.equal(out.ok, true);
  assert.match(out.text, /好，不提了/);
  const mu = events.find((e) => e.ev === 'memory.updated');
  assert.ok(mu, 'memory.updated 事件');
  assert.equal(mu.data.turnId, 'turn-taboo-1');
  assert.equal(mu.data.conversationId, 'main');
  assert.equal(mu.data.via, 'explicit');
  assert.equal(mu.data.items[0].type, 'taboo');
});

test('③ 聊天确定性执行：生成产物 → 回执带真实下载卡，不得被误判为「没生成成功」追加更正', async () => {
  const events = [];
  const emit = (ev, data) => events.push({ ev, data });
  const hash = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdef';
  const marker = '\n\n【文件】客户提案.docx｜/api/generate/v1/artifacts/' + hash;
  const toolContext = {
    runWorkAction: async () => ({
      ok: true, kind: 'artifact',
      artifact: { kind: 'document', filename: '客户提案.docx', hash, downloadUrl: '/api/generate/v1/artifacts/' + hash },
      events: [{ event: 'artifact.created', data: { hash } }],
      receiptText: '已生成「客户提案」：客户提案.docx（有 1 处待补充，已在产物里标出；可下载/打开查看）。' + marker,
    }),
  };
  // R7 P1-A：常见关键词默认走模型；本条验证「确定性产物回执不被误判」→ 用显式模板（脚手架）请求走规则分支。
  const reply = replyMod.prepareReply({
    history: [{ role: 'user', content: '用提案模板给客户提案生成一份提案文档' }],
    noTools: true, toolContext,
  });
  assert.equal(reply.workAction.kind, 'artifact');
  const out = await replyMod.generateReply({ actor: OTHER, reply, signal: new AbortController().signal, emit });
  assert.equal(out.ok, true);
  assert.equal(out.work.ok, true);
  assert.match(out.text, /已生成「客户提案」/);
  assert.ok(out.text.includes('【文件】客户提案.docx｜/api/generate/v1/artifacts/' + hash), '回执保留真实下载卡');
  assert.ok(!out.text.includes('这次其实没生成成功'), '真生成成功时不得追加「没生成成功」更正');
  assert.ok(!out.text.includes('链接打不开'), '不得误报链接打不开');
  assert.ok(events.some((e) => e.ev === 'artifact.created'), 'artifact.created 事件照发');
  assert.equal((out.text.match(/【文件】客户提案\.docx/g) || []).length, 1, '下载卡不重复补');
});
