// R10.0 上下文提醒指代解析：真机截图「我的车下个月一号要过保了」→「那你记得到时候提醒我」
// 不该弹「时间待确认」空草案卡，而应从会话上下文解析日期/事件/建议提前量，直接建提醒（event）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveContextualReminder, resolveRoutineReschedule } from './contextReminder.js';
import { parseWorkTime } from './workTime.js';
import { composerRoute } from './intentRouter.js';
import { routeIntent } from './intentRouter.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const NOW = Date.parse('2026-12-15T10:00:00.000Z'); // 2026-12-15 18:00 CST
const CAR_HISTORY = [
  // messageStore.list 形状：新→旧（含失败留下的行动草案，也要能忽略）
  { role: 'assistant', text: '行动草案：那你记得到时候提醒我', ts: '2026-12-15T09:30:38.173Z', seq: 10 },
  { role: 'user', text: '那你记得到时候提醒我', ts: '2026-12-15T09:30:38.143Z', seq: 9 },
  { role: 'assistant', text: '下个月一号就是 1 月 1 日，离现在还有 17 天。过保前这段有实际用处的就两件事：一是把该查的查完，二是把延保要不要定下来。另外，1 月 1 日是元旦，这几天店里不太容易预约，所以最好这周就去约，把时间放在 12 月 25 日前。\n\n一是过保前做一次全面检查，把能走质保的问题尽量一次处理掉。', ts: '2026-12-15T09:30:08.482Z', seq: 8 },
  { role: 'user', text: '我的车下个月一号要过保了', ts: '2026-12-15T09:30:03.589Z', seq: 7 },
  { role: 'assistant', text: '茶杯犬叫 cc。你妈妈喜欢狗，家里正好就有一只她喜欢的。', ts: '2026-12-15T09:29:26.160Z', seq: 6 },
  { role: 'user', text: '我家有一只茶杯犬叫cc', ts: '2026-12-15T09:29:24.279Z', seq: 5 },
];

test('R10.0 真机原场景：车过保……「那你记得到时候提醒我」→ 车险过保 2027-01-01，按建议提前 7 天（12-25 09:00）', () => {
  const r = resolveContextualReminder({ text: '那你记得到时候提醒我', history: CAR_HISTORY, nowMs: NOW });
  assert.ok(r, '应解析出上下文提醒');
  assert.equal(r.title, '车险过保');
  assert.equal(r.eventDate, '2027-01-01');
  assert.equal(r.start, '2027-01-01T09:00:00+08:00');
  assert.equal(r.leadDays, 7, '助手说「把时间放在 12 月 25 日前」→ 提前 7 天');
  assert.equal(r.leadBasis, 'advice-deadline');
  assert.equal(r.reminderAt, '2026-12-25T01:00:00.000Z'); // 12-25 09:00 CST
  assert.equal(r.resolvedText, '1月1日提前7天上午9点提醒我车险过保');
  assert.equal(r.replyText, '记上了：车险过保，2027年1月1日（周五）09:00。我提前 7 天——2026年12月25日（周五）09:00 提醒你，别等到当天。');
  assert.equal(r.sourceQuote, '我的车下个月一号要过保了');
  assert.equal(r.trigger, 'anaphora');
  // 交给现有 workTime / routeIntent：必须解析成同一标题/时间/提前量，且走 event 直建规则（不再 plan 草案）
  const parsed = parseWorkTime(r.resolvedText, { nowMs: NOW });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, 'event');
  assert.equal(parsed.title, '车险过保');
  assert.equal(Date.parse(parsed.start), Date.parse('2027-01-01T09:00:00+08:00'));
  assert.deepEqual(parsed.reminders, [{ minutesBefore: 10080 }]);
  const intent = routeIntent(r.resolvedText);
  assert.equal(intent.intent, 'event');
  assert.equal(intent.reasonCode, 'ak7-event-reminder');
  assert.equal(intent.target, 'events.create');
});

test('R10.0 兜底：没有助手建议时限 → 默认提前 1 天（12-31 09:00）；不编更早的时间', () => {
  const hist = CAR_HISTORY.slice(3); // 只剩用户车过保、前一句茶杯犬（新→旧顺序保持：车 12-15 09:30:03 在前）
  const r = resolveContextualReminder({ text: '那你记得到时候提醒我', history: hist, nowMs: NOW });
  assert.ok(r);
  assert.equal(r.title, '车险过保');
  assert.equal(r.eventDate, '2027-01-01');
  assert.equal(r.leadDays, 1);
  assert.equal(r.leadBasis, 'default-1d');
  assert.equal(r.reminderAt, '2026-12-31T01:00:00.000Z'); // 12-31 09:00 CST
  assert.equal(r.resolvedText, '1月1日提前1天上午9点提醒我车险过保');
  assert.equal(r.replyText, '记上了：车险过保，2027年1月1日（周五）09:00。我提前 1 天——2026年12月31日（周四）09:00 提醒你，别等到当天。');
  const parsed = parseWorkTime(r.resolvedText, { nowMs: NOW });
  assert.equal(parsed.kind, 'event'); assert.equal(parsed.title, '车险过保'); assert.deepEqual(parsed.reminders, [{ minutesBefore: 1440 }]);
});

test('R10.0 用户明确提前量 / 当天：提前3天 → 12-29；到那天 → 当天 09:00（reminders[0]）', () => {
  const h = CAR_HISTORY.slice(1); // 去掉行动草案
  const a = resolveContextualReminder({ text: '那你记得到时候提前3天提醒我', history: h, nowMs: NOW });
  assert.ok(a); assert.equal(a.leadDays, 3); assert.equal(a.leadBasis, 'user-explicit');
  assert.equal(a.reminderAt, '2026-12-29T01:00:00.000Z');
  assert.equal(a.resolvedText, '1月1日提前3天上午9点提醒我车险过保');
  assert.deepEqual(parseWorkTime(a.resolvedText, { nowMs: NOW }).reminders, [{ minutesBefore: 4320 }]);
  const b = resolveContextualReminder({ text: '那你到那天提醒我', history: h, nowMs: NOW });
  assert.ok(b); assert.equal(b.leadDays, 0); assert.equal(Date.parse(b.reminderAt), Date.parse(b.start));
  assert.equal(b.resolvedText, '1月1日上午9点提醒我车险过保');
  assert.deepEqual(parseWorkTime(b.resolvedText, { nowMs: NOW }).reminders, [{ minutesBefore: 0 }]);
  // 当前句带钟点也可（但没有明确日期）
  const c = resolveContextualReminder({ text: '那你记得到时候下午3点提醒我', history: h, nowMs: NOW });
  assert.ok(c); assert.equal(c.hour, 15); assert.equal(c.minute, 0); assert.equal(c.start, '2027-01-01T15:00:00+08:00');
  assert.equal(c.resolvedText, '1月1日提前7天下午3点提醒我车险过保');
});

test('R10.0 不抢：当前句有明确日期/时间、或上下文主题对不上、或没有日期 → 返回 null（继续原链路）', () => {
  for (const t of ['明天上午9点提醒我开会', '1月1日提醒我车险过保', '下周三下午3点提醒我开会', '一分钟后提醒我睡觉']) {
    assert.equal(resolveContextualReminder({ text: t, history: CAR_HISTORY, nowMs: NOW }), null, '已有明确时间不该接管: ' + t);
  }
  assert.equal(resolveContextualReminder({ text: '提醒我睡觉', history: CAR_HISTORY, nowMs: NOW }), null, '主题不搭（睡觉 vs 车过保）不硬绑');
  assert.equal(resolveContextualReminder({ text: '那你记得到时候提醒我', history: [{ role: 'user', text: '今天天气不错', ts: '2026-12-15T09:00:00Z' }], nowMs: NOW }), null, '上下文没日期不编');
  assert.equal(resolveContextualReminder({ text: '那你记得到时候提醒我', history: [], nowMs: NOW }), null, '没有历史不接管');
  // 过期事件不硬绑：假设那条消息发生在很久以前且日期已过
  const oldHist = [{ role: 'user', text: '我的车十一月一号要过保了', ts: '2026-10-15T09:00:00Z' }, { role: 'assistant', text: '好的', ts: '2026-10-15T09:00:05Z' }];
  assert.equal(resolveContextualReminder({ text: '那你记得到时候提醒我', history: oldHist, nowMs: NOW }), null);
});

test('R10.0 其他上下文：下周三要交方案 + 周五前给老板看 → 12-23 交方案、按建议提前 5 天；妈妈下个月八号生日 → 妈妈生日', () => {
  const h1 = [
    { role: 'assistant', text: '最好周五前先给老板过一眼，别卡最后一天。', ts: '2026-12-15T09:01:00Z' },
    { role: 'user', text: '下周三要交方案', ts: '2026-12-15T09:00:00Z' },
  ];
  const a = resolveContextualReminder({ text: '到时候提醒我', history: h1, nowMs: NOW });
  assert.ok(a);
  assert.equal(a.title, '交方案');
  assert.equal(a.eventDate, '2026-12-23', '周二说下周三 = 下一周的周三（12-23），不是明天 12-16');
  assert.equal(a.leadDays, 5, '周五（12-18）前 → 提前 5 天');
  assert.equal(a.reminderAt, '2026-12-18T01:00:00.000Z');
  assert.equal(Date.parse(parseWorkTime(a.resolvedText, { nowMs: NOW }).start), Date.parse('2026-12-23T09:00:00+08:00'));
  const h2 = [
    { role: 'user', text: '妈妈下个月八号生日', ts: '2026-12-15T09:00:00Z' },
  ];
  const b = resolveContextualReminder({ text: '那你记得提醒我', history: h2, nowMs: NOW });
  assert.ok(b);
  assert.equal(b.title, '妈妈生日');
  assert.equal(b.eventDate, '2027-01-08');
  assert.equal(b.leadDays, 1);
  assert.equal(parseWorkTime(b.resolvedText, { nowMs: NOW }).title, '妈妈生日');
});

test('R10.0 接线：intent 路由认上下文提醒→chat/direct；chat 入口注入最近消息；reply 用解析后的指令直建并回执；客户端带 conversationId', () => {
  const intent = read('app/api/tomorrow/intent/route.js');
  assert.match(intent, /resolveContextualReminder/);
  assert.match(intent, /composer-context-reminder/);
  assert.match(intent, /direct: true, contextual: true/);
  assert.match(intent, /parsed\.body\.conversationId/);
  assert.match(intent, /recentChatMessages\(\{ actor: session\.actor, conversationId: convId, limit: 12 \}\)/);
  const chat = read('app/api/chat/route.js');
  assert.match(chat, /toolContext\.recentMessages =/);
  assert.match(chat, /recentChatMessages\(\{ actor: session\.actor, conversationId: conversationId \|\| 'main', limit: 12 \}\)/);
  const reply = read('server/tomorrow/chat/reply.js');
  assert.match(reply, /import \{ resolveContextualReminder[^}]*\} from '\.\.\/contextReminder\.js'/);
  assert.match(reply, /resolveContextualReminder\(\{ text: lastUserText, history: toolContext\.recentMessages/);
  assert.match(reply, /text: contextReminder \? contextReminder\.resolvedText/);
  assert.match(reply, /replyText: contextReminder\.replyText/);
  assert.match(reply, /String\(wa\.replyText \|\| worked\.receiptText/);
  const client = read('public/js/tomorrow-chat.js');
  assert.match(client, /\/api\/tomorrow\/intent", \{ text: t, conversationId: S\.activeConv \|\| "main" \}/);
  const src = read('server/tomorrow/contextReminder.js');
  assert.match(src, /零 IO|纯函数/);
  assert.equal(/fetch\s*\(|XMLHttpRequest|localStorage|messageStore/.test(src), false, '纯解析模块不联网/不读存储');
});

test('R10.2 每天推送点号时间 + 例程改时间：8.30 解析为例程（不再一次性任务）；「改成九点吧」改到已建例程而不是 task_reschedule', () => {
  const now = Date.parse('2026-12-15T04:23:25Z'); // 12:23 CST
  const a = parseWorkTime('ok以后每天8.30给我推送今天也要推送', { nowMs: now });
  assert.equal(a.ok, true); assert.equal(a.kind, 'routine');
  assert.deepEqual(a.repeat, { type: 'daily', at: '08:30' });
  assert.equal(a.title, '推送', '标题不再残留 8 30 / ok / 给我');
  assert.equal(routeIntent('ok以后每天8.30给我推送今天也要推送').intent, 'routine');
  const b = parseWorkTime('每天8.30提醒我推送今日AI动态', { nowMs: now });
  assert.equal(b.kind, 'routine'); assert.deepEqual(b.repeat, { type: 'daily', at: '08:30' }); assert.equal(b.title, '推送今日AI动态');
  const c = parseWorkTime('每周一8.30提醒我开周会', { nowMs: now });
  assert.equal(c.kind, 'routine'); assert.deepEqual(c.repeat, { type: 'weekly', at: '08:30', days: [1] }); assert.equal(c.title, '开周会');
  const d = parseWorkTime('12月15日开会', { nowMs: now });
  assert.equal(d.kind, 'event'); assert.equal(d.title, '开会'); assert.equal(d.start, '2026-12-15T00:00:00+08:00', '点号时钟不能把 12月15日 日期吃掉');
  // 例程改时间：上下文提到「推送今日AI动态」例程 + 用户说「改成九点吧」
  const hist = [
    { role: 'assistant', text: '已建定时任务：每天 08:30 推送今日AI动态提醒（在例程里能看到；要停/改时间跟我说）。', ts: '2026-12-15T04:23:25Z' },
    { role: 'user', text: '以后每天8.30提醒我推送今日AI动态', ts: '2026-12-15T04:23:24Z' },
  ];
  const routines = [{ id: 'routine-test-push', title: '推送今日AI动态', schedule: { type: 'daily', at: '08:30' }, enabled: true }];
  const upd = resolveRoutineReschedule({ text: '改成九点吧', history: hist, routines, nowMs: Date.parse('2026-12-15T04:24:25Z') });
  assert.ok(upd);
  assert.equal(upd.routineId, 'routine-test-push'); assert.equal(upd.oldAt, '08:30'); assert.equal(upd.newAt, '09:00');
  assert.deepEqual(upd.schedule, { type: 'daily', at: '09:00' });
  assert.match(upd.replyText, /例程「推送今日AI动态」的时间从 08:30 改到 09:00/);
  // 不抢：没有例程上下文/无例程/明确改日期/不是改时间 → null
  assert.equal(resolveRoutineReschedule({ text: '改成九点吧', history: hist, routines: [], nowMs: now }), null);
  assert.equal(resolveRoutineReschedule({ text: '把会议改成九点', history: [{ role: 'user', text: '明天开会', ts: '2026-12-15T04:00:00Z' }], routines, nowMs: now }), null);
  assert.equal(resolveRoutineReschedule({ text: '改成明天九点吧', history: hist, routines, nowMs: now }), null);
  assert.equal(resolveRoutineReschedule({ text: '改成八点半吧', history: hist, routines, nowMs: now }), null, '相同时间不算修改');
  // 接线
  const reply = read('server/tomorrow/chat/reply.js');
  assert.match(reply, /resolveRoutineReschedule/);
  assert.match(reply, /intent: 'routine_update', target: 'routines\.update'/);
  assert.match(reply, /routineId: contextRoutine\.routineId, schedule: contextRoutine\.schedule/);
  const route = read('app/api/chat/route.js');
  assert.match(route, /toolContext\.routines =/);
  assert.match(route, /kind === 'routine_update'/);
  assert.match(route, /updateRoutine\(session\.actor, String\(routineId\), \{ schedule \}\)/);
  assert.match(read('server/tomorrow/workTime.js'), /R10\.2/);
});
